import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
} from "@pilot/contracts";
import type { SurfaceAdapter, SurfaceCallbacks, SurfaceSession } from "./base.js";

const KERNEL_PORT = Number(process.env.DISBOT_KERNEL_PORT ?? 4311);
const KERNEL_BASE = `http://127.0.0.1:${KERNEL_PORT}`;

async function kernelFetch<T>(path: string, init?: RequestInit, timeoutMs = 12_000): Promise<T> {
  const res = await fetch(`${KERNEL_BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Disbot Chromium kernel error (${res.status}): ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

class ElectronWebViewSession implements SurfaceSession {
  readonly bindingId: string;
  private controlOwner: "agent" | "human" | "idle";

  constructor(
    private binding: SurfaceBinding,
    private callbacks: SurfaceCallbacks,
  ) {
    this.bindingId = binding.bindingId;
    this.controlOwner = binding.controlOwner;
  }

  async ensureReady(): Promise<void> {
    try {
      const res = await kernelFetch<{
        state?: { url?: string; title?: string };
      }>(`/kernel/views/${encodeURIComponent(this.bindingId)}/ensure`, {
        method: "POST",
        body: JSON.stringify({ url: this.binding.currentUrl || "https://github.com" }),
      });
      if (res.state) {
        this.callbacks.onBindingUpdate({
          currentUrl: res.state.url || this.binding.currentUrl,
          title: res.state.title || this.binding.title,
        });
      }
    } catch {
      // Desktop shell may attach lazily; renderer also invokes ensureView via IPC
    }
  }

  async startStream(): Promise<void> {
    // Native Electron WebContentsView renders directly at 120fps via Chromium compositor
    this.callbacks.onBindingUpdate({ streaming: true });
  }

  async stopStream(): Promise<void> {
    this.callbacks.onBindingUpdate({ streaming: false });
  }

  async sendPointer(event: SurfacePointerEvent): Promise<void> {
    await kernelFetch(`/kernel/views/${encodeURIComponent(this.bindingId)}/pointer`, {
      method: "POST",
      body: JSON.stringify(event),
    });
  }

  async sendKey(event: SurfaceKeyEvent): Promise<void> {
    await kernelFetch(`/kernel/views/${encodeURIComponent(this.bindingId)}/key`, {
      method: "POST",
      body: JSON.stringify(event),
    });
  }

  async performAction(action: SurfaceDeviceAction): Promise<void> {
    if (action.type === "handoff_to_human") {
      this.controlOwner = "human";
      this.callbacks.onBindingUpdate({
        controlOwner: "human",
        handoffReason: action.reason,
      });
      return;
    }

    if (action.type === "resume_agent") {
      this.controlOwner = "agent";
      this.callbacks.onBindingUpdate({
        controlOwner: "agent",
        handoffReason: undefined,
      });
      return;
    }

    if (action.type === "navigate") {
      const res = await kernelFetch<{ state?: { url?: string; title?: string } }>(
        `/kernel/views/${encodeURIComponent(this.bindingId)}/navigate`,
        {
          method: "POST",
          body: JSON.stringify({ url: action.url }),
        },
        25_000,
      );
      this.callbacks.onBindingUpdate({
        currentUrl: res.state?.url || action.url,
        title: res.state?.title || this.binding.title,
      });
      return;
    }

    if (action.type === "back" || action.type === "forward" || action.type === "reload") {
      const res = await kernelFetch<{ state?: { url?: string; title?: string } }>(
        `/kernel/views/${encodeURIComponent(this.bindingId)}/action`,
        {
          method: "POST",
          body: JSON.stringify({ type: action.type }),
        },
      );
      if (res.state) {
        this.callbacks.onBindingUpdate({
          currentUrl: res.state.url || this.binding.currentUrl,
          title: res.state.title || this.binding.title,
        });
      }
      return;
    }

    if (action.type === "focus_native") {
      await kernelFetch(`/kernel/views/${encodeURIComponent(this.bindingId)}/action`, {
        method: "POST",
        body: JSON.stringify({ type: "focus" }),
      }).catch(() => {});
    }
  }

  async snapshot(): Promise<SurfaceSnapshot> {
    const res = await kernelFetch<{ snapshot: SurfaceSnapshot }>(
      `/kernel/views/${encodeURIComponent(this.bindingId)}/snapshot`,
      { method: "POST" },
    );
    return res.snapshot;
  }

  async screenshot(): Promise<{ mimeType: string; dataBase64: string }> {
    const res = await kernelFetch<{
      screenshot: { mimeType: string; dataBase64: string };
    }>(`/kernel/views/${encodeURIComponent(this.bindingId)}/screenshot`, {
      method: "POST",
    });
    return res.screenshot;
  }

  async detach(): Promise<void> {
    await kernelFetch(`/kernel/views/${encodeURIComponent(this.bindingId)}`, {
      method: "DELETE",
    }).catch(() => {});
  }
}

/**
 * First-class Built-in Real Chromium Kernel Adapter (Electron `WebContentsView`).
 * Shares the persistent `persist:disbot-user` profile across all Agents while giving
 * each surface native 120fps rendering + real DOM/input control for Agents.
 */
export class ElectronBrowserSurfaceAdapter implements SurfaceAdapter {
  readonly id = "electron-webview";

  async detect(): Promise<SurfaceAdapterInfo> {
    let installed = false;
    let version: string | null = null;
    try {
      const health = await kernelFetch<{ ok?: boolean; chromiumVersion?: string }>("/kernel/health");
      installed = Boolean(health.ok);
      version = health.chromiumVersion ? `Chromium ${health.chromiumVersion}` : "Chromium";
    } catch {
      installed = false;
    }

    return {
      id: this.id,
      kind: "browser",
      location: "local",
      renderMode: "canvas",
      label: "Disbot Built-in Chromium",
      installed,
      binaryPath: installed ? KERNEL_BASE : null,
      version,
      capabilities: {
        liveStream: true,
        pointerInput: true,
        keyboardInput: true,
        touchGestures: false,
        terminalStream: false,
        semanticSnapshot: true,
        nativeFocus: true,
        navigationBar: true,
        hardwareButtons: false,
        supportsRemote: false,
      },
      installHint: "Launch via `pnpm dev:desktop` or the Disbot desktop app.",
    };
  }

  async listTargets(): Promise<SurfaceTarget[]> {
    return [
      {
        targetId: "disbot-chromium-profile",
        kind: "browser",
        location: "local",
        renderMode: "canvas",
        hostLabel: "Built-in Chromium",
        title: "Disbot Browser",
        subtitle: "Persistent local Chromium profile (shared logins, isolated pages)",
        orientation: "landscape",
        loggedInSession: true,
      },
    ];
  }

  async attach(
    binding: SurfaceBinding,
    callbacks: SurfaceCallbacks,
  ): Promise<SurfaceSession> {
    const session = new ElectronWebViewSession(binding, callbacks);
    await session.ensureReady();
    return session;
  }
}
