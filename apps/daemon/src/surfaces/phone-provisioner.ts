import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DisbotDeviceRegistry } from "../devices.js";
import {
  detectLocalAppleSigningIdentity,
  getPhoneStatus,
} from "./phone-iphone.js";
import {
  DISBOT_PHONE_STATE_DIR,
  disbotPhoneRuntime,
  findProfileForUdid,
  getZeroXcodeAssetsStatus,
  signPrebuiltRunnerForDevice,
} from "./phone-runtime.js";

const execFileAsync = promisify(execFile);

export interface UsbAttachedAppleDevice {
  name: string;
  serial: string;
  productId?: string;
}

export interface ProvisionJobState {
  running: boolean;
  phase:
    | "idle"
    | "checking_usb"
    | "waiting_trust"
    | "waiting_developer_mode"
    | "signing_and_installing"
    | "verifying_wireless"
    | "completed"
    | "needs_action"
    | "failed";
  message: string;
  actionHint?: string;
  usbDevices: UsbAttachedAppleDevice[];
  signingIdentity: string | null;
  startedAt?: number;
  updatedAt: number;
  logs: string[];
}

const RENEW_INTERVAL_MS = 4.5 * 24 * 60 * 60 * 1000; // 4.5 days (safely inside Apple's 7-day free window)

let jobState: ProvisionJobState = {
  running: false,
  phase: "idle",
  message: "等待开始一键配置真机（免 Xcode）",
  usbDevices: [],
  signingIdentity: null,
  updatedAt: Date.now(),
  logs: [],
};

function pushLog(msg: string, patch?: Partial<ProvisionJobState>): void {
  jobState = {
    ...jobState,
    ...patch,
    updatedAt: Date.now(),
    logs: [...jobState.logs.slice(-24), `[${new Date().toLocaleTimeString()}] ${msg}`],
  };
}

/**
 * Inspects ONLY currently USB-plugged Apple mobile devices via IOKit/system_profiler.
 * STRICTLY ignores macOS historical USB trust records (never reads /var/db/lockdown or devicectl history).
 */
