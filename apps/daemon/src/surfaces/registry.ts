import crypto from "node:crypto";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfacePolicy,
  SurfaceSnapshot,
  SurfaceTarget,
  SurfaceTerminalChunk,
} from "@pilot/contracts";
import type { PilotDb } from "../db.js";
import type { SurfaceAdapter, SurfaceSession } from "./base.js";
import { EgoBrowserSurfaceAdapter } from "./browser-ego.js";
import { ElectronBrowserSurfaceAdapter } from "./browser-electron.js";
import { CuaDesktopSurfaceAdapter } from "./desktop-cua.js";
import { PhoneSurfaceAdapter, RemoteDesktopSurfaceAdapter } from "./remote-and-phone.js";
import { CliSurfaceAdapter } from "./terminal-cli.js";

export interface SurfaceHubListeners {
  onBindingUpdated(binding: SurfaceBinding): void;
  onFrame(frame: SurfaceFrame): void;
  onTerminalData(chunk: SurfaceTerminalChunk): void;
  onHandoffRequested(binding: SurfaceBinding, reason: string): void;
}

export class SurfaceRegistry {
  private adapters = new Map<string, SurfaceAdapter>();
  private sessions = new Map<string, SurfaceSession>();
  private bindings = new Map<string, SurfaceBinding>();

  constructor(
    private db: PilotDb,
    private listeners: SurfaceHubListeners,
  ) {
    this.register(new ElectronBrowserSurfaceAdapter());
    this.register(new EgoBrowserSurfaceAdapter());
    this.register(new CliSurfaceAdapter());
    this.register(new CuaDesktopSurfaceAdapter());
    this.register(new RemoteDesktopSurfaceAdapter());
    this.register(new PhoneSurfaceAdapter());

    // Restore saved bindings as idle until attached/streamed
    for (const b of this.db.listSurfaceBindings()) {
      const clean: SurfaceBinding = { ...b, streaming: false };
      this.bindings.set(clean.bindingId, clean);
      this.db.upsertSurfaceBinding(clean);
    }
  }

