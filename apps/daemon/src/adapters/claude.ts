import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import readline from "node:readline";
import { promisify } from "node:util";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  ModelOption,
  ProviderAuthStatus,
  ProviderStatus,
} from "@pilot/contracts";

const execFileAsync = promisify(execFile);
import {
  killProcessTree,
  readCliVersion,
  whichBinary,
  type AgentAdapter,
  type AgentSession,
  type PromptTurnOptions,
} from "./base.js";
import { extractToolMediaFromValue, loadPromptAttachmentData } from "../media.js";

const CLAUDE_MODELS: ModelOption[] = [
  {
    id: "default",
    label: "Claude Default (account setting)",
    isDefault: true,
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "opus",
    label: "Claude Opus (latest)",
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "sonnet",
    label: "Claude Sonnet (latest)",
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "medium",
  },
  {
    id: "haiku",
    label: "Claude Haiku (fast)",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "low",
  },
];

interface PendingControlRequest {
  requestId: string;
  input: unknown;
}

/**
 * Claude Code CLI adapter speaking official bidirectional stream-json over stdio.
 * Never reads or uploads ~/.claude.json; uses process-local env for optional custom APIs.
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = "claude" as const;

  private async probeClaudeAuth(binaryPath: string): Promise<{
    authStatus: ProviderAuthStatus;
    accountLabel: string | null;
  }> {
    try {
      const { stdout } = await execFileAsync(binaryPath, ["auth", "status"], {
        timeout: 4000,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        loggedIn?: boolean;
        email?: string;
        subscriptionType?: string;
        authMethod?: string;
      };
      if (parsed.loggedIn) {
        const label =
          [parsed.email, parsed.subscriptionType].filter(Boolean).join(" · ") ||
          parsed.authMethod ||
          "已登录";
        return { authStatus: "authenticated", accountLabel: label };
      }
      return { authStatus: "needs_login", accountLabel: null };
    } catch {
      return { authStatus: "unknown", accountLabel: null };
    }
  }

  async detect(): Promise<ProviderStatus> {
    const binaryPath = await whichBinary("claude");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    const auth = binaryPath
      ? await this.probeClaudeAuth(binaryPath)
      : { authStatus: "needs_login" as const, accountLabel: null };
    return {
      id: "claude",
      label: "Claude Code",
      protocol: "claude-stream-json",
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      installHint: "Install Claude Code CLI: curl -fsSL https://claude.ai/install.sh | bash",
      supportsCustomApi: true,
      authStatus: auth.authStatus,
      accountLabel: auth.accountLabel,
      reuseSource: "~/.claude",
      models: CLAUDE_MODELS,
      defaultModel: "default",
    };
  }

  async startSession(
    opts: AgentStartOptions,
    emit: (event: CanonicalEvent) => void,
  ): Promise<AgentSession> {
    const binaryPath = await whichBinary("claude");
    if (!binaryPath) {
      throw new Error("Claude Code CLI (`claude`) not found in PATH.");
    }

    const args = [
      "--print",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-prompts",
      "host",
      // Never attach to external Chrome extension inside Disbot; keep all other user ~/.claude MCPs intact
      "--no-chrome",
    ];

    if (opts.surfaceMcpUrl) {
      // Additive per-process MCP merge (no --strict-mcp-config): preserves 100% of user's own MCP servers
      args.push(
        "--mcp-config",
        JSON.stringify({
          mcpServers: {
            "disbot-browser": {
              type: "http",
              url: opts.surfaceMcpUrl,
            },
          },
        }),
        "--append-system-prompt",
        "Disbot local surfaces: Ordinary coding/chat needs no browser, desktop GUI, or phone; never open them unasked. For websites, never use external Chrome/Playwright/ego-browser — load `disbot-browser` MCP browser tools on demand via ToolSearch (`browser_open`, `surface_snapshot`, `browser_screenshot`, `surface_click`, `surface_type`, `browser_scroll`). For native macOS desktop apps (Notes, Finder, WeChat, Settings, etc.), load `disbot-browser` CUA tools on demand (`cua_list_windows`, `cua_launch_app`, `cua_window_state`, `cua_act`) and act in the background via AX element_tokens without stealing focus. For iPhone / 手机 tasks, NEVER use external `iphone-use` CLI/skill or probe `:44321`/`:8100` — call `disbot-browser` phone tools (`phone_launch_app`, `phone_act`, `phone_screenshot`, `phone_elements`) directly without reading `SKILL.md` or checking `phone_status` first; both `phone_launch_app` and `phone_act` automatically return the updated `#1..#N` clickable button list, so chain `phone_act(action='tap', element=<id>)` or `targetText` directly! Call `surface_handoff` for login, 2FA, CAPTCHA, or payment.",
      );
    }

    if (opts.resumeSessionId) {
      args.push("--resume", opts.resumeSessionId);
    }
    if (opts.model && opts.model !== "default") {
      args.push("--model", opts.model);
    }
    if (opts.effort && opts.effort !== "none") {
      args.push("--effort", opts.effort === "xhigh" ? "max" : opts.effort);
    }
    if (opts.permissionMode && opts.permissionMode !== "default") {
      args.push(
        "--permission-mode",
        opts.permissionMode === "bypass" ? "bypassPermissions" : opts.permissionMode,
      );
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // Native ToolSearch defers MCP tool schemas until actually needed (~0 idle token overhead)
      ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || "true",
    };
    // Per-thread env isolation: never mutates user global ~/.claude/settings.json
    if (opts.customApi?.baseUrl) env.ANTHROPIC_BASE_URL = opts.customApi.baseUrl;
    if (opts.customApi?.apiKey) env.ANTHROPIC_AUTH_TOKEN = opts.customApi.apiKey;
    if (opts.customApi?.model) env.ANTHROPIC_MODEL = opts.customApi.model;

    const child: ChildProcessWithoutNullStreams = spawn(binaryPath, args, {
      cwd: opts.cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    let activeTurnId = "";
    let turnCompleted = false;
    let turnAborted = false;
    const pendingControls = new Map<string, PendingControlRequest>();
    const openToolIds = new Set<string>();
    let stderrBuf = "";

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (turnAborted) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        emit({ type: "system.log", level: "info", message: trimmed });
        return;
      }

      const msgType = String(msg.type ?? "");
      if (msgType === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
        emit({
          type: "session.ready",
          providerSessionId: msg.session_id,
          model: typeof msg.model === "string" ? msg.model : undefined,
        });
        return;
      }

      if (msgType === "stream_event" && msg.event && typeof msg.event === "object") {
        const ev = msg.event as Record<string, unknown>;
        if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
          const delta = ev.delta as Record<string, unknown>;
          const itemId = `claude-${String(ev.index ?? 0)}`;
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            emit({ type: "message.delta", turnId: activeTurnId, itemId, text: delta.text });
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
            emit({ type: "thinking.delta", turnId: activeTurnId, itemId, text: delta.thinking });
          }
        }
        return;
      }

      if (msgType === "assistant" && msg.message && typeof msg.message === "object") {
        const message = msg.message as { content?: Array<Record<string, unknown>> };
        for (const block of message.content ?? []) {
          if (block.type === "tool_use") {
            const toolId = String(block.id ?? crypto.randomUUID());
            openToolIds.add(toolId);
            emit({
              type: "tool.started",
              turnId: activeTurnId,
              toolId,
              name: String(block.name ?? "tool"),
              inputSummary: JSON.stringify(block.input ?? {}).slice(0, 320),
            });
          }
        }
        return;
      }

      if (msgType === "user" && msg.message && typeof msg.message === "object") {
        const message = msg.message as { content?: Array<Record<string, unknown>> };
        for (const block of message.content ?? []) {
          if (block.type === "tool_result") {
            const toolId = String(block.tool_use_id ?? "");
            if (toolId) openToolIds.delete(toolId);
            const extracted = extractToolMediaFromValue(block.content, "Tool image", "claude");
            const contentText =
              extracted.sanitizedText ||
              (typeof block.content === "string"
                ? block.content
                : JSON.stringify(block.content ?? ""));
            emit({
              type: "tool.completed",
              turnId: activeTurnId,
              toolId,
              ok: !block.is_error,
              outputSummary: contentText.slice(0, 400),
              ...(extracted.media.length > 0 ? { media: extracted.media } : {}),
            });
          }
        }
        return;
      }

      if (msgType === "control_request") {
        const requestId = String(msg.request_id ?? crypto.randomUUID());
        const request = (msg.request ?? {}) as Record<string, unknown>;
        const toolName = String(request.tool_name ?? request.subtype ?? "permission");
        const input = request.input ?? request;
        const approvalId = `claude-ctrl-${requestId}`;
        pendingControls.set(approvalId, { requestId, input });
        emit({
          type: "approval.requested",
          approvalId,
          turnId: activeTurnId,
          kind: toolName.toLowerCase().includes("bash") ? "command" : "permission",
          title: `Claude requests: ${toolName}`,
          detail: JSON.stringify(input, null, 2).slice(0, 1200),
          rawPayload: msg,
        });
        return;
      }

      if (msgType === "result") {
        turnCompleted = true;
        const usage = (msg.usage ?? {}) as Record<string, number>;
        if (usage.input_tokens || usage.output_tokens || msg.total_cost_usd) {
          emit({
            type: "usage.updated",
            turnId: activeTurnId,
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            cacheReadTokens: usage.cache_read_input_tokens,
            costUsd: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
          });
        }
        if (msg.is_error) {
          emit({
            type: "turn.failed",
            turnId: activeTurnId,
            error: String(msg.result ?? "Claude turn failed"),
          });
        } else {
          emit({
            type: "turn.completed",
            turnId: activeTurnId,
            summary: typeof msg.result === "string" ? msg.result.slice(0, 300) : undefined,
          });
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      if (text.trim()) {
        emit({ type: "system.log", level: "warn", message: text.trim().slice(0, 500) });
      }
    });

    child.on("exit", (code, signal) => {
      if (activeTurnId && !turnCompleted && !turnAborted) {
        turnCompleted = true;
        for (const toolId of openToolIds) {
          emit({
            type: "tool.completed",
            turnId: activeTurnId,
            toolId,
            ok: false,
            outputSummary: `Agent 进程意外退出 (code=${code}, signal=${signal})`,
          });
        }
        openToolIds.clear();
        emit({
          type: "turn.failed",
          turnId: activeTurnId,
          error: `Claude 进程意外退出 (code=${code}, signal=${signal})${stderrBuf ? `: ${stderrBuf.slice(-300)}` : ""}`,
        });
      }
    });

    return {
      provider: "claude",
      isAlive() {
        return !turnAborted && !child.killed && child.exitCode === null;
      },
      async sendPrompt(prompt: string, turnId: string, turnOpts?: PromptTurnOptions) {
        activeTurnId = turnId;
        turnCompleted = false;
        turnAborted = false;
        openToolIds.clear();
        const contentBlocks: Array<Record<string, unknown>> = [];
        for (const att of turnOpts?.attachments ?? []) {
          const loaded = loadPromptAttachmentData(att);
          if (loaded) {
            contentBlocks.push({
              type: "image",
              source: {
                type: "base64",
                media_type: loaded.mimeType,
                data: loaded.dataBase64,
              },
            });
          }
        }
        contentBlocks.push({
          type: "text",
          text: prompt.trim() ? prompt : "请查看附件图片。",
        });
        const payload = {
          type: "user",
          message: {
            role: "user",
            content: contentBlocks,
          },
        };
        child.stdin.write(JSON.stringify(payload) + "\n");
      },
      async interrupt() {
        turnAborted = true;
        pendingControls.clear();
        rl.close();
        killProcessTree(child.pid, 150);
        if (activeTurnId && !turnCompleted) {
          turnCompleted = true;
          emit({ type: "turn.completed", turnId: activeTurnId, summary: "已中止" });
        }
      },
      async resolveApproval(approvalId: string, decision: ApprovalDecision) {
        const pending = pendingControls.get(approvalId);
        if (!pending) return;
        pendingControls.delete(approvalId);
        const allow = decision === "approve" || decision === "approve_session";
        const response = {
          type: "control_response",
          response: {
            subtype: "success",
            request_id: pending.requestId,
            response: allow
              ? { behavior: "allow", updatedInput: pending.input }
              : { behavior: "deny", message: "Denied by user in Pilot" },
          },
        };
        child.stdin.write(JSON.stringify(response) + "\n");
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
