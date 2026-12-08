export type ProviderId = "claude" | "codex" | "antigravity" | "deepseek";

export type ProviderProtocol = "claude-stream-json" | "codex-app-server" | "acp";

export type EffortLevel = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export type PermissionMode = "default" | "acceptEdits" | "plan" | "bypass";

export interface ModelOption {
  id: string;
  label: string;
  isDefault?: boolean;
  supportedEfforts?: EffortLevel[];
  defaultEffort?: EffortLevel;
}

export type ProviderAuthStatus = "authenticated" | "needs_login" | "unknown";

export interface ProviderAuthMethod {
  id: string;
  name: string;
  description?: string;
}

export interface ProviderAuthSession {
  sessionId: string;
  provider: ProviderId;
  authUrl: string;
  callbackPrefix?: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  openedIn?: "disbot-web" | "system-browser" | "manual";
  error?: string;
}

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  protocol: ProviderProtocol;
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  installHint: string;
  supportsCustomApi?: boolean;
  authStatus?: ProviderAuthStatus;
  accountLabel?: string | null;
  authMethods?: ProviderAuthMethod[];
  supportsBrowserLogin?: boolean;
  models: ModelOption[];
  defaultModel: string | null;
}

export interface CustomApiConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface AgentStartOptions {
  threadId: string;
  provider: ProviderId;
  cwd: string;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
  resumeSessionId?: string;
  /** Process-level overrides; never mutates user global config files. */
  customApi?: CustomApiConfig;
  /** Local MCP server URL (e.g. Pilot Surface Bridge) injected per-thread. */
  surfaceMcpUrl?: string;
}

export type CanonicalEvent =
  | {
      type: "session.ready";
      providerSessionId: string;
      model?: string;
    }
  | {
      type: "turn.started";
      turnId: string;
      prompt: string;
    }
  | {
      type: "message.delta";
      turnId: string;
      itemId: string;
      text: string;
    }
  | {
      type: "thinking.delta";
      turnId: string;
      itemId: string;
      text: string;
    }
  | {
      type: "tool.started";
      turnId: string;
      toolId: string;
      name: string;
      inputSummary: string;
    }
  | {
      type: "tool.updated";
      turnId: string;
      toolId: string;
      outputDelta: string;
    }
  | {
      type: "tool.completed";
      turnId: string;
      toolId: string;
      ok: boolean;
      outputSummary?: string;
    }
  | {
      type: "approval.requested";
      approvalId: string;
      turnId: string;
      kind: "command" | "file_change" | "permission" | "surface_handoff";
      title: string;
      detail: string;
      rawPayload?: unknown;
    }
  | {
      type: "approval.resolved";
      approvalId: string;
      decision: "approve" | "approve_session" | "deny";
    }
  | {
      type: "usage.updated";
      turnId: string;
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      costUsd?: number;
    }
  | {
      type: "turn.completed";
      turnId: string;
      summary?: string;
    }
  | {
      type: "turn.failed";
      turnId: string;
      error: string;
    }
  | {
      type: "system.log";
      level: "info" | "warn" | "error";
      message: string;
    };

export interface StoredEvent {
  seq: number;
  threadId: string;
  ts: number;
  event: CanonicalEvent;
}
