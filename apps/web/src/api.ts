import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  CustomApiConfig,
  EffortLevel,
  HandoffThreadRequest,
  InlineReviewComment,
  PermissionMode,
  ProviderAuthSession,
  ProviderId,
  ProviderStatus,
  StoredEvent,
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfacePolicy,
  SurfaceTarget,
  Thread,
  WorkspaceDiff,
  WsClientMessage,
  WsServerMessage,
} from "@pilot/contracts";

export interface BootstrapResponse {
  version: string;
  defaultCwd: string;
  providers: ProviderStatus[];
  surfaces: SurfaceAdapterInfo[];
  threads: Thread[];
  pendingApprovals: ApprovalRequest[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  bootstrap: (refresh = false) =>
    req<BootstrapResponse>(refresh ? "/api/bootstrap?refresh=1" : "/api/bootstrap"),
  refreshProviders: () =>
    req<{ providers: ProviderStatus[] }>("/api/providers/refresh", { method: "POST" }),
  startProviderAuth: (
    provider: ProviderId,
    mode: "disbot-web" | "system-browser" = "disbot-web",
  ) =>
    req<{ session: ProviderAuthSession }>(`/api/providers/${provider}/auth/start`, {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  getProviderAuth: (provider: ProviderId, sessionId: string) =>
    req<{ session: ProviderAuthSession }>(
      `/api/providers/${provider}/auth/${encodeURIComponent(sessionId)}`,
    ),
  completeProviderAuth: (provider: ProviderId, sessionId: string, codeOrUrl: string) =>
    req<{ session: ProviderAuthSession; providers?: ProviderStatus[] }>(
      `/api/providers/${provider}/auth/complete`,
      {
        method: "POST",
        body: JSON.stringify({ sessionId, codeOrUrl }),
      },
    ),
  openProviderAuthInSystemBrowser: (provider: ProviderId, sessionId: string) =>
    req<{ session: ProviderAuthSession }>(`/api/providers/${provider}/auth/system-browser`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  cancelProviderAuth: (provider: ProviderId, sessionId: string) =>
    req<{ ok: boolean }>(`/api/providers/${provider}/auth/cancel`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  openPersonalAgent: (provider?: "claude" | "codex" | "antigravity" | "deepseek") =>
    req<{ thread: Thread }>("/api/personal-agent", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }),
  createThread: (body: CreateThreadRequest) =>
    req<{ thread: Thread }>("/api/threads", { method: "POST", body: JSON.stringify(body) }),
  updateThread: (id: string, patch: { title?: string; taskGroup?: string | null }) =>
    req<{ thread: Thread }>(`/api/threads/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteThread: (id: string) => req<{ ok: boolean }>(`/api/threads/${id}`, { method: "DELETE" }),
  getEvents: (id: string) => req<{ events: StoredEvent[] }>(`/api/threads/${id}/events`),
  sendMessage: (
    id: string,
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode },
  ) =>
    req<{ ok: boolean }>(`/api/threads/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ prompt, ...opts }),
    }),
  interrupt: (id: string) => req<{ ok: boolean }>(`/api/threads/${id}/interrupt`, { method: "POST" }),
  getDiff: (id: string) => req<{ diff: WorkspaceDiff }>(`/api/threads/${id}/diff`),
  sendReview: (id: string, comments: InlineReviewComment[], generalNote?: string) =>
    req<{ ok: boolean }>(`/api/threads/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ comments, generalNote }),
    }),
  handoff: (id: string, body: HandoffThreadRequest) =>
    req<{ thread: Thread }>(`/api/threads/${id}/handoff`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  commit: (id: string, message: string) =>
    req<{ output: string; diff: WorkspaceDiff }>(`/api/threads/${id}/commit`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  mergeWorktree: (id: string, commitMessage: string, cleanup = true) =>
    req<{ summary: string; thread: Thread }>(`/api/threads/${id}/merge`, {
      method: "POST",
      body: JSON.stringify({ commitMessage, cleanup }),
    }),
  resolveApproval: (id: string, decision: ApprovalDecision) =>
    req<{ ok: boolean }>(`/api/approvals/${id}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  listSurfaceTargets: (adapterId: string, cwd?: string) =>
    req<{ targets: SurfaceTarget[] }>(
      `/api/surfaces/${encodeURIComponent(adapterId)}/targets${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`,
    ),
  attachSurface: (
    threadId: string,
    body: { adapterId: string; targetId: string; policy?: SurfacePolicy; initialUrl?: string },
  ) =>
    req<{ binding: SurfaceBinding }>(`/api/threads/${threadId}/surfaces`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  detachSurface: (bindingId: string) =>
    req<{ ok: boolean }>(`/api/surfaces/bindings/${encodeURIComponent(bindingId)}`, {
      method: "DELETE",
    }),
  getSettings: () => req<{ customApiByProvider: Record<string, CustomApiConfig> }>("/api/settings"),
  saveSettings: (customApiByProvider: Record<string, CustomApiConfig>) =>
    req<{ ok: boolean }>("/api/settings", {
      method: "POST",
      body: JSON.stringify({ customApiByProvider }),
    }),
};

export class PilotSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private disposed = false;

  constructor(private onMessage: (msg: WsServerMessage) => void) {
    this.connect();
  }

  private connect() {
    if (this.disposed) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onmessage = (ev) => {
      try {
        this.onMessage(JSON.parse(ev.data) as WsServerMessage);
      } catch {
        // ignore malformed frame
      }
    };

    ws.onclose = () => {
      if (this.disposed) return;
      this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
    };
  }

  send(msg: WsClientMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  dispose() {
    this.disposed = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    if (!this.ws) return;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      const ws = this.ws;
      ws.onopen = () => ws.close();
      ws.onmessage = null;
      ws.onclose = null;
    } else if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}
