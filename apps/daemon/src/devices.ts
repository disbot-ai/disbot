import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import {
  getLanIp,
  getRunnerSetupReadiness,
  type PhoneDeviceInfo,
  type RunnerSetupReadiness,
} from "./surfaces/phone-iphone.js";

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

interface StoredDeviceRecord extends DisbotDeviceRecord {
  /** SHA-256 hex digest of the per-device LAN bearer/cookie token (never exposed to clients). */
  tokenHash?: string;
}

interface PairingTicket {
  id: string;
  token: string;
  code: string; // 6 digits, e.g. "482917"
  url: string;
  createdAt: number;
  expiresAt: number;
  claimedDeviceId?: string;
}

export interface PairingSessionPublic {
  id: string;
  code: string;
  formattedCode: string;
  host: string;
  url: string;
  bridgeIp: string;
  bridgePort: number;
  btHostName: string;
  deepLinkUrl: string;
  cameraConnectUrl: string;
  qrSvg: string;
  lanIp: string | null;
  port: number;
  expiresAt: number;
  claimedDeviceId?: string;
}

const DEVICES_STORE_PATH = path.join(os.homedir(), ".pilot", "disbot-devices.json");
const PAIRING_TTL_MS = 5 * 60 * 1000;

function sha256(val: string): string {
  return crypto.createHash("sha256").update(val).digest("hex");
}

function stripSecrets(rec: StoredDeviceRecord): DisbotDeviceRecord {
  const { tokenHash: _omit, ...pub } = rec;
  return pub;
}

function cleanHostName(): string {
  const raw = os.hostname().replace(/\.local$/i, "").trim();
  return raw || "Disbot Mac";
}

function detectPlatformFromUA(ua: string): {
  platform: "ios" | "android" | "macos";
  defaultName: string;
  model?: string;
} {
  const low = ua.toLowerCase();
  if (low.includes("iphone")) {
    return { platform: "ios", defaultName: "我的 iPhone", model: "iPhone" };
  }
  if (low.includes("ipad")) {
    return { platform: "ios", defaultName: "我的 iPad", model: "iPad" };
  }
  if (low.includes("android")) {
    return { platform: "android", defaultName: "Android 手机", model: "Android" };
  }
  return { platform: "ios", defaultName: "移动设备" };
}

/**
 * Explicit, symmetrical Disbot Device Registry.
 * - ZERO silent scraping of macOS USB trust history (devicectl).
 * - Only devices explicitly paired by QR/6-digit code OR explicitly bound to Scheme 1 Runner appear here.
 * - Symmetrical view: Mac and Mobile see the exact same peer node list (Host Mac + Paired Mobile Devices).
 */
export class DisbotDeviceRegistry {
  private devices: StoredDeviceRecord[] = [];
  private tickets = new Map<string, PairingTicket>();
  private lastDiskTouchAt = 0;

