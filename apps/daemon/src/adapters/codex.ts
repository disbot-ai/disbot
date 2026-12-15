import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import readline from "node:readline";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  EffortLevel,
  ModelOption,
  ProviderAuthStatus,
  ProviderStatus,
} from "@pilot/contracts";
import {
  killProcessTree,
  readCliVersion,
  whichBinary,
  type AgentAdapter,
  type AgentSession,
  type PromptTurnOptions,
} from "./base.js";
import { extractToolMediaFromValue, loadPromptAttachmentData } from "../media.js";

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
  private cachedProbe: {
    ts: number;
    models: ModelOption[];
    defaultModel: string | null;
    authStatus: ProviderAuthStatus;
    accountLabel: string | null;
  } | null = null;

  private async probeCodexRuntime(binaryPath: string): Promise<{
    models: ModelOption[];
    defaultModel: string | null;
    authStatus: ProviderAuthStatus;
    accountLabel: string | null;
  }> {
    if (this.cachedProbe && Date.now() - this.cachedProbe.ts < 60_000) {
      return {
        models: this.cachedProbe.models,
        defaultModel: this.cachedProbe.defaultModel,
        authStatus: this.cachedProbe.authStatus,
        accountLabel: this.cachedProbe.accountLabel,
      };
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
      let resolvedModels: ModelOption[] | null = null;
      let resolvedDefault: string | null = null;
      let resolvedAuth: ProviderAuthStatus = "unknown";
      let resolvedAccount: string | null = null;
      let gotAccount = false;

      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        rl.close();
        try {
          p.kill("SIGTERM");
        } catch {
          // ignore
        }
        const models = resolvedModels && resolvedModels.length > 0 ? resolvedModels : fallback;
        const defaultModel = resolvedDefault ?? models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
        this.cachedProbe = {
          ts: Date.now(),
          models,
          defaultModel,
          authStatus: resolvedAuth,
          accountLabel: resolvedAccount,
        };
        resolve({
          models,
          defaultModel,
          authStatus: resolvedAuth,
          accountLabel: resolvedAccount,
        });
      };

      const p = spawn(binaryPath, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
      const rl = readline.createInterface({ input: p.stdout });
      const timer = setTimeout(() => {
        try {
          p.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish();
      }, 3500);

      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: {
              data?: Array<Record<string, unknown>>;
              account?: { type?: string; email?: string; planType?: string } | null;
            };
          };
          if (msg.id === 1) {
            p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + "\n");
            p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} }) + "\n");
            p.stdin.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "account/read",
                params: { refreshToken: false },
              }) + "\n",
            );
          } else if (msg.id === 2) {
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
            resolvedModels = mapped.length > 0 ? mapped : fallback;
            resolvedDefault = resolvedModels.find((m) => m.isDefault)?.id ?? resolvedModels[0]?.id ?? null;
            if (gotAccount) finish();
          } else if (msg.id === 3) {
            gotAccount = true;
            const acc = msg.result?.account;
            if (acc) {
              resolvedAuth = "authenticated";
              resolvedAccount =
                [acc.email, acc.planType].filter(Boolean).join(" · ") || acc.type || "已登录";
            } else {
              resolvedAuth = "needs_login";
              resolvedAccount = null;
            }
            if (resolvedModels !== null) finish();
          }
        } catch {
          // ignore
        }
      });

      p.on("error", () => finish());

      p.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "disbot", version: "0.1.0" }, capabilities: {} },
        }) + "\n",
      );
    });
  }

  async detect(): Promise<ProviderStatus> {
    const binaryPath = await whichBinary("codex");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    const probed = binaryPath
      ? await this.probeCodexRuntime(binaryPath)
      : {
          models: [],
          defaultModel: null,
          authStatus: "needs_login" as const,
          accountLabel: null,
        };
    return {
      id: "codex",
      label: "Codex",
      protocol: "codex-app-server",
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      installHint: "Install Codex CLI: npm install -g @openai/codex",
      authStatus: probed.authStatus,
      accountLabel: probed.accountLabel,
      reuseSource: "~/.codex",
      models: probed.models,
      defaultModel: probed.defaultModel,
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
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    let nextId = 1;
    const pendingRpc = new Map<number, RpcPending>();
    const pendingApprovals = new Map<string, PendingServerApproval>();
    let codexThreadId: string | null = opts.resumeSessionId ?? null;
    let activePilotTurnId = "";
    let activeCodexTurnId: string | null = null;
    let turnAborted = false;
    let turnCompleted = false;
    const openToolIds = new Set<string>();
    let currentPermissionMode = opts.permissionMode ?? "default";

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
      if (turnAborted) return;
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
          const kind =
            method.includes("fileChange") || method.includes("Patch")
              ? "file_change"
              : method.includes("command") || method.includes("Command")
                ? "command"
                : "permission";
          // Auto-accept when user chose bypass (Full Auto) or acceptEdits on file changes
          if (
            currentPermissionMode === "bypass" ||
            (currentPermissionMode === "acceptEdits" && kind === "file_change")
          ) {
            if (method === "item/permissions/requestApproval") {
              sendRaw({
                jsonrpc: "2.0",
                id: rpcId,
                result: { permissions: params.permissions ?? {}, scope: "turn" },
              });
            } else {
              sendRaw({ jsonrpc: "2.0", id: rpcId, result: { decision: "accept" } });
            }
            return;
          }
          const approvalId = `codex-${crypto.randomUUID().slice(0, 8)}`;
          pendingApprovals.set(approvalId, { rpcId, method, params });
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
            const toolId = String(item.id ?? "");
            if (toolId) openToolIds.add(toolId);
            emit({
              type: "tool.started",
              turnId: activePilotTurnId,
              toolId,
              name: itemType,
              inputSummary: JSON.stringify(item).slice(0, 320),
            });
          }
        } else if (method === "item/completed" && params.item && typeof params.item === "object") {
          const item = params.item as Record<string, unknown>;
          const itemType = String(item.type ?? "tool");
          if (itemType !== "agentMessage" && itemType !== "reasoning" && itemType !== "userMessage") {
            const toolId = String(item.id ?? "");
            if (toolId) openToolIds.delete(toolId);
            const rawPayload = item.aggregatedOutput ?? item.output ?? item.result ?? "";
            const extracted = extractToolMediaFromValue(rawPayload, itemType, "codex");
            const summarySource =
              extracted.sanitizedText ||
              (typeof rawPayload === "string" ? rawPayload : JSON.stringify(rawPayload));
            emit({
              type: "tool.completed",
              turnId: activePilotTurnId,
              toolId,
              ok: item.status !== "failed",
              outputSummary: summarySource.slice(0, 400),
              ...(extracted.media.length > 0 ? { media: extracted.media } : {}),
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
          turnCompleted = true;
          openToolIds.clear();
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

    child.on("exit", (code, signal) => {
      for (const [, p] of pendingRpc) {
        p.reject(new Error(`Codex exited unexpectedly (code=${String(code)}, signal=${String(signal)})`));
      }
      pendingRpc.clear();
      if (activePilotTurnId && !turnCompleted && !turnAborted) {
        turnCompleted = true;
        for (const toolId of openToolIds) {
          emit({
            type: "tool.completed",
            turnId: activePilotTurnId,
            toolId,
            ok: false,
            outputSummary: `Agent 进程意外退出 (code=${String(code)}, signal=${String(signal)})`,
          });
        }
        openToolIds.clear();
        emit({
          type: "turn.failed",
          turnId: activePilotTurnId,
          error: `Codex 进程意外退出 (code=${String(code)}, signal=${String(signal)})`,
        });
      }
    });

    // Perform official JSON-RPC initialize handshake
    await callRpc("initialize", {
      clientInfo: { name: "disbot", title: "Disbot", version: "0.2.0" },
      capabilities: {},
    });
    sendRaw({ jsonrpc: "2.0", method: "initialized", params: {} });

    // Per-thread session config only (never mutates ~/.codex/config.toml):
    // adds Disbot's built-in browser MCP while preserving all user MCP servers,
    // and suppresses conflicting external browser skills inside Disbot sessions.
    const threadConfig: Record<string, unknown> = {
      skills: {
        config: [
          { name: "ego-browser", enabled: false },
          { name: "superset-browser", enabled: false },
          { name: "iphone-use", enabled: false },
        ],
      },
      ...(opts.surfaceMcpUrl
        ? {
            "mcp_servers.disbot-browser": {
              url: opts.surfaceMcpUrl,
            },
          }
        : {}),
    };

    const browserRule = opts.surfaceMcpUrl
      ? "Disbot local surfaces: Ordinary coding/chat needs no browser, desktop GUI, or phone; never open them unasked. For websites, never connect to external Chrome, Playwright, or ego-browser — use the `disbot-browser` MCP tools on demand (`browser_open`, `surface_snapshot`, `browser_screenshot`, `surface_click`, `surface_type`, `browser_scroll`). For native macOS desktop apps (Notes, Finder, WeChat, Settings, etc.), use `cua_list_windows`, `cua_launch_app`, `cua_window_state`, and `cua_act` in the background without stealing focus. For iPhone / 手机 tasks, NEVER use external `iphone-use` CLI/skill or probe `:44321`/`:8100` — call Disbot's eager `phone_launch_app`, `phone_act`, `phone_screenshot`, and `phone_elements` MCP tools directly without reading `SKILL.md` or calling `phone_status` first; both `phone_launch_app` and `phone_act` automatically return the updated `#1..#N` clickable button list, so chain `phone_act(action='tap', element=<id>)` or `targetText` directly! Call `surface_handoff` when login, 2FA, CAPTCHA, or payment is required."
      : undefined;

    const codexApprovalFor = (mode: typeof currentPermissionMode) =>
      mode === "bypass" ? "never" : "on-request";
    const codexSandboxFor = (mode: typeof currentPermissionMode) =>
      mode === "plan"
        ? { type: "readOnly" as const }
        : mode === "bypass"
          ? { type: "dangerFullAccess" as const }
          : mode === "acceptEdits"
            ? { type: "workspaceWrite" as const }
            : undefined;

    if (codexThreadId) {
      await callRpc("thread/resume", {
        threadId: codexThreadId,
        cwd: opts.cwd,
        approvalPolicy: codexApprovalFor(currentPermissionMode),
        config: threadConfig,
      });
    } else {
      const res = await callRpc<{ thread?: { id?: string } }>("thread/start", {
        cwd: opts.cwd,
        model: opts.model,
        approvalPolicy: codexApprovalFor(currentPermissionMode),
        config: threadConfig,
        ...(browserRule ? { developerInstructions: browserRule } : {}),
      });
      codexThreadId = res.thread?.id ?? null;
    }

    if (codexThreadId) {
      emit({ type: "session.ready", providerSessionId: codexThreadId, model: opts.model });
    }

    return {
      provider: "codex",
      isAlive() {
        return !turnAborted && !child.killed && child.exitCode === null && Boolean(codexThreadId);
      },
      async sendPrompt(prompt: string, turnId: string, turnOpts?: PromptTurnOptions) {
        if (!codexThreadId) throw new Error("Codex thread not initialized");
        activePilotTurnId = turnId;
        turnAborted = false;
        turnCompleted = false;
        openToolIds.clear();
        const modelToUse = turnOpts?.model ?? opts.model;
        const effortToUse = turnOpts?.effort ?? opts.effort;
        if (turnOpts?.permissionMode) {
          currentPermissionMode = turnOpts.permissionMode;
        }
        const sandboxPolicy = codexSandboxFor(currentPermissionMode);
        const inputBlocks: Array<Record<string, unknown>> = [
          { type: "text", text: prompt.trim() ? prompt : "请查看附件图片。" },
        ];
        for (const att of turnOpts?.attachments ?? []) {
          const loaded = loadPromptAttachmentData(att);
          if (loaded) {
            inputBlocks.push({
              type: "localImage",
              path: loaded.filePath,
            });
          }
        }
        const res = await callRpc<{ turn?: { id?: string } }>("turn/start", {
          threadId: codexThreadId,
          cwd: opts.cwd,
          model: modelToUse && modelToUse !== "default" ? modelToUse : undefined,
          effort: effortToUse && effortToUse !== "none" ? effortToUse : undefined,
          approvalPolicy: codexApprovalFor(currentPermissionMode),
          ...(sandboxPolicy ? { sandboxPolicy } : {}),
          input: inputBlocks,
        });
        activeCodexTurnId = res.turn?.id ?? null;
      },
      async interrupt() {
        turnAborted = true;
        pendingApprovals.clear();
        if (codexThreadId && activeCodexTurnId && !child.killed && child.exitCode === null) {
          sendRaw({
            jsonrpc: "2.0",
            id: nextId++,
            method: "turn/interrupt",
            params: {
              threadId: codexThreadId,
              turnId: activeCodexTurnId,
            },
          });
        }
        codexThreadId = null;
        activeCodexTurnId = null;
        for (const [, p] of pendingRpc) {
          p.reject(new Error("Interrupted by user"));
        }
        pendingRpc.clear();
        rl.close();
        killProcessTree(child.pid, 150);
        if (activePilotTurnId) {
          const stoppedTurnId = activePilotTurnId;
          activePilotTurnId = "";
          emit({ type: "turn.completed", turnId: stoppedTurnId, summary: "已中止" });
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
        turnAborted = true;
        rl.close();
        killProcessTree(child.pid, 150);
      },
    };
  }
}
