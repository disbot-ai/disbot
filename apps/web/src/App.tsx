import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  InlineReviewComment,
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
import { DiffReviewPane } from "./components/DiffReviewPane.js";
import { Sidebar } from "./components/Sidebar.js";
import { AttachSurfaceModal, SurfaceViewport } from "./components/SurfaceViewport.js";
import { ThreadView } from "./components/ThreadView.js";

export function App() {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [surfaceAdapters, setSurfaceAdapters] = useState<SurfaceAdapterInfo[]>([]);
  const [defaultCwd, setDefaultCwd] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [eventsByThread, setEventsByThread] = useState<Record<string, StoredEvent[]>>({});
  const [diffByThread, setDiffByThread] = useState<Record<string, WorkspaceDiff>>({});
  const [framesByBinding, setFramesByBinding] = useState<Record<string, SurfaceFrame>>({});
  const [terminalByBinding, setTerminalByBinding] = useState<Record<string, string>>({});
  const [rightTab, setRightTab] = useState<string>("diff");
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [mobilePane, setMobilePane] = useState<"inbox" | "thread" | "right">("thread");

  const socketRef = useRef<PilotSocket | null>(null);

  useEffect(() => {
    api
      .bootstrap()
      .then((data) => {
        setProviders(data.providers);
        setSurfaceAdapters(data.surfaces);
        setDefaultCwd(data.defaultCwd);
        setThreads(data.threads);
        setApprovals(data.pendingApprovals);
        if (data.threads[0]) setActiveThreadId(data.threads[0].id);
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
        setActiveThreadId((cur) => (cur === msg.threadId ? null : cur));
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

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  // Load history + diff when switching threads
  useEffect(() => {
    if (!activeThreadId) return;
    api
      .getEvents(activeThreadId)
      .then((res) => setEventsByThread((prev) => ({ ...prev, [activeThreadId]: res.events })))
      .catch(() => {});
    api
      .getDiff(activeThreadId)
      .then((res) => setDiffByThread((prev) => ({ ...prev, [activeThreadId]: res.diff })))
      .catch(() => {});
    setRightTab("diff");
  }, [activeThreadId]);

  const activeApprovals = useMemo(
    () => approvals.filter((a) => a.threadId === activeThreadId && a.status === "pending"),
    [approvals, activeThreadId],
  );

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

  const handleCreateThread = async (req: CreateThreadRequest) => {
    const { thread } = await api.createThread(req);
    setActiveThreadId(thread.id);
    setMobilePane("thread");
  };

  const activeSurface =
    activeThread?.surfaces.find((s) => s.bindingId === rightTab) ?? null;

  return (
    <div className="app-shell">
      <Sidebar
        providers={providers}
        threads={threads}
        activeThreadId={activeThreadId}
        defaultCwd={defaultCwd}
        onSelectThread={(id) => {
          setActiveThreadId(id);
          setMobilePane("thread");
        }}
        onCreateThread={handleCreateThread}
        className={mobilePane !== "inbox" ? "mobile-hidden" : ""}
      />

      <ThreadView
        thread={activeThread}
        events={activeThreadId ? (eventsByThread[activeThreadId] ?? []) : []}
        approvals={activeApprovals}
        providers={providers}
        defaultCwd={defaultCwd}
        onCreateThread={handleCreateThread}
        onSendMessage={async (prompt, opts) => {
          if (activeThreadId) await api.sendMessage(activeThreadId, prompt, opts);
        }}
        onInterrupt={async () => {
          if (activeThreadId) await api.interrupt(activeThreadId);
        }}
        onResolveApproval={async (id: string, decision: ApprovalDecision) => {
          await api.resolveApproval(id, decision);
        }}
        onHandoff={async (targetProvider: ProviderId, targetModel?: string, instructions?: string) => {
          if (activeThreadId) {
            await api.handoff(activeThreadId, { targetProvider, targetModel, instructions });
          }
        }}
        onDeleteThread={async () => {
          if (activeThreadId) await api.deleteThread(activeThreadId);
        }}
        onOpenAttachSurface={() => setShowAttachModal(true)}
        className={mobilePane !== "thread" ? "mobile-hidden" : ""}
      />

      <aside className={`pane ${mobilePane !== "right" ? "mobile-hidden" : ""}`}>
        {activeThread ? (
          <>
            <div className="pane-header">
              <div className="tab-bar">
                <button
                  className={`tab-btn ${rightTab === "diff" ? "active" : ""}`}
                  onClick={() => setRightTab("diff")}
                >
                  Diff Review
                  {(diffByThread[activeThread.id]?.files.length ?? 0) > 0 && (
                    <span className="pill pill-accent">
                      {diffByThread[activeThread.id]?.files.length}
                    </span>
                  )}
                </button>
                {activeThread.surfaces.map((s) => (
                  <button
                    key={s.bindingId}
                    className={`tab-btn ${rightTab === s.bindingId ? "active" : ""}`}
                    onClick={() => setRightTab(s.bindingId)}
                  >
                    <span>{s.title}</span>
                    {s.controlOwner === "human" && <span className="status-dot dot-warn" />}
                  </button>
                ))}
              </div>
              <button className="btn btn-sm" onClick={() => setShowAttachModal(true)}>
                + Surface
              </button>
            </div>

            {rightTab === "diff" || !activeSurface ? (
              <DiffReviewPane
                thread={activeThread}
                diff={diffByThread[activeThread.id] ?? null}
                onRefresh={async () => {
                  const res = await api.getDiff(activeThread.id);
                  setDiffByThread((prev) => ({ ...prev, [activeThread.id]: res.diff }));
                }}
                onSendReview={async (comments: InlineReviewComment[], generalNote?: string) => {
                  await api.sendReview(activeThread.id, comments, generalNote);
                }}
                onCommit={async (message) => {
                  const res = await api.commit(activeThread.id, message);
                  setDiffByThread((prev) => ({ ...prev, [activeThread.id]: res.diff }));
                }}
                onMergeWorktree={async (commitMessage) => {
                  await api.mergeWorktree(activeThread.id, commitMessage, true);
                }}
              />
            ) : (
              <SurfaceViewport
                binding={activeSurface}
                frame={framesByBinding[activeSurface.bindingId] ?? null}
                terminalText={terminalByBinding[activeSurface.bindingId] ?? ""}
                onSubscribe={subscribeSurface}
                onUnsubscribe={unsubscribeSurface}
                onPointer={sendPointer}
                onKey={sendKey}
                onTerminalInput={sendTerminalInput}
                onAction={sendSurfaceAction}
                onDetach={async (bindingId) => {
                  await api.detachSurface(bindingId);
                  setRightTab("diff");
                }}
              />
            )}
          </>
        ) : (
          <div className="empty-state">
            <strong style={{ fontSize: 15, color: "var(--ink)" }}>Unified Logged-In Surfaces</strong>
            <div style={{ fontSize: 12.5, maxWidth: 380 }}>
              Once you start a thread, review PR-style inline diffs or open any of these surfaces
              directly inside this pane (shared across all 3+1 engines via MCP):
            </div>
            <div className="surface-overview-list">
              {surfaceAdapters.map((s) => (
                <div key={s.id} className="surface-overview-card">
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 13, color: "var(--ink)" }}>{s.label}</div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", fontFamily: "var(--font-mono)" }}>
                      {s.kind} · {s.location} · {s.renderMode}
                    </div>
                  </div>
                  <span className={`pill ${s.installed ? "pill-ok" : ""}`}>
                    {s.installed ? "Ready" : "Optional"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>

      <nav className="mobile-nav">
        <button className={mobilePane === "inbox" ? "active" : ""} onClick={() => setMobilePane("inbox")}>
          Inbox ({threads.length})
        </button>
        <button className={mobilePane === "thread" ? "active" : ""} onClick={() => setMobilePane("thread")}>
          Thread
        </button>
        <button className={mobilePane === "right" ? "active" : ""} onClick={() => setMobilePane("right")}>
          Diff &amp; Surfaces
        </button>
      </nav>

      {showAttachModal && activeThread && (
        <AttachSurfaceModal
          threadId={activeThread.id}
          cwd={activeThread.cwd}
          adapters={surfaceAdapters}
          onAttached={(binding) => {
            setRightTab(binding.bindingId);
            setMobilePane("right");
          }}
          onClose={() => setShowAttachModal(false)}
        />
      )}
    </div>
  );
}
