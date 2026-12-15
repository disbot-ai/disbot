import { spawn, execFile, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  PhoneAppItem,
  PhoneConnectionDiagnostics,
  PhoneDeviceInfo,
  PhoneDiagnosticCheck,
  PhoneFlowStep,
  PhoneLiveProbeSnapshot,
  PhoneStatusPayload,
} from "./phone-iphone.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const HOME = os.homedir();
export const DISBOT_PHONE_STATE_DIR = path.join(HOME, ".pilot", "phone-runner");
const PAIR_RECORD_DIR = path.join(DISBOT_PHONE_STATE_DIR, "pair-records");
const DDI_CACHE_DIR = path.join(DISBOT_PHONE_STATE_DIR, "ddi-images");
const PROFILES_DIR = path.join(DISBOT_PHONE_STATE_DIR, "profiles");
const SIGNED_DIR = path.join(DISBOT_PHONE_STATE_DIR, "signed");
const APP_ICONS_DIR = path.join(DISBOT_PHONE_STATE_DIR, "app-icons");
const DISBOT_DEVICES_FILE = path.join(HOME, ".pilot", "disbot-devices.json");

const TUNNEL_INFO_PORT = 28142;
const HOST_API_PORT = 18100;
const HOST_ICONS_PORT = 18101;
const HOST_MJPEG_PORT = 19100;
const DEVICE_API_PORT = 8100;
const DEVICE_MJPEG_PORT = 9100;
const DEVICEKIT_API_PORT = 12004;

export type RunnerProtocol = "disbot" | "wda" | "devicekit";

export type BlockedCode =
  | "no_device_bound"
  | "not_found"
  | "vpn_blocked"
  | "reboot_needs_usb"
  | "locked"
  | "trust"
  | "developer_mode"
  | "ddi"
  | "signing_expired"
  | "untrusted_cert"
  | "needs_provisioning"
  | "launch_failed";

export interface ProvisioningProfileInfo {
  filePath: string;
  uuid: string;
  name: string;
  teamId: string;
  appIdentifier: string;
  bundleIdPattern: string;
  expirationDate: number;
  expired: boolean;
  provisionsAllDevices: boolean;
  provisionedDevices: string[];
  entitlementsXml: string;
}

export interface SignedRunnerArtifact {
  appPath: string;
  bundleId: string;
  profileUuid: string;
  signingIdentity: string;
  signedAt: number;
  expiresAt?: number;
  xctestConfig: string;
}

export interface ZeroXcodeAssetsStatus {
  iosBinPath: string | null;
  wifiPmdPath: string | null;
  prebuiltRunnerPath: string | null;
  ready: boolean;
  wifiTunnelReady: boolean;
}

export type PhoneTakeoverAction = "takeover" | "handback" | "clear";
export type PhoneInputActor = "human" | "agent";

export const HUMAN_INPUT_LOCKED_BY_AGENT_MSG =
  "当前真机正由 Agent 操控，请先点击「接管 (Take over)」再手动操作。";

export const AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG =
  "用户已点击「接管 (Take over)」临时接管了 iPhone 控制权，Agent 操作已暂停；请等待用户点击「交回给 Agent」或向用户确认已完成手动操作。";

export class PhoneOwnershipLockedError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "PhoneOwnershipLockedError";
  }
}

export function normalizePhoneAgentOwner(owner?: string | null): string | null {
  if (typeof owner !== "string") return null;
  const trimmed = owner.trim();
  if (!trimmed || trimmed === "disbot-ui" || trimmed === "human") return null;
  return trimmed;
}

export interface RuntimeConnectOutcome {
  ok: boolean;
  drivable: boolean;
  protocol?: RunnerProtocol;
  transport?: "usb" | "wifi";
  bundleId?: string;
  lanIp?: string | null;
  message?: string;
  owner?: string | null;
  control_owner?: "human" | "agent";
  human_takeover?: boolean;
  paused_owner?: string | null;
}

interface SavedLanSession {
  udid: string;
  lanIp: string;
  token: string;
  protocol: RunnerProtocol;
  bundleId: string;
  updatedAt: number;
}

interface ActiveSessionState {
  phase: "standby" | "connecting" | "connected" | "blocked";
  device: PhoneDeviceInfo | null;
  owner: string | null;
  pausedOwner: string | null;
  humanTakeover: boolean;
  protocol: RunnerProtocol | null;
  bundleId: string | null;
  transport: "usb" | "wifi" | null;
  apiHost: string;
  apiPort: number;
  mjpegHost: string;
  mjpegPort: number;
  phoneLanIp: string | null;
  token: string;
  wdaSessionId: string | null;
  screenWidth: number;
  screenHeight: number;
  connectingSince: number | null;
  connectingStage: "discover" | "trust" | "signing" | "channel";
  progressMessage: string;
  blockedReason: BlockedCode | null;
  blockedDetail: string;
  holdUntil: number;
  holdPrivate: boolean;
  lastError: string | null;
  logs: string[];
}

function getLocalLanIp(): string | null {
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

export function getDisbotIosBinPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/bin/disbot-ios"),
    path.resolve(__dirname, "../../../native/bin/disbot-ios"),
    path.resolve(process.cwd(), "apps/daemon/native/bin/disbot-ios"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getWifiPmdBinPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/phone-wifi/.venv/bin/pymobiledevice3"),
    path.resolve(__dirname, "../../../native/phone-wifi/.venv/bin/pymobiledevice3"),
    path.resolve(process.cwd(), "apps/daemon/native/phone-wifi/.venv/bin/pymobiledevice3"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getWifiPythonBinPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/phone-wifi/.venv/bin/python"),
    path.resolve(__dirname, "../../../native/phone-wifi/.venv/bin/python"),
    path.resolve(process.cwd(), "apps/daemon/native/phone-wifi/.venv/bin/python"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getWifiRunnerScriptPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/phone-wifi/disbot_wifi_runner.py"),
    path.resolve(__dirname, "../../../native/phone-wifi/disbot_wifi_runner.py"),
    path.resolve(process.cwd(), "apps/daemon/native/phone-wifi/disbot_wifi_runner.py"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getWifiIconsScriptPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/phone-wifi/disbot_wifi_icons.py"),
    path.resolve(__dirname, "../../../native/phone-wifi/disbot_wifi_icons.py"),
    path.resolve(process.cwd(), "apps/daemon/native/phone-wifi/disbot_wifi_icons.py"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getPrebuiltRunnerAppPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../native/phone-runner/prebuilt/DisbotPhoneRunner-Runner.app"),
    path.resolve(__dirname, "../../../native/phone-runner/prebuilt/DisbotPhoneRunner-Runner.app"),
    path.resolve(
      process.cwd(),
      "apps/daemon/native/phone-runner/prebuilt/DisbotPhoneRunner-Runner.app",
    ),
  ];
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, "Info.plist"))) return p;
  }
  return null;
}

export function getZeroXcodeAssetsStatus(): ZeroXcodeAssetsStatus {
  const iosBinPath = getDisbotIosBinPath();
  const wifiPmdPath = getWifiPmdBinPath();
  const prebuiltRunnerPath = getPrebuiltRunnerAppPath();
  return {
    iosBinPath,
    wifiPmdPath,
    prebuiltRunnerPath,
    ready: Boolean(iosBinPath && prebuiltRunnerPath),
    wifiTunnelReady: Boolean(wifiPmdPath),
  };
}

/** Reads the user's explicitly bound Disbot iPhone from ~/.pilot/disbot-devices.json (NEVER reads system trust history). */
export function readExplicitlyBoundPhone(): (PhoneDeviceInfo & { certRenewedAt?: number; pairedAt?: number }) | null {
  try {
    if (!fs.existsSync(DISBOT_DEVICES_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(DISBOT_DEVICES_FILE, "utf8")) as {
      devices?: Array<{
        name?: string;
        platform?: string;
        model?: string;
        osVersion?: string;
        pairedAt?: number;
        agentExecution?: { enabled?: boolean; udid?: string; certRenewedAt?: number };
      }>;
    };
    const dev = raw.devices?.find(
      (d) => d.platform === "ios" && d.agentExecution?.enabled && d.agentExecution.udid,
    );
    if (!dev) return null;
    return {
      name: dev.name,
      model: dev.model,
      ios: dev.osVersion?.replace(/^iOS\s+/i, ""),
      udid: dev.agentExecution?.udid,
      certRenewedAt: dev.agentExecution?.certRenewedAt,
      pairedAt: dev.pairedAt,
    };
  } catch {
    return null;
  }
}

export async function detectSigningIdentity(): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync(
      "security",
      ["find-identity", "-v", "-p", "codesigning"],
      { timeout: 4000 },
    );
    const match = /"((?:Apple Development|iPhone Developer):[^"]+)"/.exec(stdout);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function extractPlistString(xml: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`<key>${escaped}</key>\\s*<(?:string|date)>([^<]*)</(?:string|date)>`).exec(
    xml,
  );
  return m?.[1]?.trim() ?? "";
}

function extractPlistStringArray(xml: string, key: string): string[] {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`<key>${escaped}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(xml);
  if (!m?.[1]) return [];
  const out: string[] = [];
  const itemRe = /<string>([^<]+)<\/string>/g;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(m[1])) !== null) {
    if (match[1]?.trim()) out.push(match[1].trim());
  }
  return out;
}

function extractPlistBool(xml: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<key>${escaped}</key>\\s*<true\\s*/>`).test(xml);
}

async function parseMobileProvision(filePath: string): Promise<ProvisioningProfileInfo | null> {
  try {
    const { stdout: plistXml } = await execFileAsync(
      "security",
      ["cms", "-D", "-i", filePath],
      { timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
    );

    const entitlementsXml = await new Promise<string>((resolve, reject) => {
      const child = spawn("plutil", ["-extract", "Entitlements", "xml1", "-o", "-", "-"]);
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.stderr.on("data", (d) => (err += d.toString()));
      child.on("close", (code) =>
        code === 0 ? resolve(out) : reject(new Error(err || `plutil extract exit ${code}`)),
      );
      child.stdin.write(plistXml);
      child.stdin.end();
    });

    const expStr = extractPlistString(plistXml, "ExpirationDate");
    const expMs = expStr ? Date.parse(expStr) : 0;
    const teamIds = extractPlistStringArray(plistXml, "TeamIdentifier");
    const teamId =
      teamIds[0] || extractPlistString(entitlementsXml, "com.apple.developer.team-identifier");
    const appId = extractPlistString(entitlementsXml, "application-identifier");
    const bundleIdPattern =
      teamId && appId.startsWith(`${teamId}.`) ? appId.slice(teamId.length + 1) : appId;

    return {
      filePath,
      uuid: extractPlistString(plistXml, "UUID") || path.basename(filePath, ".mobileprovision"),
      name: extractPlistString(plistXml, "Name") || path.basename(filePath),
      teamId,
      appIdentifier: appId,
      bundleIdPattern,
      expirationDate: expMs,
      expired: expMs <= Date.now(),
      provisionsAllDevices: extractPlistBool(plistXml, "ProvisionsAllDevices"),
      provisionedDevices: extractPlistStringArray(plistXml, "ProvisionedDevices"),
      entitlementsXml,
    };
  } catch {
    return null;
  }
}

export async function listAllProvisioningProfiles(): Promise<ProvisioningProfileInfo[]> {
  if (process.platform !== "darwin") return [];
  const dirs = [
    PROFILES_DIR,
    path.join(HOME, "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles"),
    path.join(HOME, "Library", "MobileDevice", "Provisioning Profiles"),
  ];
  const seen = new Set<string>();
  const profiles: ProvisioningProfileInfo[] = [];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".mobileprovision"));
    } catch {
      continue;
    }
    for (const f of files) {
      const full = path.join(dir, f);
      const info = await parseMobileProvision(full);
      if (!info) continue;
      if (seen.has(info.uuid)) continue;
      seen.add(info.uuid);
      profiles.push(info);
    }
  }
  return profiles.sort((a, b) => b.expirationDate - a.expirationDate);
}

export async function listValidProvisioningProfiles(): Promise<ProvisioningProfileInfo[]> {
  const all = await listAllProvisioningProfiles();
  return all.filter((p) => !p.expired);
}

export async function findProfileForUdid(
  udid: string,
  includeExpired = false,
): Promise<ProvisioningProfileInfo | null> {
  const profiles = includeExpired
    ? await listAllProvisioningProfiles()
    : await listValidProvisioningProfiles();
  const matching = profiles.filter(
    (p) => p.provisionsAllDevices || p.provisionedDevices.includes(udid),
  );
  if (matching.length === 0) return null;
  const preferred =
    matching.find((p) => !p.expired && p.bundleIdPattern.toLowerCase().includes("disbot")) ||
    matching.find((p) => !p.expired && p.bundleIdPattern === "*") ||
    matching.find((p) => !p.expired && p.bundleIdPattern.endsWith(".xctrunner")) ||
    matching.find((p) => !p.expired && p.bundleIdPattern.endsWith("*")) ||
    matching.find((p) => !p.expired) ||
    matching[0]!;
  return preferred;
}

function resolveBundleIdFromProfile(profile: ProvisioningProfileInfo): string {
  const pat = profile.bundleIdPattern.trim();
  if (!pat || pat === "*") return "com.disbot.phone.runner.xctrunner";
  if (pat.endsWith(".*")) {
    return `${pat.slice(0, -1)}disbot.runner.xctrunner`;
  }
  if (pat.endsWith("*")) {
    return `${pat.slice(0, -1)}disbotrunner`;
  }
  return pat;
}

/**
 * Signs Disbot's precompiled 19MB arm64 DisbotPhoneRunner-Runner.app in <1 second
 * using macOS built-in /usr/bin/codesign — ZERO Xcode, ZERO 8GB iOS platform download!
 */
export async function signPrebuiltRunnerForDevice(
  udid: string,
  overrideProfile?: ProvisioningProfileInfo,
): Promise<SignedRunnerArtifact> {
  const prebuilt = getPrebuiltRunnerAppPath();
  if (!prebuilt) {
    throw new Error("未找到 Disbot 预编译真机 Runner（DisbotPhoneRunner-Runner.app）");
  }
  const signingIdentity = await detectSigningIdentity();
  if (!signingIdentity) {
    throw new Error("本机钥匙串未检测到有效的 Apple Development 签名证书");
  }
  const profile = overrideProfile ?? (await findProfileForUdid(udid));
  if (!profile) {
    throw new Error(`本机未找到包含设备 ${udid} 的有效描述文件（.mobileprovision）`);
  }

  const bundleId = resolveBundleIdFromProfile(profile);
  const targetRoot = path.join(SIGNED_DIR, udid);
  const targetApp = path.join(targetRoot, "DisbotPhoneRunner-Runner.app");
  const entitlementsPath = path.join(targetRoot, "entitlements.plist");
  const metaPath = path.join(targetRoot, "signed-meta.json");

  fs.mkdirSync(targetRoot, { recursive: true });
  fs.rmSync(targetApp, { recursive: true, force: true });
  fs.cpSync(prebuilt, targetApp, { recursive: true });

  fs.copyFileSync(profile.filePath, path.join(targetApp, "embedded.mobileprovision"));
  fs.writeFileSync(entitlementsPath, profile.entitlementsXml, "utf8");

  const infoPlist = path.join(targetApp, "Info.plist");
  await execFileAsync(
    "/usr/libexec/PlistBuddy",
    ["-c", `Set :CFBundleIdentifier ${bundleId}`, infoPlist],
    { timeout: 5000 },
  );

  await execFileAsync("xattr", ["-cr", targetApp], { timeout: 5000 }).catch(() => {});

  const fwDir = path.join(targetApp, "Frameworks");
  if (fs.existsSync(fwDir)) {
    for (const entry of fs.readdirSync(fwDir)) {
      const full = path.join(fwDir, entry);
      if (entry.endsWith(".dylib") || entry.endsWith(".framework")) {
        await execFileAsync(
          "/usr/bin/codesign",
          ["--force", "--sign", signingIdentity, "--timestamp=none", full],
          { timeout: 15_000 },
        );
      }
    }
  }

  const xctestPath = path.join(targetApp, "PlugIns", "DisbotPhoneRunnerUITests.xctest");
  if (fs.existsSync(xctestPath)) {
    await execFileAsync(
      "/usr/bin/codesign",
      ["--force", "--sign", signingIdentity, "--timestamp=none", xctestPath],
      { timeout: 15_000 },
    );
  }

  await execFileAsync(
    "/usr/bin/codesign",
    [
      "--force",
      "--sign",
      signingIdentity,
      "--entitlements",
      entitlementsPath,
      "--timestamp=none",
      targetApp,
    ],
    { timeout: 15_000 },
  );

  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", targetApp], {
    timeout: 15_000,
  });

  const artifact: SignedRunnerArtifact = {
    appPath: targetApp,
    bundleId,
    profileUuid: profile.uuid,
    signingIdentity,
    signedAt: Date.now(),
    expiresAt: profile.expirationDate || undefined,
    xctestConfig: "DisbotPhoneRunnerUITests.xctest",
  };
  fs.writeFileSync(metaPath, JSON.stringify(artifact, null, 2), "utf8");
  return artifact;
}

