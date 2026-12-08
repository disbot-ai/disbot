import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, type MenuItemConstructorOptions } from "electron";
import { BrowserKernel, type WebViewSyncPayload } from "./browserKernel.js";
import { startKernelBridgeServer } from "./kernelServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const DAEMON_PORT = Number(process.env.PILOT_PORT ?? 4310);
const KERNEL_PORT = Number(process.env.DISBOT_KERNEL_PORT ?? 4311);
const VITE_DEV_URL = process.env.DISBOT_WEB_URL ?? "http://127.0.0.1:5173";
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;

let mainWindow: BrowserWindow | null = null;
let daemonProc: ChildProcess | null = null;
let kernel: BrowserKernel | null = null;

async function isReachable(url: string, timeoutMs = 1200): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok || res.status < 500;
  } catch {
    return false;
  }
}

async function ensureLocalDaemon(): Promise<void> {
  if (await isReachable(`${DAEMON_URL}/api/health`, 1000)) {
    return;
  }

  const daemonEntry = path.join(REPO_ROOT, "apps/daemon/dist/index.js");
  if (!fs.existsSync(daemonEntry)) {
    console.warn(`[disbot-desktop] daemon dist not found at ${daemonEntry}; waiting for external daemon`);
    return;
  }

  daemonProc = spawn(process.execPath, [daemonEntry], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PILOT_PORT: String(DAEMON_PORT),
      DISBOT_KERNEL_PORT: String(KERNEL_PORT),
    },
    stdio: "pipe",
  });

  daemonProc.stdout?.on("data", (d) => process.stdout.write(`[daemon] ${d}`));
  daemonProc.stderr?.on("data", (d) => process.stderr.write(`[daemon] ${d}`));

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await isReachable(`${DAEMON_URL}/api/health`, 600)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function resolveRendererUrl(): Promise<string> {
  if (await isReachable(VITE_DEV_URL, 700)) {
    return VITE_DEV_URL;
  }
  return DAEMON_URL;
}

function registerIpcHandlers(bk: BrowserKernel): void {
  ipcMain.handle("disbot:web:syncBounds", (_e, payload: WebViewSyncPayload) =>
    bk.syncBounds(payload),
  );
  ipcMain.handle("disbot:web:hide", (_e, bindingId: string) => {
    bk.hideView(bindingId);
    return { ok: true };
  });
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
          label: "Focus Address Bar",
          accelerator: "CmdOrCtrl+L",
          click: () => bk.triggerShortcutOnActive("focus_url"),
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
  await ensureLocalDaemon();

  kernel = new BrowserKernel(
    () => mainWindow,
    (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("disbot:web:state", state);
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
  const kernelServer = startKernelBridgeServer(kernel, KERNEL_PORT);

  app.on("before-quit", () => {
    kernel?.destroyAll();
    kernelServer.close();
    if (daemonProc && !daemonProc.killed) {
      daemonProc.kill("SIGTERM");
    }
  });

  await createMainWindow();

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