  register(adapter: SurfaceAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  async detectAll(): Promise<SurfaceAdapterInfo[]> {
    return Promise.all([...this.adapters.values()].map((a) => a.detect()));
  }

  async listTargets(adapterId: string, context?: { cwd?: string }): Promise<SurfaceTarget[]> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter) throw new Error(`Unknown surface adapter: ${adapterId}`);
    return adapter.listTargets(context);
  }

  getBinding(bindingId: string): SurfaceBinding | undefined {
    return this.bindings.get(bindingId);
  }

  listBindings(threadId?: string): SurfaceBinding[] {
    const all = [...this.bindings.values()];
    return threadId ? all.filter((b) => b.threadId === threadId) : all;
  }

  async attachToThread(opts: {
    threadId: string;
    adapterId: string;
    targetId: string;
    policy?: SurfacePolicy;
    initialUrl?: string;
    cwd?: string;
  }): Promise<SurfaceBinding> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) throw new Error(`Unknown surface adapter: ${opts.adapterId}`);

    const targets = await adapter.listTargets({ cwd: opts.cwd });
    const target = targets.find((t) => t.targetId === opts.targetId) ?? targets[0];
    if (!target) throw new Error(`No target available for surface adapter ${opts.adapterId}`);

    const binding: SurfaceBinding = {
      bindingId: `surf_${crypto.randomUUID().slice(0, 10)}`,
      threadId: opts.threadId,
      adapterId: adapter.id,
      kind: target.kind,
      location: target.location,
      renderMode: target.renderMode,
      hostLabel: target.hostLabel,
      targetId: target.targetId,
      title: target.title,
      orientation: target.orientation,
      policy: opts.policy ?? "approve_actions",
      controlOwner: "human",
      currentUrl: opts.initialUrl,
      streaming: false,
      updatedAt: Date.now(),
    };

    this.bindings.set(binding.bindingId, binding);
    this.db.upsertSurfaceBinding(binding);

    const session = await adapter.attach(
      binding,
      {
        onFrame: (frame) => this.listeners.onFrame(frame),
        onTerminalData: (chunk) => this.listeners.onTerminalData(chunk),
        onBindingUpdate: (patch) => {
          const cur = this.bindings.get(binding.bindingId);
          if (!cur) return;
          const next: SurfaceBinding = { ...cur, ...patch, updatedAt: Date.now() };
          this.bindings.set(binding.bindingId, next);
          this.db.upsertSurfaceBinding(next);
          this.listeners.onBindingUpdated(next);
        },
        onHandoffRequested: (reason) => {
          const cur = this.bindings.get(binding.bindingId);
          if (cur) this.listeners.onHandoffRequested(cur, reason);
        },
      },
      { cwd: opts.cwd },
    );

    this.sessions.set(binding.bindingId, session);
    const updated = this.bindings.get(binding.bindingId)!;
    this.listeners.onBindingUpdated(updated);
    return updated;
  }

  private async ensureActiveSession(bindingId: string): Promise<SurfaceSession | undefined> {
    const existing = this.sessions.get(bindingId);
    if (existing) return existing;

    const binding = this.bindings.get(bindingId);
    if (!binding) return undefined;

    // When Disbot Desktop's built-in Chromium kernel is live, lazily hydrate browser bindings
    const adapter =
      binding.kind === "browser" && binding.adapterId === "electron-webview"
        ? this.adapters.get("electron-webview")
        : binding.kind === "browser"
          ? (await this.adapters.get("electron-webview")?.detect())?.installed
            ? this.adapters.get("electron-webview")
            : this.adapters.get(binding.adapterId)
          : undefined;
    if (!adapter) return undefined;

    const session = await adapter.attach(binding, {
      onFrame: (frame) => this.listeners.onFrame(frame),
      onTerminalData: (chunk) => this.listeners.onTerminalData(chunk),
      onBindingUpdate: (patch) => {
        const cur = this.bindings.get(bindingId);
        if (!cur) return;
        const next: SurfaceBinding = { ...cur, ...patch, updatedAt: Date.now() };
        this.bindings.set(bindingId, next);
        this.db.upsertSurfaceBinding(next);
        this.listeners.onBindingUpdated(next);
      },
      onHandoffRequested: (reason) => {
        const cur = this.bindings.get(bindingId);
        if (cur) this.listeners.onHandoffRequested(cur, reason);
      },
    });
    this.sessions.set(bindingId, session);
    return session;
  }

  async startStream(bindingId: string): Promise<void> {
    const session = await this.ensureActiveSession(bindingId);
    if (session) await session.startStream();
  }

  async stopStream(bindingId: string): Promise<void> {
    const session = this.sessions.get(bindingId);
    if (session) await session.stopStream();
  }

  async sendPointer(bindingId: string, event: SurfacePointerEvent): Promise<void> {
    const session = await this.ensureActiveSession(bindingId);
    if (session) await session.sendPointer(event);
  }

  async sendKey(bindingId: string, event: SurfaceKeyEvent): Promise<void> {
    const session = await this.ensureActiveSession(bindingId);
    if (session) await session.sendKey(event);
  }

  async sendTerminalInput(bindingId: string, data: string): Promise<void> {
    const session = this.sessions.get(bindingId);
    if (session?.sendTerminalInput) await session.sendTerminalInput(data);
  }

  async resizeTerminal(bindingId: string, cols: number, rows: number): Promise<void> {
    const session = this.sessions.get(bindingId);
    if (session?.resizeTerminal) await session.resizeTerminal(cols, rows);
  }

  async performAction(bindingId: string, action: SurfaceDeviceAction): Promise<void> {
    const session = await this.ensureActiveSession(bindingId);
    if (session) {
      await session.performAction(action);
      return;
    }
    const cur = this.bindings.get(bindingId);
    if (!cur) return;
    if (action.type === "handoff_to_human") {
      const next: SurfaceBinding = {
        ...cur,
        controlOwner: "human",
        handoffReason: action.reason,
        updatedAt: Date.now(),
      };
      this.bindings.set(bindingId, next);
      this.db.upsertSurfaceBinding(next);
      this.listeners.onBindingUpdated(next);
    } else if (action.type === "resume_agent") {
      const next: SurfaceBinding = {
        ...cur,
        controlOwner: "agent",
        handoffReason: undefined,
        updatedAt: Date.now(),
      };
      this.bindings.set(bindingId, next);
      this.db.upsertSurfaceBinding(next);
      this.listeners.onBindingUpdated(next);
    }
  }

  async snapshot(bindingId: string): Promise<SurfaceSnapshot> {
    const session = await this.ensureActiveSession(bindingId);
    if (!session) throw new Error(`Surface ${bindingId} is not active.`);
    return session.snapshot();
  }

  async detach(bindingId: string): Promise<void> {
    const session = this.sessions.get(bindingId);
    if (session) {
      await session.detach().catch(() => {});
      this.sessions.delete(bindingId);
    }
    this.bindings.delete(bindingId);
    this.db.deleteSurfaceBinding(bindingId);
  }

  async disposeAll(): Promise<void> {
    for (const s of this.sessions.values()) {
      await s.detach().catch(() => {});
    }
    this.sessions.clear();
  }
}
