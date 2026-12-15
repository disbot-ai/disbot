import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  CustomApiConfig,
  EffortLevel,
  HandoffThreadRequest,
  InlineReviewComment,
  PermissionMode,
  PromptAttachment,
  ProviderAuthSession,
  ProviderId,
  ProviderStatus,
  QueuedMessage,
  StoredEvent,
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfacePolicy,
  SurfaceTarget,
  Thread,
  TurnCheckpoint,
  WorkspaceDiff,
  WsClientMessage,
  WsServerMessage,
} from "@pilot/contracts";

export type ExtensionHarness = "claude" | "codex" | "antigravity";

export interface McpHarnessBinding {
  harness: ExtensionHarness | "disbot";
  scope: "global" | "project" | "builtin";
  configPath: string;
  projectPath?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  envMasked: Record<string, string>;
}

export interface UnifiedMcpServer {
  name: string;
  builtin?: boolean;
  transport: "stdio" | "http";
  summary: string;
  harnesses: Array<ExtensionHarness | "disbot">;
  bindings: McpHarnessBinding[];
}

export interface SkillHarnessBinding {
  harness: ExtensionHarness | "agents";
  path: string;
  isSymlink: boolean;
  resolvedPath: string;
}

export interface UnifiedSkill {
  name: string;
  description: string;
  canonicalPath: string;
  skillMdPath: string;
  harnesses: Array<ExtensionHarness | "agents">;
  bindings: SkillHarnessBinding[];
  updatedAt: number;
}

export type MemoryScope = "shared" | "global" | "project";

export interface SharedMemorySyncStatus {
  canonicalPath: string;
  exists: boolean;
  updatedAt: number;
  sizeBytes: number;
  harnesses: Record<
    ExtensionHarness,
    {
      targetPath: string;
      linked: boolean;
      hasOwnFile: boolean;
      sizeBytes: number;
    }
  >;
}

export interface MemoryItem {
  id: string;
  name: string;
  description: string;
  category?: string;
  harness: ExtensionHarness | "shared";
  scope: MemoryScope;
  filePath: string;
  projectKey?: string;
  projectLabel?: string;
  projectRoot?: string;
  isIndex?: boolean;
  updatedAt: number;
  sizeBytes: number;
}

export interface MemorySnapshot {
  shared: SharedMemorySyncStatus;
  items: MemoryItem[];
}

export interface IphoneDeviceInfo {
  name?: string;
  model?: string;
  ios?: string;
  product_type?: string;
  udid?: string;
}

export interface IphoneStatusPayload {
  ok: boolean;
  backend?: string;
  udid?: string;
  owner?: string | null;
  owner_lease_remaining_secs?: number;
  control_owner?: "human" | "agent";
  human_takeover?: boolean;
  paused_owner?: string | null;
  drivable?: boolean;
  mode?: string;
  device_state?: string;
  screen_state?: string;
  wda?: boolean;
  wda_actionable?: boolean;
  wda_locked?: boolean | null;
  releasing?: boolean;
  reconnecting?: boolean;
  warming?: boolean;
  released?: boolean;
  human_handoff?: boolean;
  hold_remaining_secs?: number;
  screen_private_secs?: number;
  hint?: string;
  next_step?: { en?: string; zh?: string };
  setup_blocked_on?: string;
  setup_phase?: string;
  setup_message?: string;
  mjpeg_stream_fresh?: boolean;
  capture_redacted?: boolean;
  version?: string;
  transport?: string;
  screen_width?: number;
  screen_height?: number;
  wda_rtt_ms?: number | null;
  lock_readiness?: {
    auto_lock_secs?: number | string | null;
    passcode_protected?: boolean | null;
    verdict?: string;
    hint?: { en?: string; zh?: string };
  };
  device?: IphoneDeviceInfo;
}

