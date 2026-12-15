import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  ApprovalDecision,
  CreateThreadRequest,
  HandoffThreadRequest,
  InlineReviewComment,
  PromptAttachment,
  ProviderId,
  SurfacePolicy,
  WsClientMessage,
  WsServerMessage,
} from "@pilot/contracts";
import { AdapterRegistry } from "./adapters/registry.js";
import { ProviderAuthManager } from "./auth.js";
import { PilotDb } from "./db.js";
import { DisbotDeviceRegistry } from "./devices.js";
import { serveMobileApp } from "./mobile-app.js";
import { dispatchRemoteDesktopInput, type RemoteDesktopInputPayload } from "./remote-desktop.js";
import {
  createNewSkill,
  deleteMcpServer,
  deleteSkill,
  listUnifiedMcpServers,
  listUnifiedSkills,
  readSkillMarkdown,
  saveSkillMarkdown,
  syncMcpServersBatch,
  syncMcpServerToHarness,
  syncSkillsBatch,
  syncSkillToHarness,
  upsertMcpServer,
  type ExtensionHarness,
} from "./extensions.js";
import {
  createMemoryEntry,
  deleteMemoryFile,
  listUnifiedMemories,
  promoteMemoryToShared,
  readMemoryContent,
  saveMemoryContent,
  syncMemoryToProjectAgentsMd,
  syncSharedMemoryToHarness,
} from "./memory.js";
import { handleSurfaceMcpRequest } from "./mcp-bridge.js";
import { resolveAllowedMediaFile, savePromptAttachment } from "./media.js";
import { PilotOrchestrator } from "./orchestrator.js";
import { PtyTerminalManager } from "./pty-terminals.js";
import {
  captureCuaWindowPreview,
  encodeCuaTargetId,
  focusCuaWindow,
  getCuaAppIconPng,
  listCuaWindows,
  scrollCuaWindow,
} from "./surfaces/desktop-cua.js";
import { livecapDaemon, MAIN_DISPLAY_STREAM_ID } from "./surfaces/livecap-daemon.js";
import { getUnreadByBundle } from "./surfaces/app-status.js";
import {
  getAppIconByName,
  getAppIconByPath,
  listInstalledApps,
  openInstalledApp,
} from "./surfaces/launchpad.js";
import {
  PhoneOwnershipLockedError,
  bootstrapRunnerDaemon,
  getLanIp,
  getPhoneLiveProbe,
  getPhoneStatus,
  getRunnerSetupReadiness,
  listPhoneApps,
  listPhoneFlows,
  proxyPhoneAppIcon,
  proxyPhoneMjpegStream,
  proxyPhoneScreenshot,
  savePhoneScreenshotToDesktop,
  sendPhoneInput,
  setPhoneMode,
  setPhoneTakeover,
  type PhoneTakeoverAction,
} from "./surfaces/phone-iphone.js";
import {
  abortConsumerPhoneAgent,
  calibrateConsumerPhone,
  cleanConsumerStalePairing,
  clearConsumerField,
  consumerPhoneBridge,
  extractConsumerScreenElements,
  forgetConsumerPhone,
  getConsumerPhoneStatus,
  openConsumerApp,
  popConsumerAssistiveTouch,
  prepareConsumerPhone,
  probeConsumerAbs,
  proxyConsumerPhoneScreenshot,
  proxyConsumerPhoneStream,
  sendConsumerAirDropCard,
  sendConsumerPhoneInput,
  sendConsumerPhonePointer,
  setConsumerMacControl,
  setConsumerPhoneTakeover,
  setConsumerPointerMode,
  startConsumerInAppPair,
  stopConsumerDiscoverable,
  updateConsumerIosTelemetry,
  type ConsumerInputPayload,
  type ConsumerPointerPayload,
} from "./surfaces/phone-consumer.js";
import {
  getProvisionJobState,
  startAutoRenewScheduler,
  startGuidedProvision,
} from "./surfaces/phone-provisioner.js";
import { SurfaceRegistry } from "./surfaces/registry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR =
  process.env.DISBOT_WEB_DIST_DIR || path.resolve(__dirname, "../../web/dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

export interface DaemonOptions {
  host?: string;
  port?: number;
  dbPath?: string;
  authToken?: string;
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : "";
  return (raw ? JSON.parse(raw) : {}) as T;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderCameraConnectHtml(params: {
  deepLinkUrl: string;
  code: string;
  btName: string;
  host: string;
}): string {
  const safeHref = escapeHtml(params.deepLinkUrl);
  const safeJsUrl = JSON.stringify(params.deepLinkUrl);
  const formattedCode =
    params.code.length === 6 ? `${params.code.slice(0, 3)} ${params.code.slice(3)}` : params.code;
  const safeCode = escapeHtml(formattedCode || "------");
  const safeBtName = escapeHtml(params.btName || "Mac");
  const safeHost = escapeHtml(params.host);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>连接 Disbot Mac 工作台</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 18px;
      background: #0d0e11;
      color: #f3f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 390px;
      background: #17191f;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 22px;
      padding: 28px 22px 24px;
      text-align: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 500;
      color: #86efac;
      background: rgba(34, 197, 94, 0.14);
      margin-bottom: 16px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #22c55e;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 21px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    p.sub {
      margin: 0 0 22px;
      font-size: 14px;
      line-height: 1.5;
      color: #9ca3af;
    }
    a.cta {
      display: block;
      width: 100%;
      padding: 14px 18px;
      border-radius: 14px;
      background: #f9fafb;
      color: #111216;
      font-size: 16px;
      font-weight: 600;
      text-decoration: none;
      margin-bottom: 18px;
    }
    .meta {
      background: #111318;
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 14px;
      padding: 12px 14px;
      text-align: left;
      font-size: 13px;
      color: #9ca3af;
      display: grid;
      gap: 6px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
    }
    .val {
      color: #e5e7eb;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }
    .tip {
      margin: 16px 0 0;
      font-size: 12px;
      line-height: 1.55;
      color: #6b7280;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge"><span class="dot"></span>同一局域网已就绪</div>
    <h1>正在打开 Disbot</h1>
    <p class="sub">自动将此 iPhone 连接到 <strong>${safeBtName}</strong>，随后点一下「开启屏幕共享」即可。</p>
    <a class="cta" id="openBtn" href="${safeHref}">打开 Disbot 一键连接</a>
    <div class="meta">
      <div class="row"><span>配对码</span><span class="val">${safeCode}</span></div>
      <div class="row"><span>Mac 蓝牙名</span><span class="val">${safeBtName}</span></div>
      <div class="row"><span>局域网地址</span><span class="val">${safeHost}</span></div>
    </div>
    <p class="tip">若未自动跳转，请点击上方按钮；若尚未安装 Disbot iOS App，请先在 iPhone 上安装 Disbot 后重新扫码。</p>
  </main>
  <script>
    (function () {
      var target = ${safeJsUrl};
      try { window.location.replace(target); } catch (e) {}
    })();
  </script>
</body>
</html>`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
  });
  res.end(JSON.stringify(body));
}

export async function startPilotDaemon(opts: DaemonOptions = {}) {
  const host = opts.host ?? process.env.PILOT_HOST ?? "0.0.0.0";
  const port = opts.port ?? Number(process.env.PILOT_PORT ?? 4310);
  const authToken = opts.authToken ?? process.env.PILOT_TOKEN ?? "";
  const dbPath =
    opts.dbPath ??
    process.env.PILOT_DB_PATH ??
    path.join(os.homedir(), ".pilot", "pilot.db");

  const db = new PilotDb(dbPath);
  db.resetOrphanedRunState();
  const deviceRegistry = new DisbotDeviceRegistry();
  const adapters = new AdapterRegistry(db);

  const clients = new Set<WebSocket>();
  const surfaceSubscribers = new Map<string, Set<WebSocket>>();

  const broadcast = (msg: WsServerMessage) => {
    const text = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(text);
    }
  };

  const ptyTerminals = new PtyTerminalManager({
    onOutput: (threadId, data, running) => {
      broadcast({ type: "pty.output", threadId, data, running });
    },
    onExit: (threadId, exitCode) => {
      broadcast({ type: "pty.exit", threadId, exitCode });
    },
  });

  // Warm up provider/model detection cache asynchronously in background and push fresh status over WS
  void adapters
    .detectAll()
    .then((providers) => broadcast({ type: "providers.updated", providers }))
    .catch(() => {});

  let orchestrator!: PilotOrchestrator;

  const surfaces = new SurfaceRegistry(db, {
    onBindingUpdated: (binding) => {
      if (binding.controlOwner === "agent" && orchestrator) {
        orchestrator.clearSurfaceHandoffs(binding.threadId);
      }
      broadcast({ type: "surface.binding_updated", binding });
      const thread = db.getThread(binding.threadId);
      if (thread) {
        thread.surfaces = thread.surfaces.map((s) =>
          s.bindingId === binding.bindingId ? binding : s,
        );
        broadcast({ type: "thread.updated", thread });
      }
    },
    onBindingRemoved: (binding) => {
      const thread = db.getThread(binding.threadId);
      if (thread) {
        broadcast({ type: "thread.updated", thread });
      }
    },
    onFrame: (frame) => {
      const subs = surfaceSubscribers.get(frame.bindingId);
      if (!subs || subs.size === 0) return;
      const text = JSON.stringify({ type: "surface.frame", frame } satisfies WsServerMessage);
      for (const ws of subs) {
        if (ws.readyState === ws.OPEN) ws.send(text);
      }
    },
    onTerminalData: (chunk) => {
      const subs = surfaceSubscribers.get(chunk.bindingId);
      if (!subs || subs.size === 0) return;
      const text = JSON.stringify({
        type: "surface.terminal_data",
        chunk,
      } satisfies WsServerMessage);
      for (const ws of subs) {
        if (ws.readyState === ws.OPEN) ws.send(text);
      }
    },
    onHandoffRequested: (binding, reason) => {
      orchestrator.onSurfaceHandoffRequested(binding, reason);
    },
  });

  const daemonBaseUrl = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  void surfaces.detectAll().catch(() => {});
  orchestrator = new PilotOrchestrator(db, adapters, surfaces, daemonBaseUrl, broadcast);
  const authManager = new ProviderAuthManager(adapters, daemonBaseUrl, async () => {
    const updated = await adapters.detectAll(true);
    broadcast({ type: "providers.updated", providers: updated });
  });

  const isLoopbackReq = (req: IncomingMessage): boolean => {
    const addr = req.socket.remoteAddress || "";
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  };

  const extractDeviceToken = (req: IncomingMessage, url: URL): string | null => {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) {
      const tok = auth.slice(7).trim();
      if (tok) return tok;
    }
    const queryTok = url.searchParams.get("deviceToken") || url.searchParams.get("token");
    if (queryTok) return queryTok;
    const cookieHeader = req.headers.cookie;
    if (cookieHeader) {
      for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        if (k === "disbot_device") {
          return decodeURIComponent(part.slice(idx + 1).trim());
        }
      }
    }
    return null;
  };

  const isAuthorized = (req: IncomingMessage, url: URL): boolean => {
    const devTok = extractDeviceToken(req, url);
    if (authToken) {
      const header = req.headers.authorization;
      const queryToken = url.searchParams.get("token");
      if (header === `Bearer ${authToken}` || queryToken === authToken) return true;
      return Boolean(deviceRegistry.verifyDeviceToken(devTok));
    }
    if (isLoopbackReq(req)) return true;
    return Boolean(deviceRegistry.verifyDeviceToken(devTok));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", daemonBaseUrl);

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        "access-control-allow-headers": "content-type,authorization",
      });
      res.end();
      return;
    }

    // Mobile Companion Web App (/m) — accessible over LAN for QR pairing & authenticated control
    if (req.method === "GET" && (url.pathname === "/m" || url.pathname === "/m/")) {
      serveMobileApp(res);
      return;
    }

    // Public iPhone System Camera 1-QR Landing Page (/connect) — auto-redirects into disbot://pair
    if (req.method === "GET" && (url.pathname === "/connect" || url.pathname === "/connect/")) {
      const lanIp = getLanIp() || "127.0.0.1";
      const consumer = await getConsumerPhoneStatus(false).catch(() => null);
      const code = (url.searchParams.get("code") || "").trim();
      const bridgeIp = (url.searchParams.get("bridgeIp") || lanIp).trim();
      const bridgePortRaw = Number(url.searchParams.get("bridgePort") || consumer?.awdlTcpPort || 19202);
      const bridgePort = Number.isFinite(bridgePortRaw) && bridgePortRaw > 0 ? bridgePortRaw : 19202;
      const btName = (
        url.searchParams.get("btName") ||
        consumer?.btName ||
        consumer?.macName ||
        "Mac"
      ).trim();
      const reqHost = (url.searchParams.get("host") || req.headers.host || `${lanIp}:${port}`).trim();
      const deepLinkUrl =
        `disbot://pair?host=${encodeURIComponent(reqHost)}` +
        `&code=${encodeURIComponent(code)}` +
        `&bridgeIp=${encodeURIComponent(bridgeIp)}` +
        `&bridgePort=${bridgePort}` +
        `&btName=${encodeURIComponent(btName)}`;
      const html = renderCameraConnectHtml({
        deepLinkUrl,
        code,
        btName,
        host: reqHost,
      });
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store, no-cache, must-revalidate",
      });
      res.end(html);
      return;
    }

    // Public LAN Mobile Pairing & Session Probe endpoints (strictly scoped)
    if (req.method === "GET" && url.pathname === "/api/mobile/session") {
      const tok = extractDeviceToken(req, url);
      const matched = deviceRegistry.verifyDeviceToken(tok);
      const hostDev = deviceRegistry.getHostDevice(port);
      if (matched || isLoopbackReq(req)) {
        return sendJson(res, 200, {
          authenticated: true,
          host: hostDev,
          device: matched,
        });
      }
      return sendJson(res, 200, {
        authenticated: false,
        host: { name: hostDev.name, platform: hostDev.platform },
      });
    }

    if (req.method === "POST" && url.pathname === "/api/phone/consumer/ios-telemetry") {
      try {
        const body = await readJsonBody<{
          assistiveTouchRunning?: boolean | null;
          deviceName?: string;
        }>(req);
        const updated = await updateConsumerIosTelemetry(body);
        return sendJson(res, 200, updated);
      } catch (err) {
        return sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid telemetry payload",
        });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/phone/consumer/start-in-app-pair") {
      try {
        const body = await readJsonBody<{
          deviceName?: string;
          targetDeviceName?: string;
          assistiveTouchRunning?: boolean | null;
        }>(req).catch(
          () =>
            ({}) as {
              deviceName?: string;
              targetDeviceName?: string;
              assistiveTouchRunning?: boolean | null;
            },
        );
        const started = await startConsumerInAppPair(body);
        return sendJson(res, 200, started);
      } catch (err) {
        return sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to start in-app pair",
        });
      }
    }

    // Read-only consumer bridge status probe for iOS Disbot.app over LAN (e.g. post-BLE HID poll)
    if (req.method === "GET" && url.pathname === "/api/phone/consumer/status" && !isAuthorized(req, url)) {
      const status = await getConsumerPhoneStatus(false);
      return sendJson(res, 200, status);
    }
    if (req.method === "POST" && url.pathname === "/api/phone/consumer/mac-control" && !isAuthorized(req, url)) {
      const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({} as { enabled?: boolean }));
      // Allow iPhone companion app on LAN to immediately reclaim phone keyboard (`enabled: false`)
      if (body.enabled === false) {
        await setConsumerPhoneTakeover("release", null).catch(() => null);
        return sendJson(res, 200, await setConsumerMacControl(false));
      }
      return sendJson(res, 401, { ok: false, error: "Unauthorized" });
    }

    if (req.method === "POST" && url.pathname === "/api/mobile/pair/claim") {
      try {
        const body = await readJsonBody<{ token?: string; code?: string; deviceName?: string }>(req);
        const claimed = deviceRegistry.claimPairing({
          token: body.token,
          code: body.code,
          deviceName: body.deviceName,
          userAgent: req.headers["user-agent"] || "",
          port,
        });
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "set-cookie": `disbot_device=${encodeURIComponent(claimed.deviceToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        });
        res.end(JSON.stringify({ ok: true, ...claimed }));
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "配对失败",
        });
      }
      return;
    }

    // Local MCP bridge for agent subprocesses (/mcp/:threadId) — loopback only
    const mcpMatch = /^\/mcp\/([^/]+)$/.exec(url.pathname);
    if (mcpMatch) {
      if (!isLoopbackReq(req)) {
        return sendJson(res, 403, { error: "MCP bridge is local-only" });
      }
      await handleSurfaceMcpRequest(
        decodeURIComponent(mcpMatch[1]!),
        req,
        res,
        surfaces,
        deviceRegistry,
      );
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/health" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          app: "disbot-pilot",
          version: "0.1.0",
          telemetry: false,
        });
      }
      if (!isAuthorized(req, url)) {
        return sendJson(res, 401, { error: "Unauthorized" });
      }
      try {
        if (req.method === "GET" && url.pathname === "/api/health") {
          return sendJson(res, 200, {
            ok: true,
            app: "disbot-pilot",
            version: "0.1.0",
            telemetry: false,
          });
        }

        if (req.method === "GET" && url.pathname === "/api/media") {
          const rawPath = url.searchParams.get("path") ?? "";
          const resolved = resolveAllowedMediaFile(rawPath);
          if (!resolved.ok) {
            return sendJson(res, resolved.status, { error: resolved.error });
          }
          const buf = fs.readFileSync(resolved.realPath);
          res.writeHead(200, {
            "content-type": resolved.mimeType,
            "content-length": String(buf.length),
            "cache-control": "private, max-age=3600",
            "x-content-type-options": "nosniff",
            "access-control-allow-origin": "*",
          });
          res.end(buf);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/attachments") {
          try {
            const body = await readJsonBody<{
              name?: string;
              mimeType: string;
              dataBase64: string;
            }>(req);
            const attachment = savePromptAttachment(body);
            return sendJson(res, 201, { ok: true, attachment });
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (req.method === "GET" && url.pathname === "/api/bootstrap") {
          const forceRefresh = url.searchParams.get("refresh") === "1";
          const [providers, surfaceAdapters] = forceRefresh
            ? await Promise.all([adapters.detectAll(true), surfaces.detectAll(true)])
            : [
                adapters.getSnapshot((fresh) =>
                  broadcast({ type: "providers.updated", providers: fresh }),
                ),
                surfaces.getSnapshot(),
              ];
          const cwd = process.env.INIT_CWD || path.resolve(__dirname, "../../..");
          return sendJson(res, 200, {
            version: "0.1.0",
            defaultCwd: cwd,
            providers,
            surfaces: surfaceAdapters,
            threads: orchestrator.listThreads(),
            pendingApprovals: db.listPendingApprovals(),
          });
        }

        if (req.method === "POST" && url.pathname === "/api/providers/refresh") {
          const providers = await adapters.detectAll(true);
          broadcast({ type: "providers.updated", providers });
          return sendJson(res, 200, { providers });
        }

        const authStartMatch = /^\/api\/providers\/([^/]+)\/auth\/start$/.exec(url.pathname);
        if (req.method === "POST" && authStartMatch) {
          const provider = decodeURIComponent(authStartMatch[1]!) as ProviderId;
          const body = await readJsonBody<{ mode?: "disbot-web" | "system-browser" }>(req);
          const session = await authManager.startBrowserLogin(provider, body);
          return sendJson(res, 200, { session });
        }

        const authCompleteMatch = /^\/api\/providers\/([^/]+)\/auth\/complete$/.exec(url.pathname);
        if (req.method === "POST" && authCompleteMatch) {
          const body = await readJsonBody<{ sessionId: string; codeOrUrl: string }>(req);
          const session = await authManager.completeAuth(body.sessionId, body.codeOrUrl);
          const providers =
            session.status === "completed" ? await adapters.detectAll(true) : undefined;
          return sendJson(res, 200, { session, providers });
        }

        const authSysMatch = /^\/api\/providers\/([^/]+)\/auth\/system-browser$/.exec(url.pathname);
        if (req.method === "POST" && authSysMatch) {
          const body = await readJsonBody<{ sessionId: string }>(req);
          const session = await authManager.openInSystemBrowser(body.sessionId);
          return sendJson(res, 200, { session });
        }

        const authCancelMatch = /^\/api\/providers\/([^/]+)\/auth\/cancel$/.exec(url.pathname);
        if (req.method === "POST" && authCancelMatch) {
          const body = await readJsonBody<{ sessionId: string }>(req);
          await authManager.cancelAuth(body.sessionId);
          return sendJson(res, 200, { ok: true });
        }

        const authGetMatch = /^\/api\/providers\/([^/]+)\/auth\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && authGetMatch) {
          const session = authManager.getSession(decodeURIComponent(authGetMatch[2]!));
          if (!session) return sendJson(res, 404, { error: "Auth session not found" });
          return sendJson(res, 200, { session });
        }

        if (req.method === "POST" && url.pathname === "/api/personal-agent") {
          const body = await readJsonBody<{
            provider?: "claude" | "codex" | "antigravity";
            createNew?: boolean;
            title?: string;
          }>(req);
          if (!body.createNew) {
            const existing = db.getThread("thr_personal");
            if (existing) return sendJson(res, 200, { thread: existing });
          }
          const detected = adapters.getSnapshot();
          const chosen =
            body.provider ??
            detected.find((p) => p.installed)?.id ??
            "claude";
          const thread = await orchestrator.createThread(
            {
              kind: "personal",
              title: body.title,
              provider: chosen,
              repoRoot: os.homedir(),
              createWorktree: false,
            },
            body.createNew ? undefined : { fixedId: "thr_personal" },
          );
          return sendJson(res, 201, { thread });
        }

        if (req.method === "GET" && url.pathname === "/api/threads") {
          return sendJson(res, 200, { threads: orchestrator.listThreads() });
        }

        if (req.method === "POST" && url.pathname === "/api/threads") {
          const body = await readJsonBody<CreateThreadRequest>(req);
          const thread = await orchestrator.createThread(body);
          return sendJson(res, 201, { thread });
        }

        const threadEventsMatch = /^\/api\/threads\/([^/]+)\/events$/.exec(url.pathname);
        if (req.method === "GET" && threadEventsMatch) {
          const threadId = decodeURIComponent(threadEventsMatch[1]!);
          return sendJson(res, 200, { events: db.listEvents(threadId) });
        }

        const threadMsgMatch = /^\/api\/threads\/([^/]+)\/messages$/.exec(url.pathname);
        if (req.method === "POST" && threadMsgMatch) {
          const threadId = decodeURIComponent(threadMsgMatch[1]!);
          const body = await readJsonBody<{
            prompt?: string;
            attachments?: PromptAttachment[];
            model?: string;
            effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
            permissionMode?: "default" | "acceptEdits" | "plan" | "bypass";
            forceSteer?: boolean;
          }>(req);
          const result = await orchestrator.enqueueOrStartMessage(threadId, body.prompt ?? "", {
            attachments: body.attachments,
            model: body.model,
            effort: body.effort,
            permissionMode: body.permissionMode,
            forceSteer: body.forceSteer,
          });
          return sendJson(res, result.queued ? 200 : 202, {
            ok: true,
            queued: result.queued,
            ...(result.queuedMessage ? { queuedMessage: result.queuedMessage } : {}),
            thread: result.thread,
          });
        }

        const threadQueueMatch = /^\/api\/threads\/([^/]+)\/queue$/.exec(url.pathname);
        if (req.method === "GET" && threadQueueMatch) {
          const threadId = decodeURIComponent(threadQueueMatch[1]!);
          return sendJson(res, 200, { queue: orchestrator.getQueue(threadId) });
        }

        const threadQueueSteerMatch = /^\/api\/threads\/([^/]+)\/queue\/([^/]+)\/steer$/.exec(
          url.pathname,
        );
        if (req.method === "POST" && threadQueueSteerMatch) {
          const threadId = decodeURIComponent(threadQueueSteerMatch[1]!);
          const msgId = decodeURIComponent(threadQueueSteerMatch[2]!);
          const result = await orchestrator.steerQueuedMessage(threadId, msgId);
          return sendJson(res, result.ok ? 200 : 404, result);
        }

        const threadQueueItemMatch = /^\/api\/threads\/([^/]+)\/queue\/([^/]+)$/.exec(url.pathname);
        if (req.method === "DELETE" && threadQueueItemMatch) {
          const threadId = decodeURIComponent(threadQueueItemMatch[1]!);
          const msgId = decodeURIComponent(threadQueueItemMatch[2]!);
          const result = orchestrator.removeQueuedMessage(threadId, msgId);
          return sendJson(res, result.ok ? 200 : 404, result);
        }

        const threadInterruptMatch = /^\/api\/threads\/([^/]+)\/interrupt$/.exec(url.pathname);
        if (req.method === "POST" && threadInterruptMatch) {
          await orchestrator.interruptThread(decodeURIComponent(threadInterruptMatch[1]!));
          return sendJson(res, 200, { ok: true });
        }

        const threadWarmupMatch = /^\/api\/threads\/([^/]+)\/warmup$/.exec(url.pathname);
        if (req.method === "POST" && threadWarmupMatch) {
          const tid = decodeURIComponent(threadWarmupMatch[1]!);
          void orchestrator.warmupThread(tid).catch(() => {});
          return sendJson(res, 202, { ok: true });
        }

        const threadDiffMatch = /^\/api\/threads\/([^/]+)\/diff$/.exec(url.pathname);
        if (req.method === "GET" && threadDiffMatch) {
          const diff = await orchestrator.getDiff(decodeURIComponent(threadDiffMatch[1]!));
          return sendJson(res, 200, { diff });
        }

        const threadCheckpointsMatch = /^\/api\/threads\/([^/]+)\/checkpoints$/.exec(url.pathname);
        if (req.method === "GET" && threadCheckpointsMatch) {
          const threadId = decodeURIComponent(threadCheckpointsMatch[1]!);
          return sendJson(res, 200, { checkpoints: orchestrator.listCheckpoints(threadId) });
        }

        const threadCheckpointRestoreMatch =
          /^\/api\/threads\/([^/]+)\/checkpoints\/([^/]+)\/restore$/.exec(url.pathname);
        if (req.method === "POST" && threadCheckpointRestoreMatch) {
          const threadId = decodeURIComponent(threadCheckpointRestoreMatch[1]!);
          const turnId = decodeURIComponent(threadCheckpointRestoreMatch[2]!);
          const body = await readJsonBody<{ mode?: "before" | "after" }>(req).catch(
            () => ({} as { mode?: "before" | "after" }),
          );
          const mode = body.mode === "after" ? "after" : "before";
          const result = await orchestrator.restoreCheckpoint(threadId, turnId, mode);
          return sendJson(res, 200, result);
        }

        const threadPtyMatch = /^\/api\/threads\/([^/]+)\/pty$/.exec(url.pathname);
        if (req.method === "GET" && threadPtyMatch) {
          const threadId = decodeURIComponent(threadPtyMatch[1]!);
          return sendJson(res, 200, { status: ptyTerminals.getStatus(threadId) });
        }

        const threadReviewMatch = /^\/api\/threads\/([^/]+)\/review$/.exec(url.pathname);
        if (req.method === "POST" && threadReviewMatch) {
          const threadId = decodeURIComponent(threadReviewMatch[1]!);
          const { comments, generalNote } = await readJsonBody<{
            comments: InlineReviewComment[];
            generalNote?: string;
          }>(req);
          void orchestrator.sendReviewFeedback(threadId, comments, generalNote);
          return sendJson(res, 202, { ok: true });
        }

        const threadHandoffMatch = /^\/api\/threads\/([^/]+)\/handoff$/.exec(url.pathname);
        if (req.method === "POST" && threadHandoffMatch) {
          const threadId = decodeURIComponent(threadHandoffMatch[1]!);
          const body = await readJsonBody<HandoffThreadRequest>(req);
          const thread = await orchestrator.handoffThread(threadId, body);
          return sendJson(res, 200, { thread });
        }

        const threadCommitMatch = /^\/api\/threads\/([^/]+)\/commit$/.exec(url.pathname);
        if (req.method === "POST" && threadCommitMatch) {
          const threadId = decodeURIComponent(threadCommitMatch[1]!);
          const { message } = await readJsonBody<{ message: string }>(req);
          const result = await orchestrator.commitThread(threadId, message);
          return sendJson(res, 200, result);
        }

        const threadMergeMatch = /^\/api\/threads\/([^/]+)\/merge$/.exec(url.pathname);
        if (req.method === "POST" && threadMergeMatch) {
          const threadId = decodeURIComponent(threadMergeMatch[1]!);
          const { commitMessage, cleanup } = await readJsonBody<{
            commitMessage: string;
            cleanup?: boolean;
          }>(req);
          const result = await orchestrator.mergeWorktree(threadId, commitMessage, cleanup ?? true);
          return sendJson(res, 200, result);
        }

        const threadDeleteMatch = /^\/api\/threads\/([^/]+)$/.exec(url.pathname);
        if (req.method === "PATCH" && threadDeleteMatch) {
          const threadId = decodeURIComponent(threadDeleteMatch[1]!);
          const patch = await readJsonBody<{ title?: string; taskGroup?: string | null }>(req);
          const updated = db.updateThread(threadId, patch);
          if (!updated) return sendJson(res, 404, { error: "Thread not found" });
          broadcast({ type: "thread.updated", thread: updated });
          return sendJson(res, 200, { thread: updated });
        }
        if (req.method === "DELETE" && threadDeleteMatch) {
          const threadId = decodeURIComponent(threadDeleteMatch[1]!);
          ptyTerminals.kill(threadId);
          await orchestrator.deleteThread(threadId, url.searchParams.get("cleanup") !== "false");
          return sendJson(res, 200, { ok: true });
        }

        const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(url.pathname);
        if (req.method === "POST" && approvalMatch) {
          const approvalId = decodeURIComponent(approvalMatch[1]!);
          const { decision } = await readJsonBody<{ decision: ApprovalDecision }>(req);
          await orchestrator.resolveApproval(approvalId, decision);
          return sendJson(res, 200, { ok: true });
        }

        // Unified Surface endpoints
        const surfaceTargetsMatch = /^\/api\/surfaces\/([^/]+)\/targets$/.exec(url.pathname);
        if (req.method === "GET" && surfaceTargetsMatch) {
          const adapterId = decodeURIComponent(surfaceTargetsMatch[1]!);
          const cwd = url.searchParams.get("cwd") ?? undefined;
          const forceRefresh = url.searchParams.get("refresh") === "1";
          const targets = await surfaces.listTargets(adapterId, { cwd, forceRefresh });
          if (adapterId === "cua-desktop") {
            const wids = targets
              .map((t) => Number(/^cua:\d+:(\d+)$/.exec(t.targetId)?.[1] ?? 0))
              .filter((n) => n > 0);
            livecapDaemon.warmup(wids);
            if (wids.length > 0) {
              void surfaces.pruneDeadDesktopBindings(new Set(wids)).catch(() => {});
            }
          }
          return sendJson(res, 200, { targets });
        }

        if (req.method === "GET" && url.pathname === "/api/surfaces/cua-desktop/icon") {
          const bundlePath = url.searchParams.get("path");
          const pid = Number(url.searchParams.get("pid"));
          const appName = url.searchParams.get("name") ?? "";
          if (!bundlePath && (!Number.isFinite(pid) || pid <= 0) && !appName.trim()) {
            res.writeHead(400);
            res.end();
            return;
          }
          let png: Buffer | null = null;
          if (bundlePath) {
            png = await getAppIconByPath(bundlePath);
          } else {
            if (Number.isFinite(pid) && pid > 0) {
              png = await getCuaAppIconPng(pid);
            }
            if (!png && appName.trim()) {
              png = await getAppIconByName(appName);
            }
          }
          if (!png) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, {
            "content-type": "image/png",
            "cache-control": "public, max-age=86400",
          });
          res.end(png);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/surfaces/cua-desktop/apps") {
          const apps = await listInstalledApps(url.searchParams.get("refresh") === "1");
          const running = apps
            .filter((a): a is typeof a & { pid: number } => typeof a.pid === "number")
            .map((a) => ({ pid: a.pid, bundlePath: a.bundlePath }));
          const unread = await getUnreadByBundle(running);
          return sendJson(res, 200, {
            apps: apps.map((a) => ({ ...a, badge: unread[a.bundlePath] })),
          });
        }

        if (req.method === "POST" && url.pathname === "/api/surfaces/cua-desktop/open") {
          const body = await readJsonBody<{ bundlePath: string }>(req);
          if (typeof body.bundlePath !== "string") {
            return sendJson(res, 400, { error: "Invalid bundlePath" });
          }
          return sendJson(res, 200, await openInstalledApp(body.bundlePath));
        }

        if (req.method === "POST" && url.pathname === "/api/surfaces/cua-desktop/assign") {
          const body = await readJsonBody<{
            threadId: string;
            bundlePath: string;
            appName: string;
            pid?: number;
          }>(req);
          const thread = db.getThread(body.threadId);
          if (!thread) return sendJson(res, 404, { error: "Thread not found" });

          const baseName = path.basename(body.bundlePath || "", ".app").toLowerCase();
          const wantName = (body.appName || baseName).trim().toLowerCase();
          const findWin = async () => {
            const wins = await listCuaWindows(undefined, true);
            if (typeof body.pid === "number" && body.pid > 0) {
              const byPid = wins.find((w) => w.pid === body.pid);
              if (byPid) return byPid;
            }
            return wins.find((w) => {
              const n = (w.app_name || "").trim().toLowerCase();
              return n === wantName || n === baseName || n.includes(wantName) || wantName.includes(n);
            });
          };

          let win = await findWin();
          if (!win && body.bundlePath) {
            await openInstalledApp(body.bundlePath);
            for (let i = 0; i < 10 && !win; i++) {
              await new Promise((r) => setTimeout(r, 320));
              win = await findWin();
            }
          }
          if (!win) {
            return sendJson(res, 404, {
              ok: false,
              error: `未能找到「${body.appName || baseName}」的可用窗口，请确认应用已打开。`,
            });
          }

          const targetId = encodeCuaTargetId(win.pid, win.window_id);
          const binding = await surfaces.attachToThread({
            threadId: thread.id,
            adapterId: "cua-desktop",
            targetId,
            policy: "approve_actions",
            controlOwner: "agent",
            cwd: thread.cwd,
          });
          const updatedThread = db.getThread(thread.id);
          if (updatedThread) broadcast({ type: "thread.updated", thread: updatedThread });
          return sendJson(res, 200, {
            ok: true,
            binding,
            pid: win.pid,
            windowId: win.window_id,
          });
        }

        if (req.method === "GET" && url.pathname === "/api/surfaces/cua-desktop/stream") {
          const windowId = Number(url.searchParams.get("windowId"));
          const scaleRaw = Number(url.searchParams.get("scale") ?? "2");
          const scale = Number.isFinite(scaleRaw) ? Math.max(1, Math.min(2, scaleRaw)) : 2;
          const slot = url.searchParams.get("slot") || "stage";
          if (!Number.isFinite(windowId) || windowId <= 0) {
            res.writeHead(400);
            res.end();
            return;
          }
          livecapDaemon.handleStreamRequest(req, res, windowId, scale, slot);
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/surfaces/cua-desktop/preview") {
          const pid = Number(url.searchParams.get("pid"));
          const windowId = Number(url.searchParams.get("windowId"));
          const maxDimRaw = url.searchParams.get("maxDim");
          const maxDim = maxDimRaw ? Number(maxDimRaw) : undefined;
          if (!Number.isFinite(pid) || !Number.isFinite(windowId)) {
            return sendJson(res, 400, { error: "Invalid pid or windowId" });
          }
          const preview = await captureCuaWindowPreview(pid, windowId, maxDim);
          return sendJson(res, 200, preview);
        }

        if (req.method === "POST" && url.pathname === "/api/surfaces/cua-desktop/focus") {
          const body = await readJsonBody<{ pid: number; windowId: number }>(req);
          if (!Number.isFinite(body.pid) || !Number.isFinite(body.windowId)) {
            return sendJson(res, 400, { error: "Invalid pid or windowId" });
          }
          await focusCuaWindow(body.pid, body.windowId);
          return sendJson(res, 200, { ok: true });
        }

        if (req.method === "POST" && url.pathname === "/api/surfaces/cua-desktop/scroll") {
          const body = await readJsonBody<{
            pid: number;
            windowId: number;
            x?: number;
            y?: number;
            direction: "up" | "down" | "left" | "right";
            amount?: number;
          }>(req);
          if (!Number.isFinite(body.pid) || !Number.isFinite(body.windowId)) {
            return sendJson(res, 400, { error: "Invalid pid or windowId" });
          }
          const result = await scrollCuaWindow(body);
          return sendJson(res, 200, result);
        }

        const attachSurfaceMatch = /^\/api\/threads\/([^/]+)\/surfaces$/.exec(url.pathname);
        if (req.method === "POST" && attachSurfaceMatch) {
          const threadId = decodeURIComponent(attachSurfaceMatch[1]!);
          const thread = db.getThread(threadId);
          if (!thread) return sendJson(res, 404, { error: "Thread not found" });
          const body = await readJsonBody<{
            adapterId: string;
            targetId: string;
            policy?: SurfacePolicy;
            initialUrl?: string;
          }>(req);
          const binding = await surfaces.attachToThread({
            threadId,
            adapterId: body.adapterId,
            targetId: body.targetId,
            policy: body.policy,
            initialUrl: body.initialUrl,
            cwd: thread.cwd,
          });
          return sendJson(res, 201, { binding });
        }

        const detachSurfaceMatch = /^\/api\/surfaces\/bindings\/([^/]+)$/.exec(url.pathname);
        if (req.method === "PATCH" && detachSurfaceMatch) {
          const bindingId = decodeURIComponent(detachSurfaceMatch[1]!);
          const body = await readJsonBody<{ currentUrl?: string; title?: string }>(req);
          const updated = surfaces.updateBindingMeta(bindingId, body);
          if (!updated) return sendJson(res, 404, { error: "Binding not found" });
          return sendJson(res, 200, { binding: updated });
        }
        if (req.method === "DELETE" && detachSurfaceMatch) {
          const bindingId = decodeURIComponent(detachSurfaceMatch[1]!);
          const binding = surfaces.getBinding(bindingId);
          await surfaces.detach(bindingId);
          if (binding) {
            const thread = db.getThread(binding.threadId);
            if (thread) broadcast({ type: "thread.updated", thread });
          }
          return sendJson(res, 200, { ok: true });
        }

        // Symmetrical Explicit Disbot Device Registry & LAN QR Pairing (ZERO devicectl history scraping)
        if (req.method === "GET" && url.pathname === "/api/devices") {
          return sendJson(res, 200, await deviceRegistry.getSymmetricalSnapshot(port));
        }
        if (
          req.method === "POST" &&
          (url.pathname === "/api/devices/pair/create" || url.pathname === "/api/mobile/pair/start")
        ) {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Only host Mac can create pairing QR codes" });
          }
          const consumer = await getConsumerPhoneStatus(false).catch(() => null);
          const btHostName = consumer?.btName || consumer?.macName || undefined;
          const bridgePort = consumer?.awdlTcpPort || 19202;
          return sendJson(
            res,
            200,
            await deviceRegistry.createPairingSession(port, { btHostName, bridgePort }),
          );
        }
        if (req.method === "GET" && url.pathname === "/api/mobile/pair/status") {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          const requestedId =
            url.searchParams.get("id")?.trim() || deviceRegistry.getLatestPairingId();
          if (!requestedId) {
            return sendJson(res, 200, { exists: false, expired: true, claimed: false });
          }
          return sendJson(res, 200, {
            id: requestedId,
            ...deviceRegistry.getPairingStatus(requestedId),
          });
        }
        const pairStatusMatch = /^\/api\/devices\/pair\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && pairStatusMatch) {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          return sendJson(
            res,
            200,
            deviceRegistry.getPairingStatus(decodeURIComponent(pairStatusMatch[1]!)),
          );
        }
        if (req.method === "POST" && url.pathname === "/api/devices/bind-runner") {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          const body = await readJsonBody<{ deviceId?: string }>(req);
          const device = await deviceRegistry.bindScheme1Runner(body.deviceId);
          return sendJson(res, 200, {
            device,
            snapshot: await deviceRegistry.getSymmetricalSnapshot(port),
          });
        }
        const deviceItemMatch = /^\/api\/devices\/([^/]+)$/.exec(url.pathname);
        if (deviceItemMatch) {
          const devId = decodeURIComponent(deviceItemMatch[1]!);
          if (req.method === "PATCH") {
            const body = await readJsonBody<{ name?: string; agentExecutionEnabled?: boolean }>(req);
            const updated = deviceRegistry.updateDevice(devId, body);
            if (!updated) return sendJson(res, 404, { error: "Device not found" });
            return sendJson(res, 200, {
              device: updated,
              snapshot: await deviceRegistry.getSymmetricalSnapshot(port),
            });
          }
          if (req.method === "DELETE") {
            deviceRegistry.removeDevice(devId);
            return sendJson(res, 200, {
              ok: true,
              snapshot: await deviceRegistry.getSymmetricalSnapshot(port),
            });
          }
        }

        // Remote Mac Display & Input (UU Remote Mode for Mobile Companion)
        if (req.method === "GET" && url.pathname === "/api/remote/display/stream") {
          const scaleRaw = Number(url.searchParams.get("scale") ?? "1");
          const scale = Number.isFinite(scaleRaw) ? Math.max(1, Math.min(2, scaleRaw)) : 1;
          const slot = url.searchParams.get("slot") || "mobile-display";
          livecapDaemon.handleStreamRequest(req, res, MAIN_DISPLAY_STREAM_ID, scale, slot);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/remote/windows") {
          const force = url.searchParams.get("refresh") === "1";
          const windows = await listCuaWindows(undefined, force);
          return sendJson(res, 200, { windows });
        }
        if (req.method === "POST" && url.pathname === "/api/remote/display/input") {
          const body = await readJsonBody<RemoteDesktopInputPayload>(req);
          const result = await dispatchRemoteDesktopInput(body);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Physical iPhone (Disbot native Scheme-1 engine — explicit opt-in only)
        if (req.method === "GET" && url.pathname === "/api/phone/status") {
          return sendJson(res, 200, await getPhoneStatus());
        }
        if (req.method === "GET" && url.pathname === "/api/phone/live-probe") {
          const force = url.searchParams.get("refresh") === "1";
          return sendJson(res, 200, await getPhoneLiveProbe(force));
        }
        if (req.method === "GET" && url.pathname === "/api/phone/runner/readiness") {
          return sendJson(res, 200, await getRunnerSetupReadiness());
        }
        if (req.method === "POST" && url.pathname === "/api/phone/runner/bootstrap") {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          return sendJson(res, 200, await bootstrapRunnerDaemon());
        }
        if (req.method === "GET" && url.pathname === "/api/phone/runner/provision") {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          return sendJson(res, 200, getProvisionJobState());
        }
        if (req.method === "POST" && url.pathname === "/api/phone/runner/provision") {
          if (!isLoopbackReq(req)) {
            return sendJson(res, 403, { error: "Host-only endpoint" });
          }
          const body = await readJsonBody<{ deviceId?: string }>(req);
          return sendJson(res, 200, await startGuidedProvision(deviceRegistry, body.deviceId));
        }
        if (req.method === "POST" && url.pathname === "/api/phone/mode") {
          const body = await readJsonBody<{ mode: "agent" | "human"; owner?: string | null }>(req);
          if (body.mode !== "agent" && body.mode !== "human") {
            return sendJson(res, 400, { error: "Invalid mode" });
          }
          const result = await setPhoneMode(body.mode, body.owner ?? null, false);
          const status = await getPhoneStatus();
          return sendJson(res, 200, { ok: true, result, status });
        }
        if (
          req.method === "POST" &&
          (url.pathname === "/api/phone/takeover" || url.pathname === "/api/phone/release-owner")
        ) {
          const body = await readJsonBody<{
            action?: PhoneTakeoverAction;
            owner?: string | null;
          }>(req).catch(() => ({} as { action?: PhoneTakeoverAction; owner?: string | null }));
          const defaultAction: PhoneTakeoverAction =
            url.pathname === "/api/phone/release-owner" ? "clear" : "takeover";
          const action: PhoneTakeoverAction =
            body.action === "takeover" || body.action === "handback" || body.action === "clear"
              ? body.action
              : defaultAction;
          const result = setPhoneTakeover(action, body.owner ?? null);
          const status = await getPhoneStatus();
          return sendJson(res, 200, { ok: true, result, status });
        }
        if (req.method === "POST" && url.pathname === "/api/phone/input") {
          const body = await readJsonBody<Record<string, unknown>>(req);
          const actor = body.actor === "agent" ? "agent" : "human";
          try {
            const result = await sendPhoneInput(body, actor);
            return sendJson(res, 200, { ok: true, result });
          } catch (err) {
            if (err instanceof PhoneOwnershipLockedError) {
              return sendJson(res, 409, { ok: false, error: err.message });
            }
            throw err;
          }
        }
        if (req.method === "GET" && url.pathname === "/api/phone/apps") {
          const refresh = url.searchParams.get("refresh") === "1";
          return sendJson(res, 200, await listPhoneApps(refresh));
        }
        if (req.method === "GET" && url.pathname === "/api/phone/app-icon") {
          const bundle = url.searchParams.get("bundle") ?? "";
          await proxyPhoneAppIcon(res, bundle);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/phone/flows") {
          return sendJson(res, 200, { flows: listPhoneFlows() });
        }
        if (req.method === "GET" && url.pathname === "/api/phone/stream") {
          const mode = url.searchParams.get("mode") || "balanced";
          const streamId = url.searchParams.get("streamId") || "disbot-stage";
          proxyPhoneMjpegStream(req, res, mode, streamId);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/phone/screenshot") {
          const maxSideRaw = Number(url.searchParams.get("maxSide") ?? "960");
          const maxSide = Number.isFinite(maxSideRaw)
            ? Math.max(320, Math.min(1600, maxSideRaw))
            : 960;
          await proxyPhoneScreenshot(res, maxSide);
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/phone/screenshot/save") {
          return sendJson(res, 200, await savePhoneScreenshotToDesktop());
        }

        // Physical iPhone Consumer Mode (AWDL + ReplayKit + Automated IOBluetooth HID, zero Developer Mode)
        if (req.method === "GET" && url.pathname === "/api/phone/consumer/status") {
          const autoStart = url.searchParams.get("autoStart") !== "0";
          let status = await getConsumerPhoneStatus(autoStart);
          // Auto-heal any stale Agent lock whose owning thread is no longer running
          const activeOwnerTag = status.agentOwner || status.pausedAgentOwner || null;
          if (
            status.bridgeRunning &&
            (status.controlOwner === "agent" || Boolean(activeOwnerTag) || status.agentPausedByHuman) &&
            !orchestrator.hasActiveRunForPhoneOwner(activeOwnerTag)
          ) {
            status = await setConsumerPhoneTakeover("release", null).catch(() => status);
          }
          return sendJson(res, 200, status);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/prepare") {
          const body = await readJsonBody<{
            enableDiscoverable?: boolean;
            cleanStaleMacPairing?: boolean;
            targetDeviceName?: string;
          }>(req).catch(() => ({} as {
            enableDiscoverable?: boolean;
            cleanStaleMacPairing?: boolean;
            targetDeviceName?: string;
          }));
          return sendJson(res, 200, await prepareConsumerPhone(body));
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/stop-discoverable") {
          return sendJson(res, 200, await stopConsumerDiscoverable());
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/clean-stale") {
          const body = await readJsonBody<{
            targetDeviceName?: string;
            deviceName?: string;
          }>(req).catch(() => ({} as { targetDeviceName?: string; deviceName?: string }));
          return sendJson(
            res,
            200,
            await cleanConsumerStalePairing(body.targetDeviceName ?? body.deviceName),
          );
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/forget") {
          return sendJson(res, 200, await forgetConsumerPhone());
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/mac-control") {
          const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({} as { enabled?: boolean }));
          const enabled = Boolean(body.enabled);
          if (!enabled) {
            await setConsumerPhoneTakeover("release", null).catch(() => null);
          }
          return sendJson(res, 200, await setConsumerMacControl(enabled));
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/airdrop") {
          const resCard = await sendConsumerAirDropCard();
          return sendJson(res, resCard.ok ? 200 : 500, resCard);
        }
        if (req.method === "GET" && url.pathname === "/api/phone/consumer/stream") {
          await proxyConsumerPhoneStream(req, res);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/phone/consumer/screenshot") {
          await proxyConsumerPhoneScreenshot(res);
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/phone/consumer/elements") {
          const annotate =
            url.searchParams.get("annotate") === "1" || url.searchParams.get("annotate") === "true";
          const result = await extractConsumerScreenElements({ annotate });
          return sendJson(res, result.ok ? 200 : 503, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/pointer") {
          const body = await readJsonBody<ConsumerPointerPayload>(req);
          const result = await sendConsumerPhonePointer(body);
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/input") {
          const body = await readJsonBody<ConsumerInputPayload & { actor?: "human" | "agent" }>(req);
          const actor = body.actor === "agent" ? "agent" : "human";
          const result = await sendConsumerPhoneInput(body, actor);
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/calibrate") {
          const result = await calibrateConsumerPhone();
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/pointer-mode") {
          const body = await readJsonBody<{
            mode?: "hybrid" | "pure_abs" | "hybrid_nudge" | "relative";
          }>(req);
          const mode = body.mode;
          if (
            mode !== "hybrid" &&
            mode !== "pure_abs" &&
            mode !== "hybrid_nudge" &&
            mode !== "relative"
          ) {
            return sendJson(res, 400, {
              ok: false,
              error: "Invalid mode (expected hybrid | pure_abs | hybrid_nudge | relative)",
            });
          }
          return sendJson(res, 200, await setConsumerPointerMode(mode));
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/probe-abs") {
          const body = await readJsonBody<{
            testClicks?: boolean;
            tapX?: number;
            tapY?: number;
          }>(req).catch(() => ({} as { testClicks?: boolean; tapX?: number; tapY?: number }));
          const resProbe = await probeConsumerAbs(body);
          return sendJson(res, resProbe.statusCode, resProbe.data);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/open-app") {
          const body = await readJsonBody<{ app?: string; name?: string }>(req);
          const appName = String(body.app ?? body.name ?? "").trim();
          if (!appName) {
            return sendJson(res, 400, { ok: false, error: "Missing app name" });
          }
          const result = await openConsumerApp(appName);
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/clear-field") {
          const result = await clearConsumerField();
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/pop-assistive-touch") {
          const body = await readJsonBody<{ openSettings?: boolean }>(req).catch(
            () => ({} as { openSettings?: boolean }),
          );
          const result = await popConsumerAssistiveTouch(body);
          return sendJson(res, result.statusCode, result);
        }
        if (req.method === "POST" && url.pathname === "/api/phone/stop-agent") {
          const stoppedThreadIds = await orchestrator.interruptAllActiveThreads();
          const consumerStatus = await abortConsumerPhoneAgent();
          try {
            setPhoneTakeover("clear");
          } catch {
            // ignore if DeviceKit not active
          }
          return sendJson(res, 200, {
            ok: true,
            stoppedThreadIds,
            consumer: consumerStatus,
          });
        }
        if (req.method === "POST" && url.pathname === "/api/phone/consumer/takeover") {
          const body = await readJsonBody<{
            action?: "takeover" | "handback" | "release" | "claim" | "stop";
            owner?: string | null;
          }>(req).catch(() => ({} as {
            action?: "takeover" | "handback" | "release" | "claim" | "stop";
            owner?: string | null;
          }));
          if (body.action === "stop") {
            const stoppedThreadIds = await orchestrator.interruptAllActiveThreads();
            const consumerStatus = await abortConsumerPhoneAgent();
            try {
              setPhoneTakeover("clear");
            } catch {
              // ignore
            }
            return sendJson(res, 200, { ...consumerStatus, stoppedThreadIds });
          }
          const action =
            body.action === "takeover" ||
            body.action === "handback" ||
            body.action === "release" ||
            body.action === "claim"
              ? body.action
              : "takeover";
          return sendJson(res, 200, await setConsumerPhoneTakeover(action, body.owner ?? null));
        }

        // Unified Extensions (MCP Servers & Skills — real local reuse across Claude Code / Codex / Antigravity)
        if (req.method === "GET" && url.pathname === "/api/extensions/mcp") {
          return sendJson(res, 200, { servers: listUnifiedMcpServers() });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/mcp") {
          const body = await readJsonBody<{
            name: string;
            transport: "stdio" | "http";
            command?: string;
            args?: string[];
            url?: string;
            env?: Record<string, string>;
            preserveExistingEnv?: boolean;
            harnesses: ExtensionHarness[];
          }>(req);
          const servers = upsertMcpServer(body);
          return sendJson(res, 200, { servers });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/mcp/sync") {
          const body = await readJsonBody<{
            name: string;
            targetHarness: ExtensionHarness;
            enabled: boolean;
          }>(req);
          const servers = syncMcpServerToHarness(body);
          return sendJson(res, 200, { servers });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/mcp/sync-batch") {
          const body = await readJsonBody<{
            names: string[];
            targetHarness: ExtensionHarness;
            enabled: boolean;
          }>(req);
          const result = syncMcpServersBatch(body);
          return sendJson(res, 200, result);
        }
        const deleteMcpMatch = /^\/api\/extensions\/mcp\/([^/]+)$/.exec(url.pathname);
        if (req.method === "DELETE" && deleteMcpMatch) {
          const name = decodeURIComponent(deleteMcpMatch[1]!);
          const servers = deleteMcpServer(name);
          return sendJson(res, 200, { servers });
        }
        if (req.method === "GET" && url.pathname === "/api/extensions/skills") {
          return sendJson(res, 200, { skills: listUnifiedSkills() });
        }
        if (req.method === "GET" && url.pathname === "/api/extensions/skills/content") {
          const skillPath = url.searchParams.get("path") ?? "";
          if (!skillPath) return sendJson(res, 400, { error: "Missing path" });
          return sendJson(res, 200, { content: readSkillMarkdown(skillPath) });
        }
        if (req.method === "PUT" && url.pathname === "/api/extensions/skills/content") {
          const body = await readJsonBody<{ path: string; content: string }>(req);
          if (!body.path) return sendJson(res, 400, { error: "Missing path" });
          saveSkillMarkdown(body.path, body.content ?? "");
          return sendJson(res, 200, { ok: true, skills: listUnifiedSkills() });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/skills/sync") {
          const body = await readJsonBody<{
            skillName: string;
            canonicalPath: string;
            targetHarness: ExtensionHarness;
            enabled: boolean;
          }>(req);
          const skills = syncSkillToHarness(body);
          return sendJson(res, 200, { skills });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/skills/sync-batch") {
          const body = await readJsonBody<{
            items: Array<{ skillName: string; canonicalPath: string }>;
            targetHarness: ExtensionHarness;
            enabled: boolean;
          }>(req);
          const result = syncSkillsBatch(body);
          return sendJson(res, 200, result);
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/skills/create") {
          const body = await readJsonBody<{
            slug: string;
            description: string;
            body: string;
            harnesses: ExtensionHarness[];
          }>(req);
          const created = createNewSkill(body);
          return sendJson(res, 201, created);
        }
        if (req.method === "DELETE" && url.pathname === "/api/extensions/skills") {
          const skillPath = url.searchParams.get("path") ?? "";
          if (!skillPath) return sendJson(res, 400, { error: "Missing path" });
          const skills = deleteSkill(skillPath);
          return sendJson(res, 200, { skills });
        }

        // Unified Memory (Shared Global Memory + Native Claude / Codex / Antigravity Memories)
        if (req.method === "GET" && url.pathname === "/api/extensions/memory") {
          return sendJson(res, 200, listUnifiedMemories());
        }
        if (req.method === "GET" && url.pathname === "/api/extensions/memory/content") {
          const memPath = url.searchParams.get("path") ?? "";
          if (!memPath) return sendJson(res, 400, { error: "Missing path" });
          return sendJson(res, 200, { content: readMemoryContent(memPath) });
        }
        if (req.method === "PUT" && url.pathname === "/api/extensions/memory/content") {
          const body = await readJsonBody<{ path: string; content: string }>(req);
          if (!body.path) return sendJson(res, 400, { error: "Missing path" });
          const snapshot = saveMemoryContent(body.path, body.content ?? "");
          return sendJson(res, 200, { ok: true, ...snapshot });
        }
        if (req.method === "DELETE" && url.pathname === "/api/extensions/memory/content") {
          const memPath = url.searchParams.get("path") ?? "";
          if (!memPath) return sendJson(res, 400, { error: "Missing path" });
          const snapshot = deleteMemoryFile(memPath);
          return sendJson(res, 200, { ok: true, ...snapshot });
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/memory/sync-shared") {
          const body = await readJsonBody<{
            targetHarness: ExtensionHarness;
            enabled: boolean;
          }>(req);
          return sendJson(res, 200, syncSharedMemoryToHarness(body));
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/memory/promote") {
          const body = await readJsonBody<{ filePath: string; title?: string }>(req);
          return sendJson(res, 200, promoteMemoryToShared(body));
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/memory/sync-project") {
          const body = await readJsonBody<{
            filePath: string;
            projectRoot: string;
            title?: string;
          }>(req);
          return sendJson(res, 200, syncMemoryToProjectAgentsMd(body));
        }
        if (req.method === "POST" && url.pathname === "/api/extensions/memory/create") {
          const body = await readJsonBody<{
            target: "shared" | "antigravity-rule";
            title: string;
            body: string;
            harnesses?: ExtensionHarness[];
          }>(req);
          return sendJson(res, 201, createMemoryEntry(body));
        }

        // Settings (e.g. per-provider custom API config, stored locally in SQLite only)
        if (req.method === "GET" && url.pathname === "/api/settings") {
          return sendJson(res, 200, {
            customApiByProvider: db.getSetting("customApiByProvider", {}),
          });
        }
        if (req.method === "POST" && url.pathname === "/api/settings") {
          const body = await readJsonBody<{ customApiByProvider?: Record<string, unknown> }>(req);
          if (body.customApiByProvider) {
            db.setSetting("customApiByProvider", body.customApiByProvider);
          }
          return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 404, { error: `Unknown endpoint: ${url.pathname}` });
      } catch (err) {
        return sendJson(res, 500, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Redirect non-loopback (LAN phone) browser visits on "/" straight to Mobile Companion (/m)
    if (!isLoopbackReq(req) && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(302, { location: "/m" });
      res.end();
      return;
    }

    // Serve built Web UI static files when running standalone
    if (fs.existsSync(WEB_DIST_DIR)) {
      const safePath = url.pathname === "/" ? "/index.html" : url.pathname;
      const target = path.join(WEB_DIST_DIR, path.normalize(safePath));
      const finalFile =
        target.startsWith(WEB_DIST_DIR) && fs.existsSync(target) && fs.statSync(target).isFile()
          ? target
          : path.join(WEB_DIST_DIR, "index.html");
      const ext = path.extname(finalFile);
      res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
      fs.createReadStream(finalFile).pipe(res);
      return;
    }

    sendJson(res, 200, {
      name: "Disbot Daemon",
      status: "running",
      hint: "Run `pnpm dev` to launch Disbot UI at http://127.0.0.1:5173",
    });
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", async (ws, req) => {
    const url = new URL(req.url || "/ws", daemonBaseUrl);
    if (!isAuthorized(req, url)) {
      ws.close(1008, "Unauthorized");
      return;
    }

    clients.add(ws);
    const providers = adapters.getSnapshot((fresh) =>
      broadcast({ type: "providers.updated", providers: fresh }),
    );
    const surfaceAdapters = surfaces.getSnapshot();

    const hello: WsServerMessage = {
      type: "hello",
      version: "0.1.0",
      providers,
      surfaces: surfaceAdapters,
      threads: orchestrator.listThreads(),
      pendingApprovals: db.listPendingApprovals(),
    };
    ws.send(JSON.stringify(hello));

    ws.on("message", async (raw) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as WsClientMessage;
      } catch {
        return;
      }

      if (msg.type === "surface.subscribe") {
        let set = surfaceSubscribers.get(msg.bindingId);
        if (!set) {
          set = new Set();
          surfaceSubscribers.set(msg.bindingId, set);
        }
        set.add(ws);
        await surfaces.startStream(msg.bindingId).catch(() => {});
      } else if (msg.type === "surface.unsubscribe") {
        const set = surfaceSubscribers.get(msg.bindingId);
        set?.delete(ws);
        if (set && set.size === 0) {
          await surfaces.stopStream(msg.bindingId).catch(() => {});
        }
      } else if (msg.type === "surface.pointer") {
        await surfaces.sendPointer(msg.bindingId, msg.event).catch(() => {});
      } else if (msg.type === "surface.key") {
        await surfaces.sendKey(msg.bindingId, msg.event).catch(() => {});
      } else if (msg.type === "surface.terminal_input") {
        await surfaces.sendTerminalInput(msg.bindingId, msg.data).catch(() => {});
      } else if (msg.type === "surface.terminal_resize") {
        await surfaces.resizeTerminal(msg.bindingId, msg.cols, msg.rows).catch(() => {});
      } else if (msg.type === "surface.action") {
        await surfaces.performAction(msg.bindingId, msg.action).catch(() => {});
      } else if (msg.type === "pty.open") {
        const thread = db.getThread(msg.threadId);
        const cwd = thread?.cwd || process.env.INIT_CWD || os.homedir();
        const opened = ptyTerminals.open(msg.threadId, cwd, msg.cols, msg.rows);
        if (ws.readyState === ws.OPEN) {
          const payload: WsServerMessage = {
            type: "pty.output",
            threadId: msg.threadId,
            data: opened.scrollback,
            running: opened.running,
          };
          ws.send(JSON.stringify(payload));
        }
      } else if (msg.type === "pty.input") {
        ptyTerminals.write(msg.threadId, msg.data);
      } else if (msg.type === "pty.resize") {
        ptyTerminals.resize(msg.threadId, msg.cols, msg.rows);
      } else if (msg.type === "pty.kill") {
        ptyTerminals.kill(msg.threadId);
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
      for (const [bindingId, set] of surfaceSubscribers.entries()) {
        set.delete(ws);
        if (set.size === 0) {
          void surfaces.stopStream(bindingId).catch(() => {});
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  console.log(`[disbot] daemon listening at http://${host}:${port} (zero telemetry)`);
  livecapDaemon.warmup();
  const stopAutoRenew = startAutoRenewScheduler(deviceRegistry);

  const shutdown = async () => {
    stopAutoRenew();
    ptyTerminals.disposeAll();
    consumerPhoneBridge.stop();
    await authManager.disposeAll();
    await orchestrator.disposeAll();
    await surfaces.disposeAll();
    wss.close();
    server.close();
    db.close();
  };

  return { server, port, host, db, orchestrator, surfaces, adapters, shutdown };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startPilotDaemon().then(({ shutdown }) => {
    process.on("SIGINT", () => {
      void shutdown().finally(() => process.exit(0));
    });
    process.on("SIGTERM", () => {
      void shutdown().finally(() => process.exit(0));
    });
  });
}
