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
  ProviderId,
  SurfacePolicy,
  WsClientMessage,
  WsServerMessage,
} from "@pilot/contracts";
import { AdapterRegistry } from "./adapters/registry.js";
import { ProviderAuthManager } from "./auth.js";
import { PilotDb } from "./db.js";
import { handleSurfaceMcpRequest } from "./mcp-bridge.js";
import { PilotOrchestrator } from "./orchestrator.js";
import { SurfaceRegistry } from "./surfaces/registry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(__dirname, "../../web/dist");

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
  let raw = "";
  for await (const chunk of req) raw += chunk.toString();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
  });
  res.end(JSON.stringify(body));
}

export async function startPilotDaemon(opts: DaemonOptions = {}) {
  const host = opts.host ?? process.env.PILOT_HOST ?? "127.0.0.1";
  const port = opts.port ?? Number(process.env.PILOT_PORT ?? 4310);
  const authToken = opts.authToken ?? process.env.PILOT_TOKEN ?? "";
  const dbPath =
    opts.dbPath ??
    process.env.PILOT_DB_PATH ??
    path.join(os.homedir(), ".pilot", "pilot.db");

  const db = new PilotDb(dbPath);
  const adapters = new AdapterRegistry();
  // Warm up provider/model detection cache immediately on boot so /api/bootstrap responds in <10ms
  void adapters.detectAll().catch(() => {});

  const clients = new Set<WebSocket>();
  const surfaceSubscribers = new Map<string, Set<WebSocket>>();

  const broadcast = (msg: WsServerMessage) => {
    const text = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(text);
    }
  };

  let orchestrator!: PilotOrchestrator;

  const surfaces = new SurfaceRegistry(db, {
    onBindingUpdated: (binding) => {
      if (binding.controlOwner === "agent" && orchestrator) {
        orchestrator.clearSurfaceHandoffs(binding.threadId);
      }
      broadcast({ type: "surface.binding_updated", binding });
      const thread = db.getThread(binding.threadId);
      if (thread) broadcast({ type: "thread.updated", thread });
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
  orchestrator = new PilotOrchestrator(db, adapters, surfaces, daemonBaseUrl, broadcast);
  const authManager = new ProviderAuthManager(adapters, daemonBaseUrl, async () => {
    const updated = await adapters.detectAll(true);
    broadcast({ type: "providers.updated", providers: updated });
  });

  const isAuthorized = (req: IncomingMessage, url: URL): boolean => {
    if (!authToken) return true;
    const header = req.headers.authorization;
    const queryToken = url.searchParams.get("token");
    return header === `Bearer ${authToken}` || queryToken === authToken;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", daemonBaseUrl);

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "access-control-allow-headers": "content-type,authorization",
      });
      res.end();
      return;
    }

    // Local MCP bridge for agent subprocesses (/mcp/:threadId)
    const mcpMatch = /^\/mcp\/([^/]+)$/.exec(url.pathname);
    if (mcpMatch) {
      await handleSurfaceMcpRequest(decodeURIComponent(mcpMatch[1]!), req, res, surfaces);
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      if (!isAuthorized(req, url)) {
        return sendJson(res, 401, { error: "Unauthorized" });
      }
      try {
        if (req.method === "GET" && url.pathname === "/api/health") {
          return sendJson(res, 200, { ok: true, version: "0.1.0", telemetry: false });
        }

        if (req.method === "GET" && url.pathname === "/api/bootstrap") {
          const forceRefresh = url.searchParams.get("refresh") === "1";
          const [providers, surfaceAdapters] = await Promise.all([
            adapters.detectAll(forceRefresh),
            surfaces.detectAll(),
          ]);
          const cwd = process.env.INIT_CWD || path.resolve(__dirname, "../../..");
          return sendJson(res, 200, {
            version: "0.1.0",
            defaultCwd: cwd,
            providers,
            surfaces: surfaceAdapters,
            threads: db.listThreads(),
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
            provider?: "claude" | "codex" | "antigravity" | "deepseek";
            createNew?: boolean;
            title?: string;
          }>(req);
          if (!body.createNew) {
            const existing = db.getThread("thr_personal");
            if (existing) return sendJson(res, 200, { thread: existing });
          }
          const detected = await adapters.detectAll();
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
          return sendJson(res, 200, { threads: db.listThreads() });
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
            prompt: string;
            model?: string;
            effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
            permissionMode?: "default" | "acceptEdits" | "plan" | "bypass";
          }>(req);
          void orchestrator
            .sendMessage(threadId, body.prompt, {
              model: body.model,
              effort: body.effort,
              permissionMode: body.permissionMode,
            })
            .catch((err) => {
              console.error("[pilot] sendMessage error:", err);
            });
          return sendJson(res, 202, { ok: true });
        }

        const threadInterruptMatch = /^\/api\/threads\/([^/]+)\/interrupt$/.exec(url.pathname);
        if (req.method === "POST" && threadInterruptMatch) {
          await orchestrator.interruptThread(decodeURIComponent(threadInterruptMatch[1]!));
          return sendJson(res, 200, { ok: true });
        }

        const threadDiffMatch = /^\/api\/threads\/([^/]+)\/diff$/.exec(url.pathname);
        if (req.method === "GET" && threadDiffMatch) {
          const diff = await orchestrator.getDiff(decodeURIComponent(threadDiffMatch[1]!));
          return sendJson(res, 200, { diff });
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
          const targets = await surfaces.listTargets(adapterId, { cwd });
          return sendJson(res, 200, { targets });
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
    const [providers, surfaceAdapters] = await Promise.all([
      adapters.detectAll(),
      surfaces.detectAll(),
    ]);

    const hello: WsServerMessage = {
      type: "hello",
      version: "0.1.0",
      providers,
      surfaces: surfaceAdapters,
      threads: db.listThreads(),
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

  const shutdown = async () => {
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