  constructor() {
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(DEVICES_STORE_PATH)) return;
      const parsed = JSON.parse(fs.readFileSync(DEVICES_STORE_PATH, "utf8")) as {
        devices?: StoredDeviceRecord[];
      };
      if (Array.isArray(parsed.devices)) {
        this.devices = parsed.devices.filter((d) => d && typeof d.id === "string");
      }
    } catch {
      this.devices = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(DEVICES_STORE_PATH), { recursive: true });
      fs.writeFileSync(
        DEVICES_STORE_PATH,
        JSON.stringify({ version: 1, devices: this.devices }, null, 2),
        { encoding: "utf8", mode: 0o600 },
      );
      this.lastDiskTouchAt = Date.now();
    } catch {
      // ignore write errors
    }
  }

  private pruneExpiredTickets(): void {
    const now = Date.now();
    for (const [id, t] of this.tickets.entries()) {
      if (t.expiresAt + 60_000 < now) {
        this.tickets.delete(id);
      }
    }
  }

  getHostDevice(port: number): DisbotDeviceRecord {
    return {
      id: `host_${sha256(os.hostname()).slice(0, 12)}`,
      name: cleanHostName(),
      platform: "macos",
      model: process.arch === "arm64" ? "Apple Silicon Mac" : "Mac",
      osVersion: `macOS (${os.release()})`,
      isThisDevice: true,
      remoteControl: {
        enabled: true,
        transport: "lan",
        lastSeenAt: Date.now(),
      },
      agentExecution: {
        enabled: true,
      },
      pairedAt: 0,
    };
  }

  listDevices(): DisbotDeviceRecord[] {
    return [...this.devices]
      .sort((a, b) => {
        const aRecent = a.remoteControl.lastSeenAt ?? a.pairedAt;
        const bRecent = b.remoteControl.lastSeenAt ?? b.pairedAt;
        return bRecent - aRecent;
      })
      .map(stripSecrets);
  }

  async getSymmetricalSnapshot(port: number): Promise<{
    host: DisbotDeviceRecord;
    devices: DisbotDeviceRecord[];
    lanIp: string | null;
    port: number;
    runnerReadiness: RunnerSetupReadiness;
  }> {
    const [lanIp, runnerReadiness] = [getLanIp(), await getRunnerSetupReadiness()];
    return {
      host: this.getHostDevice(port),
      devices: this.listDevices(),
      lanIp,
      port,
      runnerReadiness,
    };
  }

  private latestPairingId: string | null = null;

  async createPairingSession(
    port: number,
    opts?: { btHostName?: string; bridgePort?: number },
  ): Promise<PairingSessionPublic> {
    this.pruneExpiredTickets();
    const lanIp = getLanIp();
    const hostAddr = lanIp || "127.0.0.1";
    const host = `${hostAddr}:${port}`;
    const bridgeIp = hostAddr;
    const bridgePort = opts?.bridgePort && opts.bridgePort > 0 ? opts.bridgePort : 19202;
    const btHostName =
      (opts?.btHostName || "").trim() || os.hostname().replace(/\.local$/i, "");
    const id = `pair_${crypto.randomBytes(6).toString("hex")}`;
    const token = crypto.randomBytes(24).toString("base64url");
    const code = String(crypto.randomInt(100000, 999999));
    const url = `http://${host}/m?pair=${encodeURIComponent(token)}`;
    const deepLinkUrl =
      `disbot://pair?host=${encodeURIComponent(host)}` +
      `&code=${encodeURIComponent(code)}` +
      `&bridgeIp=${encodeURIComponent(bridgeIp)}` +
      `&bridgePort=${bridgePort}` +
      `&btName=${encodeURIComponent(btHostName)}`;
    const cameraConnectUrl =
      `http://${host}/connect?code=${encodeURIComponent(code)}` +
      `&bridgeIp=${encodeURIComponent(bridgeIp)}` +
      `&bridgePort=${bridgePort}` +
      `&btName=${encodeURIComponent(btHostName)}`;
    const now = Date.now();
    const expiresAt = now + PAIRING_TTL_MS;

    const ticket: PairingTicket = {
      id,
      token,
      code,
      url,
      createdAt: now,
      expiresAt,
    };
    this.tickets.set(id, ticket);
    this.latestPairingId = id;

    // Encode cameraConnectUrl into the QR SVG so scanning with iPhone System Camera OR Disbot.app
    // opens Disbot.app via disbot://pair with host + code + bridgeIp + bridgePort + btName!
    const qrSvg = await QRCode.toString(cameraConnectUrl, {
      type: "svg",
      margin: 1,
      width: 220,
      color: { dark: "#111113", light: "#ffffff" },
    });

    return {
      id,
      code,
      formattedCode: `${code.slice(0, 3)} ${code.slice(3)}`,
      host,
      url,
      bridgeIp,
      bridgePort,
      btHostName,
      deepLinkUrl,
      cameraConnectUrl,
      qrSvg,
      lanIp,
      port,
      expiresAt,
    };
  }

  getLatestPairingId(): string | null {
    this.pruneExpiredTickets();
    return this.latestPairingId && this.tickets.has(this.latestPairingId)
      ? this.latestPairingId
      : null;
  }

  getPairingStatus(id: string): {
    exists: boolean;
    expired: boolean;
    claimed: boolean;
    device?: DisbotDeviceRecord;
  } {
    this.pruneExpiredTickets();
    const t = this.tickets.get(id);
    if (!t) return { exists: false, expired: true, claimed: false };
    const claimed = Boolean(t.claimedDeviceId);
    const device = claimed
      ? this.devices.find((d) => d.id === t.claimedDeviceId)
      : undefined;
    return {
      exists: true,
      expired: !claimed && Date.now() > t.expiresAt,
      claimed,
      device: device ? stripSecrets(device) : undefined,
    };
  }

  claimPairing(params: {
    token?: string;
    code?: string;
    deviceName?: string;
    userAgent?: string;
    port: number;
  }): {
    device: DisbotDeviceRecord;
    host: DisbotDeviceRecord;
    deviceToken: string;
  } {
    this.pruneExpiredTickets();
    const cleanToken = (params.token || "").trim();
    const cleanCode = (params.code || "").replace(/\s+/g, "").trim();
    const now = Date.now();

    let matched: PairingTicket | undefined;
    for (const t of this.tickets.values()) {
      if (t.claimedDeviceId || now > t.expiresAt) continue;
      if (cleanToken && t.token === cleanToken) {
        matched = t;
        break;
      }
      if (cleanCode && t.code === cleanCode) {
        matched = t;
        break;
      }
    }

    if (!matched) {
      throw new Error("配对码无效或已过期，请在 Mac 端重新生成二维码。");
    }

    const ua = params.userAgent || "";
    const parsed = detectPlatformFromUA(ua);
    const deviceName = (params.deviceName || "").trim() || parsed.defaultName;
    const rawDeviceToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = sha256(rawDeviceToken);

    // If an explicit Scheme 1 iPhone record already exists without remoteControl token, offer smooth merge by name/platform
    let existing =
      parsed.platform === "ios"
        ? this.devices.find(
            (d) =>
              d.platform === "ios" &&
              !d.remoteControl.enabled &&
              d.agentExecution.enabled,
          )
        : undefined;

    if (existing) {
      existing.remoteControl = {
        enabled: true,
        transport: "lan",
        lastSeenAt: now,
        userAgent: ua.slice(0, 180),
      };
      existing.tokenHash = tokenHash;
      if (params.deviceName?.trim()) {
        existing.name = params.deviceName.trim();
      }
    } else {
      existing = {
        id: `dev_${crypto.randomBytes(6).toString("hex")}`,
        name: deviceName,
        platform: parsed.platform,
        model: parsed.model,
        remoteControl: {
          enabled: true,
          transport: "lan",
          lastSeenAt: now,
          userAgent: ua.slice(0, 180),
        },
        agentExecution: {
          enabled: false,
        },
        pairedAt: now,
        tokenHash,
      };
      this.devices.push(existing);
    }

    matched.claimedDeviceId = existing.id;
    this.save();

    return {
      device: stripSecrets(existing),
      host: this.getHostDevice(params.port),
      deviceToken: rawDeviceToken,
    };
  }

  /** Explicitly binds a verified iPhone into Disbot's "My Devices" list. */
  bindExplicitPhoneDevice(
    devInfo: PhoneDeviceInfo,
    targetDeviceId?: string,
  ): DisbotDeviceRecord {
    const now = Date.now();
    let record = targetDeviceId
      ? this.devices.find((d) => d.id === targetDeviceId)
      : undefined;

    if (!record && devInfo.udid) {
      record = this.devices.find((d) => d.agentExecution.udid === devInfo.udid);
    }

    if (!record) {
      const unpairedIos = this.devices.filter(
        (d) => d.platform === "ios" && !d.agentExecution.enabled,
      );
      if (unpairedIos.length === 1) {
        record = unpairedIos[0];
      }
    }

    if (record) {
      record.name = devInfo.name || record.name;
      record.model = devInfo.model || record.model;
      record.osVersion = devInfo.ios ? `iOS ${devInfo.ios}` : record.osVersion;
      record.agentExecution = {
        enabled: true,
        engine: "disbot-runner",
        udid: devInfo.udid,
        certRenewedAt: now,
      };
    } else {
      record = {
        id: `dev_${crypto.randomBytes(6).toString("hex")}`,
        name: devInfo.name || "我的 iPhone",
        platform: "ios",
        model: devInfo.model || "iPhone",
        osVersion: devInfo.ios ? `iOS ${devInfo.ios}` : undefined,
        remoteControl: {
          enabled: false,
          transport: "lan",
        },
        agentExecution: {
          enabled: true,
          engine: "disbot-runner",
          udid: devInfo.udid,
          certRenewedAt: now,
        },
        pairedAt: now,
      };
      this.devices.push(record);
    }

    this.save();
    return stripSecrets(record);
  }

  /** Explicitly binds the local Disbot Scheme-1 Runner device into Disbot's "My Devices" list. */
  async bindScheme1Runner(targetDeviceId?: string): Promise<DisbotDeviceRecord> {
    const readiness = await getRunnerSetupReadiness();
    if (!readiness.installed) {
      throw new Error("本机尚未初始化 Disbot 真机操控引擎。");
    }
    const devInfo = readiness.device;
    if (!devInfo || (!devInfo.udid && !devInfo.name)) {
      throw new Error(
        "尚未检测到已授权的真机。首次配置请插一次 USB 点「信任此电脑」并开启一次开发者模式。",
      );
    }
    return this.bindExplicitPhoneDevice(devInfo, targetDeviceId);
  }

  updateDevice(
    id: string,
    patch: { name?: string; agentExecutionEnabled?: boolean },
  ): DisbotDeviceRecord | null {
    const rec = this.devices.find((d) => d.id === id);
    if (!rec) return null;
    if (typeof patch.name === "string" && patch.name.trim()) {
      rec.name = patch.name.trim().slice(0, 64);
    }
    if (typeof patch.agentExecutionEnabled === "boolean") {
      rec.agentExecution.enabled = patch.agentExecutionEnabled;
    }
    this.save();
    return stripSecrets(rec);
  }

  removeDevice(id: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== id);
    if (this.devices.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  verifyDeviceToken(rawToken: string | null | undefined): DisbotDeviceRecord | null {
    if (!rawToken) return null;
    const digest = sha256(rawToken);
    const found = this.devices.find(
      (d) => d.remoteControl.enabled && d.tokenHash && d.tokenHash === digest,
    );
    if (!found) return null;
    const now = Date.now();
    found.remoteControl.lastSeenAt = now;
    if (now - this.lastDiskTouchAt > 30_000) {
      this.save();
    }
    return stripSecrets(found);
  }

  hasBoundAgentExecutionDevice(): boolean {
    return this.devices.some((d) => d.agentExecution.enabled);
  }
}
