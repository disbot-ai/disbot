import type { ProviderId, ProviderStatus } from "@pilot/contracts";
import type { PilotDb } from "../db.js";
import { createAntigravityAdapter } from "./acp.js";
import type { AgentAdapter } from "./base.js";
import { ClaudeCodeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";

const CACHE_TTL_MS = 5 * 60 * 1000;
const KV_KEY = "cachedProviders";

const FALLBACK_PROVIDERS: ProviderStatus[] = [
  {
    id: "claude",
    label: "Claude Code",
    protocol: "claude-stream-json",
    installed: true,
    binaryPath: null,
    version: null,
    defaultModel: "claude-sonnet-4-6",
    models: [
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", isDefault: true, supportedEfforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6", supportedEfforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
    ],
    supportsCustomApi: true,
    authStatus: "unknown",
    reuseSource: "~/.claude",
    installHint: "Install Claude Code CLI: npm install -g @anthropic-ai/claude-code",
  },
  {
    id: "codex",
    label: "Codex",
    protocol: "codex-app-server",
    installed: true,
    binaryPath: null,
    version: null,
    defaultModel: "gpt-5.4",
    models: [
      { id: "gpt-5.4", label: "GPT-5.4", isDefault: true, supportedEfforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
    ],
    supportsCustomApi: true,
    authStatus: "unknown",
    reuseSource: "~/.codex",
    installHint: "Install Codex CLI: npm install -g @openai/codex",
  },
  {
    id: "antigravity",
    label: "Google Antigravity",
    protocol: "acp",
    installed: true,
    binaryPath: null,
    version: null,
    defaultModel: "gemini-4-neon",
    models: [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", isDefault: true, supportedEfforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
    ],
    supportsCustomApi: true,
    supportsBrowserLogin: true,
    authStatus: "unknown",
    reuseSource: "macOS Keychain (agy)",
    installHint: "Install Google Antigravity CLI (`agy`): curl -fsSL https://antigravity.google/cli/install.sh | bash",
  },
];

export class AdapterRegistry {
  private adapters = new Map<ProviderId, AgentAdapter>();
  private cache: { expiresAt: number; data: ProviderStatus[] } | null = null;
  private persistedSnapshot: ProviderStatus[] | null = null;
  private inflight: Promise<ProviderStatus[]> | null = null;

  constructor(private db?: PilotDb) {
    this.register(new ClaudeCodeAdapter());
    this.register(new CodexAdapter());
    this.register(createAntigravityAdapter());

    if (this.db) {
      const saved = this.db.getSetting<ProviderStatus[] | null>(KV_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) {
        this.persistedSnapshot = saved;
      }
    }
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

  /**
   * 0ms non-blocking snapshot for /api/bootstrap and WS hello.
   * Serves fresh memory cache -> SQLite persisted snapshot -> fast fallback skeleton,
   * while refreshing live CLI/auth status asynchronously in the background.
   */
  getSnapshot(onFresh?: (providers: ProviderStatus[]) => void): ProviderStatus[] {
    const now = Date.now();
    if (this.cache && now < this.cache.expiresAt) {
      return this.cache.data;
    }
    void this.detectAll(false)
      .then((fresh) => {
        onFresh?.(fresh);
      })
      .catch(() => {});
    return this.cache?.data ?? this.persistedSnapshot ?? FALLBACK_PROVIDERS;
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
        this.cache = { data, expiresAt: Date.now() + CACHE_TTL_MS };
        this.persistedSnapshot = data;
        try {
          this.db?.setSetting(KV_KEY, data);
        } catch {
          // ignore db persistence error
        }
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
