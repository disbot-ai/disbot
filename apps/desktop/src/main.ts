import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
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
    (_e, bindingId: string, type: "back" | "forward" | "reload" | "devtools" | "focus") =>
      bk.performAction(bindingId, type),
  );
  ipcMain.handle("disbot:web:getState", (_e, bindingId: string) => bk.getState(bindingId));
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
  );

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
