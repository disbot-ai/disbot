import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
} from "@pilot/contracts";
import { readCliVersion, whichBinary } from "../adapters/base.js";
import { getAppIconByPath } from "./launchpad.js";
import type { SurfaceAdapter, SurfaceCallbacks, SurfaceSession } from "./base.js";

const execFileAsync = promisify(execFile);

export interface CuaWindowRecord {
  window_id: number;
  pid: number;
  app_name: string;
  title?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  layer?: number;
  z_index?: number | null;
  is_on_screen?: boolean;
  on_current_space?: boolean;
  kind?: string;
}

const DEFAULT_CUA_SOCK = path.join(os.homedir(), "Library", "Caches", "cua-driver", "cua-driver.sock");

let daemonBootInflight: Promise<string> | null = null;

async function resolveCuaBinary(): Promise<string> {
  const bin = await whichBinary("cua-driver");
  if (!bin) {
    throw new Error("cua-driver CLI not found in PATH. Install it from https://cua.ai/docs/cua-driver.");
  }
  return bin;
}

async function isCuaDaemonHealthy(bin: string): Promise<boolean> {
  if (!fs.existsSync(DEFAULT_CUA_SOCK)) return false;
  try {
    await execFileAsync(bin, ["call", "get_screen_size", "{}"], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Lazily ensures the local `cua-driver serve` daemon is running ONLY when CUA is actually invoked.
 * Zero idle CPU/memory footprint when the user isn't using CUA.
 */
export async function ensureCuaDaemon(): Promise<string> {
  if (daemonBootInflight) return daemonBootInflight;

  daemonBootInflight = (async () => {
    const bin = await resolveCuaBinary();
    if (await isCuaDaemonHealthy(bin)) return bin;

    const child = spawn(bin, ["serve", "--no-permissions-gate"], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      if (await isCuaDaemonHealthy(bin)) return bin;
    }

    throw new Error(
      "cua-driver daemon did not become ready. Verify Accessibility & Screen Recording permissions via `cua-driver permissions status`.",
    );
  })().finally(() => {
    daemonBootInflight = null;
  });

  return daemonBootInflight;
}

export interface CuaCallResult {
  rawText: string;
  json: Record<string, unknown> | null;
  screenshotBase64?: string;
  screenshotMimeType?: string;
}

/**
 * Invokes any `cua-driver` MCP tool via its local daemon socket on demand.
 */
export async function callCuaTool(
  toolName: string,
  args: Record<string, unknown> = {},
  opts?: { captureScreenshot?: boolean; timeoutMs?: number },
): Promise<CuaCallResult> {
  const bin = await ensureCuaDaemon();
  const cliArgs = ["call", toolName, JSON.stringify(args)];
  let tmpShot: string | null = null;
  if (opts?.captureScreenshot) {
    tmpShot = path.join(
      os.tmpdir(),
      `disbot-cua-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`,
    );
    cliArgs.push("--screenshot-out-file", tmpShot);
  }

  try {
    const { stdout } = await execFileAsync(bin, cliArgs, {
      timeout: opts?.timeoutMs ?? 12_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const rawText = stdout.trim();
    let json: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // plain text response
    }

    let screenshotBase64: string | undefined;
    let screenshotMimeType: string | undefined;
    if (tmpShot && fs.existsSync(tmpShot)) {
      const buf = fs.readFileSync(tmpShot);
      if (buf.length > 0) {
        screenshotBase64 = buf.toString("base64");
        screenshotMimeType =
          typeof json?.screenshot_mime_type === "string"
            ? json.screenshot_mime_type
            : "image/png";
      }
    }

    return { rawText, json, screenshotBase64, screenshotMimeType };
  } finally {
    if (tmpShot && fs.existsSync(tmpShot)) {
      try {
        fs.unlinkSync(tmpShot);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

let windowsListCache: { ts: number; data: CuaWindowRecord[] } | null = null;
const WINDOWS_CACHE_TTL_MS = 2000;

export async function listCuaWindows(
  appFilter?: string,
  forceRefresh = false,
): Promise<CuaWindowRecord[]> {
  if (!appFilter && !forceRefresh && windowsListCache && Date.now() - windowsListCache.ts < WINDOWS_CACHE_TTL_MS) {
    return windowsListCache.data;
  }
  const res = await callCuaTool("list_windows", appFilter ? { app: appFilter } : {});
  const rawList = Array.isArray(res.json?.windows) ? (res.json!.windows as CuaWindowRecord[]) : [];
  const filtered = rawList
    .filter((w) => {
      if (!w || typeof w.pid !== "number" || typeof w.window_id !== "number") return false;
      if (w.kind === "window_sharing_indicator") return false;
      if (typeof w.layer === "number" && w.layer !== 0) return false;
      if (w.pid === process.pid || w.pid === process.ppid) return false;
      const appLower = (w.app_name || "").toLowerCase();
      const titleLower = (w.title || "").trim().toLowerCase();
      if (
        appLower === "disbot" ||
        appLower === "window server" ||
        appLower === "control center" ||
        (appLower === "electron" && titleLower === "disbot")
      ) {
        return false;
      }
      const bw = w.bounds?.width ?? 0;
      const bh = w.bounds?.height ?? 0;
      if (bw < 140 || bh < 90) return false;
      return true;
    });

  // Drop invisible tiny helper windows (e.g. WeChat 280x341 QR/aux popups) when the same app has a real visible window
  const visibleLargePids = new Set(
    filtered
      .filter((w) => w.is_on_screen && (w.bounds?.width ?? 0) >= 420 && (w.bounds?.height ?? 0) >= 320)
      .map((w) => w.pid),
  );
  const cleaned = filtered
    .filter((w) => {
      if (!w.is_on_screen && visibleLargePids.has(w.pid)) {
        const bw = w.bounds?.width ?? 0;
        const bh = w.bounds?.height ?? 0;
        if (bw < 420 && bh < 420) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aCur = a.on_current_space ? 1 : 0;
      const bCur = b.on_current_space ? 1 : 0;
      if (aCur !== bCur) return bCur - aCur;
      const aVis = a.is_on_screen ? 1 : 0;
      const bVis = b.is_on_screen ? 1 : 0;
      if (aVis !== bVis) return bVis - aVis;
      const az = typeof a.z_index === "number" ? a.z_index : -1;
      const bz = typeof b.z_index === "number" ? b.z_index : -1;
      if (az !== bz) return bz - az;
      return (a.app_name || "").localeCompare(b.app_name || "");
    });
  if (!appFilter) {
    windowsListCache = { ts: Date.now(), data: cleaned };
  }
  return cleaned;
}

async function resolveMacAppBundlePath(pid: number): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "comm="], {
      timeout: 1500,
    });
    const comm = stdout.trim();
    const match = /^(.+?\.app)(?:\/|$)/.exec(comm);
    return match ? match[1]! : null;
  } catch {
    return null;
  }
}

const appIconCache = new Map<string, Buffer | null>();
const appIconInflight = new Map<string, Promise<Buffer | null>>();

const JXA_EXTRACT_ICON_SCRIPT = `
function run(argv) {
  ObjC.import("AppKit");
  var targetPath = argv[0];
  var size = 64;
  var icon = $.NSWorkspace.sharedWorkspace.iconForFile(targetPath);
  if (!icon) return "";
  var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  icon.drawInRectFromRectOperationFraction(
    $.NSMakeRect(0, 0, size, size),
    $.NSZeroRect,
    $.NSCompositingOperationSourceOver,
    1.0
  );
  $.NSGraphicsContext.restoreGraphicsState;
  var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  return png ? png.base64EncodedStringWithOptions(0).js : "";
}
`;

export async function getCuaAppIconPng(pid: number): Promise<Buffer | null> {
  if (process.platform !== "darwin" || !Number.isFinite(pid) || pid <= 0) return null;
  const bundlePath = await resolveMacAppBundlePath(pid);
  if (!bundlePath) return null;

  // Fast native path (shared disk cache with the Launchpad grid)
  const native = await getAppIconByPath(bundlePath);
  if (native) return native;

  if (appIconCache.has(bundlePath)) {
    return appIconCache.get(bundlePath) ?? null;
  }
  const existing = appIconInflight.get(bundlePath);
  if (existing) return existing;

  const task = (async () => {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-l", "JavaScript", "-e", JXA_EXTRACT_ICON_SCRIPT, bundlePath],
        { timeout: 3500, maxBuffer: 2 * 1024 * 1024 },
      );
      const b64 = stdout.trim();
      const buf = b64 ? Buffer.from(b64, "base64") : null;
      appIconCache.set(bundlePath, buf);
      return buf;
    } catch {
      appIconCache.set(bundlePath, null);
      return null;
    } finally {
      appIconInflight.delete(bundlePath);
    }
  })();

  appIconInflight.set(bundlePath, task);
  return task;
}

async function activateNativeAppFast(
  pid: number,
  windowId: number,
  uiSession: string,
): Promise<void> {
  // 1) Try exact window activation via cua-driver with a tight timeout
  try {
    const res = await callCuaTool(
      "bring_to_front",
      { session: uiSession, pid, window_id: windowId },
      { timeoutMs: 1800 },
    );
    if (res.json?.status !== "refused" && res.json?.status !== "partial") {
      return;
    }
  } catch {
    // Window may be closed, minimized, or locked — fall through to native macOS reopen/activate
  }

  // 2) Reopen & focus the macOS .app bundle via LaunchServices (`open <Bundle.app>`),
  //    which un-minimizes / reopens apps like 1Password that have 0 open layer-0 windows!
  const bundlePath = await resolveMacAppBundlePath(pid);
  if (bundlePath) {
    try {
      await execFileAsync("open", [bundlePath], { timeout: 2500 });
      return;
    } catch {
      // fall through
    }
  }

  // 3) Fallback: activate PID directly via cua-driver
  await callCuaTool("bring_to_front", { session: uiSession, pid }, { timeoutMs: 2500 }).catch(
    () => {},
  );
}

export interface CuaWindowPreviewResult {
  ok: boolean;
  pid: number;
  windowId: number;
  mimeType?: "image/jpeg" | "image/png";
  dataBase64?: string;
  width?: number;
  height?: number;
  title?: string;
  error?: string;
}

/**
 * Stateless, zero-polling single-window static preview capture for the CUA Master-Detail Workbench.
 * Captures 1 display-only JPEG frame (~165ms) with automatic live window_id recovery for the same PID.
 */
export async function captureCuaWindowPreview(
  pid: number,
  windowId: number,
  maxDim?: number,
): Promise<CuaWindowPreviewResult> {
  await ensureCuaDaemon();
  let currentWinId = windowId;
  const clampedMaxDim =
    typeof maxDim === "number" && Number.isFinite(maxDim) && maxDim >= 640
      ? Math.min(4096, Math.round(maxDim))
      : undefined;
  const captureFor = (wid: number) => {
    const args: Record<string, unknown> = {
      pid,
      window_id: wid,
      include_accessibility_tree: false,
      display_only: true,
      screenshot_format: "png",
    };
    if (clampedMaxDim) args.max_image_dimension = clampedMaxDim;
    return callCuaTool("get_window_state", args, { captureScreenshot: true, timeoutMs: 5000 });
  };

  try {
    let res: CuaCallResult | null = null;
    try {
      res = await captureFor(currentWinId);
    } catch {
      const liveWins = await listCuaWindows(undefined, true).catch(() => []);
      const replacement = liveWins.find((w) => w.pid === pid);
      if (replacement && replacement.window_id !== currentWinId) {
        currentWinId = replacement.window_id;
        res = await captureFor(currentWinId);
      } else {
        return {
          ok: false,
          pid,
          windowId: currentWinId,
          error: "目标窗口当前已关闭、最小化或处于隐私锁定状态；点击可直接唤起原生窗口。",
        };
      }
    }

    if (!res?.screenshotBase64) {
      return {
        ok: false,
        pid,
        windowId: currentWinId,
        error: "该应用开启了防截屏保护或窗口不可见，无法预览画面；点击即可直接切到原生窗口。",
      };
    }

    const appName = typeof res.json?.app_name === "string" ? res.json.app_name : "";
    const winTitleRaw =
      typeof res.json?.window_title === "string" ? res.json.window_title.trim() : "";
    const title =
      appName && winTitleRaw && winTitleRaw.toLowerCase() !== appName.toLowerCase()
        ? `${appName} — ${winTitleRaw.slice(0, 48)}`
        : appName || winTitleRaw || undefined;

    return {
      ok: true,
      pid,
      windowId: currentWinId,
      mimeType: res.screenshotMimeType === "image/png" ? "image/png" : "image/jpeg",
      dataBase64: res.screenshotBase64,
      width: Number(res.json?.screenshot_width) || 1280,
      height: Number(res.json?.screenshot_height) || 800,
      title,
    };
  } catch {
    return {
      ok: false,
      pid,
      windowId: currentWinId,
      error: "目标窗口当前已关闭、最小化或处于隐私锁定状态；点击可直接唤起原生窗口。",
    };
  }
}

export async function focusCuaWindow(pid: number, windowId: number): Promise<void> {
  await ensureCuaDaemon();
  await activateNativeAppFast(pid, windowId, `disbot-focus-${pid}`);
}

export async function scrollCuaWindow(opts: {
  pid: number;
  windowId: number;
  x?: number;
  y?: number;
  direction: "up" | "down" | "left" | "right";
  amount?: number;
}): Promise<CuaWindowPreviewResult & { scrolled?: boolean; scrollNotice?: string }> {
  await ensureCuaDaemon();
  const amount = Math.max(1, Math.min(20, Math.round(opts.amount ?? 3)));
  let scrolled = false;
  let scrollNotice: string | undefined;
  try {
    const args: Record<string, unknown> = {
      pid: opts.pid,
      window_id: opts.windowId,
      direction: opts.direction,
      amount,
      delivery_mode: "background",
      post_action_wait: "none",
    };
    if (typeof opts.x === "number" && typeof opts.y === "number") {
      args.x = Math.round(opts.x);
      args.y = Math.round(opts.y);
    }
    const res = await callCuaTool("scroll", args, { timeoutMs: 2500 });
    if (res.json?.effect === "refused" || res.json?.code) {
      const code = String(res.json?.code ?? "");
      if (code === "off_space_or_ax_unresolved") {
        scrollNotice = "该窗口位于另一个 macOS 桌面空间，系统禁止后台滚动；点击画面可切到原窗口。";
      } else {
        scrollNotice = "当前窗口不支持后台滚动；点击画面可切到原窗口操作。";
      }
    } else {
      scrolled = true;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("off_space_or_ax_unresolved")) {
      scrollNotice = "该窗口位于另一个 macOS 桌面空间，系统禁止后台滚动；点击画面可切到原窗口。";
    } else {
      scrollNotice = "当前窗口不支持后台滚动；点击画面可切到原窗口操作。";
    }
  }
  const preview = await captureCuaWindowPreview(opts.pid, opts.windowId);
  return { ...preview, scrolled, scrollNotice };
}

export function encodeCuaTargetId(pid: number, windowId: number): string {
  return `cua:${pid}:${windowId}`;
}

export function parseCuaTargetId(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

/**
 * Local Native Desktop Surface Adapter backed by `cua-driver`.
 * - Zero idle daemon overhead: starts `cua-driver serve` lazily only on first CUA use.
 * - Zero polling / zero focus thrashing: captures a single static display-only JPEG snapshot
 *   on open, on manual reload, or once after Agent `cua_act` completes.
 * - Background-first accessibility snapshots & actions for Agents; clean one-shot `bring_to_front`
 *   handoff when the user wants to interact with the real native macOS window.
 */
export class CuaDesktopSurfaceAdapter implements SurfaceAdapter {
  readonly id = "cua-desktop";

  async detect(): Promise<SurfaceAdapterInfo> {
    const binaryPath = await whichBinary("cua-driver");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    return {
      id: this.id,
      kind: "desktop",
      location: "local",
      renderMode: "canvas",
      label: "Local Desktop Apps (cua-driver)",
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      capabilities: {
        liveStream: true,
        pointerInput: true,
        keyboardInput: true,
        touchGestures: false,
        terminalStream: false,
        semanticSnapshot: true,
        nativeFocus: true,
        navigationBar: false,
        hardwareButtons: false,
        supportsRemote: false,
      },
      installHint: "Install cua-driver CLI to drive local macOS/Windows/Linux apps in the background.",
    };
  }

  async listTargets(context?: { cwd?: string; forceRefresh?: boolean }): Promise<SurfaceTarget[]> {
    const windows = await listCuaWindows(undefined, Boolean(context?.forceRefresh));
    return windows.slice(0, 40).map((w) => {
      const cleanTitle = (w.title || "").trim();
      const displayTitle =
        cleanTitle && cleanTitle.toLowerCase() !== w.app_name.toLowerCase()
          ? `${w.app_name} — ${cleanTitle.slice(0, 48)}`
          : w.app_name;
      const bw = Math.round(w.bounds?.width ?? 0);
      const bh = Math.round(w.bounds?.height ?? 0);
      const spaceTag = w.on_current_space ? "当前桌面" : "后台空间";
      return {
        targetId: encodeCuaTargetId(w.pid, w.window_id),
        kind: "desktop",
        location: "local",
        renderMode: "canvas",
        hostLabel: `${w.app_name} · ${spaceTag}`,
        title: displayTitle,
        subtitle: `${bw}×${bh} · ${spaceTag} · PID ${w.pid}`,
        orientation: bh > bw ? "portrait" : "landscape",
        loggedInSession: true,
      };
    });
  }

  async attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks): Promise<SurfaceSession> {
    await ensureCuaDaemon();

    let parsed = parseCuaTargetId(binding.targetId);
    if (!parsed) {
      const wins = await listCuaWindows();
      if (!wins[0]) {
        throw new Error("未检测到可监控的本机 macOS 窗口，请先打开至少一个应用窗口。");
      }
      parsed = { pid: wins[0].pid, windowId: wins[0].window_id };
    }

    const { pid } = parsed;
    let currentWindowId = parsed.windowId;
    // Dedicated display-only UI session: never mutates the Agent's AX element_tokens or triggers AX tree churn
    const uiSession = `disbot-preview-${binding.bindingId}`;
    let capturing = false;
    let stopped = false;
    let lastShotWidth = 1280;
    let lastShotHeight = 800;

    const tryCaptureWindow = async (winId: number) =>
      callCuaTool(
        "get_window_state",
        {
          pid,
          window_id: winId,
          include_accessibility_tree: false,
          display_only: true,
          screenshot_format: "png",
          max_image_dimension: 2048,
        },
        { captureScreenshot: true, timeoutMs: 5000 },
      );

    /**
     * Event-driven single-window snapshot (ZERO setInterval polling!).
     * Uses `include_accessibility_tree: false, display_only: true, screenshot_format: "jpeg"` so it
     * NEVER hammers the target app's Accessibility/V8 renderer or flashes macOS sharing overlays.
     * Auto-recovers if the app recreated its window_id, and surfaces clear status when closed/protected.
     */
    const captureOnce = async () => {
      if (capturing || stopped) return;
      capturing = true;
      try {
        let res: CuaCallResult | null = null;
        try {
          res = await tryCaptureWindow(currentWindowId);
        } catch {
          // Window may have been closed/recreated — try locating a fresh live window for the same PID once
          const liveWins = await listCuaWindows(undefined, true).catch(() => []);
          const replacement = liveWins.find((w) => w.pid === pid);
          if (replacement && replacement.window_id !== currentWindowId) {
            currentWindowId = replacement.window_id;
            res = await tryCaptureWindow(currentWindowId);
          } else {
            throw new Error("window_unavailable");
          }
        }

        if (res?.screenshotBase64 && !stopped) {
          const w = Number(res.json?.screenshot_width) || lastShotWidth;
          const h = Number(res.json?.screenshot_height) || lastShotHeight;
          lastShotWidth = w;
          lastShotHeight = h;
          const winTitle =
            typeof res.json?.window_title === "string" && res.json.window_title.trim()
              ? `${String(res.json?.app_name || binding.title)} — ${res.json.window_title.trim().slice(0, 48)}`
              : binding.title;
          callbacks.onBindingUpdate({ lastError: undefined });
          callbacks.onFrame({
            bindingId: binding.bindingId,
            mimeType: res.screenshotMimeType === "image/png" ? "image/png" : "image/jpeg",
            dataBase64: res.screenshotBase64,
            width: w,
            height: h,
            ts: Date.now(),
            title: winTitle,
          });
        } else if (!stopped) {
          callbacks.onBindingUpdate({
            lastError: "该应用当前开启了防截屏保护或窗口不可见，无法预览画面；点击即可直接切到原生窗口。",
          });
        }
      } catch {
        if (!stopped) {
          callbacks.onBindingUpdate({
            lastError: "目标窗口当前已关闭、最小化或处于隐私锁定状态；点击可直接唤起原生窗口。",
          });
        }
      } finally {
        capturing = false;
      }
    };

    return {
      bindingId: binding.bindingId,
      async startStream() {
        stopped = false;
        callbacks.onBindingUpdate({ streaming: true, lastError: undefined });
        // Capture ONE clean snapshot on open — no continuous polling loop!
        await captureOnce();
      },
      async stopStream() {
        stopped = true;
        callbacks.onBindingUpdate({ streaming: false });
      },
      async sendPointer(_event: SurfacePointerEvent) {
        // Never fire foreground-flashing CGEvent bursts from static snapshot preview.
        // Interactive control belongs to `focus_native` (bring_to_front) for humans or background AX tokens for Agents.
      },
      async sendKey(_event: SurfaceKeyEvent) {
        // Same: never steal/thrash foreground focus from static preview.
      },
      async performAction(action: SurfaceDeviceAction) {
        if (action.type === "reload") {
          callbacks.onBindingUpdate({ lastError: undefined });
          await captureOnce();
          return;
        }
        if (action.type === "focus_native") {
          await activateNativeAppFast(pid, currentWindowId, uiSession);
          return;
        }
        if (action.type === "handoff_to_human") {
          callbacks.onBindingUpdate({ controlOwner: "human", handoffReason: action.reason });
          callbacks.onHandoffRequested(action.reason);
        } else if (action.type === "resume_agent") {
          callbacks.onBindingUpdate({ controlOwner: "agent", handoffReason: undefined });
        }
      },
      async snapshot(): Promise<SurfaceSnapshot> {
        const res = await callCuaTool("get_window_state", {
          pid,
          window_id: currentWindowId,
          include_screenshot: false,
        });
        const treeText =
          typeof res.json?.tree_markdown === "string"
            ? res.json.tree_markdown
            : res.rawText;
        return {
          bindingId: binding.bindingId,
          kind: "desktop",
          title:
            typeof res.json?.window_title === "string" && res.json.window_title
              ? `${String(res.json?.app_name || binding.title)} — ${res.json.window_title}`
              : binding.title,
          treeText: treeText.slice(0, 14_000),
          ts: Date.now(),
        };
      },
      async screenshot(): Promise<{ mimeType: string; dataBase64: string }> {
        const res = await callCuaTool(
          "get_window_state",
          {
            pid,
            window_id: currentWindowId,
            include_accessibility_tree: false,
            display_only: true,
            screenshot_format: "jpeg",
            screenshot_quality: 82,
            max_image_dimension: 1280,
          },
          { captureScreenshot: true, timeoutMs: 8000 },
        );
        if (!res.screenshotBase64) {
          throw new Error("Failed to capture single-window screenshot via cua-driver.");
        }
        return {
          mimeType: res.screenshotMimeType === "image/jpeg" ? "image/jpeg" : "image/png",
          dataBase64: res.screenshotBase64,
        };
      },
      async detach() {
        stopped = true;
      },
    };
  }
}
