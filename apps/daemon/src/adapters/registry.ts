import type { ProviderId, ProviderStatus } from "@pilot/contracts";
import { createAntigravityAdapter, createDeepSeekAdapter } from "./acp.js";
import type { AgentAdapter } from "./base.js";
import { ClaudeCodeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";

export class AdapterRegistry {
  private adapters = new Map<ProviderId, AgentAdapter>();
  private cache: { expiresAt: number; data: ProviderStatus[] } | null = null;
  private inflight: Promise<ProviderStatus[]> | null = null;

  constructor() {
    this.register(new ClaudeCodeAdapter());
    this.register(new CodexAdapter());
    this.register(createAntigravityAdapter());
    this.register(createDeepSeekAdapter());
  }

  register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.id, adapter);
    this.cache = null;
  }

  get(id: ProviderId): AgentAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error(`Unknown provider: ${id}`);
    return adapter;
  }

  async detectAll(force = false): Promise<ProviderStatus[]> {
    const now = Date.now();
    if (!force && this.cache && now < this.cache.expiresAt) {
      return this.cache.data;
    }
    if (!force && this.inflight) {
      return this.inflight;
    }
    this.inflight = Promise.all([...this.adapters.values()].map((a) => a.detect(force)))
      .then((data) => {
        this.cache = { data, expiresAt: Date.now() + 30_000 };
        this.inflight = null;
        return data;
      })
      .catch((err) => {
        this.inflight = null;
        throw err;
      });
    return this.inflight;
  }
}
