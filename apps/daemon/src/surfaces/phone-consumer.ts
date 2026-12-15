import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONSUMER_MJPEG_PORT = Number(process.env.DISBOT_CONSUMER_MJPEG_PORT || "19200");
const CONSUMER_CTRL_PORT = Number(process.env.DISBOT_CONSUMER_CTRL_PORT || "19201");
const DAEMON_HTTP_PORT = Number(
  process.env.DISBOT_DAEMON_PORT || process.env.PILOT_PORT || "4310",
);

export interface ConsumerScreenChannelStatus {
  transport: "wifi" | "usb" | "none";
  connected: boolean;
  streaming: boolean;
  fps: number;
}

export interface ConsumerControlChannelStatus {
  transport: "bluetooth-hid" | "none";
  ready: boolean;
  connected: boolean;
  suspended?: boolean;
  discoverable: boolean;
  deviceName: string | null;
}

export interface ConsumerPhoneStatus {
  ok: boolean;
  bridgeRunning: boolean;
  binMtimeMs?: number;
  pid?: number;
  screenChannel: ConsumerScreenChannelStatus;
  controlChannel: ConsumerControlChannelStatus;
  awdlAdvertising: boolean;
  awdlServiceName: string;
  awdlTcpPort: number;
  macName: string;
  btName: string;
  btAddress: string;
  btDiscoverable: boolean;
  blePairingAdvertising?: boolean;
  bleCentralReady?: boolean;
  hidPublished: boolean;
  btHidConnected: boolean;
  btHidSuspended?: boolean;
  btL2capShimActive?: boolean;
  btConnectedDeviceName: string | null;
  hasPairedDevice?: boolean;
  lastKnownDeviceName?: string | null;
  btState?: "standby" | "connected" | "suspended" | "reconnecting" | "out_of_range" | "never_paired" | string;
  hidDemandMode?: "standby" | "agent" | "mac_human" | "pairing" | string;
  macControlActive?: boolean;
  screenState?: "streaming" | "stalled" | "disconnected" | string;
  lastFrameAgeMs?: number | null;
  disconnectReason?: string | null;
  activeActionLabel?: string | null;
  iosAppConnected: boolean;
  iosBroadcastStreaming: boolean;
  iosAssistiveTouchRunning?: boolean | null;
  assistiveTouchVerified?: boolean | null;
  peerDeviceName: string | null;
  logicalWidth: number;
  logicalHeight: number;
  fps: number;
  frameCount: number;
  lastFrameAt: number;
  controlOwner: "human" | "agent";
  agentOwner: string | null;
  pausedAgentOwner?: string | null;
  agentPausedByHuman: boolean;
  pointerCalibrated?: boolean;
  pointerSpanW?: number;
  pointerSpanH?: number;
  pointerOriginX?: number;
  pointerOriginY?: number;
  pointerMode?: "absolute" | "relative-calibrated" | "relative" | "hybrid" | "pure_abs" | "hybrid_nudge" | string;
  transportMode?: "ble-hogp" | "classic-hid" | string;
  absSupported?: boolean | null;
  streamUrl: string;
  error?: string;
}

export interface ConsumerPairingCard {
  version: 1;
  serviceType: "_disbot._tcp";
  macName: string;
  btName: string;
  lanHost: string;
  daemonPort: number;
  bridgeTcpPort: number;
  createdAt: number;
}

export interface ConsumerInputPayload {
  action:
    | "tap"
    | "double_tap"
    | "long_press"
    | "move"
    | "calibrate"
    | "swipe"
    | "scroll"
    | "wheel"
    | "type"
    | "clear_field"
    | "open_app"
    | "key"
    | "home"
    | "back"
    | "spotlight"
    | "app_switcher"
    | "reset_cursor"
    | "pointer_enter"
    | "pointer_move"
    | "pointer_delta"
    | "pointer_down"
    | "pointer_up"
    | "pointer_cancel";
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  dx?: number;
  dy?: number;
  buttons?: number;
  durationMs?: number;
  calibrate?: boolean;
  clear?: boolean;
  clear_before?: boolean;
  submit?: boolean;
  press_enter?: boolean;
  commit_ime?: boolean;
  pick?: number;
  mode?: "han" | "clipboard";
  actor?: "human" | "agent";
  fast?: boolean;
  app?: string;
  text?: string;
  key?: string;
  modifiers?: string[];
}

export interface ConsumerPointerPayload {
  action:
    | "pointer_enter"
    | "pointer_move"
    | "pointer_delta"
    | "pointer_down"
    | "pointer_up"
    | "pointer_cancel"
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

export interface ScreenElementBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ScreenElementItem {
  id: number;
  kind: "text" | "icon";
  role?: string;
  label: string;
  region?: string | null;
  near?: string | null;
  x: number;
  y: number;
  ptX: number;
  ptY: number;
  box: ScreenElementBox;
  confidence: number;
}

export interface ScreenElementsResult {
  ok: boolean;
  engine?: string;
  elapsedMs: number;
  ocrMs?: number;
  cvMs?: number;
  ocrCached?: boolean;
  roleCounts?: Record<string, number>;
  frameCount: number;
  logicalWidth: number;
  logicalHeight: number;
  count: number;
  elements: ScreenElementItem[];
  annotatedJpegBase64?: string;
  fetchedAt: number;
  error?: string;
}

/** Platform-agnostic screen visual element extractor contract (macOS Vision today; Windows OCR/ONNX ready). */
export interface ScreenElementExtractor {
  extract(opts?: { annotate?: boolean }): Promise<ScreenElementsResult>;
}

function getLocalLanIp(): string {
  const nets = os.networkInterfaces();
  for (const name of ["en0", "en1", ...Object.keys(nets)]) {
    const addrs = nets[name];
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.family === "IPv4" && !a.internal) {
        return a.address;
      }
    }
  }
  return "127.0.0.1";
}

