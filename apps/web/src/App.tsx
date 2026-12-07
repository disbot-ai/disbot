import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  EffortLevel,
  InlineReviewComment,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  StoredEvent,
  SurfaceAdapterInfo,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  Thread,
  WorkspaceDiff,
  WsServerMessage,
} from "@pilot/contracts";
import { api, PilotSocket } from "./api.js";
import { AgentChatPane } from "./components/AgentChatPane.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { DiffReviewPane } from "./components/DiffReviewPane.js";
import { Sidebar, type SidebarMode } from "./components/Sidebar.js";
import { AttachSurfaceModal, SurfaceLiveBody } from "./components/SurfaceViewport.js";

type ExpandedView =
  | { type: "surface"; threadId: string; bindingId: string }
  | { type: "diff"; threadId: string }
  | null;

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("directory");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showPalette, setShowPalette] = useState(false);

  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [surfaceAdapters, setSurfaceAdapters] = useState<SurfaceAdapterInfo[]>([]);
  const [defaultCwd, setDefaultCwd] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);

  // Multi-AI stage state: open chat columns + per-column collapsed rail state + optional expanded surface/diff
  const [openThreadIds, setOpenThreadIds] = useState<string[]>([]);
  const [collapsedByThread, setCollapsedByThread] = useState<Record<string, boolean>>({});
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  const [expandedView, setExpandedView] = useState<ExpandedView>(null);
  const [attachModalThreadId, setAttachModalThreadId] = useState<string | null>(null);
  const [expandedSteerInput, setExpandedSteerInput] = useState("");

  // Live data caches
  const [eventsByThread, setEventsByThread] = useState<Record<string, StoredEvent[]>>({});
  const [diffByThread, setDiffByThread] = useState<Record<string, WorkspaceDiff>>({});
  const [framesByBinding, setFramesByBinding] = useState<Record<string, SurfaceFrame>>({});
  const [terminalByBinding, setTerminalByBinding] = useState<Record<string, string>>({});

  // Empty-stage quick launcher state
  const [qProvider, setQProvider] = useState<ProviderId>("claude");
  const [qModel, setQModel] = useState("default");
  const [qCustomModel, setQCustomModel] = useState("");
  const [qEffort, setQEffort] = useState<EffortLevel>("high");
  const [qPerm, setQPerm] = useState<PermissionMode>("default");
  const [qRepo, setQRepo] = useState("");
  const [qTaskGroup, setQTaskGroup] = useState("");
  const [qWorktree, setQWorktree] = useState(true);
  const [qPrompt, setQPrompt] = useState("");
  const [qBusy, setQBusy] = useState(false);
  const [qErr, setQErr] = useState<string | null>(null);

  const socketRef = useRef<PilotSocket | null>(null);

  // Apply Ganbei Obsidian / Light theme token attribute on <html>
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // Global ⌘K palette shortcut & Esc to restore expanded surface
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    api
      .bootstrap()
      .then((data) => {
        setProviders(data.providers);
        setSurfaceAdapters(data.surfaces);
        setDefaultCwd(data.defaultCwd);
        setQRepo(data.defaultCwd);
        setThreads(data.threads);
        setApprovals(data.pendingApprovals);
        const firstInstalled = data.providers.find((p) => p.installed)?.id ?? "claude";
        setQProvider(firstInstalled);
        if (data.threads[0]) {
          setOpenThreadIds([data.threads[0].id]);
          setFocusedThreadId(data.threads[0].id);
        }
      })
      .catch(() => {});

    const sock = new PilotSocket((msg: WsServerMessage) => {
      if (msg.type === "hello") {
        setProviders(msg.providers);
        setSurfaceAdapters(msg.surfaces);
        setThreads(msg.threads);
        setApprovals(msg.pendingApprovals);
      } else if (msg.type === "thread.updated") {
        setThreads((prev) => {
          const exists = prev.some((t) => t.id === msg.thread.id);
          return exists
            ? prev.map((t) => (t.id === msg.thread.id ? msg.thread : t))
            : [msg.thread, ...prev];
        });
      } else if (msg.type === "thread.deleted") {
        setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
        setOpenThreadIds((prev) => prev.filter((id) => id !== msg.threadId));
        setFocusedThreadId((cur) => (cur === msg.threadId ? null : cur));
        setExpandedView((cur) => (cur && cur.threadId === msg.threadId ? null : cur));
      } else if (msg.type === "thread.event") {
        const tid = msg.event.threadId;
        setEventsByThread((prev) => {
          const list = prev[tid] ?? [];
          if (list.some((e) => e.seq === msg.event.seq)) return prev;
          return { ...prev, [tid]: [...list, msg.event] };
        });
      } else if (msg.type === "approval.created") {
        setApprovals((prev) =>
          prev.some((a) => a.id === msg.approval.id) ? prev : [...prev, msg.approval],
        );
      } else if (msg.type === "approval.updated") {
        setApprovals((prev) => prev.filter((a) => a.id !== msg.approval.id));
      } else if (msg.type === "diff.updated") {
        setDiffByThread((prev) => ({ ...prev, [msg.threadId]: msg.diff }));
      } else if (msg.type === "surface.frame") {
        setFramesByBinding((prev) => ({ ...prev, [msg.frame.bindingId]: msg.frame }));
      } else if (msg.type === "surface.terminal_data") {
        const bid = msg.chunk.bindingId;
        setTerminalByBinding((prev) => ({
          ...prev,
          [bid]: ((prev[bid] ?? "") + msg.chunk.data).slice(-32_000),
        }));
      }
    });
    socketRef.current = sock;
    return () => sock.dispose();
  }, []);

  // Load history + diff for every open thread in the center stage
  useEffect(() => {
    for (const id of openThreadIds) {
      if (!eventsByThread[id]) {
        api
          .getEvents(id)
          .then((res) => setEventsByThread((prev) => ({ ...prev, [id]: res.events })))
          .catch(() => {});
      }
      if (!diffByThread[id]) {
        api
          .getDiff(id)
          .then((res) => setDiffByThread((prev) => ({ ...prev, [id]: res.diff })))
          .catch(() => {});
      }
    }
  }, [openThreadIds]);

  // Sync quick launch model list
  const qProviderInfo = providers.find((p) => p.id === qProvider);
  useEffect(() => {
    const def = qProviderInfo?.defaultModel ?? qProviderInfo?.models[0]?.id ?? "default";
    setQModel(def);
    const m = qProviderInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setQEffort(m.defaultEffort);
  }, [qProvider, qProviderInfo]);

  const subscribeSurface = useCallback((bindingId: string) => {
    socketRef.current?.send({ type: "surface.subscribe", bindingId });
  }, []);

  const unsubscribeSurface = useCallback((bindingId: string) => {
    socketRef.current?.send({ type: "surface.unsubscribe", bindingId });
  }, []);

  const sendPointer = useCallback((bindingId: string, event: SurfacePointerEvent) => {
    socketRef.current?.send({ type: "surface.pointer", bindingId, event });
  }, []);

  const sendKey = useCallback((bindingId: string, event: SurfaceKeyEvent) => {
    socketRef.current?.send({ type: "surface.key", bindingId, event });
  }, []);

  const sendTerminalInput = useCallback((bindingId: string, data: string) => {
    socketRef.current?.send({ type: "surface.terminal_input", bindingId, data });
  }, []);

  const sendSurfaceAction = useCallback((bindingId: string, action: SurfaceDeviceAction) => {
    socketRef.current?.send({ type: "surface.action", bindingId, action });
  }, []);

  const openThreadInStage = (id: string, opts?: { addColumn?: boolean }) => {
    setFocusedThreadId(id);
    setCollapsedByThread((prev) => ({ ...prev, [id]: false }));
    setOpenThreadIds((prev) => {
      if (prev.includes(id)) return prev;
      if (opts?.addColumn) return [...prev, id];
      // Replace when single non-pinned flow, or append if user had collapsed rails
      return prev.length === 0 ? [id] : [...prev.filter((x) => collapsedByThread[x]), id];
    });
  };

  const handleCreateThread = async (req: CreateThreadRequest) => {
    const { thread } = await api.createThread(req);
    setOpenThreadIds((prev) => (prev.includes(thread.id) ? prev : [...prev, thread.id]));
    setCollapsedByThread((prev) => ({ ...prev, [thread.id]: false }));
    setFocusedThreadId(thread.id);
    setExpandedView(null);
  };

  // When expanding a Surface or Diff to full stage, automatically collapse its parent AI chat column to a 44px rail!
  const expandSurfaceToStage = (threadId: string, bindingId: string) => {
    setCollapsedByThread((prev) => ({ ...prev, [threadId]: true }));
    setExpandedView({ type: "surface", threadId, bindingId });
  };

  const expandDiffToStage = (threadId: string) => {
    setCollapsedByThread((prev) => ({ ...prev, [threadId]: true }));
    setExpandedView({ type: "diff", threadId });
    api
      .getDiff(threadId)
      .then((res) => setDiffByThread((prev) => ({ ...prev, [threadId]: res.diff })))
      .catch(() => {});
  };

  const restoreExpandedBackToChat = () => {
    if (expandedView) {
      setCollapsedByThread((prev) => ({ ...prev, [expandedView.threadId]: false }));
    }
    setExpandedView(null);
  };

  const openThreads = useMemo(
    () =>
      openThreadIds
        .map((id) => threads.find((t) => t.id === id))
        .filter((t): t is Thread => Boolean(t)),
    [openThreadIds, threads],
  );

  const expandedThread = expandedView
    ? threads.find((t) => t.id === expandedView.threadId) ?? null
    : null;
  const expandedSurface =
    expandedView?.type === "surface" && expandedThread
      ? expandedThread.surfaces.find((s) => s.bindingId === expandedView.bindingId) ?? null
      : null;

  const attachModalThread = attachModalThreadId
    ? threads.find((t) => t.id === attachModalThreadId) ?? null
    : null;

  const qModels = qProviderInfo?.models ?? [];
  const qEfforts =
    qModels.find((m) => m.id === qModel)?.supportedEfforts ?? ["low", "medium", "high", "max"];

  return (
    <div className="pilot-shell">
      <Sidebar
        providers={providers}
        threads={threads}
        openThreadIds={openThreadIds}
        focusedThreadId={focusedThreadId}
        defaultCwd={defaultCwd}
        mode={sidebarMode}
        theme={theme}
        mobileOpen={mobileMenuOpen}
        onModeChange={setSidebarMode}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onOpenPalette={() => setShowPalette(true)}
        onOpenThread={openThreadInStage}
        onCreateThread={handleCreateThread}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <main className="main-stage">
        {openThreads.length === 0 ? (
          <div className="empty-stage">
            <form
              className="launch-panel"
              onSubmit={async (e) => {
                e.preventDefault();
                setQBusy(true);
                setQErr(null);
                try {
                  const chosenModel = qModel === "__custom__" ? qCustomModel.trim() || undefined : qModel;
                  await handleCreateThread({
                    provider: qProvider,
                    model: chosenModel,
                    effort: qEffort,
                    permissionMode: qPerm,
                    repoRoot: qRepo.trim() || defaultCwd,
                    taskGroup: qTaskGroup.trim() || undefined,
                    createWorktree: qWorktree,
                    initialPrompt: qPrompt.trim() || undefined,
                  });
                  setQPrompt("");
                } catch (err) {
                  setQErr(err instanceof Error ? err.message : String(err));
                } finally {
                  setQBusy(false);
                }
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 16, letterSpacing: "-0.02em" }}>启动新的 AI 会话</strong>
                  <div style={{ fontSize: 12, color: "var(--ink-2)", marginTop: 2 }}>
                    每个 AI 聊天框可独立缩起，调用的浏览器 / SSH / 桌面 / 手机默认以框内小窗弹出，一键 ⤢ 展开大屏。
                  </div>
                </div>
                <span className="tag tag-green">零遥测</span>
              </div>

              <div className="engine-grid">
                {providers.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`engine-tile ${qProvider === p.id ? "selected" : ""}`}
                    onClick={() => setQProvider(p.id)}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <strong style={{ fontSize: 12.5 }}>{p.label}</strong>
                      <span className={`dot ${p.installed ? "dot-green" : "dot-muted"}`} />
                    </div>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-2)" }}>
                      {p.installed ? `${p.version || p.protocol} · ${p.models.length} models` : "未安装"}
                    </span>
                  </button>
                ))}
              </div>

              <div className="field-row">
                <div className="field" style={{ flex: 2 }}>
                  <label>模型 (Model)</label>
                  <select value={qModel} onChange={(e) => setQModel(e.target.value)}>
                    {qModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    <option value="__custom__">自定义模型 ID...</option>
                  </select>
                </div>
                <div className="field">
                  <label>Effort</label>
                  <select value={qEffort} onChange={(e) => setQEffort(e.target.value as EffortLevel)}>
                    {qEfforts.map((ef) => (
                      <option key={ef} value={ef}>
                        {ef}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>权限</label>
                  <select value={qPerm} onChange={(e) => setQPerm(e.target.value as PermissionMode)}>
                    <option value="default">询问</option>
                    <option value="acceptEdits">自动改文件</option>
                    <option value="plan">Plan</option>
                    <option value="bypass">Auto</option>
                  </select>
                </div>
              </div>

              {qModel === "__custom__" && (
                <div className="field">
                  <label>自定义模型 ID</label>
                  <input
                    value={qCustomModel}
                    onChange={(e) => setQCustomModel(e.target.value)}
                    placeholder="deepseek-v4-pro / claude-opus-4-6 / gpt-5.6"
                  />
                </div>
              )}

              <div className="field-row">
                <div className="field" style={{ flex: 2 }}>
                  <label>代码目录</label>
                  <input
                    value={qRepo}
                    onChange={(e) => setQRepo(e.target.value)}
                    placeholder="/Users/you/project"
                    required
                  />
                </div>
                <div className="field">
                  <label>任务组 (可选)</label>
                  <input
                    value={qTaskGroup}
                    onChange={(e) => setQTaskGroup(e.target.value)}
                    placeholder="如：登录态联调"
                  />
                </div>
              </div>

              <div className="field">
                <label>首条指令 (可选)</label>
                <textarea
                  rows={3}
                  value={qPrompt}
                  onChange={(e) => setQPrompt(e.target.value)}
                  placeholder="输入任务描述，或留空先打开聊天框..."
                />
              </div>

              {qErr && <div className="tag tag-red">{qErr}</div>}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-2)" }}>
                  <input
                    type="checkbox"
                    checked={qWorktree}
                    onChange={(e) => setQWorktree(e.target.checked)}
                  />
                  隔离 Git Worktree
                </label>
                <button type="submit" className="btn btn-pill" disabled={qBusy}>
                  {qBusy ? "启动中..." : "开始会话"}
                </button>
              </div>

              <div
                style={{
                  borderTop: "1px solid var(--hairline)",
                  paddingTop: 12,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-3)" }}>
                  已就绪登录态 Surfaces
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {surfaceAdapters.map((s) => (
                    <span key={s.id} className={`tag ${s.installed ? "tag-green" : ""}`}>
                      {s.kind} · {s.location}
                    </span>
                  ))}
                </div>
              </div>
            </form>
          </div>
        ) : (
          <>
            {openThreads.map((t) => (
              <AgentChatPane
                key={t.id}
                thread={t}
                collapsed={Boolean(collapsedByThread[t.id])}
                focused={focusedThreadId === t.id}
                events={eventsByThread[t.id] ?? []}
                approvals={approvals.filter((a) => a.threadId === t.id && a.status === "pending")}
                diff={diffByThread[t.id] ?? null}
                providers={providers}
                framesByBinding={framesByBinding}
                terminalByBinding={terminalByBinding}
                expandedSurfaceId={
                  expandedView?.type === "surface" && expandedView.threadId === t.id
                    ? expandedView.bindingId
                    : null
                }
                onFocus={() => setFocusedThreadId(t.id)}
                onToggleCollapse={() =>
                  setCollapsedByThread((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                }
                onCloseColumn={() => {
                  setOpenThreadIds((prev) => prev.filter((id) => id !== t.id));
                  setExpandedView((cur) => (cur?.threadId === t.id ? null : cur));
                }}
                onDeleteThread={async () => {
                  await api.deleteThread(t.id);
                }}
                onSendMessage={async (prompt, opts) => {
                  await api.sendMessage(t.id, prompt, opts);
                }}
                onInterrupt={async () => {
                  await api.interrupt(t.id);
                }}
                onResolveApproval={async (id: string, decision: ApprovalDecision) => {
                  await api.resolveApproval(id, decision);
                }}
                onHandoff={async (targetProvider, targetModel, instructions) => {
                  await api.handoff(t.id, { targetProvider, targetModel, instructions });
                }}
                onOpenAttachSurface={() => setAttachModalThreadId(t.id)}
                onExpandDiff={() => expandDiffToStage(t.id)}
                onExpandSurface={(bindingId) => expandSurfaceToStage(t.id, bindingId)}
                onSubscribeSurface={subscribeSurface}
                onUnsubscribeSurface={unsubscribeSurface}
                onSurfacePointer={sendPointer}
                onSurfaceKey={sendKey}
                onSurfaceTerminalInput={sendTerminalInput}
                onSurfaceAction={sendSurfaceAction}
                onDetachSurface={async (bindingId) => {
                  await api.detachSurface(bindingId);
                  setExpandedView((cur) =>
                    cur?.type === "surface" && cur.bindingId === bindingId ? null : cur,
                  );
                }}
              />
            ))}

            {/* FORM 2: Expanded Full-Stage Surface or Diff Panel (with owning AI collapsed to a 44px rail beside it) */}
            {expandedView && expandedThread && (
              <section className="expanded-stage">
                <div className="expanded-bar">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span className="tag tag-indigo">{expandedThread.provider}</span>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{expandedThread.title}</span>
                    <span style={{ color: "var(--ink-3)" }}>▸</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-2)" }}>
                      {expandedView.type === "diff"
                        ? "PR Inline Diff"
                        : expandedSurface
                          ? `${expandedSurface.title} (${expandedSurface.hostLabel})`
                          : "Surface"}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {expandedSurface && (
                      <>
                        {expandedSurface.controlOwner === "human" ? (
                          <button
                            className="btn btn-pill btn-xs"
                            onClick={() =>
                              sendSurfaceAction(expandedSurface.bindingId, { type: "resume_agent" })
                            }
                          >
                            交还 Agent
                          </button>
                        ) : (
                          <button
                            className="btn btn-xs"
                            onClick={() =>
                              sendSurfaceAction(expandedSurface.bindingId, {
                                type: "handoff_to_human",
                                reason: "用户在大屏展开模式接管操作",
                              })
                            }
                          >
                            接管操作
                          </button>
                        )}
                        {(expandedSurface.kind === "browser" || expandedSurface.kind === "desktop") && (
                          <button
                            className="btn btn-xs"
                            onClick={() =>
                              sendSurfaceAction(expandedSurface.bindingId, { type: "focus_native" })
                            }
                          >
                            ↗ 原生窗口
                          </button>
                        )}
                      </>
                    )}
                    <button className="btn btn-xs" onClick={restoreExpandedBackToChat}>
                      收回到聊天框 ⤡
                    </button>
                  </div>
                </div>

                {expandedView.type === "diff" ? (
                  <DiffReviewPane
                    thread={expandedThread}
                    diff={diffByThread[expandedThread.id] ?? null}
                    onRefresh={async () => {
                      const res = await api.getDiff(expandedThread.id);
                      setDiffByThread((prev) => ({ ...prev, [expandedThread.id]: res.diff }));
                    }}
                    onSendReview={async (comments: InlineReviewComment[], generalNote?: string) => {
                      await api.sendReview(expandedThread.id, comments, generalNote);
                      restoreExpandedBackToChat();
                    }}
                    onCommit={async (message) => {
                      const res = await api.commit(expandedThread.id, message);
                      setDiffByThread((prev) => ({ ...prev, [expandedThread.id]: res.diff }));
                    }}
                    onMergeWorktree={async (commitMessage) => {
                      await api.mergeWorktree(expandedThread.id, commitMessage, true);
                      setExpandedView(null);
                    }}
                  />
                ) : expandedSurface ? (
                  <SurfaceLiveBody
                    binding={expandedSurface}
                    frame={framesByBinding[expandedSurface.bindingId] ?? null}
                    terminalText={terminalByBinding[expandedSurface.bindingId] ?? ""}
                    onSubscribe={subscribeSurface}
                    onUnsubscribe={unsubscribeSurface}
                    onPointer={sendPointer}
                    onKey={sendKey}
                    onTerminalInput={sendTerminalInput}
                    onAction={sendSurfaceAction}
                  />
                ) : null}

                {/* Quick steer bar so user can keep instructing the owning AI without leaving expanded Surface/Diff */}
                <form
                  className="expanded-steer-bar"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!expandedSteerInput.trim()) return;
                    const text = expandedSteerInput.trim();
                    setExpandedSteerInput("");
                    await api.sendMessage(expandedThread.id, text);
                  }}
                >
                  <span className="tag">{expandedThread.provider}</span>
                  <input
                    value={expandedSteerInput}
                    onChange={(e) => setExpandedSteerInput(e.target.value)}
                    placeholder={`继续给「${expandedThread.title}」发指令（回车直接发送）...`}
                  />
                  <button type="submit" className="btn btn-pill btn-xs">
                    发送
                  </button>
                </form>
              </section>
            )}
          </>
        )}
      </main>

      {attachModalThread && (
        <AttachSurfaceModal
          threadId={attachModalThread.id}
          threadTitle={attachModalThread.title}
          cwd={attachModalThread.cwd}
          adapters={surfaceAdapters}
          onAttached={(binding, openExpanded) => {
            if (openExpanded) {
              expandSurfaceToStage(attachModalThread.id, binding.bindingId);
            }
          }}
          onClose={() => setAttachModalThreadId(null)}
        />
      )}

      {showPalette && (
        <CommandPalette
          threads={threads}
          onSelectThread={(id, addColumn) => openThreadInStage(id, { addColumn })}
          onToggleSidebarMode={() =>
            setSidebarMode((m) => (m === "directory" ? "task" : "directory"))
          }
          onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          onClose={() => setShowPalette(false)}
        />
      )}
    </div>
  );
}
