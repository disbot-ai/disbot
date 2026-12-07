import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  InlineReviewComment,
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
import { DiffReviewPane } from "./components/DiffReviewPane.js";
import { InboxView } from "./components/InboxView.js";
import { NewSessionPanel } from "./components/NewSessionPanel.js";
import { Sidebar } from "./components/Sidebar.js";
import {
  ExpandedSurfaceColumn,
  SoftwareAttachModal,
  type SurfaceViewState,
} from "./components/SurfaceViewport.js";

type ActiveView = "new" | "inbox" | "workspace";

export function App() {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [surfaceAdapters, setSurfaceAdapters] = useState<SurfaceAdapterInfo[]>([]);
  const [defaultCwd, setDefaultCwd] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);

  // Minimal 4-component workspace state
  const [activeView, setActiveView] = useState<ActiveView>("new");
  const [newPresetRepo, setNewPresetRepo] = useState<string | undefined>(undefined);
  const [openThreadIds, setOpenThreadIds] = useState<string[]>([]);
  const [collapsedByThread, setCollapsedByThread] = useState<Record<string, boolean>>({});
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);

  // 3-state Web 栏 & 软件栏 visibility per surface binding: expanded <-> popover <-> hidden
  const [surfaceStateByBinding, setSurfaceStateByBinding] = useState<
    Record<string, SurfaceViewState>
  >({});
  const [expandedDiffThreadId, setExpandedDiffThreadId] = useState<string | null>(null);
  const [softwareModalThreadId, setSoftwareModalThreadId] = useState<string | null>(null);
  const [webAttachingByThread, setWebAttachingByThread] = useState<Record<string, boolean>>({});

  // Live data caches
  const [eventsByThread, setEventsByThread] = useState<Record<string, StoredEvent[]>>({});
  const [diffByThread, setDiffByThread] = useState<Record<string, WorkspaceDiff>>({});
  const [framesByBinding, setFramesByBinding] = useState<Record<string, SurfaceFrame>>({});
  const [terminalByBinding, setTerminalByBinding] = useState<Record<string, string>>({});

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
        // If an agent requests human takeover on a hidden surface, gently pop it back up as a glass popover
        for (const s of msg.thread.surfaces) {
          if (s.controlOwner === "human") {
            setSurfaceStateByBinding((prev) =>
              prev[s.bindingId] === "hidden" ? { ...prev, [s.bindingId]: "popover" } : prev,
            );
          }
        }
      } else if (msg.type === "thread.deleted") {
        setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
        setOpenThreadIds((prev) => {
          const next = prev.filter((id) => id !== msg.threadId);
          if (next.length === 0) setActiveView("new");
          return next;
        });
        setFocusedThreadId((cur) => (cur === msg.threadId ? null : cur));
        setExpandedDiffThreadId((cur) => (cur === msg.threadId ? null : cur));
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

  // Load history + diff for every open thread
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
    setActiveView("workspace");
    setFocusedThreadId(id);
    setCollapsedByThread((prev) => ({ ...prev, [id]: false }));
    setOpenThreadIds((prev) => {
      if (prev.includes(id)) return prev;
      if (opts?.addColumn) return [...prev, id];
      return prev.length === 0 ? [id] : [...prev.filter((x) => collapsedByThread[x]), id];
    });
  };

  const handleOpenPersonal = async () => {
    const existing = threads.find((t) => t.kind === "personal");
    if (existing) {
      openThreadInStage(existing.id);
      return;
    }
    try {
      const { thread } = await api.openPersonalAgent();
      setThreads((prev) => (prev.some((t) => t.id === thread.id) ? prev : [thread, ...prev]));
      openThreadInStage(thread.id);
    } catch {
      // ignore transient error
    }
  };

  const handleCreateThread = async (req: CreateThreadRequest) => {
    const { thread } = await api.createThread(req);
    setThreads((prev) => (prev.some((t) => t.id === thread.id) ? prev : [thread, ...prev]));
    setOpenThreadIds((prev) => (prev.includes(thread.id) ? prev : [...prev, thread.id]));
    setCollapsedByThread((prev) => ({ ...prev, [thread.id]: false }));
    setFocusedThreadId(thread.id);
    setNewPresetRepo(undefined);
    setActiveView("workspace");
  };

  const setSurfaceState = (bindingId: string, state: SurfaceViewState) => {
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: state }));
  };

  const handleClickWeb = async (thread: Thread) => {
    const webSurf = thread.surfaces.find((s) => s.kind === "browser");
    if (webSurf) {
      const cur = surfaceStateByBinding[webSurf.bindingId] ?? "popover";
      const next: SurfaceViewState =
        cur === "hidden" ? "popover" : cur === "popover" ? "expanded" : "hidden";
      setSurfaceState(webSurf.bindingId, next);
      return;
    }

    if (webAttachingByThread[thread.id]) return;
    setWebAttachingByThread((prev) => ({ ...prev, [thread.id]: true }));
    try {
      const { binding } = await api.attachSurface(thread.id, {
        adapterId: "ego-browser",
        targetId: "ego-logged-in-space",
        policy: "approve_actions",
        initialUrl: "https://github.com",
      });
      setSurfaceState(binding.bindingId, "popover");
    } finally {
      setWebAttachingByThread((prev) => ({ ...prev, [thread.id]: false }));
    }
  };

  const handleClickSoftware = (thread: Thread) => {
    const appSurfs = thread.surfaces.filter((s) => s.kind !== "browser");
    if (
      appSurfs.length > 0 &&
      appSurfs.every((s) => (surfaceStateByBinding[s.bindingId] ?? "popover") === "hidden")
    ) {
      // 1-click re-summon the most recent hidden software popover
      const latest = appSurfs[appSurfs.length - 1]!;
      setSurfaceState(latest.bindingId, "popover");
      return;
    }
    setSoftwareModalThreadId(thread.id);
  };

  const handleDetachSurface = async (bindingId: string) => {
    await api.detachSurface(bindingId);
    setSurfaceStateByBinding((prev) => {
      const copy = { ...prev };
      delete copy[bindingId];
      return copy;
    });
  };

  const personalThread = useMemo(
    () => threads.find((t) => t.kind === "personal") ?? null,
    [threads],
  );

  const threadsById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === "pending"),
    [approvals],
  );

  const reviewThreads = useMemo(
    () => threads.filter((t) => t.attentionBucket === "ready_for_review"),
    [threads],
  );

  const inboxCount = pendingApprovals.length + reviewThreads.length;

  const openThreads = useMemo(
    () =>
      openThreadIds
        .map((id) => threadsById.get(id))
        .filter((t): t is Thread => Boolean(t)),
    [openThreadIds, threadsById],
  );

  const softwareModalThread = softwareModalThreadId
    ? threadsById.get(softwareModalThreadId) ?? null
    : null;

  return (
    <div className="disbot-shell">
      <Sidebar
        threads={threads}
        personalThread={personalThread}
        inboxCount={inboxCount}
        activeView={activeView}
        openThreadIds={openThreadIds}
        focusedThreadId={focusedThreadId}
        onOpenPersonal={handleOpenPersonal}
        onOpenInbox={() => setActiveView("inbox")}
        onOpenNew={(presetRepo) => {
          setNewPresetRepo(presetRepo);
          setActiveView("new");
        }}
        onOpenThread={openThreadInStage}
      />

      <main className="workspace-stage">
        {activeView === "inbox" ? (
          <InboxView
            approvals={pendingApprovals}
            reviewThreads={reviewThreads}
            threadsById={threadsById}
            onResolveApproval={async (id: string, decision: ApprovalDecision) => {
              await api.resolveApproval(id, decision);
            }}
            onOpenThread={(tid) => openThreadInStage(tid)}
          />
        ) : activeView === "new" || openThreads.length === 0 ? (
          <NewSessionPanel
            providers={providers}
            defaultCwd={defaultCwd}
            presetRepo={newPresetRepo}
            onCreate={handleCreateThread}
          />
        ) : (
          openThreads.map((t) => {
            const expandedSurfaces = t.surfaces.filter(
              (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") === "expanded",
            );
            const showDiffBar = expandedDiffThreadId === t.id;

            return (
              <Fragment key={t.id}>
                <AgentChatPane
                  thread={t}
                  collapsed={Boolean(collapsedByThread[t.id])}
                  events={eventsByThread[t.id] ?? []}
                  approvals={pendingApprovals.filter((a) => a.threadId === t.id)}
                  diff={diffByThread[t.id] ?? null}
                  isDiffExpanded={showDiffBar}
                  providers={providers}
                  framesByBinding={framesByBinding}
                  terminalByBinding={terminalByBinding}
                  surfaceStateByBinding={surfaceStateByBinding}
                  webAttaching={Boolean(webAttachingByThread[t.id])}
                  onFocus={() => setFocusedThreadId(t.id)}
                  onToggleCollapse={() =>
                    setCollapsedByThread((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                  }
                  onCloseColumn={() => {
                    setOpenThreadIds((prev) => {
                      const next = prev.filter((id) => id !== t.id);
                      if (next.length === 0) setActiveView("new");
                      return next;
                    });
                    if (expandedDiffThreadId === t.id) setExpandedDiffThreadId(null);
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
                  onClickWeb={() => void handleClickWeb(t)}
                  onClickSoftware={() => handleClickSoftware(t)}
                  onToggleDiff={() => {
                    setExpandedDiffThreadId((cur) => (cur === t.id ? null : t.id));
                    api
                      .getDiff(t.id)
                      .then((res) => setDiffByThread((prev) => ({ ...prev, [t.id]: res.diff })))
                      .catch(() => {});
                  }}
                  onSetSurfaceState={setSurfaceState}
                  onSubscribeSurface={subscribeSurface}
                  onUnsubscribeSurface={unsubscribeSurface}
                  onSurfacePointer={sendPointer}
                  onSurfaceKey={sendKey}
                  onSurfaceTerminalInput={sendTerminalInput}
                  onSurfaceAction={sendSurfaceAction}
                />

                {/* State 1: Expanded Web 栏 / 软件栏 columns beside their owning AI chat */}
                {expandedSurfaces.map((s) => (
                  <ExpandedSurfaceColumn
                    key={s.bindingId}
                    binding={s}
                    threadTitle={t.title}
                    frame={framesByBinding[s.bindingId] ?? null}
                    terminalText={terminalByBinding[s.bindingId] ?? ""}
                    onShrinkToPopover={() => setSurfaceState(s.bindingId, "popover")}
                    onHide={() => setSurfaceState(s.bindingId, "hidden")}
                    onDetach={handleDetachSurface}
                    onSubscribe={subscribeSurface}
                    onUnsubscribe={unsubscribeSurface}
                    onPointer={sendPointer}
                    onKey={sendKey}
                    onTerminalInput={sendTerminalInput}
                    onAction={sendSurfaceAction}
                  />
                ))}

                {/* Conditional Expanded Diff column */}
                {showDiffBar && (
                  <section className="expanded-bar-column">
                    <header className="glass-nav scrolled">
                      <div className="chat-title-group">
                        <span className="status-dot dot-accent" />
                        <span className="chat-title">Diff</span>
                        <span className="chat-subtitle">{t.title}</span>
                      </div>
                      <div className="chat-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setExpandedDiffThreadId(null)}
                        >
                          收起
                        </button>
                      </div>
                    </header>
                    <DiffReviewPane
                      thread={t}
                      diff={diffByThread[t.id] ?? null}
                      onRefresh={async () => {
                        const res = await api.getDiff(t.id);
                        setDiffByThread((prev) => ({ ...prev, [t.id]: res.diff }));
                      }}
                      onSendReview={async (comments: InlineReviewComment[], generalNote?: string) => {
                        await api.sendReview(t.id, comments, generalNote);
                        setExpandedDiffThreadId(null);
                      }}
                      onCommit={async (message) => {
                        const res = await api.commit(t.id, message);
                        setDiffByThread((prev) => ({ ...prev, [t.id]: res.diff }));
                      }}
                      onMergeWorktree={async (commitMessage) => {
                        await api.mergeWorktree(t.id, commitMessage, true);
                        setExpandedDiffThreadId(null);
                      }}
                    />
                  </section>
                )}
              </Fragment>
            );
          })
        )}
      </main>

      {softwareModalThread && (
        <SoftwareAttachModal
          threadId={softwareModalThread.id}
          cwd={softwareModalThread.cwd}
          adapters={surfaceAdapters}
          existingBindings={softwareModalThread.surfaces.filter((s) => s.kind !== "browser")}
          surfaceStateByBinding={surfaceStateByBinding}
          onChangeState={setSurfaceState}
          onDetach={handleDetachSurface}
          onAttached={(binding) => setSurfaceState(binding.bindingId, "popover")}
          onClose={() => setSoftwareModalThreadId(null)}
        />
      )}
    </div>
  );
}
