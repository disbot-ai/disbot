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
import { getDesktopBridge } from "./desktopBridge.js";
import { SidebarLeftIcon, SidebarRightIcon } from "./components/Icons.js";
import { NewSessionModal, NewSessionPanel } from "./components/NewSessionPanel.js";
import { ProviderAuthModal } from "./components/ProviderAuthModal.js";
import { RightDrawer, type RightDrawerTab } from "./components/RightDrawer.js";
import { Sidebar } from "./components/Sidebar.js";
import { SplitPaneWorkspace } from "./components/SplitPaneWorkspace.js";
import {
  FullscreenSurfaceStage,
  SoftwareAttachModal,
  type SurfaceViewState,
} from "./components/SurfaceViewport.js";
import {
  chatTabId,
  closeTabInLayout,
  diffTabId,
  findLeaf,
  findTabLocation,
  getAllLeaves,
  moveTabToDropZone,
  openTabInLayout,
  removeTabsByPredicate,
  setActiveTab,
  surfaceTabId,
  toggleLeafCollapse,
  updateSplitRatio,
  type DropZone,
  type LayoutNode,
  type TabItem,
} from "./layoutTree.js";

function findTopLeftLeafId(node: LayoutNode | null): string | null {
  if (!node) return null;
  if (node.type === "leaf") return node.id;
  return findTopLeftLeafId(node.first);
}

function findTopRightLeafId(node: LayoutNode | null): string | null {
  if (!node) return null;
  if (node.type === "leaf") return node.id;
  return node.direction === "horizontal"
    ? findTopRightLeafId(node.second)
    : findTopRightLeafId(node.first);
}

