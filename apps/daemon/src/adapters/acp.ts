import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import readline from "node:readline";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  EffortLevel,
  ModelOption,
  PermissionMode,
  ProviderAuthMethod,
  ProviderAuthStatus,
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

interface AcpCandidate {
  bin: string;
  args: string[];
  probeArgs?: string[];
  loginArgs?: string[];
  versionArgs?: string[];
}

interface AcpDriverConfig {
  id: Extract<ProviderId, "antigravity" | "deepseek">;
  label: string;
  candidates: AcpCandidate[];
  installHint: string;
  supportsCustomApi?: boolean;
  supportsBrowserLogin?: boolean;
  probeLiveSession?: boolean;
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

interface AcpConfigOptionItem {
  value: string;
  name?: string;
  description?: string;
}

interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigOptionItem[];
}

interface AcpSessionNewResult {
  sessionId?: string;
  models?: {
    availableModels?: Array<{ modelId?: string; name?: string }>;
    currentModelId?: string;
  };
  configOptions?: AcpConfigOption[];
  _meta?: {
    antigravity?: {
      tier?: { name?: string; id?: string };
    };
  };
}

interface AcpProbeCache {
  ts: number;
  authStatus: ProviderAuthStatus;
  accountLabel: string | null;
  authMethods: ProviderAuthMethod[];
  models: ModelOption[];
  defaultModel: string | null;
}

const VALID_EFFORTS = new Set<EffortLevel>(["none", "low", "medium", "high", "xhigh", "max"]);

function normalizeEffort(val: string | undefined): EffortLevel | null {
  if (!val) return null;
  const lower = val.toLowerCase();
  if (VALID_EFFORTS.has(lower as EffortLevel)) return lower as EffortLevel;
  return null;
}

function mapPermissionModeToAcp(mode: PermissionMode | undefined): string | null {
  if (!mode) return null;
  if (mode === "acceptEdits") return "accept-edits";
  if (mode === "bypass") return "auto";
  if (mode === "plan") return "plan";
  return "default";
}

function parseModelsFromAcpResult(
  res: AcpSessionNewResult,
  fallback: ModelOption[],
): { models: ModelOption[]; defaultModel: string | null } {
  const configOptions = Array.isArray(res.configOptions) ? res.configOptions : [];
  const modelOpt = configOptions.find((c) => c.category === "model" || c.id === "model");
  const thoughtOpt = configOptions.find(
    (c) => c.category === "thought_level" || c.id === "thought_level",
  );

  const globalEfforts: EffortLevel[] = (thoughtOpt?.options ?? [])
    .map((o) => normalizeEffort(o.value))
    .filter((e): e is EffortLevel => Boolean(e));
  const defaultEffort =
    normalizeEffort(thoughtOpt?.currentValue) ??
    (globalEfforts.includes("high") ? "high" : globalEfforts[0] ?? "high");

  const availableIds = (res.models?.availableModels ?? [])
    .map((m) => String(m.modelId ?? ""))
    .filter(Boolean);

  if (modelOpt?.options && modelOpt.options.length > 0) {
    const models: ModelOption[] = modelOpt.options
      .filter((o) => o.value)
      .map((o) => {
        const prefix = `${o.value}-`;
        const perModelEfforts = availableIds
          .filter((id) => id.startsWith(prefix))
          .map((id) => normalizeEffort(id.slice(prefix.length)))
          .filter((e): e is EffortLevel => Boolean(e));

        const effortOrder: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];
        const deduped = effortOrder.filter((e) => perModelEfforts.includes(e));
        const supportedEfforts =
          deduped.length > 0
            ? deduped
            : globalEfforts.length > 0
              ? globalEfforts
              : (["low", "medium", "high"] as EffortLevel[]);

        return {
          id: o.value,
          label: o.name || o.value,
          isDefault: o.value === modelOpt.currentValue,
          supportedEfforts,
          defaultEffort: supportedEfforts.includes(defaultEffort)
            ? defaultEffort
            : supportedEfforts[supportedEfforts.length - 1],
        };
      });

    if (models.length > 0) {
      const def =
        models.find((m) => m.isDefault)?.id ??
        modelOpt.currentValue ??
        models[0]?.id ??
        null;
      return { models, defaultModel: def };
    }
  }

  if (res.models?.availableModels && res.models.availableModels.length > 0) {
    const models: ModelOption[] = res.models.availableModels
      .filter((m) => m.modelId)
      .map((m) => ({
        id: String(m.modelId),
        label: String(m.name || m.modelId),
        isDefault: m.modelId === res.models?.currentModelId,
        supportedEfforts: globalEfforts.length > 0 ? globalEfforts : ["low", "medium", "high"],
        defaultEffort,
      }));
    if (models.length > 0) {
      return {
        models,
        defaultModel: res.models.currentModelId ?? models[0]?.id ?? null,
      };
    }
  }

  return {
    models: fallback,
    defaultModel: fallback.find((m) => m.isDefault)?.id ?? fallback[0]?.id ?? null,
  };
}

