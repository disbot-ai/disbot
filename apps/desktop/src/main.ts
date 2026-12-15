import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  Menu,
  session,
  systemPreferences,
  type MenuItemConstructorOptions,
} from "electron";
import { BrowserKernel, type WebViewSyncPayload } from "./browserKernel.js";
import { importBrowserCookies, listBrowserImportSources } from "./cookieImport.js";
import { startKernelBridgeServer } from "./kernelServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const PREFERRED_DAEMON_PORT = Number(process.env.PILOT_PORT ?? 4310);
const PREFERRED_KERNEL_PORT = Number(process.env.DISBOT_KERNEL_PORT ?? 4311);
const VITE_DEV_URL = process.env.DISBOT_WEB_URL ?? "http://127.0.0.1:5173";

let activeDaemonPort = PREFERRED_DAEMON_PORT;
let activeKernelPort = PREFERRED_KERNEL_PORT;
const getDaemonUrl = () => `http://127.0.0.1:${activeDaemonPort}`;

let mainWindow: BrowserWindow | null = null;
let daemonProc: ChildProcess | null = null;
let kernel: BrowserKernel | null = null;

async function isReachable(url: string, timeoutMs = 1200): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

async function isDisbotDaemonHealthy(baseUrl: string, timeoutMs = 1000): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) return false;
    const data = (await res.json().catch(() => null)) as { ok?: boolean; app?: string } | null;
    return Boolean(data?.ok && data?.app === "disbot-pilot");
  } catch {
    return false;
  }
}

