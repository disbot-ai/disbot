import type { IncomingMessage, ServerResponse } from "node:http";
import type { SurfaceRegistry } from "./surfaces/registry.js";

/**
 * Local MCP JSON-RPC HTTP endpoint (/mcp/:threadId) for Pilot's Unified Surface Bridge.
 *
 * Any of the 3+1 engines (Claude Code, Codex, Antigravity ACP, DeepSeek dsh ACP)
 * can connect to this single endpoint to inspect & drive whichever logged-in
 * surfaces (browser, local/remote CLI, desktop, phone) are attached to that thread,
 * gated by each binding's SurfacePolicy.
 */
export async function handleSurfaceMcpRequest(
  threadId: string,
  req: IncomingMessage,
  res: ServerResponse,
  surfaces: SurfaceRegistry,
): Promise<void> {
  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  let raw = "";
  for await (const chunk of req) raw += chunk.toString();

  let msg: { jsonrpc?: string; id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(raw);
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Invalid JSON" } }));
    return;
  }

  const reply = (result: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
  };

  const replyErr = (code: number, message: string) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } }));
  };

  const method = msg.method ?? "";
  if (method === "initialize") {
    return reply({
      protocolVersion: "2024-11-05",
      serverInfo: { name: "pilot-surfaces", version: "0.1.0" },
      capabilities: { tools: {} },
    });
  }

  if (method === "notifications/initialized") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method === "tools/list") {
    return reply({
      tools: [
        {
          name: "surface_list",
          description: "List logged-in surfaces (browser, CLI/SSH, desktop, phone) attached to this thread.",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "surface_snapshot",
          description: "Read the accessibility tree / DOM / terminal snapshot of an attached surface.",
          inputSchema: {
            type: "object",
            properties: { bindingId: { type: "string" } },
            required: ["bindingId"],
          },
        },
        {
          name: "surface_navigate",
          description: "Navigate an attached browser surface to a URL.",
          inputSchema: {
            type: "object",
            properties: { bindingId: { type: "string" }, url: { type: "string" } },
            required: ["bindingId", "url"],
          },
        },
        {
          name: "surface_click",
          description:
            "Click at normalized viewport coordinates (xNorm, yNorm in 0..1) on an attached browser or desktop surface.",
          inputSchema: {
            type: "object",
            properties: {
              bindingId: { type: "string" },
              xNorm: { type: "number" },
              yNorm: { type: "number" },
            },
            required: ["bindingId", "xNorm", "yNorm"],
          },
        },
        {
          name: "surface_type",
          description: "Type text or press a key (e.g. Enter, Tab, Escape) into the focused element of an attached surface.",
          inputSchema: {
            type: "object",
            properties: {
              bindingId: { type: "string" },
              text: { type: "string" },
              key: { type: "string" },
            },
            required: ["bindingId"],
          },
        },
        {
          name: "surface_handoff",
          description:
            "Request the human user to take over an attached surface (e.g. for 2FA, login, payment, or Face ID).",
          inputSchema: {
            type: "object",
            properties: { bindingId: { type: "string" }, reason: { type: "string" } },
            required: ["bindingId", "reason"],
          },
        },
      ],
    });
  }

  if (method === "tools/call") {
    const params = msg.params ?? {};
    const name = String(params.name ?? "");
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const bindings = surfaces.listBindings(threadId);

    const resolveBinding = (id?: string) => {
      const b = id ? bindings.find((x) => x.bindingId === id) : bindings[0];
      if (!b) throw new Error("No matching surface attached to this thread.");
      if (b.policy === "off") throw new Error(`Surface ${b.bindingId} is disabled by policy.`);
      return b;
    };

    try {
      if (name === "surface_list") {
        return reply({
          content: [{ type: "text", text: JSON.stringify(bindings, null, 2) }],
        });
      }
      if (name === "surface_snapshot") {
        const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
        const snap = await surfaces.snapshot(b.bindingId);
        return reply({
          content: [{ type: "text", text: snap.treeText }],
        });
      }
      if (name === "surface_navigate") {
        const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
        if (b.policy === "read_only") {
          throw new Error("Surface policy is read_only; navigation denied.");
        }
        if (b.controlOwner === "human") {
          throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
        }
        await surfaces.performAction(b.bindingId, { type: "navigate", url: String(args.url ?? "") });
        return reply({
          content: [{ type: "text", text: `Navigated ${b.bindingId} to ${String(args.url ?? "")}` }],
        });
      }
      if (name === "surface_click") {
        const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
        if (b.policy === "read_only") {
          throw new Error("Surface policy is read_only; click denied.");
        }
        if (b.controlOwner === "human") {
          throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
        }
        const xNorm = Number(args.xNorm ?? 0.5);
        const yNorm = Number(args.yNorm ?? 0.5);
        await surfaces.sendPointer(b.bindingId, { type: "click", xNorm, yNorm, button: "left" });
        return reply({
          content: [{ type: "text", text: `Clicked (${xNorm.toFixed(3)}, ${yNorm.toFixed(3)}) on ${b.bindingId}` }],
        });
      }
      if (name === "surface_type") {
        const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
        if (b.policy === "read_only") {
          throw new Error("Surface policy is read_only; keyboard input denied.");
        }
        if (b.controlOwner === "human") {
          throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
        }
        if (typeof args.text === "string" && args.text.length > 0) {
          await surfaces.sendKey(b.bindingId, { type: "text", text: args.text });
        }
        if (typeof args.key === "string" && args.key.length > 0) {
          await surfaces.sendKey(b.bindingId, { type: "press", key: args.key });
        }
        return reply({
          content: [{ type: "text", text: `Sent keyboard input to ${b.bindingId}` }],
        });
      }
      if (name === "surface_handoff") {
        const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
        const reason = String(args.reason ?? "Human action required on surface");
        await surfaces.performAction(b.bindingId, { type: "handoff_to_human", reason });
        return reply({
          content: [
            {
              type: "text",
              text: `Handed off ${b.bindingId} to user in Pilot Attention Inbox: ${reason}`,
            },
          ],
        });
      }
      return replyErr(-32601, `Unknown tool: ${name}`);
    } catch (err) {
      return reply({
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      });
    }
  }

  return replyErr(-32601, `Unsupported MCP method: ${method}`);
}