function resolveBridgeBinPath(): string | null {
  const candidates = [
    ...(process.env.DISBOT_CONSUMER_BRIDGE_BIN ? [process.env.DISBOT_CONSUMER_BRIDGE_BIN] : []),
    path.resolve(__dirname, "../native/phone-consumer-hid/bin/disbot-consumer-bridge"),
    path.resolve(__dirname, "../../native/phone-consumer-hid/bin/disbot-consumer-bridge"),
    path.resolve(__dirname, "../../../native/phone-consumer-hid/bin/disbot-consumer-bridge"),
    path.resolve(process.cwd(), "apps/daemon/native/phone-consumer-hid/bin/disbot-consumer-bridge"),
    path.resolve(process.cwd(), "native/phone-consumer-hid/bin/disbot-consumer-bridge"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function decorateConsumerStatus(
  raw: Omit<ConsumerPhoneStatus, "screenChannel" | "controlChannel"> &
    Partial<Pick<ConsumerPhoneStatus, "screenChannel" | "controlChannel">>,
): ConsumerPhoneStatus {
  const screenConnected = Boolean(raw.iosAppConnected || raw.iosBroadcastStreaming);
  const screenStreaming = Boolean(raw.iosBroadcastStreaming);
  const btConnected = Boolean(raw.btHidConnected);
  const hasPairedDevice = Boolean(
    raw.hasPairedDevice ?? (btConnected || raw.btConnectedDeviceName || raw.lastKnownDeviceName),
  );
  const lastKnownDeviceName =
    raw.lastKnownDeviceName ?? raw.btConnectedDeviceName ?? raw.peerDeviceName ?? null;
  const btState =
    raw.btState ??
    (btConnected
      ? raw.btHidSuspended
        ? "suspended"
        : "connected"
      : hasPairedDevice
        ? "standby"
        : "never_paired");
  const screenState =
    raw.screenState ?? (screenStreaming ? "streaming" : "disconnected");
  const lastFrameAgeMs =
    typeof raw.lastFrameAgeMs === "number"
      ? raw.lastFrameAgeMs
      : raw.lastFrameAt > 0
        ? Math.max(0, Date.now() - raw.lastFrameAt)
        : null;
  let disconnectReason = raw.disconnectReason ?? null;
  if (!disconnectReason) {
    if (btState === "standby") {
      disconnectReason =
        screenState === "stalled"
          ? "手机画面信号已中断（可能超出 Wi‑Fi 范围或共享已暂停）"
          : null;
    } else if (btState === "suspended") {
      disconnectReason = "手机已锁屏休眠，点亮解锁屏幕即可恢复键鼠控制";
    } else if (screenState === "stalled") {
      disconnectReason = "手机画面信号已中断（可能超出 Wi‑Fi 范围或共享已暂停）";
    } else if (btState === "out_of_range" || btState === "reconnecting") {
      disconnectReason = screenStreaming
        ? "蓝牙键鼠已断开（手机距离较远或蓝牙已关闭），当前仅可观看画面，靠近电脑后自动恢复控制"
        : "手机已超出蓝牙/局域网范围或连接已断开，靠近电脑后将自动重连";
    }
  }
  const screenChannel: ConsumerScreenChannelStatus = {
    transport: screenConnected ? "wifi" : "none",
    connected: screenConnected,
    streaming: screenStreaming,
    fps: Number(raw.fps || 0),
  };
  const controlChannel: ConsumerControlChannelStatus = {
    transport: btConnected ? "bluetooth-hid" : "none",
    ready: Boolean(raw.hidPublished),
    connected: btConnected,
    suspended: Boolean(raw.btHidSuspended),
    discoverable: Boolean(raw.btDiscoverable),
    deviceName: raw.btConnectedDeviceName ?? lastKnownDeviceName,
  };
  return {
    ...raw,
    hasPairedDevice,
    lastKnownDeviceName,
    btState,
    screenState,
    lastFrameAgeMs,
    disconnectReason,
    screenChannel,
    controlChannel,
  };
}

export function formatConsumerBtDisconnectedMessage(status: ConsumerPhoneStatus): string {
  if (status.disconnectReason && status.hasPairedDevice) {
    return status.disconnectReason;
  }
  if (status.hasPairedDevice && status.btState !== "never_paired") {
    const devLabel = status.lastKnownDeviceName ? `「${status.lastKnownDeviceName}」` : "手机";
    if (status.iosBroadcastStreaming) {
      return `${devLabel}蓝牙键鼠已断开（可能距离较远或蓝牙已关闭），当前仅可观看画面；靠近电脑后将自动恢复控制。`;
    }
    return `${devLabel}已超出蓝牙/局域网范围或连接已断开，靠近电脑后将自动重连。`;
  }
  const btLabel = status.btName || status.macName || "Disbot";
  return `尚未配对手机蓝牙键鼠；请在 iPhone 端 Disbot 完成配对或在蓝牙中连接「${btLabel}」。`;
}

function fallbackOfflineStatus(error?: string): ConsumerPhoneStatus {
  const host = os.hostname().replace(/\.local$/i, "");
  return decorateConsumerStatus({
    ok: false,
    bridgeRunning: false,
    awdlAdvertising: false,
    awdlServiceName: "",
    awdlTcpPort: 0,
    macName: host,
    btName: host,
    btAddress: "",
    btDiscoverable: false,
    blePairingAdvertising: false,
    bleCentralReady: false,
    hidPublished: false,
    btHidConnected: false,
    btConnectedDeviceName: null,
    iosAppConnected: false,
    iosBroadcastStreaming: false,
    iosAssistiveTouchRunning: null,
    assistiveTouchVerified: null,
    peerDeviceName: null,
    logicalWidth: 402,
    logicalHeight: 874,
    fps: 0,
    frameCount: 0,
    lastFrameAt: 0,
    controlOwner: "human",
    agentOwner: null,
    agentPausedByHuman: false,
    streamUrl: "/api/phone/consumer/stream",
    ...(error ? { error } : {}),
  });
}

class ConsumerPhoneBridgeManager {
  private proc: ChildProcess | null = null;
  private adopted = false;
  private startInFlight: Promise<boolean> | null = null;
  private lastStderr = "";
  private controlOwner: "human" | "agent" = "human";
  private agentOwner: string | null = null;
  private pausedAgentOwner: string | null = null;
  private agentPausedByHuman = false;
  private hasExplicitOwnershipState = false;
  private latestElementsCache: ScreenElementsResult | null = null;
  private abortGeneration = 0;
  private stoppedByUser = false;
  private bridgeKnownLive = false;
  private readonly keepAliveAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 15_000,
    maxSockets: 8,
  });

  constructor() {
    // Keep detached healthy consumer-bridge alive across Node daemon restarts
    // so live ReplayKit video & Bluetooth HID are never dropped unnecessarily.
  }

  private applyOwnershipState(raw: ConsumerPhoneStatus): ConsumerPhoneStatus {
    if (!this.hasExplicitOwnershipState) {
      if (raw.controlOwner === "agent" || raw.agentOwner || raw.agentPausedByHuman) {
        this.controlOwner = raw.controlOwner === "agent" ? "agent" : "human";
        this.agentOwner = raw.agentOwner ?? null;
        this.agentPausedByHuman = Boolean(raw.agentPausedByHuman);
        this.pausedAgentOwner = this.agentPausedByHuman ? (raw.agentOwner ?? "Agent") : null;
        this.hasExplicitOwnershipState = true;
      }
      return {
        ...raw,
        pausedAgentOwner: this.pausedAgentOwner,
      };
    }
    return {
      ...raw,
      controlOwner: this.controlOwner,
      agentOwner: this.agentOwner,
      pausedAgentOwner: this.pausedAgentOwner,
      agentPausedByHuman: this.agentPausedByHuman,
    };
  }

  private async syncOwnershipToBridge(): Promise<void> {
    if (!this.hasExplicitOwnershipState) return;
    try {
      if (this.agentPausedByHuman) {
        if (this.pausedAgentOwner) {
          await this.ctrlRequest("POST", "/takeover", {
            action: "claim",
            owner: this.pausedAgentOwner,
          }, 1500);
        }
        await this.ctrlRequest("POST", "/takeover", { action: "takeover" }, 1500);
      } else if (this.controlOwner === "agent") {
        await this.ctrlRequest("POST", "/takeover", {
          action: "handback",
          owner: this.agentOwner || "Agent",
        }, 1500);
      } else {
        await this.ctrlRequest("POST", "/takeover", { action: "release" }, 1500);
      }
    } catch {
      // bridge may be temporarily unavailable
    }
  }

  private async probeCtrlHealth(timeoutMs = 700): Promise<ConsumerPhoneStatus | null> {
    try {
      const res = await fetch(`http://127.0.0.1:${CONSUMER_CTRL_PORT}/status`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      return decorateConsumerStatus((await res.json()) as ConsumerPhoneStatus);
    } catch {
      return null;
    }
  }

  private async requestBridgeShutdown(existing: ConsumerPhoneStatus): Promise<void> {
    try {
      await fetch(`http://127.0.0.1:${CONSUMER_CTRL_PORT}/shutdown`, {
        method: "POST",
        signal: AbortSignal.timeout(800),
      });
    } catch {
      // Older bridge binary may not support /shutdown; try PID fallback if reported
      if (typeof existing.pid === "number" && existing.pid > 1) {
        try {
          process.kill(existing.pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const stillUp = await this.probeCtrlHealth(250);
      if (!stillUp) return;
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  async ensureRunning(): Promise<boolean> {
    const bin = resolveBridgeBinPath();
    let diskMtimeMs = 0;
    if (bin) {
      try {
        diskMtimeMs = Math.floor(fs.statSync(bin).mtimeMs);
      } catch {
        diskMtimeMs = 0;
      }
    }

    // Adopt an already-running healthy local bridge if its binary matches disk
    // (only restart when the binary on disk is strictly newer!)
    const existing = await this.probeCtrlHealth(500);
    if (existing?.bridgeRunning) {
      const runningMtime = typeof existing.binMtimeMs === "number" ? existing.binMtimeMs : 0;
      const diskIsNewer = diskMtimeMs > 0 && (runningMtime === 0 || diskMtimeMs - runningMtime > 1000);
      if (!diskIsNewer) {
        this.adopted = true;
        return true;
      }
      // Binary on disk was rebuilt; gracefully cycle the stale bridge so new code takes effect
      await this.requestBridgeShutdown(existing);
    }

    if (this.startInFlight) {
      return this.startInFlight;
    }

    this.startInFlight = (async () => {
      if (!bin) {
        this.lastStderr = "disbot-consumer-bridge binary not found (run apps/daemon/native/phone-consumer-hid/build.sh)";
        return false;
      }

      if (this.proc && !this.proc.killed) {
        try {
          this.proc.kill("SIGTERM");
        } catch {
          // ignore
        }
        this.proc = null;
      }

      this.lastStderr = "";
      this.adopted = false;
      let logFd: number | "ignore" = "ignore";
      try {
        const logDir = path.join(os.homedir(), ".pilot");
        fs.mkdirSync(logDir, { recursive: true });
        logFd = fs.openSync(path.join(logDir, "consumer-bridge.log"), "a");
      } catch {
        logFd = "ignore";
      }

      const child = spawn(bin, [], {
        detached: true,
        env: {
          ...process.env,
          DISBOT_CONSUMER_MJPEG_PORT: String(CONSUMER_MJPEG_PORT),
          DISBOT_CONSUMER_CTRL_PORT: String(CONSUMER_CTRL_PORT),
          DISBOT_DAEMON_PORT: String(DAEMON_HTTP_PORT),
        },
        stdio: ["ignore", logFd, logFd],
      });
      if (typeof logFd === "number") {
        try {
          fs.closeSync(logFd);
        } catch {
          // ignore
        }
      }
      child.unref();
      this.proc = child;

      child.on("exit", () => {
        if (this.proc === child) {
          this.proc = null;
        }
      });

      // Wait up to 4s for HTTP control server to come online
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const st = await this.probeCtrlHealth(400);
        if (st?.bridgeRunning) {
          await this.syncOwnershipToBridge();
          return true;
        }
        if (child.exitCode !== null) {
          break;
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      return false;
    })().finally(() => {
      this.startInFlight = null;
    });

    return this.startInFlight;
  }

  stop(): void {
    if (!this.adopted && this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.proc = null;
  }

  private async ctrlRequest<T>(
    method: "GET" | "POST",
    endpoint: string,
    body?: Record<string, unknown>,
    timeoutMs = 5000,
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`http://127.0.0.1:${CONSUMER_CTRL_PORT}${endpoint}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  async getStatus(autoStart = true): Promise<ConsumerPhoneStatus> {
    if (autoStart) {
      const ok = await this.ensureRunning();
      if (!ok) {
        return this.applyOwnershipState(
          fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
        );
      }
    } else {
      const existing = await this.probeCtrlHealth(350);
      if (!existing) return this.applyOwnershipState(fallbackOfflineStatus());
      return this.applyOwnershipState(existing);
    }

    try {
      const { data } = await this.ctrlRequest<ConsumerPhoneStatus>("GET", "/status", undefined, 2500);
      return this.applyOwnershipState(decorateConsumerStatus(data));
    } catch (err) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(err instanceof Error ? err.message : String(err)),
      );
    }
  }

  async prepare(opts: {
    enableDiscoverable?: boolean;
    cleanStaleMacPairing?: boolean;
    targetDeviceName?: string;
  } = {}): Promise<ConsumerPhoneStatus> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return fallbackOfflineStatus(this.lastStderr || "Consumer bridge failed to start");
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>("POST", "/bt/prepare", {
      enableDiscoverable: opts.enableDiscoverable ?? true,
      cleanStaleMacPairing: opts.cleanStaleMacPairing ?? false,
      ...(opts.targetDeviceName ? { targetDeviceName: opts.targetDeviceName } : {}),
    });
    return decorateConsumerStatus(data);
  }

  async stopDiscoverable(): Promise<ConsumerPhoneStatus> {
    const existing = await this.probeCtrlHealth(400);
    if (!existing) {
      return fallbackOfflineStatus();
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>("POST", "/bt/stop-discoverable", {});
    return decorateConsumerStatus(data);
  }

  async startInAppPair(payload?: {
    deviceName?: string;
    targetDeviceName?: string;
    assistiveTouchRunning?: boolean | null;
  }): Promise<ConsumerPhoneStatus & { scanning?: boolean; removedStale?: string[] }> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const body: Record<string, unknown> = {};
    const devName = (payload?.deviceName ?? payload?.targetDeviceName ?? "").trim();
    if (devName) body.deviceName = devName;
    // iOS 27 UIAccessibility.isAssistiveTouchRunning has a false-negative bug; only forward positive true proof!
    if (payload?.assistiveTouchRunning === true) {
      body.assistiveTouchRunning = true;
    }
    const { data } = await this.ctrlRequest<
      ConsumerPhoneStatus & { scanning?: boolean; removedStale?: string[] }
    >("POST", "/bt/start-in-app-pair", body, 5000);
    const decorated = this.applyOwnershipState(decorateConsumerStatus(data));
    return {
      ...decorated,
      ...(typeof data.scanning === "boolean" ? { scanning: data.scanning } : {}),
      ...(Array.isArray(data.removedStale) ? { removedStale: data.removedStale } : {}),
    };
  }

  async cleanStalePairing(
    targetDeviceName?: string,
  ): Promise<ConsumerPhoneStatus & { removed?: string[] }> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const body: Record<string, unknown> = {};
    const clean = (targetDeviceName ?? "").trim();
    if (clean) body.targetDeviceName = clean;
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus & { removed?: string[] }>(
      "POST",
      "/bt/clean-stale",
      body,
      5000,
    );
    const decorated = this.applyOwnershipState(decorateConsumerStatus(data));
    return {
      ...decorated,
      ...(Array.isArray(data.removed) ? { removed: data.removed } : {}),
    };
  }

  async sendAirDropPairingCard(): Promise<{
    ok: boolean;
    cardPath: string;
    card: ConsumerPairingCard;
    error?: string;
  }> {
    const status = await this.getStatus(true);
    const lanHost = getLocalLanIp();
    const safeName = (status.macName || "DisbotMac").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 40) || "Mac";
    const cardPath = path.join(os.tmpdir(), `Disbot-${safeName}.disbot`);
    const card: ConsumerPairingCard = {
      version: 1,
      serviceType: "_disbot._tcp",
      macName: status.macName,
      btName: status.btName || status.macName,
      lanHost,
      daemonPort: DAEMON_HTTP_PORT,
      bridgeTcpPort: status.awdlTcpPort || 0,
      createdAt: Date.now(),
    };
    fs.writeFileSync(cardPath, `${JSON.stringify(card, null, 2)}\n`, "utf8");

    if (!status.bridgeRunning) {
      return {
        ok: false,
        cardPath,
        card,
        error: status.error || "Consumer bridge is not running",
      };
    }

    const { data } = await this.ctrlRequest<{ ok: boolean; cardPath?: string; error?: string | null }>(
      "POST",
      "/airdrop",
      { cardPath },
      8000,
    );
    return {
      ok: Boolean(data.ok),
      cardPath,
      card,
      ...(data.error ? { error: data.error } : {}),
    };
  }

  private fastCtrlPost<T>(
    endpoint: string,
    body: Record<string, unknown>,
    timeoutMs = 3000,
    useKeepAlive = true,
  ): Promise<{ status: number; data: T }> {
    return new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify(body), "utf8");
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: CONSUMER_CTRL_PORT,
          path: endpoint,
          method: "POST",
          agent: useKeepAlive ? this.keepAliveAgent : undefined,
          headers: {
            "content-type": "application/json",
            "content-length": payload.length,
            connection: useKeepAlive ? "keep-alive" : "close",
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            this.bridgeKnownLive = true;
            const raw = Buffer.concat(chunks).toString("utf8");
            try {
              const data = JSON.parse(raw) as T;
              resolve({ status: res.statusCode || 200, data });
            } catch {
              resolve({ status: res.statusCode || 500, data: { ok: false, message: raw } as unknown as T });
            }
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`Bridge timeout (${timeoutMs}ms)`));
      });
      req.on("error", (err) => {
        this.bridgeKnownLive = false;
        reject(err);
      });
      req.end(payload);
    });
  }

  async sendPointer(payload: ConsumerPointerPayload): Promise<{
    ok: boolean;
    statusCode: number;
    message?: string;
    btHidConnected?: boolean;
    elapsedMs?: number;
  }> {
    const wireBody: Record<string, unknown> = {
      ...payload,
      actor: payload.actor ?? "human",
      fast: payload.fast ?? true,
    };
    try {
      const { status: statusCode, data } = await this.fastCtrlPost<{
        ok: boolean;
        message?: string;
        btHidConnected?: boolean;
        elapsedMs?: number;
      }>("/hid/pointer", wireBody, 3000, true);
      return {
        ok: Boolean(data.ok),
        statusCode,
        ...(data.message ? { message: data.message } : {}),
        ...(typeof data.btHidConnected === "boolean" ? { btHidConnected: data.btHidConnected } : {}),
        ...(typeof data.elapsedMs === "number" ? { elapsedMs: data.elapsedMs } : {}),
      };
    } catch {
      // Bridge may have just restarted — ensure running once and retry cleanly
      const ok = await this.ensureRunning();
      if (!ok) {
        return { ok: false, statusCode: 503, message: this.lastStderr || "Consumer bridge offline" };
      }
      try {
        const { status: statusCode, data } = await this.fastCtrlPost<{
          ok: boolean;
          message?: string;
          btHidConnected?: boolean;
          elapsedMs?: number;
        }>("/hid/pointer", wireBody, 3000, true);
        return {
          ok: Boolean(data.ok),
          statusCode,
          ...(data.message ? { message: data.message } : {}),
          ...(typeof data.btHidConnected === "boolean" ? { btHidConnected: data.btHidConnected } : {}),
          ...(typeof data.elapsedMs === "number" ? { elapsedMs: data.elapsedMs } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          statusCode: 503,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  async sendInput(
    payload: ConsumerInputPayload,
    actor: "human" | "agent" = "human",
  ): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
    btHidConnected?: boolean;
    screenChanged?: boolean;
    changed?: boolean;
    method?: string;
    targetX?: number;
    targetY?: number;
    actualX?: number;
    actualY?: number;
    errPt?: number;
    passes?: number;
    elapsedMs?: number;
    rehomed?: boolean;
    wiggleMethod?: string;
  }> {
    if (actor === "agent" && this.stoppedByUser) {
      return {
        ok: false,
        statusCode: 409,
        message: "用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。",
      };
    }
    if (actor === "agent" && this.agentPausedByHuman) {
      return {
        ok: false,
        statusCode: 409,
        message: "用户已接管手机操控，Agent 操作已暂停；请等待用户点击「交回给 Agent」。",
      };
    }

    // Zero-overhead fast path: skip redundant GET /status round-trip when bridge is already known live!
    // The bridge itself enforces btHidConnected (returns 409) in <0.1ms.
    if (!this.bridgeKnownLive) {
      const status = await this.getStatus(true);
      if (!status.bridgeRunning) {
        return { ok: false, statusCode: 503, message: status.error || "Consumer bridge offline" };
      }
      this.bridgeKnownLive = true;
      if (actor === "agent" && status.agentPausedByHuman) {
        return {
          ok: false,
          statusCode: 409,
          message: "用户已接管手机操控，Agent 操作已暂停；请等待用户点击「交回给 Agent」。",
        };
      }
      if (payload.action !== "reset_cursor" && !status.btHidConnected && !status.hasPairedDevice) {
        return {
          ok: false,
          statusCode: 409,
          message: formatConsumerBtDisconnectedMessage(status),
          btHidConnected: false,
        };
      }
    }

    const wireBody: Record<string, unknown> = {
      ...(payload as unknown as Record<string, unknown>),
      actor: payload.actor ?? actor,
      ...(actor === "human" && payload.fast === undefined ? { fast: true } : {}),
    };

    const isLongKeyboardOp =
      payload.action === "type" ||
      payload.action === "clear_field" ||
      payload.action === "open_app";
    const postTimeoutMs = isLongKeyboardOp ? 60_000 : 18_000;

    const runPost = () =>
      this.fastCtrlPost<{
        ok: boolean;
        message?: string;
        error?: string;
        btHidConnected?: boolean;
        screenChanged?: boolean;
        changed?: boolean;
        method?: string;
        targetX?: number;
        targetY?: number;
        actualX?: number;
        actualY?: number;
        errPt?: number;
        passes?: number;
        elapsedMs?: number;
        rehomed?: boolean;
        wiggleMethod?: string;
      }>("/hid/input", wireBody, postTimeoutMs, false);

    let res: {
      status: number;
      data: {
        ok: boolean;
        message?: string;
        error?: string;
        btHidConnected?: boolean;
        screenChanged?: boolean;
        changed?: boolean;
        method?: string;
        targetX?: number;
        targetY?: number;
        actualX?: number;
        actualY?: number;
        errPt?: number;
        passes?: number;
        elapsedMs?: number;
        rehomed?: boolean;
        wiggleMethod?: string;
      };
    };
    try {
      res = await runPost();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = /timeout/i.test(msg);
      if (isTimeout) {
        // NEVER blindly retry a timed-out HID input (causes concurrent double-typing on BLE!).
        // Immediately abort any still-running bridge task so no zombie keystrokes leak into the phone.
        await this.fastCtrlPost("/hid/abort", {}, 2000, false).catch(() => {});
        return {
          ok: false,
          statusCode: 504,
          message: `键盘/操作超时（${postTimeoutMs}ms），已中止本次输入，避免重复键入；请检查手机输入框焦点与内容后重试。`,
        };
      }
      // For typing actions, never silently re-type on mid-stream disconnect either
      if (payload.action === "type") {
        return {
          ok: false,
          statusCode: 503,
          message: `输入连接中断（${msg}），已停止重试以避免重复输入。`,
        };
      }
      const ok = await this.ensureRunning();
      if (!ok) {
        return { ok: false, statusCode: 503, message: this.lastStderr || "Consumer bridge offline" };
      }
      res = await runPost();
    }
    const { status: statusCode, data } = res;
    return {
      ok: Boolean(data.ok),
      statusCode,
      message: data.message || data.error || (data.ok ? "ok" : "HID input failed"),
      btHidConnected: data.btHidConnected,
      ...(typeof data.screenChanged === "boolean" ? { screenChanged: data.screenChanged } : {}),
      ...(typeof data.changed === "boolean" ? { changed: data.changed } : {}),
      ...(typeof data.method === "string" ? { method: data.method } : {}),
      ...(typeof data.targetX === "number" ? { targetX: data.targetX } : {}),
      ...(typeof data.targetY === "number" ? { targetY: data.targetY } : {}),
      ...(typeof data.actualX === "number" ? { actualX: data.actualX } : {}),
      ...(typeof data.actualY === "number" ? { actualY: data.actualY } : {}),
      ...(typeof data.errPt === "number" ? { errPt: data.errPt } : {}),
      ...(typeof data.passes === "number" ? { passes: data.passes } : {}),
      ...(typeof data.elapsedMs === "number" ? { elapsedMs: data.elapsedMs } : {}),
      ...(typeof data.rehomed === "boolean" ? { rehomed: data.rehomed } : {}),
      ...(typeof data.wiggleMethod === "string" ? { wiggleMethod: data.wiggleMethod } : {}),
    };
  }

  async forgetPairedPhone(): Promise<ConsumerPhoneStatus> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>(
      "POST",
      "/bt/forget",
      {},
      5000,
    );
    return this.applyOwnershipState(decorateConsumerStatus(data));
  }

  async setMacControl(enabled: boolean): Promise<ConsumerPhoneStatus> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>(
      "POST",
      "/bt/mac-control",
      { enabled },
      8000,
    );
    return this.applyOwnershipState(decorateConsumerStatus(data));
  }

  async openApp(app: string): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
    result?: string;
    app: string;
  }> {
    const status = await this.getStatus(true);
    if (!status.bridgeRunning) {
      return { ok: false, statusCode: 503, message: status.error || "Consumer bridge offline", app };
    }
    if (!status.btHidConnected && !status.hasPairedDevice) {
      return {
        ok: false,
        statusCode: 409,
        message: formatConsumerBtDisconnectedMessage(status),
        app,
      };
    }
    const { status: statusCode, data } = await this.ctrlRequest<{
      ok: boolean;
      message?: string;
      error?: string;
      result?: string;
    }>("POST", "/hid/open-app", { app }, 24_000);
    return {
      ok: Boolean(data.ok),
      statusCode,
      message: data.message || data.error || (data.ok ? "opened" : "open_app failed"),
      ...(data.result ? { result: data.result } : {}),
      app,
    };
  }

  async popAssistiveTouch(opts?: { openSettings?: boolean }): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
  }> {
    const status = await this.getStatus(true);
    if (!status.bridgeRunning) {
      return { ok: false, statusCode: 503, message: status.error || "Consumer bridge offline" };
    }
    if (!status.btHidConnected && !status.hasPairedDevice) {
      return {
        ok: false,
        statusCode: 409,
        message: formatConsumerBtDisconnectedMessage(status),
      };
    }
    const { status: statusCode, data } = await this.ctrlRequest<{
      ok: boolean;
      message?: string;
      error?: string;
    }>(
      "POST",
      "/hid/pop-assistive-touch",
      opts?.openSettings ? { openSettings: true } : {},
      15_000,
    );
    return {
      ok: Boolean(data.ok),
      statusCode,
      message: data.message || data.error || (data.ok ? "ok" : "pop_assistive_touch failed"),
    };
  }

  async updateIosTelemetry(payload: {
    assistiveTouchRunning?: boolean | null;
    deviceName?: string;
  }): Promise<ConsumerPhoneStatus> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    // Never forward `assistiveTouchRunning: false` from iOS telemetry (iOS 27 false-negative bug).
    // Only forward `true` as positive proof; ground truth is verified Mac-side via live screen diff.
    const sanitized: Record<string, unknown> = {};
    if (payload.assistiveTouchRunning === true) {
      sanitized.assistiveTouchRunning = true;
    }
    if (typeof payload.deviceName === "string" && payload.deviceName.trim()) {
      sanitized.deviceName = payload.deviceName.trim();
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>(
      "POST",
      "/telemetry",
      sanitized,
      3000,
    );
    return this.applyOwnershipState(decorateConsumerStatus(data));
  }

  async clearField(): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
  }> {
    const status = await this.getStatus(true);
    if (!status.bridgeRunning) {
      return { ok: false, statusCode: 503, message: status.error || "Consumer bridge offline" };
    }
    if (!status.btHidConnected && !status.hasPairedDevice) {
      return {
        ok: false,
        statusCode: 409,
        message: formatConsumerBtDisconnectedMessage(status),
      };
    }
    const { status: statusCode, data } = await this.ctrlRequest<{
      ok: boolean;
      message?: string;
      error?: string;
    }>("POST", "/hid/clear-field", {}, 12_000);
    return {
      ok: Boolean(data.ok),
      statusCode,
      message: data.message || data.error || (data.ok ? "field cleared" : "clear_field failed"),
    };
  }

  async setPointerMode(
    mode: "hybrid" | "pure_abs" | "hybrid_nudge" | "relative",
  ): Promise<ConsumerPhoneStatus & { error?: string }> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>(
      "POST",
      "/hid/pointer-mode",
      { mode },
      4000,
    );
    return this.applyOwnershipState(decorateConsumerStatus(data));
  }

  async probeAbs(payload?: {
    testClicks?: boolean;
    tapX?: number;
    tapY?: number;
  }): Promise<{ statusCode: number; data: Record<string, unknown> }> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return {
        statusCode: 503,
        data: { ok: false, error: this.lastStderr || "Consumer bridge unavailable" },
      };
    }
    const { status: statusCode, data } = await this.ctrlRequest<Record<string, unknown>>(
      "POST",
      "/hid/probe-abs",
      (payload ?? {}) as Record<string, unknown>,
      25_000,
    );
    return { statusCode, data };
  }

  async calibrate(): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
    calibrated?: boolean;
    spanW?: number;
    spanH?: number;
    originX?: number;
    originY?: number;
    stops?: number[];
  }> {
    const status = await this.getStatus(true);
    if (!status.bridgeRunning) {
      return { ok: false, statusCode: 503, message: status.error || "Consumer bridge offline" };
    }
    if (!status.btHidConnected && !status.hasPairedDevice) {
      return {
        ok: false,
        statusCode: 409,
        message: formatConsumerBtDisconnectedMessage(status),
      };
    }
    const { status: statusCode, data } = await this.ctrlRequest<{
      ok: boolean;
      message?: string;
      error?: string;
      calibrated?: boolean;
      spanW?: number;
      spanH?: number;
      originX?: number;
      originY?: number;
      stops?: number[];
    }>("POST", "/hid/calibrate", {}, 20_000);
    return {
      ok: Boolean(data.ok),
      statusCode,
      message: data.message || data.error || (data.ok ? "calibrated" : "calibration failed"),
      ...(typeof data.calibrated === "boolean" ? { calibrated: data.calibrated } : {}),
      ...(typeof data.spanW === "number" ? { spanW: data.spanW } : {}),
      ...(typeof data.spanH === "number" ? { spanH: data.spanH } : {}),
      ...(typeof data.originX === "number" ? { originX: data.originX } : {}),
      ...(typeof data.originY === "number" ? { originY: data.originY } : {}),
      ...(Array.isArray(data.stops) ? { stops: data.stops } : {}),
    };
  }

  async setTakeover(
    action: "takeover" | "handback" | "release" | "claim",
    owner?: string | null,
  ): Promise<ConsumerPhoneStatus> {
    const normalizedOwner = owner?.trim() || null;
    this.hasExplicitOwnershipState = true;

    let bridgeAction: "takeover" | "handback" | "release" | "claim" = action;
    let bridgeOwner: string | null = normalizedOwner;

    if (action === "takeover") {
      this.pausedAgentOwner = this.agentOwner || this.pausedAgentOwner || normalizedOwner || "Agent";
      this.agentOwner = this.pausedAgentOwner;
      this.controlOwner = "human";
      this.agentPausedByHuman = true;
      bridgeOwner = null;
    } else if (action === "handback") {
      const restored = normalizedOwner || this.pausedAgentOwner || this.agentOwner || "Agent";
      this.stoppedByUser = false;
      this.controlOwner = "agent";
      this.agentOwner = restored;
      this.pausedAgentOwner = null;
      this.agentPausedByHuman = false;
      bridgeOwner = restored;
    } else if (action === "claim") {
      if (this.stoppedByUser) {
        return this.getStatus(false);
      }
      const claimedOwner = normalizedOwner || this.agentOwner || this.pausedAgentOwner || "Agent";
      if (this.agentPausedByHuman) {
        this.pausedAgentOwner = claimedOwner;
        this.agentOwner = claimedOwner;
        this.controlOwner = "human";
        bridgeOwner = claimedOwner;
      } else {
        this.controlOwner = "agent";
        this.agentOwner = claimedOwner;
        this.pausedAgentOwner = null;
        this.agentPausedByHuman = false;
        bridgeOwner = claimedOwner;
      }
    } else {
      // release
      this.controlOwner = "human";
      this.agentOwner = null;
      this.pausedAgentOwner = null;
      this.agentPausedByHuman = false;
      bridgeAction = "release";
      bridgeOwner = null;
    }

    const ok = await this.ensureRunning();
    if (!ok) {
      return this.applyOwnershipState(
        fallbackOfflineStatus(this.lastStderr || "Consumer bridge unavailable"),
      );
    }
    const { data } = await this.ctrlRequest<ConsumerPhoneStatus>("POST", "/takeover", {
      action: bridgeAction,
      ...(bridgeOwner ? { owner: bridgeOwner } : {}),
    });
    return this.applyOwnershipState(decorateConsumerStatus(data));
  }

  getAbortGeneration(): number {
    return this.abortGeneration;
  }

  isStoppedByUser(): boolean {
    return this.stoppedByUser;
  }

  clearStopGate(): void {
    this.stoppedByUser = false;
  }

  /**
   * Hard-stop any active/queued Consumer phone agent activity:
   * - Bumps `abortGeneration` & latches `stoppedByUser = true` so stray/in-flight MCP calls CANNOT re-claim.
   * - Sends `POST /hid/abort` to immediately break out of any active HID move/swipe/type loop & lift buttons/keys.
   * - Releases Agent ownership cleanly back to human.
   */
  async abortAndStopAgent(): Promise<ConsumerPhoneStatus> {
    this.abortGeneration += 1;
    this.stoppedByUser = true;
    this.hasExplicitOwnershipState = true;
    this.controlOwner = "human";
    this.agentOwner = null;
    this.pausedAgentOwner = null;
    this.agentPausedByHuman = false;

    const existing = await this.probeCtrlHealth(350);
    if (!existing?.bridgeRunning) {
      return this.applyOwnershipState(fallbackOfflineStatus());
    }

    // Fire /hid/abort and /takeover(release) in parallel for <25ms hardware stop
    await Promise.all([
      this.ctrlRequest("POST", "/hid/abort", {}, 1200).catch(() => {}),
      this.ctrlRequest("POST", "/takeover", { action: "release" }, 1200).catch(() => {}),
    ]);
    const fresh = await this.probeCtrlHealth(400);
    return this.applyOwnershipState(fresh ?? existing);
  }

  async proxyStream(clientReq: IncomingMessage, clientRes: ServerResponse): Promise<void> {
    const ok = await this.ensureRunning();
    if (!ok) {
      clientRes.writeHead(503, { "content-type": "application/json; charset=utf-8" });
      clientRes.end(JSON.stringify({ ok: false, error: this.lastStderr || "Consumer bridge offline" }));
      return;
    }

    clientReq.socket?.setNoDelay(true);
    clientRes.socket?.setNoDelay(true);

    const upReq = http.request(
      {
        hostname: "127.0.0.1",
        port: CONSUMER_MJPEG_PORT,
        path: "/mjpeg",
        method: "GET",
        agent: false,
      },
      (upRes) => {
        upRes.socket?.setNoDelay(true);
        clientRes.writeHead(upRes.statusCode ?? 200, {
          "content-type":
            upRes.headers["content-type"] || "multipart/x-mixed-replace; boundary=frame",
          "cache-control": "no-store, no-cache, must-revalidate",
          pragma: "no-cache",
          connection: "close",
          "x-accel-buffering": "no",
        });
        upRes.pipe(clientRes);
      },
    );

    upReq.on("socket", (s) => s.setNoDelay(true));
    upReq.on("error", (err) => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      }
      if (!clientRes.writableEnded) {
        clientRes.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });

    const cleanup = () => {
      upReq.destroy();
    };
    clientReq.on("close", cleanup);
    clientRes.on("close", cleanup);
    upReq.end();
  }

  async captureLatestScreenshot(): Promise<{ ok: boolean; buffer?: Buffer; error?: string }> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return { ok: false, error: this.lastStderr || "Consumer bridge offline" };
    }
    try {
      const res = await fetch(`http://127.0.0.1:${CONSUMER_MJPEG_PORT}/latest.jpg`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: txt || `HTTP ${res.status}` };
      }
      const arr = await res.arrayBuffer();
      return { ok: true, buffer: Buffer.from(arr) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async proxyScreenshot(clientRes: ServerResponse): Promise<void> {
    const shot = await this.captureLatestScreenshot();
    if (!shot.ok || !shot.buffer) {
      clientRes.writeHead(503, { "content-type": "application/json; charset=utf-8" });
      clientRes.end(JSON.stringify({ ok: false, error: shot.error || "No consumer frame available" }));
      return;
    }
    clientRes.writeHead(200, {
      "content-type": "image/jpeg",
      "content-length": String(shot.buffer.length),
      "cache-control": "no-store",
    });
    clientRes.end(shot.buffer);
  }

  async extractScreenElements(opts?: { annotate?: boolean }): Promise<ScreenElementsResult> {
    const ok = await this.ensureRunning();
    if (!ok) {
      return {
        ok: false,
        elapsedMs: 0,
        frameCount: 0,
        logicalWidth: 402,
        logicalHeight: 874,
        count: 0,
        elements: [],
        fetchedAt: Date.now(),
        error: this.lastStderr || "Consumer bridge offline",
      };
    }
    try {
      const annotate = opts?.annotate ? "1" : "0";
      const { data } = await this.ctrlRequest<Omit<ScreenElementsResult, "fetchedAt">>(
        "GET",
        `/vision/elements?annotate=${annotate}`,
        undefined,
        6000,
      );
      const result: ScreenElementsResult = {
        ok: Boolean(data.ok),
        elapsedMs: Number(data.elapsedMs ?? 0),
        frameCount: Number(data.frameCount ?? 0),
        logicalWidth: Number(data.logicalWidth ?? 402),
        logicalHeight: Number(data.logicalHeight ?? 874),
        count: Array.isArray(data.elements) ? data.elements.length : 0,
        elements: Array.isArray(data.elements) ? data.elements : [],
        ...(typeof data.annotatedJpegBase64 === "string" && data.annotatedJpegBase64
          ? { annotatedJpegBase64: data.annotatedJpegBase64 }
          : {}),
        ...(data.error ? { error: data.error } : {}),
        fetchedAt: Date.now(),
      };
      if (result.ok) {
        this.latestElementsCache = {
          ...result,
          annotatedJpegBase64: undefined,
        };
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        elapsedMs: 0,
        frameCount: 0,
        logicalWidth: 402,
        logicalHeight: 874,
        count: 0,
        elements: [],
        fetchedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async resolveElementTarget(opts: {
    element?: number;
    targetText?: string;
  }): Promise<{
    matched: ScreenElementItem | null;
    refreshed: boolean;
    availableCount: number;
    sampleLabels: string[];
  }> {
    let cache = this.latestElementsCache;
    let refreshed = false;
    const isStale = !cache || !cache.ok || Date.now() - cache.fetchedAt > 4000;

    // For `element: #id`, use cached table if recent (<12s) so the ID matches the table the Agent just saw;
    // for `targetText` or stale/missing cache, refresh cleanly if >4s old.
    if (opts.element !== undefined) {
      if (!cache || !cache.ok || Date.now() - cache.fetchedAt > 12_000) {
        cache = await this.extractScreenElements({ annotate: false });
        refreshed = true;
      }
      const found = cache.elements.find((e) => e.id === opts.element) ?? null;
      return {
        matched: found,
        refreshed,
        availableCount: cache.elements.length,
        sampleLabels: cache.elements.slice(0, 14).map((e) => `#${e.id} ${e.label}`),
      };
    }

    const query = (opts.targetText ?? "").trim();
    if (!query) {
      return { matched: null, refreshed: false, availableCount: cache?.elements.length ?? 0, sampleLabels: [] };
    }

    const matchIn = (items: ScreenElementItem[]): ScreenElementItem | null => {
      const qLower = query.toLowerCase();
      const qCompact = qLower.replace(/\s+/g, "");
      return (
        items.find((e) => e.label.trim().toLowerCase() === qLower) ??
        items.find((e) => e.label.trim().toLowerCase().replace(/\s+/g, "") === qCompact) ??
        items.find((e) => e.label.trim().toLowerCase().startsWith(qLower)) ??
        items.find((e) => e.label.toLowerCase().includes(qLower)) ??
        items.find((e) => e.label.toLowerCase().replace(/\s+/g, "").includes(qCompact)) ??
        items.find((e) => qLower.includes(e.label.trim().toLowerCase()) && e.label.trim().length >= 2) ??
        null
      );
    };

    if (isStale) {
      cache = await this.extractScreenElements({ annotate: false });
      refreshed = true;
    }
    let found = cache ? matchIn(cache.elements) : null;
    if (!found && !refreshed) {
      cache = await this.extractScreenElements({ annotate: false });
      refreshed = true;
      found = matchIn(cache.elements);
    }

    return {
      matched: found,
      refreshed,
      availableCount: cache?.elements.length ?? 0,
      sampleLabels: (cache?.elements ?? []).slice(0, 14).map((e) => `#${e.id} ${e.label}`),
    };
  }
}

export const consumerPhoneBridge = new ConsumerPhoneBridgeManager();

export const consumerScreenElementExtractor: ScreenElementExtractor = {
  extract: (opts) => consumerPhoneBridge.extractScreenElements(opts),
};

export async function extractConsumerScreenElements(opts?: {
  annotate?: boolean;
}): Promise<ScreenElementsResult> {
  return consumerPhoneBridge.extractScreenElements(opts);
}

export async function resolveConsumerElementTarget(opts: {
  element?: number;
  targetText?: string;
}) {
  return consumerPhoneBridge.resolveElementTarget(opts);
}

export function formatConsumerElementsForPrompt(res: ScreenElementsResult): string {
  if (!res.ok || res.elements.length === 0) {
    return "";
  }
  const lines = res.elements.map((el) => {
    const roleTag = el.role && el.role !== "text" ? `[${el.role}${el.region ? `/${el.region}` : ""}] ` : "";
    const labelStr =
      el.kind === "icon" && el.label.startsWith("[")
        ? `${el.label}${el.region ? `(${el.region})` : ""}`
        : `${roleTag}"${el.label}"`;
    return `#${el.id} ${labelStr} (x=${el.x.toFixed(3)}, y=${el.y.toFixed(3)})`;
  });
  return `[可点击界面元素列表 (${res.count}项, ${res.elapsedMs}ms, ${res.logicalWidth}x${res.logicalHeight}) - 直接传 phone_act(action:"tap", element:<编号>) 即可精准点击]:\n${lines.join("\n")}`;
}

export async function getConsumerPhoneStatus(autoStart = true): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.getStatus(autoStart);
}

export async function prepareConsumerPhone(opts?: {
  enableDiscoverable?: boolean;
  cleanStaleMacPairing?: boolean;
  targetDeviceName?: string;
}): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.prepare(opts);
}

export async function stopConsumerDiscoverable(): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.stopDiscoverable();
}

export async function startConsumerInAppPair(payload?: {
  deviceName?: string;
  targetDeviceName?: string;
  assistiveTouchRunning?: boolean | null;
}) {
  return consumerPhoneBridge.startInAppPair(payload);
}

export async function cleanConsumerStalePairing(targetDeviceName?: string) {
  return consumerPhoneBridge.cleanStalePairing(targetDeviceName);
}

export async function sendConsumerAirDropCard() {
  return consumerPhoneBridge.sendAirDropPairingCard();
}

export async function sendConsumerPhoneInput(
  payload: ConsumerInputPayload,
  actor: "human" | "agent" = "human",
) {
  return consumerPhoneBridge.sendInput(payload, actor);
}

export async function sendConsumerPhonePointer(payload: ConsumerPointerPayload) {
  return consumerPhoneBridge.sendPointer(payload);
}

export async function calibrateConsumerPhone() {
  return consumerPhoneBridge.calibrate();
}

export async function setConsumerPointerMode(
  mode: "hybrid" | "pure_abs" | "hybrid_nudge" | "relative",
) {
  return consumerPhoneBridge.setPointerMode(mode);
}

export async function probeConsumerAbs(payload?: {
  testClicks?: boolean;
  tapX?: number;
  tapY?: number;
}) {
  return consumerPhoneBridge.probeAbs(payload);
}

export async function openConsumerApp(app: string) {
  return consumerPhoneBridge.openApp(app);
}

export async function forgetConsumerPhone(): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.forgetPairedPhone();
}

export async function setConsumerMacControl(enabled: boolean): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.setMacControl(enabled);
}

export async function clearConsumerField() {
  return consumerPhoneBridge.clearField();
}

export async function popConsumerAssistiveTouch(opts?: { openSettings?: boolean }) {
  return consumerPhoneBridge.popAssistiveTouch(opts);
}

export async function updateConsumerIosTelemetry(payload: {
  assistiveTouchRunning?: boolean | null;
  deviceName?: string;
}) {
  return consumerPhoneBridge.updateIosTelemetry(payload);
}

export async function setConsumerPhoneTakeover(
  action: "takeover" | "handback" | "release" | "claim",
  owner?: string | null,
): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.setTakeover(action, owner);
}

export function getConsumerAbortGeneration(): number {
  return consumerPhoneBridge.getAbortGeneration();
}

export function isConsumerPhoneStoppedByUser(): boolean {
  return consumerPhoneBridge.isStoppedByUser();
}

export function clearConsumerPhoneStopGate(): void {
  consumerPhoneBridge.clearStopGate();
}

export async function abortConsumerPhoneAgent(): Promise<ConsumerPhoneStatus> {
  return consumerPhoneBridge.abortAndStopAgent();
}

export async function proxyConsumerPhoneStream(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  return consumerPhoneBridge.proxyStream(req, res);
}

export async function proxyConsumerPhoneScreenshot(res: ServerResponse): Promise<void> {
  return consumerPhoneBridge.proxyScreenshot(res);
}

export async function captureConsumerScreenshotBase64(): Promise<{
  dataBase64: string;
  mimeType: string;
} | null> {
  const shot = await consumerPhoneBridge.captureLatestScreenshot();
  if (!shot.ok || !shot.buffer) return null;
  return {
    dataBase64: shot.buffer.toString("base64"),
    mimeType: "image/jpeg",
  };
}
