import { useEffect, useMemo, useState } from "react";
import type {
  ApprovalRequest,
  ProviderId,
  SurfaceTarget,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import {
  api,
  readSavedConsumerPhoneName,
  type ConsumerPhoneStatus,
  type DevicesSnapshot,
  type ExtensionHarness,
  type MemoryItem,
  type MemorySnapshot,
  type PhoneAppItem,
  type PhoneFlowItem,
  type PhoneStatusResponse,
  type UnifiedMcpServer,
  type UnifiedSkill,
} from "../api.js";
import { getDesktopBridge, type NativeWebViewState } from "../desktopBridge.js";
import {
  AgentAvatar,
  DisbotLogoMark,
  SurfaceAvatar,
  threadAvatarTone,
} from "./AgentAvatar.js";
import type { ActiveExtensionSelection } from "./ExtensionsStage.js";
import {
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  HarnessBrandIcon,
  InboxIcon,
  MemoryIcon,
  MonitorIcon,
  MoonIcon,
  PhoneIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarLeftIcon,
  SparkleThinIcon,
  SunIcon,
} from "./Icons.js";
import type { InboxSelection } from "./InboxDetailPane.js";

export type SidebarMode =
  | "inbox"
  | "projects"
  | "web"
  | "apps"
  | "phone"
  | "mcp"
  | "skills"
  | "memory";

const EXT_HARNESS_FILTERS: Array<{ id: "all" | ExtensionHarness; label: string }> = [
  { id: "all", label: "全部" },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "AGY" },
];

const EXT_HARNESS_ORDER: ExtensionHarness[] = ["claude", "codex", "antigravity"];

