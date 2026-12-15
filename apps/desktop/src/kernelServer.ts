import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { SurfaceKeyEvent, SurfacePointerEvent } from "@pilot/contracts";
import type { BrowserKernel } from "./browserKernel.js";

async function readJson<T>(req: IncomingMessage): Promise<T> {
  let raw = "";
  for await (const chunk of req) raw += chunk.toString();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

/**
 * Localhost-only (127.0.0.1) HTTP Bridge allowing Disbot Daemon & Agent MCP tools
 * to inspect and control the real embedded Chromium `WebContentsView` surfaces.
 */
export function startKernelBridgeServer(kernel: BrowserKernel, port = 4311): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const p = url.pathname;
      const method = req.method ?? "GET";

      if (method === "GET" && p === "/kernel/health") {
        return sendJson(res, 200, {
          ok: true,
          engine: "electron-chromium",
          chromiumVersion: kernel.getChromiumVersion(),
          activeViews: kernel.listStates().length,
        });
      }

      if (method === "GET" && p === "/kernel/views") {
        return sendJson(res, 200, { views: kernel.listStates() });
      }

      if (method === "POST" && p === "/kernel/auth-window") {
        const body = await readJson<{
          sessionId: string;
          url: string;
          callbackPrefix: string;
          daemonCompleteUrl: string;
          title?: string;
        }>(req);
        if (!body.sessionId || !body.url) {
          return sendJson(res, 400, { error: "sessionId and url are required" });
        }
        kernel.openAuthWindow(body);
        return sendJson(res, 200, { ok: true });
      }

      const authWinMatch = p.match(/^\/kernel\/auth-window\/([^/]+)$/);
      if (method === "DELETE" && authWinMatch) {
        kernel.closeAuthWindow(decodeURIComponent(authWinMatch[1]!));
        return sendJson(res, 200, { ok: true });
      }

      const match = p.match(/^\/kernel\/views\/([^/]+)(?:\/([^/]+))?$/);
      if (match) {
        const bindingId = decodeURIComponent(match[1]!);
        const sub = match[2] ?? "";

        if (method === "DELETE" && !sub) {
          kernel.destroyView(bindingId);
          return sendJson(res, 200, { ok: true });
        }

        if (method === "POST" && sub === "ensure") {
          const body = await readJson<{ url?: string }>(req);
          const view = await kernel.ensureViewReady(bindingId, body.url);
          return sendJson(res, 200, { state: view.state });
        }

        if (method === "POST" && sub === "navigate") {
          const body = await readJson<{ url: string }>(req);
          const state = await kernel.navigate(bindingId, body.url);
          return sendJson(res, 200, { state });
        }

        if (method === "POST" && sub === "action") {
          const body = await readJson<{
            type: "back" | "forward" | "reload" | "devtools" | "focus";
          }>(req);
          const state = await kernel.performAction(bindingId, body.type);
          return sendJson(res, 200, { state });
        }

        if (method === "POST" && sub === "pointer") {
          const body = await readJson<SurfacePointerEvent>(req);
          await kernel.sendPointer(bindingId, body);
          return sendJson(res, 200, { ok: true });
        }

        if (method === "POST" && sub === "key") {
          const body = await readJson<SurfaceKeyEvent>(req);
          await kernel.sendKey(bindingId, body);
          return sendJson(res, 200, { ok: true });
        }

        if (method === "POST" && sub === "snapshot") {
          const snapshot = await kernel.captureSnapshot(bindingId);
          return sendJson(res, 200, { snapshot });
        }

        if (method === "POST" && sub === "screenshot") {
          const shot = await kernel.captureScreenshot(bindingId);
          return sendJson(res, 200, { screenshot: shot });
        }
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`[disbot-desktop] native Chromium kernel bridge at http://127.0.0.1:${port}`);
  });

  return server;
}
