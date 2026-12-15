import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  InlineReviewComment,
  PromptAttachment,
  ProviderId,
  ProviderStatus,
  QueuedMessage,
  StoredEvent,
  SurfaceAdapterInfo,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceTarget,
  Thread,
  WorkspaceDiff,
  WsServerMessage,
} from "@pilot/contracts";
import {
  api,
  PilotSocket,
  type ConsumerPhoneStatus,
  type DevicesSnapshot,
  type MemorySnapshot,
  type PhoneAppItem,
  type PhoneFlowItem,
  type PhoneStatusResponse,
  type UnifiedMcpServer,
  type UnifiedSkill,
} from "./api.js";
import { AgentCuaPipDock } from "./components/AgentCuaPipDock.js";
import { AssignAppModal, type LaunchpadAppTarget } from "./components/AssignAppModal.js";
import { AssignPhoneModal, type AssignPhoneTarget } from "./components/AssignPhoneModal.js";
import { CuaAppStage } from "./components/CuaAppStage.js";
import {
  ExtensionsStage,
  type ActiveExtensionSelection,
} from "./components/ExtensionsStage.js";
import { MemoryStage } from "./components/MemoryStage.js";
import { PairDeviceModal } from "./components/PairDeviceModal.js";
import { PhoneStage } from "./components/PhoneStage.js";
import { getDesktopBridge } from "./desktopBridge.js";
import { InboxIcon, SidebarLeftIcon, SidebarRightIcon } from "./components/Icons.js";
import type { InboxSelection } from "./components/InboxDetailPane.js";
import { NewSessionModal, NewSessionPanel } from "./components/NewSessionPanel.js";
import {
  OnboardingGate,
  readBrowserReuseOnboarding,
  type SavedBrowserReuseState,
} from "./components/OnboardingGate.js";
import { ProviderAuthModal } from "./components/ProviderAuthModal.js";
import { RightDrawer, type RightDrawerTab } from "./components/RightDrawer.js";
import { Sidebar, type SidebarMode } from "./components/Sidebar.js";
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
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

function readBootCache(): {
  providers: ProviderStatus[];
  threads: Thread[];
  defaultCwd: string;
} {
  try {
    const raw = window.localStorage.getItem("disbot:boot-cache");
    if (raw) {
      const parsed = JSON.parse(raw) as {
        providers?: ProviderStatus[];
        threads?: Thread[];
        defaultCwd?: string;
      };
      return {
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        threads: Array.isArray(parsed.threads) ? parsed.threads : [],
        defaultCwd: typeof parsed.defaultCwd === "string" ? parsed.defaultCwd : "",
      };
    }
  } catch {
    // ignore storage errors
  }
  return { providers: [], threads: [], defaultCwd: "" };
}