function probeBind(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function isPortPairConflictFree(daemonPort: number, kernelPort: number): Promise<boolean> {
  const [dLoop, dAll, kLoop] = await Promise.all([
    probeBind("127.0.0.1", daemonPort),
    probeBind("0.0.0.0", daemonPort),
    probeBind("127.0.0.1", kernelPort),
  ]);
  return dLoop && dAll && kLoop;
}

async function resolveDaemonPorts(): Promise<{
  daemonPort: number;
  kernelPort: number;
  alreadyRunning: boolean;
}> {
  const preferredUrl = `http://127.0.0.1:${PREFERRED_DAEMON_PORT}`;
  if (await isDisbotDaemonHealthy(preferredUrl, 800)) {
    return {
      daemonPort: PREFERRED_DAEMON_PORT,
      kernelPort: PREFERRED_KERNEL_PORT,
      alreadyRunning: true,
    };
  }

  const candidatePairs: Array<[number, number]> = [
    [PREFERRED_DAEMON_PORT, PREFERRED_KERNEL_PORT],
    [4315, 4316],
    [4320, 4321],
    [4325, 4326],
    [4330, 4331],
    [4335, 4336],
  ];

  for (const [dPort, kPort] of candidatePairs) {
    if (await isDisbotDaemonHealthy(`http://127.0.0.1:${dPort}`, 450)) {
      return { daemonPort: dPort, kernelPort: kPort, alreadyRunning: true };
    }
    if (await isPortPairConflictFree(dPort, kPort)) {
      return { daemonPort: dPort, kernelPort: kPort, alreadyRunning: false };
    }
    console.warn(
      `[disbot-desktop] port ${dPort}/${kPort} is occupied by another process; trying next conflict-free pair...`,
    );
  }

  return {
    daemonPort: PREFERRED_DAEMON_PORT,
    kernelPort: PREFERRED_KERNEL_PORT,
    alreadyRunning: false,
  };
}

function writeDesktopRuntimeInfo(): void {
  try {
    const dir = path.join(os.homedir(), ".pilot");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "desktop-runtime.json"),
      JSON.stringify(
        {
          daemonPort: activeDaemonPort,
          kernelPort: activeKernelPort,
          daemonUrl: getDaemonUrl(),
          pid: process.pid,
          updatedAt: Date.now(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  } catch {
    // non-fatal
  }
}

async function ensureLocalDaemon(): Promise<void> {
  const resolved = await resolveDaemonPorts();
  activeDaemonPort = resolved.daemonPort;
  activeKernelPort = resolved.kernelPort;
  writeDesktopRuntimeInfo();

  if (resolved.alreadyRunning) {
    console.log(`[disbot-desktop] reusing healthy Disbot daemon at ${getDaemonUrl()}`);
    return;
  }

  const daemonEntry = app.isPackaged
    ? path.join(process.resourcesPath, "daemon/dist/index.mjs")
    : path.join(REPO_ROOT, "apps/daemon/dist/index.js");
  if (!fs.existsSync(daemonEntry)) {
    console.warn(`[disbot-desktop] daemon dist not found at ${daemonEntry}; waiting for external daemon`);
    return;
  }

  const daemonCwd = app.isPackaged ? process.resourcesPath : REPO_ROOT;
  const packagedEnv: Record<string, string> = app.isPackaged
    ? {
        DISBOT_WEB_DIST_DIR: path.join(process.resourcesPath, "web/dist"),
        DISBOT_CONSUMER_BRIDGE_BIN: path.join(
          process.resourcesPath,
          "daemon/native/phone-consumer-hid/bin/disbot-consumer-bridge",
        ),
      }
    : {};

  console.log(
    `[disbot-desktop] launching local Disbot daemon on ${getDaemonUrl()} (kernel=127.0.0.1:${activeKernelPort}, packaged=${app.isPackaged})`,
  );
  daemonProc = spawn(process.execPath, [daemonEntry], {
    cwd: daemonCwd,
    env: {
      ...process.env,
      ...packagedEnv,
      ELECTRON_RUN_AS_NODE: "1",
      PILOT_PORT: String(activeDaemonPort),
      DISBOT_DAEMON_PORT: String(activeDaemonPort),
      DISBOT_KERNEL_PORT: String(activeKernelPort),
    },
    stdio: "pipe",
  });

  daemonProc.stdout?.on("data", (d) => process.stdout.write(`[daemon] ${d}`));
  daemonProc.stderr?.on("data", (d) => process.stderr.write(`[daemon] ${d}`));

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await isDisbotDaemonHealthy(getDaemonUrl(), 300)) return;
    await new Promise((r) => setTimeout(r, 35));
  }
}

async function resolveRendererUrl(): Promise<string> {
  if (process.env.DISBOT_WEB_URL || process.env.DISBOT_DEV === "1") {
    if (await isReachable(VITE_DEV_URL, 400)) {
      return VITE_DEV_URL;
    }
  }
  return getDaemonUrl();
}

function registerIpcHandlers(bk: BrowserKernel): void {
  ipcMain.handle("disbot:web:syncBounds", (_e, payload: WebViewSyncPayload) =>
    bk.syncBounds(payload),
  );
  ipcMain.handle("disbot:web:hide", (_e, bindingId: string) => {
    bk.hideView(bindingId);
    return { ok: true };
  });
  ipcMain.handle("disbot:web:capturePreview", (_e, bindingId: string) =>
    bk.capturePreview(bindingId),
  );
  ipcMain.handle("disbot:web:destroy", (_e, bindingId: string) => {
    bk.destroyView(bindingId);
    return { ok: true };
  });
  ipcMain.handle("disbot:web:setOccluded", (_e, occluded: boolean) => {
    bk.setOccluded(Boolean(occluded));
    return { ok: true };
  });
  ipcMain.handle("disbot:web:navigate", (_e, bindingId: string, url: string) =>
    bk.navigate(bindingId, url),
  );
  ipcMain.handle(
    "disbot:web:action",
    (
      _e,
      bindingId: string,
      type:
        | "back"
        | "forward"
        | "reload"
        | "reload_hard"
        | "devtools"
        | "focus"
        | "zoom_in"
        | "zoom_out"
        | "zoom_reset",
    ) => bk.performAction(bindingId, type),
  );
  ipcMain.handle("disbot:web:newTab", (_e, bindingId: string, url?: string) =>
    bk.newTab(bindingId, url),
  );
  ipcMain.handle("disbot:web:selectTab", (_e, bindingId: string, tabId: string) =>
    bk.selectTab(bindingId, tabId),
  );
  ipcMain.handle("disbot:web:closeTab", (_e, bindingId: string, tabId?: string) =>
    bk.closeTab(bindingId, tabId),
  );
  ipcMain.handle("disbot:web:reopenTab", (_e, bindingId: string) =>
    bk.reopenClosedTab(bindingId),
  );
  ipcMain.handle(
    "disbot:web:find",
    (_e, bindingId: string, text: string, opts?: { forward?: boolean; findNext?: boolean }) => {
      bk.findInPage(bindingId, text, opts);
      return { ok: true };
    },
  );
  ipcMain.handle("disbot:web:stopFind", (_e, bindingId: string) => {
    bk.stopFindInPage(bindingId);
    return { ok: true };
  });
  ipcMain.handle("disbot:web:getState", (_e, bindingId: string) => bk.getState(bindingId));
  ipcMain.handle("disbot:web:listImportSources", () => listBrowserImportSources());
  ipcMain.handle("disbot:web:importCookies", (_e, sourceId: string, profileId?: string) =>
    importBrowserCookies(sourceId, profileId),
  );
  ipcMain.handle("disbot:cua:getWindowSourceId", async (_e, windowId: number) => {
    if (!Number.isFinite(windowId) || windowId <= 0) return null;
    const screenAccess =
      process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") : "granted";
    if (screenAccess !== "granted") {
      console.warn(`[disbot-desktop] desktopCapturer screen access status: ${screenAccess}`);
    }
    try {
      const sources = await desktopCapturer.getSources({
        types: ["window"],
        thumbnailSize: { width: 1, height: 1 },
      });
      const prefix = `window:${Math.round(windowId)}:`;
      const exact = sources.find((s) => s.id === `${prefix}0` || s.id.startsWith(prefix));
      return exact?.id ?? null;
    } catch (err) {
      console.warn("[disbot-desktop] desktopCapturer.getSources failed:", err);
      return null;
    }
  });
}

function setupApplicationMenu(bk: BrowserKernel): void {
  const isMac = process.platform === "darwin";

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac ? [{ role: "pasteAndMatchStyle" as const }] : []),
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Find in Page",
          accelerator: "CmdOrCtrl+F",
          click: () => bk.triggerShortcutOnActive("find"),
        },
      ],
    },
    {
      label: "Tab",
      submenu: [
        {
          label: "New Tab",
          accelerator: "CmdOrCtrl+T",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) bk.newTab(s.bindingId);
          },
        },
        {
          label: "Reopen Closed Tab",
          accelerator: "CmdOrCtrl+Shift+T",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) bk.reopenClosedTab(s.bindingId);
          },
        },
        {
          label: "Close Tab",
          accelerator: "CmdOrCtrl+W",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) bk.closeTab(s.bindingId);
            else mainWindow?.close();
          },
        },
        { type: "separator" },
        {
          label: "Next Tab",
          accelerator: isMac ? "Cmd+Alt+Right" : "Ctrl+Tab",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) bk.cycleTab(s.bindingId, 1);
          },
        },
        {
          label: "Previous Tab",
          accelerator: isMac ? "Cmd+Alt+Left" : "Ctrl+Shift+Tab",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) bk.cycleTab(s.bindingId, -1);
          },
        },
      ],
    },
    {
      label: "Navigate",
      submenu: [
        {
          label: "Back",
          accelerator: isMac ? "Cmd+[" : "Alt+Left",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "back");
          },
        },
        {
          label: "Forward",
          accelerator: isMac ? "Cmd+]" : "Alt+Right",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "forward");
          },
        },
        {
          label: "Reload Page",
          accelerator: "CmdOrCtrl+R",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "reload");
            else mainWindow?.webContents.reload();
          },
        },
        {
          label: "Hard Reload Page",
          accelerator: "CmdOrCtrl+Shift+R",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "reload_hard");
            else mainWindow?.webContents.reloadIgnoringCache();
          },
        },
        { type: "separator" },
        {
          label: "Focus Address Bar / Chat Input",
          accelerator: "CmdOrCtrl+L",
          click: () => {
            const active = bk.getFocusedOrActiveSurface();
            if (active) {
              bk.triggerShortcutOnActive("focus_url");
            } else if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.focus();
              mainWindow.webContents.send("disbot:web:shortcut", {
                bindingId: "",
                action: "focus_composer",
              });
            }
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Zoom In",
          accelerator: "CmdOrCtrl+Plus",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "zoom_in");
          },
        },
        {
          label: "Zoom Out",
          accelerator: "CmdOrCtrl+-",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "zoom_out");
          },
        },
        {
          label: "Actual Size",
          accelerator: "CmdOrCtrl+0",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "zoom_reset");
          },
        },
        { type: "separator" },
        {
          label: "Toggle Page DevTools",
          accelerator: isMac ? "Cmd+Alt+I" : "Ctrl+Shift+I",
          click: () => {
            const s = bk.getFocusedOrActiveSurface();
            if (s) void bk.performAction(s.bindingId, "devtools");
            else mainWindow?.webContents.toggleDevTools();
          },
        },
        {
          label: "Reload Disbot Shell",
          accelerator: "CmdOrCtrl+Alt+R",
          click: () => mainWindow?.webContents.reload(),
        },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac
          ? [{ type: "separator" as const }, { role: "front" as const }]
          : [{ role: "close" as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow(): Promise<void> {
  const isMac = process.platform === "darwin";

  mainWindow = new BrowserWindow({
    title: "Disbot",
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#0c0d10",
    titleBarStyle: isMac ? "hiddenInset" : "default",
    trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !kernel) return;
    const mod = isMac ? input.meta : input.control;
    const key = input.key.toLowerCase();
    const active = kernel.getFocusedOrActiveSurface();
    if (!active) return;

    if (mod && !input.shift && !input.alt && /^[1-9]$/.test(key)) {
      event.preventDefault();
      const num = Number(key);
      const idx = num === 9 ? active.tabs.length - 1 : num - 1;
      const target = active.tabs[idx];
      if (target) kernel.selectTab(active.bindingId, target.tabId);
      return;
    }

    if (input.control && key === "tab") {
      event.preventDefault();
      kernel.cycleTab(active.bindingId, input.shift ? -1 : 1);
    }
  });

  mainWindow.on("closed", () => {
    kernel?.destroyAll();
    mainWindow = null;
  });

  const targetUrl = await resolveRendererUrl();
  await mainWindow.loadURL(targetUrl);
}

app.setName("Disbot");

app.whenReady().then(async () => {
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(true);
  });

  await ensureLocalDaemon();

  const lastSyncedBindingMeta = new Map<string, string>();

  kernel = new BrowserKernel(
    () => mainWindow,
    (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("disbot:web:state", state);
      }
      if (state.url && !state.isLoading) {
        const metaKey = `${state.url}|${state.title}`;
        if (lastSyncedBindingMeta.get(state.bindingId) !== metaKey) {
          lastSyncedBindingMeta.set(state.bindingId, metaKey);
          void fetch(`${getDaemonUrl()}/api/surfaces/bindings/${encodeURIComponent(state.bindingId)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ currentUrl: state.url, title: state.title }),
          }).catch(() => {});
        }
      }
    },
    (shortcut) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("disbot:web:shortcut", shortcut);
      }
    },
    (findRes) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("disbot:web:findResult", findRes);
      }
    },
  );

  setupApplicationMenu(kernel);
  registerIpcHandlers(kernel);
  const kernelServer = startKernelBridgeServer(kernel, activeKernelPort);

  const shutdownCleanly = () => {
    kernel?.destroyAll();
    kernelServer.close();
    if (daemonProc && !daemonProc.killed) {
      daemonProc.kill("SIGTERM");
    }
  };

  app.on("before-quit", shutdownCleanly);
  process.on("SIGTERM", () => {
    shutdownCleanly();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    shutdownCleanly();
    process.exit(0);
  });

  await createMainWindow();
  setTimeout(() => {
    kernel?.warmRestorePersistedTabs(3);
  }, 450);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
