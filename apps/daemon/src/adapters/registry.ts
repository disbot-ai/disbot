import type { ProviderId, ProviderStatus } from "@pilot/contracts";
import { createAntigravityAdapter, createDeepSeekAdapter } from "./acp.js";
import type { AgentAdapter } from "./base.js";
import { ClaudeCodeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";

export class AdapterRegistry {
  private adapters = new Map<ProviderId, AgentAdapter>();

  constructor() {
    this.register(new ClaudeCodeAdapter());
    this.register(new CodexAdapter());
    this.register(createAntigravityAdapter());
    this.register(createDeepSeekAdapter());
  }

  register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  get(id: ProviderId): AgentAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error(`Unknown provider: ${id}`);
    return adapter;
  }

  async detectAll(): Promise<ProviderStatus[]> {
    return Promise.all([...this.adapters.values()].map((a) => a.detect()));
  }
}