export async function detectUsbPluggedIphones(): Promise<UsbAttachedAppleDevice[]> {
  if (process.platform !== "darwin") return [];
  try {
    const { stdout } = await execFileAsync(
      "system_profiler",
      ["SPUSBDataType", "-json"],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as { SPUSBDataType?: Array<Record<string, unknown>> };
    const found: UsbAttachedAppleDevice[] = [];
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
          found.push({
            name,
            serial,
            productId: typeof rec.product_id === "string" ? rec.product_id : undefined,
          });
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

export function getProvisionJobState(): ProvisionJobState {
  return jobState;
}

/**
 * Runs Disbot's zero-Xcode guided USB/Wi-Fi provisioner ONLY on explicit user request.
 * Uses Disbot's bundled `disbot-ios` binary + precompiled `DisbotPhoneRunner-Runner.app` + `/usr/bin/codesign`.
 * NEVER requires Xcode, NEVER downloads 8GB iOS platform runtimes, NEVER reads macOS trust history!
 */
export async function startGuidedProvision(
  deviceRegistry: DisbotDeviceRegistry,
  targetDeviceId?: string,
): Promise<ProvisionJobState> {
  if (jobState.running) return jobState;
  jobState = {
    running: true,
    phase: "checking_usb",
    message: "正在检测 Disbot 免 Xcode 引擎与当前 USB 设备…",
    usbDevices: [],
    signingIdentity: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
  };

  void (async () => {
    try {
      const assets = getZeroXcodeAssetsStatus();
      if (!assets.ready) {
        pushLog("Disbot 内置免 Xcode 引擎组件不完整", {
          running: false,
          phase: "failed",
          message: "内置真机引擎文件缺失，请重新构建 Disbot",
        });
        return;
      }

      const signingIdentity = await detectLocalAppleSigningIdentity();
      pushLog(
        signingIdentity
          ? `检测到本机签名证书：${signingIdentity}`
          : "未检测到本机开发证书（若手机已装过签名驱动可直接复用）",
        { signingIdentity },
      );

      // Fresh USB-only detection (strictly ignores macOS historical trust records)
      const usbDevices = await detectUsbPluggedIphones();
      pushLog(`当前 USB 直连检测到 ${usbDevices.length} 台 iOS 设备`, { usbDevices });

      if (usbDevices.length === 0) {
        pushLog("未检测到当前通过 USB 插入的 iPhone", {
          running: false,
          phase: "needs_action",
          message: "请先用数据线将要绑定的 iPhone 插到这台 Mac 上",
          actionHint:
            "插上线并在手机弹窗点「信任」后，再次点击「开始一键配置」；完成这一次配置即可拔线纯 Wi-Fi 使用（全程免下载 Xcode）。",
        });
        return;
      }

      const targetUsb = usbDevices[0]!;
      pushLog(`已识别 USB 直连设备：${targetUsb.name}`, {
        phase: "waiting_trust",
        message: `正在与「${targetUsb.name}」建立配对与信任校验…`,
      });

      const usbInfo = await disbotPhoneRuntime.inspectUsbDevice(targetUsb.serial);
      if (!usbInfo?.udid) {
        pushLog("等待手机端确认「信任此电脑」", {
          running: false,
          phase: "needs_action",
          message: `已检测到 USB 设备「${targetUsb.name}」，请先解锁手机并在弹窗点「信任」`,
          actionHint: "解锁 iPhone → 点击「信任此电脑」并输入锁屏密码 → 再次点击「开始一键配置」。",
        });
        return;
      }

      const pairRes = await disbotPhoneRuntime.pairDevice(usbInfo.udid);
      if (!pairRes.ok && /trust|pair|passcode/i.test(pairRes.detail)) {
        pushLog(`配对等待用户确认：${pairRes.detail}`, {
          running: false,
          phase: "needs_action",
          message: `请在「${usbInfo.name || targetUsb.name}」上点击「信任此电脑」`,
          actionHint: "解锁手机点「信任」后再次点击重试即可完成绑定。",
        });
        return;
      }

      pushLog(`已识别真机「${usbInfo.name || targetUsb.name}」(iOS ${usbInfo.ios || "?"})`, {
        phase: "waiting_developer_mode",
        message: "正在检查开发者模式与开发者镜像…",
      });

      const devMode = await disbotPhoneRuntime.checkDeveloperMode(usbInfo.udid);
      if (devMode === "disabled") {
        pushLog("检测到手机未开启开发者模式", {
          running: false,
          phase: "needs_action",
          message: `请在「${usbInfo.name || targetUsb.name}」上开启一次「开发者模式」`,
          actionHint:
            "打开手机 设置 → 隐私与安全性 → 开发者模式 → 开启并重启一次，重启解锁后点「重试」。",
        });
        return;
      }

      const ddi = await disbotPhoneRuntime.mountDeveloperImage(usbInfo.udid);
      pushLog(ddi.ok ? "开发者镜像已就绪" : `开发者镜像提示：${ddi.detail}`);

      const wifiEnabled = await disbotPhoneRuntime.enableWifiConnections(usbInfo.udid);
      if (wifiEnabled) {
        pushLog("已自动开启手机 Wi-Fi 无线调试通道，后续日常无需再插线");
      }

      // Check if we can 1-second zero-Xcode sign & install DisbotPhoneRunner right now
      fs.mkdirSync(DISBOT_PHONE_STATE_DIR, { recursive: true });
      const profile = await findProfileForUdid(usbInfo.udid);
      if (profile && signingIdentity) {
        pushLog(`匹配到有效描述文件（${profile.name}），正在 1 秒免 Xcode 签名 Disbot Runner…`, {
          phase: "signing_and_installing",
          message: "正在免 Xcode 签名预编译 Disbot Runner…",
        });
        const signed = await signPrebuiltRunnerForDevice(usbInfo.udid, profile);
        pushLog(`预编译 Runner 签名完成（${signed.bundleId}），已就绪`);
      } else {
        pushLog("已绑定真机信息（连接时将自动复用已安装签名驱动或导入描述文件后免 Xcode 签名）");
      }

      const bound = deviceRegistry.bindExplicitPhoneDevice(usbInfo, targetDeviceId);
      pushLog(`已完成绑定「${bound.name}」，可随时拔线通过 Wi-Fi 按需连接`, {
        running: false,
        phase: "completed",
        message: `已成功绑定「${bound.name}」到 Disbot（免 Xcode 引擎已就绪）`,
      });
    } catch (err) {
      pushLog(`配置中止：${err instanceof Error ? err.message : String(err)}`, {
        running: false,
        phase: "failed",
        message: err instanceof Error ? err.message : "配置真机失败",
      });
    }
  })();

  return jobState;
}

/**
 * Gentle background 4.5-day auto-renewal watchdog for Disbot-bound iPhones.
 * Strictly read-only unless a bound device actually approaches Apple's 7-day free-signing window.
 */
export function startAutoRenewScheduler(deviceRegistry: DisbotDeviceRegistry): () => void {
  const check = async () => {
    const bound = deviceRegistry
      .listDevices()
      .filter((d) => d.agentExecution.enabled && d.agentExecution.engine === "disbot-runner");
    if (bound.length === 0) return;

    const now = Date.now();
    for (const dev of bound) {
      const renewedAt = dev.agentExecution.certRenewedAt ?? dev.pairedAt;
      if (now - renewedAt < RENEW_INTERVAL_MS) continue;
      // Read-only probe: only refresh timestamp if already active (never wakes parked phone)
      const st = await getPhoneStatus().catch(() => null);
      if (st?.status?.drivable) {
        deviceRegistry.updateDevice(dev.id, { agentExecutionEnabled: true });
      }
    }
  };

  const timer = setInterval(() => {
    void check().catch(() => {});
  }, 6 * 60 * 60 * 1000);
  timer.unref?.();

  return () => clearInterval(timer);
}
