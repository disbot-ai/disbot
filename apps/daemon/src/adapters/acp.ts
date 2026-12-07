import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  ModelOption,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";
import {
  readCliVersion,
  whichBinary,
  type AgentAdapter,
  type AgentSession,
  type PromptTurnOptions,
} from "./base.js";

interface AcpDriverConfig {
  id: Extract<ProviderId, "antigravity" | "deepseek">;
  label: string;
  candidates: Array<{ bin: string; args: string[]; versionArgs?: string[] }>;
  installHint: string;
  supportsCustomApi?: boolean;
  defaultModels: ModelOption[];
}

interface RpcPending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingAcpPermission {
  rpcId: number | string;
  options: Array<{ optionId: string; kind?: string; name?: string }>;
}

/**
 * Unified ACP (Agent Client Protocol, JSON-RPC 2.0 over stdio) adapter.
 *
 * One clean implementation drives BOTH:
 * - Google Antigravity (`antigravity-acp` or `agy acp`) — reusing native Google OAuth
 * - DeepSeek Harness + Generic APIs (`dsh --profile acp`) — MIT open-source harness
 */
export class AcpAdapter implements AgentAdapter {
  readonly id: Extract<ProviderId, "antigravity" | "deepseek">;
  private config: AcpDriverConfig;

  constructor(config: AcpDriverConfig) {
    this.id = config.id;
    this.config = config;
  }

  private async resolveBinary(): Promise<{
    bin: string;
    args: string[];
    versionArgs?: string[];
  } | null> {
    for (const candidate of this.config.candidates) {
      const p = await whichBinary(candidate.bin);
      if (p) return { bin: p, args: candidate.args, versionArgs: candidate.versionArgs };
    }
    return null;
  }

  async detect(): Promise<ProviderStatus> {
    const resolved = await this.resolveBinary();
    const version = resolved
      ? await readCliVersion(resolved.bin, resolved.versionArgs ?? ["--version"])
      : null;
    const models = this.config.defaultModels;
    const defaultModel = models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
    return {
      id: this.id,
      label: this.config.label,
      protocol: "acp",
      installed: Boolean(resolved),
      binaryPath: resolved?.bin ?? null,
      version,
      installHint: this.config.installHint,
      supportsCustomApi: this.config.supportsCustomApi,
      models,
      defaultModel,
    };
  }

  async startSession(
    opts: AgentStartOptions,
    emit: (event: CanonicalEvent) => void,
  ): Promise<AgentSession> {
    const resolved = await this.resolveBinary();
    if (!resolved) {
      throw new Error(`${this.config.label} CLI not found. ${this.config.installHint}`);
    }

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (opts.customApi?.apiKey) env.DEEPSEEK_API_KEY = opts.customApi.apiKey;
    if (opts.customApi?.baseUrl) env.DEEPSEEK_BASE_URL = opts.customApi.baseUrl;

    const child: ChildProcessWithoutNullStreams = spawn(resolved.bin, resolved.args, {
      cwd: opts.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let nextId = 1;
    const pendingRpc = new Map<number, RpcPending>();
    const pendingPermissions = new Map<string, PendingAcpPermission>();
    let acpSessionId: string | null = opts.resumeSessionId ?? null;
    let activeTurnId = "";

    const sendRaw = (obj: unknown) => {
      child.stdin.write(JSON.stringify(obj) + "\n");
    };

    const callRpc = <T = unknown>(method: string, params?: unknown): Promise<T> =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pendingRpc.set(id, {
          resolve: (res) => resolve(res as T),
          reject,
        });
        sendRaw({ jsonrpc: "2.0", id, method, params });
      });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.id !== undefined && msg.method === undefined) {
        const id = Number(msg.id);
        const pending = pendingRpc.get(id);
        if (pending) {
          pendingRpc.delete(id);
          if (msg.error) {
            const err = msg.error as { message?: string };
            pending.reject(new Error(err.message ?? JSON.stringify(msg.error)));
          } else {
            pending.resolve(msg.result);
          }
        }
        return;
      }

      // ACP server request: session/request_permission
      if (msg.id !== undefined && msg.method === "session/request_permission") {
        const rpcId = msg.id as number | string;
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const options = Array.isArray(params.options)
          ? (params.options as Array<{ optionId: string; kind?: string; name?: string }>)
          : [];
        const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
        const approvalId = `acp-${this.id}-${String(rpcId)}`;
        pendingPermissions.set(approvalId, { rpcId, options });
        emit({
          type: "approval.requested",
          approvalId,
          turnId: activeTurnId,
          kind: "permission",
          title: `${this.config.label} requests permission: ${String(toolCall.title ?? toolCall.kind ?? "action")}`,
          detail: JSON.stringify(toolCall, null, 2).slice(0, 1400),
          rawPayload: msg,
        });
        return;
      }