function readCachedSignedMeta(udid: string): SignedRunnerArtifact | null {
  try {
    const metaPath = path.join(SIGNED_DIR, udid, "signed-meta.json");
    if (!fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SignedRunnerArtifact;
    if (!fs.existsSync(parsed.appPath)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function readSavedLanSession(udid: string): SavedLanSession | null {
  try {
    const p = path.join(DISBOT_PHONE_STATE_DIR, `lan-session-${udid}.json`);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8")) as SavedLanSession;
  } catch {
    return null;
  }
}

function saveLanSession(sess: SavedLanSession): void {
  try {
    fs.mkdirSync(DISBOT_PHONE_STATE_DIR, { recursive: true });
    const p = path.join(DISBOT_PHONE_STATE_DIR, `lan-session-${sess.udid}.json`);
    fs.writeFileSync(p, JSON.stringify(sess, null, 2), "utf8");
  } catch {
    // ignore
  }
}

/** Real macOS VPN / Clash TUN / System Proxy check (zero false positives on system fe80:: utuns). */
async function detectActiveVpnOrProxy(): Promise<{ detected: boolean; detail: string | null }> {
  if (process.platform !== "darwin") return { detected: false, detail: null };
  try {
    const [nwiRes, proxyRes] = await Promise.all([
      execFileAsync("scutil", ["--nwi"], { timeout: 2500 }).catch(() => ({ stdout: "" })),
      execFileAsync("scutil", ["--proxy"], { timeout: 2500 }).catch(() => ({ stdout: "" })),
    ]);

    const ipv4Block = nwiRes.stdout.split("IPv6 network interface information")[0] || "";
    const utunMatch = /(utun\d+)\s*:\s*flags[\s\S]*?address\s*:\s*([0-9.]+)/.exec(ipv4Block);
    if (utunMatch) {
      const iface = utunMatch[1]!;
      const ip = utunMatch[2]!;
      const label = ip.startsWith("198.18.")
        ? `检测到代理软件 TUN 虚拟网卡 (${iface} · ${ip})，可能劫持局域网 mDNS 发现`
        : ip.startsWith("172.16.")
          ? `检测到 WARP / VPN 虚拟网卡 (${iface} · ${ip})，可能阻断局域网连接`
          : `检测到活动 VPN 虚拟网卡 (${iface} · ${ip})`;
      return { detected: true, detail: label };
    }

    const httpProxyOn = /HTTPEnable\s*:\s*1/.test(proxyRes.stdout);
    const socksProxyOn = /SOCKSEnable\s*:\s*1/.test(proxyRes.stdout);
    if (httpProxyOn || socksProxyOn) {
      return {
        detected: false, // Normal HTTP/SOCKS proxy rarely breaks local LAN/USB; only flag TUN as blocking
        detail: null,
      };
    }
    return { detected: false, detail: null };
  } catch {
    return { detected: false, detail: null };
  }
}

/** Strictly live physical USB Apple iOS check (zero historical records). */
async function probeLiveUsbIphones(): Promise<Array<{ name: string; serial: string }>> {
  if (process.platform !== "darwin") return [];
  try {
    const { stdout } = await execFileAsync(
      "system_profiler",
      ["SPUSBDataType", "-json"],
      { timeout: 3500, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as { SPUSBDataType?: Array<Record<string, unknown>> };
    const found: Array<{ name: string; serial: string }> = [];
    const walk = (nodes: unknown) => {
      if (!Array.isArray(nodes)) return;
      for (const n of nodes) {
        if (!n || typeof n !== "object") continue;
        const rec = n as Record<string, unknown>;
        const name = typeof rec._name === "string" ? rec._name : "";
        const vendor = typeof rec.vendor_id === "string" ? rec.vendor_id.toLowerCase() : "";
        const serial = typeof rec.serial_num === "string" ? rec.serial_num : "";
        if (
          (vendor.includes("0x05ac") ||
            name.toLowerCase().includes("iphone") ||
            name.toLowerCase().includes("ipad")) &&
          (name.toLowerCase().includes("iphone") || name.toLowerCase().includes("ipad")) &&
          serial
        ) {
          found.push({ name, serial });
        }
        if (rec._items) walk(rec._items);
      }
    };
    walk(parsed.SPUSBDataType);
    return found;
  } catch {
    return [];
  }
}

interface GoIosDeviceEntry {
  Udid?: string;
  udid?: string;
  SerialNumber?: string;
  DeviceName?: string;
  ProductVersion?: string;
  ProductType?: string;
  ConnectionType?: string;
  Properties?: {
    SerialNumber?: string;
    ConnectionType?: string;
  };
}

interface GoIosAppEntry {
  CFBundleIdentifier?: string;
  CFBundleDisplayName?: string;
  CFBundleName?: string;
  CFBundleShortVersionString?: string;
  ApplicationType?: string;
}

interface WdaTreeNode {
  type?: string;
  name?: string | null;
  label?: string | null;
  value?: string | null;
  isEnabled?: string | boolean;
  isVisible?: string | boolean;
  isSelected?: string | boolean;
  rect?: { x?: number; y?: number; width?: number; height?: number };
  children?: WdaTreeNode[];
}

const MJPEG_BOUNDARY = "mjpeg-frame-boundary";
const MJPEG_OPEN_BOUNDARY_BUF = Buffer.from(`--${MJPEG_BOUNDARY}\r\n`, "ascii");
const MJPEG_CLOSE_BOUNDARY_BUF = Buffer.from(`\r\n--${MJPEG_BOUNDARY}\r\n`, "ascii");
const HEADER_END_SEQ = Buffer.from("\r\n\r\n", "ascii");
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const CONTENT_LEN_RE = /content-length:\s*(\d+)/i;
const MAX_MJPEG_PARSE_BUFFER = 4 * 1024 * 1024;
const MAX_SUBSCRIBER_BACKLOG_BYTES = 16 * 1024;
const MJPEG_IDLE_GRACE_MS = 350;
const MJPEG_FIRST_FRAME_WATCHDOG_MS = 1800;
const MJPEG_STALL_WATCHDOG_MS = 2500;
const CONNECTED_LIVENESS_TTL_MS = 3000;
const AUTO_WAKE_COOLDOWN_MS = 12_000;

const SAFE_BUNDLE_ID_RE = /^[A-Za-z0-9._-]{1,180}$/;
const ICON_BATCH_DEBOUNCE_MS = 40;
const ICON_BATCH_MAX_SIZE = 50;
const ICON_PREWARM_BATCH_SIZE = 40;
const ICON_OFFLINE_COOLDOWN_MS = 60_000;
const ICON_CONFIRMED_MISSING_TTL_MS = 24 * 60 * 60 * 1000;
const ICON_MISSING_FILE = path.join(APP_ICONS_DIR, ".missing.json");

// User-facing Apple system apps eligible for icon pre-warming (never pre-warm ~150 hidden *ViewService / WidgetRenderer daemons!)
const PREWARM_SYSTEM_BUNDLES = new Set([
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

export interface PhoneAppIconData {
  buffer: Buffer;
  mimeType: string;
}

export function sanitizePhoneAppBundleId(raw: string): string | null {
  const clean = String(raw || "").trim();
  if (!clean || clean.includes("..") || clean.startsWith(".") || !SAFE_BUNDLE_ID_RE.test(clean)) {
    return null;
  }
  return clean;
}

function detectImageMimeType(buf: Buffer): string | null {
  if (buf.length < 64) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    return "image/jpeg";
  }
  return null;
}

interface MjpegSubscriber {
  req: IncomingMessage;
  res: ServerResponse;
  tier: "balanced" | "low";
  closed: boolean;
  waitingDrain: boolean;
  openedBoundarySent: boolean;
  lastSentAt: number;
  cleanup: () => void;
}

class DisbotPhoneRuntime {
  private tunnelProc: ChildProcess | null = null;
  private runnerProc: ChildProcess | null = null;
  private forwardApiProc: ChildProcess | null = null;
  private forwardMjpegProc: ChildProcess | null = null;
  private connectInFlight: Promise<RuntimeConnectOutcome> | null = null;
  private inputChain: Promise<void> = Promise.resolve();
  private pendingScrollCount = 0;
  private cachedProbe: { ts: number; data: PhoneLiveProbeSnapshot } | null = null;
  private probeInFlight: Promise<PhoneLiveProbeSnapshot> | null = null;
  private rpcHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 6, keepAliveMsecs: 15_000 });
  private mjpegSubscribers = new Set<MjpegSubscriber>();
  private mjpegUpstreamReq: ClientRequest | null = null;
  private mjpegUpstreamTier: "balanced" | "low" | null = null;
  private mjpegLatestJpeg: Buffer | null = null;
  private mjpegLatestAt = 0;
  private mjpegIdleTimer: NodeJS.Timeout | null = null;
  private mjpegReconnectTimer: NodeJS.Timeout | null = null;
  private mjpegFirstFrameTimer: NodeJS.Timeout | null = null;
  private mjpegWatchdogTimer: NodeJS.Timeout | null = null;
  private mjpegLastFrameAt = 0;
  private mjpegConsecutiveFailures = 0;
  private mjpegFallbackActive = false;
  private mjpegGeneration = 0;
  /** True only when the iOS display framebuffer is confirmed asleep (0-frame /mjpeg EOF), NOT on a lit Lock Screen. */
  private wdaLocked = false;
  /** True when DeviceKit `device.apps.foreground` reports `pid === 0 && !bundleId` (either asleep display or lit Lock Screen). */
  private foregroundPidZero = false;
  private lastAutoWakeAt = 0;
  private autoWakeInFlight = false;
  private consecutiveHealthFailures = 0;
  private lastConnectedLivenessCheckAt = 0;
  private connectedLivenessInFlight: Promise<void> | null = null;
  private iconInFlight = new Map<string, Promise<PhoneAppIconData | null>>();
  private iconResolvers = new Map<string, Array<(res: PhoneAppIconData | null) => void>>();
  private iconPriorityQueue = new Set<string>();
  private iconPrewarmQueue = new Set<string>();
  private iconOfflineCooldown = new Map<string, number>();
  private iconConfirmedMissing: Map<string, number> | null = null;
  private iconBatchTimer: NodeJS.Timeout | null = null;
  private iconWorkerRunning = false;
  private wifiIconsServerActive = false;
  private cachedDeviceProfile: {
    udid: string;
    ts: number;
    expiresAt: number | null;
    expired: boolean;
    hasRunnerProfile: boolean;
  } | null = null;

  private state: ActiveSessionState = {
    phase: "standby",
    device: null,
    owner: null,
    pausedOwner: null,
    humanTakeover: false,
    protocol: null,
    bundleId: null,
    transport: null,
    apiHost: "127.0.0.1",
    apiPort: HOST_API_PORT,
    mjpegHost: "127.0.0.1",
    mjpegPort: HOST_MJPEG_PORT,
    phoneLanIp: null,
    token: "",
    wdaSessionId: null,
    screenWidth: 390,
    screenHeight: 844,
    connectingSince: null,
    connectingStage: "discover",
    progressMessage: "",
    blockedReason: null,
    blockedDetail: "",
    holdUntil: 0,
    holdPrivate: false,
    lastError: null,
    logs: [],
  };

  constructor() {
    const cleanup = () => {
      this.stopRunnerProcesses();
      this.stopTunnelProcess();
    };
    process.once("exit", cleanup);
    process.once("SIGTERM", cleanup);
    process.once("SIGINT", cleanup);
  }

  private appendLog(line: string): void {
    const clean = line.trim();
    if (!clean) return;
    this.state.logs = [
      ...this.state.logs.slice(-60),
      `[${new Date().toLocaleTimeString()}] ${clean}`,
    ];
  }

  private getIosBinOrThrow(): string {
    const bin = getDisbotIosBinPath();
    if (!bin) {
      throw new Error("Disbot 内置 iOS 传输引擎（disbot-ios）缺失，请重新构建应用。");
    }
    return bin;
  }

  private iosEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ENABLE_GO_IOS_AGENT: "user",
      GO_IOS_AGENT_HOST: "127.0.0.1",
    };
  }

  private async runIosCli(
    args: string[],
    timeoutMs = 15_000,
  ): Promise<{ stdout: string; stderr: string }> {
    const bin = this.getIosBinOrThrow();
    const fullArgs = [...args, `--tunnel-info-port=${TUNNEL_INFO_PORT}`];
    const { stdout, stderr } = await execFileAsync(bin, fullArgs, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: this.iosEnv(),
    });
    return { stdout: String(stdout || ""), stderr: String(stderr || "") };
  }

  private async runPmdCli(
    args: string[],
    timeoutMs = 15_000,
  ): Promise<{ stdout: string; stderr: string }> {
    const pmd = getWifiPmdBinPath();
    if (!pmd) throw new Error("Wi-Fi CoreDevice 引擎未安装");
    const { stdout, stderr } = await execFileAsync(pmd, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: process.env,
    });
    return { stdout: String(stdout || ""), stderr: String(stderr || "") };
  }

  private async isTunnelHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${TUNNEL_INFO_PORT}/health`, {
        signal: AbortSignal.timeout(1200),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async ensureTunnelRunning(): Promise<void> {
    if (await this.isTunnelHealthy()) return;

    fs.mkdirSync(PAIR_RECORD_DIR, { recursive: true });
    const bin = this.getIosBinOrThrow();

    if (this.tunnelProc && !this.tunnelProc.killed) {
      this.stopTunnelProcess();
    }

    this.appendLog("Starting rootless userspace CoreDevice tunnel…");
    const proc = spawn(
      bin,
      [
        "tunnel",
        "start",
        "--userspace",
        `--pair-record-path=${PAIR_RECORD_DIR}`,
        `--tunnel-info-port=${TUNNEL_INFO_PORT}`,
      ],
      {
        env: this.iosEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.tunnelProc = proc;

    proc.stdout?.on("data", (d) => this.appendLog(`[tunnel] ${d.toString().trim()}`));
    proc.stderr?.on("data", (d) => this.appendLog(`[tunnel] ${d.toString().trim()}`));
    proc.on("exit", (code) => {
      this.appendLog(`[tunnel] exited (${code ?? "signal"})`);
      if (this.tunnelProc === proc) this.tunnelProc = null;
    });

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (await this.isTunnelHealthy()) {
        await new Promise((r) => setTimeout(r, 450));
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private stopTunnelProcess(): void {
    if (this.tunnelProc) {
      try {
        this.tunnelProc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.tunnelProc = null;
    }
  }

  private stopRunnerProcesses(): void {
    this.wifiIconsServerActive = false;
    this.wdaLocked = false;
    this.foregroundPidZero = false;
    this.autoWakeInFlight = false;
    this.teardownMjpegHub();
    this.rpcHttpAgent.destroy();
    this.rpcHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 6, keepAliveMsecs: 15_000 });
    for (const proc of [this.runnerProc, this.forwardApiProc, this.forwardMjpegProc]) {
      if (proc && !proc.killed) {
        try {
          proc.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    this.runnerProc = null;
    this.forwardApiProc = null;
    this.forwardMjpegProc = null;
  }

  private cachedBonjourIp: { ts: number; ip: string | null } | null = null;

  private probeTcpPortFast(ip: string, port: number, timeoutMs = 550): Promise<boolean> {
    return new Promise((resolve) => {
      const sock = new net.Socket();
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(timeoutMs);
      sock.once("connect", () => done(true));
      sock.once("timeout", () => done(false));
      sock.once("error", () => done(false));
      sock.connect(port, ip);
    });
  }

  private async resolveArpLockdownIp(): Promise<string | null> {
    if (process.platform !== "darwin") return null;
    try {
      const { stdout } = await execFileAsync("/usr/sbin/arp", ["-an"], { timeout: 1800 });
      const candidates: string[] = [];
      const seen = new Set<string>();
      for (const line of stdout.split("\n")) {
        if (line.includes("(incomplete)") || line.includes("permanent")) continue;
        const m = /\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-fA-F:]+)/.exec(line);
        if (!m?.[1] || !m[2]) continue;
        const ip = m[1];
        const mac = m[2].toLowerCase();
        if (
          seen.has(ip) ||
          ip.startsWith("127.") ||
          ip.startsWith("169.254.") ||
          ip.startsWith("224.") ||
          ip.endsWith(".255") ||
          mac === "ff:ff:ff:ff:ff:ff"
        ) {
          continue;
        }
        seen.add(ip);
        candidates.push(ip);
      }
      if (candidates.length === 0) return null;
      const checks = await Promise.all(
        candidates.map(async (ip) => ((await this.probeTcpPortFast(ip, 62078, 550)) ? ip : null)),
      );
      return checks.find((ip): ip is string => ip !== null) ?? null;
    } catch {
      return null;
    }
  }

  private async resolveBonjourRemotePairingIp(timeoutSec = 1.2): Promise<string | null> {
    if (this.cachedBonjourIp && Date.now() - this.cachedBonjourIp.ts < 20_000 && this.cachedBonjourIp.ip) {
      return this.cachedBonjourIp.ip;
    }
    let ip: string | null = null;
    if (getWifiPmdBinPath()) {
      try {
        const { stdout } = await this.runPmdCli(
          ["bonjour", "remotepairing", "--timeout", String(timeoutSec)],
          Math.max(4500, Math.round(timeoutSec * 1000) + 3000),
        );
        const list = JSON.parse(stdout) as Array<{ hostname?: string; port?: number }>;
        if (Array.isArray(list)) {
          const ipv4 = list.find(
            (x) =>
              typeof x.hostname === "string" &&
              /^\d+\.\d+\.\d+\.\d+$/.test(x.hostname) &&
              !x.hostname.startsWith("127.") &&
              !x.hostname.startsWith("169.254."),
          );
          ip = ipv4?.hostname ?? null;
        }
      } catch {
        // fall through to ARP lockdownd :62078 scan
      }
    }
    if (!ip) {
      // When macOS remoted is already connected, iOS silences _remoted._tcp mDNS broadcasts;
      // fall back to probing live ARP neighbors on lockdownd TCP :62078 (<600ms).
      ip = await this.resolveArpLockdownIp();
    }
    this.cachedBonjourIp = { ts: Date.now(), ip };
    return ip;
  }

  private async queryOnDeviceProfileExpiry(
    udid: string,
    viaWifi: boolean,
  ): Promise<{ expiresAt: number | null; expired: boolean; hasRunnerProfile: boolean }> {
    if (
      this.cachedDeviceProfile &&
      this.cachedDeviceProfile.udid === udid &&
      Date.now() - this.cachedDeviceProfile.ts < 60_000
    ) {
      return {
        expiresAt: this.cachedDeviceProfile.expiresAt,
        expired: this.cachedDeviceProfile.expired,
        hasRunnerProfile: this.cachedDeviceProfile.hasRunnerProfile,
      };
    }
    if (!getWifiPmdBinPath()) {
      return { expiresAt: null, expired: false, hasRunnerProfile: false };
    }
    try {
      const args = ["provision", "list", "--udid", udid];
      if (viaWifi) args.push("--native");
      const { stdout } = await this.runPmdCli(args, 5000);
      const list = JSON.parse(stdout) as Array<{
        ExpirationDate?: string;
        Entitlements?: { "application-identifier"?: string };
        AppIDName?: string;
      }>;
      if (!Array.isArray(list)) {
        return { expiresAt: null, expired: false, hasRunnerProfile: false };
      }
      const runnerProfs = list.filter((p) => {
        const id = String(p.Entitlements?.["application-identifier"] || p.AppIDName || "").toLowerCase();
        return id.includes("xctrunner") || id.includes("disbot") || id.includes("wda") || id.includes("devicekit");
      });
      const chosen = (runnerProfs.length > 0 ? runnerProfs : list)
        .map((p) => ({
          exp: p.ExpirationDate ? Date.parse(p.ExpirationDate.endsWith("Z") ? p.ExpirationDate : `${p.ExpirationDate}Z`) : 0,
        }))
        .sort((a, b) => b.exp - a.exp)[0];
      const expiresAt = chosen && chosen.exp > 0 ? chosen.exp : null;
      const expired = Boolean(expiresAt && expiresAt <= Date.now());
      const res = { expiresAt, expired, hasRunnerProfile: runnerProfs.length > 0 };
      this.cachedDeviceProfile = { udid, ts: Date.now(), ...res };
      return res;
    } catch {
      return { expiresAt: null, expired: false, hasRunnerProfile: false };
    }
  }

  private async listVisibleDevices(targetBoundUdid?: string): Promise<
    Array<{
      udid: string;
      name?: string;
      ios?: string;
      productType?: string;
      transport: "usb" | "wifi";
      via?: "usbmux_wifi" | "remote_browse";
      lanIp?: string | null;
      authenticated?: boolean;
    }>
  > {
    const byUdid = new Map<
      string,
      {
        udid: string;
        name?: string;
        ios?: string;
        productType?: string;
        transport: "usb" | "wifi";
        via?: "usbmux_wifi" | "remote_browse";
        lanIp?: string | null;
        authenticated?: boolean;
      }
    >();

    // 1. Fast usbmuxd check via disbot-ios (USB + Wi-Fi Sync devices)
    try {
      const { stdout } = await this.runIosCli(["list", "--details"], 4500);
      const parsed = JSON.parse(stdout) as { deviceList?: GoIosDeviceEntry[] } | GoIosDeviceEntry[];
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.deviceList)
          ? parsed.deviceList
          : [];
      for (const item of list) {
        if (typeof item === "string") {
          byUdid.set(item, { udid: item, transport: "usb" });
          continue;
        }
        const udid =
          item.Udid || item.udid || item.SerialNumber || item.Properties?.SerialNumber || "";
        if (!udid) continue;
        const conn = String(
          item.ConnectionType || item.Properties?.ConnectionType || "",
        ).toLowerCase();
        const transport: "usb" | "wifi" =
          conn.includes("network") || conn.includes("wifi") ? "wifi" : "usb";
        const existing = byUdid.get(udid);
        if (!existing || (existing.transport === "wifi" && transport === "usb")) {
          byUdid.set(udid, {
            udid,
            name: item.DeviceName,
            ios: item.ProductVersion,
            productType: item.ProductType,
            transport,
            via: transport === "wifi" ? "usbmux_wifi" : undefined,
          });
        }
      }
    } catch {
      // ignore
    }

    // 2. iOS 17–27 pure Wi-Fi CoreDevice RemotePairing discovery (pymobiledevice3 remote browse)
    //    STRICTLY filtered to the user's explicitly bound UDID (never scrapes/exposes unbound devices!)
    if (getWifiPmdBinPath() && targetBoundUdid) {
      try {
        const { stdout } = await this.runPmdCli(["remote", "browse"], 4500);
        const list = JSON.parse(stdout) as Array<{
          udid?: string;
          name?: string;
          model?: string;
          networkAdvertActive?: boolean;
          wirelessConnectivity?: number;
          authState?: { rawCase?: string };
          connectionState?: { rawCase?: string };
        }>;
        if (Array.isArray(list)) {
          const hit = list.find(
            (d) =>
              d.udid === targetBoundUdid &&
              (d.networkAdvertActive === true ||
                d.connectionState?.rawCase === "available" ||
                d.connectionState?.rawCase === "connected"),
          );
          if (hit?.udid && !byUdid.has(hit.udid)) {
            const lanIp = await this.resolveBonjourRemotePairingIp();
            byUdid.set(hit.udid, {
              udid: hit.udid,
              name: hit.name,
              productType: hit.model,
              transport: "wifi",
              via: "remote_browse",
              lanIp,
              authenticated: hit.authState?.rawCase === "authenticated",
            });
          }
        }
      } catch {
        // ignore
      }
    }

    return Array.from(byUdid.values());
  }

  /**
   * Real-time read-only hardware + network + signing probe (cached 1.8s).
   * STRICTLY never scrapes macOS historical trust records and never wakes a parked phone!
   */
  async getLiveProbe(force = false): Promise<PhoneLiveProbeSnapshot> {
    // Freeze active `--native` / Bonjour / IOKit subprocess probes while connecting or connected
    // so we NEVER contend with macOS `remoted` or waste CPU during live streaming!
    if (this.state.phase === "connecting" || this.state.phase === "connected") {
      const prev = this.cachedProbe?.data;
      const assets = getZeroXcodeAssetsStatus();
      const lanIp = prev?.macWifi.lanIp ?? getLocalLanIp();
      const isWifi = this.state.transport === "wifi" || Boolean(this.state.phoneLanIp);
      const isUsb = this.state.transport === "usb";
      return {
        checkedAt: Date.now(),
        macWifi: prev?.macWifi ?? { online: Boolean(lanIp), lanIp },
        vpnOrProxy: prev?.vpnOrProxy ?? { detected: false, detail: null },
        usb: prev?.usb
          ? { ...prev.usb, matchedBound: isUsb || prev.usb.matchedBound }
          : { attached: isUsb, matchedBound: isUsb, deviceName: this.state.device?.name ?? null },
        wifi: {
          discovered: isWifi || Boolean(prev?.wifi.discovered),
          via: isWifi ? (prev?.wifi.via ?? "remote_browse") : (prev?.wifi.via ?? null),
          ip: this.state.phoneLanIp ?? prev?.wifi.ip ?? null,
        },
        signing: prev?.signing ?? {
          hasIdentity: false,
          identityLabel: null,
          profileMatched: true,
          expired: false,
          expiresAt: null,
          hoursLeft: null,
        },
        wifiTunnelReady: assets.wifiTunnelReady,
        zeroXcodeReady: assets.ready,
        rebootSuspected: false,
        isSavedOfflineRecord: false,
      };
    }

    if (!force && this.cachedProbe && Date.now() - this.cachedProbe.ts < 1800) {
      return this.cachedProbe.data;
    }
    if (this.probeInFlight) return this.probeInFlight;

    this.probeInFlight = this.runLiveProbe()
      .then((data) => {
        this.cachedProbe = { ts: Date.now(), data };
        return data;
      })
      .finally(() => {
        this.probeInFlight = null;
      });
    return this.probeInFlight;
  }

  private async runLiveProbe(): Promise<PhoneLiveProbeSnapshot> {
    const assets = getZeroXcodeAssetsStatus();
    const bound = this.state.device || readExplicitlyBoundPhone();
    const lanIp = getLocalLanIp();

    const [vpnOrProxy, usbList, signingIdentity, profile, visibleList] = await Promise.all([
      detectActiveVpnOrProxy(),
      probeLiveUsbIphones(),
      detectSigningIdentity(),
      bound?.udid ? findProfileForUdid(bound.udid, true) : Promise.resolve(null),
      bound?.udid ? this.listVisibleDevices(bound.udid) : Promise.resolve([]),
    ]);

    const normalizedBoundUdid = bound?.udid?.replace(/-/g, "").toLowerCase() ?? "";
    const matchedUsb = usbList.find(
      (u) =>
        normalizedBoundUdid && u.serial.replace(/-/g, "").toLowerCase() === normalizedBoundUdid,
    );
    const usbAttached = usbList.length > 0;
    const matchedVisible = bound?.udid
      ? visibleList.find((d) => d.udid === bound.udid)
      : undefined;

    // Check if an already-launched Runner is reachable directly over Phone Wi-Fi LAN IP (<450ms)
    let wifiDiscovered = matchedVisible?.transport === "wifi";
    let wifiVia: PhoneLiveProbeSnapshot["wifi"]["via"] = wifiDiscovered
      ? matchedVisible?.via || "remote_browse"
      : null;
    let wifiIp: string | null = matchedVisible?.lanIp || this.state.phoneLanIp;

    if (!wifiDiscovered && bound?.udid) {
      const savedLan = readSavedLanSession(bound.udid);
      if (
        savedLan?.lanIp &&
        savedLan.protocol !== "devicekit" &&
        Date.now() - savedLan.updatedAt < 24 * 60 * 60 * 1000
      ) {
        try {
          const port = DEVICE_API_PORT;
          const healthPath = "/status";
          const headers: Record<string, string> =
            savedLan.protocol === "disbot" && savedLan.token
              ? { Authorization: `Bearer ${savedLan.token}` }
              : {};
          const r = await fetch(`http://${savedLan.lanIp}:${port}${healthPath}`, {
            headers,
            signal: AbortSignal.timeout(450),
          });
          if (r.ok) {
            wifiDiscovered = true;
            wifiVia = "lan_runner";
            wifiIp = savedLan.lanIp;
          }
        } catch {
          // not running on cached IP
        }
      }
    }

    // If device is live-discovered and no local profile covers its UDID, inspect on-device profile expiry (cached 60s)
    let onDeviceProfile: { expiresAt: number | null; expired: boolean; hasRunnerProfile: boolean } = {
      expiresAt: null,
      expired: false,
      hasRunnerProfile: false,
    };
    if (bound?.udid && !profile && (wifiDiscovered || Boolean(matchedUsb))) {
      onDeviceProfile = await this.queryOnDeviceProfileExpiry(bound.udid, wifiDiscovered && !matchedUsb);
    }

    // Exact signing expiry calculation (local .mobileprovision OR on-device profile OR signed-meta)
    const signedMeta = bound?.udid ? readCachedSignedMeta(bound.udid) : null;
    const expiresAt =
      profile?.expirationDate ||
      onDeviceProfile.expiresAt ||
      signedMeta?.expiresAt ||
      (signedMeta?.signedAt ? signedMeta.signedAt + 7 * 24 * 60 * 60 * 1000 : null);
    const now = Date.now();
    const expired = Boolean(
      (profile && profile.expired) ||
        onDeviceProfile.expired ||
        (expiresAt && expiresAt <= now) ||
        this.state.blockedReason === "signing_expired",
    );
    const hoursLeft =
      expiresAt && expiresAt > now ? Math.max(0, Math.round((expiresAt - now) / 3600_000)) : null;

    return {
      checkedAt: now,
      macWifi: {
        online: Boolean(lanIp),
        lanIp,
      },
      vpnOrProxy,
      usb: {
        attached: usbAttached,
        matchedBound: Boolean(matchedUsb || matchedVisible?.transport === "usb"),
        deviceName: matchedUsb?.name || usbList[0]?.name || null,
      },
      wifi: {
        discovered: wifiDiscovered,
        via: wifiVia,
        ip: wifiIp,
      },
      signing: {
        hasIdentity: Boolean(signingIdentity),
        identityLabel: signingIdentity
          ? signingIdentity.replace(/^(?:Apple Development|iPhone Developer):\s*/, "")
          : null,
        profileMatched: Boolean((profile && !profile.expired) || (onDeviceProfile.hasRunnerProfile && !onDeviceProfile.expired)),
        expired,
        expiresAt,
        hoursLeft,
      },
      wifiTunnelReady: assets.wifiTunnelReady,
      zeroXcodeReady: assets.ready,
      rebootSuspected: this.state.blockedReason === "reboot_needs_usb",
      isSavedOfflineRecord: Boolean(bound?.udid) && !usbAttached && !wifiDiscovered && this.state.phase !== "connected",
    };
  }

  /** Explicitly queries one USB-connected device by serial/UDID during user-initiated provisioning. */
  async inspectUsbDevice(udidHint?: string): Promise<PhoneDeviceInfo | null> {
    await this.ensureTunnelRunning();
    const visible = await this.listVisibleDevices();
    const match = udidHint
      ? visible.find(
          (d) =>
            d.udid.replace(/-/g, "").toLowerCase() === udidHint.replace(/-/g, "").toLowerCase(),
        ) || visible.find((d) => d.transport === "usb")
      : visible.find((d) => d.transport === "usb") || visible[0];
    if (!match) return null;
    return {
      udid: match.udid,
      name: match.name || "iPhone",
      ios: match.ios,
      product_type: match.productType,
    };
  }

  async pairDevice(udid: string): Promise<{ ok: boolean; detail: string }> {
    try {
      const { stdout, stderr } = await this.runIosCli(["pair", `--udid=${udid}`], 15_000);
      return { ok: true, detail: (stdout || stderr || "paired").trim() };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Automatically flips iPhone's EnableWifiConnections ON while USB is attached so future daily use is 100% wireless! */
  async enableWifiConnections(udid: string): Promise<boolean> {
    if (!getWifiPmdBinPath()) return false;
    try {
      await this.runPmdCli(["lockdown", "wifi-connections", "on", "--udid", udid], 8000);
      this.appendLog(`Enabled Wi-Fi connections on ${udid}`);
      return true;
    } catch (err) {
      this.appendLog(
        `wifi-connections note: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async checkDeveloperMode(udid: string, viaWifi = false): Promise<"enabled" | "disabled" | "unknown"> {
    if (!viaWifi) {
      try {
        const { stdout } = await this.runIosCli(["devmode", "get", `--udid=${udid}`], 8000);
        const low = stdout.toLowerCase();
        if (
          low.includes('"enabled":true') ||
          low.includes("developer mode is enabled") ||
          low.includes(": true")
        ) {
          return "enabled";
        }
        if (
          low.includes('"enabled":false') ||
          low.includes("disabled") ||
          low.includes(": false")
        ) {
          return "disabled";
        }
      } catch {
        // fall through
      }
    }
    if (getWifiPmdBinPath()) {
      try {
        const args = ["mounter", "query-developer-mode-status", "--udid", udid];
        if (viaWifi) args.push("--native");
        const { stdout } = await this.runPmdCli(args, 8000);
        const low = stdout.toLowerCase();
        if (low.includes("true")) return "enabled";
        if (low.includes("false")) return "disabled";
      } catch {
        // ignore
      }
    }
    return "unknown";
  }

  async mountDeveloperImage(udid: string, viaWifi = false): Promise<{ ok: boolean; detail: string; wasEmpty?: boolean }> {
    fs.mkdirSync(DDI_CACHE_DIR, { recursive: true });

    if (viaWifi && getWifiPmdBinPath()) {
      try {
        const { stdout: listOut } = await this.runPmdCli(
          ["mounter", "list", "--udid", udid, "--native"],
          8000,
        ).catch(() => ({ stdout: "" }));
        const wasEmpty = listOut.trim() === "[]" || listOut.trim() === "";
        const { stdout, stderr } = await this.runPmdCli(
          ["mounter", "auto-mount", "--udid", udid, "--native"],
          25_000,
        );
        return { ok: true, detail: (stdout || stderr || "mounted").trim(), wasEmpty };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already mounted|AlreadyMounted/i.test(msg)) {
          return { ok: true, detail: "already mounted", wasEmpty: false };
        }
        return { ok: false, detail: msg, wasEmpty: true };
      }
    }

    try {
      const { stdout, stderr } = await this.runIosCli(
        ["image", "auto", `--basedir=${DDI_CACHE_DIR}`, `--udid=${udid}`],
        30_000,
      );
      return { ok: true, detail: (stdout || stderr || "mounted").trim() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already mounted|personalized.*present/i.test(msg)) {
        return { ok: true, detail: "already mounted" };
      }
      return { ok: false, detail: msg };
    }
  }

  async queryInstalledApps(udid: string, includeSystem = false, viaWifi = false): Promise<PhoneAppItem[]> {
    if (!viaWifi) {
      const args = ["apps", `--udid=${udid}`];
      if (includeSystem) args.push("--all");
      const { stdout } = await this.runIosCli(args, 15_000);
      const parsed = JSON.parse(stdout) as GoIosAppEntry[];
      if (!Array.isArray(parsed)) return [];
      const items: PhoneAppItem[] = [];
      for (const a of parsed) {
        const bundle = a.CFBundleIdentifier?.trim();
        if (!bundle) continue;
        const name = (a.CFBundleDisplayName || a.CFBundleName || bundle).trim();
        items.push({
          bundle,
          name,
          version: a.CFBundleShortVersionString || null,
          system: String(a.ApplicationType || "").toLowerCase() === "system",
        });
      }
      return items;
    }

    // Wi-Fi app listing via pymobiledevice3
    const { stdout } = await this.runPmdCli(
      ["apps", "list", "--udid", udid, "--native"],
      15_000,
    );
    const parsed = JSON.parse(stdout) as Record<string, GoIosAppEntry>;
    const items: PhoneAppItem[] = [];
    for (const [bundle, a] of Object.entries(parsed || {})) {
      if (!bundle) continue;
      const name = (a.CFBundleDisplayName || a.CFBundleName || bundle).trim();
      const isSystem = String(a.ApplicationType || "").toLowerCase() === "system";
      if (!includeSystem && isSystem) continue;
      items.push({
        bundle,
        name,
        version: a.CFBundleShortVersionString || null,
        system: isSystem,
      });
    }
    return items;
  }

  private saveAppsCache(udid: string, deviceName: string | undefined, apps: PhoneAppItem[]): void {
    try {
      fs.mkdirSync(DISBOT_PHONE_STATE_DIR, { recursive: true });
      const file = path.join(DISBOT_PHONE_STATE_DIR, `apps-${udid}.json`);
      fs.writeFileSync(
        file,
        JSON.stringify({ udid, device: deviceName, updatedAt: Date.now(), apps }, null, 2),
        "utf8",
      );
    } catch {
      // ignore
    }
  }

  readCachedApps(udid?: string): { apps: PhoneAppItem[]; device?: string } {
    const targetUdid = udid || this.state.device?.udid || readExplicitlyBoundPhone()?.udid;
    if (!targetUdid) return { apps: [] };
    try {
      const file = path.join(DISBOT_PHONE_STATE_DIR, `apps-${targetUdid}.json`);
      if (!fs.existsSync(file)) return { apps: [] };
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
        device?: string;
        apps?: PhoneAppItem[];
      };
      return { apps: Array.isArray(parsed.apps) ? parsed.apps : [], device: parsed.device };
    } catch {
      return { apps: [] };
    }
  }

  private startPortForwards(udid: string, viaWifi: boolean, protocol: RunnerProtocol): void {
    const devApiPort = protocol === "devicekit" ? DEVICEKIT_API_PORT : DEVICE_API_PORT;
    const devMjpegPort = protocol === "devicekit" ? DEVICEKIT_API_PORT : DEVICE_MJPEG_PORT;

    if (viaWifi && getWifiPmdBinPath()) {
      const pmd = getWifiPmdBinPath()!;
      const startPmdFwd = (hostPort: number, devicePort: number, label: string): ChildProcess => {
        const proc = spawn(
          pmd,
          ["usbmux", "forward", String(hostPort), String(devicePort), "--udid", udid, "--network"],
          { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
        );
        proc.stderr?.on("data", (d) => this.appendLog(`[wifi-fwd:${label}] ${d.toString().trim()}`));
        return proc;
      };
      this.forwardApiProc = startPmdFwd(HOST_API_PORT, devApiPort, "api");
      if (devMjpegPort !== devApiPort) {
        this.forwardMjpegProc = startPmdFwd(HOST_MJPEG_PORT, devMjpegPort, "mjpeg");
      }
      return;
    }

    const bin = this.getIosBinOrThrow();
    const startOne = (hostPort: number, devicePort: number, label: string): ChildProcess => {
      const proc = spawn(
        bin,
        [
          "forward",
          String(hostPort),
          String(devicePort),
          `--udid=${udid}`,
          `--tunnel-info-port=${TUNNEL_INFO_PORT}`,
        ],
        { env: this.iosEnv(), stdio: ["ignore", "pipe", "pipe"] },
      );
      proc.stderr?.on("data", (d) => this.appendLog(`[fwd:${label}] ${d.toString().trim()}`));
      return proc;
    };

    this.forwardApiProc = startOne(HOST_API_PORT, devApiPort, "api");
    if (devMjpegPort !== devApiPort) {
      this.forwardMjpegProc = startOne(HOST_MJPEG_PORT, devMjpegPort, "mjpeg");
    }
  }

  private extractWifiRunnerErrorDetail(text: string): string | null {
    const m = /DISBOT_WIFI_ERROR\s+code=[a-z_]+\s+message=(.+)/.exec(text);
    return m?.[1]?.trim() || null;
  }

  private classifyRunOutput(text: string): BlockedCode | null {
    const structured = /DISBOT_WIFI_ERROR\s+code=([a-z_]+)/.exec(text)?.[1];
    if (structured) {
      switch (structured) {
        case "ddi_missing":
          return "reboot_needs_usb";
        case "locked":
          return "locked";
        case "developer_mode":
          return "developer_mode";
        case "untrusted_cert":
          return "untrusted_cert";
        case "signing_expired":
          return "signing_expired";
        case "runner_not_installed":
          return "needs_provisioning";
        case "pair_record_missing":
          return "trust";
        case "wifi_unreachable":
          return "not_found";
        default:
          return "launch_failed";
      }
    }

    const low = text.toLowerCase();
    if (low.includes("passcode") || low.includes("device is locked") || low.includes("kcterror")) {
      return "locked";
    }
    if (low.includes("developer mode")) {
      return "developer_mode";
    }
    if (low.includes("0xe8008019") || low.includes("untrusted") || low.includes("verify the developer")) {
      return "untrusted_cert";
    }
    if (
      low.includes("0xe8008015") ||
      low.includes("0xe8008016") ||
      low.includes("expired") ||
      low.includes("code signature") ||
      low.includes("provisioning profile")
    ) {
      return "signing_expired";
    }
    if (
      low.includes("reboot") ||
      low.includes("wifi start refused") ||
      low.includes("developer disk image") ||
      low.includes("not mounted")
    ) {
      return "reboot_needs_usb";
    }
    if (low.includes("invalidhostid") || low.includes("not paired") || low.includes("trust this computer")) {
      return "trust";
    }
    return null;
  }

  isHumanTakeoverActive(): boolean {
    return Boolean(this.state.humanTakeover);
  }

  getControlOwner(): "human" | "agent" {
    const owner = normalizePhoneAgentOwner(this.state.owner);
    return owner && !this.state.humanTakeover ? "agent" : "human";
  }

  getOwnershipSnapshot(): {
    owner: string | null;
    control_owner: "human" | "agent";
    human_takeover: boolean;
    paused_owner: string | null;
  } {
    const owner = normalizePhoneAgentOwner(this.state.owner);
    const human_takeover = Boolean(this.state.humanTakeover);
    const paused_owner = human_takeover ? this.state.pausedOwner : null;
    const control_owner: "human" | "agent" = owner && !human_takeover ? "agent" : "human";
    return { owner, control_owner, human_takeover, paused_owner };
  }

  /**
   * Marks the connected/connecting phone as owned by an MCP Agent (unless human_takeover is active).
   * Preserves an existing explicit UI-assigned Agent label (e.g. "Codex" / "Claude") if already set.
   */
  claimForAgent(ownerTag?: string | null): void {
    if (this.state.humanTakeover) {
      throw new PhoneOwnershipLockedError(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
    }
    const normalized = normalizePhoneAgentOwner(ownerTag) || "disbot-agent";
    if (!normalizePhoneAgentOwner(this.state.owner)) {
      this.state.owner = normalized;
    }
    this.state.pausedOwner = null;
  }

  /**
   * Non-disconnecting Take Over / Hand Back / Clear ownership state transition.
   * Keeps the iOS runner process and live MJPEG stream 100% connected!
   */
  setTakeover(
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
    const explicitOwner = normalizePhoneAgentOwner(owner);
    if (action === "takeover") {
      const currentOwner = normalizePhoneAgentOwner(this.state.owner);
      this.state.pausedOwner = currentOwner || explicitOwner || this.state.pausedOwner || "Agent";
      this.state.owner = null;
      this.state.humanTakeover = true;
    } else if (action === "handback") {
      this.state.owner = explicitOwner || this.state.pausedOwner || "Agent";
      this.state.pausedOwner = null;
      this.state.humanTakeover = false;
      if (this.state.holdUntil > 0) {
        this.state.holdUntil = 0;
        this.state.holdPrivate = false;
      }
    } else {
      // "clear": release Agent ownership cleanly while keeping runner & MJPEG stream alive
      this.state.owner = null;
      this.state.pausedOwner = null;
      this.state.humanTakeover = false;
      if (this.state.holdUntil > 0) {
        this.state.holdUntil = 0;
        this.state.holdPrivate = false;
      }
    }
    return {
      ok: true,
      action,
      drivable: this.state.phase === "connected",
      ...this.getOwnershipSnapshot(),
    };
  }

  /**
   * Connects to the user's explicitly bound iPhone using Disbot's zero-Xcode multi-transport engine:
   *  0. Instant LAN IP reconnect if Runner is already alive on phone's Wi-Fi IP (<200ms)
   *  1. USB userspace tunnel (`disbot-ios`) + auto-enables `wifi-connections on` + unplug-safe LAN handoff
   *  2. Pure Wi-Fi cold start (`disbot_wifi_runner.py` CoreDeviceTunnelProxy + UserspaceRsdTunnel, ZERO sudo, ZERO Xcode!)
   */
  private async probeConnectedHealthOnce(timeoutMs = 1200): Promise<boolean> {
    if (this.state.phase !== "connected") return false;
    const healthPath = this.state.protocol === "devicekit" ? "/health" : "/status";
    const headers: Record<string, string> =
      this.state.protocol === "disbot" ? this.disbotHeaders() : {};
    try {
      const res = await fetch(`http://${this.state.apiHost}:${this.state.apiPort}${healthPath}`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Lightweight cached (3.0s) liveness + display sleep/lock check when phase === "connected".
   * - If runner /health fails twice consecutively (e.g. Mac slept or phone left Wi-Fi), tears down
   *   the dead session and transitions phase -> "standby" instead of lying drivable: true forever.
   * - On DeviceKit, probes `device.apps.foreground` (`fields: ["bundleId", "pid"]`, zero AX tree dump,
   *   ~30ms): `pid === 0 && !bundleId` occurs on BOTH an asleep display and a lit interactive Lock Screen,
   *   so we record `foregroundPidZero` without falsely marking a lit Lock Screen as `wdaLocked`.
   */
  private async verifyConnectedLiveness(force = false): Promise<void> {
    if (this.state.phase !== "connected") {
      this.wdaLocked = false;
      this.foregroundPidZero = false;
      this.consecutiveHealthFailures = 0;
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastConnectedLivenessCheckAt < CONNECTED_LIVENESS_TTL_MS) {
      return;
    }
    if (this.connectedLivenessInFlight) {
      return this.connectedLivenessInFlight;
    }

    this.connectedLivenessInFlight = (async () => {
      try {
        let healthy = await this.probeConnectedHealthOnce(1200);
        if (!healthy) {
          this.consecutiveHealthFailures += 1;
          if (this.consecutiveHealthFailures < 2) {
            await new Promise((r) => setTimeout(r, 220));
            healthy = await this.probeConnectedHealthOnce(1200);
            if (!healthy) {
              this.consecutiveHealthFailures += 1;
            }
          }
        }

        if (!healthy && this.consecutiveHealthFailures >= 2) {
          this.appendLog("[liveness] Connected runner failed /health twice; resetting session to standby.");
          this.stopRunnerProcesses();
          this.state.phase = "standby";
          this.state.owner = null;
          this.state.pausedOwner = null;
          this.state.humanTakeover = false;
          this.wdaLocked = false;
          this.foregroundPidZero = false;
          this.consecutiveHealthFailures = 0;
          this.cachedProbe = null;
          return;
        }

        if (healthy) {
          this.consecutiveHealthFailures = 0;
          this.lastConnectedLivenessCheckAt = Date.now();

          if (this.state.protocol === "devicekit") {
            try {
              const fg = (await this.deviceKitRpc(
                "device.apps.foreground",
                { fields: ["bundleId", "pid"] },
                1800,
              )) as { pid?: number; bundleId?: string } | null;
              const pid = Number(fg?.pid ?? -1);
              const bundleId = typeof fg?.bundleId === "string" ? fg.bundleId.trim() : "";
              const wasAsleep = this.wdaLocked;
              const wasPidZero = this.foregroundPidZero;
              const pidZeroNow = pid === 0 && !bundleId;
              this.foregroundPidZero = pidZeroNow;

              // When the user unlocks into an app / Home Screen (`pid > 0`), the display is definitely
              // awake: clear any asleep flag, refresh screen dimensions, and immediately upgrade any
              // active RPC fallback stream back to 24 FPS native /mjpeg!
              if (!pidZeroNow) {
                this.wdaLocked = false;
                if (wasAsleep || wasPidZero) {
                  void this.refreshDeviceKitScreenSize();
                }
                if (this.mjpegFallbackActive && this.mjpegSubscribers.size > 0) {
                  this.mjpegFallbackActive = false;
                  this.mjpegConsecutiveFailures = 0;
                  this.ensureMjpegUpstream();
                }
              }
            } catch {
              // keep previous snapshot on transient RPC contention
            }
          } else {
            this.wdaLocked = false;
            this.foregroundPidZero = false;
          }
        }
      } finally {
        this.connectedLivenessInFlight = null;
      }
    })();

    return this.connectedLivenessInFlight;
  }

  private async wakeLockedScreenBestEffort(): Promise<void> {
    if (this.state.phase !== "connected") return;
    try {
      if (this.state.protocol === "devicekit") {
        await this.deviceKitRpc("device.io.button", { button: "home" }, 3500);
      } else if (this.state.protocol === "wda") {
        await fetch(`${this.apiBaseUrl()}/wda/homescreen`, {
          method: "POST",
          signal: AbortSignal.timeout(3500),
        });
      } else if (this.state.protocol === "disbot") {
        await fetch(`${this.apiBaseUrl()}/input`, {
          method: "POST",
          headers: { ...this.disbotHeaders(), "content-type": "application/json" },
          body: JSON.stringify({ type: "shortcut", name: "home" }),
          signal: AbortSignal.timeout(3500),
        });
      }
      await new Promise((r) => setTimeout(r, 320));
      await this.verifyConnectedLiveness(true);
    } catch {
      // ignore best-effort wake failure
    }
  }

  /**
   * Automatically lights up an asleep iPhone display via `device.io.button { button: "home" }`
   * so native 24 FPS `/mjpeg` starts streaming immediately without requiring the user to pick up
   * and unlock the phone. Strictly rate-limited (<= 1 call per 12s) and NEVER runs in the
   * background when no viewer is attached (except on explicit `connect()`).
   */
  private async maybeAutoWakeDisplay(reason: string, allowNoSubscribers = false): Promise<void> {
    if (this.state.phase !== "connected") return;
    if (!allowNoSubscribers && this.mjpegSubscribers.size === 0) return;
    if (this.isPrivacyHoldActive()) return;
    if (this.autoWakeInFlight) return;

    const now = Date.now();
    if (now - this.lastAutoWakeAt < AUTO_WAKE_COOLDOWN_MS) return;

    // Never send a spurious home button press if native /mjpeg is already actively delivering frames.
    if (
      !this.wdaLocked &&
      !this.mjpegFallbackActive &&
      this.mjpegLatestAt > 0 &&
      now - this.mjpegLatestAt < 1000
    ) {
      return;
    }

    this.autoWakeInFlight = true;
    this.lastAutoWakeAt = now;
    this.appendLog(`[wake] Auto-waking asleep iPhone display (reason=${reason})`);
    try {
      await this.wakeLockedScreenBestEffort();
    } finally {
      this.autoWakeInFlight = false;
    }

    // Once woken, immediately retry native 24 FPS /mjpeg if we were on RPC fallback while asleep.
    if (
      this.state.phase === "connected" &&
      this.mjpegSubscribers.size > 0 &&
      this.mjpegFallbackActive
    ) {
      this.mjpegFallbackActive = false;
      this.mjpegConsecutiveFailures = 0;
      this.ensureMjpegUpstream();
    }
  }

  async connect(owner?: string | null): Promise<RuntimeConnectOutcome> {
    const agentOwner = normalizePhoneAgentOwner(owner);

    if (this.state.phase === "connected") {
      // Verify the runner is genuinely still alive before returning cached connected state!
      await this.verifyConnectedLiveness(true);
      if (this.state.phase === "connected") {
        if (agentOwner) {
          this.state.owner = agentOwner;
          this.state.humanTakeover = false;
          this.state.pausedOwner = null;
        } else if (!normalizePhoneAgentOwner(this.state.owner) && !this.state.humanTakeover) {
          this.state.owner = null;
          this.state.humanTakeover = false;
          this.state.pausedOwner = null;
        }
        // If user explicitly calls connect() while already connected & screen is asleep/Lock Screen
        // (and not already streaming live native frames), press Home once to light up the display.
        if (this.wdaLocked || this.foregroundPidZero) {
          await this.maybeAutoWakeDisplay("explicit_connect", true);
        }
        return {
          ok: true,
          drivable: true,
          protocol: this.state.protocol ?? undefined,
          transport: this.state.transport ?? undefined,
          bundleId: this.state.bundleId ?? undefined,
          lanIp: this.state.phoneLanIp,
          ...this.getOwnershipSnapshot(),
        };
      }
    }
    if (this.connectInFlight) {
      if (agentOwner) {
        this.state.owner = agentOwner;
        this.state.humanTakeover = false;
        this.state.pausedOwner = null;
      }
      return this.connectInFlight;
    }

    this.connectInFlight = this.doConnect(agentOwner).finally(() => {
      this.connectInFlight = null;
      this.cachedProbe = null;
    });
    return this.connectInFlight;
  }

  private async doConnect(owner: string | null): Promise<RuntimeConnectOutcome> {
    const bound = readExplicitlyBoundPhone();
    if (!bound?.udid) {
      this.state = {
        ...this.state,
        phase: "blocked",
        device: null,
        owner: null,
        pausedOwner: null,
        humanTakeover: false,
        blockedReason: "no_device_bound",
        blockedDetail: "尚未在 Disbot 中绑定任何真机，请先添加并绑定你的 iPhone。",
        connectingSince: null,
      };
      return { ok: false, drivable: false, message: this.state.blockedDetail };
    }

    const udid = bound.udid;
    this.stopRunnerProcesses();

    const token = crypto.randomBytes(18).toString("hex");
    this.state = {
      ...this.state,
      phase: "connecting",
      device: bound,
      owner: normalizePhoneAgentOwner(owner),
      pausedOwner: null,
      humanTakeover: false,
      protocol: null,
      bundleId: null,
      transport: null,
      apiHost: "127.0.0.1",
      apiPort: HOST_API_PORT,
      mjpegHost: "127.0.0.1",
      mjpegPort: HOST_MJPEG_PORT,
      token,
      wdaSessionId: null,
      connectingSince: Date.now(),
      connectingStage: "discover",
      progressMessage: "第 1 步：正在检测已插线 USB 与同局域网 Wi-Fi 设备…",
      blockedReason: null,
      blockedDetail: "",
      lastError: null,
    };

    try {
      // Fast Path 0: Check if a direct-LAN Runner (non-devicekit; CH/A iOS NECP drops direct LAN :12004) is ALREADY alive (<1s!)
      const savedLan = readSavedLanSession(udid);
      if (
        savedLan?.lanIp &&
        savedLan.protocol !== "devicekit" &&
        Date.now() - savedLan.updatedAt < 24 * 60 * 60 * 1000
      ) {
        try {
          const savedPort = DEVICE_API_PORT;
          const savedMjpegPort = DEVICE_MJPEG_PORT;
          const healthPath = "/status";
          const headers: Record<string, string> =
            savedLan.protocol === "disbot" && savedLan.token
              ? { Authorization: `Bearer ${savedLan.token}` }
              : {};
          const res = await fetch(`http://${savedLan.lanIp}:${savedPort}${healthPath}`, {
            headers,
            signal: AbortSignal.timeout(1000),
          });
          if (res.ok) {
            const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
            if (typeof data.screenWidth === "number") this.state.screenWidth = data.screenWidth;
            if (typeof data.screenHeight === "number") this.state.screenHeight = data.screenHeight;
            this.state.phase = "connected";
            this.state.protocol = savedLan.protocol;
            this.state.bundleId = savedLan.bundleId;
            this.state.token = savedLan.token;
            this.state.transport = "wifi";
            this.state.apiHost = savedLan.lanIp;
            this.state.apiPort = savedPort;
            this.state.mjpegHost = savedLan.lanIp;
            this.state.mjpegPort = savedMjpegPort;
            this.state.phoneLanIp = savedLan.lanIp;
            this.state.connectingSince = null;
            if (savedLan.protocol === "wda") await this.ensureWdaSession();
            return {
              ok: true,
              drivable: true,
              protocol: savedLan.protocol,
              transport: "wifi",
              bundleId: savedLan.bundleId,
              lanIp: savedLan.lanIp,
            };
          }
        } catch {
          // continue to cold start
        }
      }

      // Step 1: Discover device over USB or Wi-Fi (including iOS 17–27 RemotePairing!)
      await this.ensureTunnelRunning();
      let visible = await this.listVisibleDevices(udid);
      let found = visible.find((d) => d.udid === udid);
      if (!found) {
        await new Promise((r) => setTimeout(r, 1200));
        visible = await this.listVisibleDevices(udid);
        found = visible.find((d) => d.udid === udid);
      }

      if (!found) {
        const vpn = await detectActiveVpnOrProxy();
        this.state.phase = "blocked";
        this.state.connectingSince = null;
        this.state.connectingStage = "discover";
        this.state.blockedReason = vpn.detected ? "vpn_blocked" : "not_found";
        this.state.blockedDetail = vpn.detected
          ? vpn.detail || "检测到本机活动 VPN / TUN 虚拟网卡阻断了局域网发现。"
          : `USB 未插线且当前 Wi-Fi 未收到「${bound.name || "iPhone"}」的在线信号。`;
        return { ok: false, drivable: false, message: this.state.blockedDetail };
      }

      const viaWifi = found.transport === "wifi";
      this.state.transport = found.transport;
      this.state.device = {
        ...bound,
        name: found.name || bound.name,
        ios: found.ios || bound.ios,
        product_type: found.productType || bound.product_type,
      };

      // When connected via USB, silently enable Wi-Fi developer connections so future daily use is 100% wireless!
      if (!viaWifi) {
        void this.enableWifiConnections(udid);
      }

      // Step 2: Check Trust, Developer Mode, and Developer Disk Image (also detects reboot!)
      this.state.connectingStage = "trust";
      this.state.progressMessage = "第 2 步：正在校验信任授权、开发者模式与镜像状态…";

      const devMode = await this.checkDeveloperMode(udid, viaWifi);
      if (devMode === "disabled") {
        this.state.phase = "blocked";
        this.state.connectingSince = null;
        this.state.blockedReason = "developer_mode";
        this.state.blockedDetail = "手机尚未开启「开发者模式」（设置 → 隐私与安全性 → 开发者模式）。";
        return { ok: false, drivable: false, message: this.state.blockedDetail };
      }

      const ddiRes = await this.mountDeveloperImage(udid, viaWifi);
      if (!ddiRes.ok) {
        this.appendLog(`DDI mount failed (viaWifi=${viaWifi}): ${ddiRes.detail}`);
        if (viaWifi && /passcode|locked/i.test(ddiRes.detail)) {
          this.state.phase = "blocked";
          this.state.connectingSince = null;
          this.state.blockedReason = "locked";
          this.state.blockedDetail = "手机当前处于锁屏状态，请解锁屏幕后继续。";
          return { ok: false, drivable: false, message: this.state.blockedDetail };
        }
        if (viaWifi && ddiRes.wasEmpty) {
          this.state.phase = "blocked";
          this.state.connectingSince = null;
          this.state.blockedReason = "reboot_needs_usb";
          this.state.blockedDetail =
            "检测到手机重启后开发者镜像被清空，iOS 要求插一次数据线（3 秒）重新激活无线通道。";
          return { ok: false, drivable: false, message: this.state.blockedDetail };
        }
      }

      // Step 3: Signing & Runner resolution (100% ZERO Xcode!)
      this.state.connectingStage = "signing";
      this.state.progressMessage = "第 3 步：正在校验 7 天签名与手机端驱动…";

      let installedUserApps: PhoneAppItem[] = [];
      try {
        const allApps = await this.queryInstalledApps(udid, true, viaWifi);
        installedUserApps = allApps.filter((a) => !a.system);
        this.saveAppsCache(udid, this.state.device.name, allApps);
      } catch (err) {
        this.appendLog(`apps query warning: ${err instanceof Error ? err.message : String(err)}`);
      }

      let launchBundleId: string | null = null;
      let xctestConfig = "DisbotPhoneRunnerUITests.xctest";
      let protocol: RunnerProtocol = "disbot";

      const isAllInOneDisbotBundle = (bundle: string): boolean =>
        /(^|\.)com\.disbot\.ios(\.|$)/i.test(bundle);

      const installedDisbotAllInOne = installedUserApps.find((a) =>
        isAllInOneDisbotBundle(a.bundle),
      );

      const anyProfile = await findProfileForUdid(udid, true);
      const validProfile = anyProfile && !anyProfile.expired ? anyProfile : null;
      const signingIdentity = validProfile ? await detectSigningIdentity() : null;

      if (installedDisbotAllInOne) {
        // Highest priority: All-in-One native Disbot.app with embedded DisbotRunnerUITests.xctest
        // (drop-in replacement for devicekit on port 12004: /health, /mjpeg, /rpc).
        launchBundleId = installedDisbotAllInOne.bundle;
        xctestConfig = "DisbotRunnerUITests.xctest";
        protocol = "devicekit";
        this.appendLog(
          `[runner] Prioritizing All-in-One Disbot.app (${launchBundleId}, plugin=${xctestConfig})`,
        );
      } else if (
        validProfile &&
        !isAllInOneDisbotBundle(validProfile.bundleIdPattern) &&
        signingIdentity &&
        getPrebuiltRunnerAppPath()
      ) {
        this.state.progressMessage = "第 3 步：正在 1 秒免 Xcode 签名并部署 Disbot Runner…";
        const cached = readCachedSignedMeta(udid);
        const alreadyInstalled = installedUserApps.some(
          (a) => cached && a.bundle === cached.bundleId,
        );
        const cacheFresh =
          cached &&
          alreadyInstalled &&
          cached.profileUuid === validProfile.uuid &&
          cached.signingIdentity === signingIdentity &&
          Date.now() - cached.signedAt < 24 * 60 * 60 * 1000;

        if (cacheFresh && cached) {
          launchBundleId = cached.bundleId;
          xctestConfig = cached.xctestConfig;
          protocol = "disbot";
        } else {
          const signed = await signPrebuiltRunnerForDevice(udid, validProfile);
          if (viaWifi && getWifiPmdBinPath()) {
            await this.runPmdCli(["apps", "install", signed.appPath, "--udid", udid, "--native"], 45_000);
          } else {
            await this.runIosCli(["install", `--path=${signed.appPath}`, `--udid=${udid}`], 45_000);
          }
          launchBundleId = signed.bundleId;
          xctestConfig = signed.xctestConfig;
          protocol = "disbot";
        }
      } else {
        const installedDisbot = installedUserApps.find((a) =>
          a.bundle.toLowerCase().includes("disbot.phone.runner"),
        );
        const installedWda = installedUserApps.find(
          (a) =>
            a.bundle.toLowerCase().endsWith(".xctrunner") &&
            (a.bundle.toLowerCase().includes("wda") ||
              a.bundle.toLowerCase().includes("webdriveragent")),
        );
        const anyRunner = installedUserApps.find((a) =>
          a.bundle.toLowerCase().endsWith(".xctrunner"),
        );

        if (installedDisbot) {
          launchBundleId = installedDisbot.bundle;
          xctestConfig = "DisbotPhoneRunnerUITests.xctest";
          protocol = "disbot";
        } else if (installedWda) {
          launchBundleId = installedWda.bundle;
          xctestConfig = "WebDriverAgentRunner.xctest";
          protocol = "wda";
        } else if (anyRunner) {
          launchBundleId = anyRunner.bundle;
          const isDeviceKit = anyRunner.bundle.toLowerCase().includes("devicekit");
          xctestConfig = isDeviceKit
            ? "devicekit-iosUITests.xctest"
            : "WebDriverAgentRunner.xctest";
          protocol = isDeviceKit ? "devicekit" : "wda";
        } else if (anyProfile?.expired) {
          this.state.phase = "blocked";
          this.state.connectingSince = null;
          this.state.blockedReason = "signing_expired";
          this.state.blockedDetail = `本机针对该设备的描述文件已于 ${new Date(anyProfile.expirationDate).toLocaleDateString()} 过期（7 天窗口到期）。`;
          return { ok: false, drivable: false, message: this.state.blockedDetail };
        }
      }

      if (!launchBundleId) {
        this.state.phase = "blocked";
        this.state.connectingSince = null;
        this.state.blockedReason = "needs_provisioning";
        this.state.blockedDetail =
          "手机上尚未安装已签名驱动，且本机未找到包含此设备 UDID 的有效 .mobileprovision 描述文件。";
        return { ok: false, drivable: false, message: this.state.blockedDetail };
      }

      // Step 4: Launch Runner via Pure Wi-Fi Userspace CoreDeviceProxy (`disbot_wifi_runner.py`) OR USB (`disbot-ios runwda`)!
      this.state.connectingStage = "channel";
      this.state.progressMessage = viaWifi
        ? "第 4 步：正在通过纯 Wi-Fi 用户态 CoreDevice 隧道拉起真机驱动…"
        : "第 4 步：正在通过 USB 隧道拉起真机驱动（启动后可随时拔线走 Wi-Fi）…";

      const deviceApiPort = protocol === "devicekit" ? DEVICEKIT_API_PORT : DEVICE_API_PORT;
      const deviceMjpegPort = protocol === "devicekit" ? DEVICEKIT_API_PORT : DEVICE_MJPEG_PORT;
      const healthPath = protocol === "devicekit" ? "/health" : "/status";

      const resolvedWifiIp =
        found.lanIp ||
        (viaWifi ? await this.resolveBonjourRemotePairingIp(2.0) : null) ||
        (viaWifi ? savedLan?.lanIp ?? null : null);

      let earlyOutput = "";
      let exitedEarly = false;
      let runnerResolvedIp: string | null = null;
      let runProc: ChildProcess;
      let usingDisbotWifiTunnel = false;

      if (viaWifi && getWifiPythonBinPath() && getWifiRunnerScriptPath()) {
        usingDisbotWifiTunnel = true;
        const pyBin = getWifiPythonBinPath()!;
        const scriptPath = getWifiRunnerScriptPath()!;
        const pyArgs = [
          scriptPath,
          "--udid",
          udid,
          "--wifi-ip",
          resolvedWifiIp || "auto",
          "--bundle-id",
          launchBundleId,
          "--protocol",
          protocol,
          "--api-local-port",
          String(HOST_API_PORT),
          "--api-device-port",
          String(deviceApiPort),
          "--mjpeg-local-port",
          String(HOST_MJPEG_PORT),
          "--mjpeg-device-port",
          String(deviceMjpegPort),
          "--icons-local-port",
          String(HOST_ICONS_PORT),
          "--mount-ddi-if-needed",
        ];
        if (protocol === "disbot") {
          pyArgs.push(
            "--env",
            `DISBOT_RUNNER_TOKEN=${token}`,
            "--env",
            `DISBOT_RUNNER_PORT=${DEVICE_API_PORT}`,
            "--env",
            `DISBOT_RUNNER_MJPEG_PORT=${DEVICE_MJPEG_PORT}`,
          );
        } else if (protocol === "wda") {
          pyArgs.push(
            "--env",
            `USE_PORT=${DEVICE_API_PORT}`,
            "--env",
            `MJPEG_SERVER_PORT=${DEVICE_MJPEG_PORT}`,
          );
        }
        runProc = spawn(pyBin, pyArgs, {
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } else {
        const bin = this.getIosBinOrThrow();
        const runArgs = [
          "runwda",
          `--bundleid=${launchBundleId}`,
          `--testrunnerbundleid=${launchBundleId}`,
          `--xctestconfig=${xctestConfig}`,
          `--udid=${udid}`,
          `--tunnel-info-port=${TUNNEL_INFO_PORT}`,
        ];
        if (protocol === "disbot") {
          runArgs.push(
            "--env",
            `DISBOT_RUNNER_TOKEN=${token}`,
            "--env",
            `DISBOT_RUNNER_PORT=${DEVICE_API_PORT}`,
            "--env",
            `DISBOT_RUNNER_MJPEG_PORT=${DEVICE_MJPEG_PORT}`,
          );
        } else if (protocol === "wda") {
          runArgs.push(
            "--env",
            `USE_PORT=${DEVICE_API_PORT}`,
            "--env",
            `MJPEG_SERVER_PORT=${DEVICE_MJPEG_PORT}`,
          );
        }
        runProc = spawn(bin, runArgs, {
          env: this.iosEnv(),
          stdio: ["ignore", "pipe", "pipe"],
        });
      }

      this.runnerProc = runProc;
      runProc.stdout?.on("data", (d) => {
        const txt = d.toString();
        earlyOutput += txt;
        const ipMatch = /DISBOT_WIFI_RESOLVED_IP\s+ip=(\d+\.\d+\.\d+\.\d+)/.exec(txt);
        if (ipMatch?.[1]) {
          runnerResolvedIp = ipMatch[1];
          this.cachedBonjourIp = { ts: Date.now(), ip: ipMatch[1] };
        }
        this.appendLog(`[runner] ${txt.trim()}`);
      });
      runProc.stderr?.on("data", (d) => {
        const txt = d.toString();
        earlyOutput += txt;
        this.appendLog(`[runner] ${txt.trim()}`);
      });
      runProc.on("exit", (code) => {
        exitedEarly = true;
        this.appendLog(`[runner] exited (${code ?? "signal"})`);
        if (this.runnerProc === runProc) {
          this.runnerProc = null;
          this.wifiIconsServerActive = false;
          if (
            this.state.phase === "connected" &&
            this.state.phoneLanIp &&
            this.state.protocol === "disbot" &&
            this.state.transport === "usb"
          ) {
            void this.tryFailoverToPhoneLanIp();
          } else if (this.state.phase === "connected") {
            this.state.phase = "standby";
            this.state.owner = null;
            this.state.pausedOwner = null;
            this.state.humanTakeover = false;
            this.wdaLocked = false;
            this.consecutiveHealthFailures = 0;
            this.teardownMjpegHub();
          }
        }
      });

      // Only spawn usbmux port forwards when over USB or usbmux_wifi (disbot_wifi_runner forwards directly on 127.0.0.1!)
      if (!viaWifi || (found.via === "usbmux_wifi" && !usingDisbotWifiTunnel)) {
        this.startPortForwards(udid, viaWifi, protocol);
      }

      const candidateEndpoints: Array<{ host: string; apiPort: number; mjpegPort: number; directLan: boolean }> = [];
      if (usingDisbotWifiTunnel) {
        // disbot_wifi_runner.py relays 127.0.0.1:HOST_API_PORT (RPC) and 127.0.0.1:HOST_MJPEG_PORT (MJPEG) directly!
        candidateEndpoints.push({
          host: "127.0.0.1",
          apiPort: HOST_API_PORT,
          mjpegPort: HOST_MJPEG_PORT,
          directLan: false,
        });
      } else {
        if (resolvedWifiIp && protocol !== "devicekit") {
          candidateEndpoints.push({
            host: resolvedWifiIp,
            apiPort: deviceApiPort,
            mjpegPort: deviceMjpegPort,
            directLan: true,
          });
        }
        if (!viaWifi || found.via === "usbmux_wifi" || candidateEndpoints.length === 0) {
          candidateEndpoints.push({
            host: "127.0.0.1",
            apiPort: HOST_API_PORT,
            mjpegPort: deviceMjpegPort === deviceApiPort ? HOST_API_PORT : HOST_MJPEG_PORT,
            directLan: false,
          });
        }
      }

      const deadline = Date.now() + 28_000;
      let ready = false;
      let discoveredPhoneLanIp: string | null = runnerResolvedIp || resolvedWifiIp || null;
      let chosenEndpoint = candidateEndpoints[0] || {
        host: "127.0.0.1",
        apiPort: HOST_API_PORT,
        mjpegPort: deviceMjpegPort === deviceApiPort ? HOST_API_PORT : HOST_MJPEG_PORT,
        directLan: false,
      };

      while (Date.now() < deadline) {
        if (exitedEarly) break;
        const classified = this.classifyRunOutput(earlyOutput);
        if (
          classified === "locked" ||
          classified === "signing_expired" ||
          classified === "untrusted_cert" ||
          classified === "developer_mode"
        ) {
          break;
        }
        const headers: Record<string, string> =
          protocol === "disbot" ? { Authorization: `Bearer ${token}` } : {};
        for (const ep of candidateEndpoints) {
          try {
            const res = await fetch(`http://${ep.host}:${ep.apiPort}${healthPath}`, {
              headers,
              signal: AbortSignal.timeout(1200),
            });
            if (res.ok) {
              const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
              if (typeof data.screenWidth === "number") this.state.screenWidth = data.screenWidth;
              if (typeof data.screenHeight === "number") this.state.screenHeight = data.screenHeight;
              if (typeof data.lanIp === "string" && data.lanIp) {
                discoveredPhoneLanIp = data.lanIp;
              }
              chosenEndpoint = ep;
              ready = true;
              break;
            }
          } catch {
            // keep polling
          }
        }
        if (ready) break;
        await new Promise((r) => setTimeout(r, 450));
      }

      if (!ready) {
        this.stopRunnerProcesses();
        const reason = this.classifyRunOutput(earlyOutput) || "launch_failed";
        const structuredDetail = this.extractWifiRunnerErrorDetail(earlyOutput);
        this.state.phase = "blocked";
        this.state.connectingSince = null;
        this.state.blockedReason = reason;
        this.state.blockedDetail =
          structuredDetail ||
          earlyOutput.trim().split("\n").slice(-3).join(" · ").slice(0, 240) ||
          (viaWifi
            ? "纯 Wi-Fi 拉起真机驱动未响应，请确认手机与 Mac 在同一 Wi-Fi（若刚重启过手机请先插线一次）。"
            : "真机驱动未能响应，请确认数据线连接正常且已信任此电脑。");
        return { ok: false, drivable: false, message: this.state.blockedDetail };
      }

      if (runnerResolvedIp) {
        discoveredPhoneLanIp = runnerResolvedIp;
      }

      this.state.apiHost = chosenEndpoint.host;
      this.state.apiPort = chosenEndpoint.apiPort;
      this.state.mjpegHost = chosenEndpoint.host;
      this.state.mjpegPort = chosenEndpoint.mjpegPort;

      if (protocol === "wda") {
        await this.ensureWdaSession();
      } else if (protocol === "devicekit") {
        await this.refreshDeviceKitScreenSize();
      }

      this.state.phase = "connected";
      this.state.protocol = protocol;
      this.state.bundleId = launchBundleId;
      this.state.phoneLanIp = discoveredPhoneLanIp;
      this.state.connectingSince = null;
      this.state.progressMessage = "";
      this.state.blockedReason = null;
      this.state.blockedDetail = "";
      this.wdaLocked = false;
      this.foregroundPidZero = false;
      this.consecutiveHealthFailures = 0;
      this.wifiIconsServerActive = usingDisbotWifiTunnel;
      // Clear only transient offline cooldowns on connect; preserve confirmed-missing bundles so
      // reconnecting never re-queries icons that SpringBoard already confirmed don't exist!
      this.iconOfflineCooldown.clear();
      await this.verifyConnectedLiveness(true);
      if (this.foregroundPidZero) {
        // Light up an asleep display right on explicit connect so native 24 FPS /mjpeg is ready immediately!
        void this.maybeAutoWakeDisplay("do_connect", true);
      }

      if (discoveredPhoneLanIp) {
        saveLanSession({
          udid,
          lanIp: discoveredPhoneLanIp,
          token,
          protocol,
          bundleId: launchBundleId,
          updatedAt: Date.now(),
        });
      }

      // Non-blocking background pre-warm of uncached app icons once connected
      const cachedForPrewarm = this.readCachedApps(udid).apps;
      if (cachedForPrewarm.length > 0) {
        this.prewarmAppIcons(cachedForPrewarm);
      }

      return {
        ok: true,
        drivable: true,
        protocol,
        transport: found.transport,
        bundleId: launchBundleId,
        lanIp: discoveredPhoneLanIp,
        ...this.getOwnershipSnapshot(),
      };
    } catch (err) {
      this.stopRunnerProcesses();
      const msg = err instanceof Error ? err.message : String(err);
      this.state.phase = "blocked";
      this.state.owner = null;
      this.state.pausedOwner = null;
      this.state.humanTakeover = false;
      this.state.connectingSince = null;
      this.state.blockedReason = this.classifyRunOutput(msg) || "launch_failed";
      this.state.blockedDetail = msg;
      this.state.lastError = msg;
      return { ok: false, drivable: false, message: msg };
    }
  }

  /** Seamlessly switches HTTP & MJPEG to Phone's Wi-Fi LAN IP when USB cable is unplugged! */
  private async tryFailoverToPhoneLanIp(): Promise<void> {
    const ip = this.state.phoneLanIp;
    if (!ip) {
      this.state.phase = "standby";
      this.state.owner = null;
      this.state.pausedOwner = null;
      this.state.humanTakeover = false;
      return;
    }
    try {
      const headers: Record<string, string> =
        this.state.protocol === "disbot" && this.state.token
          ? { Authorization: `Bearer ${this.state.token}` }
          : {};
      const res = await fetch(`http://${ip}:${DEVICE_API_PORT}/status`, {
        headers,
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        this.state.apiHost = ip;
        this.state.apiPort = DEVICE_API_PORT;
        this.state.mjpegHost = ip;
        this.state.mjpegPort = DEVICE_MJPEG_PORT;
        this.state.transport = "wifi";
        this.stopMjpegUpstreamOnly();
        this.ensureMjpegUpstream();
        this.appendLog(`Seamlessly handed off to Phone Wi-Fi LAN IP (${ip}) after cable unplug!`);
        return;
      }
    } catch {
      // phone stopped or left Wi-Fi
    }
    this.state.phase = "standby";
    this.state.owner = null;
    this.state.pausedOwner = null;
    this.state.humanTakeover = false;
    this.teardownMjpegHub();
  }

  async release(): Promise<{ ok: boolean; released: boolean }> {
    this.stopRunnerProcesses();
    this.state.phase = "standby";
    this.state.owner = null;
    this.state.pausedOwner = null;
    this.state.humanTakeover = false;
    this.wdaLocked = false;
    this.consecutiveHealthFailures = 0;
    this.lastConnectedLivenessCheckAt = 0;
    this.state.protocol = null;
    this.state.wdaSessionId = null;
    this.state.apiHost = "127.0.0.1";
    this.state.apiPort = HOST_API_PORT;
    this.state.mjpegHost = "127.0.0.1";
    this.state.mjpegPort = HOST_MJPEG_PORT;
    this.state.connectingSince = null;
    this.state.progressMessage = "";
    this.state.blockedReason = null;
    this.state.blockedDetail = "";
    this.cachedProbe = null;
    return { ok: true, released: true };
  }

  private apiBaseUrl(): string {
    return `http://${this.state.apiHost}:${this.state.apiPort}`;
  }

  private async ensureWdaSession(): Promise<string> {
    if (this.state.wdaSessionId) return this.state.wdaSessionId;
    const base = this.apiBaseUrl();
    const res = await fetch(`${base}/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilities: { alwaysMatch: {}, firstMatch: [{}] } }),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      sessionId?: string;
      value?: { sessionId?: string };
    };
    const sid = data.sessionId || data.value?.sessionId || "";
    if (sid) {
      this.state.wdaSessionId = sid;
      try {
        const sizeRes = await fetch(`${base}/session/${sid}/window/size`, {
          signal: AbortSignal.timeout(3000),
        });
        if (sizeRes.ok) {
          const sz = (await sizeRes.json()) as { value?: { width?: number; height?: number } };
          if (sz.value?.width && sz.value?.height) {
            this.state.screenWidth = sz.value.width;
            this.state.screenHeight = sz.value.height;
          }
        }
      } catch {
        // default 390x844
      }
    }
    return sid;
  }

  private async deviceKitRpc(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<unknown> {
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }), "utf8");
    const { statusCode, text } = await new Promise<{ statusCode: number; text: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            hostname: this.state.apiHost,
            port: this.state.apiPort,
            path: "/rpc",
            method: "POST",
            agent: this.rpcHttpAgent,
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              "content-length": payload.length,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => {
              resolve({
                statusCode: res.statusCode ?? 500,
                text: Buffer.concat(chunks).toString("utf8"),
              });
            });
            res.on("error", reject);
          },
        );
        req.on("socket", (sock) => {
          sock.setNoDelay(true);
        });
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`DeviceKit ${method} timed out after ${timeoutMs}ms`));
        });
        req.on("error", reject);
        req.end(payload);
      },
    );

    const ok = statusCode >= 200 && statusCode < 300;
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!ok) throw new Error(`DeviceKit ${method} failed (${statusCode}): ${text.slice(0, 120)}`);
      return text;
    }
    if (!ok || parsed.error) {
      const errObj = parsed.error as { message?: string } | string | undefined;
      const errMsg = typeof errObj === "string" ? errObj : errObj?.message || `HTTP ${statusCode}`;
      throw new Error(`DeviceKit ${method}: ${errMsg}`);
    }
    return parsed.result ?? parsed;
  }

  private async refreshDeviceKitScreenSize(): Promise<void> {
    try {
      const info = (await this.deviceKitRpc("device.info", {}, 4000)) as Record<string, unknown>;
      const screen =
        (info.screenSize as Record<string, unknown>) ||
        (info.screen as Record<string, unknown>) ||
        info;
      const w = Number(screen.width ?? screen.screenWidth ?? screen.pointWidth ?? 0);
      const h = Number(screen.height ?? screen.screenHeight ?? screen.pointHeight ?? 0);
      if (w > 100 && h > 100) {
        this.state.screenWidth = w;
        this.state.screenHeight = h;
      }
    } catch {
      // default 390x844
    }
  }

  private extractBase64Image(val: unknown): string {
    if (typeof val === "string" && val.length > 64) {
      return val.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "").trim();
    }
    if (val && typeof val === "object") {
      const obj = val as Record<string, unknown>;
      for (const k of ["value", "result", "image", "screenshot", "data", "png", "jpeg"]) {
        if (k in obj) {
          const hit = this.extractBase64Image(obj[k]);
          if (hit) return hit;
        }
      }
    }
    return "";
  }

  private disbotHeaders(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.state.token) h.Authorization = `Bearer ${this.state.token}`;
    return h;
  }

  private isPrivacyHoldActive(): boolean {
    return this.state.holdPrivate && Date.now() < this.state.holdUntil;
  }

  async holdForHuman(secs: number, privateScreen = true): Promise<Record<string, unknown>> {
    const clamped = Math.max(0, Math.min(900, secs));
    this.state.holdUntil = clamped > 0 ? Date.now() + clamped * 1000 : 0;
    this.state.holdPrivate = clamped > 0 && privateScreen;
    if (this.state.phase === "connected" && this.state.protocol === "disbot") {
      await fetch(`${this.apiBaseUrl()}/hold`, {
        method: "POST",
        headers: { ...this.disbotHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ secs: clamped, private: privateScreen }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
    }
    return { ok: true, secs: clamped, private: this.state.holdPrivate };
  }

  async captureScreenshot(
    maxSide = 1080,
  ): Promise<{ buffer: Buffer; mimeType: string; redacted: boolean }> {
    if (this.state.phase !== "connected") {
      throw new Error("真机尚未连接，请先点击「连接手机」。");
    }
    if (this.isPrivacyHoldActive()) {
      throw new Error("当前处于隐私保护交还时段，截图已暂停。");
    }
    const base = this.apiBaseUrl();
    if (this.state.protocol === "disbot") {
      const res = await fetch(
        `${base}/screenshot?max_side=${Math.max(320, Math.min(1600, maxSide))}`,
        { headers: this.disbotHeaders(), signal: AbortSignal.timeout(12_000) },
      );
      if (!res.ok) throw new Error(`真机截图失败 (HTTP ${res.status})`);
      return {
        buffer: Buffer.from(await res.arrayBuffer()),
        mimeType: res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg",
        redacted: false,
      };
    }

    if (this.state.protocol === "devicekit") {
      const res = await this.deviceKitRpc(
        "device.screenshot",
        { format: "jpeg", quality: 78 },
        12_000,
      ).catch(() => this.deviceKitRpc("device.screenshot", { format: "png" }, 12_000));
      const b64 = this.extractBase64Image(res);
      if (!b64) throw new Error("真机返回空截图");
      const buf = Buffer.from(b64, "base64");
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
      return {
        buffer: buf,
        mimeType: isJpeg ? "image/jpeg" : "image/png",
        redacted: false,
      };
    }

    const res = await fetch(`${base}/screenshot`, {
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`真机截图失败 (HTTP ${res.status})`);
    const data = (await res.json()) as { value?: string };
    if (!data.value) throw new Error("真机返回空截图");
    return {
      buffer: Buffer.from(data.value, "base64"),
      mimeType: "image/png",
      redacted: false,
    };
  }

  private desiredMjpegTier(): "balanced" | "low" {
    for (const sub of this.mjpegSubscribers) {
      if (!sub.closed && sub.tier === "balanced") return "balanced";
    }
    return "low";
  }

  private buildMjpegUpstreamPath(tier: "balanced" | "low"): string {
    if (this.state.protocol === "disbot") {
      return `/mjpeg?mode=${encodeURIComponent(tier)}&token=${encodeURIComponent(this.state.token)}`;
    }
    if (this.state.protocol === "devicekit") {
      // CRITICAL: On 3x Retina (1206x2622), ANY scale < 100 forces devicekit-ios's MJPEGImageScaler
      // to CPU-decode 12.6MB RGBA + CGContext resample + CPU-reencode JPEG on @MainActor every frame,
      // throttling sustained output to ~12 FPS! Setting scale=100 completely bypasses @MainActor
      // CGContext scaling and uses testmanagerd's single-pass hardware JPEG encoder directly:
      //   balanced -> fps=24, quality=16, scale=100 (~24 FPS sustained, ~80 KB/frame vs 173.5 KB,
      //               full 3x Retina sharpness, plus ~9ms/frame @MainActor headroom for /rpc!)
      //   low      -> fps=12, quality=12, scale=100 (~12 FPS, zero @MainActor scaling CPU)
      return tier === "low"
        ? "/mjpeg?fps=12&quality=12&scale=100"
        : "/mjpeg?fps=24&quality=16&scale=100";
    }
    return "/";
  }

  private writeFrameToSubscriber(sub: MjpegSubscriber, jpegBuf: Buffer, mimeType = "image/jpeg", now = Date.now()): void {
    if (sub.closed || sub.res.destroyed || sub.res.writableEnded) {
      sub.cleanup();
      return;
    }
    // Zero-queue-lag policy: if the subscriber socket still has an undrained frame queued, drop
    // intermediate frames rather than accumulating multi-frame display lag!
    if (sub.waitingDrain || sub.res.writableLength > MAX_SUBSCRIBER_BACKLOG_BYTES) {
      return;
    }
    // Throttle low-mode subscribers (~12 FPS) when sharing a balanced 24 FPS upstream
    if (sub.tier === "low" && this.mjpegUpstreamTier === "balanced" && now - sub.lastSentAt < 72) {
      return;
    }

    try {
      if (!sub.openedBoundarySent) {
        sub.res.write(MJPEG_OPEN_BOUNDARY_BUF);
        sub.openedBoundarySent = true;
      }
      const partHeader = Buffer.from(
        `Content-Type: ${mimeType}\r\nContent-Length: ${jpegBuf.length}\r\n\r\n`,
        "ascii",
      );
      // Emit closing boundary in the SAME write so Blink/Chromium MultipartImageResourceParser
      // paints the frame immediately without waiting 42ms+ for the next frame's boundary!
      const packet = Buffer.concat([partHeader, jpegBuf, MJPEG_CLOSE_BOUNDARY_BUF]);
      sub.lastSentAt = now;
      const ok = sub.res.write(packet);
      if (!ok) {
        sub.waitingDrain = true;
      }
    } catch {
      sub.cleanup();
    }
  }

  private broadcastMjpegFrame(jpegBuf: Buffer, mimeType = "image/jpeg"): void {
    const now = Date.now();
    this.mjpegLatestJpeg = jpegBuf;
    this.mjpegLatestAt = now;
    this.mjpegLastFrameAt = now;
    if (this.isPrivacyHoldActive()) return;
    for (const sub of Array.from(this.mjpegSubscribers)) {
      this.writeFrameToSubscriber(sub, jpegBuf, mimeType, now);
    }
  }

  private clearMjpegUpstreamTimers(): void {
    if (this.mjpegReconnectTimer) {
      clearTimeout(this.mjpegReconnectTimer);
      this.mjpegReconnectTimer = null;
    }
    if (this.mjpegFirstFrameTimer) {
      clearTimeout(this.mjpegFirstFrameTimer);
      this.mjpegFirstFrameTimer = null;
    }
    if (this.mjpegWatchdogTimer) {
      clearInterval(this.mjpegWatchdogTimer);
      this.mjpegWatchdogTimer = null;
    }
  }

  private destroyMjpegUpstreamReqOnly(): void {
    if (this.mjpegFirstFrameTimer) {
      clearTimeout(this.mjpegFirstFrameTimer);
      this.mjpegFirstFrameTimer = null;
    }
    if (this.mjpegWatchdogTimer) {
      clearInterval(this.mjpegWatchdogTimer);
      this.mjpegWatchdogTimer = null;
    }
    if (this.mjpegUpstreamReq) {
      try {
        this.mjpegUpstreamReq.destroy();
      } catch {
        // ignore
      }
      this.mjpegUpstreamReq = null;
    }
  }

  private stopMjpegUpstreamOnly(): void {
    this.mjpegGeneration += 1;
    this.clearMjpegUpstreamTimers();
    this.destroyMjpegUpstreamReqOnly();
    this.mjpegUpstreamTier = null;
    this.mjpegFallbackActive = false;
  }

  private teardownMjpegHub(): void {
    if (this.mjpegIdleTimer) {
      clearTimeout(this.mjpegIdleTimer);
      this.mjpegIdleTimer = null;
    }
    this.stopMjpegUpstreamOnly();
    this.mjpegLatestJpeg = null;
    this.mjpegLatestAt = 0;
    this.mjpegLastFrameAt = 0;
    this.mjpegConsecutiveFailures = 0;
    for (const sub of Array.from(this.mjpegSubscribers)) {
      sub.closed = true;
      if (!sub.res.writableEnded && !sub.res.destroyed) {
        try {
          sub.res.end();
        } catch {
          // ignore
        }
      }
    }
    this.mjpegSubscribers.clear();
  }

  /**
   * Fast lightweight RPC JPEG capture for the self-healing MJPEG fallback pump.
   * Uses `device.screenshot { format: "jpeg", quality: 45 }` (~40ms on DeviceKit even when the
   * iPhone display is asleep and `/mjpeg` `DKScreenshot` returns 0-byte chunked EOF!).
   */
  private async captureFallbackStreamFrame(
    tier: "balanced" | "low",
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    if (this.state.protocol === "devicekit") {
      const quality = tier === "low" ? 36 : 45;
      const res = await this.deviceKitRpc(
        "device.screenshot",
        { format: "jpeg", quality },
        4500,
      );
      const b64 = this.extractBase64Image(res);
      if (!b64) throw new Error("Empty RPC fallback frame");
      const buf = Buffer.from(b64, "base64");
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
      return { buffer: buf, mimeType: isJpeg ? "image/jpeg" : "image/png" };
    }
    const shot = await this.captureScreenshot(tier === "low" ? 540 : 840);
    return { buffer: shot.buffer, mimeType: shot.mimeType };
  }

  private startSharedPollingFallback(gen: number): void {
    if (this.mjpegFallbackActive || gen !== this.mjpegGeneration) return;
    this.destroyMjpegUpstreamReqOnly();
    this.mjpegFallbackActive = true;
    let pollsSinceUpstreamRetry = 0;

    const pump = async () => {
      while (
        this.mjpegFallbackActive &&
        gen === this.mjpegGeneration &&
        this.state.phase === "connected" &&
        this.mjpegSubscribers.size > 0
      ) {
        const tier = this.desiredMjpegTier();
        const targetCadenceMs = tier === "low" ? 300 : 185;
        const t0 = Date.now();

        if (!this.isPrivacyHoldActive()) {
          try {
            const shot = await this.captureFallbackStreamFrame(tier);
            if (!this.mjpegFallbackActive || gen !== this.mjpegGeneration) return;
            this.broadcastMjpegFrame(shot.buffer, shot.mimeType);
          } catch {
            // Check liveness promptly if RPC screenshot also errors out
            void this.verifyConnectedLiveness(true);
            await new Promise((r) => setTimeout(r, 320));
          }
        }

        pollsSinceUpstreamRetry += 1;
        // Periodically refresh liveness & retry native 24 FPS /mjpeg every ~2.4s (even while pid === 0,
        // because once woken onto the lit iOS Lock Screen, native /mjpeg streams at 24 FPS!).
        if (pollsSinceUpstreamRetry >= 13) {
          pollsSinceUpstreamRetry = 0;
          await this.verifyConnectedLiveness(true);
          if (!this.mjpegFallbackActive || gen !== this.mjpegGeneration) return;
          if (this.state.phase !== "connected") return;
          this.mjpegFallbackActive = false;
          this.mjpegConsecutiveFailures = 0;
          this.ensureMjpegUpstream();
          return;
        }

        const elapsed = Date.now() - t0;
        const waitMs = Math.max(25, targetCadenceMs - elapsed);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    };
    void pump();
  }

  private scheduleMjpegUpstreamReconnect(delayMs = 220): void {
    if (this.state.phase !== "connected" || this.mjpegSubscribers.size === 0) return;
    if (this.mjpegReconnectTimer) return;
    this.mjpegReconnectTimer = setTimeout(() => {
      this.mjpegReconnectTimer = null;
      this.ensureMjpegUpstream();
    }, delayMs);
  }

  private ensureMjpegUpstream(): void {
    if (this.state.phase !== "connected" || this.mjpegSubscribers.size === 0) {
      return;
    }
    if (this.mjpegIdleTimer) {
      clearTimeout(this.mjpegIdleTimer);
      this.mjpegIdleTimer = null;
    }

    const desiredTier = this.desiredMjpegTier();
    if (this.mjpegFallbackActive) return;
    if (this.mjpegUpstreamReq && this.mjpegUpstreamTier === desiredTier) {
      return;
    }

    // Either no upstream is open yet, or tier changed (e.g. low <-> balanced): switch cleanly!
    this.stopMjpegUpstreamOnly();
    const gen = this.mjpegGeneration;
    this.mjpegUpstreamTier = desiredTier;

    let framesParsedInConn = 0;
    const connStartedAt = Date.now();
    this.mjpegLastFrameAt = connStartedAt;

    const upPath = this.buildMjpegUpstreamPath(desiredTier);
    const upReq = http.request(
      {
        hostname: this.state.mjpegHost,
        port: this.state.mjpegPort,
        path: upPath,
        method: "GET",
        agent: false,
        headers: this.state.protocol === "disbot" ? this.disbotHeaders() : {},
      },
      (upRes) => {
        if (gen !== this.mjpegGeneration) {
          upRes.destroy();
          return;
        }
        upRes.socket?.setNoDelay(true);
        const ct = String(upRes.headers["content-type"] || "");
        if ((upRes.statusCode ?? 502) >= 400 || !ct.toLowerCase().includes("multipart")) {
          upRes.resume();
          upReq.destroy();
          if (this.mjpegUpstreamReq === upReq) this.mjpegUpstreamReq = null;
          this.mjpegConsecutiveFailures += 1;
          this.startSharedPollingFallback(gen);
          return;
        }

        let rxBuf: Buffer = Buffer.alloc(0);
        const onParsedFrame = (jpeg: Buffer) => {
          framesParsedInConn += 1;
          if (framesParsedInConn === 1) {
            this.wdaLocked = false;
            this.mjpegConsecutiveFailures = 0;
            if (this.mjpegFirstFrameTimer) {
              clearTimeout(this.mjpegFirstFrameTimer);
              this.mjpegFirstFrameTimer = null;
            }
          }
          this.broadcastMjpegFrame(jpeg, "image/jpeg");
        };

        upRes.on("data", (chunk: Buffer) => {
          if (gen !== this.mjpegGeneration) return;
          rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
          if (rxBuf.length > MAX_MJPEG_PARSE_BUFFER) {
            rxBuf = Buffer.alloc(0);
            return;
          }

          while (rxBuf.length > 0) {
            // Strip inter-part CRLF whitespace
            let start = 0;
            while (start < rxBuf.length && (rxBuf[start] === 0x0d || rxBuf[start] === 0x0a)) {
              start += 1;
            }
            if (start > 0) {
              rxBuf = rxBuf.subarray(start);
            }
            if (rxBuf.length < 4) break;

            if (rxBuf[0] === 0x2d && rxBuf[1] === 0x2d) {
              const hdrEnd = rxBuf.indexOf(HEADER_END_SEQ);
              if (hdrEnd === -1) {
                if (rxBuf.length > 4096) {
                  // Malformed multipart header; resync to next JPEG SOI
                  const soi = rxBuf.indexOf(JPEG_SOI, 2);
                  rxBuf = soi >= 0 ? rxBuf.subarray(soi) : Buffer.alloc(0);
                  continue;
                }
                break;
              }

              const hdrText = rxBuf.subarray(0, hdrEnd).toString("latin1");
              const bodyStart = hdrEnd + 4;
              const lenMatch = CONTENT_LEN_RE.exec(hdrText);
              if (lenMatch?.[1]) {
                const contentLen = Number(lenMatch[1]);
                if (!Number.isFinite(contentLen) || contentLen <= 0 || contentLen > MAX_MJPEG_PARSE_BUFFER) {
                  rxBuf = rxBuf.subarray(bodyStart);
                  continue;
                }
                if (rxBuf.length < bodyStart + contentLen) {
                  break;
                }
                const jpeg = Buffer.from(rxBuf.subarray(bodyStart, bodyStart + contentLen));
                let nextIdx = bodyStart + contentLen;
                if (rxBuf[nextIdx] === 0x0d && rxBuf[nextIdx + 1] === 0x0a) {
                  nextIdx += 2;
                }
                rxBuf = nextIdx < rxBuf.length ? Buffer.from(rxBuf.subarray(nextIdx)) : Buffer.alloc(0);
                onParsedFrame(jpeg);
                continue;
              }

              // Multipart header without Content-Length: fall back to JPEG EOI marker
              const eoi = rxBuf.indexOf(JPEG_EOI, bodyStart + 2);
              if (eoi === -1) break;
              const jpeg = Buffer.from(rxBuf.subarray(bodyStart, eoi + 2));
              rxBuf = eoi + 2 < rxBuf.length ? Buffer.from(rxBuf.subarray(eoi + 2)) : Buffer.alloc(0);
              onParsedFrame(jpeg);
              continue;
            }

            // Resync to boundary or raw JPEG SOI
            const nextBoundary = rxBuf.indexOf("--");
            const soi = rxBuf.indexOf(JPEG_SOI);
            if (nextBoundary >= 0 && (soi === -1 || nextBoundary < soi)) {
              rxBuf = rxBuf.subarray(nextBoundary);
              continue;
            }
            if (soi >= 0) {
              if (soi > 0) rxBuf = rxBuf.subarray(soi);
              const eoi = rxBuf.indexOf(JPEG_EOI, 2);
              if (eoi === -1) break;
              const jpeg = Buffer.from(rxBuf.subarray(0, eoi + 2));
              rxBuf = eoi + 2 < rxBuf.length ? Buffer.from(rxBuf.subarray(eoi + 2)) : Buffer.alloc(0);
              onParsedFrame(jpeg);
              continue;
            }
            if (rxBuf.length > 64) {
              rxBuf = rxBuf.subarray(rxBuf.length - 4);
            }
            break;
          }
        });

        upRes.on("end", () => {
          if (gen !== this.mjpegGeneration) return;
          if (this.mjpegUpstreamReq === upReq) this.mjpegUpstreamReq = null;
          if (framesParsedInConn === 0) {
            // Upstream closed immediately after HTTP 200 headers with ZERO JPEG frames
            // (happens when iOS display framebuffer is asleep and DKScreenshot fails!).
            // Start RPC fallback as zero-hang safety net AND auto-wake the display (debounced 12s)
            // so native 24 FPS /mjpeg resumes automatically!
            this.wdaLocked = true;
            this.mjpegConsecutiveFailures += 1;
            void this.verifyConnectedLiveness(true);
            this.startSharedPollingFallback(gen);
            void this.maybeAutoWakeDisplay("mjpeg_zero_frame_eof");
            return;
          }
          this.scheduleMjpegUpstreamReconnect(150);
        });

        upRes.on("error", () => {
          if (gen !== this.mjpegGeneration) return;
          if (this.mjpegUpstreamReq === upReq) this.mjpegUpstreamReq = null;
          this.mjpegConsecutiveFailures += 1;
          if (framesParsedInConn === 0 || this.mjpegConsecutiveFailures >= 2) {
            this.startSharedPollingFallback(gen);
          } else {
            this.scheduleMjpegUpstreamReconnect(200);
          }
        });
      },
    );

    this.mjpegUpstreamReq = upReq;
    upReq.on("socket", (sock) => {
      sock.setNoDelay(true);
    });
    upReq.setTimeout(3500, () => {
      if (gen !== this.mjpegGeneration) return;
      upReq.destroy(new Error("MJPEG upstream connect timeout"));
    });
    upReq.on("error", () => {
      if (gen !== this.mjpegGeneration) return;
      if (this.mjpegUpstreamReq === upReq) this.mjpegUpstreamReq = null;
      this.mjpegConsecutiveFailures += 1;
      this.startSharedPollingFallback(gen);
    });

    // 1.8s First-Frame Watchdog: if upstream /mjpeg delivers 0 frames within 1.8s, switch to RPC fallback & auto-wake!
    this.mjpegFirstFrameTimer = setTimeout(() => {
      this.mjpegFirstFrameTimer = null;
      if (gen !== this.mjpegGeneration || this.mjpegFallbackActive) return;
      if (framesParsedInConn === 0 && this.mjpegSubscribers.size > 0 && !this.isPrivacyHoldActive()) {
        this.wdaLocked = true;
        this.mjpegConsecutiveFailures += 1;
        void this.verifyConnectedLiveness(true);
        this.startSharedPollingFallback(gen);
        void this.maybeAutoWakeDisplay("mjpeg_first_frame_timeout");
      }
    }, MJPEG_FIRST_FRAME_WATCHDOG_MS);
    this.mjpegFirstFrameTimer.unref?.();

    // 2.5s Mid-Stream Frame-Stall Watchdog: if >2.5s passes without a parsed JPEG frame, fail over to RPC fallback!
    this.mjpegWatchdogTimer = setInterval(() => {
      if (gen !== this.mjpegGeneration || this.mjpegFallbackActive) return;
      if (this.mjpegSubscribers.size === 0 || this.isPrivacyHoldActive()) return;
      if (Date.now() - this.mjpegLastFrameAt > MJPEG_STALL_WATCHDOG_MS) {
        this.mjpegConsecutiveFailures += 1;
        void this.verifyConnectedLiveness(true);
        this.startSharedPollingFallback(gen);
      }
    }, 800);
    this.mjpegWatchdogTimer.unref?.();

    upReq.end();
  }

  streamMjpeg(clientReq: IncomingMessage, clientRes: ServerResponse, mode = "balanced"): void {
    if (this.state.phase !== "connected") {
      clientRes.writeHead(503, { "content-type": "application/json; charset=utf-8" });
      clientRes.end(JSON.stringify({ error: "Phone not connected" }));
      return;
    }

    clientReq.socket?.setNoDelay(true);
    clientRes.socket?.setNoDelay(true);

    clientRes.writeHead(200, {
      "content-type": `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
      "cache-control": "no-store, no-cache, must-revalidate",
      pragma: "no-cache",
      expires: "0",
      connection: "close",
      "x-accel-buffering": "no",
    });
    clientRes.flushHeaders();

    const tier: "balanced" | "low" = mode === "low" ? "low" : "balanced";
    const sub: MjpegSubscriber = {
      req: clientReq,
      res: clientRes,
      tier,
      closed: false,
      waitingDrain: false,
      openedBoundarySent: false,
      lastSentAt: 0,
      cleanup: () => {
        if (sub.closed) return;
        sub.closed = true;
        this.mjpegSubscribers.delete(sub);
        if (this.mjpegSubscribers.size === 0) {
          if (!this.mjpegIdleTimer) {
            this.mjpegIdleTimer = setTimeout(() => {
              this.mjpegIdleTimer = null;
              if (this.mjpegSubscribers.size === 0) {
                this.stopMjpegUpstreamOnly();
              }
            }, MJPEG_IDLE_GRACE_MS);
            this.mjpegIdleTimer.unref?.();
          }
        } else {
          // Downgrade upstream tier if last balanced subscriber left and only low subscribers remain
          this.ensureMjpegUpstream();
        }
      },
    };

    clientRes.on("drain", () => {
      sub.waitingDrain = false;
    });
    clientReq.on("close", sub.cleanup);
    clientRes.on("close", sub.cleanup);
    clientRes.on("error", sub.cleanup);

    this.mjpegSubscribers.add(sub);

    // Paint cached frame immediately (<2ms TTFB!) when warm
    if (
      this.mjpegLatestJpeg &&
      Date.now() - this.mjpegLatestAt < 500 &&
      !this.isPrivacyHoldActive()
    ) {
      this.writeFrameToSubscriber(sub, this.mjpegLatestJpeg, "image/jpeg");
    }

    this.ensureMjpegUpstream();

    // If a viewer attaches while the display is asleep (or stuck in fallback with pid === 0),
    // automatically light up the iPhone screen (debounced 12s) so 24 FPS /mjpeg starts immediately.
    const nativeStreamFresh =
      !this.mjpegFallbackActive &&
      this.mjpegLatestAt > 0 &&
      Date.now() - this.mjpegLatestAt < 1000;
    if (this.wdaLocked || (this.foregroundPidZero && !nativeStreamFresh)) {
      void this.maybeAutoWakeDisplay("viewer_attach");
    }
  }

  async getElements(scope?: "app" | "full"): Promise<Record<string, unknown>> {
    if (this.state.phase !== "connected") {
      throw new Error("真机尚未连接，请先点击「连接手机」。");
    }
    if (this.isPrivacyHoldActive()) {
      throw new Error("当前处于隐私保护交还时段，界面读取已暂停。");
    }
    const base = this.apiBaseUrl();
    if (this.state.protocol === "disbot") {
      const qs = scope === "app" ? "?scope=app" : "";
      const res = await fetch(`${base}/elements${qs}`, {
        headers: this.disbotHeaders(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`读取界面元素失败 (HTTP ${res.status})`);
      return (await res.json()) as Record<string, unknown>;
    }

    if (this.state.protocol === "devicekit") {
      const raw = await this.deviceKitRpc("device.dump.ui", {}, 15_000);
      return {
        ok: true,
        screenWidth: this.state.screenWidth,
        screenHeight: this.state.screenHeight,
        raw,
        elements: Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.elements ?? [],
      };
    }

    const res = await fetch(`${base}/source?format=json`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`读取界面元素失败 (HTTP ${res.status})`);
    const raw = (await res.json()) as { value?: WdaTreeNode };
    const sw = Math.max(1, this.state.screenWidth);
    const sh = Math.max(1, this.state.screenHeight);
    const rows: Array<Record<string, unknown>> = [];

    const walk = (node: WdaTreeNode | undefined, depth: number) => {
      if (!node || rows.length >= 240 || depth > 14) return;
      const r = node.rect;
      const label = (node.label || node.name || "").trim();
      const val = (node.value || "").trim();
      const type = (node.type || "Other").replace(/^XCUIElementType/, "");
      const visible = node.isVisible !== "0" && node.isVisible !== false;
      const interesting =
        Boolean(label || val) ||
        ["Button", "TextField", "SecureTextField", "SearchField", "Switch", "TextView"].includes(
          type,
        );
      if (visible && interesting && r && (r.width ?? 0) > 1 && (r.height ?? 0) > 1) {
        const cx = Math.max(0, Math.min(1, ((r.x ?? 0) + (r.width ?? 0) / 2) / sw));
        const cy = Math.max(0, Math.min(1, ((r.y ?? 0) + (r.height ?? 0) / 2) / sh));
        const item: Record<string, unknown> = {
          type,
          depth,
          enabled: node.isEnabled !== "0" && node.isEnabled !== false,
          selected: node.isSelected === "1" || node.isSelected === true,
          nx: Math.round(cx * 10000) / 10000,
          ny: Math.round(cy * 10000) / 10000,
          rect: { x: r.x ?? 0, y: r.y ?? 0, w: r.width ?? 0, h: r.height ?? 0 },
        };
        if (label) item.label = label.slice(0, 160);
        if (val) item.value = val.slice(0, 160);
        rows.push(item);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walk(ch, depth + 1);
      }
    };
    walk(raw.value, 0);
    return { ok: true, screenWidth: sw, screenHeight: sh, count: rows.length, elements: rows };
  }

  private assertInputAllowed(actor: PhoneInputActor, action?: Record<string, unknown>): void {
    const isWakeShortcut =
      String(action?.type || "").toLowerCase() === "shortcut" &&
      String(action?.name || "").toLowerCase() === "wake";
    if (isWakeShortcut) {
      // Lighting up a sleeping/locked display is always permitted so the user can Face ID / unlock!
      return;
    }
    if (actor === "agent") {
      if (this.state.humanTakeover) {
        throw new PhoneOwnershipLockedError(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
      }
      return;
    }
    if (this.getControlOwner() === "agent") {
      throw new PhoneOwnershipLockedError(HUMAN_INPUT_LOCKED_BY_AGENT_MSG);
    }
  }

  async sendInput(
    action: Record<string, unknown>,
    actor: PhoneInputActor = "human",
  ): Promise<Record<string, unknown>> {
    const effectiveActor: PhoneInputActor =
      actor === "agent" || action.actor === "agent" ? "agent" : "human";
    this.assertInputAllowed(effectiveActor, action);
    if (this.state.phase !== "connected") {
      throw new Error("真机尚未连接，请先点击「连接手机」。");
    }
    const type = String(action.type || "").toLowerCase();
    // Coalesce rapid trackpad wheel ticks so scrolling never queues up or lags
    if (type === "scroll" && this.pendingScrollCount >= 1) {
      return { ok: true, coalesced: true };
    }
    if (type === "scroll") this.pendingScrollCount += 1;

    const run = async (): Promise<Record<string, unknown>> => {
      try {
        return await this.executeInputWithRetry(action);
      } finally {
        if (type === "scroll") {
          this.pendingScrollCount = Math.max(0, this.pendingScrollCount - 1);
        }
        // Brief settle gap so XCUITest clears its gesture lock cleanly before the next input
        if (["tap", "double_tap", "long_press", "swipe", "scroll", "back"].includes(type)) {
          await new Promise((r) => setTimeout(r, 32));
        }
      }
    };

    const next = this.inputChain.then(run, run);
    this.inputChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private mapDeviceKitKeyName(raw: string): string {
    if (raw === " ") return "space";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    const lowered = trimmed.toLowerCase();
    const keyMap: Record<string, string> = {
      enter: "return",
      return: "return",
      backspace: "backspace",
      delete: "backspace",
      forwarddelete: "forwarddelete",
      tab: "tab",
      escape: "escape",
      esc: "escape",
      space: "space",
      " ": "space",
      arrowup: "up",
      up: "up",
      arrowdown: "down",
      down: "down",
      arrowleft: "left",
      left: "left",
      arrowright: "right",
      right: "right",
      home: "home",
      end: "end",
      pageup: "pageup",
      pagedown: "pagedown",
      clear: "clear",
    };
    if (keyMap[lowered]) return keyMap[lowered];
    if (/^f([1-9]|1[0-2])$/.test(lowered)) return lowered;
    // Preserve original casing for single character keys (e.g. "A" vs "a")
    if (Array.from(trimmed).length === 1) return trimmed;
    return "";
  }

  private async executeInputWithRetry(
    action: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      return await this.executeInputOnce(action);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/only one gesture can be performed at a time/i.test(msg)) {
        await new Promise((r) => setTimeout(r, 180));
        return await this.executeInputOnce(action);
      }
      throw err;
    }
  }

  private async executeInputOnce(action: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.state.phase !== "connected") {
      throw new Error("真机尚未连接，请先点击「连接手机」。");
    }
    const baseRoot = this.apiBaseUrl();
    if (this.state.protocol === "disbot") {
      const res = await fetch(`${baseRoot}/input`, {
        method: "POST",
        headers: { ...this.disbotHeaders(), "content-type": "application/json" },
        body: JSON.stringify(action),
        signal: AbortSignal.timeout(20_000),
      });
      const parsed = (await res.json().catch(() => ({ ok: res.ok }))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(parsed.error || `HTTP ${res.status}`));
      return parsed;
    }

    if (this.state.protocol === "devicekit") {
      const sw = this.state.screenWidth;
      const sh = this.state.screenHeight;
      const type = String(action.type || "").toLowerCase();
      switch (type) {
        case "tap": {
          const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
          const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
          await this.deviceKitRpc("device.io.tap", { x, y });
          return { ok: true };
        }
        case "double_tap": {
          const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
          const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
          await this.deviceKitRpc("device.io.tap", { x, y });
          await new Promise((r) => setTimeout(r, 85));
          await this.deviceKitRpc("device.io.tap", { x, y });
          return { ok: true };
        }
        case "long_press": {
          const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
          const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
          const duration = Math.max(0.2, Math.min(5, Number(action.duration ?? 0.8)));
          await this.deviceKitRpc("device.io.longpress", { x, y, duration });
          return { ok: true };
        }
        case "swipe": {
          const x1 = Math.round(Math.max(0, Math.min(1, Number(action.x1 ?? 0.5))) * sw);
          const y1 = Math.round(Math.max(0, Math.min(1, Number(action.y1 ?? 0.7))) * sh);
          const x2 = Math.round(Math.max(0, Math.min(1, Number(action.x2 ?? 0.5))) * sw);
          const y2 = Math.round(Math.max(0, Math.min(1, Number(action.y2 ?? 0.3))) * sh);
          const duration = Math.max(0.06, Math.min(3, Number(action.duration ?? 0.2)));
          await this.deviceKitRpc("device.io.swipe", { x1, y1, x2, y2, duration });
          return { ok: true };
        }
        case "scroll": {
          const x = Math.max(0.05, Math.min(0.95, Number(action.x ?? 0.5)));
          const y = Math.max(0.12, Math.min(0.88, Number(action.y ?? 0.5)));
          const dist = Math.max(0.08, Math.min(0.58, Number(action.distance ?? 0.25)));
          const dir = String(action.direction ?? "up").toLowerCase();
          const duration = Math.max(0.08, Math.min(0.28, Number(action.duration ?? 0.14)));
          let dx = 0;
          let dy = 0;
          if (dir === "up") dy = -dist;
          else if (dir === "down") dy = dist;
          else if (dir === "left") dx = -dist;
          else if (dir === "right") dx = dist;
          await this.deviceKitRpc("device.io.swipe", {
            x1: Math.round(x * sw),
            y1: Math.round(y * sh),
            x2: Math.round(Math.max(0.03, Math.min(0.97, x + dx)) * sw),
            y2: Math.round(Math.max(0.06, Math.min(0.94, y + dy)) * sh),
            duration,
          });
          return { ok: true };
        }
        case "back": {
          // True iOS left-edge pop swipe: must start inside 0–4pt edge zone and sweep across
          await this.deviceKitRpc("device.io.swipe", {
            x1: 2,
            y1: Math.round(0.52 * sh),
            x2: Math.round(0.84 * sw),
            y2: Math.round(0.52 * sh),
            duration: 0.26,
          });
          return { ok: true };
        }
        case "shortcut": {
          const name = String(action.name || "").toLowerCase();
          if (name === "home" || name === "wake") {
            await this.deviceKitRpc("device.io.button", { button: "home" });
            if (name === "wake") {
              await new Promise((r) => setTimeout(r, 280));
              void this.verifyConnectedLiveness(true);
            }
          } else if (name === "lock") {
            await this.deviceKitRpc("device.io.button", { button: "lock" });
          } else if (name === "spotlight") {
            // Spotlight pull-down only works on SpringBoard; go Home first if inside an app
            try {
              const fg = (await this.deviceKitRpc("device.apps.foreground", {}, 5_000)) as {
                bundleId?: string;
              } | null;
              if (fg?.bundleId && fg.bundleId !== "com.apple.springboard") {
                await this.deviceKitRpc("device.io.button", { button: "home" });
                await new Promise((r) => setTimeout(r, 360));
              }
            } catch {
              // ignore and try direct pull-down
            }
            await this.deviceKitRpc("device.io.swipe", {
              x1: Math.round(0.5 * sw),
              y1: Math.round(0.34 * sh),
              x2: Math.round(0.5 * sw),
              y2: Math.round(0.72 * sh),
              duration: 0.22,
            });
          } else if (name === "volume_up") {
            await this.deviceKitRpc("device.io.button", { button: "volumeUp" });
          } else if (name === "volume_down") {
            await this.deviceKitRpc("device.io.button", { button: "volumeDown" });
          }
          return { ok: true };
        }
        case "keyboard": {
          await this.deviceKitRpc("device.io.tap", { x: Math.round(0.5 * sw), y: Math.round(0.2 * sh) });
          return { ok: true };
        }
        case "paste":
        case "text": {
          const txt = String(action.text || "");
          if (!txt) return { ok: true };
          const forceClipboard = Boolean(action.useClipboard) || (type === "paste" && txt.length > 160);
          if (forceClipboard) {
            try {
              await this.deviceKitRpc("device.clipboard.set", { text: txt });
              await this.deviceKitRpc("device.io.keys", {
                keys: [{ key: "v", modifiers: ["command"] }],
              });
              return { ok: true, method: "clipboard_paste" };
            } catch {
              await this.deviceKitRpc("device.io.text", { text: txt });
              return { ok: true, method: "type_fallback" };
            }
          }
          // Primary path: direct PointerEventPath Unicode synthesis (NEVER hangs 7-15s on
          // XCUITest app.typeText quiescence, ZERO app switching, ZERO Allow Paste alert)
          try {
            await this.deviceKitRpc("device.io.text", { text: txt });
            return { ok: true, method: "type" };
          } catch {
            // Fallback to clipboard + Cmd+V if XCUITest rejects a special glyph/emoji
            await this.deviceKitRpc("device.clipboard.set", { text: txt });
            await this.deviceKitRpc("device.io.keys", {
              keys: [{ key: "v", modifiers: ["command"] }],
            });
            return { ok: true, method: "clipboard_fallback" };
          }
        }
        case "keys": {
          const rawList = Array.isArray(action.keys) ? action.keys : [];
          const normalized = rawList
            .map((entry) => {
              if (!entry || typeof entry !== "object") return null;
              const rec = entry as Record<string, unknown>;
              const k = this.mapDeviceKitKeyName(String(rec.key || ""));
              if (!k) return null;
              const mods = Array.isArray(rec.modifiers)
                ? rec.modifiers.map((m) => String(m).toLowerCase()).filter(Boolean)
                : [];
              return { key: k, modifiers: mods };
            })
            .filter((x): x is { key: string; modifiers: string[] } => x !== null);
          if (normalized.length > 0) {
            await this.deviceKitRpc("device.io.keys", { keys: normalized }, 9_000);
          }
          return { ok: true };
        }
        case "key": {
          const mappedKey = this.mapDeviceKitKeyName(String(action.name || ""));
          const modifiers = Array.isArray(action.modifiers)
            ? action.modifiers.map((m) => String(m).toLowerCase()).filter(Boolean)
            : [];
          const repeat = Math.max(1, Math.min(24, Number(action.repeat ?? 1) || 1));
          if (!mappedKey) return { ok: true };
          // For plain control keys without modifiers, PointerEventPath text synthesis is far
          // faster and never triggers XCUITest's 7-15s quiescence block on app.typeText!
          if (modifiers.length === 0) {
            const directCharMap: Record<string, string> = {
              return: "\n",
              enter: "\n",
              backspace: "\u0008",
              delete: "\u0008",
              tab: "\t",
              space: " ",
            };
            const directChar = directCharMap[mappedKey];
            if (directChar) {
              await this.deviceKitRpc("device.io.text", { text: directChar.repeat(repeat) }, 9_000);
              return { ok: true, method: "text_ctrl" };
            }
          }
          const keys = Array.from({ length: repeat }, () => ({
            key: mappedKey,
            modifiers,
          }));
          await this.deviceKitRpc("device.io.keys", { keys }, 9_000);
          return { ok: true, method: "keys" };
        }
        case "clipboard_set": {
          const txt = String(action.text ?? "");
          await this.deviceKitRpc("device.clipboard.set", { text: txt });
          return { ok: true };
        }
        case "clipboard_get": {
          const res = (await this.deviceKitRpc("device.clipboard.get", {})) as Record<string, unknown> | null;
          return { ok: true, text: typeof res?.text === "string" ? res.text : "" };
        }
        case "launch_app": {
          const bundleId = String(action.bundle || "").trim();
          if (!bundleId) throw new Error("Missing bundle ID");
          await this.deviceKitRpc("device.apps.launch", { bundleId });
          return { ok: true };
        }
        default:
          throw new Error(`Unsupported action type: ${type}`);
      }
    }

    const sid = await this.ensureWdaSession();
    const base = sid ? `${baseRoot}/session/${sid}` : baseRoot;
    const sw = this.state.screenWidth;
    const sh = this.state.screenHeight;
    const type = String(action.type || "").toLowerCase();

    const wdaPost = async (urlPath: string, body: unknown) => {
      const r = await fetch(`${base}${urlPath}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        const txt = await r.text().catch(() => "");
        throw new Error(`WDA ${urlPath} failed (${r.status}): ${txt.slice(0, 120)}`);
      }
      return (await r.json().catch(() => ({ ok: true }))) as Record<string, unknown>;
    };

    const runTouchPointer = async (actions: Array<Record<string, unknown>>) =>
      wdaPost("/actions", {
        actions: [{ type: "pointer", id: "finger1", parameters: { pointerType: "touch" }, actions }],
      });

    switch (type) {
      case "tap": {
        const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
        const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
        await runTouchPointer([
          { type: "pointerMove", duration: 0, x, y },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: 30 },
          { type: "pointerUp", button: 0 },
        ]);
        return { ok: true };
      }
      case "double_tap": {
        const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
        const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
        await wdaPost("/wda/doubleTap", { x, y });
        return { ok: true };
      }
      case "long_press": {
        const x = Math.round(Math.max(0, Math.min(1, Number(action.x ?? 0.5))) * sw);
        const y = Math.round(Math.max(0, Math.min(1, Number(action.y ?? 0.5))) * sh);
        const dur = Math.max(0.2, Math.min(5, Number(action.duration ?? 0.8)));
        await wdaPost("/wda/touchAndHold", { x, y, duration: dur });
        return { ok: true };
      }
      case "swipe": {
        const x1 = Math.round(Math.max(0, Math.min(1, Number(action.x1 ?? 0.5))) * sw);
        const y1 = Math.round(Math.max(0, Math.min(1, Number(action.y1 ?? 0.7))) * sh);
        const x2 = Math.round(Math.max(0, Math.min(1, Number(action.x2 ?? 0.5))) * sw);
        const y2 = Math.round(Math.max(0, Math.min(1, Number(action.y2 ?? 0.3))) * sh);
        await runTouchPointer([
          { type: "pointerMove", duration: 0, x: x1, y: y1 },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", duration: 240, x: x2, y: y2 },
          { type: "pointerUp", button: 0 },
        ]);
        return { ok: true };
      }
      case "scroll": {
        const x = Math.max(0.05, Math.min(0.95, Number(action.x ?? 0.5)));
        const y = Math.max(0.1, Math.min(0.9, Number(action.y ?? 0.5)));
        const dist = Math.max(0.08, Math.min(0.6, Number(action.distance ?? 0.25)));
        const dir = String(action.direction ?? "up").toLowerCase();
        let dx = 0;
        let dy = 0;
        if (dir === "up") dy = -dist;
        else if (dir === "down") dy = dist;
        else if (dir === "left") dx = -dist;
        else if (dir === "right") dx = dist;
        await runTouchPointer([
          { type: "pointerMove", duration: 0, x: Math.round(x * sw), y: Math.round(y * sh) },
          { type: "pointerDown", button: 0 },
          {
            type: "pointerMove",
            duration: 220,
            x: Math.round(Math.max(0.02, Math.min(0.98, x + dx)) * sw),
            y: Math.round(Math.max(0.02, Math.min(0.98, y + dy)) * sh),
          },
          { type: "pointerUp", button: 0 },
        ]);
        return { ok: true };
      }
      case "back": {
        await runTouchPointer([
          { type: "pointerMove", duration: 0, x: 2, y: Math.round(0.52 * sh) },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", duration: 260, x: Math.round(0.84 * sw), y: Math.round(0.52 * sh) },
          { type: "pointerUp", button: 0 },
        ]);
        return { ok: true };
      }
      case "shortcut": {
        const name = String(action.name || "").toLowerCase();
        if (name === "home" || name === "wake") {
          await fetch(`${baseRoot}/wda/homescreen`, { method: "POST" });
          if (name === "wake") {
            this.lastConnectedLivenessCheckAt = 0;
          }
        } else if (name === "lock") {
          await fetch(`${baseRoot}/wda/lock`, { method: "POST" });
        } else if (name === "spotlight") {
          await runTouchPointer([
            { type: "pointerMove", duration: 0, x: Math.round(0.5 * sw), y: Math.round(0.3 * sh) },
            { type: "pointerDown", button: 0 },
            { type: "pointerMove", duration: 200, x: Math.round(0.5 * sw), y: Math.round(0.72 * sh) },
            { type: "pointerUp", button: 0 },
          ]);
        } else if (name === "volume_up") {
          await wdaPost("/wda/pressButton", { name: "volumeUp" });
        } else if (name === "volume_down") {
          await wdaPost("/wda/pressButton", { name: "volumeDown" });
        }
        return { ok: true };
      }
      case "keyboard": {
        await wdaPost("/wda/keyboard/dismiss", {}).catch(() => {});
        return { ok: true };
      }
      case "paste":
      case "text": {
        const txt = String(action.text || "");
        if (txt) await wdaPost("/wda/keys", { value: Array.from(txt) });
        return { ok: true };
      }
      case "key": {
        const name = String(action.name || "").toLowerCase();
        const repeat = Math.max(1, Math.min(24, Number(action.repeat ?? 1) || 1));
        if (name === "return" || name === "enter") {
          await wdaPost("/wda/keys", { value: Array.from({ length: repeat }, () => "\n") });
        } else if (name === "delete" || name === "backspace") {
          await wdaPost("/wda/keys", { value: Array.from({ length: repeat }, () => "\u0008") });
        } else if (name === "tab") {
          await wdaPost("/wda/keys", { value: ["\t"] });
        } else if (name === "space") {
          await wdaPost("/wda/keys", { value: [" "] });
        }
        return { ok: true };
      }
      case "launch_app": {
        const bundleId = String(action.bundle || "").trim();
        if (!bundleId) throw new Error("Missing bundle ID");
        await wdaPost("/wda/apps/launch", { bundleId });
        return { ok: true };
      }
      default:
        throw new Error(`Unsupported action type: ${type}`);
    }
  }

  async runBatchActions(
    steps: Array<Record<string, unknown>>,
    actor: PhoneInputActor = "agent",
  ): Promise<Record<string, unknown>> {
    this.assertInputAllowed(actor);
    if (this.state.phase !== "connected") {
      throw new Error("真机尚未连接，请先点击「连接手机」。");
    }
    if (this.state.protocol === "disbot") {
      const res = await fetch(`${this.apiBaseUrl()}/actions`, {
        method: "POST",
        headers: { ...this.disbotHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ steps }),
        signal: AbortSignal.timeout(30_000),
      });
      const parsed = (await res.json().catch(() => ({ ok: res.ok }))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(parsed.error || `HTTP ${res.status}`));
      return parsed;
    }

    const results: Array<Record<string, unknown>> = [];
    for (const step of steps.slice(0, 24)) {
      const pauseMs = Number(step.pause ?? 0);
      if (pauseMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(5000, pauseMs)));
        results.push({ ok: true, paused_ms: pauseMs });
      } else {
        const act = (step.action as Record<string, unknown>) || step;
        results.push(await this.sendInput(act, actor));
      }
    }
    return { ok: true, results };
  }

  private readCachedAppIcon(bundleId: string): PhoneAppIconData | null {
    try {
      const filePath = path.join(APP_ICONS_DIR, `${bundleId}.png`);
      if (!fs.existsSync(filePath)) return null;
      const buf = fs.readFileSync(filePath);
      const mimeType = detectImageMimeType(buf);
      if (!mimeType) return null;
      return { buffer: buf, mimeType };
    } catch {
      return null;
    }
  }

  private writeCachedAppIconAtomic(bundleId: string, buf: Buffer): PhoneAppIconData | null {
    const mimeType = detectImageMimeType(buf);
    if (!mimeType) return null;
    try {
      fs.mkdirSync(APP_ICONS_DIR, { recursive: true });
      const target = path.join(APP_ICONS_DIR, `${bundleId}.png`);
      const tmp = path.join(APP_ICONS_DIR, `.${bundleId}.${process.pid}.${Date.now()}.tmp`);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
      return { buffer: buf, mimeType };
    } catch {
      return { buffer: buf, mimeType };
    }
  }

  private async fetchItunesAppIconFallback(bundleId: string): Promise<PhoneAppIconData | null> {
    for (const country of ["cn", "us"]) {
      try {
        const lookupUrl = `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(bundleId)}&country=${country}`;
        const res = await fetch(lookupUrl, { signal: AbortSignal.timeout(2500) });
        if (!res.ok) continue;
        const json = (await res.json()) as {
          results?: Array<{ artworkUrl100?: string; artworkUrl60?: string }>;
        };
        const artUrl = json.results?.[0]?.artworkUrl100 || json.results?.[0]?.artworkUrl60;
        if (!artUrl) continue;
        const imgRes = await fetch(artUrl, { signal: AbortSignal.timeout(2500) });
        if (!imgRes.ok) continue;
        const buf = Buffer.from(await imgRes.arrayBuffer());
        const saved = this.writeCachedAppIconAtomic(bundleId, buf);
        if (saved) return saved;
      } catch {
        // try next storefront or fail silently
      }
    }
    return null;
  }

  private loadConfirmedMissingIcons(): Map<string, number> {
    if (this.iconConfirmedMissing) return this.iconConfirmedMissing;
    const map = new Map<string, number>();
    try {
      if (fs.existsSync(ICON_MISSING_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(ICON_MISSING_FILE, "utf8")) as Record<string, number>;
        const now = Date.now();
        for (const [k, exp] of Object.entries(parsed || {})) {
          if (typeof exp === "number" && exp > now) map.set(k, exp);
        }
      }
    } catch {
      // ignore corrupted cache
    }
    this.iconConfirmedMissing = map;
    return map;
  }

  private persistConfirmedMissingIcons(): void {
    if (!this.iconConfirmedMissing) return;
    try {
      fs.mkdirSync(APP_ICONS_DIR, { recursive: true });
      const now = Date.now();
      const obj: Record<string, number> = {};
      for (const [k, exp] of this.iconConfirmedMissing.entries()) {
        if (exp > now) obj[k] = exp;
      }
      const tmp = path.join(APP_ICONS_DIR, `.missing.${process.pid}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
      fs.renameSync(tmp, ICON_MISSING_FILE);
    } catch {
      // ignore
    }
  }

  private markIconConfirmedMissing(bundleId: string): void {
    const map = this.loadConfirmedMissingIcons();
    map.set(bundleId, Date.now() + ICON_CONFIRMED_MISSING_TTL_MS);
  }

  private isIconInCooldown(bundleId: string, now = Date.now()): boolean {
    if ((this.iconOfflineCooldown.get(bundleId) ?? 0) > now) return true;
    const confirmed = this.loadConfirmedMissingIcons();
    return (confirmed.get(bundleId) ?? 0) > now;
  }

  private async runOnDeviceIconBatch(
    bundles: string[],
  ): Promise<{ reachable: boolean; fetched: Set<string> }> {
    const bound = this.state.device || readExplicitlyBoundPhone();
    if (!bound?.udid || bundles.length === 0) {
      return { reachable: false, fetched: new Set() };
    }

    fs.mkdirSync(APP_ICONS_DIR, { recursive: true });

    // If a connect() is actively in flight, wait briefly for it to finish so we NEVER spawn a
    // competing Wi-Fi `:62078` lockdownd connection that would evict disbot_wifi_runner's heartbeat!
    if (this.connectInFlight) {
      await Promise.race([
        this.connectInFlight.catch(() => null),
        new Promise((r) => setTimeout(r, 8000)),
      ]);
    }

    // Fast, zero-contention path while disbot_wifi_runner.py is live: query SpringBoard over the
    // EXISTING UserspaceRsdTunnel (`127.0.0.1:18101/icons`) — ZERO extra `:62078` lockdownd sessions!
    if (this.state.phase === "connected" && this.wifiIconsServerActive) {
      try {
        const timeoutMs = Math.min(45_000, Math.max(10_000, bundles.length * 400 + 4000));
        const res = await fetch(`http://127.0.0.1:${HOST_ICONS_PORT}/icons`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ outDir: APP_ICONS_DIR, bundles }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const parsed = (await res.json()) as {
            ok?: boolean;
            fetched?: string[];
            cached?: string[];
          };
          const fetched = new Set<string>([...(parsed.fetched ?? []), ...(parsed.cached ?? [])]);
          return { reachable: Boolean(parsed.ok), fetched };
        }
      } catch {
        // NEVER fall back to spawning a competing `:62078` lockdownd session while Wi-Fi runner is active!
        return { reachable: false, fetched: new Set() };
      }
      return { reachable: false, fetched: new Set() };
    }

    // Never spawn a separate Wi-Fi `:62078` process while a Wi-Fi runner session is connected or connecting!
    if (
      (this.state.phase === "connected" || this.state.phase === "connecting") &&
      this.state.transport === "wifi"
    ) {
      return { reachable: false, fetched: new Set() };
    }

    const pyBin = getWifiPythonBinPath();
    const scriptPath = getWifiIconsScriptPath();
    if (!pyBin || !scriptPath) {
      return { reachable: false, fetched: new Set() };
    }

    const knownWifiIp =
      this.state.phoneLanIp ||
      this.cachedBonjourIp?.ip ||
      readSavedLanSession(bound.udid)?.lanIp ||
      "auto";

    const args = [
      scriptPath,
      "--udid",
      bound.udid,
      "--out-dir",
      APP_ICONS_DIR,
      "--wifi-ip",
      knownWifiIp || "auto",
    ];
    if (this.state.transport === "usb") {
      args.push("--usb-first");
    }
    args.push("--bundles", ...bundles);

    try {
      const timeoutMs = Math.min(45_000, Math.max(12_000, bundles.length * 450 + 6000));
      const { stdout } = await execFileAsync(pyBin, args, {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: process.env,
      });
      const lastLine = stdout.trim().split("\n").pop() || "";
      const parsed = JSON.parse(lastLine) as {
        ok?: boolean;
        fetched?: string[];
        cached?: string[];
        wifiIp?: string | null;
      };
      if (typeof parsed.wifiIp === "string" && parsed.wifiIp) {
        this.cachedBonjourIp = { ts: Date.now(), ip: parsed.wifiIp };
        if (!this.state.phoneLanIp) this.state.phoneLanIp = parsed.wifiIp;
      }
      const fetched = new Set<string>([...(parsed.fetched ?? []), ...(parsed.cached ?? [])]);
      return { reachable: Boolean(parsed.ok), fetched };
    } catch {
      return { reachable: false, fetched: new Set() };
    }
  }

  private resolveIconWaiters(bundleId: string, icon: PhoneAppIconData | null): void {
    const waiters = this.iconResolvers.get(bundleId);
    this.iconResolvers.delete(bundleId);
    this.iconInFlight.delete(bundleId);
    if (waiters) {
      for (const fn of waiters) fn(icon);
    }
  }

  private scheduleAppIconBatchDrain(immediate = false): void {
    if (this.iconWorkerRunning) return;
    if (immediate) {
      if (this.iconBatchTimer) {
        clearTimeout(this.iconBatchTimer);
        this.iconBatchTimer = null;
      }
      void this.drainAppIconQueue();
      return;
    }
    if (this.iconBatchTimer) return;
    this.iconBatchTimer = setTimeout(() => {
      this.iconBatchTimer = null;
      void this.drainAppIconQueue();
    }, ICON_BATCH_DEBOUNCE_MS);
    this.iconBatchTimer.unref?.();
  }

  private async drainAppIconQueue(): Promise<void> {
    if (this.iconWorkerRunning) return;
    this.iconWorkerRunning = true;
    try {
      while (this.iconPriorityQueue.size > 0 || this.iconPrewarmQueue.size > 0) {
        const isPriority = this.iconPriorityQueue.size > 0;
        const sourceQueue = isPriority ? this.iconPriorityQueue : this.iconPrewarmQueue;
        const limit = isPriority ? ICON_BATCH_MAX_SIZE : ICON_PREWARM_BATCH_SIZE;
        const batch: string[] = [];
        for (const b of sourceQueue) {
          sourceQueue.delete(b);
          if (isPriority) this.iconPrewarmQueue.delete(b);
          batch.push(b);
          if (batch.length >= limit) break;
        }
        if (batch.length === 0) break;

        // Re-check disk cache first so already-cached bundles resolve in <1ms
        const uncached: string[] = [];
        for (const b of batch) {
          const hit = this.readCachedAppIcon(b);
          if (hit) {
            this.iconOfflineCooldown.delete(b);
            this.loadConfirmedMissingIcons().delete(b);
            this.resolveIconWaiters(b, hit);
          } else {
            uncached.push(b);
          }
        }
        if (uncached.length === 0) continue;

        const { reachable } = await this.runOnDeviceIconBatch(uncached);

        const stillMissing: string[] = [];
        for (const b of uncached) {
          const hit = this.readCachedAppIcon(b);
          if (hit) {
            this.iconOfflineCooldown.delete(b);
            this.loadConfirmedMissingIcons().delete(b);
            this.resolveIconWaiters(b, hit);
          } else {
            stillMissing.push(b);
          }
        }

        let confirmedMissingChanged = false;
        // Secondary offline fallback: iTunes Lookup (only for active HTTP requests, or if device unreachable)
        if (stillMissing.length > 0 && isPriority && !reachable) {
          const concurrency = 4;
          let cursor = 0;
          const runWorker = async () => {
            while (cursor < stillMissing.length) {
              const idx = cursor;
              cursor += 1;
              const b = stillMissing[idx]!;
              const icon = b.startsWith("com.apple.")
                ? null
                : await this.fetchItunesAppIconFallback(b);
              if (icon) {
                this.iconOfflineCooldown.delete(b);
                this.resolveIconWaiters(b, icon);
              } else {
                this.iconOfflineCooldown.set(b, Date.now() + ICON_OFFLINE_COOLDOWN_MS);
                this.resolveIconWaiters(b, null);
              }
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(concurrency, stillMissing.length) }, () => runWorker()),
          );
        } else if (stillMissing.length > 0) {
          if (isPriority) {
            const nonApple = stillMissing.filter((b) => !b.startsWith("com.apple."));
            const appleOnly = stillMissing.filter((b) => b.startsWith("com.apple."));
            for (const b of appleOnly) {
              this.markIconConfirmedMissing(b);
              confirmedMissingChanged = true;
              this.resolveIconWaiters(b, null);
            }
            const concurrency = 4;
            let cursor = 0;
            const runWorker = async () => {
              while (cursor < nonApple.length) {
                const idx = cursor;
                cursor += 1;
                const b = nonApple[idx]!;
                const icon = await this.fetchItunesAppIconFallback(b);
                if (icon) {
                  this.iconOfflineCooldown.delete(b);
                  this.resolveIconWaiters(b, icon);
                } else {
                  this.markIconConfirmedMissing(b);
                  confirmedMissingChanged = true;
                  this.resolveIconWaiters(b, null);
                }
              }
            };
            await Promise.all(
              Array.from({ length: Math.min(concurrency, nonApple.length) }, () => runWorker()),
            );
          } else {
            if (!reachable) {
              this.iconPrewarmQueue.clear();
            } else {
              for (const b of stillMissing) {
                this.markIconConfirmedMissing(b);
                confirmedMissingChanged = true;
              }
            }
          }
        }
        if (confirmedMissingChanged) {
          this.persistConfirmedMissingIcons();
        }
      }
    } finally {
      this.iconWorkerRunning = false;
      if (this.iconPriorityQueue.size > 0 || this.iconPrewarmQueue.size > 0) {
        this.scheduleAppIconBatchDrain(this.iconPriorityQueue.size >= ICON_BATCH_MAX_SIZE);
      }
    }
  }

  /**
   * Non-blocking background pre-warm of uncached USER-FACING app icons into `~/.pilot/phone-runner/app-icons/`.
   * Strictly excludes ~150 hidden internal `system: true` ViewServices / WidgetRenderers so pre-warm
   * only fetches real sidebar apps and stays silent once cached!
   */
  prewarmAppIcons(apps: PhoneAppItem[]): void {
    const bound = this.state.device || readExplicitlyBoundPhone();
    if (!bound?.udid) return;
    const live = this.cachedProbe?.data;
    const reachable =
      this.state.phase === "connected" ||
      Boolean(live?.usb.matchedBound || live?.wifi.discovered);
    if (!reachable) return;

    const now = Date.now();
    // Filter strictly to user-installed apps + user-facing Apple system apps shown in the sidebar
    const visibleApps = apps.filter((app) => {
      if (app.bundle.includes("xctrunner") || app.bundle.includes("WebDriverAgent")) return false;
      if (app.system && !PREWARM_SYSTEM_BUNDLES.has(app.bundle)) return false;
      return true;
    });
    const ordered = visibleApps.sort((a, b) => Number(a.system) - Number(b.system));
    let added = 0;
    for (const app of ordered) {
      const b = sanitizePhoneAppBundleId(app.bundle);
      if (!b) continue;
      if (this.readCachedAppIcon(b)) continue;
      if (this.isIconInCooldown(b, now)) continue;
      if (this.iconPriorityQueue.has(b) || this.iconPrewarmQueue.has(b)) continue;
      this.iconPrewarmQueue.add(b);
      added += 1;
    }
    if (added > 0) {
      this.scheduleAppIconBatchDrain(false);
    }
  }

  /**
   * Returns a native iOS app icon PNG/JPEG from persistent disk cache (`<1ms`),
   * or coalesces concurrent misses into a single SpringBoard batch extraction (with iTunes fallback).
   */
  async getAppIcon(rawBundleId: string): Promise<PhoneAppIconData | null> {
    const bundleId = sanitizePhoneAppBundleId(rawBundleId);
    if (!bundleId) return null;

    const diskHit = this.readCachedAppIcon(bundleId);
    if (diskHit) return diskHit;

    if (this.isIconInCooldown(bundleId)) {
      return null;
    }

    const existing = this.iconInFlight.get(bundleId);
    if (existing) return existing;

    const promise = new Promise<PhoneAppIconData | null>((resolve) => {
      const list = this.iconResolvers.get(bundleId);
      if (list) list.push(resolve);
      else this.iconResolvers.set(bundleId, [resolve]);
    });
    this.iconInFlight.set(bundleId, promise);
    this.iconPriorityQueue.add(bundleId);
    this.scheduleAppIconBatchDrain(this.iconPriorityQueue.size >= ICON_BATCH_MAX_SIZE);
    return promise;
  }

  async listApps(refresh = false): Promise<{
    apps: PhoneAppItem[];
    source: "live" | "cache";
    device?: string;
  }> {
    const bound = this.state.device || readExplicitlyBoundPhone();
    const cached = this.readCachedApps(bound?.udid);
    if (!refresh && cached.apps.length > 0) {
      this.prewarmAppIcons(cached.apps);
      return { apps: cached.apps, source: "cache", device: cached.device || bound?.name };
    }
    if (bound?.udid && this.state.phase === "connected") {
      try {
        const viaWifi = this.state.transport === "wifi";
        const live = await this.queryInstalledApps(bound.udid, true, viaWifi);
        this.saveAppsCache(bound.udid, bound.name, live);
        this.prewarmAppIcons(live);
        return { apps: live, source: "live", device: bound.name };
      } catch {
        // fall through to cache
      }
    }
    if (cached.apps.length > 0) {
      this.prewarmAppIcons(cached.apps);
    }
    return { apps: cached.apps, source: "cache", device: cached.device || bound?.name };
  }

  /**
   * Read-only status + live 4-step stepper snapshot — NEVER wakes a parked phone!
   * Distinguishes all 7 exact states cleanly with ONE concrete next action.
   */
  async getStatusSnapshot(): Promise<{
    assets: ZeroXcodeAssetsStatus;
    device: PhoneDeviceInfo | null;
    status: PhoneStatusPayload;
    diagnostics: PhoneConnectionDiagnostics;
  }> {
    const assets = getZeroXcodeAssetsStatus();
    if (this.state.phase === "connected") {
      await this.verifyConnectedLiveness(false);
    }
    const device = this.state.device || readExplicitlyBoundPhone();
    const liveProbe = await this.getLiveProbe();
    const deviceName = device?.name || "真机";
    const privateSecs = this.isPrivacyHoldActive()
      ? Math.max(0, Math.ceil((this.state.holdUntil - Date.now()) / 1000))
      : 0;
    const elapsedSecs = this.state.connectingSince
      ? Math.max(0, Math.round((Date.now() - this.state.connectingSince) / 1000))
      : 0;

    // Auto-clear stale "not_found" / "vpn_blocked" / "reboot_needs_usb" if user just plugged in USB or phone just appeared on Wi-Fi!
    const deviceLiveReachable = liveProbe.usb.matchedBound || liveProbe.wifi.discovered;
    const effectivePhase =
      this.state.phase === "blocked" &&
      (this.state.blockedReason === "not_found" ||
        this.state.blockedReason === "vpn_blocked" ||
        (this.state.blockedReason === "reboot_needs_usb" && liveProbe.usb.matchedBound)) &&
      deviceLiveReachable
        ? "standby"
        : this.state.phase;

    const ownership = this.getOwnershipSnapshot();
    const isConnected = effectivePhase === "connected";
    // wda_locked is ONLY true briefly while an asleep display is waking up — NEVER on a lit Lock Screen!
    const isDisplayAsleep = isConnected && this.wdaLocked;

    const status: PhoneStatusPayload = {
      ok: assets.ready,
      backend: "disbot-native-zero-xcode",
      udid: device?.udid,
      owner: isConnected ? ownership.owner : null,
      control_owner: isConnected ? ownership.control_owner : "human",
      human_takeover: isConnected ? ownership.human_takeover : false,
      paused_owner: isConnected ? ownership.paused_owner : null,
      drivable: isConnected,
      wda_locked: isConnected ? isDisplayAsleep : null,
      screen_state: isConnected ? (isDisplayAsleep ? "asleep" : "awake") : undefined,
      mode: effectivePhase === "connected" ? "agent" : "human",
      device_state:
        effectivePhase === "connected"
          ? "ready"
          : effectivePhase === "blocked"
            ? "blocked"
            : effectivePhase === "connecting"
              ? "connecting"
              : "standby",
      released: effectivePhase === "standby",
      reconnecting: effectivePhase === "connecting",
      setup_blocked_on: effectivePhase === "blocked" ? this.state.blockedReason || undefined : undefined,
      setup_message: this.state.progressMessage || this.state.blockedDetail || undefined,
      transport:
        effectivePhase === "connected"
          ? this.state.transport || "wifi"
          : liveProbe.usb.matchedBound
            ? "usb"
            : "wifi",
      screen_private_secs: privateSecs,
      capture_redacted: privateSecs > 0,
      screen_width: this.state.screenWidth > 0 ? this.state.screenWidth : undefined,
      screen_height: this.state.screenHeight > 0 ? this.state.screenHeight : undefined,
      version: "disbot-runner-1.1",
      device: device || undefined,
      wda_build:
        effectivePhase === "connecting"
          ? { state: "starting", phase: this.state.connectingStage, age_secs: elapsedSecs }
          : undefined,
    };

    // Build real 4-step live stepper (no fake static guesses!)
    const discoverDone = effectivePhase === "connected" || deviceLiveReachable;
    const discoverDetail =
      effectivePhase === "connected"
        ? this.state.transport === "usb"
          ? `已通过 USB 连接${this.state.phoneLanIp ? `（Wi-Fi ${this.state.phoneLanIp} 就绪，可拔线）` : ""}`
          : `已通过 Wi-Fi 无线连接${this.state.phoneLanIp ? ` (${this.state.phoneLanIp})` : ""}`
        : liveProbe.usb.matchedBound
          ? "已实时检测到 USB 数据线直连（点连接后可拔线走 Wi-Fi）"
          : liveProbe.wifi.discovered
            ? liveProbe.wifi.via === "lan_runner"
              ? `已在局域网发现活动真机通道 (${liveProbe.wifi.ip})`
              : "已在当前 Wi-Fi 局域网实时发现手机"
            : liveProbe.usb.attached
              ? `检测到另一台 USB 设备「${liveProbe.usb.deviceName}」，与当前绑定手机不同`
              : liveProbe.vpnOrProxy.detected
                ? liveProbe.vpnOrProxy.detail || "本机 VPN/TUN 网卡可能阻断了局域网发现"
                : "USB 未插线 · 当前局域网未收到手机在线信号";

    const signingDetail = liveProbe.signing.expired
      ? "7 天免费签名已到期，需要刷新描述文件"
      : liveProbe.signing.profileMatched
        ? liveProbe.signing.hoursLeft !== null
          ? `免 Xcode 签名就绪（剩余约 ${Math.max(1, Math.ceil(liveProbe.signing.hoursLeft / 24))} 天）`
          : "免 Xcode 签名就绪"
        : "将直接复用手机端已签名驱动（无需 Xcode）";

    const stageRankMap: Record<ActiveSessionState["connectingStage"], number> = {
      discover: 0,
      trust: 1,
      signing: 2,
      channel: 3,
    };
    const stageRank = stageRankMap[this.state.connectingStage] ?? 0;
    const isTrustBlocked =
      effectivePhase === "blocked" &&
      (this.state.blockedReason === "locked" ||
        this.state.blockedReason === "trust" ||
        this.state.blockedReason === "developer_mode");
    const isSigningBlocked =
      (effectivePhase === "blocked" &&
        (this.state.blockedReason === "signing_expired" ||
          this.state.blockedReason === "untrusted_cert" ||
          this.state.blockedReason === "needs_provisioning")) ||
      liveProbe.signing.expired;
    const isChannelBlocked =
      effectivePhase === "blocked" &&
      (this.state.blockedReason === "reboot_needs_usb" ||
        this.state.blockedReason === "launch_failed");

    const trustDone =
      effectivePhase === "connected" ||
      (!isTrustBlocked &&
        (effectivePhase === "connecting" || effectivePhase === "blocked") &&
        stageRank >= 2);
    const signingDone =
      effectivePhase === "connected" ||
      (!isSigningBlocked &&
        (effectivePhase === "connecting" || effectivePhase === "blocked") &&
        stageRank >= 3);

    const steps: PhoneFlowStep[] = [
      {
        id: "discover",
        label: "发现手机",
        status:
          effectivePhase === "connected" || discoverDone
            ? "done"
            : effectivePhase === "connecting" && this.state.connectingStage === "discover"
              ? "active"
              : effectivePhase === "blocked" &&
                  (this.state.blockedReason === "not_found" ||
                    this.state.blockedReason === "vpn_blocked")
                ? "blocked"
                : "active",
        detail: discoverDetail,
      },
      {
        id: "trust",
        label: "信任与开发者模式",
        status: trustDone
          ? "done"
          : effectivePhase === "connecting" && this.state.connectingStage === "trust"
            ? "active"
            : isTrustBlocked
              ? "blocked"
              : "pending",
        detail:
          effectivePhase === "blocked" && this.state.blockedReason === "locked"
            ? "检测到手机锁屏，请解锁并保持亮屏"
            : effectivePhase === "blocked" && this.state.blockedReason === "developer_mode"
              ? "手机未开启「开发者模式」"
              : effectivePhase === "blocked" && this.state.blockedReason === "trust"
                ? "请在手机弹窗点「信任此电脑」"
                : trustDone
                  ? "已通过信任与开发者模式校验"
                  : "发现手机后自动校验",
      },
      {
        id: "signing",
        label: "免 Xcode 签名与驱动",
        status: signingDone
          ? "done"
          : effectivePhase === "connecting" && this.state.connectingStage === "signing"
            ? "active"
            : isSigningBlocked
              ? "blocked"
              : "pending",
        detail:
          effectivePhase === "blocked" && this.state.blockedReason === "untrusted_cert"
            ? "需在手机「设置 → 通用 → VPN 与设备管理」点信任"
            : signingDetail,
      },
      {
        id: "channel",
        label: "建立实时画面与操控",
        status:
          effectivePhase === "connected"
            ? "done"
            : effectivePhase === "connecting" && this.state.connectingStage === "channel"
              ? "active"
              : isChannelBlocked
                ? "blocked"
                : "pending",
        detail:
          effectivePhase === "connected"
            ? `${this.state.transport === "usb" ? "USB" : "Wi-Fi 无线"} 实时在线 · 免 Xcode`
            : effectivePhase === "blocked" && this.state.blockedReason === "reboot_needs_usb"
              ? "检测到手机重启后开发者镜像失效，插一次线 3 秒恢复"
              : effectivePhase === "blocked" && this.state.blockedReason === "launch_failed"
                ? this.state.blockedDetail || "真机驱动启动失败"
                : effectivePhase === "connecting" && this.state.connectingStage === "channel"
                  ? this.state.progressMessage || "正在拉起真机驱动…"
                  : "就绪后直接进入实时真机画面",
      },
    ];

    const checks: PhoneDiagnosticCheck[] = [
      {
        label: "USB / Wi-Fi 探测",
        status: discoverDone ? "ok" : liveProbe.vpnOrProxy.detected ? "error" : "warn",
        detail: discoverDetail,
      },
      {
        label: "Mac 网络环境",
        status: !liveProbe.macWifi.online
          ? "error"
          : liveProbe.vpnOrProxy.detected
            ? "error"
            : "ok",
        detail: !liveProbe.macWifi.online
          ? "Mac 未连接局域网"
          : liveProbe.vpnOrProxy.detected
            ? liveProbe.vpnOrProxy.detail || "检测到代理/VPN TUN"
            : `局域网在线 (${liveProbe.macWifi.lanIp}) · 无阻断代理`,
      },
      {
        label: "免 Xcode 引擎",
        status: assets.ready ? "ok" : "error",
        detail: assets.ready
          ? assets.wifiTunnelReady
            ? "USB + 纯 Wi-Fi 隧道与预编译 Runner 均已就绪"
            : "USB 隧道与预编译 Runner 已就绪"
          : "内置引擎缺失",
      },
    ];

    let diagnostics: PhoneConnectionDiagnostics;

    if (!assets.ready) {
      diagnostics = {
        phase: "offline",
        title: "Disbot 内置引擎未就绪",
        summary: "缺少内置传输组件或预编译 Runner，请重新构建 Disbot。",
        primaryActionLabel: "重新检测",
        canAutoConnect: false,
        steps,
        liveProbe,
        checks,
      };
    } else if (effectivePhase === "connected") {
      diagnostics = {
        phase: "connected",
        title: isDisplayAsleep ? `${deviceName} 已在线（正在点亮屏幕）` : `${deviceName} 已在线`,
        summary: isDisplayAsleep
          ? "Wi-Fi 通道实时在线，正在自动远程点亮手机屏幕并恢复实时画面。"
          : this.state.transport === "usb" && this.state.phoneLanIp
            ? `已连接，且已开启无线续连（${this.state.phoneLanIp}），现在可以直接拔掉数据线。`
            : "实时画面与 Agent 操控通道均已就绪。",
        primaryActionLabel: "交还手机",
        canAutoConnect: false,
        steps,
        liveProbe,
        checks,
      };
    } else if (effectivePhase === "connecting") {
      diagnostics = {
        phase: "connecting",
        title: `正在连接「${deviceName}」…`,
        summary: `${this.state.progressMessage || "正在建立连接…"}${elapsedSecs > 0 ? `（${elapsedSecs}s）` : ""}`,
        primaryActionLabel: "连接中…",
        canAutoConnect: false,
        steps,
        liveProbe,
        checks,
      };
    } else if (effectivePhase === "blocked") {
      switch (this.state.blockedReason) {
        case "vpn_blocked":
          diagnostics = {
            phase: "blocked",
            blockedCode: "vpn_blocked",
            title: "本机代理 / VPN 阻断了局域网发现",
            summary: liveProbe.vpnOrProxy.detail || "检测到虚拟网卡正在劫持局域网广播流量。",
            actionHint: "关闭 Clash TUN / WARP（或插上 USB 数据线），页面将自动检测到手机。",
            primaryActionLabel: "重新检测",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "not_found":
          diagnostics = {
            phase: "blocked",
            blockedCode: "not_found",
            title: `等待发现「${deviceName}」`,
            summary: "这是你此前绑定的设备记录，当前未插线且同一 Wi-Fi 下未收到在线信号。",
            actionHint: "任选一种方式，Disbot 会自动亮绿灯：① 插上 USB 数据线；② 或确保手机与 Mac 连入同一 Wi-Fi。",
            primaryActionLabel: "重新检测并连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "reboot_needs_usb":
          diagnostics = {
            phase: "blocked",
            blockedCode: "reboot_needs_usb",
            title: "检测到手机重启，需插一次线恢复无线",
            summary: "iPhone 关机重启后系统会清空临时开发者镜像，首次握手需插线 3 秒重新激活。",
            actionHint: "插上 USB 数据线（保持手机解锁），页面会自动感应并恢复纯 Wi-Fi 通道，之后即可拔线。",
            primaryActionLabel: "已插线，继续连接",
            canAutoConnect: liveProbe.usb.matchedBound,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "locked":
          diagnostics = {
            phase: "blocked",
            blockedCode: "locked",
            title: "请先解锁 iPhone 屏幕",
            summary: "已发现手机，但当前处于锁屏状态，iOS 禁止在锁屏下启动真机通道。",
            actionHint: "面容或密码解锁手机并保持亮屏，再点下方按钮。",
            primaryActionLabel: "已解锁，继续连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "trust":
          diagnostics = {
            phase: "blocked",
            blockedCode: "trust",
            title: "请在手机上点击「信任此电脑」",
            summary: "首次连接需在手机弹窗确认授权（仅此一次）。",
            actionHint: "查看手机屏幕，点「信任」并输入锁屏密码后点击继续。",
            primaryActionLabel: "已信任，继续连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "developer_mode":
          diagnostics = {
            phase: "blocked",
            blockedCode: "developer_mode",
            title: "请开启一次「开发者模式」",
            summary: "已发现手机，但 iOS 尚未开启开发者模式。",
            actionHint: "手机打开：设置 → 隐私与安全性 → 开发者模式 → 开启并重启一次，之后再点连接。",
            primaryActionLabel: "已开启，重新检测",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "signing_expired":
          diagnostics = {
            phase: "blocked",
            blockedCode: "signing_expired",
            title: "7 天个人签名已过期，需要续签",
            summary: this.state.blockedDetail || "免费个人开发者签名超过 7 天，iOS 已禁止拉起旧签名驱动。",
            actionHint: "将最新的 .mobileprovision 放入 ~/.pilot/phone-runner/profiles/ 后点重试，Disbot 将 1 秒免 Xcode 重签。",
            primaryActionLabel: "重新签名并连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "untrusted_cert":
          diagnostics = {
            phase: "blocked",
            blockedCode: "untrusted_cert",
            title: "请在手机设置中信任开发者证书",
            summary: "手机端驱动已安装，但 iOS 尚未信任该个人签名证书。",
            actionHint: "手机打开：设置 → 通用 → VPN 与设备管理 → 开发者 App → 点击「信任」，完成后点继续。",
            primaryActionLabel: "已信任，继续连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        case "needs_provisioning":
          diagnostics = {
            phase: "blocked",
            blockedCode: "needs_provisioning",
            title: "缺少本机设备描述文件（免 Xcode）",
            summary: "已发现手机，但手机尚未装过签名驱动且本机暂未找到包含该 UDID 的描述文件。",
            actionHint: `将包含设备 ${device?.udid || ""} 的 .mobileprovision 放入 ~/.pilot/phone-runner/profiles/ 后点重试即可 1 秒签名安装。`,
            primaryActionLabel: "重新检测签名",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
        default:
          diagnostics = {
            phase: "blocked",
            blockedCode: "launch_failed",
            title: "真机驱动未能启动",
            summary: this.state.blockedDetail || "启动真机通道超时。",
            actionHint: "请确认手机与 Mac 在同一 Wi-Fi；如刚重启过手机或仍无法拉起，可插一次数据线快速建立通道后拔线。",
            primaryActionLabel: "重试连接",
            canAutoConnect: false,
            steps,
            liveProbe,
            checks,
          };
          break;
      }
    } else if (deviceLiveReachable) {
      // Standby AND live-detected right now! Clear one-click launch!
      diagnostics = {
        phase: "standby",
        title: liveProbe.usb.matchedBound
          ? `已检测到「${deviceName}」（USB 已连接）`
          : `已发现「${deviceName}」（同 Wi-Fi 在线）`,
        summary: liveProbe.usb.matchedBound
          ? "点下方按钮立刻连接；启动后会自动开启无线续连，可直接拔线纯 Wi-Fi 使用。"
          : "已在当前局域网发现手机，点下方按钮直接纯 Wi-Fi 无线连接（无需插线、无需 Xcode）。",
        actionHint: liveProbe.usb.matchedBound
          ? "无需拿起手机解锁，点击「立即 USB 连接」即可直接连接并远程点亮屏幕。"
          : "无需拿起手机解锁，点击「Wi-Fi 无线连接」即可直接无线连接并远程点亮屏幕。",
        primaryActionLabel: liveProbe.usb.matchedBound ? "立即 USB 连接" : "Wi-Fi 无线连接",
        canAutoConnect: true,
        steps,
        liveProbe,
        checks,
      };
    } else {
      // Standby & offline (saved bound record, neither USB plugged nor on same Wi-Fi right now)
      diagnostics = {
        phase: "standby",
        title: `${deviceName}（离线待命）`,
        summary:
          "这是你已绑定的手机记录；当前未检测到 USB 插线，同 Wi-Fi 下也未收到在线信号。",
        actionHint: liveProbe.vpnOrProxy.detected
          ? `${liveProbe.vpnOrProxy.detail}。请先关闭代理 TUN，或直接插上 USB 数据线。`
          : "插上 USB 数据线，或让手机连入同一 Wi-Fi——上方「1. 发现手机」会自动亮绿灯。",
        primaryActionLabel: "尝试连接手机",
        canAutoConnect: false,
        steps,
        liveProbe,
        checks,
      };
    }

    return { assets, device, status, diagnostics };
  }
}

export const disbotPhoneRuntime = new DisbotPhoneRuntime();