export interface PhoneDiagnosticCheck {
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

export interface PhoneFlowStep {
  id: "discover" | "trust" | "signing" | "channel";
  label: string;
  status: "done" | "active" | "blocked" | "pending";
  detail: string;
}

export interface PhoneLiveProbeSnapshot {
  checkedAt: number;
  macWifi: {
    online: boolean;
    lanIp: string | null;
  };
  vpnOrProxy: {
    detected: boolean;
    detail: string | null;
  };
  usb: {
    attached: boolean;
    matchedBound: boolean;
    deviceName: string | null;
  };
  wifi: {
    discovered: boolean;
    via: "lan_runner" | "usbmux_wifi" | "remote_browse" | null;
    ip: string | null;
  };
  signing: {
    hasIdentity: boolean;
    identityLabel: string | null;
    profileMatched: boolean;
    expired: boolean;
    expiresAt: number | null;
    hoursLeft: number | null;
  };
  wifiTunnelReady: boolean;
  zeroXcodeReady: boolean;
  rebootSuspected: boolean;
  isSavedOfflineRecord: boolean;
}

export interface PhoneConnectionDiagnostics {
  phase: "connected" | "connecting" | "blocked" | "standby" | "offline";
  blockedCode?: string;
  title: string;
  summary: string;
  actionHint?: string;
  primaryActionLabel?: string;
  canAutoConnect?: boolean;
  steps?: PhoneFlowStep[];
  liveProbe?: PhoneLiveProbeSnapshot;
  checks: PhoneDiagnosticCheck[];
}

export interface PhoneStatusResponse {
  installed: boolean;
  daemonReachable: boolean;
  baseUrl: string;
  device: IphoneDeviceInfo | null;
  status: IphoneStatusPayload | null;
  diagnostics?: PhoneConnectionDiagnostics;
  error?: string;
}

export interface PhoneAppItem {
  bundle: string;
  name: string;
  version?: string | null;
  system: boolean;
}

export interface PhoneFlowItem {
  id: string;
  name: string;
  description: string;
  app: string;
  category: string;
  risk: string;
  locale?: string;
  steps: number;
}

export interface DisbotDeviceRecord {
  id: string;
  name: string;
  platform: "macos" | "ios" | "android";
  model?: string;
  osVersion?: string;
  isThisDevice?: boolean;
  remoteControl: {
    enabled: boolean;
    transport: "lan" | "p2p" | "relay";
    lastSeenAt?: number;
    userAgent?: string;
  };
  agentExecution: {
    enabled: boolean;
    engine?: "disbot-runner";
    udid?: string;
    certRenewedAt?: number;
    certExpiresAt?: number;
  };
  pairedAt: number;
}

export interface RunnerSetupStep {
  id: "engine" | "daemon" | "trust_and_dev" | "wireless";
  label: string;
  done: boolean;
  detail: string;
}

export interface RunnerSetupReadiness {
  engine: "disbot-runner";
  installed: boolean;
  daemonReachable: boolean;
  deviceBound: boolean;
  drivable: boolean;
  signingIdentity?: string | null;
  device: IphoneDeviceInfo | null;
  steps: RunnerSetupStep[];
  recommendedAction:
    | "ready"
    | "click_connect"
    | "start_daemon"
    | "first_time_usb_setup"
    | "install_runner";
  summary: string;
}

export interface ProvisionJobState {
  running: boolean;
  phase: string;
  message: string;
  actionHint?: string;
  signingIdentity: string | null;
  updatedAt: number;
  logs: string[];
}

export interface DevicesSnapshot {
  host: DisbotDeviceRecord;
  devices: DisbotDeviceRecord[];
  lanIp: string | null;
  port: number;
  runnerReadiness: RunnerSetupReadiness;
}

export interface PairingSessionPublic {
  id: string;
  code: string;
  formattedCode: string;
  url: string;
  qrSvg: string;
  lanIp: string | null;
  port: number;
  expiresAt: number;
  claimedDeviceId?: string;
  host?: string;
  bridgeIp?: string | null;
  bridgePort?: number;
  btHostName?: string | null;
  deepLinkUrl?: string;
  cameraConnectUrl?: string;
}

export const CONSUMER_LAST_PAIRED_NAME_KEY = "disbot.phone.lastPairedName";

export function readSavedConsumerPhoneName(): string | null {
  try {
    const val = window.localStorage.getItem(CONSUMER_LAST_PAIRED_NAME_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function saveConsumerPhoneName(name: string | null) {
  try {
    if (name && name.trim()) {
      window.localStorage.setItem(CONSUMER_LAST_PAIRED_NAME_KEY, name.trim());
    } else {
      window.localStorage.removeItem(CONSUMER_LAST_PAIRED_NAME_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export type ConsumerBtState =
  | "standby"
  | "connected"
  | "suspended"
  | "reconnecting"
  | "out_of_range"
  | "never_paired";

export type ConsumerScreenState = "streaming" | "stalled" | "disconnected";

export interface ConsumerPhoneStatus {
  ok: boolean;
  bridgeRunning: boolean;
  awdlAdvertising: boolean;
  awdlServiceName: string | null;
  awdlTcpPort: number | null;
  macName: string;
  btName: string;
  btAddress: string | null;
  btDiscoverable: boolean;
  hidPublished: boolean;
  btHidConnected: boolean;
  btConnectedDeviceName: string | null;
  iosAppConnected: boolean;
  iosBroadcastStreaming: boolean;
  peerDeviceName: string | null;
  logicalWidth: number;
  logicalHeight: number;
  fps: number;
  frameCount: number;
  lastFrameAt: number | null;
  controlOwner: "human" | "agent";
  agentOwner: string | null;
  agentPausedByHuman: boolean;
  streamUrl: string;
  btL2capShimActive?: boolean;
  btHidSuspended?: boolean;
  blePairingAdvertising?: boolean;
  iosAssistiveTouchRunning?: boolean | null;
  pointerMode?: "absolute" | "relative-calibrated" | "relative" | string;
  transportMode?: "ble-hogp" | "classic-hid" | string;
  hasPairedDevice?: boolean;
  lastKnownDeviceName?: string | null;
  btState?: ConsumerBtState | string;
  screenState?: ConsumerScreenState | string;
  lastFrameAgeMs?: number | null;
  disconnectReason?: string | null;
  macControlActive?: boolean;
  hidDemandMode?: "standby" | "agent" | "mac_human" | "pairing" | string;
  screenChannel?: {
    transport: "wifi" | "usb" | "none";
    connected: boolean;
    streaming: boolean;
    fps: number;
  };
  controlChannel?: {
    transport: "bluetooth-hid" | "none";
    ready: boolean;
    connected: boolean;
    discoverable: boolean;
    suspended?: boolean;
    deviceName: string | null;
  };
}

export interface ConsumerPhoneInput {
  action:
    | "tap"
    | "swipe"
    | "scroll"
    | "type"
    | "key"
    | "home"
    | "back"
    | "spotlight"
    | "reset_cursor"
    | "pointer_enter"
    | "pointer_move"
    | "pointer_down"
    | "pointer_up"
    | "pointer_cancel"
    | "pointer_delta"
    | "wheel";
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  dx?: number;
  dy?: number;
  buttons?: number;
  actor?: "human" | "agent";
  fast?: boolean;
  text?: string;
  key?: string;
  modifiers?: string[];
}

export interface ConsumerPointerInput {
  action:
    | "pointer_enter"
    | "pointer_move"
    | "pointer_down"
    | "pointer_up"
    | "pointer_cancel"
    | "pointer_delta"
    | "wheel"
    | "tap";
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  buttons?: number;
  actor?: "human" | "agent";
  fast?: boolean;
}

export interface ConsumerPhoneInputResponse {
  ok: boolean;
  error?: string;
  method?: string;
  changed?: boolean;
}

export interface ConsumerTakeoverResponse {
  ok: boolean;
  status?: ConsumerPhoneStatus;
  controlOwner?: "human" | "agent";
  agentOwner?: string | null;
  agentPausedByHuman?: boolean;
}

export interface BootstrapResponse {
  version: string;
  defaultCwd: string;
  providers: ProviderStatus[];
  surfaces: SurfaceAdapterInfo[];
  threads: Thread[];
  pendingApprovals: ApprovalRequest[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  bootstrap: (refresh = false) =>
    req<BootstrapResponse>(refresh ? "/api/bootstrap?refresh=1" : "/api/bootstrap"),
  refreshProviders: () =>
    req<{ providers: ProviderStatus[] }>("/api/providers/refresh", { method: "POST" }),
  startProviderAuth: (
    provider: ProviderId,
    mode: "disbot-web" | "system-browser" = "disbot-web",
  ) =>
    req<{ session: ProviderAuthSession }>(`/api/providers/${provider}/auth/start`, {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  getProviderAuth: (provider: ProviderId, sessionId: string) =>
    req<{ session: ProviderAuthSession }>(
      `/api/providers/${provider}/auth/${encodeURIComponent(sessionId)}`,
    ),
  completeProviderAuth: (provider: ProviderId, sessionId: string, codeOrUrl: string) =>
    req<{ session: ProviderAuthSession; providers?: ProviderStatus[] }>(
      `/api/providers/${provider}/auth/complete`,
      {
        method: "POST",
        body: JSON.stringify({ sessionId, codeOrUrl }),
      },
    ),
  openProviderAuthInSystemBrowser: (provider: ProviderId, sessionId: string) =>
    req<{ session: ProviderAuthSession }>(`/api/providers/${provider}/auth/system-browser`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  cancelProviderAuth: (provider: ProviderId, sessionId: string) =>
    req<{ ok: boolean }>(`/api/providers/${provider}/auth/cancel`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  openPersonalAgent: (provider?: "claude" | "codex" | "antigravity") =>
    req<{ thread: Thread }>("/api/personal-agent", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }),
  createThread: (body: CreateThreadRequest) =>
    req<{ thread: Thread }>("/api/threads", { method: "POST", body: JSON.stringify(body) }),
  updateThread: (id: string, patch: { title?: string; taskGroup?: string | null }) =>
    req<{ thread: Thread }>(`/api/threads/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteThread: (id: string) => req<{ ok: boolean }>(`/api/threads/${id}`, { method: "DELETE" }),
  getEvents: (id: string) => req<{ events: StoredEvent[] }>(`/api/threads/${id}/events`),
  sendMessage: (
    id: string,
    prompt: string,
    opts?: {
      model?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionMode;
      attachments?: PromptAttachment[];
      forceSteer?: boolean;
    },
  ) =>
    req<{
      ok: boolean;
      queued?: boolean;
      queuedMessage?: QueuedMessage;
      thread?: Thread;
    }>(`/api/threads/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ prompt, ...opts }),
    }),
  uploadAttachment: (body: { name?: string; mimeType: string; dataBase64: string }) =>
    req<{ ok: boolean; attachment: PromptAttachment }>("/api/attachments", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getThreadQueue: (id: string) =>
    req<{ queue: QueuedMessage[] }>(`/api/threads/${encodeURIComponent(id)}/queue`),
  deleteQueuedMessage: (id: string, msgId: string) =>
    req<{ ok: boolean; removed?: QueuedMessage; queue: QueuedMessage[] }>(
      `/api/threads/${encodeURIComponent(id)}/queue/${encodeURIComponent(msgId)}`,
      { method: "DELETE" },
    ),
  steerQueuedMessage: (id: string, msgId: string) =>
    req<{ ok: boolean; queue?: QueuedMessage[]; thread?: Thread }>(
      `/api/threads/${encodeURIComponent(id)}/queue/${encodeURIComponent(msgId)}/steer`,
      { method: "POST" },
    ),
  getThreadCheckpoints: (id: string) =>
    req<{ checkpoints: TurnCheckpoint[] }>(
      `/api/threads/${encodeURIComponent(id)}/checkpoints`,
    ),
  restoreThreadCheckpoint: (
    id: string,
    turnId: string,
    mode: "before" | "after" = "before",
  ) =>
    req<{ ok: boolean; backupRef?: string; diff?: WorkspaceDiff }>(
      `/api/threads/${encodeURIComponent(id)}/checkpoints/${encodeURIComponent(turnId)}/restore`,
      {
        method: "POST",
        body: JSON.stringify({ mode }),
      },
    ),
  interrupt: (id: string) => req<{ ok: boolean }>(`/api/threads/${id}/interrupt`, { method: "POST" }),
  warmupThread: (id: string) =>
    req<{ ok: boolean }>(`/api/threads/${encodeURIComponent(id)}/warmup`, { method: "POST" }),
  getDiff: (id: string) => req<{ diff: WorkspaceDiff }>(`/api/threads/${id}/diff`),
  sendReview: (id: string, comments: InlineReviewComment[], generalNote?: string) =>
    req<{ ok: boolean }>(`/api/threads/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ comments, generalNote }),
    }),
  handoff: (id: string, body: HandoffThreadRequest) =>
    req<{ thread: Thread }>(`/api/threads/${id}/handoff`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  commit: (id: string, message: string) =>
    req<{ output: string; diff: WorkspaceDiff }>(`/api/threads/${id}/commit`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  mergeWorktree: (id: string, commitMessage: string, cleanup = true) =>
    req<{ summary: string; thread: Thread }>(`/api/threads/${id}/merge`, {
      method: "POST",
      body: JSON.stringify({ commitMessage, cleanup }),
    }),
  resolveApproval: (id: string, decision: ApprovalDecision) =>
    req<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  listSurfaceTargets: (adapterId: string, cwd?: string, forceRefresh = false) => {
    const qs = new URLSearchParams();
    if (cwd) qs.set("cwd", cwd);
    if (forceRefresh) qs.set("refresh", "1");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return req<{ targets: SurfaceTarget[] }>(
      `/api/surfaces/${encodeURIComponent(adapterId)}/targets${suffix}`,
    );
  },
  previewCuaWindow: (pid: number, windowId: number, maxDim?: number) =>
    req<{
      ok: boolean;
      pid: number;
      windowId: number;
      mimeType?: "image/jpeg" | "image/png";
      dataBase64?: string;
      width?: number;
      height?: number;
      title?: string;
      error?: string;
    }>(
      `/api/surfaces/cua-desktop/preview?pid=${pid}&windowId=${windowId}${
        maxDim ? `&maxDim=${Math.round(maxDim)}` : ""
      }`,
    ),
  focusCuaWindow: (pid: number, windowId: number) =>
    req<{ ok: boolean }>("/api/surfaces/cua-desktop/focus", {
      method: "POST",
      body: JSON.stringify({ pid, windowId }),
    }),
  listInstalledApps: (refresh = false) =>
    req<{
      apps: Array<{
        name: string;
        bundlePath: string;
        bundleId: string;
        pid?: number;
        badge?: string;
      }>;
    }>(`/api/surfaces/cua-desktop/apps${refresh ? "?refresh=1" : ""}`),
  openInstalledApp: (bundlePath: string) =>
    req<{ ok: boolean; error?: string }>("/api/surfaces/cua-desktop/open", {
      method: "POST",
      body: JSON.stringify({ bundlePath }),
    }),
  assignAppToAgent: (payload: {
    threadId: string;
    bundlePath: string;
    appName: string;
    pid?: number;
  }) =>
    req<{
      ok: boolean;
      binding?: SurfaceBinding;
      pid?: number;
      windowId?: number;
      error?: string;
    }>("/api/surfaces/cua-desktop/assign", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  scrollCuaWindow: (payload: {
    pid: number;
    windowId: number;
    x?: number;
    y?: number;
    direction: "up" | "down" | "left" | "right";
    amount?: number;
  }) =>
    req<{
      ok: boolean;
      scrolled?: boolean;
      scrollNotice?: string;
      pid: number;
      windowId: number;
      mimeType?: "image/jpeg" | "image/png";
      dataBase64?: string;
      width?: number;
      height?: number;
      title?: string;
      error?: string;
    }>("/api/surfaces/cua-desktop/scroll", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  attachSurface: (
    threadId: string,
    body: { adapterId: string; targetId: string; policy?: SurfacePolicy; initialUrl?: string },
  ) =>
    req<{ binding: SurfaceBinding }>(`/api/threads/${threadId}/surfaces`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  detachSurface: (bindingId: string) =>
    req<{ ok: boolean }>(`/api/surfaces/bindings/${encodeURIComponent(bindingId)}`, {
      method: "DELETE",
    }),
  getSettings: () => req<{ customApiByProvider: Record<string, CustomApiConfig> }>("/api/settings"),
  saveSettings: (customApiByProvider: Record<string, CustomApiConfig>) =>
    req<{ ok: boolean }>("/api/settings", {
      method: "POST",
      body: JSON.stringify({ customApiByProvider }),
    }),
  listMcpServers: () => req<{ servers: UnifiedMcpServer[] }>("/api/extensions/mcp"),
  upsertMcpServer: (payload: {
    name: string;
    transport: "stdio" | "http";
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    preserveExistingEnv?: boolean;
    harnesses: ExtensionHarness[];
  }) =>
    req<{ servers: UnifiedMcpServer[] }>("/api/extensions/mcp", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  syncMcpServer: (payload: {
    name: string;
    targetHarness: ExtensionHarness;
    enabled: boolean;
  }) =>
    req<{ servers: UnifiedMcpServer[] }>("/api/extensions/mcp/sync", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  syncMcpServersBatch: (payload: {
    names: string[];
    targetHarness: ExtensionHarness;
    enabled: boolean;
  }) =>
    req<{ servers: UnifiedMcpServer[]; syncedCount: number; errors: string[] }>(
      "/api/extensions/mcp/sync-batch",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  deleteMcpServer: (name: string) =>
    req<{ servers: UnifiedMcpServer[] }>(
      `/api/extensions/mcp/${encodeURIComponent(name)}`,
      { method: "DELETE" },
    ),
  listSkills: () => req<{ skills: UnifiedSkill[] }>("/api/extensions/skills"),
  readSkillContent: (skillMdPath: string) =>
    req<{ content: string }>(
      `/api/extensions/skills/content?path=${encodeURIComponent(skillMdPath)}`,
    ),
  saveSkillContent: (skillMdPath: string, content: string) =>
    req<{ ok: boolean; skills: UnifiedSkill[] }>("/api/extensions/skills/content", {
      method: "PUT",
      body: JSON.stringify({ path: skillMdPath, content }),
    }),
  syncSkillToHarness: (payload: {
    skillName: string;
    canonicalPath: string;
    targetHarness: ExtensionHarness;
    enabled: boolean;
  }) =>
    req<{ skills: UnifiedSkill[] }>("/api/extensions/skills/sync", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  syncSkillsBatch: (payload: {
    items: Array<{ skillName: string; canonicalPath: string }>;
    targetHarness: ExtensionHarness;
    enabled: boolean;
  }) =>
    req<{ skills: UnifiedSkill[]; syncedCount: number; errors: string[] }>(
      "/api/extensions/skills/sync-batch",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  createSkill: (payload: {
    slug: string;
    description: string;
    body: string;
    harnesses: ExtensionHarness[];
  }) =>
    req<{ skill: UnifiedSkill; skills: UnifiedSkill[] }>("/api/extensions/skills/create", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteSkill: (canonicalPath: string) =>
    req<{ skills: UnifiedSkill[] }>(
      `/api/extensions/skills?path=${encodeURIComponent(canonicalPath)}`,
      { method: "DELETE" },
    ),
  listMemories: () => req<MemorySnapshot>("/api/extensions/memory"),
  readMemoryContent: (filePath: string) =>
    req<{ content: string }>(
      `/api/extensions/memory/content?path=${encodeURIComponent(filePath)}`,
    ),
  saveMemoryContent: (filePath: string, content: string) =>
    req<{ ok: boolean } & MemorySnapshot>("/api/extensions/memory/content", {
      method: "PUT",
      body: JSON.stringify({ path: filePath, content }),
    }),
  deleteMemoryFile: (filePath: string) =>
    req<{ ok: boolean } & MemorySnapshot>(
      `/api/extensions/memory/content?path=${encodeURIComponent(filePath)}`,
      { method: "DELETE" },
    ),
  syncSharedMemory: (payload: { targetHarness: ExtensionHarness; enabled: boolean }) =>
    req<MemorySnapshot>("/api/extensions/memory/sync-shared", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  promoteMemoryToShared: (payload: { filePath: string; title?: string }) =>
    req<{ snapshot: MemorySnapshot; sharedPath: string }>("/api/extensions/memory/promote", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  syncMemoryToProject: (payload: { filePath: string; projectRoot: string; title?: string }) =>
    req<{ targetFile: string; snapshot: MemorySnapshot }>("/api/extensions/memory/sync-project", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  createMemory: (payload: {
    target: "shared" | "antigravity-rule";
    title: string;
    body: string;
    harnesses?: ExtensionHarness[];
  }) =>
    req<{ filePath: string; snapshot: MemorySnapshot }>("/api/extensions/memory/create", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listDevices: () => req<DevicesSnapshot>("/api/devices"),
  createDevicePairing: () =>
    req<PairingSessionPublic>("/api/devices/pair/create", { method: "POST" }),
  startMobilePairing: async (): Promise<PairingSessionPublic> => {
    try {
      return await req<PairingSessionPublic>("/api/mobile/pair/start", { method: "POST" });
    } catch {
      return await req<PairingSessionPublic>("/api/devices/pair/create", { method: "POST" });
    }
  },
  getDevicePairingStatus: (id: string) =>
    req<{ exists: boolean; expired: boolean; claimed: boolean; device?: DisbotDeviceRecord }>(
      `/api/devices/pair/${encodeURIComponent(id)}`,
    ),
  bindScheme1Runner: (deviceId?: string) =>
    req<{ device: DisbotDeviceRecord; snapshot: DevicesSnapshot }>("/api/devices/bind-runner", {
      method: "POST",
      body: JSON.stringify(deviceId ? { deviceId } : {}),
    }),
  updateDevice: (id: string, patch: { name?: string; agentExecutionEnabled?: boolean }) =>
    req<{ device: DisbotDeviceRecord; snapshot: DevicesSnapshot }>(
      `/api/devices/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),
  removeDevice: (id: string) =>
    req<{ ok: boolean; snapshot: DevicesSnapshot }>(`/api/devices/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  bootstrapRunnerDaemon: () =>
    req<RunnerSetupReadiness>("/api/phone/runner/bootstrap", { method: "POST" }),
  getRunnerProvisionState: () => req<ProvisionJobState>("/api/phone/runner/provision"),
  startRunnerProvision: (deviceId?: string) =>
    req<ProvisionJobState>("/api/phone/runner/provision", {
      method: "POST",
      body: JSON.stringify(deviceId ? { deviceId } : {}),
    }),
  getPhoneStatus: () => req<PhoneStatusResponse>("/api/phone/status"),
  setPhoneMode: (mode: "agent" | "human", owner?: string | null) =>
    req<{ result: unknown; status: PhoneStatusResponse }>("/api/phone/mode", {
      method: "POST",
      body: JSON.stringify(owner !== undefined ? { mode, owner } : { mode }),
    }),
  setPhoneTakeover: (
    action: "takeover" | "handback" | "clear" = "takeover",
    owner?: string,
  ) =>
    req<{ ok: boolean; result: unknown; status: PhoneStatusResponse }>("/api/phone/takeover", {
      method: "POST",
      body: JSON.stringify(owner ? { action, owner } : { action }),
    }),
  releasePhoneOwner: () =>
    req<{ result: unknown; status: PhoneStatusResponse }>("/api/phone/release-owner", {
      method: "POST",
    }),
  sendPhoneInput: (action: Record<string, unknown>) =>
    req<{ ok: boolean; result: unknown }>("/api/phone/input", {
      method: "POST",
      body: JSON.stringify(action),
    }),
  savePhoneScreenshot: () =>
    req<{ ok: boolean; filePath: string; fileName: string; clipboardCopied: boolean }>(
      "/api/phone/screenshot/save",
      { method: "POST" },
    ),
  listPhoneApps: (refresh = false) =>
    req<{ apps: PhoneAppItem[]; source: "live" | "cache"; device?: string }>(
      `/api/phone/apps${refresh ? "?refresh=1" : ""}`,
    ),
  listPhoneFlows: () => req<{ flows: PhoneFlowItem[] }>("/api/phone/flows"),
  getConsumerPhoneStatus: async (): Promise<ConsumerPhoneStatus> => {
    const res = await req<ConsumerPhoneStatus>("/api/phone/consumer/status");
    const knownName =
      res.btConnectedDeviceName || res.lastKnownDeviceName || res.peerDeviceName || null;
    if (res.hasPairedDevice === false && !res.btHidConnected && !res.iosBroadcastStreaming) {
      saveConsumerPhoneName(null);
    } else if (
      knownName &&
      (res.hasPairedDevice || res.btHidConnected || res.iosBroadcastStreaming)
    ) {
      saveConsumerPhoneName(knownName);
    }
    return res;
  },
  forgetConsumerPhone: async (): Promise<ConsumerPhoneStatus> => {
    saveConsumerPhoneName(null);
    return await req<ConsumerPhoneStatus>("/api/phone/consumer/forget", {
      method: "POST",
    });
  },
  setConsumerMacControl: (enabled: boolean) =>
    req<{ ok: boolean; status?: ConsumerPhoneStatus; error?: string }>(
      "/api/phone/consumer/mac-control",
      {
        method: "POST",
        body: JSON.stringify({ enabled }),
      },
    ),
  prepareConsumerPhone: (opts?: {
    enableDiscoverable?: boolean;
    cleanStaleMacPairing?: boolean;
  }) =>
    req<ConsumerPhoneStatus>("/api/phone/consumer/prepare", {
      method: "POST",
      body: JSON.stringify(opts ?? { enableDiscoverable: true }),
    }),
  stopConsumerDiscoverable: () =>
    req<ConsumerPhoneStatus>("/api/phone/consumer/stop-discoverable", {
      method: "POST",
    }),
  sendConsumerPhoneInput: (input: ConsumerPhoneInput) =>
    req<ConsumerPhoneInputResponse>("/api/phone/consumer/input", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  sendConsumerPointer: (input: ConsumerPointerInput) =>
    req<ConsumerPhoneInputResponse>("/api/phone/consumer/pointer", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({ actor: "human", fast: true, ...input }),
    }),
  openConsumerPhoneApp: (name: string) =>
    req<{ ok: boolean; error?: string; opened?: boolean }>("/api/phone/consumer/open-app", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  popConsumerAssistiveTouch: (openSettings?: boolean) =>
    req<{ ok: boolean; error?: string }>("/api/phone/consumer/pop-assistive-touch", {
      method: "POST",
      body: JSON.stringify(openSettings ? { openSettings: true } : {}),
    }),
  setConsumerPhoneTakeover: (
    action: "takeover" | "handback" | "release" | "stop",
    owner?: string,
  ) =>
    req<ConsumerTakeoverResponse>("/api/phone/consumer/takeover", {
      method: "POST",
      body: JSON.stringify(owner ? { action, owner } : { action }),
    }),
};

export class PilotSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private disposed = false;

  constructor(private onMessage: (msg: WsServerMessage) => void) {
    this.connect();
  }

  private connect() {
    if (this.disposed) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onmessage = (ev) => {
      try {
        this.onMessage(JSON.parse(ev.data) as WsServerMessage);
      } catch {
        // ignore malformed frame
      }
    };

    ws.onclose = () => {
      if (this.disposed) return;
      this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
    };
  }

  send(msg: WsClientMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  dispose() {
    this.disposed = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    if (!this.ws) return;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      const ws = this.ws;
      ws.onopen = () => ws.close();
      ws.onmessage = null;
      ws.onclose = null;
    } else if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}
