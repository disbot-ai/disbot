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
import { CuaDesktopSurfaceAdapter, listCuaWindows } from "./desktop-cua.js";
import { CliSurfaceAdapter } from "./terminal-cli.js";

function parseCuaTarget(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

export interface SurfaceHubListeners {
  onBindingUpdated(binding: SurfaceBinding): void;
  onBindingRemoved?(binding: SurfaceBinding): void;
  onFrame(frame: SurfaceFrame): void;
  onTerminalData(chunk: SurfaceTerminalChunk): void;
  onHandoffRequested(binding: SurfaceBinding, reason: string): void;
}

const SURFACE_CACHE_TTL_MS = 5 * 60 * 1000;
const SURFACE_KV_KEY = "cachedSurfaces";

const FALLBACK_SURFACES: SurfaceAdapterInfo[] = [
  {
    id: "electron-webview",
    kind: "browser",
    location: "local",
    renderMode: "canvas",
    label: "Disbot Built-in Chromium",
    installed: true,
    binaryPath: null,
    version: "Chromium",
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
    installHint: "Launch via Disbot desktop app.",
  },
  {
    id: "local-cli",
    kind: "terminal",
    location: "local",
    renderMode: "terminal",
    label: "Local & Remote CLI (Shell / SSH)",
    installed: true,
    binaryPath: null,
    version: "local + ssh",
    capabilities: {
      liveStream: false,
      pointerInput: false,
      keyboardInput: true,
      touchGestures: false,
      terminalStream: true,
      semanticSnapshot: true,
      nativeFocus: false,
      navigationBar: false,
      hardwareButtons: false,
      supportsRemote: true,
    },
    installHint: "Built-in macOS/Linux shell + ssh.",
  },
  {
    id: "cua-desktop",
    kind: "desktop",
    location: "local",
    renderMode: "canvas",
    label: "Local Desktop Apps (cua-driver)",
    installed: false,
    binaryPath: null,
    version: null,
    capabilities: {
      liveStream: true,
      pointerInput: true,
      keyboardInput: true,
      touchGestures: false,
      terminalStream: false,
      semanticSnapshot: true,
      nativeFocus: true,
      navigationBar: false,
      hardwareButtons: false,
      supportsRemote: false,
    },
    installHint: "Install cua-driver for local native desktop automation.",
  },
];

export class SurfaceRegistry {
  private adapters = new Map<string, SurfaceAdapter>();
  private sessions = new Map<string, SurfaceSession>();
  private bindings = new Map<string, SurfaceBinding>();
  private detectCache: { expiresAt: number; data: SurfaceAdapterInfo[] } | null = null;
  private persistedSurfaces: SurfaceAdapterInfo[] | null = null;
  private detectInflight: Promise<SurfaceAdapterInfo[]> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private lastWindowSweepAt = 0;

  constructor(
    private db: PilotDb,
    private listeners: SurfaceHubListeners,
  ) {
    this.register(new ElectronBrowserSurfaceAdapter());
    this.register(new EgoBrowserSurfaceAdapter());
    this.register(new CliSurfaceAdapter());
    this.register(new CuaDesktopSurfaceAdapter());

    const savedSurfaces = this.db.getSetting<SurfaceAdapterInfo[] | null>(SURFACE_KV_KEY, null);
    if (Array.isArray(savedSurfaces) && savedSurfaces.length > 0) {
      this.persistedSurfaces = savedSurfaces;
    }

    // Restore saved bindings as idle until attached/streamed (drop dead CUA PIDs immediately)
    for (const b of this.db.listSurfaceBindings()) {
      if (b.kind === "desktop") {
        const parsed = parseCuaTarget(b.targetId);
        if (parsed && !isPidAlive(parsed.pid)) {
          this.db.deleteSurfaceBinding(b.bindingId);
          continue;
        }
      }
      const clean: SurfaceBinding = {
        ...b,
        streaming: false,
        controlOwner: b.controlOwner === "human" ? "idle" : b.controlOwner,
        handoffReason: undefined,
      };
      this.bindings.set(clean.bindingId, clean);
      this.db.upsertSurfaceBinding(clean);
    }

    // Lightweight periodic sweep for closed CUA apps (PID check every 4s, window check every 15s)
    this.pruneTimer = setInterval(() => {
      void this.pruneDeadDesktopBindings().catch(() => {});
    }, 4000);
    this.pruneTimer.unref?.();

    // One-shot startup window verification so closed windows of background/menubar apps are pruned
    const startupSweep = setTimeout(() => {
      void this.pruneDeadDesktopBindingsWithWindowScan().catch(() => {});
    }, 1500);
    startupSweep.unref?.();
  }

  async pruneDeadDesktopBindingsWithWindowScan(): Promise<number> {
    const hasDesktop = [...this.bindings.values()].some((b) => b.kind === "desktop");
    if (!hasDesktop) return 0;
    try {
      const wins = await listCuaWindows(undefined, true);
      if (wins.length === 0) return this.pruneDeadDesktopBindings();
      return await this.pruneDeadDesktopBindings(new Set(wins.map((w) => w.window_id)));
    } catch {
      return this.pruneDeadDesktopBindings();
    }
  }

  async pruneDeadDesktopBindings(liveWindowIds?: Set<number>): Promise<number> {
    const now = Date.now();
    const toRemove: SurfaceBinding[] = [];
    for (const b of this.bindings.values()) {
      if (b.kind !== "desktop") continue;
      const parsed = parseCuaTarget(b.targetId);
      if (!parsed) continue;
      if (!isPidAlive(parsed.pid)) {
        toRemove.push(b);
        continue;
      }
      if (
        liveWindowIds &&
        liveWindowIds.size > 0 &&
        !liveWindowIds.has(parsed.windowId) &&
        now - b.updatedAt > 5000
      ) {
        toRemove.push(b);
      }
    }

    // Periodically scan real windows when desktop bindings remain so closed windows of menubar apps disappear too
    if (!liveWindowIds && toRemove.length === 0 && now - this.lastWindowSweepAt > 15_000) {
      const hasDesktop = [...this.bindings.values()].some((b) => b.kind === "desktop");
      if (hasDesktop) {
        this.lastWindowSweepAt = now;
        void this.pruneDeadDesktopBindingsWithWindowScan().catch(() => {});
      }
    }

    for (const dead of toRemove) {
      await this.detach(dead.bindingId);
      this.listeners.onBindingRemoved?.(dead);
    }
    return toRemove.length;
  }

  updateBindingMeta(
    bindingId: string,
    patch: { currentUrl?: string; title?: string },
  ): SurfaceBinding | null {
    const cur = this.bindings.get(bindingId);
    if (!cur) return null;
    const nextUrl =
      typeof patch.currentUrl === "string" && patch.currentUrl.trim()
        ? patch.currentUrl.trim()
        : cur.currentUrl;
    const nextTitle =
      typeof patch.title === "string" && patch.title.trim() ? patch.title.trim() : cur.title;
    if (nextUrl === cur.currentUrl && nextTitle === cur.title) return cur;
    const next: SurfaceBinding = {
      ...cur,
      currentUrl: nextUrl,
      title: nextTitle,
      updatedAt: Date.now(),
    };
    this.bindings.set(bindingId, next);
    this.db.upsertSurfaceBinding(next);
    this.listeners.onBindingUpdated(next);
    return next;
  }

  register(adapter: SurfaceAdapter): void {
    this.adapters.set(adapter.id, adapter);
    this.detectCache = null;
  }

  /** 0ms non-blocking snapshot of surface adapters; refreshes live in background. */
  getSnapshot(): SurfaceAdapterInfo[] {
    const now = Date.now();
    if (this.detectCache && now < this.detectCache.expiresAt) {
      return this.detectCache.data;
    }
    void this.detectAll(false).catch(() => {});
    return this.detectCache?.data ?? this.persistedSurfaces ?? FALLBACK_SURFACES;
  }

  async detectAll(force = false): Promise<SurfaceAdapterInfo[]> {
    const now = Date.now();
    if (!force && this.detectCache && now < this.detectCache.expiresAt) {
      return this.detectCache.data;
    }
    if (!force && this.detectInflight) {
      return this.detectInflight;
    }
    this.detectInflight = Promise.all([...this.adapters.values()].map((a) => a.detect()))
      .then((data) => {
        this.detectCache = { data, expiresAt: Date.now() + SURFACE_CACHE_TTL_MS };
        this.persistedSurfaces = data;
        try {
          this.db.setSetting(SURFACE_KV_KEY, data);
        } catch {
          // ignore
        }
        this.detectInflight = null;
        return data;
      })
      .catch((err) => {
        this.detectInflight = null;
        throw err;
      });
    return this.detectInflight;
  }

  async listTargets(
    adapterId: string,
    context?: { cwd?: string; forceRefresh?: boolean },
  ): Promise<SurfaceTarget[]> {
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
    controlOwner?: "agent" | "human" | "idle";
    initialUrl?: string;
    cwd?: string;
  }): Promise<SurfaceBinding> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) throw new Error(`Unknown surface adapter: ${opts.adapterId}`);

    const targets = await adapter.listTargets({ cwd: opts.cwd });
    const target = targets.find((t) => t.targetId === opts.targetId) ?? targets[0];
    if (!target) throw new Error(`No target available for surface adapter ${opts.adapterId}`);

    // Reuse existing binding when re-attaching a browser on the same thread or the same desktop window
    const existing =
      target.kind === "browser"
        ? [...this.bindings.values()].find(
            (b) => b.threadId === opts.threadId && b.kind === "browser",
          )
        : target.kind === "desktop"
          ? [...this.bindings.values()].find(
              (b) =>
                b.threadId === opts.threadId &&
                b.kind === "desktop" &&
                b.targetId === target.targetId,
            )
          : undefined;
    if (existing) {
      const next: SurfaceBinding = {
        ...existing,
        title: target.title || existing.title,
        hostLabel: target.hostLabel || existing.hostLabel,
        controlOwner: opts.controlOwner ?? existing.controlOwner,
        currentUrl: opts.initialUrl ?? existing.currentUrl,
        updatedAt: Date.now(),
      };
      this.bindings.set(existing.bindingId, next);
      this.db.upsertSurfaceBinding(next);
      this.listeners.onBindingUpdated(next);
      return next;
    }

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
      controlOwner: opts.controlOwner ?? "idle",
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

    // Lazily hydrate persisted bindings (Chromium webview, cua-desktop, etc.) on demand
    const adapter =
      binding.kind === "browser" && binding.adapterId === "electron-webview"
        ? this.adapters.get("electron-webview")
        : binding.kind === "browser"
          ? (await this.adapters.get("electron-webview")?.detect())?.installed
            ? this.adapters.get("electron-webview")
            : this.adapters.get(binding.adapterId)
          : this.adapters.get(binding.adapterId);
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

  async screenshot(bindingId: string): Promise<{ mimeType: string; dataBase64: string }> {
    const session = await this.ensureActiveSession(bindingId);
    if (!session || !session.screenshot) {
      throw new Error(`Screenshot is not supported on surface ${bindingId}.`);
    }
    return session.screenshot();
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
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    for (const s of this.sessions.values()) {
      await s.detach().catch(() => {});
    }
    this.sessions.clear();
  }
}