/**
 * Unified ACP (Agent Client Protocol, JSON-RPC 2.0 over stdio) adapter.
 *
 * Drives BOTH:
 * - Google Antigravity (`agy acp --process-per-session`) — reuses native macOS Keychain / Google OAuth
 * - DeepSeek Harness + Generic APIs (`dsh --profile acp`) — MIT open-source harness
 */
export class AcpAdapter implements AgentAdapter {
  readonly id: Extract<ProviderId, "antigravity" | "deepseek">;
  private config: AcpDriverConfig;
  private probeCache: AcpProbeCache | null = null;

  constructor(config: AcpDriverConfig) {
    this.id = config.id;
    this.config = config;
  }

  invalidateCache(): void {
    this.probeCache = null;
  }

  async resolveBinary(): Promise<{
    bin: string;
    args: string[];
    probeArgs?: string[];
    loginArgs?: string[];
    versionArgs?: string[];
  } | null> {
    for (const candidate of this.config.candidates) {
      const p = await whichBinary(candidate.bin);
      if (p) {
        return {
          bin: p,
          args: candidate.args,
          probeArgs: candidate.probeArgs,
          loginArgs: candidate.loginArgs,
          versionArgs: candidate.versionArgs,
        };
      }
    }
    return null;
  }

  private async probeLive(
    resolved: { bin: string; args: string[]; probeArgs?: string[] },
    force = false,
  ): Promise<AcpProbeCache> {
    if (!force && this.probeCache && Date.now() - this.probeCache.ts < 60_000) {
      return this.probeCache;
    }

    const fallbackModels = this.config.defaultModels;
    const fallbackDefault =
      fallbackModels.find((m) => m.isDefault)?.id ?? fallbackModels[0]?.id ?? null;

    return new Promise((resolve) => {
      let settled = false;
      let authMethods: ProviderAuthMethod[] = [];
      let child: ReturnType<typeof spawn> | null = null;
      let rl: readline.Interface | null = null;

      const finish = (entry: Omit<AcpProbeCache, "ts">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          rl?.close();
        } catch {
          // ignore
        }
        try {
          if (child && !child.killed) child.kill("SIGTERM");
        } catch {
          // ignore
        }
        const full: AcpProbeCache = { ts: Date.now(), ...entry };
        this.probeCache = full;
        resolve(full);
      };

      const timer = setTimeout(() => {
        finish({
          authStatus: "unknown",
          accountLabel: null,
          authMethods,
          models: fallbackModels,
          defaultModel: fallbackDefault,
        });
      }, 9000);

      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = spawn(resolved.bin, resolved.probeArgs ?? resolved.args, {
          cwd: os.homedir(),
          stdio: ["pipe", "pipe", "pipe"],
        });
        proc.stderr.resume();
        child = proc;
      } catch {
        finish({
          authStatus: "unknown",
          accountLabel: null,
          authMethods: [],
          models: fallbackModels,
          defaultModel: fallbackDefault,
        });
        return;
      }

      proc.on("error", () => {
        finish({
          authStatus: "unknown",
          accountLabel: null,
          authMethods,
          models: fallbackModels,
          defaultModel: fallbackDefault,
        });
      });

      proc.on("exit", () => {
        finish({
          authStatus: "unknown",
          accountLabel: null,
          authMethods,
          models: fallbackModels,
          defaultModel: fallbackDefault,
        });
      });

      rl = readline.createInterface({ input: proc.stdout });
      rl.on("line", (line) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.id === 1) {
          const result = (msg.result ?? {}) as { authMethods?: ProviderAuthMethod[] };
          if (Array.isArray(result.authMethods)) {
            authMethods = result.authMethods.map((m) => ({
              id: String(m.id ?? ""),
              name: String(m.name ?? m.id ?? ""),
              description: m.description ? String(m.description) : undefined,
            }));
          }
          proc.stdin.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "session/new",
              params: { cwd: os.homedir(), mcpServers: [] },
            }) + "\n",
          );
          return;
        }

        if (msg.id === 2) {
          if (msg.error) {
            const errObj = msg.error as { code?: number; message?: string };
            const text = String(errObj.message ?? "");
            const needsLogin =
              errObj.code === -32000 || /auth|login|sign.?in|credential/i.test(text);
            finish({
              authStatus: needsLogin ? "needs_login" : "unknown",
              accountLabel: null,
              authMethods,
              models: fallbackModels,
              defaultModel: fallbackDefault,
            });
            return;
          }

          const res = (msg.result ?? {}) as AcpSessionNewResult;
          const parsed = parseModelsFromAcpResult(res, fallbackModels);
          const accountLabel = res._meta?.antigravity?.tier?.name ?? null;

          if (res.sessionId) {
            try {
              proc.stdin.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 3,
                  method: "session/close",
                  params: { sessionId: res.sessionId },
                }) + "\n",
              );
            } catch {
              // ignore
            }
          }

          finish({
            authStatus: "authenticated",
            accountLabel,
            authMethods,
            models: parsed.models,
            defaultModel: parsed.defaultModel,
          });
        }
      });

      proc.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: 1,
            clientInfo: { name: "disbot", version: "0.1.0" },
            clientCapabilities: {},
          },
        }) + "\n",
      );
    });
  }

  async detect(force = false): Promise<ProviderStatus> {
    const resolved = await this.resolveBinary();
    const version = resolved
      ? await readCliVersion(resolved.bin, resolved.versionArgs ?? ["--version"])
      : null;

    if (!resolved) {
      const models = this.config.defaultModels;
      const defaultModel = models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
      return {
        id: this.id,
        label: this.config.label,
        protocol: "acp",
        installed: false,
        binaryPath: null,
        version: null,
        installHint: this.config.installHint,
        supportsCustomApi: this.config.supportsCustomApi,
        supportsBrowserLogin: this.config.supportsBrowserLogin,
        authStatus: "needs_login",
        accountLabel: null,
        models,
        defaultModel,
      };
    }

    if (this.config.probeLiveSession) {
      const probed = await this.probeLive(resolved, force);
      return {
        id: this.id,
        label: this.config.label,
        protocol: "acp",
        installed: true,
        binaryPath: resolved.bin,
        version,
        installHint: this.config.installHint,
        supportsCustomApi: this.config.supportsCustomApi,
        supportsBrowserLogin: this.config.supportsBrowserLogin,
        authStatus: probed.authStatus,
        accountLabel: probed.accountLabel,
        authMethods: probed.authMethods,
        models: probed.models,
        defaultModel: probed.defaultModel,
      };
    }

    const models = this.config.defaultModels;
    const defaultModel = models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
    return {
      id: this.id,
      label: this.config.label,
      protocol: "acp",
      installed: true,
      binaryPath: resolved.bin,
      version,
      installHint: this.config.installHint,
      supportsCustomApi: this.config.supportsCustomApi,
      supportsBrowserLogin: this.config.supportsBrowserLogin,
      authStatus: "unknown",
      accountLabel: null,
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
    if (this.id === "deepseek") {
      if (opts.customApi?.apiKey) env.DEEPSEEK_API_KEY = opts.customApi.apiKey;
      if (opts.customApi?.baseUrl) env.DEEPSEEK_BASE_URL = opts.customApi.baseUrl;
    } else if (this.id === "antigravity") {
      if (opts.customApi?.apiKey) env.GEMINI_API_KEY = opts.customApi.apiKey;
      if (opts.customApi?.baseUrl) env.GOOGLE_GEMINI_BASE_URL = opts.customApi.baseUrl;
    }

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
    let msgSegment = 0;
    let thoughtSegment = 0;
    let stderrTail = "";
    let availableThoughtValues: string[] = ["low", "medium", "high", "xhigh"];
    let supportsConfigOptions = false;

    const rejectAllPending = (reason: string) => {
      for (const [, p] of pendingRpc) {
        p.reject(new Error(reason));
      }
      pendingRpc.clear();
    };

    child.on("error", (err) => {
      rejectAllPending(`${this.config.label} process error: ${err.message}`);
    });

    child.on("exit", (code, signal) => {
      if (pendingRpc.size > 0) {
        const detail = stderrTail ? ` (${stderrTail.slice(-240)})` : "";
        rejectAllPending(
          `${this.config.label} exited unexpectedly (code=${String(code)}, signal=${String(signal)})${detail}`,
        );
      }
    });

    const sendRaw = (obj: unknown) => {
      if (child.stdin.writable) {
        child.stdin.write(JSON.stringify(obj) + "\n");
      }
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

    const syncConfigOptionsMeta = (configOptions?: AcpConfigOption[]) => {
      if (!Array.isArray(configOptions) || configOptions.length === 0) return;
      supportsConfigOptions = true;
      const thought = configOptions.find(
        (c) => c.category === "thought_level" || c.id === "thought_level",
      );
      if (thought?.options && thought.options.length > 0) {
        availableThoughtValues = thought.options.map((o) => o.value).filter(Boolean);
      }
    };

    const resolveThoughtLevel = (effort?: EffortLevel): string | null => {
      if (!effort || effort === "none") return null;
      if (availableThoughtValues.includes(effort)) return effort;
      if (effort === "max" && availableThoughtValues.includes("xhigh")) return "xhigh";
      if (effort === "xhigh" && availableThoughtValues.includes("max")) return "max";
      if (effort === "max" && availableThoughtValues.includes("high")) return "high";
      if (effort === "xhigh" && availableThoughtValues.includes("high")) return "high";
      return null;
    };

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
            const err = msg.error as { code?: number; message?: string };
            const isAuth =
              err.code === -32000 ||
              /authentication required|not logged in|login required/i.test(String(err.message ?? ""));
            if (isAuth) {
              this.invalidateCache();
              pending.reject(
                new Error(
                  `Google Antigravity 尚未登录或登录态已过期（${err.message ?? "Authentication required"}）。请点击右上角或 Harness 菜单中的「连接 Google」完成登录。`,
                ),
              );
            } else {
              pending.reject(new Error(err.message ?? JSON.stringify(msg.error)));
            }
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

        if (sessionUpdate === "config_option_update") {
          syncConfigOptionsMeta(update.configOptions as AcpConfigOption[] | undefined);
          return;
        }

        if (sessionUpdate === "agent_message_chunk") {
          const content = (update.content ?? {}) as Record<string, unknown>;
          if (typeof content.text === "string") {
            emit({
              type: "message.delta",
              turnId: activeTurnId,
              itemId: `acp-msg-${activeTurnId}-${msgSegment}`,
              text: content.text,
            });
          }
        } else if (sessionUpdate === "agent_thought_chunk") {
          const content = (update.content ?? {}) as Record<string, unknown>;
          if (typeof content.text === "string") {
            emit({
              type: "thinking.delta",
              turnId: activeTurnId,
              itemId: `acp-thought-${activeTurnId}-${thoughtSegment}`,
              text: content.text,
            });
          }
        } else if (sessionUpdate === "tool_call") {
          msgSegment += 1;
          thoughtSegment += 1;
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
          } else if (update.content) {
            emit({
              type: "tool.updated",
              turnId: activeTurnId,
              toolId: String(update.toolCallId ?? ""),
              outputDelta:
                typeof update.content === "string"
                  ? update.content
                  : JSON.stringify(update.content).slice(0, 400),
            });
          }
        }
      }
    });

    child.stderr.on("data", (d) => {
      const text = d.toString().trim();
      if (!text) return;
      stderrTail = `${stderrTail}\n${text}`.slice(-1000);
      emit({ type: "system.log", level: "warn", message: text.slice(0, 400) });
    });

    // 1. ACP initialize handshake
    const initRes = await callRpc<{
      agentCapabilities?: {
        mcpCapabilities?: { http?: boolean };
        sessionCapabilities?: { resume?: unknown; close?: unknown };
      };
    }>("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "disbot", version: "0.1.0" },
      clientCapabilities: {},
    });

    // 2. Attach Disbot's unified Surface Bridge MCP server over HTTP if supported
    const mcpServers =
      opts.surfaceMcpUrl && initRes?.agentCapabilities?.mcpCapabilities?.http
        ? [{ name: "disbot-surfaces", type: "http", url: opts.surfaceMcpUrl, headers: [] }]
        : [];

    let newRes: AcpSessionNewResult | null = null;
    if (acpSessionId && initRes?.agentCapabilities?.sessionCapabilities?.resume) {
      try {
        newRes = await callRpc<AcpSessionNewResult>("session/resume", {
          sessionId: acpSessionId,
          cwd: opts.cwd,
          mcpServers,
        });
      } catch {
        // Fallback to creating a fresh ACP session if resume target is gone
        acpSessionId = null;
      }
    }
    if (!acpSessionId) {
      newRes = await callRpc<AcpSessionNewResult>("session/new", {
        cwd: opts.cwd,
        mcpServers,
      });
      acpSessionId = newRes?.sessionId ?? null;
    }

    syncConfigOptionsMeta(newRes?.configOptions);

    // Capture server-reported initial model & thought_level so we skip redundant RPCs on turn 1
    const serverInitialModel = newRes?.configOptions?.find(
      (c) => c.category === "model" || c.id === "model",
    )?.currentValue;
    const serverInitialThought = newRes?.configOptions?.find(
      (c) => c.category === "thought_level" || c.id === "thought_level",
    )?.currentValue;

    // 3. Apply initial model, thought_level, and mode only when differing from server default
    let currentModel = opts.model ?? serverInitialModel;
    let currentEffort = opts.effort;

    const applyModel = async (modelId: string | undefined) => {
      if (!acpSessionId || !modelId || modelId === "default") return;
      if (supportsConfigOptions) {
        const res = await callRpc<{ configOptions?: AcpConfigOption[] }>(
          "session/set_config_option",
          {
            sessionId: acpSessionId,
            configId: "model",
            value: modelId,
          },
        ).catch(() => null);
        if (res?.configOptions) syncConfigOptionsMeta(res.configOptions);
        else {
          await callRpc("session/set_model", {
            sessionId: acpSessionId,
            modelId,
          }).catch(() => {});
        }
      } else {
        await callRpc("session/set_model", {
          sessionId: acpSessionId,
          modelId,
        }).catch(() => {});
      }
    };

    const applyEffort = async (effort: EffortLevel | undefined) => {
      if (!acpSessionId || !supportsConfigOptions) return;
      const mapped = resolveThoughtLevel(effort);
      if (!mapped) return;
      const res = await callRpc<{ configOptions?: AcpConfigOption[] }>(
        "session/set_config_option",
        {
          sessionId: acpSessionId,
          configId: "thought_level",
          value: mapped,
        },
      ).catch(() => null);
      if (res?.configOptions) syncConfigOptionsMeta(res.configOptions);
    };

    if (currentModel && currentModel !== "default" && currentModel !== serverInitialModel) {
      await applyModel(currentModel);
    }
    const desiredThought = resolveThoughtLevel(currentEffort);
    if (desiredThought && desiredThought !== serverInitialThought) {
      await applyEffort(currentEffort);
    }
    const acpMode = mapPermissionModeToAcp(opts.permissionMode);
    if (acpSessionId && supportsConfigOptions && acpMode && acpMode !== "default") {
      await callRpc("session/set_config_option", {
        sessionId: acpSessionId,
        configId: "mode",
        value: acpMode,
      }).catch(() => {});
    }

    if (acpSessionId) {
      emit({ type: "session.ready", providerSessionId: acpSessionId, model: currentModel });
    }

    const providerId = this.id;
    const supportsClose = Boolean(initRes?.agentCapabilities?.sessionCapabilities?.close);

    return {
      provider: providerId,
      async sendPrompt(prompt: string, turnId: string, turnOpts?: PromptTurnOptions) {
        if (!acpSessionId) throw new Error(`${providerId} ACP session not initialized`);
        activeTurnId = turnId;
        if (turnOpts?.model && turnOpts.model !== currentModel && turnOpts.model !== "default") {
          currentModel = turnOpts.model;
          await applyModel(turnOpts.model);
        }
        if (turnOpts?.effort && turnOpts.effort !== currentEffort) {
          currentEffort = turnOpts.effort;
          await applyEffort(turnOpts.effort);
        }
        try {
          const res = await callRpc<{
            stopReason?: string;
            usage?: {
              inputTokens?: number;
              outputTokens?: number;
              cachedReadTokens?: number;
            };
          }>("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: prompt }],
          });
          if (res?.usage) {
            emit({
              type: "usage.updated",
              turnId,
              inputTokens: res.usage.inputTokens,
              outputTokens: res.usage.outputTokens,
              cacheReadTokens: res.usage.cachedReadTokens,
            });
          }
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
        if (acpSessionId && supportsClose) {
          await callRpc("session/close", { sessionId: acpSessionId }).catch(() => {});
        }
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
      {
        bin: "agy",
        args: ["acp", "--process-per-session", "--disable-telemetry"],
        probeArgs: ["acp", "--disable-telemetry"],
        loginArgs: ["acp", "--login"],
        versionArgs: ["--version"],
      },
      { bin: "antigravity-acp", args: [] },
    ],
    installHint:
      "Install Google Antigravity CLI (`agy`): curl -fsSL https://antigravity.google/cli/install.sh | bash",
    supportsCustomApi: true,
    supportsBrowserLogin: true,
    probeLiveSession: true,
    defaultModels: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        isDefault: true,
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
      },
      {
        id: "gemini-4-carbon",
        label: "Gemini 4 Carbon",
        supportedEfforts: ["low", "medium", "high"],
        defaultEffort: "high",
      },
      {
        id: "gemini-4-hydrogen",
        label: "Gemini 4 Hydrogen",
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
      },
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
      {
        id: "default",
        label: "dsh Profile Default",
        isDefault: true,
        supportedEfforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      },
      {
        id: "deepseek-v4-pro",
        label: "DeepSeek V4 Pro",
        supportedEfforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      },
      {
        id: "deepseek-v4-flash",
        label: "DeepSeek V4 Flash",
        supportedEfforts: ["low", "medium", "high"],
        defaultEffort: "medium",
      },
      {
        id: "deepseek-reasoner",
        label: "DeepSeek Reasoner",
        supportedEfforts: ["medium", "high", "max"],
        defaultEffort: "high",
      },
      { id: "deepseek-chat", label: "DeepSeek Chat" },
    ],
  });
}