function parseCuaTargetId(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

const HARNESS_LABEL: Record<ProviderId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

function folderName(fullPath: string): string {
  const parts = fullPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || fullPath;
}

function formatAge(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

interface SidebarProps {
  mode: SidebarMode;
  onModeChange: (mode: SidebarMode) => void;
  threads: Thread[];
  approvals: ApprovalRequest[];
  reviewThreads: Thread[];
  diffByThread: Record<string, WorkspaceDiff>;
  inboxCount: number;
  inboxPulseTick?: number;
  pendingApprovalCount?: number;
  attentionCountByThread: Record<string, number>;
  activeInboxSelection: InboxSelection | null;
  activeSurfaceId?: string | null;
  activeCuaTargetId?: string | null;
  activeThreadId: string | null;
  phoneStatus: PhoneStatusResponse | null;
  consumerStatus?: ConsumerPhoneStatus | null;
  devicesSnapshot: DevicesSnapshot | null;
  phoneApps: PhoneAppItem[];
  phoneFlows: PhoneFlowItem[];
  phoneStageOpen: boolean;
  onOpenPhoneStage: (app?: PhoneAppItem | null) => void;
  onOpenPairModal: (tab?: "qr" | "runner", targetDeviceId?: string) => void;
  onBindRunner: (deviceId?: string) => Promise<void>;
  onRemoveDevice: (deviceId: string) => Promise<void>;
  onConnectPhone: () => Promise<void>;
  onReleasePhone: () => Promise<void>;
  onTakeoverPhone: () => Promise<void>;
  onHandbackPhone: () => Promise<void>;
  onClearPhoneOwner: () => Promise<void>;
  onTakeoverConsumerPhone?: () => Promise<void>;
  onHandbackConsumerPhone?: () => Promise<void>;
  onReleaseConsumerPhone?: () => Promise<void>;
  onForgetConsumerPhone?: () => Promise<void>;
  onLaunchPhoneApp: (app: PhoneAppItem) => void;
  onAssignPhone: (opts?: { app?: PhoneAppItem | null; flow?: PhoneFlowItem | null }) => void;
  onRefreshPhone: () => void;
  mcpServers: UnifiedMcpServer[];
  skills: UnifiedSkill[];
  memorySnapshot: MemorySnapshot | null;
  extensionsLoading?: boolean;
  activeExtension: ActiveExtensionSelection | null;
  onSelectExtension: (sel: ActiveExtensionSelection) => void;
  onRefreshExtensions: () => void;
  hasOpenPanes: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onToggleCollapse: () => void;
  onOpenBrowserImport?: () => void;
  onFocusSurface: (threadId: string, bindingId: string) => void;
  onFocusWebFromSidebar: (threadId: string, bindingId: string) => void;
  onOpenWebFromSidebar: () => void;
  onDetachSurface: (bindingId: string) => Promise<void>;
  onSelectCuaAppFromSidebar: (target: SurfaceTarget) => void;
  onRequestAssignApp?: (app: { name: string; bundlePath: string; pid?: number }) => void;
  onSelectInboxItem: (item: InboxSelection) => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { split?: "horizontal" | "vertical" }) => void;
}

/**
 * Intent-inspired 5-icon Left Sidebar:
 *   Inbox · 项目 · WEB · APP (CUA) · 手机 (iPhone)
 */
export function Sidebar({
  mode,
  onModeChange,
  threads,
  approvals,
  reviewThreads,
  diffByThread,
  inboxCount,
  inboxPulseTick = 0,
  pendingApprovalCount = 0,
  attentionCountByThread,
  activeInboxSelection,
  activeSurfaceId = null,
  activeCuaTargetId = null,
  activeThreadId,
  phoneStatus,
  consumerStatus = null,
  devicesSnapshot,
  phoneApps,
  phoneFlows,
  phoneStageOpen,
  onOpenPhoneStage,
  onOpenPairModal,
  onBindRunner,
  onRemoveDevice,
  onConnectPhone,
  onReleasePhone,
  onTakeoverPhone,
  onHandbackPhone,
  onClearPhoneOwner,
  onTakeoverConsumerPhone,
  onHandbackConsumerPhone,
  onReleaseConsumerPhone,
  onForgetConsumerPhone,
  onLaunchPhoneApp,
  onAssignPhone,
  onRefreshPhone,
  mcpServers,
  skills,
  memorySnapshot,
  extensionsLoading = false,
  activeExtension,
  onSelectExtension,
  onRefreshExtensions,
  hasOpenPanes,
  theme,
  onToggleTheme,
  onToggleCollapse,
  onOpenBrowserImport,
  onFocusSurface,
  onFocusWebFromSidebar,
  onOpenWebFromSidebar,
  onDetachSurface,
  onSelectCuaAppFromSidebar,
  onRequestAssignApp,
  onSelectInboxItem,
  onOpenNew,
  onOpenThread,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [phoneListTab, setPhoneListTab] = useState<"apps" | "all" | "flows">("apps");
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneOwnerBusy, setPhoneOwnerBusy] = useState(false);
  const [failedPhoneIcons, setFailedPhoneIcons] = useState<Record<string, boolean>>({});
  const [phoneIconEpoch, setPhoneIconEpoch] = useState(0);
  const [confirmRemoveDevId, setConfirmRemoveDevId] = useState<string | null>(null);
  const [extHarnessFilter, setExtHarnessFilter] = useState<"all" | ExtensionHarness>("all");
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [collapsedMemGroups, setCollapsedMemGroups] = useState<Record<string, boolean>>({});
  const [expandedSurfacesByThread, setExpandedSurfacesByThread] = useState<Record<string, boolean>>({});
  const [inboxPulsing, setInboxPulsing] = useState(false);

  // Live native Chromium tab states keyed by bindingId (for Arc-style vertical tabs in the WEB sidebar)
  const [webStatesByBinding, setWebStatesByBinding] = useState<
    Record<string, NativeWebViewState>
  >({});

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    let mounted = true;
    const off = desktop.web.onState((st) => {
      if (mounted) {
        setWebStatesByBinding((prev) => ({ ...prev, [st.bindingId]: st }));
      }
    });
    return () => {
      mounted = false;
      off();
    };
  }, []);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    let mounted = true;
    const browserIds = threads.flatMap((t) =>
      t.surfaces.filter((s) => s.kind === "browser").map((s) => s.bindingId),
    );
    for (const bid of browserIds) {
      void desktop.web.getState(bid).then((st) => {
        if (mounted && st) {
          setWebStatesByBinding((prev) => ({ ...prev, [bid]: st }));
        }
      });
    }
    return () => {
      mounted = false;
    };
  }, [threads]);

  // Launchpad: all installed macOS apps (with running pid + unread badge)
  const [installedApps, setInstalledApps] = useState<
    Array<{ name: string; bundlePath: string; bundleId: string; pid?: number; badge?: string }>
  >([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [failedIconKeys, setFailedIconKeys] = useState<Record<string, boolean>>({});
  const [seenBadges, setSeenBadges] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem("disbot:seen-app-badges") ?? "{}") as Record<
        string,
        string
      >;
    } catch {
      return {};
    }
  });

  const loadInstalledApps = async (forceRefresh = false, silent = false) => {
    if (!silent) {
      setAppsLoading(true);
      setAppsError(null);
    }
    try {
      const res = await api.listInstalledApps(forceRefresh);
      setInstalledApps(res.apps);
    } catch (err) {
      if (!silent) {
        setAppsError(err instanceof Error ? err.message : "读取本机应用失败");
      }
    } finally {
      if (!silent) setAppsLoading(false);
    }
  };

  // Gentle background refresh of installed apps + unread badges (keeps WeChat / Dock badges fresh across Spaces)
  useEffect(() => {
    let disposed = false;
    void loadInstalledApps(false, mode !== "apps");
    const timer = window.setInterval(() => {
      if (disposed || document.hidden) return;
      void loadInstalledApps(false, true);
    }, 5000);
    const onFocus = () => {
      if (!disposed) void loadInstalledApps(mode === "apps", true);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const hasUnseenAppBadge = useMemo(() => {
    const num = (s?: string) => {
      const n = Number.parseInt(s ?? "", 10);
      return Number.isFinite(n) ? n : s ? 1 : 0;
    };
    return installedApps.some((a) => a.badge && num(a.badge) > num(seenBadges[a.bundlePath]));
  }, [installedApps, seenBadges]);

  useEffect(() => {
    if (mode !== "apps") return;
    const next: Record<string, string> = {};
    for (const a of installedApps) {
      if (a.badge) next[a.bundlePath] = a.badge;
    }
    setSeenBadges(next);
    try {
      window.localStorage.setItem("disbot:seen-app-badges", JSON.stringify(next));
    } catch {
      // ignore
    }
  }, [mode, installedApps]);

  const webGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byThread = new Map<
      string,
      {
        thread: Thread;
        surfaces: Array<Thread["surfaces"][number]>;
        latestUpdatedAt: number;
      }
    >();
    for (const t of threads) {
      for (const s of t.surfaces) {
        if (s.kind !== "browser") continue;
        if (q) {
          const hay = `${s.title} ${s.currentUrl ?? ""} ${t.title}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        const entry = byThread.get(t.id);
        if (entry) {
          entry.surfaces.push(s);
          if (s.updatedAt > entry.latestUpdatedAt) entry.latestUpdatedAt = s.updatedAt;
        } else {
          byThread.set(t.id, { thread: t, surfaces: [s], latestUpdatedAt: s.updatedAt });
        }
      }
    }
    return [...byThread.values()]
      .map((g) => {
        const sorted = [...g.surfaces].sort((a, b) => {
          const aScore = a.controlOwner === "agent" ? 1 : 0;
          const bScore = b.controlOwner === "agent" ? 1 : 0;
          if (aScore !== bScore) return bScore - aScore;
          return b.updatedAt - a.updatedAt;
        });
        return {
          thread: g.thread,
          surfaces: sorted,
          primarySurface: sorted[0]!,
          isAgent: sorted.some((s) => s.controlOwner === "agent"),
          latestUpdatedAt: g.latestUpdatedAt,
        };
      })
      .sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt);
  }, [threads, query]);

  const agentDesktopItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<{
      thread: Thread;
      surface: Thread["surfaces"][number];
      pid: number;
      windowId: number;
    }> = [];
    for (const t of threads) {
      for (const s of t.surfaces) {
        if (s.kind !== "desktop" || s.controlOwner !== "agent") continue;
        const parsed = parseCuaTargetId(s.targetId);
        if (!parsed) continue;
        if (q) {
          const hay = `${s.title} ${s.hostLabel} ${t.title}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({ thread: t, surface: s, pid: parsed.pid, windowId: parsed.windowId });
      }
    }
    return out.sort((a, b) => b.surface.updatedAt - a.surface.updatedAt);
  }, [threads, query]);

  const agentActiveCuaIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of agentDesktopItems) set.add(item.surface.targetId);
    return set;
  }, [agentDesktopItems]);

  const agentByPid = useMemo(() => {
    const map = new Map<number, (typeof agentDesktopItems)[number]>();
    for (const item of agentDesktopItems) {
      if (!map.has(item.pid)) map.set(item.pid, item);
    }
    return map;
  }, [agentDesktopItems]);

  const filteredLaunchpadApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? installedApps.filter(
          (a) =>
            a.name.toLowerCase().includes(q) ||
            a.bundleId.toLowerCase().includes(q) ||
            a.bundlePath.toLowerCase().includes(q),
        )
      : installedApps;
    // Unread first -> running apps next -> alphabetical installed apps
    return [...list].sort((a, b) => {
      const aBadge = a.badge ? 1 : 0;
      const bBadge = b.badge ? 1 : 0;
      if (aBadge !== bBadge) return bBadge - aBadge;
      const aRun = a.pid ? 1 : 0;
      const bRun = b.pid ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" });
    });
  }, [installedApps, query]);

  useEffect(() => {
    if (inboxPulseTick <= 0) return;
    setInboxPulsing(true);
    const timer = window.setTimeout(() => setInboxPulsing(false), 1800);
    return () => window.clearTimeout(timer);
  }, [inboxPulseTick]);

  const filteredPhoneApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return phoneApps.filter((app) => {
      if (phoneListTab === "apps" && app.system && !q) return false;
      if (!q) return true;
      return `${app.name} ${app.bundle}`.toLowerCase().includes(q);
    });
  }, [phoneApps, phoneListTab, query]);

  const filteredPhoneFlows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return phoneFlows.filter((fl) => {
      if (!q) return true;
      return `${fl.name} ${fl.description} ${fl.app} ${fl.category} ${fl.id}`
        .toLowerCase()
        .includes(q);
    });
  }, [phoneFlows, query]);

  const boundDevices = devicesSnapshot?.devices ?? [];
  const hostDevice = devicesSnapshot?.host ?? null;
  const runnerReadiness = devicesSnapshot?.runnerReadiness ?? null;
  const boundRunnerDevice = boundDevices.find((d) => d.agentExecution.enabled) ?? null;

  const phoneDrivable = Boolean(boundRunnerDevice && phoneStatus?.status?.drivable);
  const consumerScreenStreaming = Boolean(
    consumerStatus?.screenChannel?.streaming ?? consumerStatus?.iosBroadcastStreaming,
  );
  const consumerScreenStalled = Boolean(
    consumerStatus?.screenState === "stalled" ||
      (consumerScreenStreaming &&
        typeof consumerStatus?.lastFrameAgeMs === "number" &&
        consumerStatus.lastFrameAgeMs > 15_000),
  );
  const consumerBtConnected = Boolean(
    consumerStatus?.controlChannel?.connected ?? consumerStatus?.btHidConnected,
  );
  const consumerBtSuspended = Boolean(
    consumerBtConnected &&
      (consumerStatus?.btHidSuspended ||
        consumerStatus?.controlChannel?.suspended ||
        consumerStatus?.btState === "suspended"),
  );
  const savedConsumerName = readSavedConsumerPhoneName();
  const consumerLive = Boolean(consumerScreenStreaming || consumerBtConnected);
  const consumerHasPaired = Boolean(
    consumerStatus?.hasPairedDevice ||
      consumerStatus?.btState === "standby" ||
      consumerStatus?.hidDemandMode === "standby" ||
      consumerLive ||
      (consumerStatus?.hasPairedDevice !== false && Boolean(savedConsumerName)),
  );
  const consumerStandby = Boolean(
    consumerHasPaired &&
      (consumerStatus?.btState === "standby" || consumerStatus?.hidDemandMode === "standby") &&
      consumerStatus?.controlOwner !== "agent" &&
      !consumerStatus?.macControlActive,
  );
  const consumerDisconnectedPaired = Boolean(
    consumerStatus !== null &&
      consumerHasPaired &&
      !consumerLive &&
      !consumerStandby &&
      consumerStatus.btState !== "standby" &&
      consumerStatus.hidDemandMode !== "standby",
  );
  const consumerNeedsWarning = Boolean(
    consumerStatus?.btState === "out_of_range" ||
      consumerScreenStalled ||
      consumerBtSuspended ||
      (consumerDisconnectedPaired && consumerStatus?.btState !== "reconnecting") ||
      (consumerScreenStreaming &&
        !consumerBtConnected &&
        !consumerStandby &&
        consumerStatus?.btState !== "standby" &&
        consumerStatus?.hidDemandMode !== "standby" &&
        consumerStatus?.btState !== "reconnecting"),
  );
  const phoneRailAttention = Boolean(
    consumerStatus?.btState === "out_of_range" ||
      consumerBtSuspended ||
      consumerScreenStalled,
  );
  const anyPhoneLive = Boolean(
    phoneDrivable ||
      ((consumerLive ||
        consumerStandby ||
        consumerStatus?.btState === "standby" ||
        consumerStatus?.hidDemandMode === "standby") &&
        !consumerNeedsWarning),
  );
  const consumerDeviceName =
    consumerStatus?.btConnectedDeviceName ||
    consumerStatus?.lastKnownDeviceName ||
    consumerStatus?.peerDeviceName ||
    savedConsumerName ||
    "已配对 iPhone";
  const rawConsumerOwner = consumerStatus?.agentOwner ?? null;
  const consumerOwnerRaw =
    rawConsumerOwner && rawConsumerOwner !== "disbot-ui" ? rawConsumerOwner : null;
  const consumerOwnerThread = useMemo(() => {
    if (!consumerOwnerRaw) return null;
    const stripped = consumerOwnerRaw.replace(/^disbot:/i, "").trim();
    return (
      threads.find(
        (t) => t.id === stripped || t.id.startsWith(stripped) || stripped.startsWith(t.id),
      ) ?? null
    );
  }, [consumerOwnerRaw, threads]);
  const consumerOwner = consumerOwnerThread?.title || consumerOwnerRaw;
  const consumerHumanTakeover = Boolean(consumerLive && consumerStatus?.agentPausedByHuman);
  const consumerAgentDriving = Boolean(
    (consumerLive || consumerStatus?.controlOwner === "agent") &&
      !consumerHumanTakeover &&
      (consumerStatus?.controlOwner === "agent" || Boolean(consumerOwner)),
  );
  const consumerCapLabel = consumerDisconnectedPaired
    ? consumerStatus?.btState === "reconnecting"
      ? "正在重连 · 请靠近电脑"
      : "已断开 · 超出范围或休眠"
    : consumerScreenStalled
      ? "画面信号中断 · 等待恢复"
      : consumerBtSuspended
        ? "已锁屏 · 请解锁"
        : consumerStandby
          ? consumerScreenStreaming
            ? "画面在线 · 手机键盘已归还"
            : "手机自由使用 · AI 按需秒连"
          : consumerStatus?.macControlActive && consumerBtConnected
            ? "电脑键鼠接管中"
            : consumerScreenStreaming && consumerBtConnected
              ? "实时画面 · 在线"
              : consumerBtConnected
                ? "蓝牙已连 · 待投屏"
                : "蓝牙已断开 · 仅可观看";
  const consumerCapTitle =
    consumerStatus?.disconnectReason ||
    (consumerStandby
      ? "蓝牙键鼠已自动释放，不影响手机软键盘与 120Hz 触控；AI 任务或点击「用电脑键鼠接管」时 1 秒自动连接"
      : consumerDisconnectedPaired
        ? "手机可能超出了蓝牙/Wi‑Fi 范围或已休眠，靠近电脑后将自动重连"
        : consumerScreenStalled
          ? "手机画面信号已中断（可能超出 Wi‑Fi 范围或共享已暂停）"
          : consumerScreenStreaming
            ? consumerBtConnected
              ? `Wi‑Fi 屏幕共享在线${consumerStatus?.fps ? ` (${Math.round(consumerStatus.fps)} FPS)` : ""} · 蓝牙键鼠已连接`
              : "蓝牙键鼠已断开（手机距离较远或蓝牙已关闭），当前仅可观看画面，靠近电脑后自动恢复控制"
            : consumerBtConnected
              ? "蓝牙键鼠已自动连接，在手机点「开启屏幕共享」即可看到画面"
              : undefined);
  const visibleBoundDevices = useMemo(() => {
    if (!consumerHasPaired) return boundDevices;
    const now = Date.now();
    return boundDevices.filter((d) => {
      const isLiveRunner = d.agentExecution.enabled && phoneDrivable;
      const recentlyOnline = Boolean(
        d.remoteControl.lastSeenAt && now - d.remoteControl.lastSeenAt < 120_000,
      );
      return isLiveRunner || recentlyOnline;
    });
  }, [boundDevices, consumerHasPaired, phoneDrivable]);
  const visibleDeviceCount = (consumerHasPaired ? 1 : 0) + visibleBoundDevices.length;

  // Retry any offline-failed native iOS app icons as soon as the iPhone connects
  useEffect(() => {
    if (!phoneDrivable) return;
    setFailedPhoneIcons((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      setPhoneIconEpoch((n) => n + 1);
      return {};
    });
  }, [phoneDrivable]);
  const rawPhoneOwner = boundRunnerDevice ? phoneStatus?.status?.owner : null;
  const phoneOwner = rawPhoneOwner && rawPhoneOwner !== "disbot-ui" ? rawPhoneOwner : null;
  const rawPhonePausedOwner = boundRunnerDevice ? phoneStatus?.status?.paused_owner : null;
  const phonePausedOwner =
    rawPhonePausedOwner && rawPhonePausedOwner !== "disbot-ui" ? rawPhonePausedOwner : null;
  const phoneHumanTakeover = Boolean(phoneDrivable && phoneStatus?.status?.human_takeover);
  const phoneAgentDriving = Boolean(
    phoneDrivable &&
      !phoneHumanTakeover &&
      (phoneStatus?.status?.control_owner === "agent" || Boolean(phoneOwner)),
  );
  const phoneDeviceName =
    (consumerLive ? consumerDeviceName : null) ||
    boundRunnerDevice?.name ||
    boundDevices[0]?.name ||
    "我的设备";

  const filteredMcpServers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mcpServers.filter((srv) => {
      if (extHarnessFilter !== "all" && !srv.builtin) {
        if (!srv.harnesses.includes(extHarnessFilter)) return false;
      }
      if (!q) return true;
      const hay = `${srv.name} ${srv.summary} ${srv.transport} ${srv.harnesses.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [mcpServers, query, extHarnessFilter]);

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((sk) => {
      if (extHarnessFilter !== "all") {
        if (!sk.harnesses.includes(extHarnessFilter)) return false;
      }
      if (!q) return true;
      const hay = `${sk.name} ${sk.description} ${sk.canonicalPath}`.toLowerCase();
      return hay.includes(q);
    });
  }, [skills, query, extHarnessFilter]);

  const memoryGroups = useMemo(() => {
    const allItems = memorySnapshot?.items ?? [];
    const q = query.trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (extHarnessFilter !== "all" && item.harness !== extHarnessFilter) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.description} ${item.projectLabel ?? ""} ${item.category ?? ""} ${item.filePath}`.toLowerCase();
      return hay.includes(q);
    });

    const groups = new Map<
      string,
      {
        key: string;
        label: string;
        harness: ExtensionHarness;
        items: MemoryItem[];
        latestAt: number;
      }
    >();

    for (const item of filtered) {
      const h = item.harness === "shared" ? "claude" : item.harness;
      const gKey =
        item.scope === "project" && item.projectKey
          ? `proj:${item.projectKey}`
          : `global:${h}`;
      const gLabel =
        item.scope === "project" && item.projectLabel
          ? item.projectLabel
          : h === "codex"
            ? "Codex 记忆"
            : h === "antigravity"
              ? "Antigravity 规则"
              : "Claude 全局";
      const existing = groups.get(gKey);
      if (existing) {
        existing.items.push(item);
        if (item.updatedAt > existing.latestAt) existing.latestAt = item.updatedAt;
      } else {
        groups.set(gKey, {
          key: gKey,
          label: gLabel,
          harness: h,
          items: [item],
          latestAt: item.updatedAt,
        });
      }
    }

    return [...groups.values()].sort((a, b) => b.latestAt - a.latestAt);
  }, [memorySnapshot, query, extHarnessFilter]);

  const totalMemoryCount = memorySnapshot?.items.length ?? 0;

  const directories = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, { repoRoot: string; name: string; items: Thread[] }>();
    for (const t of threads) {
      if (t.kind === "personal") continue;
      if (q) {
        const hay = `${t.title} ${t.repoRoot} ${t.branch ?? ""} ${t.provider}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const existing = map.get(t.repoRoot);
      if (existing) existing.items.push(t);
      else map.set(t.repoRoot, { repoRoot: t.repoRoot, name: folderName(t.repoRoot), items: [t] });
    }
    return [...map.values()]
      .map((dir) => ({
        ...dir,
        items: [...dir.items].sort((a, b) => b.updatedAt - a.updatedAt),
      }))
      .sort((a, b) => {
        const aLatest = Math.max(...a.items.map((x) => x.updatedAt));
        const bLatest = Math.max(...b.items.map((x) => x.updatedAt));
        return bLatest - aLatest;
      });
  }, [threads, query]);

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="brand-group" onClick={() => onOpenNew()}>
          <DisbotLogoMark size={26} />
          <span className="brand-wordmark">Disbot</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          {onOpenBrowserImport && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenBrowserImport}
              title="同步本机浏览器登录态（Chrome / Arc / Safari）"
            >
              <GlobeIcon size={15} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "dark" ? "切换到浅色主题" : "切换到深色石墨主题"}
          >
            {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title="收起侧边栏"
          >
            <SidebarLeftIcon size={16} />
          </button>
        </div>
      </div>

      {/* Intent-style 5-icon Sidebar Bar: Inbox · 项目 · WEB · APP · 手机 */}
      <div className="sidebar-mode-bar" role="tablist" aria-label="侧边栏导航">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "inbox"}
          className={`sidebar-mode-btn ${mode === "inbox" ? "active" : ""} ${inboxPulsing ? "is-pulsing" : ""}`}
          onClick={() => {
            onModeChange("inbox");
            setQuery("");
          }}
          title={inboxCount > 0 ? `Inbox（${inboxCount} 项待处理）` : "Inbox · 权限邮件与 Agent 消息"}
          aria-label="Inbox"
        >
          <span className={`inbox-icon-wrap ${inboxPulsing ? "is-nudging" : ""}`}>
            <InboxIcon size={15} />
          </span>
          {inboxCount > 0 && (
            <span
              className={`sidebar-mode-badge ${pendingApprovalCount > 0 ? "attention" : ""}`}
              aria-hidden="true"
            >
              {inboxCount > 9 ? "9+" : inboxCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "projects"}
          className={`sidebar-mode-btn ${mode === "projects" ? "active" : ""}`}
          onClick={() => {
            onModeChange("projects");
            setQuery("");
          }}
          title="项目目录与会话"
          aria-label="项目"
        >
          <FolderIcon size={15} />
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "web"}
          className={`sidebar-mode-btn ${mode === "web" ? "active" : ""}`}
          onClick={() => {
            onModeChange("web");
            setQuery("");
          }}
          title="WEB · 内置持久化浏览器"
          aria-label="WEB"
        >
          <GlobeIcon size={15} />
          {webGroups.length > 0 && (
            <span className="sidebar-mode-badge" aria-hidden="true">
              {webGroups.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "apps"}
          className={`sidebar-mode-btn ${mode === "apps" ? "active" : ""}`}
          onClick={() => {
            onModeChange("apps");
            setQuery("");
          }}
          title="APP · 本机 CUA 桌面应用"
          aria-label="APP"
        >
          <MonitorIcon size={15} />
          {agentActiveCuaIds.size > 0 ? (
            <span className="sidebar-mode-dot live" aria-hidden="true" />
          ) : hasUnseenAppBadge && mode !== "apps" ? (
            <span className="sidebar-mode-dot attention" aria-hidden="true" />
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "phone"}
          className={`sidebar-mode-btn ${mode === "phone" ? "active" : ""}`}
          onClick={() => {
            onModeChange("phone");
            setQuery("");
            onOpenPhoneStage();
          }}
          title={
            consumerHasPaired
              ? `手机 · ${consumerDeviceName}（${consumerCapLabel}）`
              : phoneDrivable
                ? `手机 · ${phoneDeviceName} 实时在线`
                : `手机 · ${phoneDeviceName}（无线互联）`
          }
          aria-label="手机"
        >
          <PhoneIcon size={15} />
          {anyPhoneLive ? (
            <span className="sidebar-mode-dot live" aria-hidden="true" />
          ) : phoneRailAttention ? (
            <span className="sidebar-mode-dot attention" aria-hidden="true" />
          ) : null}
        </button>
      </div>

      <div className="sidebar-search-wrap">
        <div className="sidebar-search-box">
          <span className="sidebar-search-icon">
            <SearchIcon size={14} />
          </span>
          <input
            className="sidebar-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "inbox"
                ? "搜索收件箱邮件或消息..."
                : mode === "projects"
                  ? "搜索项目或会话..."
                  : mode === "web"
                    ? "搜索已打开网页..."
                    : mode === "phone"
                      ? phoneListTab === "flows"
                        ? "搜索手机快捷流程..."
                        : "搜索 iPhone 应用或 Bundle..."
                      : mode === "mcp"
                        ? "搜索 MCP Server 或命令..."
                        : mode === "skills"
                          ? "搜索 Skill 名称或用途..."
                          : mode === "memory"
                            ? "搜索项目记忆、偏好或规则..."
                            : "筛选本机应用或窗口..."
            }
          />
          {mode === "apps" && (
            <button
              type="button"
              className="sidebar-search-action"
              disabled={appsLoading}
              onClick={() => void loadInstalledApps(true, false)}
              title="重新扫描全部已安装应用"
            >
              <RefreshIcon size={12} />
            </button>
          )}
          {mode === "phone" && (
            <button
              type="button"
              className="sidebar-search-action"
              onClick={onRefreshPhone}
              title="刷新设备状态、已配对设备与应用列表"
            >
              <RefreshIcon size={12} />
            </button>
          )}
          {(mode === "mcp" || mode === "skills" || mode === "memory") && (
            <button
              type="button"
              className="sidebar-search-action"
              disabled={extensionsLoading}
              onClick={onRefreshExtensions}
              title="重新扫描本机 MCP、Skills 与 Memory"
            >
              <RefreshIcon size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-scroll">
        {mode === "inbox" ? (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>Inbox</span>
              </span>
              {inboxCount > 0 && <span className="count-pill">{inboxCount}</span>}
            </div>

            {(() => {
              const q = query.trim().toLowerCase();
              const threadsMap = new Map(threads.map((t) => [t.id, t]));
              const filteredApprovals = approvals.filter((a) => {
                if (!q) return true;
                const t = threadsMap.get(a.threadId);
                return `${a.title} ${a.detail} ${t?.title ?? ""} ${t?.provider ?? ""}`
                  .toLowerCase()
                  .includes(q);
              });
              const reviewIds = new Set(reviewThreads.map((t) => t.id));
              const recentThreads = [...threads]
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .filter((t) => {
                  if (!q) return true;
                  return `${t.title} ${t.provider} ${t.branch ?? ""}`.toLowerCase().includes(q);
                });
              const filteredReviews = reviewThreads.filter((t) => {
                if (!q) return true;
                return `${t.title} ${t.provider} ${t.branch ?? ""}`.toLowerCase().includes(q);
              });
              const otherRecent = recentThreads.filter((t) => !reviewIds.has(t.id));

              if (filteredApprovals.length === 0 && filteredReviews.length === 0 && otherRecent.length === 0) {
                return (
                  <div className="sidebar-empty-hint">
                    <div>收件箱暂无消息</div>
                    <div style={{ fontSize: 12, color: "var(--text-4)" }}>
                      待审批权限与 Agent 回复会像邮件一样出现在这里
                    </div>
                  </div>
                );
              }

              return (
                <div className="sidebar-list-stack">
                  {filteredApprovals.map((ap) => {
                    const owner = threadsMap.get(ap.threadId);
                    const selected = activeThreadId === ap.threadId;
                    return (
                      <button
                        key={ap.id}
                        type="button"
                        className={`sidebar-mail-row ${selected ? "selected" : ""}`}
                        onClick={() => onSelectInboxItem({ kind: "approval", id: ap.id })}
                      >
                        <span className="sidebar-mail-head">
                          <span className="sidebar-mail-sender">
                            <span className="sidebar-mail-dot attention" aria-hidden="true" />
                            <span>{owner ? owner.title : "权限审批"}</span>
                          </span>
                          <span className="wt-age">{formatAge(ap.createdAt)}</span>
                        </span>
                        <span className="sidebar-mail-subject">{ap.title}</span>
                        <span className="sidebar-mail-snippet">
                          {owner ? HARNESS_LABEL[owner.provider] : "待审批"} · 点击进入会话审批
                        </span>
                      </button>
                    );
                  })}

                  {filteredReviews.map((t) => {
                    const diff = diffByThread[t.id];
                    const selected = activeThreadId === t.id;
                    return (
                      <button
                        key={`rev-${t.id}`}
                        type="button"
                        className={`sidebar-mail-row ${selected ? "selected" : ""}`}
                        onClick={() => onSelectInboxItem({ kind: "review", threadId: t.id })}
                      >
                        <span className="sidebar-mail-head">
                          <span className="sidebar-mail-sender">
                            <span className="sidebar-mail-dot live" aria-hidden="true" />
                            <span>{HARNESS_LABEL[t.provider]}</span>
                          </span>
                          <span className="wt-age">{formatAge(t.updatedAt)}</span>
                        </span>
                        <span className="sidebar-mail-subject">{t.title}</span>
                        <span className="sidebar-mail-snippet">
                          等待审阅
                          {diff && diff.files.length > 0
                            ? ` · +${diff.totalAdditions} -${diff.totalDeletions}`
                            : " · 点击打开会话"}
                        </span>
                      </button>
                    );
                  })}

                  {otherRecent.length > 0 && (
                    <>
                      {(filteredApprovals.length > 0 || filteredReviews.length > 0) && (
                        <div className="sidebar-divider" />
                      )}
                      {otherRecent.map((t) => {
                        const selected = activeThreadId === t.id;
                        return (
                          <button
                            key={`msg-${t.id}`}
                            type="button"
                            className={`sidebar-mail-row ${selected ? "selected" : ""}`}
                            onClick={() => onSelectInboxItem({ kind: "review", threadId: t.id })}
                          >
                            <span className="sidebar-mail-head">
                              <span className="sidebar-mail-sender">
                                <span
                                  className={`sidebar-mail-dot ${t.status === "running" ? "live" : ""}`}
                                  aria-hidden="true"
                                />
                                <span>{HARNESS_LABEL[t.provider]}</span>
                              </span>
                              <span className="wt-age">{formatAge(t.updatedAt)}</span>
                            </span>
                            <span className="sidebar-mail-subject">{t.title}</span>
                            <span className="sidebar-mail-snippet">
                              {t.status === "running" ? "正在回复中…" : "点击打开完整会话"}
                            </span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              );
            })()}
          </div>
        ) : mode === "phone" ? (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>我的设备</span>
                {visibleDeviceCount > 0 && (
                  <span className="wt-age" style={{ marginLeft: 6 }}>
                    {visibleDeviceCount}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => onOpenPairModal("qr")}
                title="手机扫码控电脑"
              >
                <PlusIcon size={14} />
              </button>
            </div>

            {hostDevice && (
              <div className="sidebar-phone-host-bar" title="手机扫码后将直接连接到这台 Mac">
                <span className="sidebar-phone-host-left">
                  <MonitorIcon size={12} />
                  <span>{hostDevice.name}</span>
                </span>
                <span className="ext-mono" style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                  {devicesSnapshot?.lanIp
                    ? `${devicesSnapshot.lanIp}:${devicesSnapshot.port}`
                    : "本机主机"}
                </span>
              </div>
            )}

            {!consumerHasPaired && visibleBoundDevices.length === 0 ? (
              <div className="sidebar-phone-empty-card">
                <div className="sidebar-phone-empty-title">还没有添加手机</div>
                <div className="sidebar-phone-empty-sub">
                  支持免开发者无线直连（Wi‑Fi 投屏 + 蓝牙 HID），也可扫码互连。
                </div>
                <button
                  type="button"
                  className="btn btn-sm phone-connect-cta"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() => onOpenPhoneStage()}
                >
                  <PhoneIcon size={12} />
                  <span>打开无线直连</span>
                </button>
              </div>
            ) : (
              <div className="sidebar-list-stack" style={{ marginBottom: 10 }}>
                {consumerHasPaired && (
                  <div
                    role="button"
                    tabIndex={0}
                    className={`sidebar-phone-card ${phoneStageOpen ? "selected" : ""} ${consumerNeedsWarning ? "warn" : "live"}`}
                    onClick={() => onOpenPhoneStage()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenPhoneStage();
                      }
                    }}
                  >
                    <div className="sidebar-phone-card-top">
                      <span className="sidebar-phone-card-ident">
                        <span className="phone-stage-icon-badge" aria-hidden="true">
                          <PhoneIcon size={13} />
                        </span>
                        <span className="sidebar-phone-card-name">{consumerDeviceName}</span>
                        <span
                          className={`sidebar-web-state-dot ${consumerNeedsWarning ? "warn" : "alive"}`}
                          aria-hidden="true"
                        />
                      </span>
                      <button
                        type="button"
                        className="sidebar-phone-toggle"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenPhoneStage();
                        }}
                      >
                        {consumerDisconnectedPaired ? "重连 / 查看" : "打开"}
                      </button>
                    </div>

                    <div className="sidebar-device-caps">
                      <span
                        className={`sidebar-device-cap ${consumerNeedsWarning ? "warn" : "on"}`}
                        title={consumerCapTitle}
                      >
                        {consumerCapLabel}
                      </span>
                      {consumerDisconnectedPaired && onForgetConsumerPhone && (
                        <button
                          type="button"
                          className="sidebar-phone-forget-link"
                          disabled={phoneOwnerBusy}
                          onClick={async (e) => {
                            e.stopPropagation();
                            setPhoneOwnerBusy(true);
                            try {
                              await onForgetConsumerPhone();
                            } finally {
                              setPhoneOwnerBusy(false);
                            }
                          }}
                          title="忘记此已配对手机记录，恢复为扫码添加新手机状态"
                        >
                          忘掉设备
                        </button>
                      )}
                    </div>

                    {(consumerAgentDriving || consumerHumanTakeover) && (
                      <div className="sidebar-phone-owner-row">
                        <span
                          className={`sidebar-agent-tag ${consumerHumanTakeover ? "paused" : ""}`}
                          title={consumerOwner || "AI"}
                        >
                          {consumerHumanTakeover
                            ? `已接管 · ${consumerOwner || "AI"} 暂停`
                            : `AI: ${consumerOwner || "Agent"}`}
                        </span>
                        <span className="sidebar-phone-owner-actions">
                          {consumerAgentDriving ? (
                            <button
                              type="button"
                              className="sidebar-phone-owner-btn primary"
                              disabled={phoneOwnerBusy}
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (!onTakeoverConsumerPhone) return;
                                setPhoneOwnerBusy(true);
                                try {
                                  await onTakeoverConsumerPhone();
                                  onOpenPhoneStage();
                                } finally {
                                  setPhoneOwnerBusy(false);
                                }
                              }}
                              title="立刻接管真机控制权（不断开 Wi-Fi 画面）"
                            >
                              我来接管
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="sidebar-phone-owner-btn primary"
                              disabled={phoneOwnerBusy}
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (!onHandbackConsumerPhone) return;
                                setPhoneOwnerBusy(true);
                                try {
                                  await onHandbackConsumerPhone();
                                } finally {
                                  setPhoneOwnerBusy(false);
                                }
                              }}
                              title="将控制权交回给 AI 继续执行"
                            >
                              交回 AI
                            </button>
                          )}
                          {onReleaseConsumerPhone && (
                            <button
                              type="button"
                              className="sidebar-phone-owner-release"
                              disabled={phoneOwnerBusy}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setPhoneOwnerBusy(true);
                                try {
                                  await onReleaseConsumerPhone();
                                } finally {
                                  setPhoneOwnerBusy(false);
                                }
                              }}
                              title="结束 AI 对手机的占用状态"
                            >
                              结束 AI 占用
                            </button>
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {visibleBoundDevices.map((dev) => {
                  const isRunner = dev.agentExecution.enabled;
                  const devDrivable = Boolean(isRunner && phoneDrivable);
                  const recentlyOnline = Boolean(
                    dev.remoteControl.lastSeenAt &&
                      Date.now() - dev.remoteControl.lastSeenAt < 120_000,
                  );
                  const confirmingDel = confirmRemoveDevId === dev.id;
                  return (
                    <div
                      key={dev.id}
                      role="button"
                      tabIndex={0}
                      className={`sidebar-phone-card ${phoneStageOpen && isRunner ? "selected" : ""} ${devDrivable ? "live" : ""}`}
                      onClick={() => onOpenPhoneStage()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenPhoneStage();
                        }
                      }}
                    >
                      <div className="sidebar-phone-card-top">
                        <span className="sidebar-phone-card-ident">
                          <span className="phone-stage-icon-badge" aria-hidden="true">
                            <PhoneIcon size={13} />
                          </span>
                          <span className="sidebar-phone-card-name">{dev.name}</span>
                          <span
                            className={`sidebar-web-state-dot ${devDrivable || recentlyOnline ? "alive" : "sleeping"}`}
                            aria-hidden="true"
                          />
                        </span>
                        {isRunner && phoneStatus?.daemonReachable ? (
                          <button
                            type="button"
                            className={`sidebar-phone-toggle ${devDrivable ? "" : "connect"}`}
                            disabled={
                              phoneBusy ||
                              Boolean(phoneStatus?.status?.reconnecting) ||
                              phoneStatus?.diagnostics?.phase === "connecting"
                            }
                            onClick={async (e) => {
                              e.stopPropagation();
                              setPhoneBusy(true);
                              try {
                                if (devDrivable) await onReleasePhone();
                                else {
                                  onOpenPhoneStage();
                                  await onConnectPhone();
                                }
                              } finally {
                                setPhoneBusy(false);
                              }
                            }}
                          >
                            {phoneBusy ||
                            phoneStatus?.status?.reconnecting ||
                            phoneStatus?.diagnostics?.phase === "connecting"
                              ? "连接中…"
                              : devDrivable
                                ? "交还"
                                : phoneStatus?.diagnostics?.phase === "blocked"
                                  ? "重试"
                                  : "连接"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="sidebar-phone-toggle"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenPairModal(isRunner ? "qr" : "runner", dev.id);
                            }}
                          >
                            {isRunner ? "扫码" : "真机"}
                          </button>
                        )}
                      </div>

                      <div className="sidebar-device-caps">
                        {dev.remoteControl.enabled && (
                          <span className="sidebar-device-cap on">
                            {recentlyOnline ? "控电脑 · 在线" : "远程控电脑"}
                          </span>
                        )}
                        {isRunner && (
                          <span className="sidebar-device-cap on">
                            {devDrivable ? "真机操控 · 在线" : "真机操控 · 待命"}
                          </span>
                        )}
                        <button
                          type="button"
                          className={`sidebar-device-unbind ${confirmingDel ? "danger" : ""}`}
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (!confirmingDel) {
                              setConfirmRemoveDevId(dev.id);
                              window.setTimeout(
                                () => setConfirmRemoveDevId((cur) => (cur === dev.id ? null : cur)),
                                3500,
                              );
                              return;
                            }
                            setConfirmRemoveDevId(null);
                            await onRemoveDevice(dev.id);
                          }}
                        >
                          {confirmingDel ? "确认解绑" : "解绑"}
                        </button>
                      </div>

                      {isRunner && (phoneAgentDriving || phoneHumanTakeover) && (
                        <div className="sidebar-phone-owner-row">
                          <span
                            className={`sidebar-agent-tag ${phoneHumanTakeover ? "paused" : ""}`}
                          >
                            {phoneHumanTakeover
                              ? `已接管 · ${phonePausedOwner || "Agent"} 暂停`
                              : `Agent: ${phoneOwner || "Agent"}`}
                          </span>
                          <span className="sidebar-phone-owner-actions">
                            {phoneAgentDriving ? (
                              <button
                                type="button"
                                className="sidebar-phone-owner-btn primary"
                                disabled={phoneOwnerBusy}
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  setPhoneOwnerBusy(true);
                                  try {
                                    await onTakeoverPhone();
                                    onOpenPhoneStage();
                                  } finally {
                                    setPhoneOwnerBusy(false);
                                  }
                                }}
                                title="接管真机控制权（不断开 Wi-Fi 画面）"
                              >
                                接管
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="sidebar-phone-owner-btn primary"
                                disabled={phoneOwnerBusy}
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  setPhoneOwnerBusy(true);
                                  try {
                                    await onHandbackPhone();
                                  } finally {
                                    setPhoneOwnerBusy(false);
                                  }
                                }}
                                title="将控制权交回给 Agent 继续执行"
                              >
                                交回给 Agent
                              </button>
                            )}
                            <button
                              type="button"
                              className="sidebar-phone-owner-release"
                              disabled={phoneOwnerBusy}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setPhoneOwnerBusy(true);
                                try {
                                  await onClearPhoneOwner();
                                } finally {
                                  setPhoneOwnerBusy(false);
                                }
                              }}
                              title="结束 Agent 占用状态"
                            >
                              结束占用
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {boundRunnerDevice && (
              <>
                <div className="sidebar-ext-filters" role="group" aria-label="手机列表视图">
                  <button
                    type="button"
                    className={`sidebar-ext-filter ${phoneListTab === "apps" ? "active" : ""}`}
                    onClick={() => setPhoneListTab("apps")}
                  >
                    <span>常用应用</span>
                  </button>
                  <button
                    type="button"
                    className={`sidebar-ext-filter ${phoneListTab === "all" ? "active" : ""}`}
                    onClick={() => setPhoneListTab("all")}
                  >
                    <span>全部 ({phoneApps.length})</span>
                  </button>
                  <button
                    type="button"
                    className={`sidebar-ext-filter ${phoneListTab === "flows" ? "active" : ""}`}
                    onClick={() => setPhoneListTab("flows")}
                  >
                    <span>Flows ({phoneFlows.length})</span>
                  </button>
                </div>

                {phoneListTab === "flows" ? (
                  filteredPhoneFlows.length === 0 ? (
                    <div className="sidebar-empty-hint">
                      <div>暂无匹配的手机快捷流程</div>
                    </div>
                  ) : (
                    <div className="sidebar-list-stack">
                      {filteredPhoneFlows.map((fl) => (
                        <button
                          key={fl.id}
                          type="button"
                          className="sidebar-ext-row"
                          onClick={() => onAssignPhone({ flow: fl })}
                          title={`${fl.name}\n${fl.description || fl.id}`}
                        >
                          <span className="sidebar-ext-row-top">
                            <span className="sidebar-ext-row-name">{fl.name}</span>
                            <span className="sidebar-mem-cat">{fl.steps} 步</span>
                          </span>
                          {fl.description && (
                            <span className="sidebar-ext-row-sub">{fl.description}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )
                ) : filteredPhoneApps.length === 0 ? (
                  <div className="sidebar-empty-hint">
                    <div>{phoneApps.length === 0 ? "暂无缓存的手机应用" : "没有匹配的手机应用"}</div>
                  </div>
                ) : (
                  <div className="sidebar-list-stack">
                    {filteredPhoneApps.map((app) => (
                      <div
                        key={app.bundle}
                        role="button"
                        tabIndex={0}
                        className="sidebar-app-row sidebar-phone-app-row"
                        onClick={() => onLaunchPhoneApp(app)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          onAssignPhone({ app });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onLaunchPhoneApp(app);
                          }
                        }}
                        title={
                          phoneDrivable
                            ? `点击在真机打开 ${app.name} · 右键或点 ✦ 交给 Agent`
                            : `${app.name}（${app.bundle}）· 点击查看真机，右键或点 ✦ 交给 Agent`
                        }
                      >
                        {failedPhoneIcons[app.bundle] ? (
                          <span className="sidebar-phone-app-badge" aria-hidden="true">
                            {app.name.slice(0, 1).toUpperCase()}
                          </span>
                        ) : (
                          <span className="sidebar-phone-app-icon-wrap" aria-hidden="true">
                            <img
                              className="sidebar-phone-app-icon"
                              src={
                                phoneIconEpoch > 0
                                  ? `/api/phone/app-icon?bundle=${encodeURIComponent(app.bundle)}&v=${phoneIconEpoch}`
                                  : `/api/phone/app-icon?bundle=${encodeURIComponent(app.bundle)}`
                              }
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={() =>
                                setFailedPhoneIcons((prev) =>
                                  prev[app.bundle] ? prev : { ...prev, [app.bundle]: true },
                                )
                              }
                            />
                          </span>
                        )}
                        <span className="sidebar-app-text">
                          <span className="sidebar-app-name">{app.name}</span>
                          <span className="sidebar-app-sub ext-mono">{app.bundle}</span>
                        </span>
                        <button
                          type="button"
                          className="sidebar-app-jump"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAssignPhone({ app });
                          }}
                          title={`把「${app.name}」交给 Agent 操作`}
                        >
                          <SparkleThinIcon size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        ) : mode === "web" ? (
          <div className="sidebar-section">
            <div className="sidebar-panel-actions">
              <button
                type="button"
                className="btn btn-sm"
                style={{ flex: 1 }}
                onClick={onOpenWebFromSidebar}
              >
                <PlusIcon size={13} />
                <span>新建网页</span>
              </button>
              {onOpenBrowserImport && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onOpenBrowserImport}
                  title="导入本机 Chrome / Arc / Safari 登录态"
                >
                  导入登录态
                </button>
              )}
            </div>

            {webGroups.length === 0 ? (
              <div className="sidebar-empty-hint">
                <div>当前还没有打开的内置网页</div>
                <div style={{ fontSize: 12, color: "var(--text-4)" }}>
                  点击上方「新建网页」复用本机登录态
                </div>
              </div>
            ) : (
              <div className="sidebar-list-stack">
                {webGroups.map(({ thread, surfaces, primarySurface, isAgent }) => {
                  const desktop = getDesktopBridge();

                  const displayTabs: Array<{
                    key: string;
                    bindingId: string;
                    tabId: string | null;
                    title: string;
                    host: string;
                    url: string;
                    favicon?: string;
                    selected: boolean;
                    alive: boolean;
                    canCloseTab: boolean;
                    canDetachBinding: boolean;
                  }> = [];

                  for (const surface of surfaces) {
                    const liveState = webStatesByBinding[surface.bindingId];
                    const liveTabs = liveState?.tabs ?? [];
                    const isSurfaceSelected = activeSurfaceId === surface.bindingId;

                    let fallbackHost = surface.currentUrl || "Built-in Chromium";
                    try {
                      if (surface.currentUrl) fallbackHost = new URL(surface.currentUrl).host;
                    } catch {
                      // keep raw string
                    }

                    if (desktop && liveTabs.length > 0) {
                      for (const tab of liveTabs) {
                        let host = tab.url || "";
                        try {
                          if (tab.url) host = new URL(tab.url).host;
                        } catch {
                          // keep raw
                        }
                        displayTabs.push({
                          key: `${surface.bindingId}:${tab.tabId}`,
                          bindingId: surface.bindingId,
                          tabId: tab.tabId,
                          title: tab.title || host || "新标签页",
                          host,
                          url: tab.url,
                          favicon: tab.favicon,
                          selected: isSurfaceSelected && liveState?.activeTabId === tab.tabId,
                          alive: tab.alive !== false,
                          canCloseTab: liveTabs.length > 1,
                          canDetachBinding: liveTabs.length <= 1 && surfaces.length > 1,
                        });
                      }
                    } else {
                      displayTabs.push({
                        key: surface.bindingId,
                        bindingId: surface.bindingId,
                        tabId: null,
                        title: surface.title || fallbackHost || "Web 页面",
                        host: fallbackHost,
                        url: surface.currentUrl ?? "",
                        favicon: undefined,
                        selected: isSurfaceSelected,
                        alive: false,
                        canCloseTab: false,
                        canDetachBinding: surfaces.length > 1,
                      });
                    }
                  }

                  return (
                    <div key={thread.id} className="sidebar-web-group">
                      <div className="sidebar-web-group-head">
                        <span className="sidebar-web-group-title">
                          <span>{thread.title}</span>
                          {isAgent && (
                            <span className="sidebar-agent-tag">
                              {thread.status === "running" ? "Agent 操作中" : "Agent 占用"}
                            </span>
                          )}
                        </span>
                        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
                          {desktop && (
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              onClick={() => {
                                onFocusWebFromSidebar(thread.id, primarySurface.bindingId);
                                void desktop.web.newTab(primarySurface.bindingId);
                              }}
                              title="在此浏览器新建标签页"
                            >
                              <PlusIcon size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 22, height: 22 }}
                            onClick={() => {
                              for (const s of surfaces) void onDetachSurface(s.bindingId);
                            }}
                            title="关闭此浏览器窗口"
                          >
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      </div>

                      <div className="sidebar-web-tabs">
                        {displayTabs.map((tab) => (
                          <div
                            key={tab.key}
                            role="button"
                            tabIndex={0}
                            className={`sidebar-app-row sidebar-web-tab-row ${tab.selected ? "selected" : ""} ${tab.alive ? "alive" : "sleeping"}`}
                            onClick={() => {
                              onFocusWebFromSidebar(thread.id, tab.bindingId);
                              if (desktop && tab.tabId) {
                                void desktop.web.selectTab(tab.bindingId, tab.tabId);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onFocusWebFromSidebar(thread.id, tab.bindingId);
                                if (desktop && tab.tabId) {
                                  void desktop.web.selectTab(tab.bindingId, tab.tabId);
                                }
                              }
                            }}
                            title={
                              tab.url
                                ? `${tab.title}\n${tab.url}\n${tab.alive ? "后台保活中" : "已休眠 · 点击唤醒"}`
                                : tab.title
                            }
                          >
                            <span
                              className={`sidebar-web-state-dot ${tab.alive ? "alive" : "sleeping"}`}
                              aria-hidden="true"
                            />
                            {tab.favicon ? (
                              <img
                                className="sidebar-web-favicon"
                                src={tab.favicon}
                                alt=""
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = "none";
                                }}
                              />
                            ) : (
                              <GlobeIcon size={13} className="sidebar-web-icon-fallback" />
                            )}
                            <span className="sidebar-app-text">
                              <span className="sidebar-app-name">{tab.title}</span>
                              {tab.host && <span className="sidebar-app-sub">{tab.host}</span>}
                            </span>
                            {(tab.canCloseTab || tab.canDetachBinding) && (
                              <button
                                type="button"
                                className="sidebar-app-jump"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (desktop && tab.tabId && tab.canCloseTab) {
                                    void desktop.web.closeTab(tab.bindingId, tab.tabId);
                                  } else {
                                    void onDetachSurface(tab.bindingId);
                                  }
                                }}
                                title="关闭标签页"
                              >
                                <CloseIcon size={11} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : mode === "apps" ? (
          <div className="sidebar-section">
            {agentDesktopItems.length > 0 && (
              <div className="sidebar-app-group">
                <div className="orca-sec-head" style={{ cursor: "default" }}>
                  <span className="orca-sec-title">
                    <span>Agent 占用</span>
                  </span>
                </div>
                <div className="sidebar-list-stack">
                  {agentDesktopItems.map(({ thread, surface, pid, windowId }) => {
                    const appName = surface.title.includes(" — ")
                      ? surface.title.slice(0, surface.title.indexOf(" — "))
                      : surface.title;
                    const isSelected = activeCuaTargetId === surface.targetId;
                    const iconKey = `pid:${pid}`;
                    const target: SurfaceTarget = {
                      targetId: surface.targetId,
                      kind: "desktop",
                      location: surface.location,
                      renderMode: surface.renderMode,
                      hostLabel: `${surface.hostLabel || appName} · 当前桌面`,
                      title: surface.title,
                      orientation: surface.orientation,
                      loggedInSession: true,
                    };
                    return (
                      <div
                        key={surface.bindingId}
                        role="button"
                        tabIndex={0}
                        className={`sidebar-app-row sidebar-cua-row alive ${isSelected ? "selected" : ""}`}
                        onClick={() => onSelectCuaAppFromSidebar(target)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectCuaAppFromSidebar(target);
                          }
                        }}
                        title={`${surface.title}（点击在主区查看实时画面）`}
                      >
                        <span className="sidebar-app-icon-wrap" aria-hidden="true">
                          {!failedIconKeys[iconKey] ? (
                            <img
                              className="sidebar-app-native-icon"
                              src={`/api/surfaces/cua-desktop/icon?pid=${pid}`}
                              alt=""
                              onError={() =>
                                setFailedIconKeys((prev) => ({ ...prev, [iconKey]: true }))
                              }
                            />
                          ) : (
                            <MonitorIcon size={16} className="sidebar-web-icon-fallback" />
                          )}
                          <span className="sidebar-app-agent-dot" />
                        </span>
                        <span className="sidebar-app-text">
                          <span className="sidebar-app-name-row">
                            <span className="sidebar-app-name">{appName}</span>
                            <span className="sidebar-agent-tag">
                              {thread.status === "running" ? "操作中" : "Agent 占用"}
                            </span>
                          </span>
                          <span className="sidebar-app-sub">{thread.title}</span>
                        </span>
                        <button
                          type="button"
                          className="sidebar-app-jump"
                          onClick={(e) => {
                            e.stopPropagation();
                            void api.focusCuaWindow(pid, windowId).catch(() => {});
                          }}
                          title="切到系统原生窗口"
                        >
                          <ExternalLinkIcon size={12} />
                        </button>
                        <button
                          type="button"
                          className="sidebar-app-jump"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDetachSurface(surface.bindingId);
                          }}
                          title="释放 Agent 占用"
                        >
                          <CloseIcon size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="sidebar-divider" />
              </div>
            )}

            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>启动台</span>
              </span>
              {filteredLaunchpadApps.length > 0 && (
                <span className="wt-age">{filteredLaunchpadApps.length}</span>
              )}
            </div>

            {appsLoading && installedApps.length === 0 ? (
              <div className="sidebar-empty-hint">正在读取本机应用…</div>
            ) : appsError && installedApps.length === 0 ? (
              <div className="sidebar-empty-hint">
                <div>{appsError}</div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() => void loadInstalledApps(true, false)}
                >
                  <RefreshIcon size={12} />
                  <span>重试扫描</span>
                </button>
              </div>
            ) : filteredLaunchpadApps.length === 0 ? (
              <div className="sidebar-empty-hint">没有匹配的本机应用</div>
            ) : (
              <div className="launchpad-grid">
                {filteredLaunchpadApps.map((app) => {
                  const agentItem = app.pid ? agentByPid.get(app.pid) : undefined;
                  const isRunning = typeof app.pid === "number";
                  const iconKey = app.bundlePath;
                  return (
                    <div
                      key={app.bundlePath}
                      role="button"
                      tabIndex={0}
                      className={`launchpad-tile ${isRunning ? "running" : "idle"} ${agentItem ? "agent-active" : ""}`}
                      onClick={() => {
                        if (agentItem) {
                          const s = agentItem.surface;
                          onSelectCuaAppFromSidebar({
                            targetId: s.targetId,
                            kind: "desktop",
                            location: s.location,
                            renderMode: s.renderMode,
                            hostLabel: `${s.hostLabel || app.name} · 当前桌面`,
                            title: s.title,
                            orientation: s.orientation,
                            loggedInSession: true,
                          });
                        } else {
                          void api.openInstalledApp(app.bundlePath).catch(() => {});
                        }
                      }}
                      onContextMenu={(e) => {
                        if (!onRequestAssignApp) return;
                        e.preventDefault();
                        onRequestAssignApp({
                          name: app.name,
                          bundlePath: app.bundlePath,
                          pid: app.pid,
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          if (agentItem) {
                            const s = agentItem.surface;
                            onSelectCuaAppFromSidebar({
                              targetId: s.targetId,
                              kind: "desktop",
                              location: s.location,
                              renderMode: s.renderMode,
                              hostLabel: `${s.hostLabel || app.name} · 当前桌面`,
                              title: s.title,
                              orientation: s.orientation,
                              loggedInSession: true,
                            });
                          } else {
                            void api.openInstalledApp(app.bundlePath).catch(() => {});
                          }
                        }
                      }}
                      title={
                        agentItem
                          ? `${app.name}（Agent 占用中 · 点击查看实时画面）`
                          : `${app.name}（点击切到原软件 · 右键或点左上角交给 Agent）`
                      }
                    >
                      {onRequestAssignApp && (
                        <button
                          type="button"
                          className="launchpad-assign-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestAssignApp({
                              name: app.name,
                              bundlePath: app.bundlePath,
                              pid: app.pid,
                            });
                          }}
                          title={`把 ${app.name} 交给 Agent 操作`}
                          aria-label={`把 ${app.name} 交给 Agent`}
                        >
                          <SparkleThinIcon size={11} />
                        </button>
                      )}
                      <span className="launchpad-icon-wrap" aria-hidden="true">
                        {!failedIconKeys[iconKey] ? (
                          <img
                            className="launchpad-icon"
                            src={`/api/surfaces/cua-desktop/icon?path=${encodeURIComponent(app.bundlePath)}`}
                            alt=""
                            loading="lazy"
                            onError={() =>
                              setFailedIconKeys((prev) => ({ ...prev, [iconKey]: true }))
                            }
                          />
                        ) : (
                          <MonitorIcon size={24} className="sidebar-web-icon-fallback" />
                        )}
                        {app.badge && (
                          <span className="launchpad-badge" aria-label={`${app.badge} 条未读`}>
                            {app.badge}
                          </span>
                        )}
                        {agentItem && <span className="launchpad-agent-dot" />}
                      </span>
                      <span className="launchpad-name">{app.name}</span>
                      <span
                        className={`launchpad-run-dot ${isRunning ? "on" : ""}`}
                        aria-hidden="true"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : mode === "mcp" ? (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>MCP Servers</span>
                <span className="wt-age" style={{ marginLeft: 6 }}>
                  {filteredMcpServers.length}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() =>
                  onSelectExtension({
                    kind: "mcp-create",
                    presetHarness: extHarnessFilter === "all" ? undefined : extHarnessFilter,
                  })
                }
                title={
                  extHarnessFilter === "all"
                    ? "新增 MCP Server"
                    : `给 ${HARNESS_LABEL[extHarnessFilter]} 新增 MCP`
                }
              >
                <PlusIcon size={14} />
              </button>
            </div>

            <div className="sidebar-ext-filters" role="group" aria-label="按引擎筛选 MCP">
              {EXT_HARNESS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`sidebar-ext-filter ${extHarnessFilter === f.id ? "active" : ""}`}
                  onClick={() => {
                    setExtHarnessFilter(f.id);
                    if (f.id !== "all") {
                      onSelectExtension({ kind: "mcp-harness", harness: f.id });
                    }
                  }}
                >
                  {f.id !== "all" && <HarnessBrandIcon provider={f.id} size={11} />}
                  <span>{f.label}</span>
                </button>
              ))}
            </div>

            {extHarnessFilter !== "all" && (
              <button
                type="button"
                className={`sidebar-ext-harness-bar ${
                  activeExtension?.kind === "mcp-harness" &&
                  activeExtension.harness === extHarnessFilter
                    ? "selected"
                    : ""
                }`}
                onClick={() =>
                  onSelectExtension({ kind: "mcp-harness", harness: extHarnessFilter })
                }
              >
                <span className="sidebar-ext-harness-bar-left">
                  <HarnessBrandIcon provider={extHarnessFilter} size={13} />
                  <span>给 {HARNESS_LABEL[extHarnessFilter]} 添加 / 批量同步</span>
                </span>
                <span className="sidebar-ext-harness-bar-count">
                  {filteredMcpServers.length}/{mcpServers.length}
                </span>
              </button>
            )}

            {extensionsLoading && mcpServers.length === 0 ? (
              <div className="sidebar-empty-hint">正在读取本机 MCP 配置…</div>
            ) : filteredMcpServers.length === 0 ? (
              <div className="sidebar-empty-hint">
                <div>没有匹配的 MCP Server</div>
              </div>
            ) : (
              <div className="sidebar-list-stack">
                {filteredMcpServers.map((srv) => {
                  const selected =
                    activeExtension?.kind === "mcp" && activeExtension.name === srv.name;
                  const synced = EXT_HARNESS_ORDER.filter((h) => srv.harnesses.includes(h));
                  return (
                    <button
                      key={srv.name}
                      type="button"
                      className={`sidebar-ext-row ${selected ? "selected" : ""}`}
                      onClick={() => onSelectExtension({ kind: "mcp", name: srv.name })}
                      title={`${srv.name}\n${srv.summary}`}
                    >
                      <span className="sidebar-ext-row-top">
                        <span className="sidebar-ext-row-name">{srv.name}</span>
                        <span className="sidebar-ext-badges" aria-hidden="true">
                          {srv.builtin ? (
                            <span className="sidebar-ext-builtin-pill">内置</span>
                          ) : (
                            synced.map((h) => (
                              <span key={h} className="sidebar-ext-harness-icon" title={HARNESS_LABEL[h]}>
                                <HarnessBrandIcon provider={h} size={12} />
                              </span>
                            ))
                          )}
                        </span>
                      </span>
                      <span className="sidebar-ext-row-sub ext-mono">{srv.summary}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : mode === "skills" ? (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>Skills</span>
                <span className="wt-age" style={{ marginLeft: 6 }}>
                  {filteredSkills.length}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() =>
                  onSelectExtension({
                    kind: "skill-create",
                    presetHarness: extHarnessFilter === "all" ? undefined : extHarnessFilter,
                  })
                }
                title={
                  extHarnessFilter === "all"
                    ? "新建 Skill"
                    : `给 ${HARNESS_LABEL[extHarnessFilter]} 新建 Skill`
                }
              >
                <PlusIcon size={14} />
              </button>
            </div>

            <div className="sidebar-ext-filters" role="group" aria-label="按引擎筛选 Skills">
              {EXT_HARNESS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`sidebar-ext-filter ${extHarnessFilter === f.id ? "active" : ""}`}
                  onClick={() => {
                    setExtHarnessFilter(f.id);
                    if (f.id !== "all") {
                      onSelectExtension({ kind: "skill-harness", harness: f.id });
                    }
                  }}
                >
                  {f.id !== "all" && <HarnessBrandIcon provider={f.id} size={11} />}
                  <span>{f.label}</span>
                </button>
              ))}
            </div>

            {extHarnessFilter !== "all" && (
              <button
                type="button"
                className={`sidebar-ext-harness-bar ${
                  activeExtension?.kind === "skill-harness" &&
                  activeExtension.harness === extHarnessFilter
                    ? "selected"
                    : ""
                }`}
                onClick={() =>
                  onSelectExtension({ kind: "skill-harness", harness: extHarnessFilter })
                }
              >
                <span className="sidebar-ext-harness-bar-left">
                  <HarnessBrandIcon provider={extHarnessFilter} size={13} />
                  <span>给 {HARNESS_LABEL[extHarnessFilter]} 添加 / 批量同步</span>
                </span>
                <span className="sidebar-ext-harness-bar-count">
                  {filteredSkills.length}/{skills.length}
                </span>
              </button>
            )}

            {extensionsLoading && skills.length === 0 ? (
              <div className="sidebar-empty-hint">正在扫描本机 Skills…</div>
            ) : filteredSkills.length === 0 ? (
              <div className="sidebar-empty-hint">
                <div>没有匹配的 Skill</div>
              </div>
            ) : (
              <div className="sidebar-list-stack">
                {filteredSkills.map((sk) => {
                  const selected =
                    activeExtension?.kind === "skill" &&
                    activeExtension.canonicalPath === sk.canonicalPath;
                  const synced = EXT_HARNESS_ORDER.filter((h) => sk.harnesses.includes(h));
                  return (
                    <button
                      key={sk.canonicalPath}
                      type="button"
                      className={`sidebar-ext-row ${selected ? "selected" : ""}`}
                      onClick={() =>
                        onSelectExtension({ kind: "skill", canonicalPath: sk.canonicalPath })
                      }
                      title={`${sk.name}\n${sk.description || sk.canonicalPath}`}
                    >
                      <span className="sidebar-ext-row-top">
                        <span className="sidebar-ext-row-name">{sk.name}</span>
                        <span className="sidebar-ext-badges" aria-hidden="true">
                          {synced.length > 0 ? (
                            synced.map((h) => (
                              <span key={h} className="sidebar-ext-harness-icon" title={HARNESS_LABEL[h]}>
                                <HarnessBrandIcon provider={h} size={12} />
                              </span>
                            ))
                          ) : (
                            <span className="sidebar-ext-builtin-pill">global</span>
                          )}
                        </span>
                      </span>
                      {sk.description && (
                        <span className="sidebar-ext-row-sub">{sk.description}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : mode === "memory" ? (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>Memory</span>
                <span className="wt-age" style={{ marginLeft: 6 }}>
                  {totalMemoryCount}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() =>
                  onSelectExtension({
                    kind: "memory-create",
                    presetHarness: extHarnessFilter === "all" ? undefined : extHarnessFilter,
                  })
                }
                title="新增记忆或全局规则"
              >
                <PlusIcon size={14} />
              </button>
            </div>

            {/* Pinned Global Shared Memory Hub */}
            {(() => {
              const linkedHarnesses = memorySnapshot
                ? EXT_HARNESS_ORDER.filter((h) => memorySnapshot.shared.harnesses[h].linked)
                : [];
              const isSharedSelected = activeExtension?.kind === "memory-shared";
              return (
                <button
                  type="button"
                  className={`sidebar-ext-row sidebar-mem-shared ${isSharedSelected ? "selected" : ""}`}
                  onClick={() => onSelectExtension({ kind: "memory-shared" })}
                >
                  <span className="sidebar-ext-row-top">
                    <span className="sidebar-mem-shared-title">
                      <MemoryIcon size={13} />
                      <span>全局共享记忆</span>
                    </span>
                    <span className="sidebar-ext-badges" aria-hidden="true">
                      {linkedHarnesses.length > 0 ? (
                        linkedHarnesses.map((h) => (
                          <span
                            key={h}
                            className="sidebar-ext-harness-icon"
                            title={`已同步至 ${HARNESS_LABEL[h]}`}
                          >
                            <HarnessBrandIcon provider={h} size={12} />
                          </span>
                        ))
                      ) : (
                        <span className="sidebar-ext-builtin-pill">点击同步</span>
                      )}
                    </span>
                  </span>
                  <span className="sidebar-ext-row-sub ext-mono">
                    ~/.agents/MEMORY.md · 一份写三家用
                  </span>
                </button>
              );
            })()}

            <div className="sidebar-ext-filters" role="group" aria-label="按引擎筛选记忆">
              {EXT_HARNESS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`sidebar-ext-filter ${extHarnessFilter === f.id ? "active" : ""}`}
                  onClick={() => setExtHarnessFilter(f.id)}
                >
                  {f.id !== "all" && <HarnessBrandIcon provider={f.id} size={11} />}
                  <span>{f.label}</span>
                </button>
              ))}
            </div>

            {extensionsLoading && !memorySnapshot ? (
              <div className="sidebar-empty-hint">正在扫描本机原厂记忆…</div>
            ) : memoryGroups.length === 0 ? (
              <div className="sidebar-empty-hint">
                <div>没有匹配的原厂记忆</div>
              </div>
            ) : (
              <div className="sidebar-mem-groups">
                {memoryGroups.map((group) => {
                  const collapsed =
                    !query.trim() && Boolean(collapsedMemGroups[group.key]);
                  return (
                    <div key={group.key} className="sidebar-mem-group">
                      <button
                        type="button"
                        className="sidebar-mem-group-head"
                        onClick={() =>
                          setCollapsedMemGroups((prev) => ({
                            ...prev,
                            [group.key]: !prev[group.key],
                          }))
                        }
                      >
                        <span className="sidebar-mem-group-left">
                          {collapsed ? (
                            <ChevronRightIcon size={12} />
                          ) : (
                            <ChevronDownIcon size={12} />
                          )}
                          <HarnessBrandIcon provider={group.harness} size={12} />
                          <span className="sidebar-mem-group-name">{group.label}</span>
                        </span>
                        <span className="wt-age">{group.items.length}</span>
                      </button>

                      {!collapsed && (
                        <div className="sidebar-list-stack">
                          {group.items.map((item) => {
                            const selected =
                              activeExtension?.kind === "memory-item" &&
                              activeExtension.filePath === item.filePath;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                className={`sidebar-ext-row sidebar-mem-row ${selected ? "selected" : ""}`}
                                onClick={() =>
                                  onSelectExtension({
                                    kind: "memory-item",
                                    filePath: item.filePath,
                                  })
                                }
                                title={`${item.name}\n${item.description || item.filePath}`}
                              >
                                <span className="sidebar-ext-row-top">
                                  <span className="sidebar-ext-row-name">{item.name}</span>
                                  {item.category && (
                                    <span className="sidebar-mem-cat">{item.category}</span>
                                  )}
                                </span>
                                {item.description && (
                                  <span className="sidebar-ext-row-sub">{item.description}</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="sidebar-section">
            <div className="orca-sec-head" style={{ cursor: "default" }}>
              <span className="orca-sec-title">
                <span>项目目录</span>
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => onOpenNew()}
                title="新建项目会话"
              >
                <PlusIcon size={14} />
              </button>
            </div>

            {directories.length === 0 ? (
              <div style={{ padding: "10px 8px", fontSize: 13.5, color: "var(--text-3)" }}>
                {query.trim() ? "没有匹配的项目会话" : "暂无项目会话"}
              </div>
            ) : (
              directories.map((dir) => {
                const collapsed = Boolean(collapsedDirs[dir.repoRoot]);
                return (
                  <div key={dir.repoRoot} className="dir-group">
                    <div
                      className="dir-head"
                      title={dir.repoRoot}
                      onClick={() =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir.repoRoot]: !prev[dir.repoRoot] }))
                      }
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span style={{ color: "var(--text-3)", display: "inline-flex", flexShrink: 0 }}>
                          <FolderIcon size={14} />
                        </span>
                        <span>{dir.name}</span>
                      </span>
                      <button
                        type="button"
                        className="dir-add-btn"
                        title={`在 ${dir.name} 下新建会话`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNew(dir.repoRoot);
                        }}
                      >
                        <PlusIcon size={14} />
                      </button>
                    </div>

                    {!collapsed &&
                      dir.items.map((t) => {
                        const isActive = activeThreadId === t.id;
                        const isRunning = t.status === "running";
                        const diff = diffByThread[t.id];
                        return (
                          <div
                            key={t.id}
                            className={`orca-wt-card ${isActive ? "active" : ""} ${isRunning ? "is-running" : ""}`}
                            onClick={() => onOpenThread(t.id)}
                          >
                            <div className="orca-wt-top">
                              <span className="orca-wt-title">{t.title}</span>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                {hasOpenPanes && (
                                  <button
                                    type="button"
                                    className="split-add-btn"
                                    title="在右侧分屏打开"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenThread(t.id, { split: "horizontal" });
                                    }}
                                  >
                                    分屏
                                  </button>
                                )}
                                <span className="wt-age">{formatAge(t.updatedAt)}</span>
                              </div>
                            </div>

                            {t.branch && (
                              <div
                                className="orca-wt-branch"
                                title={t.branch}
                                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                              >
                                <GitBranchIcon size={12} />
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                  {t.branch}
                                </span>
                              </div>
                            )}

                            {/* Nested Agent + Web/CUA child rows (Orca Worktree style) */}
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 3,
                                marginTop: 2,
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingTop: 2,
                                }}
                              >
                                <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                                  <AgentAvatar
                                    provider={t.provider}
                                    modelId={t.model}
                                    tone={threadAvatarTone(t)}
                                    size="sm"
                                  />
                                  {isRunning && (
                                    <span className="ai-wave-bars" style={{ color: "var(--liquid-run-ink)" }} aria-hidden="true">
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                  )}
                                  <span style={{ fontSize: 13, color: isRunning ? "var(--liquid-run-ink)" : "var(--text-2)" }}>
                                    {HARNESS_LABEL[t.provider]}
                                    {t.model && t.model !== "default" ? ` · ${t.model}` : ""}
                                  </span>
                                </span>

                                {diff && diff.files.length > 0 && (
                                  <span className="diff-stat-badge">
                                    <span className="diff-stat-add">+{diff.totalAdditions}</span>
                                    <span className="diff-stat-del">-{diff.totalDeletions}</span>
                                  </span>
                                )}
                              </div>

                              {t.surfaces.length > 0 && (() => {
                                const ordered = [...t.surfaces].sort((a, b) => {
                                  const aAg = a.controlOwner === "agent" ? 0 : 1;
                                  const bAg = b.controlOwner === "agent" ? 0 : 1;
                                  if (aAg !== bAg) return aAg - bAg;
                                  return b.updatedAt - a.updatedAt;
                                });
                                const isExpanded = Boolean(expandedSurfacesByThread[t.id]);
                                const hasOverflow = ordered.length > 6;
                                const visible =
                                  hasOverflow && !isExpanded ? ordered.slice(0, 5) : ordered;
                                const hiddenCount = ordered.length - visible.length;

                                return (
                                  <div
                                    className={`orca-surface-dock ${isExpanded ? "expanded" : ""}`}
                                  >
                                    {visible.map((s) => {
                                      let nativeIconSrc: string | null = null;
                                      let liveWebUrl = s.currentUrl ?? null;
                                      let tooltip = s.title;
                                      if (s.kind === "browser") {
                                        const liveWeb = webStatesByBinding[s.bindingId];
                                        const activeTab =
                                          liveWeb?.tabs.find((tb) => tb.tabId === liveWeb.activeTabId) ??
                                          liveWeb?.tabs[0];
                                        if (activeTab?.favicon) nativeIconSrc = activeTab.favicon;
                                        if (activeTab?.url) liveWebUrl = activeTab.url;
                                        tooltip = activeTab?.title || liveWebUrl || "Web";
                                      } else if (s.kind === "desktop") {
                                        const appName = s.title.includes(" — ")
                                          ? s.title.slice(0, s.title.indexOf(" — ")).trim()
                                          : s.title.trim();
                                        const clean = appName.toLowerCase();
                                        const matched = installedApps.find(
                                          (a) =>
                                            a.name.toLowerCase() === clean ||
                                            a.bundlePath.toLowerCase().endsWith(`/${clean}.app`),
                                        );
                                        if (matched) {
                                          nativeIconSrc = `/api/surfaces/cua-desktop/icon?path=${encodeURIComponent(matched.bundlePath)}`;
                                        }
                                      }
                                      return (
                                        <button
                                          key={s.bindingId}
                                          type="button"
                                          className={`orca-surface-chip ${
                                            s.controlOwner === "agent" ? "is-agent" : ""
                                          }`}
                                          title={tooltip}
                                          aria-label={tooltip}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onFocusSurface(t.id, s.bindingId);
                                          }}
                                        >
                                          <SurfaceAvatar
                                            kind={s.kind}
                                            tone={s.controlOwner === "human" ? "attention" : "active"}
                                            size="sm"
                                            iconSrc={nativeIconSrc}
                                            targetId={s.targetId}
                                            title={s.title}
                                            hostLabel={s.hostLabel}
                                            currentUrl={liveWebUrl}
                                          />
                                          {s.controlOwner === "agent" && (
                                            <span className="orca-surface-chip-dot" aria-hidden="true" />
                                          )}
                                        </button>
                                      );
                                    })}

                                    {hiddenCount > 0 && (
                                      <button
                                        type="button"
                                        className="orca-surface-chip orca-surface-more"
                                        title={`展开其余 ${hiddenCount} 个窗口`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setExpandedSurfacesByThread((prev) => ({
                                            ...prev,
                                            [t.id]: true,
                                          }));
                                        }}
                                      >
                                        +{hiddenCount}
                                      </button>
                                    )}

                                    {hasOverflow && isExpanded && (
                                      <button
                                        type="button"
                                        className="orca-surface-chip orca-surface-more"
                                        title="收起为单行"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setExpandedSurfacesByThread((prev) => ({
                                            ...prev,
                                            [t.id]: false,
                                          }));
                                        }}
                                      >
                                        −
                                      </button>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              }))}
          </div>
        )}
      </div>

      {/* Intent-style Bottom Utility Dock: MCP · Skills · Memory */}
      <div className="sidebar-ext-dock" role="tablist" aria-label="扩展与记忆">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "mcp"}
          className={`sidebar-ext-btn ${mode === "mcp" ? "active" : ""}`}
          onClick={() => {
            onModeChange("mcp");
            setQuery("");
            setExtHarnessFilter("all");
            onRefreshExtensions();
            if (
              activeExtension?.kind !== "mcp" &&
              activeExtension?.kind !== "mcp-create" &&
              activeExtension?.kind !== "mcp-harness"
            ) {
              if (mcpServers[0]) onSelectExtension({ kind: "mcp", name: mcpServers[0].name });
              else onSelectExtension({ kind: "mcp-create" });
            }
          }}
          title="MCP Servers · 统一管理并跨引擎复用"
        >
          <PlugIcon size={13} />
          <span>MCP</span>
          {mcpServers.length > 0 && (
            <span className="sidebar-ext-count">{mcpServers.length}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "skills"}
          className={`sidebar-ext-btn ${mode === "skills" ? "active" : ""}`}
          onClick={() => {
            onModeChange("skills");
            setQuery("");
            setExtHarnessFilter("all");
            onRefreshExtensions();
            if (
              activeExtension?.kind !== "skill" &&
              activeExtension?.kind !== "skill-create" &&
              activeExtension?.kind !== "skill-harness"
            ) {
              if (skills[0]) {
                onSelectExtension({ kind: "skill", canonicalPath: skills[0].canonicalPath });
              } else {
                onSelectExtension({ kind: "skill-create" });
              }
            }
          }}
          title="Skills · 本机统一浏览、编辑与跨引擎软链接同步"
        >
          <BookOpenIcon size={13} />
          <span>Skills</span>
          {skills.length > 0 && <span className="sidebar-ext-count">{skills.length}</span>}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "memory"}
          className={`sidebar-ext-btn ${mode === "memory" ? "active" : ""}`}
          onClick={() => {
            onModeChange("memory");
            setQuery("");
            setExtHarnessFilter("all");
            onRefreshExtensions();
            if (
              activeExtension?.kind !== "memory-shared" &&
              activeExtension?.kind !== "memory-item" &&
              activeExtension?.kind !== "memory-create"
            ) {
              onSelectExtension({ kind: "memory-shared" });
            }
          }}
          title="Memory · 原厂记忆浏览、编辑与跨引擎共享"
        >
          <MemoryIcon size={13} />
          <span>Memory</span>
          {totalMemoryCount > 0 && (
            <span className="sidebar-ext-count">{totalMemoryCount}</span>
          )}
        </button>
      </div>
    </aside>
  );
}
