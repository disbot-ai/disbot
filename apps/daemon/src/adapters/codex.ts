import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  EffortLevel,
  ModelOption,
  ProviderStatus,
} from "@pilot/contracts";
import {
  readCliVersion,
  whichBinary,
  type AgentAdapter,
  type AgentSession,
  type PromptTurnOptions,
} from "./base.js";

interface RpcPending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingServerApproval {
  rpcId: number | string;
  method: string;
  params: Record<string, unknown>;
}

/**
 * Codex CLI adapter speaking official `codex app-server` JSON-RPC 2.0 over stdio.
 * Verified against codex-cli 0.166.0 generated JSON schema.
 */
export class CodexAdapter implements AgentAdapter {
  readonly id = "codex" as const;
  private cachedModels: { ts: number; models: ModelOption[]; defaultModel: string | null } | null = null;

  private async queryCodexModels(binaryPath: string): Promise<{
    models: ModelOption[];
    defaultModel: string | null;
  }> {
    if (this.cachedModels && Date.now() - this.cachedModels.ts < 60_000) {
      return { models: this.cachedModels.models, defaultModel: this.cachedModels.defaultModel };
    }

    return new Promise((resolve) => {
      const fallback: ModelOption[] = [
        {
          id: "default",
          label: "Codex Default (config.toml)",
          isDefault: true,
          supportedEfforts: ["low", "medium", "high", "xhigh"],
          defaultEffort: "high",
        },
      ];
      let done = false;
      const finish = (models: ModelOption[], defaultModel: string | null) => {
        if (done) return;
        done = true;
        this.cachedModels = { ts: Date.now(), models, defaultModel };
        resolve({ models, defaultModel });
      };

      const p = spawn(binaryPath, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
      const rl = readline.createInterface({ input: p.stdout });
      const timer = setTimeout(() => {
        rl.close();
        p.kill("SIGKILL");
        finish(fallback, "default");
      }, 3000);

      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line) as { id?: number; result?: { data?: Array<Record<string, unknown>> } };
          if (msg.id === 1) {
            p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + "\n");
            p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} }) + "\n");
          } else if (msg.id === 2) {
            clearTimeout(timer);
            rl.close();
            p.kill("SIGTERM");
            const raw = msg.result?.data ?? [];
            const mapped: ModelOption[] = raw
              .filter((m) => !m.hidden)
              .map((m) => {
                const efforts = Array.isArray(m.supportedReasoningEfforts)
                  ? (m.supportedReasoningEfforts as Array<{ reasoningEffort?: string }>)
                      .map((e) => e.reasoningEffort)
                      .filter(Boolean) as EffortLevel[]
                  : undefined;
                return {
                  id: String(m.id ?? m.model ?? ""),
                  label: String(m.displayName ?? m.id ?? m.model ?? ""),
                  isDefault: Boolean(m.isDefault),
                  supportedEfforts: efforts && efforts.length > 0 ? efforts : undefined,
                  defaultEffort:
                    typeof m.defaultReasoningEffort === "string"
                      ? (m.defaultReasoningEffort as EffortLevel)
                      : undefined,
                };
              })
              .filter((m) => m.id);
            const models = mapped.length > 0 ? mapped : fallback;
            const def = models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
            finish(models, def);
          }
        } catch {
          // ignore
        }
      });

      p.on("error", () => {
        clearTimeout(timer);
        finish(fallback, "default");
      });

      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "pilot", version: "0.1.0" }, capabilities: {} },
        }) + "\n",
      );
    });
  }

  async detect(): Promise<ProviderStatus> {
    const binaryPath = await whichBinary("codex");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    const { models, defaultModel } = binaryPath
      ? await this.queryCodexModels(binaryPath)
      : { models: [], defaultModel: null };
    return {
      id: "codex",
      label: "Codex CLI",
      protocol: "codex-app-server",
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      installHint: "Install Codex CLI: npm install -g @openai/codex",
      models,
      defaultModel,
    };
  }

  async startSession(
    opts: AgentStartOptions,
    emit: (event: CanonicalEvent) => void,
  ): Promise<AgentSession> {
    const binaryPath = await whichBinary("codex");
    if (!binaryPath) {
      throw new Error("Codex CLI (`codex`) not found in PATH.");
    }

    const child: ChildProcessWithoutNullStreams = spawn(binaryPath, ["app-server"], {
      cwd: opts.cwd,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let nextId = 1;
    const pendingRpc = new Map<number, RpcPending>();
    const pendingApprovals = new Map<string, PendingServerApproval>();
    let codexThreadId: string | null = opts.resumeSessionId ?? null;
    let activePilotTurnId = "";
    let activeCodexTurnId: string | null = null;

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

      // Response to our client request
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

      // Server-initiated JSON-RPC request (approvals!)
      if (msg.id !== undefined && typeof msg.method === "string") {
        const rpcId = msg.id as number | string;
        const method = msg.method;
        const params = (msg.params ?? {}) as Record<string, unknown>;
        if (
          method === "item/commandExecution/requestApproval" ||
          method === "item/fileChange/requestApproval" ||
          method === "item/permissions/requestApproval" ||
          method === "execCommandApproval" ||
          method === "applyPatchApproval"
        ) {
          const approvalId = `codex-${String(rpcId)}`;
          pendingApprovals.set(approvalId, { rpcId, method, params });
          const kind =
            method.includes("fileChange") || method.includes("Patch")
              ? "file_change"
              : method.includes("command") || method.includes("Command")
                ? "command"
                : "permission";
          emit({
            type: "approval.requested",
            approvalId,
            turnId: activePilotTurnId,
            kind,
            title: `Codex requests approval (${kind})`,
            detail: JSON.stringify(params, null, 2).slice(0, 1400),
            rawPayload: msg,
          });
        } else {
          // Gracefully acknowledge unsupported server requests
          sendRaw({
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32601, message: `Unsupported host request: ${method}` },
          });
        }
        return;
      }

      // Server notification
      if (typeof msg.method === "string") {
        const method = msg.method;
        const params = (msg.params ?? {}) as Record<string, unknown>;

        if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
          emit({
            type: "message.delta",
            turnId: activePilotTurnId,
            itemId: String(params.itemId ?? "codex-msg"),
            text: params.delta,
          });
        } else if (
          (method === "item/reasoning/textDelta" || method === "item/reasoning/summaryTextDelta") &&
          typeof params.delta === "string"
        ) {
          emit({
            type: "thinking.delta",
            turnId: activePilotTurnId,
            itemId: String(params.itemId ?? "codex-reason"),
            text: params.delta,
          });
        } else if (method === "item/started" && params.item && typeof params.item === "object") {
          const item = params.item as Record<string, unknown>;
          const itemType = String(item.type ?? "tool");
          if (itemType !== "agentMessage" && itemType !== "reasoning" && itemType !== "userMessage") {
            emit({
              type: "tool.started",
              turnId: activePilotTurnId,
              toolId: String(item.id ?? ""),
              name: itemType,
              inputSummary: JSON.stringify(item).slice(0, 320),
            });
          }
        } else if (method === "item/completed" && params.item && typeof params.item === "object") {
          const item = params.item as Record<string, unknown>;
          const itemType = String(item.type ?? "tool");
          if (itemType !== "agentMessage" && itemType !== "reasoning" && itemType !== "userMessage") {
            emit({
              type: "tool.completed",
              turnId: activePilotTurnId,
              toolId: String(item.id ?? ""),
              ok: item.status !== "failed",
              outputSummary: JSON.stringify(item.aggregatedOutput ?? item.output ?? "").slice(0, 400),
            });
          }
        } else if (method === "item/commandExecution/outputDelta" && typeof params.delta === "string") {
          emit({
            type: "tool.updated",
            turnId: activePilotTurnId,
            toolId: String(params.itemId ?? ""),
            outputDelta: params.delta,
          });
        } else if (method === "turn/started" && params.turn && typeof params.turn === "object") {
          const turn = params.turn as Record<string, unknown>;
          activeCodexTurnId = typeof turn.id === "string" ? turn.id : activeCodexTurnId;
        } else if (method === "turn/completed") {
          const turn = (params.turn ?? {}) as Record<string, unknown>;
          const status = String(turn.status ?? "completed");
          if (status === "failed") {
            emit({
              type: "turn.failed",
              turnId: activePilotTurnId,
              error: JSON.stringify(turn.error ?? "Codex turn failed"),
            });
          } else {
            emit({ type: "turn.completed", turnId: activePilotTurnId });
          }
        } else if (method === "thread/tokenUsage/updated" && params.tokenUsage) {
          const u = params.tokenUsage as Record<string, Record<string, number>>;
          const total = u.total ?? u.last ?? {};
          emit({
            type: "usage.updated",
            turnId: activePilotTurnId,
            inputTokens: total.inputTokens ?? total.input_tokens,
            outputTokens: total.outputTokens ?? total.output_tokens,
            cacheReadTokens: total.cachedInputTokens ?? total.cached_input_tokens,
          });
        } else if (method === "error") {
          const err = params.error as { message?: string } | undefined;
          emit({
            type: "system.log",
            level: "error",
            message: err?.message ?? JSON.stringify(params),
          });
        }
      }
    });

    child.stderr.on("data", (d) => {
      const text = d.toString().trim();
      if (text) emit({ type: "system.log", level: "warn", message: text.slice(0, 400) });
    });

    // Perform official JSON-RPC initialize handshake
    await callRpc("initialize", {
      clientInfo: { name: "pilot", title: "Pilot Control Plane", version: "0.1.0" },
      capabilities: {},
    });
    sendRaw({ jsonrpc: "2.0", method: "initialized", params: {} });

    if (codexThreadId) {
      await callRpc("thread/resume", { threadId: codexThreadId, cwd: opts.cwd });
    } else {
      const res = await callRpc<{ thread?: { id?: string } }>("thread/start", {
        cwd: opts.cwd,
        model: opts.model,
        approvalPolicy: opts.permissionMode === "bypass" ? "never" : "on-request",
      });
      codexThreadId = res.thread?.id ?? null;
    }

    if (codexThreadId) {
      emit({ type: "session.ready", providerSessionId: codexThreadId, model: opts.model });
    }

    return {
      provider: "codex",
      async sendPrompt(prompt: string, turnId: string, turnOpts?: PromptTurnOptions) {
        if (!codexThreadId) throw new Error("Codex thread not initialized");
        activePilotTurnId = turnId;
        emit({ type: "turn.started", turnId, prompt });
        const modelToUse = turnOpts?.model ?? opts.model;
        const effortToUse = turnOpts?.effort ?? opts.effort;
        const res = await callRpc<{ turn?: { id?: string } }>("turn/start", {
          threadId: codexThreadId,
          cwd: opts.cwd,
          model: modelToUse && modelToUse !== "default" ? modelToUse : undefined,
          effort: effortToUse && effortToUse !== "none" ? effortToUse : undefined,
          input: [{ type: "text", text: prompt }],
        });
        activeCodexTurnId = res.turn?.id ?? null;
      },
      async interrupt() {
        if (codexThreadId && activeCodexTurnId) {
          await callRpc("turn/interrupt", {
            threadId: codexThreadId,
            turnId: activeCodexTurnId,
          }).catch(() => {});
        }
      },
      async resolveApproval(approvalId: string, decision: ApprovalDecision) {
        const pending = pendingApprovals.get(approvalId);
        if (!pending) return;
        pendingApprovals.delete(approvalId);
        const mapped =
          decision === "approve_session"
            ? "acceptForSession"
            : decision === "approve"
              ? "accept"
              : "decline";
        if (pending.method === "item/permissions/requestApproval") {
          sendRaw({
            jsonrpc: "2.0",
            id: pending.rpcId,
            result: {
              permissions: mapped === "decline" ? {} : (pending.params.permissions ?? {}),
              scope: "turn",
            },
          });
        } else {
          sendRaw({
            jsonrpc: "2.0",
            id: pending.rpcId,
            result: { decision: mapped },
          });
        }
        emit({ type: "approval.resolved", approvalId, decision });
      },
      async dispose() {
        rl.close();
        if (!child.killed) child.kill("SIGTERM");
      },
    };
  }
}