      // ACP server notification: session/update
      if (msg.method === "session/update") {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const update = (params.update ?? {}) as Record<string, unknown>;
        const sessionUpdate = String(update.sessionUpdate ?? "");

        if (sessionUpdate === "agent_message_chunk") {
          const content = (update.content ?? {}) as Record<string, unknown>;
          if (typeof content.text === "string") {
            emit({
              type: "message.delta",
              turnId: activeTurnId,
              itemId: `acp-msg-${activeTurnId}`,
              text: content.text,
            });
          }
        } else if (sessionUpdate === "agent_thought_chunk") {
          const content = (update.content ?? {}) as Record<string, unknown>;
          if (typeof content.text === "string") {
            emit({
              type: "thinking.delta",
              turnId: activeTurnId,
              itemId: `acp-thought-${activeTurnId}`,
              text: content.text,
            });
          }
        } else if (sessionUpdate === "tool_call") {
          emit({
            type: "tool.started",
            turnId: activeTurnId,
            toolId: String(update.toolCallId ?? ""),
            name: String(update.title ?? update.kind ?? "tool"),
            inputSummary: JSON.stringify(update.rawInput ?? {}).slice(0, 320),
          });
        } else if (sessionUpdate === "tool_call_update") {
          const status = String(update.status ?? "");
          if (status === "completed" || status === "failed") {
            emit({
              type: "tool.completed",
              turnId: activeTurnId,
              toolId: String(update.toolCallId ?? ""),
              ok: status === "completed",
              outputSummary: JSON.stringify(update.rawOutput ?? update.content ?? "").slice(0, 400),
            });
          }
        }
      }
    });

    child.stderr.on("data", (d) => {
      const text = d.toString().trim();
      if (text) emit({ type: "system.log", level: "warn", message: text.slice(0, 400) });
    });

    // 1. ACP initialize handshake
    const initRes = await callRpc<{
      agentCapabilities?: { mcpCapabilities?: { http?: boolean }; sessionCapabilities?: { resume?: unknown } };
    }>("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "pilot", version: "0.1.0" },
      clientCapabilities: {},
    });

    // 2. Attach Pilot's unified Surface Bridge MCP server over HTTP if supported
    const mcpServers =
      opts.surfaceMcpUrl && initRes?.agentCapabilities?.mcpCapabilities?.http
        ? [{ name: "pilot-surfaces", type: "http", url: opts.surfaceMcpUrl, headers: [] }]
        : [];

    if (acpSessionId && initRes?.agentCapabilities?.sessionCapabilities?.resume) {
      await callRpc("session/resume", { sessionId: acpSessionId, cwd: opts.cwd, mcpServers });
    } else {
      const res = await callRpc<{ sessionId?: string }>("session/new", {
        cwd: opts.cwd,
        mcpServers,
      });
      acpSessionId = res?.sessionId ?? null;
    }

    if (acpSessionId) {
      emit({ type: "session.ready", providerSessionId: acpSessionId, model: opts.model });
    }

    const providerId = this.id;
    let currentModel = opts.model;
    return {
      provider: providerId,
      async sendPrompt(prompt: string, turnId: string, turnOpts?: PromptTurnOptions) {
        if (!acpSessionId) throw new Error(`${providerId} ACP session not initialized`);
        if (turnOpts?.model && turnOpts.model !== currentModel && turnOpts.model !== "default") {
          currentModel = turnOpts.model;
          await callRpc("session/set_model", {
            sessionId: acpSessionId,
            modelId: turnOpts.model,
          }).catch(() => {});
        }
        activeTurnId = turnId;
        emit({ type: "turn.started", turnId, prompt });
        try {
          const res = await callRpc<{ stopReason?: string }>("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: prompt }],
          });
          emit({
            type: "turn.completed",
            turnId,
            summary: res?.stopReason ? `stopReason: ${res.stopReason}` : undefined,
          });
        } catch (err) {
          emit({
            type: "turn.failed",
            turnId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      async interrupt() {
        if (acpSessionId) {
          sendRaw({
            jsonrpc: "2.0",
            method: "session/cancel",
            params: { sessionId: acpSessionId },
          });
        }
      },
      async resolveApproval(approvalId: string, decision: ApprovalDecision) {
        const pending = pendingPermissions.get(approvalId);
        if (!pending) return;
        pendingPermissions.delete(approvalId);

        const desiredKind =
          decision === "approve_session"
            ? "allow_always"
            : decision === "approve"
              ? "allow_once"
              : "reject_once";
        const picked =
          pending.options.find((o) => o.kind === desiredKind) ??
          pending.options.find((o) =>
            decision === "deny" ? o.kind?.startsWith("reject") : o.kind?.startsWith("allow"),
          ) ??
          pending.options[0];

        sendRaw({
          jsonrpc: "2.0",
          id: pending.rpcId,
          result: picked
            ? { outcome: { outcome: "selected", optionId: picked.optionId } }
            : { outcome: { outcome: "cancelled" } },
        });
        emit({ type: "approval.resolved", approvalId, decision });
      },
      async dispose() {
        rl.close();
        if (!child.killed) child.kill("SIGTERM");
      },
    };
  }
}

export function createAntigravityAdapter(): AcpAdapter {
  return new AcpAdapter({
    id: "antigravity",
    label: "Google Antigravity",
    candidates: [
      { bin: "antigravity-acp", args: [] },
      { bin: "agy", args: ["acp"] },
    ],
    installHint: "Install Google Antigravity CLI (`agy`) or official `antigravity-acp` binary.",
    defaultModels: [
      { id: "default", label: "Antigravity Default (Google OAuth)", isDefault: true, supportedEfforts: ["low", "medium", "high"], defaultEffort: "high" },
      { id: "gemini-3-pro", label: "Gemini 3 Pro", supportedEfforts: ["low", "medium", "high"] },
      { id: "gemini-3-flash", label: "Gemini 3 Flash", supportedEfforts: ["low", "medium", "high"] },
    ],
  });
}

export function createDeepSeekAdapter(): AcpAdapter {
  return new AcpAdapter({
    id: "deepseek",
    label: "DeepSeek / Generic API (dsh)",
    candidates: [{ bin: "dsh", args: ["--profile", "acp"] }],
    installHint: "Install DeepSeek Harness: npm install -g @deepseek-ai/dsh",
    supportsCustomApi: true,
    defaultModels: [
      { id: "default", label: "dsh Profile Default", isDefault: true, supportedEfforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", supportedEfforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash", supportedEfforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner", supportedEfforts: ["medium", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-chat", label: "DeepSeek Chat" },
    ],
  });
}