export function App() {
  const initialBoot = useMemo(() => readBootCache(), []);
  const [theme, setTheme] = useState<"light" | "dark">(getInitialTheme);
  const [providers, setProviders] = useState<ProviderStatus[]>(initialBoot.providers);
  const [surfaceAdapters, setSurfaceAdapters] = useState<SurfaceAdapterInfo[]>([]);
  const [defaultCwd, setDefaultCwd] = useState(initialBoot.defaultCwd);
  const [threads, setThreads] = useState<Thread[]>(initialBoot.threads);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);

  // Orca 3-zone shell state: collapsible & resizable Left Sidebar + Recursive Split Panes + Toggleable Right Drawer
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("projects");
  const [activeInboxSelection, setActiveInboxSelection] = useState<InboxSelection | null>(null);
  const [activeCuaApp, setActiveCuaApp] = useState<SurfaceTarget | null>(null);
  const [assignAppDraft, setAssignAppDraft] = useState<LaunchpadAppTarget | null>(null);
  const [phoneStageOpen, setPhoneStageOpen] = useState(false);
  const [phoneStatus, setPhoneStatus] = useState<PhoneStatusResponse | null>(null);
  const [consumerPhoneStatus, setConsumerPhoneStatus] = useState<ConsumerPhoneStatus | null>(null);
  const [devicesSnapshot, setDevicesSnapshot] = useState<DevicesSnapshot | null>(null);
  const [phoneApps, setPhoneApps] = useState<PhoneAppItem[]>([]);
  const [phoneFlows, setPhoneFlows] = useState<PhoneFlowItem[]>([]);
  const [activePhoneAppHint, setActivePhoneAppHint] = useState<PhoneAppItem | null>(null);
  const [assignPhoneDraft, setAssignPhoneDraft] = useState<AssignPhoneTarget | null>(null);
  const [pairModal, setPairModal] = useState<{
    tab: "qr" | "runner";
    targetDeviceId?: string;
  } | null>(null);
  const [mcpServers, setMcpServers] = useState<UnifiedMcpServer[]>([]);
  const [skills, setSkills] = useState<UnifiedSkill[]>([]);
  const [memorySnapshot, setMemorySnapshot] = useState<MemorySnapshot | null>(null);
  const [extensionsLoading, setExtensionsLoading] = useState(false);
  const [activeExtension, setActiveExtension] = useState<ActiveExtensionSelection | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("disbot:sidebar-width"));
      if (Number.isFinite(saved) && saved >= 220 && saved <= 480) return Math.round(saved);
    } catch {
      // ignore storage errors
    }
    return 316;
  });
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [rightDrawerTab, setRightDrawerTab] = useState<RightDrawerTab>("inbox");
  const [inboxPulseTick, setInboxPulseTick] = useState(0);
  const [phonePipWakeNonce, setPhonePipWakeNonce] = useState(0);
  const [latestApprovalId, setLatestApprovalId] = useState<string | null>(null);
  const seenApprovalIdsRef = useRef<Set<string>>(new Set());
  const highlightClearTimerRef = useRef<number | null>(null);

  const [layout, setLayout] = useState<LayoutNode | null>(null);
  const [focusedLeafId, setFocusedLeafId] = useState<string | null>(null);

  const [newModal, setNewModal] = useState<{
    presetRepo?: string;
    targetLeafId?: string | null;
    splitDirection?: "horizontal" | "vertical";
  } | null>(null);

  const [surfaceStateByBinding, setSurfaceStateByBinding] = useState<
    Record<string, SurfaceViewState>
  >({});
  const [cuaWorkbenchOpenByThread, setCuaWorkbenchOpenByThread] = useState<
    Record<string, boolean>
  >({});
  const [cuaWorkbenchTargetByThread, setCuaWorkbenchTargetByThread] = useState<
    Record<string, string | null>
  >({});
  const [softwareModalThreadId, setSoftwareModalThreadId] = useState<string | null>(null);
  const [authModalProviderId, setAuthModalProviderId] = useState<ProviderId | null>(null);
  const [browserReuseState, setBrowserReuseState] = useState<SavedBrowserReuseState | null>(() =>
    readBrowserReuseOnboarding(),
  );
  const [browserImportModalOpen, setBrowserImportModalOpen] = useState(false);

  const isDesktopRuntime = Boolean(getDesktopBridge());
  const needsMandatoryOnboarding = isDesktopRuntime && browserReuseState === null;
  const [webAttachingByThread, setWebAttachingByThread] = useState<Record<string, boolean>>({});

  const [eventsByThread, setEventsByThread] = useState<Record<string, StoredEvent[]>>({});
  const [diffByThread, setDiffByThread] = useState<Record<string, WorkspaceDiff>>({});
  const [framesByBinding, setFramesByBinding] = useState<Record<string, SurfaceFrame>>({});
  const [terminalByBinding, setTerminalByBinding] = useState<Record<string, string>>({});
  const [ptyStateByThread, setPtyStateByThread] = useState<
    Record<string, { output: string; running: boolean; exitCode: number | null }>
  >({});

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
      .setOccluded(
        Boolean(
          newModal ||
            softwareModalThreadId ||
            authModalProviderId ||
            browserImportModalOpen ||
            assignAppDraft ||
            assignPhoneDraft ||
            pairModal ||
            needsMandatoryOnboarding,
        ),
      )
      .catch(() => {});
  }, [
    newModal,
    softwareModalThreadId,
    authModalProviderId,
    browserImportModalOpen,
    assignAppDraft,
    assignPhoneDraft,
    pairModal,
    needsMandatoryOnboarding,
  ]);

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
        for (const a of data.pendingApprovals) seenApprovalIdsRef.current.add(a.id);
        seedSurfaceStates(data.threads, data.pendingApprovals);
      })
      .catch(() => {});

    const sock = new PilotSocket((msg: WsServerMessage) => {
      if (msg.type === "hello") {
        setProviders(msg.providers);
        setSurfaceAdapters(msg.surfaces);
        setThreads(msg.threads);
        setApprovals(msg.pendingApprovals);
        for (const a of msg.pendingApprovals) seenApprovalIdsRef.current.add(a.id);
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
        // Auto-surface floating popup ONLY when an Agent explicitly activates a browser surface
        const agentBrowserSurfaces = msg.thread.surfaces.filter(
          (s) => s.kind === "browser" && s.controlOwner === "agent",
        );
        if (agentBrowserSurfaces.length > 0) {
          setSurfaceStateByBinding((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const s of agentBrowserSurfaces) {
              if (!next[s.bindingId] || next[s.bindingId] === "hidden") {
                next[s.bindingId] = "popover";
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      } else if (msg.type === "thread.deleted") {
        setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
        setLayout((cur) => removeTabsByPredicate(cur, (tab) => tab.threadId === msg.threadId));
      } else if (msg.type === "thread.event") {
        const ev = msg.event.event;
        if (
          ev.type === "tool.started" &&
          (/\bphone_(?:act|launch_app|screenshot|elements|status|connect|apps|tree)\b/i.test(
            ev.name || "",
          ) ||
            /\bphone_(?:act|launch_app|screenshot|elements|status|connect|apps|tree)\b/i.test(
              ev.inputSummary || "",
            ))
        ) {
          setPhonePipWakeNonce((n) => n + 1);
        }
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
        const isNewArrival = !seenApprovalIdsRef.current.has(msg.approval.id);
        seenApprovalIdsRef.current.add(msg.approval.id);
        setApprovals((prev) =>
          prev.some((a) => a.id === msg.approval.id) ? prev : [...prev, msg.approval],
        );
        if (isNewArrival) {
          // Pulse sidebar Inbox badge & highlight inline approval card (no intrusive side drawer popout)
          setInboxPulseTick((n) => n + 1);
          setLatestApprovalId(msg.approval.id);
          if (highlightClearTimerRef.current !== null) {
            window.clearTimeout(highlightClearTimerRef.current);
          }
          highlightClearTimerRef.current = window.setTimeout(() => {
            setLatestApprovalId((cur) => (cur === msg.approval.id ? null : cur));
            highlightClearTimerRef.current = null;
          }, 2600);
        }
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
      } else if (msg.type === "thread.queue_updated") {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === msg.threadId ? { ...t, queuedMessages: msg.queue } : t,
          ),
        );
      } else if (msg.type === "pty.output") {
        setPtyStateByThread((prev) => {
          const cur = prev[msg.threadId] ?? { output: "", running: true, exitCode: null };
          return {
            ...prev,
            [msg.threadId]: {
              output: (cur.output + msg.data).slice(-65_536),
              running: msg.running,
              exitCode: null,
            },
          };
        });
      } else if (msg.type === "pty.exit") {
        setPtyStateByThread((prev) => {
          const cur = prev[msg.threadId] ?? { output: "", running: false, exitCode: null };
          return {
            ...prev,
            [msg.threadId]: {
              ...cur,
              running: false,
              exitCode: msg.exitCode,
            },
          };
        });
      }
    });
    socketRef.current = sock;
    return () => {
      if (eventFlushRafRef.current !== null) {
        window.cancelAnimationFrame(eventFlushRafRef.current);
        eventFlushRafRef.current = null;
      }
      if (highlightClearTimerRef.current !== null) {
        window.clearTimeout(highlightClearTimerRef.current);
        highlightClearTimerRef.current = null;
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
    if (providers.length === 0 && threads.length === 0) return;
    try {
      window.localStorage.setItem(
        "disbot:boot-cache",
        JSON.stringify({ providers, threads, defaultCwd }),
      );
    } catch {
      // ignore storage quota errors
    }
  }, [providers, threads, defaultCwd]);

  useEffect(() => {
    const timers: number[] = [];
    for (const id of openThreadIds) {
      if (!eventsByThread[id]) {
        api
          .getEvents(id)
          .then((res) => setEventsByThread((prev) => ({ ...prev, [id]: res.events })))
          .catch(() => {});
      }
      if (!diffByThread[id]) {
        // Defer git diff slightly so initial chat history renders immediately without contention
        const t = window.setTimeout(() => {
          api
            .getDiff(id)
            .then((res) => setDiffByThread((prev) => ({ ...prev, [id]: res.diff })))
            .catch(() => {});
        }, 180);
        timers.push(t);
      }
    }
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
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

  const handlePtyOpen = useCallback((threadId: string, cols: number, rows: number) => {
    socketRef.current?.send({ type: "pty.open", threadId, cols, rows });
  }, []);

  const handlePtyInput = useCallback((threadId: string, data: string) => {
    socketRef.current?.send({ type: "pty.input", threadId, data });
  }, []);

  const handlePtyResize = useCallback((threadId: string, cols: number, rows: number) => {
    socketRef.current?.send({ type: "pty.resize", threadId, cols, rows });
  }, []);

  const handlePtyKill = useCallback((threadId: string) => {
    socketRef.current?.send({ type: "pty.kill", threadId });
  }, []);

  const handlePtyClearOutput = useCallback((threadId: string) => {
    setPtyStateByThread((prev) => {
      const cur = prev[threadId] ?? { output: "", running: true, exitCode: null };
      return {
        ...prev,
        [threadId]: { ...cur, output: "" },
      };
    });
  }, []);

  const handleSteerQueuedMessage = useCallback(async (threadId: string, msgId: string) => {
    const res = await api.steerQueuedMessage(threadId, msgId);
    if (res.thread) {
      setThreads((prev) => prev.map((t) => (t.id === threadId ? res.thread! : t)));
    } else if (res.queue) {
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, queuedMessages: res.queue } : t)),
      );
    }
  }, []);

  const handleDeleteQueuedMessage = useCallback(
    async (threadId: string, msgId: string): Promise<QueuedMessage | undefined> => {
      const res = await api.deleteQueuedMessage(threadId, msgId);
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, queuedMessages: res.queue } : t)),
      );
      return res.removed;
    },
    [],
  );

  const exitAnyFullscreen = useCallback(
    (nextState: "popover" | "expanded" | "hidden" = "popover") => {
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

  const loadExtensions = useCallback(async () => {
    setExtensionsLoading(true);
    try {
      const [mcpRes, skillRes, memRes] = await Promise.all([
        api.listMcpServers(),
        api.listSkills(),
        api.listMemories(),
      ]);
      setMcpServers(mcpRes.servers);
      setSkills(skillRes.skills);
      setMemorySnapshot(memRes);
    } catch {
      // keep previous snapshot
    } finally {
      setExtensionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadExtensions();
  }, [loadExtensions]);

  const refreshPhoneStatus = useCallback(async () => {
    try {
      const st = await api.getPhoneStatus();
      setPhoneStatus(st);
    } catch {
      // keep previous snapshot
    }
  }, []);

  const refreshPhoneDevices = useCallback(async () => {
    try {
      const snap = await api.listDevices();
      setDevicesSnapshot(snap);
    } catch {
      // keep previous snapshot
    }
  }, []);

  const refreshPhoneCatalog = useCallback(async (forceApps = false) => {
    try {
      const [appsRes, flowsRes] = await Promise.all([
        api.listPhoneApps(forceApps),
        api.listPhoneFlows(),
      ]);
      setPhoneApps(appsRes.apps);
      setPhoneFlows(flowsRes.flows);
    } catch {
      // keep previous snapshot
    }
  }, []);

  const refreshConsumerPhoneStatus = useCallback(async () => {
    try {
      const next = await api.getConsumerPhoneStatus();
      setConsumerPhoneStatus(next);
    } catch {
      // keep previous snapshot
    }
  }, []);

  // Read-only initial phone & explicit device list probe (NEVER auto-wakes or reads system trust history)
  useEffect(() => {
    void refreshPhoneStatus();
    void refreshConsumerPhoneStatus();
    void refreshPhoneCatalog(false);
    void refreshPhoneDevices();
  }, [refreshPhoneStatus, refreshConsumerPhoneStatus, refreshPhoneCatalog, refreshPhoneDevices]);

  // Poll Consumer Wireless Phone status (for floating PiP in Agent Chat + PhoneStage synchronization)
  const consumerPhoneStreaming = Boolean(
    consumerPhoneStatus?.screenChannel?.streaming ?? consumerPhoneStatus?.iosBroadcastStreaming,
  );
  const consumerPhoneConnected = Boolean(
    consumerPhoneStreaming ||
      consumerPhoneStatus?.iosAppConnected ||
      consumerPhoneStatus?.btHidConnected ||
      consumerPhoneStatus?.controlChannel?.connected,
  );
  const hasAnyRunningThread = useMemo(
    () => threads.some((t) => t.status === "running"),
    [threads],
  );
  useEffect(() => {
    const intervalMs =
      consumerPhoneStreaming || phoneStageOpen || hasAnyRunningThread
        ? 2000
        : consumerPhoneConnected || sidebarMode === "phone"
          ? 3500
          : 5500;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshConsumerPhoneStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    consumerPhoneStreaming,
    consumerPhoneConnected,
    phoneStageOpen,
    hasAnyRunningThread,
    sidebarMode,
    refreshConsumerPhoneStatus,
  ]);

  const handleTakeoverConsumerPhone = useCallback(async () => {
    const res = await api.setConsumerPhoneTakeover("takeover");
    if (res.status) {
      setConsumerPhoneStatus(res.status);
    } else {
      await refreshConsumerPhoneStatus();
    }
  }, [refreshConsumerPhoneStatus]);

  const handleHandbackConsumerPhone = useCallback(async () => {
    const res = await api.setConsumerPhoneTakeover("handback");
    if (res.status) {
      setConsumerPhoneStatus(res.status);
    } else {
      await refreshConsumerPhoneStatus();
    }
  }, [refreshConsumerPhoneStatus]);

  const handleReleaseConsumerPhone = useCallback(async () => {
    const res = await api.setConsumerPhoneTakeover("release");
    if (res.status) {
      setConsumerPhoneStatus(res.status);
    } else {
      await refreshConsumerPhoneStatus();
    }
  }, [refreshConsumerPhoneStatus]);

  const handleForgetConsumerPhone = useCallback(async () => {
    try {
      const next = await api.forgetConsumerPhone();
      setConsumerPhoneStatus(next);
    } catch {
      await refreshConsumerPhoneStatus();
    }
  }, [refreshConsumerPhoneStatus]);

  const handleSetConsumerMacControl = useCallback(
    async (enabled: boolean) => {
      const res = await api.setConsumerMacControl(enabled);
      if (res.status) {
        setConsumerPhoneStatus(res.status);
      } else {
        await refreshConsumerPhoneStatus();
      }
      if (!res.ok) {
        throw new Error(res.error || (enabled ? "连接蓝牙键鼠失败" : "归还手机失败"));
      }
    },
    [refreshConsumerPhoneStatus],
  );

  const stopConsumerPhoneHard = useCallback(async () => {
    try {
      const res = await api.setConsumerPhoneTakeover("stop");
      if (res.status) setConsumerPhoneStatus(res.status);
      return;
    } catch {
      // Fallback to release if backend doesn't support "stop" yet
    }
    try {
      const res = await api.setConsumerPhoneTakeover("release");
      if (res.status) setConsumerPhoneStatus(res.status);
    } catch {
      // ignore if consumer bridge is not running
    }
  }, []);

  const handleInterruptThread = useCallback(
    async (tid: string) => {
      const jobs: Promise<unknown>[] = [api.interrupt(tid).catch(() => {})];
      if (
        consumerPhoneConnected ||
        consumerPhoneStatus?.controlOwner === "agent" ||
        Boolean(consumerPhoneStatus?.agentOwner)
      ) {
        jobs.push(stopConsumerPhoneHard());
      }
      if (phoneStatus?.status?.drivable && phoneStatus?.status?.control_owner === "agent") {
        jobs.push(
          api
            .setPhoneTakeover("clear")
            .then((res) => {
              if (res.status) setPhoneStatus(res.status);
            })
            .catch(() => {}),
        );
      }
      setThreads((prev) =>
        prev.map((t) =>
          t.id === tid && (t.status === "running" || t.status === "waiting_approval")
            ? { ...t, status: "idle" }
            : t,
        ),
      );
      await Promise.allSettled(jobs);
      void refreshConsumerPhoneStatus();
      void refreshPhoneStatus();
    },
    [
      consumerPhoneConnected,
      consumerPhoneStatus?.controlOwner,
      consumerPhoneStatus?.agentOwner,
      phoneStatus?.status?.drivable,
      phoneStatus?.status?.control_owner,
      stopConsumerPhoneHard,
      refreshConsumerPhoneStatus,
      refreshPhoneStatus,
    ],
  );

  const handleStopPhoneAgent = useCallback(async () => {
    const targetIds = new Set<string>();
    for (const t of threads) {
      if (t.status === "running" || t.status === "waiting_approval") {
        targetIds.add(t.id);
      }
    }
    const leaf =
      (focusedLeafId ? findLeaf(layout, focusedLeafId) : null) ?? getAllLeaves(layout)[0] ?? null;
    const activeTab = leaf?.tabs.find((t) => t.id === leaf.activeTabId) ?? leaf?.tabs[0] ?? null;
    if (activeTab?.threadId) targetIds.add(activeTab.threadId);

    const jobs: Promise<unknown>[] = [
      stopConsumerPhoneHard(),
      ...[...targetIds].map((id) => api.interrupt(id).catch(() => {})),
    ];
    if (phoneStatus?.status?.drivable) {
      jobs.push(
        api
          .setPhoneTakeover("clear")
          .then((res) => {
            if (res.status) setPhoneStatus(res.status);
          })
          .catch(() => {}),
      );
    }
    setThreads((prev) =>
      prev.map((t) =>
        targetIds.has(t.id) && (t.status === "running" || t.status === "waiting_approval")
          ? { ...t, status: "idle" }
          : t,
      ),
    );
    await Promise.allSettled(jobs);
    void refreshConsumerPhoneStatus();
    void refreshPhoneStatus();
  }, [
    threads,
    layout,
    focusedLeafId,
    phoneStatus?.status?.drivable,
    stopConsumerPhoneHard,
    refreshConsumerPhoneStatus,
    refreshPhoneStatus,
  ]);

  // Gentle read-only polling when viewing Phone or while device is actively connected/reconnecting
  const phoneIsDrivable = Boolean(phoneStatus?.status?.drivable);
  const phoneIsAgentDriving = Boolean(
    phoneIsDrivable &&
      !phoneStatus?.status?.human_takeover &&
      (phoneStatus?.status?.control_owner === "agent" ||
        (Boolean(phoneStatus?.status?.owner) && phoneStatus?.status?.owner !== "disbot-ui")),
  );
  const phoneIsReconnecting = Boolean(
    phoneStatus?.status?.reconnecting ||
      phoneStatus?.status?.warming ||
      phoneStatus?.diagnostics?.phase === "connecting",
  );
  useEffect(() => {
    const activeWatch =
      sidebarMode === "phone" || phoneStageOpen || phoneIsDrivable || phoneIsReconnecting;
    if (!activeWatch) return;
    const intervalMs = phoneIsReconnecting
      ? 1400
      : phoneStageOpen || phoneIsAgentDriving || Boolean(phoneStatus?.status?.human_takeover)
        ? 2000
        : 4500;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshPhoneStatus();
      void refreshPhoneDevices();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    sidebarMode,
    phoneStageOpen,
    phoneIsDrivable,
    phoneIsAgentDriving,
    phoneStatus?.status?.human_takeover,
    phoneIsReconnecting,
    refreshPhoneStatus,
    refreshPhoneDevices,
  ]);

  useEffect(() => {
    if (sidebarMode === "phone" || phoneStageOpen) {
      void refreshPhoneStatus();
      void refreshPhoneDevices();
      if (phoneApps.length === 0) void refreshPhoneCatalog(false);
    }
  }, [sidebarMode, phoneStageOpen, phoneApps.length, refreshPhoneStatus, refreshPhoneDevices, refreshPhoneCatalog]);

  const handleBindScheme1Runner = useCallback(async (deviceId?: string) => {
    const res = await api.bindScheme1Runner(deviceId);
    setDevicesSnapshot(res.snapshot);
    void refreshPhoneStatus();
    void refreshPhoneCatalog(false);
  }, [refreshPhoneStatus, refreshPhoneCatalog]);

  const handleRemoveDevice = useCallback(async (deviceId: string) => {
    const res = await api.removeDevice(deviceId);
    setDevicesSnapshot(res.snapshot);
  }, []);

  const handleConnectPhone = useCallback(async () => {
    const res = await api.setPhoneMode("agent");
    setPhoneStatus(res.status);
    void refreshPhoneCatalog(true);
  }, [refreshPhoneCatalog]);

  const handleReleasePhone = useCallback(async () => {
    const res = await api.setPhoneMode("human");
    setPhoneStatus(res.status);
  }, []);

  const handleTakeoverPhone = useCallback(async () => {
    const res = await api.setPhoneTakeover("takeover");
    setPhoneStatus(res.status);
  }, []);

  const handleHandbackPhone = useCallback(async () => {
    const res = await api.setPhoneTakeover("handback");
    setPhoneStatus(res.status);
  }, []);

  const handleClearPhoneOwner = useCallback(async () => {
    const res = await api.setPhoneTakeover("clear");
    setPhoneStatus(res.status);
  }, []);

  const openThreadTab = (
    threadId: string,
    opts?: { targetLeafId?: string | null; split?: "horizontal" | "vertical" },
  ) => {
    setActiveInboxSelection(null);
    setActiveCuaApp(null);
    setActiveExtension(null);
    setPhoneStageOpen(false);
    exitAnyFullscreen("hidden");
    // Silently pre-warm the Agent CLI process in background so first message starts instantly
    void api.warmupThread(threadId).catch(() => {});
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

  const handleOpenNew = (
    presetRepo?: string,
    targetLeafId?: string | null,
    splitDirection?: "horizontal" | "vertical",
  ) => {
    exitAnyFullscreen("popover");
    setPhoneStageOpen(false);
    if (layout) {
      setNewModal({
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
    if (req.permissionMode) {
      try {
        window.localStorage.setItem(`disbot:perm:${thread.id}`, req.permissionMode);
        window.localStorage.setItem("disbot:perm:default", req.permissionMode);
      } catch {
        // ignore storage errors
      }
    }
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
    setActiveCuaApp(null);
    setActiveExtension(null);
    setPhoneStageOpen(false);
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

  const hideSurface = useCallback((bindingId: string) => {
    setSurfaceStateByBinding((prev) => ({ ...prev, [bindingId]: "hidden" }));
    setLayout((prev) => closeTabInLayout(prev, surfaceTabId(bindingId)));
  }, []);

  // Close/hide browser surface on last-tab Cmd+W, or forward Cmd+L to chat composer when no browser is active
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    return desktop.web.onShortcut((ev) => {
      if (ev.action === "close_surface") {
        hideSurface(ev.bindingId);
      } else if (ev.action === "focus_composer") {
        window.dispatchEvent(new CustomEvent("disbot:focus-composer"));
      }
    });
  }, [hideSurface]);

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
    const nextOpen = !cuaWorkbenchOpenByThread[thread.id];
    setCuaWorkbenchOpenByThread((prev) => ({ ...prev, [thread.id]: nextOpen }));
    if (nextOpen) {
      // Hide any standalone floating desktop popovers so the unified Left-List + Right-Mirror workbench owns CUA cleanly
      const desktopPopovers = thread.surfaces.filter(
        (s) => s.kind === "desktop" && surfaceStateByBinding[s.bindingId] === "popover",
      );
      if (desktopPopovers.length > 0) {
        setSurfaceStateByBinding((prev) => {
          const next = { ...prev };
          for (const s of desktopPopovers) next[s.bindingId] = "hidden";
          return next;
        });
      }
    }
  };

  const ensureCuaDesktopBinding = async (thread: Thread, targetId: string) => {
    const existing = thread.surfaces.find(
      (s) => s.kind === "desktop" && s.targetId === targetId,
    );
    if (existing) return existing;
    const { binding } = await api.attachSurface(thread.id, {
      adapterId: "cua-desktop",
      targetId,
      policy: "approve_actions",
    });
    return binding;
  };

  const handleExpandCuaTarget = async (thread: Thread, targetId: string, leafId: string) => {
    const binding = await ensureCuaDesktopBinding(thread, targetId);
    setCuaWorkbenchOpenByThread((prev) => ({ ...prev, [thread.id]: false }));
    expandSurfaceToSplit(thread.id, binding.bindingId, leafId);
  };

  const handleFullscreenCuaTarget = async (thread: Thread, targetId: string) => {
    const binding = await ensureCuaDesktopBinding(thread, targetId);
    setCuaWorkbenchOpenByThread((prev) => ({ ...prev, [thread.id]: false }));
    fullscreenSurfaceToStage(thread.id, binding.bindingId);
  };

  const handleOpenCuaTerminal = async (thread: Thread, leafId: string) => {
    const existing = thread.surfaces.find((s) => s.kind === "terminal");
    const binding =
      existing ??
      (
        await api.attachSurface(thread.id, {
          adapterId: "cli-terminal",
          targetId: "local-pty",
          policy: "approve_actions",
        })
      ).binding;
    setCuaWorkbenchOpenByThread((prev) => ({ ...prev, [thread.id]: false }));
    expandSurfaceToSplit(thread.id, binding.bindingId, leafId);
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

  const activeThreadHasPhoneCua = useMemo(() => {
    if (!focusedThread) return false;
    const evs = eventsByThread[focusedThread.id];
    if (!evs || evs.length === 0) return false;
    const phoneRe = /\bphone_(?:act|launch_app|screenshot|elements|status|connect|apps|tree)\b/i;
    for (let i = evs.length - 1; i >= 0; i -= 1) {
      const inner = evs[i]!.event;
      if (inner.type === "tool.started") {
        if (phoneRe.test(inner.name || "") || phoneRe.test(inner.inputSummary || "")) return true;
      }
    }
    return false;
  }, [focusedThread, eventsByThread]);

  const topLeftLeafId = useMemo(() => findTopLeftLeafId(layout), [layout]);
  const topRightLeafId = useMemo(() => findTopRightLeafId(layout), [layout]);

  const softwareModalThread = softwareModalThreadId
    ? threadsById.get(softwareModalThreadId) ?? null
    : null;

  if (needsMandatoryOnboarding) {
    return (
      <div className="disbot-shell">
        <OnboardingGate
          mode="mandatory"
          providers={providers}
          savedState={browserReuseState}
          onComplete={(saved) => setBrowserReuseState(saved)}
        />
      </div>
    );
  }

  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const captureEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const startX = e.clientX;
    const origW = sidebarWidth;
    let latestW = origW;
    setResizingSidebar(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(220, Math.min(480, Math.round(origW + (ev.clientX - startX))));
      latestW = next;
      setSidebarWidth(next);
    };

    const cleanup = () => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setResizingSidebar(false);
      try {
        window.localStorage.setItem("disbot:sidebar-width", String(latestW));
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const handleOpenWebFromSidebar = async () => {
    const desktop = getDesktopBridge();
    // If a Web browser is already open or attached on the active thread, add a new tab instead of duplicating browser groups
    if (desktop && activeFullscreen?.binding.kind === "browser") {
      void desktop.web.newTab(activeFullscreen.binding.bindingId);
      return;
    }
    const targetThread = focusedThread ?? threads[0];
    if (!targetThread) {
      handleOpenNew();
      return;
    }
    const existing = targetThread.surfaces.find((s) => s.kind === "browser");
    if (existing) {
      fullscreenSurfaceToStage(targetThread.id, existing.bindingId);
      if (desktop) void desktop.web.newTab(existing.bindingId);
      return;
    }
    try {
      const { binding } = await api.attachSurface(targetThread.id, {
        adapterId: desktop ? "electron-webview" : "ego-browser",
        targetId: desktop ? "disbot-chromium-profile" : "ego-logged-in-space",
        policy: "approve_actions",
        initialUrl: "https://github.com",
      });
      fullscreenSurfaceToStage(targetThread.id, binding.bindingId);
    } catch {
      // ignore
    }
  };

  const handleFocusWebFromSidebar = (threadId: string, bindingId: string) => {
    fullscreenSurfaceToStage(threadId, bindingId);
  };

  const handleSelectCuaAppFromSidebar = (target: SurfaceTarget) => {
    exitAnyFullscreen("hidden");
    setActiveInboxSelection(null);
    setActiveExtension(null);
    setPhoneStageOpen(false);
    setActiveCuaApp(target);
  };

  const handleOpenPhoneStage = useCallback(
    (app?: PhoneAppItem | null) => {
      exitAnyFullscreen("hidden");
      setActiveInboxSelection(null);
      setActiveCuaApp(null);
      setActiveExtension(null);
      if (app !== undefined) setActivePhoneAppHint(app);
      setPhoneStageOpen(true);
    },
    [exitAnyFullscreen],
  );

  const handleLaunchPhoneApp = useCallback(
    (app: PhoneAppItem) => {
      handleOpenPhoneStage(app);
      const consumerBtConnected = Boolean(
        consumerPhoneStatus?.controlChannel?.connected ?? consumerPhoneStatus?.btHidConnected,
      );
      const consumerAgentDriving = Boolean(
        consumerPhoneStatus?.controlOwner === "agent" && !consumerPhoneStatus?.agentPausedByHuman,
      );
      if (consumerBtConnected && !consumerAgentDriving) {
        void api.openConsumerPhoneApp(app.name).catch(() => {});
        return;
      }
      if (phoneStatus?.status?.drivable && !phoneIsAgentDriving) {
        void api.sendPhoneInput({ type: "launch_app", bundle: app.bundle }).catch(() => {});
      }
    },
    [
      handleOpenPhoneStage,
      consumerPhoneStatus?.controlChannel?.connected,
      consumerPhoneStatus?.btHidConnected,
      consumerPhoneStatus?.controlOwner,
      consumerPhoneStatus?.agentPausedByHuman,
      phoneStatus?.status?.drivable,
      phoneIsAgentDriving,
    ],
  );

  const handleSelectExtension = useCallback(
    (sel: ActiveExtensionSelection) => {
      exitAnyFullscreen("hidden");
      setActiveInboxSelection(null);
      setActiveCuaApp(null);
      setPhoneStageOpen(false);
      setActiveExtension(sel);
    },
    [exitAnyFullscreen],
  );

  const handleAssignPhoneToAgent = async (threadId: string, prompt: string) => {
    if (!assignPhoneDraft) return;
    const draft = assignPhoneDraft;
    const targetThread = threads.find((t) => t.id === threadId) ?? null;
    const providerLabels: Record<string, string> = {
      claude: "Claude",
      codex: "Codex",
      antigravity: "Antigravity",
    };
    const ownerLabel =
      targetThread?.title?.trim() ||
      (targetThread?.provider
        ? providerLabels[targetThread.provider] || targetThread.provider
        : null) ||
      "Agent";
    const targetLines: string[] = [
      `已将本机真机「${draft.deviceName}」交给你通过 Disbot 内置手机工具（phone_status / phone_screenshot / phone_launch_app / phone_act）跨屏协同操作。`,
    ];
    if (draft.app) {
      targetLines.push(`目标 iOS 应用：${draft.app.name}（Bundle ID: ${draft.app.bundle}）`);
    }
    if (draft.flow) {
      targetLines.push(
        `目标已存流程：${draft.flow.name}（Flow ID: ${draft.flow.id}，共 ${draft.flow.steps} 步）`,
      );
    }
    if (prompt) {
      targetLines.push(`\n请完成以下任务：\n${prompt}`);
    } else if (draft.app) {
      targetLines.push(`\n请先确认手机已连接，打开「${draft.app.name}」并告诉我当前界面状态。`);
    } else {
      targetLines.push("\n请先检查手机当前屏幕状态，等待我进一步指令。");
    }
    if (!phoneIsDrivable && consumerPhoneConnected) {
      const takeoverRes = await api.setConsumerPhoneTakeover("handback", ownerLabel);
      if (takeoverRes.status) {
        setConsumerPhoneStatus(takeoverRes.status);
      } else {
        await refreshConsumerPhoneStatus();
      }
    } else {
      const modeRes = await api.setPhoneMode("agent", ownerLabel);
      setPhoneStatus(modeRes.status);
    }
    setAssignPhoneDraft(null);
    setPhoneStageOpen(false);
    setPhonePipWakeNonce((n) => n + 1);
    openThreadTab(threadId);
    await api.sendMessage(threadId, targetLines.join("\n"));
  };

  const handleAssignAppToAgent = async (threadId: string, prompt: string) => {
    if (!assignAppDraft) return;
    const appInfo = assignAppDraft;
    const res = await api.assignAppToAgent({
      threadId,
      bundlePath: appInfo.bundlePath,
      appName: appInfo.name,
      pid: appInfo.pid,
    });
    if (!res.ok || !res.binding) {
      throw new Error(res.error || "绑定应用失败");
    }
    setAssignAppDraft(null);
    if (prompt) {
      openThreadTab(threadId);
      const pidInfo = res.pid && res.windowId ? `（PID ${res.pid}, Window ${res.windowId}）` : "";
      await api.sendMessage(
        threadId,
        `已将本机应用「${appInfo.name}」${pidInfo} 交给你通过 CUA 操作，请完成以下任务：\n${prompt}`,
      );
    } else {
      handleSelectCuaAppFromSidebar({
        targetId: res.binding.targetId,
        kind: "desktop",
        location: res.binding.location,
        renderMode: res.binding.renderMode,
        hostLabel: `${res.binding.hostLabel || appInfo.name} · 当前桌面`,
        title: res.binding.title,
        orientation: res.binding.orientation,
        loggedInSession: true,
      });
    }
  };

  const handleSelectInboxItem = (item: InboxSelection) => {
    const tid =
      item.kind === "review"
        ? item.threadId
        : approvals.find((a) => a.id === item.id)?.threadId;
    if (!tid) return;
    if (item.kind === "approval") {
      setLatestApprovalId(item.id);
    }
    openThreadTab(tid);
  };

  const handleOpenInboxFromTopbar = () => {
    setSidebarCollapsed(false);
    setSidebarMode("inbox");
    if (pendingApprovals[0]) {
      handleSelectInboxItem({ kind: "approval", id: pendingApprovals[0].id });
    } else if (reviewThreads[0]) {
      handleSelectInboxItem({ kind: "review", threadId: reviewThreads[0].id });
    }
  };

  const resetSidebarWidth = () => {
    setSidebarWidth(316);
    try {
      window.localStorage.setItem("disbot:sidebar-width", "316");
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="disbot-shell"
      style={{ ["--sidebar-w" as string]: `${sidebarWidth}px` }}
    >
      {!sidebarCollapsed && (
        <>
          <Sidebar
            mode={sidebarMode}
            onModeChange={(nextMode) => {
              setSidebarMode(nextMode);
              if (nextMode !== "inbox") setActiveInboxSelection(null);
            }}
            threads={threads}
            approvals={pendingApprovals}
            reviewThreads={reviewThreads}
            diffByThread={diffByThread}
            inboxCount={inboxCount}
            inboxPulseTick={inboxPulseTick}
            pendingApprovalCount={pendingApprovals.length}
            attentionCountByThread={attentionCountByThread}
            activeInboxSelection={activeInboxSelection}
            activeSurfaceId={activeFullscreen?.binding.bindingId ?? null}
            activeCuaTargetId={activeCuaApp?.targetId ?? null}
            activeThreadId={activeFullscreen?.thread.id ?? focusedThread?.id ?? null}
            phoneStatus={phoneStatus}
            consumerStatus={consumerPhoneStatus}
            devicesSnapshot={devicesSnapshot}
            phoneApps={phoneApps}
            phoneFlows={phoneFlows}
            phoneStageOpen={phoneStageOpen}
            onOpenPhoneStage={handleOpenPhoneStage}
            onOpenPairModal={(tab = "qr", targetDeviceId) =>
              setPairModal({ tab, targetDeviceId })
            }
            onBindRunner={handleBindScheme1Runner}
            onRemoveDevice={handleRemoveDevice}
            onConnectPhone={handleConnectPhone}
            onReleasePhone={handleReleasePhone}
            onTakeoverPhone={handleTakeoverPhone}
            onHandbackPhone={handleHandbackPhone}
            onClearPhoneOwner={handleClearPhoneOwner}
            onTakeoverConsumerPhone={handleTakeoverConsumerPhone}
            onHandbackConsumerPhone={handleHandbackConsumerPhone}
            onReleaseConsumerPhone={handleReleaseConsumerPhone}
            onForgetConsumerPhone={handleForgetConsumerPhone}
            onLaunchPhoneApp={handleLaunchPhoneApp}
            onAssignPhone={(opts) =>
              setAssignPhoneDraft({
                deviceName:
                  consumerPhoneStatus?.btConnectedDeviceName ||
                  consumerPhoneStatus?.peerDeviceName ||
                  devicesSnapshot?.devices.find((d) => d.agentExecution.enabled)?.name ||
                  phoneStatus?.device?.name ||
                  "iPhone",
                app: opts?.app ?? null,
                flow: opts?.flow ?? null,
              })
            }
            onRefreshPhone={() => {
              void refreshPhoneStatus();
              void refreshConsumerPhoneStatus();
              void refreshPhoneDevices();
              void refreshPhoneCatalog(true);
            }}
            mcpServers={mcpServers}
            skills={skills}
            memorySnapshot={memorySnapshot}
            extensionsLoading={extensionsLoading}
            activeExtension={activeExtension}
            onSelectExtension={handleSelectExtension}
            onRefreshExtensions={() => void loadExtensions()}
            hasOpenPanes={Boolean(layout)}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            onToggleCollapse={() => setSidebarCollapsed(true)}
            onOpenBrowserImport={isDesktopRuntime ? () => setBrowserImportModalOpen(true) : undefined}
            onFocusSurface={handleFocusSurface}
            onFocusWebFromSidebar={handleFocusWebFromSidebar}
            onOpenWebFromSidebar={() => void handleOpenWebFromSidebar()}
            onDetachSurface={handleDetachSurface}
            onSelectCuaAppFromSidebar={handleSelectCuaAppFromSidebar}
            onRequestAssignApp={(app) => setAssignAppDraft(app)}
            onSelectInboxItem={handleSelectInboxItem}
            onOpenNew={(presetRepo) => handleOpenNew(presetRepo)}
            onOpenThread={(id, opts) => openThreadTab(id, { split: opts?.split })}
          />
          <div
            className={`sidebar-resizer ${resizingSidebar ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调节侧边栏宽度"
            onPointerDown={startSidebarResize}
            onDoubleClick={resetSidebarWidth}
            title="拖拽调节侧边栏宽度（双击恢复默认）"
          />
        </>
      )}

      <main className="workspace-main">
        {activeFullscreen ? (
          <FullscreenSurfaceStage
            binding={activeFullscreen.binding}
            frame={framesByBinding[activeFullscreen.binding.bindingId] ?? null}
            terminalText={terminalByBinding[activeFullscreen.binding.bindingId] ?? ""}
            isAgentRunning={activeFullscreen.thread.status === "running"}
            onStopAgent={() => void handleInterruptThread(activeFullscreen.thread.id)}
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
        ) : phoneStageOpen ? (
          <PhoneStage
            phoneStatus={phoneStatus}
            devicesSnapshot={devicesSnapshot}
            threads={threads}
            activeAppHint={activePhoneAppHint}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onRefreshStatus={refreshPhoneStatus}
            onRefreshDevices={refreshPhoneDevices}
            onConnectPhone={handleConnectPhone}
            onReleasePhone={handleReleasePhone}
            onTakeoverPhone={handleTakeoverPhone}
            onHandbackPhone={handleHandbackPhone}
            onClearPhoneOwner={handleClearPhoneOwner}
            onStopPhoneAgent={handleStopPhoneAgent}
            onForgetConsumerPhone={handleForgetConsumerPhone}
            onSetConsumerMacControl={handleSetConsumerMacControl}
            onOpenPairModal={(tab = "qr", targetDeviceId) =>
              setPairModal({ tab, targetDeviceId })
            }
            onBindRunner={handleBindScheme1Runner}
            onRemoveDevice={handleRemoveDevice}
            onOpenAssignModal={(app) =>
              setAssignPhoneDraft({
                deviceName:
                  consumerPhoneStatus?.btConnectedDeviceName ||
                  consumerPhoneStatus?.peerDeviceName ||
                  devicesSnapshot?.devices.find((d) => d.agentExecution.enabled)?.name ||
                  phoneStatus?.device?.name ||
                  "iPhone",
                app: app ?? null,
                flow: null,
              })
            }
            onClose={() => setPhoneStageOpen(false)}
          />
        ) : activeCuaApp ? (
          <CuaAppStage
            target={activeCuaApp}
            isAgentOccupied={threads.some((t) =>
              t.surfaces.some(
                (s) =>
                  s.kind === "desktop" &&
                  s.targetId === activeCuaApp.targetId &&
                  s.controlOwner === "agent",
              ),
            )}
            onClose={() => setActiveCuaApp(null)}
          />
        ) : activeExtension &&
          (activeExtension.kind === "memory-shared" ||
            activeExtension.kind === "memory-item" ||
            activeExtension.kind === "memory-create") ? (
          <MemoryStage
            selection={activeExtension}
            snapshot={memorySnapshot}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onSnapshotUpdated={setMemorySnapshot}
            onSelectExtension={handleSelectExtension}
            onClose={() => setActiveExtension(null)}
          />
        ) : activeExtension ? (
          <ExtensionsStage
            selection={activeExtension}
            mcpServers={mcpServers}
            skills={skills}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
            onMcpServersUpdated={setMcpServers}
            onSkillsUpdated={setSkills}
            onSelectExtension={handleSelectExtension}
            onClose={() => setActiveExtension(null)}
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
                {!rightDrawerOpen &&
                  (inboxCount > 0 ? (
                    <button
                      key={`empty-inbox-btn-${inboxPulseTick}`}
                      type="button"
                      className={`drawer-inbox-trigger ${inboxPulseTick > 0 ? "is-pulsing" : ""}`}
                      onClick={() => {
                        setRightDrawerTab("inbox");
                        setRightDrawerOpen(true);
                      }}
                      title="查看待处理权限与 Inbox"
                    >
                      <span className="inbox-trigger-dot" aria-hidden="true" />
                      <InboxIcon size={14} />
                      <span>Inbox</span>
                      <span className="count-pill count-pill-attention">
                        {inboxCount}
                        <span className="badge-ping-ring" aria-hidden="true" />
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ position: "relative" }}
                      onClick={() => setRightDrawerOpen(true)}
                      title="展开右侧 Inbox / Diff 面板"
                    >
                      <SidebarRightIcon size={16} />
                    </button>
                  ))}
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
            inboxPulseTick={inboxPulseTick}
            latestApprovalId={latestApprovalId}
            threadsById={threadsById}
            eventsByThread={eventsByThread}
            approvals={approvals}
            diffByThread={diffByThread}
            providers={providers}
            framesByBinding={framesByBinding}
            terminalByBinding={terminalByBinding}
            ptyStateByThread={ptyStateByThread}
            surfaceStateByBinding={surfaceStateByBinding}
            cuaWorkbenchOpenByThread={cuaWorkbenchOpenByThread}
            cuaWorkbenchTargetByThread={cuaWorkbenchTargetByThread}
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
            onToggleRightDrawer={() => {
              if (inboxCount > 0) {
                handleOpenInboxFromTopbar();
              } else {
                setRightDrawerTab("diff");
                setRightDrawerOpen((v) => !v);
              }
            }}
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
            onCloseCuaWorkbench={(tid) =>
              setCuaWorkbenchOpenByThread((prev) => ({ ...prev, [tid]: false }))
            }
            onExpandCuaTarget={handleExpandCuaTarget}
            onFullscreenCuaTarget={handleFullscreenCuaTarget}
            onOpenCuaTerminal={handleOpenCuaTerminal}
            onExpandSurface={expandSurfaceToSplit}
            onFullscreenSurface={fullscreenSurfaceToStage}
            onShrinkSurfaceToPopover={shrinkSurfaceToPopover}
            onHideSurface={hideSurface}
            onDetachSurface={handleDetachSurface}
            onSendMessage={async (tid, prompt, opts) => {
              const res = await api.sendMessage(tid, prompt, opts);
              if (res.thread) {
                setThreads((prev) => prev.map((t) => (t.id === tid ? res.thread! : t)));
              } else if (res.queued && res.queuedMessage) {
                setThreads((prev) =>
                  prev.map((t) => {
                    if (t.id !== tid) return t;
                    const existing = t.queuedMessages ?? [];
                    if (existing.some((q) => q.id === res.queuedMessage!.id)) return t;
                    return { ...t, queuedMessages: [...existing, res.queuedMessage!] };
                  }),
                );
              }
            }}
            onSteerQueuedMessage={handleSteerQueuedMessage}
            onDeleteQueuedMessage={handleDeleteQueuedMessage}
            onPtyOpen={handlePtyOpen}
            onPtyInput={handlePtyInput}
            onPtyResize={handlePtyResize}
            onPtyKill={handlePtyKill}
            onPtyClearOutput={handlePtyClearOutput}
            onInterrupt={handleInterruptThread}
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
          inboxPulseTick={inboxPulseTick}
          latestApprovalId={latestApprovalId}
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
          presetRepo={newModal.presetRepo}
          defaultSplitDirection={newModal.splitDirection}
          onManageAuth={setAuthModalProviderId}
          onCreate={handleCreateThread}
          onClose={() => setNewModal(null)}
        />
      )}

      {browserImportModalOpen && (
        <OnboardingGate
          mode="modal"
          providers={providers}
          savedState={browserReuseState}
          onComplete={(saved) => {
            setBrowserReuseState(saved);
            setBrowserImportModalOpen(false);
          }}
          onClose={() => setBrowserImportModalOpen(false)}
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
      {assignAppDraft && (
        <AssignAppModal
          app={assignAppDraft}
          threads={threads}
          defaultThreadId={focusedThread?.id ?? null}
          onAssign={handleAssignAppToAgent}
          onClose={() => setAssignAppDraft(null)}
        />
      )}

      {assignPhoneDraft && (
        <AssignPhoneModal
          target={assignPhoneDraft}
          threads={threads}
          defaultThreadId={focusedThread?.id ?? null}
          isDrivable={phoneIsDrivable || consumerPhoneStreaming}
          onAssign={handleAssignPhoneToAgent}
          onClose={() => setAssignPhoneDraft(null)}
        />
      )}

      {pairModal && (
        <PairDeviceModal
          initialTab={pairModal.tab}
          runnerReadiness={devicesSnapshot?.runnerReadiness ?? null}
          targetDeviceId={pairModal.targetDeviceId}
          onDevicesUpdated={(snap) => {
            setDevicesSnapshot(snap);
            void refreshPhoneStatus();
          }}
          onClose={() => setPairModal(null)}
        />
      )}

      <AgentCuaPipDock
        threads={threads}
        activeCuaTargetId={activeCuaApp?.targetId ?? null}
        onExpandTarget={handleSelectCuaAppFromSidebar}
        phoneStatus={
          devicesSnapshot?.devices.some((d) => d.agentExecution.enabled)
            ? phoneStatus
            : null
        }
        consumerStatus={consumerPhoneStatus}
        isPhoneStageOpen={phoneStageOpen}
        activeThreadHasPhoneCua={activeThreadHasPhoneCua}
        phonePipWakeNonce={phonePipWakeNonce}
        onOpenPhoneStage={() => handleOpenPhoneStage()}
        onTakeoverPhone={() => handleTakeoverPhone()}
        onHandbackPhone={() => handleHandbackPhone()}
        onTakeoverConsumerPhone={() => handleTakeoverConsumerPhone()}
        onHandbackConsumerPhone={() => handleHandbackConsumerPhone()}
        onSetConsumerMacControl={handleSetConsumerMacControl}
        onStopPhoneAgent={() => handleStopPhoneAgent()}
      />
    </div>
  );
}
