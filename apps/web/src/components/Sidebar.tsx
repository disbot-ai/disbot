import { useState } from "react";
import type {
  AttentionBucket,
  CreateThreadRequest,
  ProviderId,
  ProviderStatus,
  Thread,
} from "@pilot/contracts";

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
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [repoRoot, setRepoRoot] = useState(defaultCwd);
  const [createWorktree, setCreateWorktree] = useState(true);
  const [branchName, setBranchName] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openModal = () => {
    const firstInstalled = providers.find((p) => p.installed)?.id ?? "claude";
    setProvider(firstInstalled);
    if (!repoRoot) setRepoRoot(defaultCwd);
    setError(null);
    setShowNew(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onCreateThread({
        provider,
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
        <button className="btn btn-primary btn-sm" onClick={openModal}>
          + Thread
        </button>
      </div>

      <div className="provider-strip">
        {providers.map((p) => (
          <div
            key={p.id}
            className="provider-chip"
            title={p.installed ? `${p.label} (${p.version ?? p.binaryPath})` : p.installHint}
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
                      {t.branch && (
                        <>
                          <span>·</span>
                          <span style={{ fontFamily: "var(--font-mono)" }}>{t.branch}</span>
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

            <div className="field">
              <label>Engine (3+1 Reuse)</label>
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
    </aside>
  );
}
