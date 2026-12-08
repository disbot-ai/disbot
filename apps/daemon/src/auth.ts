import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import type { ProviderAuthSession, ProviderId } from "@pilot/contracts";
import { AcpAdapter } from "./adapters/acp.js";
import type { AdapterRegistry } from "./adapters/registry.js";

const KERNEL_BASE = `http://127.0.0.1:${process.env.DISBOT_KERNEL_PORT ?? "4311"}`;

interface ActiveAuthFlow {
  session: ProviderAuthSession;
  child: ChildProcessWithoutNullStreams;
  donePromise: Promise<{ ok: boolean; error?: string }>;
  resolveDone: (res: { ok: boolean; error?: string }) => void;
  outputTail: string;
}

async function openExternalBrowser(url: string): Promise<boolean> {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd, args, { stdio: "ignore", detached: true });
      p.unref();
      p.on("error", () => resolve(false));
      setTimeout(() => resolve(true), 150);
    } catch {
      resolve(false);
    }
  });
}

async function tryOpenDisbotAuthWindow(params: {
  sessionId: string;
  url: string;
  callbackPrefix: string;
  daemonCompleteUrl: string;
  title: string;
}): Promise<boolean> {
  try {
    const res = await fetch(`${KERNEL_BASE}/kernel/auth-window`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function closeDisbotAuthWindow(sessionId: string): Promise<void> {
  try {
    await fetch(`${KERNEL_BASE}/kernel/auth-window/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // ignore if desktop kernel is not running
  }
}

/**
 * Coordinates official CLI OAuth flows with Disbot's 2-tier login strategy:
 *   Tier 1: Silently reuse local official Keychain / CLI credentials.
 *   Tier 2: If absent (or user explicitly switches accounts), spawn the official
 *           `agy acp --login` PKCE flow and open the official Google OAuth URL inside
 *           Disbot's persistent Chromium session (`persist:disbot-user`) so existing
 *           web Google login state is reused seamlessly, with a 1-click System Browser fallback.
 */
export class ProviderAuthManager {
  private flows = new Map<string, ActiveAuthFlow>();

  constructor(
    private adapters: AdapterRegistry,
    private daemonBaseUrl: string,
    private onProvidersUpdated: () => Promise<void>,
  ) {}

  getSession(sessionId: string): ProviderAuthSession | null {
    return this.flows.get(sessionId)?.session ?? null;
  }

  async startBrowserLogin(
    provider: ProviderId,
    opts?: { mode?: "disbot-web" | "system-browser" },
  ): Promise<ProviderAuthSession> {
    if (provider !== "antigravity") {
      throw new Error(`Browser OAuth flow is currently supported for Google Antigravity only.`);
    }

    const adapter = this.adapters.get("antigravity");
    if (!(adapter instanceof AcpAdapter)) {
      throw new Error("Antigravity adapter unavailable.");
    }
    const resolved = await adapter.resolveBinary();
    if (!resolved || !resolved.loginArgs) {
      throw new Error(
        "Google Antigravity CLI (`agy`) not found. Install with: curl -fsSL https://antigravity.google/cli/install.sh | bash",
      );
    }

    // Cancel any stale pending auth flows for the same provider
    for (const [id, flow] of this.flows.entries()) {
      if (flow.session.provider === provider && flow.session.status === "pending") {
        await this.cancelAuth(id);
      }
    }

    const sessionId = `auth_${crypto.randomUUID().slice(0, 10)}`;
    const child = spawn(resolved.bin, resolved.loginArgs, {
      cwd: os.homedir(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let resolveDone!: (res: { ok: boolean; error?: string }) => void;
    const donePromise = new Promise<{ ok: boolean; error?: string }>((r) => {
      resolveDone = r;
    });

    let authUrl: string | null = null;
    let combined = "";

    const urlPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for official Google OAuth URL from `agy acp --login`."));
      }, 12_000);

      const inspectChunk = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        combined = `${combined}${text}`.slice(-4000);
        const flow = this.flows.get(sessionId);
        if (flow) flow.outputTail = combined;
        if (!authUrl) {
          const match = combined.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/);
          if (match?.[0]) {
            authUrl = match[0];
            clearTimeout(timer);
            resolve(authUrl);
          }
        }
      };

      child.stdout.on("data", inspectChunk);
      child.stderr.on("data", inspectChunk);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("exit", (code) => {
        if (!authUrl) {
          clearTimeout(timer);
          reject(
            new Error(
              `\`agy acp --login\` exited early (code=${String(code)}): ${combined.trim().slice(-240)}`,
            ),
          );
        }
      });
    });

    const url = await urlPromise;

    let callbackPrefix = "https://antigravity.google/oauth-callback";
    try {
      const parsed = new URL(url);
      const redir = parsed.searchParams.get("redirect_uri");
      if (redir) callbackPrefix = redir;
    } catch {
      // keep default official callback URL
    }

    const session: ProviderAuthSession = {
      sessionId,
      provider,
      authUrl: url,
      callbackPrefix,
      status: "pending",
      openedIn: "manual",
    };

    const flow: ActiveAuthFlow = {
      session,
      child,
      donePromise,
      resolveDone,
      outputTail: combined,
    };
    this.flows.set(sessionId, flow);

    child.on("exit", (code) => {
      if (flow.session.status === "pending") {
        if (code === 0) {
          flow.session.status = "completed";
          flow.resolveDone({ ok: true });
          void closeDisbotAuthWindow(sessionId);
          void this.onProvidersUpdated().catch(() => {});
        } else {
          const msg = flow.outputTail.trim().slice(-260) || `Login exited with code ${String(code)}`;
          flow.session.status = "failed";
          flow.session.error = msg;
          flow.resolveDone({ ok: false, error: msg });
        }
      }
    });

    const mode = opts?.mode ?? "disbot-web";
    if (mode === "system-browser") {
      const opened = await openExternalBrowser(url);
      session.openedIn = opened ? "system-browser" : "manual";
    } else {
      const openedInDisbot = await tryOpenDisbotAuthWindow({
        sessionId,
        url,
        callbackPrefix,
        daemonCompleteUrl: `${this.daemonBaseUrl}/api/providers/${provider}/auth/complete`,
        title: "登录 Google Antigravity",
      });
      if (openedInDisbot) {
        session.openedIn = "disbot-web";
      } else {
        const openedExt = await openExternalBrowser(url);
        session.openedIn = openedExt ? "system-browser" : "manual";
      }
    }

    return { ...session };
  }

  async openInSystemBrowser(sessionId: string): Promise<ProviderAuthSession> {
    const flow = this.flows.get(sessionId);
    if (!flow) throw new Error("Auth session not found or already closed.");
    await closeDisbotAuthWindow(sessionId);
    const opened = await openExternalBrowser(flow.session.authUrl);
    flow.session.openedIn = opened ? "system-browser" : "manual";
    return { ...flow.session };
  }

  async completeAuth(sessionId: string, codeOrUrl: string): Promise<ProviderAuthSession> {
    const flow = this.flows.get(sessionId);
    if (!flow) throw new Error("Auth session not found or already expired.");
    if (flow.session.status !== "pending") {
      return { ...flow.session };
    }

    const trimmed = codeOrUrl.trim();
    if (!trimmed) throw new Error("Authorization code or callback URL is empty.");

    flow.child.stdin.write(`${trimmed}\n`);
    flow.child.stdin.end();

    const result = await Promise.race([
      flow.donePromise,
      new Promise<{ ok: boolean; error?: string }>((resolve) =>
        setTimeout(() => resolve({ ok: false, error: "Timed out verifying Google OAuth code." }), 15_000),
      ),
    ]);

    if (!result.ok && flow.session.status === "pending") {
      flow.session.status = "failed";
      flow.session.error = result.error ?? "Google login failed.";
    }
    await closeDisbotAuthWindow(sessionId);
    if (result.ok) {
      await this.onProvidersUpdated();
    }
    return { ...flow.session };
  }

  async cancelAuth(sessionId: string): Promise<void> {
    const flow = this.flows.get(sessionId);
    if (!flow) return;
    if (flow.session.status === "pending") {
      flow.session.status = "cancelled";
      flow.resolveDone({ ok: false, error: "Cancelled" });
    }
    if (!flow.child.killed) {
      flow.child.kill("SIGTERM");
    }
    await closeDisbotAuthWindow(sessionId);
  }

  async disposeAll(): Promise<void> {
    for (const id of [...this.flows.keys()]) {
      await this.cancelAuth(id);
    }
  }
}