function getInitialTheme(): "light" | "dark" {
  try {
    const saved = window.localStorage.getItem("disbot:theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(getInitialTheme);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [surfaceAdapters, setSurfaceAdapters] = useState<SurfaceAdapterInfo[]>([]);
  const [defaultCwd, setDefaultCwd] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);

  // Orca 3-zone shell state: collapsible Left Sidebar + Recursive Split Panes + Toggleable Right Drawer
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [rightDrawerTab, setRightDrawerTab] = useState<RightDrawerTab>("inbox");

  const [layout, setLayout] = useState<LayoutNode | null>(null);
  const [focusedLeafId, setFocusedLeafId] = useState<string | null>(null);

  const [newModal, setNewModal] = useState<{
    kind?: "project" | "personal";
    presetRepo?: string;
    targetLeafId?: string | null;
    splitDirection?: "horizontal" | "vertical";
  } | null>(null);

  const [surfaceStateByBinding, setSurfaceStateByBinding] = useState<
    Record<string, SurfaceViewState>
  >({});
  const [softwareModalThreadId, setSoftwareModalThreadId] = useState<string | null>(null);
  const [authModalProviderId, setAuthModalProviderId] = useState<ProviderId | null>(null);
  const [webAttachingByThread, setWebAttachingByThread] = useState<Record<string, boolean>>({});

  const [eventsByThread, setEventsByThread] = useState<Record<string, StoredEvent[]>>({});
  const [diffByThread, setDiffByThread] = useState<Record<string, WorkspaceDiff>>({});
  const [framesByBinding, setFramesByBinding] = useState<Record<string, SurfaceFrame>>({});
  const [terminalByBinding, setTerminalByBinding] = useState<Record<string, string>>({});

  const socketRef = useRef<PilotSocket | null>(null);
  const pendingEventsRef = useRef<StoredEvent[]>([]);
  const eventFlushRafRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem("disbot:theme", theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    document.documentElement.setAttribute("data-desktop", desktop.platform);
  }, []);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    void desktop.web
      .setOccluded(Boolean(newModal || softwareModalThreadId || authModalProviderId))
      .catch(() => {});
  }, [newModal, softwareModalThreadId, authModalProviderId]);

  useEffect(() => {
    const seedSurfaceStates = (
      loadedThreads: Thread[],
      loadedApprovals: ApprovalRequest[],
    ) => {
      const handoffThreads = new Set(
        loadedApprovals
          .filter((a) => a.status === "pending" && a.kind === "surface_handoff")
          .map((a) => a.threadId),
      );
      setSurfaceStateByBinding((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const t of loadedThreads) {
          for (const s of t.surfaces) {
            if (!(s.bindingId in next)) {
              next[s.bindingId] = handoffThreads.has(t.id) ? "popover" : "hidden";
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    };

    api
      .bootstrap()
      .then((data) => {
        setProviders(data.providers);
        setSurfaceAdapters(data.surfaces);
        setDefaultCwd(data.defaultCwd);
        setThreads(data.threads);
        setApprovals(data.pendingApprovals);
        seedSurfaceStates(data.threads, data.pendingApprovals);
      })
      .catch(() => {});

    const sock = new PilotSocket((msg: WsServerMessage) => {
      if (msg.type === "hello") {
        setProviders(msg.providers);
        setSurfaceAdapters(msg.surfaces);
        setThreads(msg.threads);
        setApprovals(msg.pendingApprovals);
        seedSurfaceStates(msg.threads, msg.pendingApprovals);
      } else if (msg.type === "providers.updated") {
        setProviders(msg.providers);
      } else if (msg.type === "thread.updated") {
        setThreads((prev) => {
          const exists = prev.some((t) => t.id === msg.thread.id);
          return exists
            ? prev.map((t) => (t.id === msg.thread.id ? msg.thread : t))
            : [msg.thread, ...prev];
        });
      } else if (msg.type === "thread.deleted") {
        setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
        setLayout((cur) => removeTabsByPredicate(cur, (tab) => tab.threadId === msg.threadId));
      } else if (msg.type === "thread.event") {
        pendingEventsRef.current.push(msg.event);
        if (eventFlushRafRef.current === null) {
          eventFlushRafRef.current = window.requestAnimationFrame(() => {
            eventFlushRafRef.current = null;
            const batch = pendingEventsRef.current;
            pendingEventsRef.current = [];
            if (batch.length === 0) return;

            setEventsByThread((prev) => {
              let next: Record<string, StoredEvent[]> | null = null;
              for (const ev of batch) {
                const tid = ev.threadId;
                const base = (next ?? prev)[tid] ?? [];
                const tail = base[base.length - 1];

                // Fast O(1) path: update coalesced tail delta (same seq)
                if (tail && tail.seq === ev.seq) {
                  if (
                    (tail.event.type === "message.delta" &&
                      ev.event.type === "message.delta" &&
                      ev.event.text.length < tail.event.text.length) ||
                    (tail.event.type === "thinking.delta" &&
                      ev.event.type === "thinking.delta" &&
                      ev.event.text.length < tail.event.text.length)
                  ) {
                    continue;
                  }
                  const copy = base.slice();
                  copy[copy.length - 1] = ev;
                  if (!next) next = { ...prev };
                  next[tid] = copy;
                  continue;
                }

                const existingIdx = base.findIndex((e) => e.seq === ev.seq);
                if (existingIdx !== -1) {
                  const existing = base[existingIdx]!;
                  if (
                    (existing.event.type === "message.delta" &&
                      ev.event.type === "message.delta" &&
                      ev.event.text.length <= existing.event.text.length) ||
                    (existing.event.type === "thinking.delta" &&
                      ev.event.type === "thinking.delta" &&
                      ev.event.text.length <= existing.event.text.length)
                  ) {
                    continue;
                  }
                  const copy = base.slice();
                  copy[existingIdx] = ev;
                  if (!next) next = { ...prev };
                  next[tid] = copy;
                  continue;
                }

                if (!next) next = { ...prev };
                next[tid] = [...base, ev];
              }
              return next ?? prev;
            });
          });
        }
      } else if (msg.type === "approval.created") {
        setApprovals((prev) =>
          prev.some((a) => a.id === msg.approval.id) ? prev : [...prev, msg.approval],
        );
        // Only pop out a hidden surface when the Agent explicitly requests human handoff
        if (msg.approval.kind === "surface_handoff") {
          setThreads((currentThreads) => {
            const owner = currentThreads.find((t) => t.id === msg.approval.threadId);
            if (owner) {
              setSurfaceStateByBinding((prev) => {
                const next = { ...prev };
                let changed = false;
                for (const s of owner.surfaces) {
                  if (
                    s.controlOwner === "human" &&
                    (!next[s.bindingId] || next[s.bindingId] === "hidden")
                  ) {
                    next[s.bindingId] = "popover";
                    changed = true;
                  }
                }
                return changed ? next : prev;
              });
            }
            return currentThreads;
          });
        }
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
    return () => {
      if (eventFlushRafRef.current !== null) {
        window.cancelAnimationFrame(eventFlushRafRef.current);
        eventFlushRafRef.current = null;
      }
      pendingEventsRef.current = [];
      sock.dispose();
    };
  }, []);

  const openThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const leaf of getAllLeaves(layout)) {
      for (const tab of leaf.tabs) ids.add(tab.threadId);
    }
    return [...ids];
  }, [layout]);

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

  const exitAnyFullscreen = useCallback((nextState: "popover" | "expanded" = "popover") => {
    setSurfaceStateByBinding((prev) => {
      let changed = false;
      const copy = { ...prev };
      for (const [bid, st] of Object.entries(copy)) {
        if (st === "fullscreen") {
          copy[bid] = nextState;
          changed = true;
        }
      }
      return changed ? copy : prev;
    });
  }, []);

  const openThreadTab = (
    threadId: string,
    opts?: { targetLeafId?: string | null; split?: "horizontal" | "vertical" },
  ) => {
    exitAnyFullscreen("popover");
    const tab: TabItem = { id: chatTabId(threadId), kind: "chat", threadId };
    setLayout((prev) => {
      const res = openTabInLayout(prev, tab, {
        targetLeafId: opts?.targetLeafId ?? focusedLeafId,
        splitDirection: opts?.split,
      });
      setFocusedLeafId(res.leafId);
      return res.root;
    });
  };

  const handleCreatePersonal = () => {
    setNewModal({ kind: "personal", targetLeafId: focusedLeafId });
  };

  const handleOpenNew = (
    presetRepo?: string,
    targetLeafId?: string | null,
    splitDirection?: "horizontal" | "vertical",
  ) => {
    exitAnyFullscreen("popover");
    if (layout) {
      setNewModal({
        kind: "project",
        presetRepo,
        targetLeafId: targetLeafId ?? focusedLeafId,
        splitDirection,
      });
    } else {
      setNewModal(null);
    }
  };

  const handleCreateThread = async (
    req: CreateThreadRequest,
    opts: { splitRight: boolean },
  ) => {
    const { thread } = await api.createThread(req);
    setThreads((prev) => (prev.some((t) => t.id === thread.id) ? prev : [thread, ...prev]));
    const splitDir = newModal?.splitDirection ?? (opts.splitRight ? "horizontal" : undefined);
    openThreadTab(thread.id, {
      targetLeafId: newModal?.targetLeafId ?? focusedLeafId,
      split: splitDir,
    });
    setNewModal(null);
  };

  const expandSurfaceToSplit = (threadId: string, bindingId: string, sourceLeafId?: string | null) => {
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: "expanded" }));
    const tab: TabItem = { id: surfaceTabId(bindingId), kind: "surface", threadId, bindingId };
    setLayout((prev) => {
      const chatLoc = findTabLocation(prev, chatTabId(threadId));
      const res = openTabInLayout(prev, tab, {
        targetLeafId: sourceLeafId ?? chatLoc?.leafId ?? focusedLeafId,
        splitDirection: "horizontal",
      });
      setFocusedLeafId(res.leafId);
      return res.root;
    });
  };

  const fullscreenSurfaceToStage = (threadId: string, bindingId: string) => {
    setSurfaceStateByBinding((prev) => {
      const copy: Record<string, SurfaceViewState> = {};
      for (const [k, v] of Object.entries(prev)) {
        copy[k] = v === "fullscreen" && k !== bindingId ? "popover" : v;
      }
      copy[bindingId] = "fullscreen";
      return copy;
    });
    // Ensure the owning thread chat tab exists underneath so exiting fullscreen returns cleanly
    setLayout((prev) => {
      const cleaned = closeTabInLayout(prev, surfaceTabId(bindingId));
      if (findTabLocation(cleaned, chatTabId(threadId))) return cleaned;
      const res = openTabInLayout(
        cleaned,
        { id: chatTabId(threadId), kind: "chat", threadId },
        { targetLeafId: focusedLeafId },
      );
      setFocusedLeafId(res.leafId);
      return res.root;
    });
  };

  const shrinkSurfaceToPopover = (bindingId: string) => {
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: "popover" }));
    setLayout((prev) => closeTabInLayout(prev, surfaceTabId(bindingId)));
  };

  const hideSurface = (bindingId: string) => {
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: "hidden" }));
    setLayout((prev) => closeTabInLayout(prev, surfaceTabId(bindingId)));
  };

  const handleDetachSurface = async (bindingId: string) => {
    const desktop = getDesktopBridge();
    if (desktop) {
      void desktop.web.destroy(bindingId).catch(() => {});
    }
    await api.detachSurface(bindingId);
    setLayout((prev) => closeTabInLayout(prev, surfaceTabId(bindingId)));
    setSurfaceStateByBinding((prev) => {
      const copy = { ...prev };
      delete copy[bindingId];
      return copy;
    });
  };

  const handleClickWeb = async (thread: Thread, leafId: string) => {
    const webSurf = thread.surfaces.find((s) => s.kind === "browser");
    if (webSurf) {
      const cur = surfaceStateByBinding[webSurf.bindingId] ?? "hidden";
      if (cur === "hidden") {
        setSurfaceStateByBinding((prev) => ({ ...prev, [webSurf.bindingId]: "popover" }));
      } else if (cur === "popover") {
        expandSurfaceToSplit(thread.id, webSurf.bindingId, leafId);
      } else {
        hideSurface(webSurf.bindingId);
      }
      return;
    }

    if (webAttachingByThread[thread.id]) return;
    setWebAttachingByThread((prev) => ({ ...prev, [thread.id]: true }));
    try {
      const desktop = getDesktopBridge();
      const { binding } = await api.attachSurface(thread.id, {
        adapterId: desktop ? "electron-webview" : "ego-browser",
        targetId: desktop ? "disbot-chromium-profile" : "ego-logged-in-space",
        policy: "approve_actions",
        initialUrl: "https://github.com",
      });
      setSurfaceStateByBinding((prev) => ({ ...prev, [binding.bindingId]: "popover" }));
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
      const latest = appSurfs[appSurfs.length - 1]!;
      setSurfaceStateByBinding((prev) => ({ ...prev, [latest.bindingId]: "popover" }));
      return;
    }
    setSoftwareModalThreadId(thread.id);
  };

  const handleFocusSurface = (threadId: string, bindingId: string) => {
    const state = surfaceStateByBinding[bindingId] ?? "hidden";
    if (state === "fullscreen") return;
    if (state === "expanded") {
      exitAnyFullscreen("popover");
      const loc = findTabLocation(layout, surfaceTabId(bindingId));
      if (loc) {
        setFocusedLeafId(loc.leafId);
        setLayout((prev) => setActiveTab(prev, loc.leafId, surfaceTabId(bindingId)));
      } else {
        expandSurfaceToSplit(threadId, bindingId);
      }
      return;
    }
    openThreadTab(threadId);
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: "popover" }));
  };

  const handleCloseTab = (tab: TabItem) => {
    if (tab.kind === "surface") {
      hideSurface(tab.bindingId);
      return;
    }
    setLayout((prev) => closeTabInLayout(prev, tab.id));
  };

  const threadsById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === "pending"),
    [approvals],
  );
  const reviewThreads = useMemo(
    () => threads.filter((t) => t.attentionBucket === "ready_for_review"),
    [threads],
  );
  const attentionCountByThread = useMemo(() => {
    const map: Record<string, number> = {};
    for (const a of pendingApprovals) {
      map[a.threadId] = (map[a.threadId] ?? 0) + 1;
    }
    return map;
  }, [pendingApprovals]);
  const inboxCount = pendingApprovals.length + reviewThreads.length;

  const activeFullscreen = useMemo(() => {
    for (const t of threads) {
      for (const s of t.surfaces) {
        if (surfaceStateByBinding[s.bindingId] === "fullscreen") {
          return { thread: t, binding: s };
        }
      }
    }
    return null;
  }, [threads, surfaceStateByBinding]);

  useEffect(() => {
    if (!activeFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        exitAnyFullscreen("popover");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFullscreen, exitAnyFullscreen]);

  const focusedThread = useMemo(() => {
    const leaf =
      (focusedLeafId ? findLeaf(layout, focusedLeafId) : null) ?? getAllLeaves(layout)[0] ?? null;
    if (!leaf) return null;
    const tab = leaf.tabs.find((t) => t.id === leaf.activeTabId) ?? leaf.tabs[0];
    return tab ? threadsById.get(tab.threadId) ?? null : null;
  }, [layout, focusedLeafId, threadsById]);

  const topLeftLeafId = useMemo(() => findTopLeftLeafId(layout), [layout]);
  const topRightLeafId = useMemo(() => findTopRightLeafId(layout), [layout]);

  const softwareModalThread = softwareModalThreadId
    ? threadsById.get(softwareModalThreadId) ?? null
    : null;

  return (
    <div className="disbot-shell">
      {!sidebarCollapsed && (
        <Sidebar
          threads={threads}
          diffByThread={diffByThread}
          inboxCount={inboxCount}
          attentionCountByThread={attentionCountByThread}
          inboxDrawerOpen={rightDrawerOpen && rightDrawerTab === "inbox"}
          activeThreadId={activeFullscreen?.thread.id ?? focusedThread?.id ?? null}
          hasOpenPanes={Boolean(layout)}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          onToggleCollapse={() => setSidebarCollapsed(true)}
          onCreatePersonal={handleCreatePersonal}
          onFocusSurface={handleFocusSurface}
          onToggleInbox={() => {
            if (rightDrawerOpen && rightDrawerTab === "inbox") {
              setRightDrawerOpen(false);
            } else {
              setRightDrawerTab("inbox");
              setRightDrawerOpen(true);
            }
          }}
          onOpenNew={(presetRepo) => handleOpenNew(presetRepo)}
          onOpenThread={(id, opts) => openThreadTab(id, { split: opts?.split })}
        />
      )}

      <main className="workspace-main">
        {activeFullscreen ? (
          <FullscreenSurfaceStage
            binding={activeFullscreen.binding}
            frame={framesByBinding[activeFullscreen.binding.bindingId] ?? null}
            terminalText={terminalByBinding[activeFullscreen.binding.bindingId] ?? ""}
            isAgentRunning={activeFullscreen.thread.status === "running"}
            onStopAgent={() => void api.interrupt(activeFullscreen.thread.id)}
            threadTitle={activeFullscreen.thread.title}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onSwitchToSplit={() =>
              expandSurfaceToSplit(activeFullscreen.thread.id, activeFullscreen.binding.bindingId)
            }
            onSwitchToPopover={() =>
              shrinkSurfaceToPopover(activeFullscreen.binding.bindingId)
            }
            onExitFullscreen={() => exitAnyFullscreen("popover")}
            onSubscribe={subscribeSurface}
            onUnsubscribe={unsubscribeSurface}
            onPointer={sendPointer}
            onKey={sendKey}
            onTerminalInput={sendTerminalInput}
            onAction={sendSurfaceAction}
          />
        ) : !layout ? (
          <>
            <div className="stage-corner-controls">
              <div>
                {sidebarCollapsed && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setSidebarCollapsed(false)}
                    title="展开左侧边栏"
                  >
                    <SidebarLeftIcon size={16} />
                  </button>
                )}
              </div>

              <div>
                {!rightDrawerOpen && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ position: "relative" }}
                    onClick={() => setRightDrawerOpen(true)}
                    title="展开右侧 Inbox / Diff 面板"
                  >
                    <SidebarRightIcon size={16} />
                    {inboxCount > 0 && (
                      <span
                        style={{
                          position: "absolute",
                          top: 4,
                          right: 4,
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          background: "var(--primary)",
                        }}
                      />
                    )}
                  </button>
                )}
              </div>
            </div>

            <NewSessionPanel
              providers={providers}
              defaultCwd={defaultCwd}
              onManageAuth={setAuthModalProviderId}
              onCreate={handleCreateThread}
            />
          </>
        ) : (
          <SplitPaneWorkspace
            node={layout}
            focusedLeafId={focusedLeafId}
            topLeftLeafId={topLeftLeafId}
            topRightLeafId={topRightLeafId}
            sidebarCollapsed={sidebarCollapsed}
            rightDrawerOpen={rightDrawerOpen}
            inboxCount={inboxCount}
            threadsById={threadsById}
            eventsByThread={eventsByThread}
            approvals={approvals}
            diffByThread={diffByThread}
            providers={providers}
            framesByBinding={framesByBinding}
            terminalByBinding={terminalByBinding}
            surfaceStateByBinding={surfaceStateByBinding}
            webAttachingByThread={webAttachingByThread}
            onFocusLeaf={setFocusedLeafId}
            onSelectTab={(leafId, tabId) => {
              setFocusedLeafId(leafId);
              setLayout((prev) => setActiveTab(prev, leafId, tabId));
            }}
            onCloseTab={handleCloseTab}
            onToggleLeafCollapse={(leafId) =>
              setLayout((prev) => toggleLeafCollapse(prev, leafId))
            }
            onResizeSplit={(splitId, ratio) =>
              setLayout((prev) => updateSplitRatio(prev, splitId, ratio))
            }
            onDropTab={(tabId: string, targetLeafId: string, zone: DropZone) => {
              setLayout((prev) => {
                const res = moveTabToDropZone(prev, tabId, targetLeafId, zone);
                if (res.leafId) setFocusedLeafId(res.leafId);
                return res.root;
              });
            }}
            onOpenNewInLeaf={(leafId, splitDirection) =>
              handleOpenNew(undefined, leafId, splitDirection)
            }
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onToggleRightDrawer={() => setRightDrawerOpen((v) => !v)}
            onOpenDiffInDrawer={(threadId) => {
              setRightDrawerTab("diff");
              setRightDrawerOpen(true);
              api
                .getDiff(threadId)
                .then((res) => setDiffByThread((prev) => ({ ...prev, [threadId]: res.diff })))
                .catch(() => {});
            }}
            onClickWeb={(t, leafId) => void handleClickWeb(t, leafId)}
            onClickSoftware={(t) => handleClickSoftware(t)}
            onExpandSurface={expandSurfaceToSplit}
            onFullscreenSurface={fullscreenSurfaceToStage}
            onShrinkSurfaceToPopover={shrinkSurfaceToPopover}
            onHideSurface={hideSurface}
            onDetachSurface={handleDetachSurface}
            onSendMessage={async (tid, prompt, opts) => {
              await api.sendMessage(tid, prompt, opts);
            }}
            onInterrupt={async (tid) => {
              await api.interrupt(tid);
            }}
            onResolveApproval={async (id: string, decision: ApprovalDecision) => {
              await api.resolveApproval(id, decision);
            }}
            onRefreshDiff={async (tid) => {
              const res = await api.getDiff(tid);
              setDiffByThread((prev) => ({ ...prev, [tid]: res.diff }));
            }}
            onSendReview={async (tid, comments: InlineReviewComment[], note?: string) => {
              await api.sendReview(tid, comments, note);
            }}
            onCommit={async (tid, message) => {
              const res = await api.commit(tid, message);
              setDiffByThread((prev) => ({ ...prev, [tid]: res.diff }));
            }}
            onMergeWorktree={async (tid, commitMessage) => {
              await api.mergeWorktree(tid, commitMessage, true);
              setLayout((prev) => closeTabInLayout(prev, diffTabId(tid)));
            }}
            onSubscribeSurface={subscribeSurface}
            onUnsubscribeSurface={unsubscribeSurface}
            onSurfacePointer={sendPointer}
            onSurfaceKey={sendKey}
            onSurfaceTerminalInput={sendTerminalInput}
            onSurfaceAction={sendSurfaceAction}
            onManageProviderAuth={setAuthModalProviderId}
          />
        )}
      </main>

      {rightDrawerOpen && (
        <RightDrawer
          activeTab={rightDrawerTab}
          onChangeTab={setRightDrawerTab}
          onClose={() => setRightDrawerOpen(false)}
          approvals={pendingApprovals}
          reviewThreads={reviewThreads}
          threadsById={threadsById}
          focusedThread={focusedThread}
          focusedDiff={focusedThread ? diffByThread[focusedThread.id] ?? null : null}
          onResolveApproval={async (id: string, decision: ApprovalDecision) => {
            await api.resolveApproval(id, decision);
          }}
          onOpenThread={(tid) => openThreadTab(tid)}
          onPopDiffToPane={(tid) => {
            const tab: TabItem = { id: diffTabId(tid), kind: "diff", threadId: tid };
            setLayout((prev) => {
              const res = openTabInLayout(prev, tab, {
                targetLeafId: focusedLeafId,
                splitDirection: "horizontal",
              });
              setFocusedLeafId(res.leafId);
              return res.root;
            });
            setRightDrawerOpen(false);
          }}
          onRefreshDiff={async (tid) => {
            const res = await api.getDiff(tid);
            setDiffByThread((prev) => ({ ...prev, [tid]: res.diff }));
          }}
          onSendReview={async (tid, comments, note) => {
            await api.sendReview(tid, comments, note);
          }}
          onCommit={async (tid, message) => {
            const res = await api.commit(tid, message);
            setDiffByThread((prev) => ({ ...prev, [tid]: res.diff }));
          }}
          onMergeWorktree={async (tid, commitMessage) => {
            await api.mergeWorktree(tid, commitMessage, true);
          }}
        />
      )}

      {newModal && (
        <NewSessionModal
          providers={providers}
          defaultCwd={defaultCwd}
          kind={newModal.kind}
          presetRepo={newModal.presetRepo}
          defaultSplitDirection={newModal.splitDirection}
          onManageAuth={setAuthModalProviderId}
          onCreate={handleCreateThread}
          onClose={() => setNewModal(null)}
        />
      )}

      {authModalProviderId && providers.find((p) => p.id === authModalProviderId) && (
        <ProviderAuthModal
          provider={providers.find((p) => p.id === authModalProviderId)!}
          onProvidersUpdated={setProviders}
          onClose={() => setAuthModalProviderId(null)}
        />
      )}

      {softwareModalThread && (
        <SoftwareAttachModal
          threadId={softwareModalThread.id}
          cwd={softwareModalThread.cwd}
          adapters={surfaceAdapters}
          existingBindings={softwareModalThread.surfaces.filter((s) => s.kind !== "browser")}
          surfaceStateByBinding={surfaceStateByBinding}
          onChangeState={(bindingId, state) => {
            if (state === "expanded") {
              expandSurfaceToSplit(softwareModalThread.id, bindingId);
            } else if (state === "fullscreen") {
              fullscreenSurfaceToStage(softwareModalThread.id, bindingId);
            } else if (state === "popover") {
              shrinkSurfaceToPopover(bindingId);
            } else {
              hideSurface(bindingId);
            }
          }}
          onDetach={handleDetachSurface}
          onAttached={(binding) =>
            setSurfaceStateByBinding((prev) => ({ ...prev, [binding.bindingId]: "popover" }))
          }
          onClose={() => setSoftwareModalThreadId(null)}
        />
      )}
    </div>
  );
}
