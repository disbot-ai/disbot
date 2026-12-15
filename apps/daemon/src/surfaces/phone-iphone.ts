import { execFile } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import {
  AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG,
  DISBOT_PHONE_STATE_DIR,
  HUMAN_INPUT_LOCKED_BY_AGENT_MSG,
  PhoneOwnershipLockedError,
  detectSigningIdentity,
  disbotPhoneRuntime,
  findProfileForUdid,
  getZeroXcodeAssetsStatus,
  listValidProvisioningProfiles,
  normalizePhoneAgentOwner,
  readExplicitlyBoundPhone,
  sanitizePhoneAppBundleId,
  type PhoneInputActor,
  type PhoneTakeoverAction,
} from "./phone-runtime.js";

export {
  AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG,
  HUMAN_INPUT_LOCKED_BY_AGENT_MSG,
  PhoneOwnershipLockedError,
  normalizePhoneAgentOwner,
  type PhoneInputActor,
  type PhoneTakeoverAction,
};

export interface PhoneDeviceInfo {
  name?: string;
  model?: string;
  ios?: string;
  product_type?: string;
  udid?: string;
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
  zeroXcodeReady: boolean;
  prebuiltRunnerReady: boolean;
  deviceBound: boolean;
  drivable: boolean;
  signingIdentity: string | null;
  profileCount: number;
  device: PhoneDeviceInfo | null;
  steps: RunnerSetupStep[];
  recommendedAction:
    | "ready"
    | "click_connect"
    | "start_daemon"
    | "first_time_usb_setup"
    | "install_runner";
  summary: string;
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

export interface PhoneStatusPayload {
  ok: boolean;
  backend?: string;
  udid?: string;
  owner?: string | null;
  control_owner?: "human" | "agent";
  human_takeover?: boolean;
  paused_owner?: string | null;
  owner_lease_remaining_secs?: number;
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
  wda_build?: {
    state?: string;
    phase?: string;
    since?: number;
    age_secs?: number;
    log_tail?: string;
  };
  wifi_start_refused?: boolean;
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
  device?: PhoneDeviceInfo;
}

export interface PhoneStatusResponse {
  installed: boolean;
  daemonReachable: boolean;
  baseUrl: string;
  device: PhoneDeviceInfo | null;
  status: PhoneStatusPayload | null;
  diagnostics: PhoneConnectionDiagnostics;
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

export function getLanIp(): string | null {
  const nets = os.networkInterfaces();
  for (const name of ["en0", "en1", ...Object.keys(nets)]) {
    const addrs = nets[name];
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}

const USEFUL_SYSTEM_BUNDLES = new Set([
  "com.apple.Health",
  "com.apple.Preferences",
  "com.apple.mobilenotes",
  "com.apple.MobileSMS",
  "com.apple.mobileslideshow",
  "com.apple.mobilesafari",
  "com.apple.mobilecal",
  "com.apple.mobilemail",
  "com.apple.mobilephone",
  "com.apple.mobiletimer",
  "com.apple.calculator",
  "com.apple.camera",
  "com.apple.AppStore",
  "com.apple.Passbook",
  "com.apple.DocumentsApp",
  "com.apple.shortcuts",
  "com.apple.weather",
  "com.apple.Maps",
  "com.apple.Music",
  "com.apple.reminders",
  "com.apple.Passwords",
  "com.apple.findmy",
  "com.apple.MobileAddressBook",
  "com.apple.Translate",
  "com.apple.VoiceMemos",
  "com.apple.facetime",
  "com.apple.Home",
  "com.apple.Fitness",
  "com.apple.journal",
  "com.apple.stocks",
  "com.apple.podcasts",
  "com.apple.iBooks",
  "com.apple.freeform",
]);

const COMMON_APP_ALIASES: Record<string, string> = {
  wechat: "com.tencent.xin",
  微信: "com.tencent.xin",
  alipay: "com.alipay.iphoneclient",
  支付宝: "com.alipay.iphoneclient",
  settings: "com.apple.Preferences",
  设置: "com.apple.Preferences",
  safari: "com.apple.mobilesafari",
  notes: "com.apple.mobilenotes",
  备忘录: "com.apple.mobilenotes",
  messages: "com.apple.MobileSMS",
  信息: "com.apple.MobileSMS",
  health: "com.apple.Health",
  健康: "com.apple.Health",
  photos: "com.apple.mobileslideshow",
  照片: "com.apple.mobileslideshow",
  rednote: "com.xingin.discover",
  小红书: "com.xingin.discover",
  douyin: "com.ss.iphone.ugc.Aweme",
  抖音: "com.ss.iphone.ugc.Aweme",
  taobao: "com.taobao.taobao4iphone",
  淘宝: "com.taobao.taobao4iphone",
  telegram: "ph.telegra.Telegraph",
  x: "com.atebits.Tweetie2",
  twitter: "com.atebits.Tweetie2",
  youtube: "com.google.ios.youtube",
};

let cachedSigningIdentity: { ts: number; identity: string | null } | null = null;

/** Checks if the Mac Keychain already holds a valid Apple Development certificate (enables zero-Xcode signing). */
export async function detectLocalAppleSigningIdentity(): Promise<string | null> {
  if (cachedSigningIdentity && Date.now() - cachedSigningIdentity.ts < 60_000) {
    return cachedSigningIdentity.identity;
  }
  const identity = await detectSigningIdentity();
  cachedSigningIdentity = { ts: Date.now(), identity };
  return identity;
}

/** Read-only status probe — NEVER wakes/reconnects a parked phone, ZERO Xcode/external daemon dependency. */
export async function getPhoneStatus(): Promise<PhoneStatusResponse> {
  const snap = await disbotPhoneRuntime.getStatusSnapshot();
  return {
    installed: snap.assets.ready,
    daemonReachable: snap.assets.ready,
    baseUrl: "disbot://native-phone-runtime",
    device: snap.device,
    status: snap.status,
    diagnostics: snap.diagnostics,
    error: snap.assets.ready ? undefined : "Disbot 内置免 Xcode 真机引擎未就绪",
  };
}

/** Real-time hardware + Wi-Fi + signing probe (read-only, never wakes parked phone). */
export async function getPhoneLiveProbe(force = false): Promise<PhoneLiveProbeSnapshot> {
  return disbotPhoneRuntime.getLiveProbe(force);
}

/**
 * Disbot native zero-Xcode Runner readiness inspector (read-only).
 * Never reads macOS USB trust history (devicectl) and never wakes a parked phone.
 */
export async function getRunnerSetupReadiness(): Promise<RunnerSetupReadiness> {
  const [statusRes, signingIdentity, profiles] = await Promise.all([
    getPhoneStatus(),
    detectLocalAppleSigningIdentity(),
    listValidProvisioningProfiles(),
  ]);
  const assets = getZeroXcodeAssetsStatus();
  const device = statusRes.device || readExplicitlyBoundPhone();
  const deviceBound = Boolean(device?.udid);
  const drivable = Boolean(statusRes.status?.drivable);
  const matchedProfile = device?.udid ? await findProfileForUdid(device.udid) : null;

  const steps: RunnerSetupStep[] = [
    {
      id: "engine",
      label: "Disbot 免 Xcode 真机引擎",
      done: assets.ready,
      detail: assets.ready
        ? signingIdentity
          ? `已内置就绪（免下载 Xcode / iOS 平台包）· 本机签名证书 ${signingIdentity.replace(/^Apple Development:\s*/, "")}`
          : "已内置就绪（预编译 Runner + Userspace 隧道，全程免下载 Xcode）"
        : "内置引擎缺失，请重新构建 Disbot",
    },
    {
      id: "daemon",
      label: "内置按需无线托管通道",
      done: assets.ready,
      detail: assets.ready
        ? "已内嵌在 Disbot 进程内 · 按需建立 rootless 隧道，待命零耗电"
        : "等待引擎就绪",
    },
    {
      id: "trust_and_dev",
      label: "真机一次性信任与开发者模式",
      done: deviceBound,
      detail: deviceBound
        ? `已绑定真机「${device?.name || "iPhone"}」${matchedProfile ? " · 已匹配本地描述文件，支持 1 秒免 Xcode 签名" : " · 支持直接启动手机端已签名驱动"}`
        : "首次绑定全新 iPhone：插一次数据线点「信任」并开启「开发者模式」，配好即可拔线走 Wi-Fi",
    },
    {
      id: "wireless",
      label: "日常 Wi-Fi 无线按需操控 + 自动续签",
      done: drivable,
      detail: drivable
        ? "当前实时在线 · 所有 Agent 已内置 phone_* 原生操控工具"
        : deviceBound
          ? "已就绪（默认待命不打扰手机，使用时点「连接手机」或直接让 Agent 操作）"
          : "绑定完成后自动切换 Wi-Fi 无线模式，每 4.5 天同 Wi-Fi 检查续签",
    },
  ];

  let recommendedAction: RunnerSetupReadiness["recommendedAction"] = "install_runner";
  let summary = "Disbot 内置免 Xcode 真机引擎：首次插线完成一次性配对，后续全无线按需使用。";

  if (!assets.ready) {
    recommendedAction = "install_runner";
    summary = "Disbot 内置免 Xcode 真机引擎文件不完整，请重新构建应用。";
  } else if (drivable) {
    recommendedAction = "ready";
    summary = "真机通道已实时在线，Mac 画面交互与全部 Agent 原生操控已就绪。";
  } else if (deviceBound) {
    recommendedAction = "click_connect";
    summary = `已绑定「${device?.name || "iPhone"}」，点「连接手机」即可由 Disbot 免 Xcode 引擎按需建立连接。`;
  } else {
    recommendedAction = "first_time_usb_setup";
    summary = "首次绑定全新 iPhone：插一次数据线，手机按提示点「信任」并开一次「开发者模式」，完成后即可拔线纯 Wi-Fi 使用。";
  }

  return {
    engine: "disbot-runner",
    installed: assets.ready,
    daemonReachable: assets.ready,
    zeroXcodeReady: assets.ready,
    prebuiltRunnerReady: Boolean(assets.prebuiltRunnerPath),
    deviceBound,
    drivable,
    signingIdentity,
    profileCount: profiles.length,
    device,
    steps,
    recommendedAction,
    summary,
  };
}

/** Ensures Disbot's built-in zero-Xcode engine assets are ready (no external daemon needed). */
export async function bootstrapRunnerDaemon(): Promise<RunnerSetupReadiness> {
  return getRunnerSetupReadiness();
}

export function isPhoneHumanTakeoverActive(): boolean {
  return disbotPhoneRuntime.isHumanTakeoverActive();
}

export function claimPhoneForAgent(ownerTag?: string | null): void {
  disbotPhoneRuntime.claimForAgent(ownerTag);
}

export function setPhoneTakeover(
  action: PhoneTakeoverAction = "takeover",
  owner?: string | null,
): {
  ok: boolean;
  action: PhoneTakeoverAction;
  drivable: boolean;
  owner: string | null;
  control_owner: "human" | "agent";
  human_takeover: boolean;
  paused_owner: string | null;
} {
  return disbotPhoneRuntime.setTakeover(action, owner);
}

export async function setPhoneMode(
  mode: "agent" | "human",
  owner?: string | null,
  waitForReady = true,
): Promise<unknown> {
  if (mode === "human") {
    return disbotPhoneRuntime.release();
  }
  const normalizedOwner = normalizePhoneAgentOwner(owner);
  const connectPromise = disbotPhoneRuntime.connect(normalizedOwner);
  if (waitForReady) {
    const res = await connectPromise;
    if (!res.ok) {
      throw new Error(res.message || "真机连接未能建立");
    }
    return res;
  }

  // Non-blocking UI connect: wait briefly for instant outcome, otherwise return connecting state immediately
  const raced = await Promise.race([
    connectPromise.then((res) => ({ settled: true as const, res })),
    new Promise<{ settled: false }>((resolve) =>
      setTimeout(() => resolve({ settled: false }), 1500),
    ),
  ]);
  if (raced.settled) {
    return raced.res;
  }
  return { ok: true, connecting: true };
}

export async function releasePhoneOwner(owner?: string | null): Promise<unknown> {
  return disbotPhoneRuntime.setTakeover("clear", owner);
}

export async function holdPhoneForHuman(
  secs: number,
  privateScreen = true,
  _owner = "disbot-agent",
): Promise<unknown> {
  return disbotPhoneRuntime.holdForHuman(secs, privateScreen);
}

export async function sendPhoneInput(
  action: Record<string, unknown>,
  actorOrOwner: PhoneInputActor | string = "human",
  _returnDelta = false,
): Promise<unknown> {
  const actor: PhoneInputActor =
    actorOrOwner === "agent" || action.actor === "agent" ? "agent" : "human";
  return disbotPhoneRuntime.sendInput(action, actor);
}

export async function runPhoneBatchActions(
  steps: Array<Record<string, unknown>>,
  actorOrOwner: PhoneInputActor | string = "agent",
): Promise<unknown> {
  const actor: PhoneInputActor = actorOrOwner === "human" ? "human" : "agent";
  return disbotPhoneRuntime.runBatchActions(steps, actor);
}

/** Reads live iOS UI Accessibility elements tree (semantic, AX-first). */
export async function getPhoneElements(
  scope?: "app" | "full",
  _owner = "disbot-agent",
): Promise<unknown> {
  return disbotPhoneRuntime.getElements(scope);
}

/** Captures a live screenshot as base64 for built-in MCP visual inspection. */
export async function capturePhoneScreenshotBase64(
  maxSide = 1080,
  _owner = "disbot-agent",
): Promise<{ mimeType: string; dataBase64: string; redacted: boolean }> {
  const shot = await disbotPhoneRuntime.captureScreenshot(maxSide);
  return {
    mimeType: shot.mimeType,
    dataBase64: shot.buffer.toString("base64"),
    redacted: shot.redacted,
  };
}

/** Resolves a human app name (e.g. "微信", "Settings", "rednote") or bundle ID to a bundle ID. */
export async function resolvePhoneAppBundle(nameOrBundle: string): Promise<string> {
  const clean = nameOrBundle.trim();
  if (!clean) throw new Error("App name or bundle ID is required.");
  if (clean.includes(".") && !clean.includes(" ")) return clean;
  const alias = COMMON_APP_ALIASES[clean.toLowerCase()];
  if (alias) return alias;
  const { apps } = await listPhoneApps(false);
  const low = clean.toLowerCase();
  const exact = apps.find((a) => a.name.toLowerCase() === low);
  if (exact) return exact.bundle;
  const partial = apps.find(
    (a) => a.name.toLowerCase().includes(low) || a.bundle.toLowerCase().includes(low),
  );
  if (partial) return partial.bundle;
  return clean;
}

export async function listPhoneApps(refresh = false): Promise<{
  apps: PhoneAppItem[];
  source: "live" | "cache";
  device?: string;
}> {
  const res = await disbotPhoneRuntime.listApps(refresh);
  const filtered = res.apps
    .filter((a) => {
      if (a.bundle.includes("xctrunner") || a.bundle.includes("WebDriverAgent")) return false;
      if (a.system && !USEFUL_SYSTEM_BUNDLES.has(a.bundle)) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.system !== b.system) return a.system ? 1 : -1;
      return a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" });
    });

  return { apps: filtered, source: res.source, device: res.device };
}

export function listPhoneFlows(): PhoneFlowItem[] {
  const out: PhoneFlowItem[] = [];
  try {
    const idxFile = path.join(DISBOT_PHONE_STATE_DIR, "flows", ".index.json");
    if (fs.existsSync(idxFile)) {
      const parsed = JSON.parse(fs.readFileSync(idxFile, "utf8")) as {
        flows?: Record<
          string,
          {
            name?: string;
            description?: string;
            app?: string;
            category?: string;
            risk?: string;
            locale?: string;
            steps?: number;
          }
        >;
      };
      for (const [id, f] of Object.entries(parsed.flows ?? {})) {
        out.push({
          id,
          name: f.name || id,
          description: f.description || "",
          app: f.app || "",
          category: f.category || "general",
          risk: f.risk || "navigation",
          locale: f.locale,
          steps: typeof f.steps === "number" ? f.steps : 0,
        });
      }
    }
  } catch {
    // ignore
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Streams live MJPEG directly from Disbot's zero-Xcode phone runtime. */
export function proxyPhoneMjpegStream(
  clientReq: IncomingMessage,
  clientRes: ServerResponse,
  mode = "balanced",
  _streamId = "disbot-stage",
): void {
  disbotPhoneRuntime.streamMjpeg(clientReq, clientRes, mode);
}

export async function proxyPhoneAppIcon(
  clientRes: ServerResponse,
  rawBundle: string,
): Promise<void> {
  const safeBundle = sanitizePhoneAppBundleId(rawBundle);
  if (!safeBundle) {
    clientRes.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    clientRes.end(JSON.stringify({ error: "Invalid bundle identifier" }));
    return;
  }
  try {
    const icon = await disbotPhoneRuntime.getAppIcon(safeBundle);
    if (!icon) {
      clientRes.writeHead(404, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      clientRes.end(JSON.stringify({ error: "App icon unavailable" }));
      return;
    }
    clientRes.writeHead(200, {
      "content-type": icon.mimeType,
      "cache-control": "public, max-age=86400",
      "content-length": icon.buffer.length,
    });
    clientRes.end(icon.buffer);
  } catch {
    clientRes.writeHead(404, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    clientRes.end(JSON.stringify({ error: "App icon unavailable" }));
  }
}

export async function proxyPhoneScreenshot(
  clientRes: ServerResponse,
  maxSide = 960,
): Promise<void> {
  try {
    const shot = await disbotPhoneRuntime.captureScreenshot(maxSide);
    clientRes.writeHead(200, {
      "content-type": shot.mimeType,
      "cache-control": "no-store",
    });
    clientRes.end(shot.buffer);
  } catch (err) {
    clientRes.writeHead(502, { "content-type": "application/json; charset=utf-8" });
    clientRes.end(
      JSON.stringify({ error: err instanceof Error ? err.message : "Screenshot failed" }),
    );
  }
}

export async function savePhoneScreenshotToDesktop(): Promise<{
  ok: boolean;
  filePath: string;
  fileName: string;
  clipboardCopied: boolean;
}> {
  const shot = await disbotPhoneRuntime.captureScreenshot(1600);
  const ext = shot.mimeType.includes("png") ? "png" : "jpg";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const fileName = `Disbot-iPhone-${stamp}.${ext}`;
  const desktopDir = path.join(os.homedir(), "Desktop");
  const targetDir = fs.existsSync(desktopDir) ? desktopDir : os.homedir();
  const filePath = path.join(targetDir, fileName);
  fs.writeFileSync(filePath, shot.buffer);

  let clipboardCopied = false;
  if (process.platform === "darwin") {
    try {
      const picClass = ext === "png" ? "«class PNGf»" : "JPEG picture";
      const safePath = filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      await execFileAsync(
        "osascript",
        ["-e", `set the clipboard to (read (POSIX file "${safePath}") as ${picClass})`],
        { timeout: 4000 },
      );
      clipboardCopied = true;
    } catch {
      clipboardCopied = false;
    }
  }
  return { ok: true, filePath, fileName, clipboardCopied };
}
