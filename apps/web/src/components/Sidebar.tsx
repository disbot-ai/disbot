import { useEffect, useState } from "react";
import type {
  AttentionBucket,
  CreateThreadRequest,
  CustomApiConfig,
  EffortLevel,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  Thread,
} from "@pilot/contracts";
import { api } from "../api.js";

const BUCKET_META: Array<{ key: AttentionBucket; label: string }> = [
  { key: "needs_attention", label: "Needs Attention" },
  { key: "ready_for_review", label: "Ready for Review" },
  { key: "running", label: "Running" },
  { key: "idle", label: "Idle" },
  { key: "archived", label: "Archived" },
];

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Google AGY",
  deepseek: "DeepSeek",
};

interface SidebarProps {
  providers: ProviderStatus[];
  threads: Thread[];
  activeThreadId: string | null;
  defaultCwd: string;
  onSelectThread: (id: string) => void;
  onCreateThread: (req: CreateThreadRequest) => Promise<void>;
  className?: string;
}

export function Sidebar({
  providers,
  threads,
  activeThreadId,
  defaultCwd,
  onSelectThread,
  onCreateThread,
  className = "",
}: SidebarProps) {
  const [showNew, setShowNew] = useState(false);
  const [showApiModal, setShowApiModal] = useState(false);
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("default");
  const [repoRoot, setRepoRoot] = useState(defaultCwd);
  const [createWorktree, setCreateWorktree] = useState(true);
  const [branchName, setBranchName] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Local Custom API settings (e.g. DeepSeek Anthropic-compatible endpoint / generic API)
  const [apiSettings, setApiSettings] = useState<Record<string, CustomApiConfig>>({});
  const [apiTarget, setApiTarget] = useState<"deepseek" | "claude">("deepseek");
  const [apiSaved, setApiSaved] = useState(false);

  const selectedProvider = providers.find((p) => p.id === provider);
  const availableModels = selectedProvider?.models ?? [];

  useEffect(() => {
    const def = selectedProvider?.defaultModel ?? availableModels[0]?.id ?? "default";
    setModel(def);
    const modelObj = availableModels.find((m) => m.id === def);
    if (modelObj?.defaultEffort) setEffort(modelObj.defaultEffort);
  }, [provider, selectedProvider]);

  const openModal = () => {
    const firstInstalled = providers.find((p) => p.installed)?.id ?? "claude";
    setProvider(firstInstalled);
    if (!repoRoot) setRepoRoot(defaultCwd);
    setError(null);
    setShowNew(true);
  };

  const openApiSettings = async () => {
    setApiSaved(false);
    try {
      const res = await api.getSettings();
      setApiSettings(res.customApiByProvider ?? {});
    } catch {
      // ignore
    }
    setShowApiModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const chosenModel = model === "__custom__" ? customModel.trim() || undefined : model;
      await onCreateThread({
        provider,
        model: chosenModel,
        effort,
        permissionMode,
        repoRoot: repoRoot.trim() || defaultCwd,
        createWorktree,
        branchName: branchName.trim() || undefined,
        initialPrompt: initialPrompt.trim() || undefined,
      });
      setShowNew(false);
      setBranchName("");
      setInitialPrompt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const currentApiCfg = apiSettings[apiTarget] ?? {};
  const updateApiField = (field: keyof CustomApiConfig, val: string) => {
    setApiSettings((prev) => ({
      ...prev,
      [apiTarget]: { ...(prev[apiTarget] ?? {}), [field]: val },
    }));
  };

  const saveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.saveSettings(apiSettings);
    setApiSaved(true);
  };

  return (
    <aside className={`pane pane-sidebar ${className}`}>
      <div className="pane-header">
        <div className="brand-row">
          <span className="brand-dot" />
          <span>Pilot</span>
          <span className="pill" title="Zero telemetry by architecture">
            Local
          </span>
        </div>
        <div style={{ display: "flex", gap: 5 }}>
          <button className="btn btn-sm" onClick={openApiSettings} title="Configure DeepSeek / Generic API endpoints">
            API
          </button>
          <button className="btn btn-primary btn-sm" onClick={openModal}>
            + Thread
          </button>
        </div>
      </div>

      <div className="provider-strip">
        {providers.map((p) => (
          <div
            key={p.id}
            className="provider-chip"
            title={
              p.installed
                ? `${p.label} (${p.version ?? p.binaryPath}) · ${p.models.length} models`
                : p.installHint
            }
          >
            <span className={`status-dot ${p.installed ? "dot-on" : "dot-off"}`} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {PROVIDER_SHORT[p.id]}
            </span>
          </div>
        ))}
      </div>

      <div className="inbox-scroll">
        {threads.length === 0 ? (
          <div className="empty-state" style={{ padding: "40px 12px" }}>
            <div style={{ fontWeight: 500, color: "var(--ink)" }}>No threads yet</div>
            <div style={{ fontSize: 12 }}>
              Start an isolated thread with Claude, Codex, Google Antigravity, or DeepSeek (dsh).
            </div>
          </div>
        ) : (
          BUCKET_META.map(({ key, label }) => {
            const items = threads.filter((t) => t.attentionBucket === key);
            if (items.length === 0) return null;
            return (
              <div key={key}>
                <div className="bucket-label">
                  <span>{label}</span>
                  <span>{items.length}</span>
                </div>
                {items.map((t) => (
                  <button
                    key={t.id}
                    className={`thread-item ${t.id === activeThreadId ? "active" : ""}`}
                    onClick={() => onSelectThread(t.id)}
                  >
                    <div className="thread-item-top">
                      <span className="thread-title">{t.title}</span>
                      <span
                        className={`status-dot ${
                          t.attentionBucket === "needs_attention"
                            ? "dot-warn"
                            : t.attentionBucket === "running"
                              ? "dot-run"
                              : t.attentionBucket === "ready_for_review"
                                ? "dot-on"
                                : "dot-off"
                        }`}
                      />
                    </div>
                    <div className="thread-meta">
                      <span>{PROVIDER_SHORT[t.provider]}</span>
                      {t.model && t.model !== "default" && (
                        <>
                          <span>·</span>
                          <span style={{ fontFamily: "var(--font-mono)", maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {t.model}
                          </span>
                        </>
                      )}
                      {t.surfaces.length > 0 && (
                        <span className="pill" style={{ marginLeft: "auto", padding: "0 6px" }}>
                          {t.surfaces.length} surf
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            );
          })
        )}
      </div>

      {showNew && (
        <div className="modal-backdrop" onClick={() => setShowNew(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 15 }}>New Agent Thread</strong>
              <button type="button" className="btn btn-sm" onClick={() => setShowNew(false)}>
                Close
              </button>
            </div>

            <div className="field-row">
              <div className="field" style={{ flex: 1 }}>
                <label>Engine</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ProviderId)}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} {p.installed ? "✓" : "(not installed)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Model</label>
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__">Custom model ID...</option>
                </select>
              </div>
            </div>

            {model === "__custom__" && (
              <div className="field">
                <label>Custom Model ID</label>
                <input
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="e.g. claude-opus-4-6 / deepseek-v4-pro / gpt-5.6"
                />
              </div>
            )}

            <div className="field-row">
              <div className="field" style={{ flex: 1 }}>
                <label>Reasoning Effort</label>
                <select value={effort} onChange={(e) => setEffort(e.target.value as EffortLevel)}>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="xhigh">XHigh</option>
                  <option value="max">Max</option>
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Permissions</label>
                <select
                  value={permissionMode}
                  onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                >
                  <option value="default">Ask on risky actions</option>
                  <option value="acceptEdits">Auto-accept file edits</option>
                  <option value="plan">Plan only (read-only)</option>
                  <option value="bypass">Full auto (bypass)</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label>Repository / Working Directory</label>
              <input
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder="/Users/you/project"
                required
              />
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={createWorktree}
                onChange={(e) => setCreateWorktree(e.target.checked)}
              />
              Create isolated Git worktree (auto-copies local .env*)
            </label>

            {createWorktree && (
              <div className="field">
                <label>Branch Name (optional)</label>
                <input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="feat/auth-refactor"
                />
              </div>
            )}

            <div className="field">
              <label>Initial Prompt (optional)</label>
              <textarea
                rows={3}
                value={initialPrompt}
                onChange={(e) => setInitialPrompt(e.target.value)}
                placeholder="Describe the task..."
              />
            </div>

            {error && <div className="pill pill-danger">{error}</div>}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowNew(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? "Creating..." : "Start Thread"}
              </button>
            </div>
          </form>
        </div>
      )}

      {showApiModal && (
        <div className="modal-backdrop" onClick={() => setShowApiModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={saveApiSettings}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 15 }}>Generic API / DeepSeek Settings</strong>
              <button type="button" className="btn btn-sm" onClick={() => setShowApiModal(false)}>
                Close
              </button>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              Stored strictly in your local SQLite DB (~/.pilot/pilot.db) and injected per-process.
              Never touches your global ~/.claude/settings.json or uploads anything.
            </div>
            <div className="field">
              <label>Target Harness</label>
              <select
                value={apiTarget}
                onChange={(e) => setApiTarget(e.target.value as "deepseek" | "claude")}
              >
                <option value="deepseek">DeepSeek Harness (dsh ACP)</option>
                <option value="claude">Claude Code Harness (Anthropic-compatible API)</option>
              </select>
            </div>
            <div className="field">
              <label>Base URL (optional)</label>
              <input
                value={currentApiCfg.baseUrl ?? ""}
                onChange={(e) => updateApiField("baseUrl", e.target.value)}
                placeholder={
                  apiTarget === "claude"
                    ? "https://api.deepseek.com/anthropic"
                    : "https://api.deepseek.com"
                }
              />
            </div>
            <div className="field">
              <label>API Key (optional)</label>
              <input
                type="password"
                value={currentApiCfg.apiKey ?? ""}
                onChange={(e) => updateApiField("apiKey", e.target.value)}
                placeholder="sk-..."
              />
            </div>
            <div className="field">
              <label>Override Model (optional)</label>
              <input
                value={currentApiCfg.model ?? ""}
                onChange={(e) => updateApiField("model", e.target.value)}
                placeholder="deepseek-v4-pro"
              />
            </div>
            {apiSaved && <div className="pill pill-ok">Saved locally</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowApiModal(false)}>
                Close
              </button>
              <button type="submit" className="btn btn-primary">
                Save Locally
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}
