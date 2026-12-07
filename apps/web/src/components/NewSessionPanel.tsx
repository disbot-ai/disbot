import { useEffect, useState } from "react";
import type {
  CreateThreadRequest,
  EffortLevel,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";
import { LiquidGlassSegmented } from "./LiquidGlassSegmented.js";
import { VernierEffortScale } from "./VernierEffortScale.js";

const HARNESS_SHORT: Record<ProviderId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Google",
  deepseek: "DeepSeek",
};

interface NewSessionFormProps {
  providers: ProviderStatus[];
  defaultCwd: string;
  presetRepo?: string;
  showSplitOption?: boolean;
  defaultSplitDirection?: "horizontal" | "vertical";
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
  onCancel?: () => void;
}

function NewSessionForm({
  providers,
  defaultCwd,
  presetRepo,
  showSplitOption = false,
  defaultSplitDirection,
  onCreate,
  onCancel,
}: NewSessionFormProps) {
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [repoRoot, setRepoRoot] = useState(presetRepo || defaultCwd);
  const [prompt, setPrompt] = useState("");
  const [splitRight, setSplitRight] = useState(defaultSplitDirection === "horizontal");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (presetRepo) setRepoRoot(presetRepo);
    else if (!repoRoot && defaultCwd) setRepoRoot(defaultCwd);
  }, [presetRepo, defaultCwd]);

  useEffect(() => {
    const first = providers.find((p) => p.installed)?.id;
    if (first && !providers.find((p) => p.id === provider)?.installed) {
      setProvider(first);
    }
  }, [providers]);

  const activeProvider = providers.find((p) => p.id === provider);
  const models = activeProvider?.models ?? [];

  useEffect(() => {
    const def = activeProvider?.defaultModel ?? models[0]?.id ?? "default";
    setModel(def);
    const obj = models.find((m) => m.id === def);
    if (obj?.defaultEffort) setEffort(obj.defaultEffort);
  }, [provider, activeProvider]);

  const efforts = (
    models.find((m) => m.id === model)?.supportedEfforts ?? ["low", "medium", "high", "max"]
  ).filter((e) => e !== "none");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const chosenModel = model === "__custom__" ? customModel.trim() || undefined : model;
      await onCreate(
        {
          kind: "project",
          provider,
          model: chosenModel,
          effort,
          repoRoot: repoRoot.trim() || defaultCwd,
          createWorktree: true,
          initialPrompt: prompt.trim() || undefined,
        },
        { splitRight },
      );
      setPrompt("");
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={onCancel ? undefined : "form-panel"} onSubmit={handleSubmit}>
      {/* 1. Harness — WebGL2 Optical Liquid Glass Segmented Pill */}
      <div className="form-row">
        <span className="form-label">Harness</span>
        {providers.length === 0 ? (
          <span style={{ fontSize: 13.5, color: "var(--text-3)" }}>正在检测本地 Harness...</span>
        ) : (
          <LiquidGlassSegmented
            ariaLabel="选择 Harness"
            value={provider}
            onChange={(next) => setProvider(next)}
            options={providers.map((p) => ({
              value: p.id,
              label: HARNESS_SHORT[p.id],
              subLabel: p.installed ? undefined : "未装",
              title: p.installed ? p.version ?? p.label : p.installHint,
            }))}
          />
        )}
      </div>

      {/* 2. Model */}
      <div className="form-row">
        <span className="form-label">模型</span>
        <div style={{ display: "flex", gap: 8, flex: 1, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <select
            className="apple-select"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            <option value="__custom__">自定义模型 ID...</option>
          </select>
          {model === "__custom__" && (
            <input
              className="apple-input"
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="输入模型 ID"
            />
          )}
        </div>
      </div>

      {/* 3. Effort — Precision Magnetic Vernier Scale */}
      <div className="form-row">
        <span className="form-label">Effort</span>
        <VernierEffortScale
          levels={efforts}
          value={effort}
          onChange={setEffort}
        />
      </div>

      {/* 4. Working Directory (auto worktree) */}
      <div className="form-row">
        <span className="form-label">工作目录</span>
        <input
          className="apple-input"
          value={repoRoot}
          onChange={(e) => setRepoRoot(e.target.value)}
          placeholder="/Users/you/project"
          required
        />
      </div>

      {/* Prompt + Submit */}
      <div style={{ borderTop: "1px solid var(--hairline)" }}>
        <textarea
          className="prompt-area"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="输入你想让它做的事（可留空直接进入聊天）..."
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit(e);
            }
          }}
        />
        {err && (
          <div style={{ padding: "0 22px 10px", color: "var(--danger)", fontSize: 13.5 }}>
            {err}
          </div>
        )}
        <div
          style={{
            padding: "12px 22px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 13, color: "var(--text-3)" }}>
              {defaultSplitDirection === "vertical"
                ? "自动创建 Worktree · 在下方分屏打开"
                : "自动创建独立 Worktree"}
            </span>
            {showSplitOption && defaultSplitDirection !== "vertical" && (
              <LiquidGlassSegmented
                size="sm"
                ariaLabel="打开位置"
                value={splitRight ? "split" : "tab"}
                onChange={(v) => setSplitRight(v === "split")}
                options={[
                  { value: "tab", label: "当前栏标签" },
                  { value: "split", label: "右侧分屏" },
                ]}
              />
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {onCancel && (
              <button type="button" className="btn btn-sm" onClick={onCancel}>
                取消
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "创建中..." : "开始会话"}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

interface NewSessionPanelProps {
  providers: ProviderStatus[];
  defaultCwd: string;
  presetRepo?: string;
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
}

/**
 * Empty-stage centered New Session view (when no tabs are open yet).
 */
export function NewSessionPanel({
  providers,
  defaultCwd,
  presetRepo,
  onCreate,
}: NewSessionPanelProps) {
  return (
    <div className="centered-view">
      <div className="centered-inner">
        <div>
          <h1 className="apple-h1">新会话</h1>
          <p className="apple-sub">选择 Harness、模型、Effort 与工作目录，将自动为你生成隔离 Worktree。</p>
        </div>
        <NewSessionForm
          providers={providers}
          defaultCwd={defaultCwd}
          presetRepo={presetRepo}
          onCreate={onCreate}
        />
      </div>
    </div>
  );
}

interface NewSessionModalProps extends NewSessionPanelProps {
  defaultSplitDirection?: "horizontal" | "vertical";
  onClose: () => void;
}

/**
 * Orca-style Apple Liquid Glass Modal Sheet for creating a new worktree session
 * without disturbing your open split panes.
 */
export function NewSessionModal({
  providers,
  defaultCwd,
  presetRepo,
  defaultSplitDirection,
  onCreate,
  onClose,
}: NewSessionModalProps) {
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal-sheet"
        style={{ maxWidth: 660 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span className="modal-title">新会话</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>
        <NewSessionForm
          providers={providers}
          defaultCwd={defaultCwd}
          presetRepo={presetRepo}
          defaultSplitDirection={defaultSplitDirection}
          showSplitOption
          onCreate={async (req, opts) => {
            await onCreate(req, opts);
            onClose();
          }}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}
