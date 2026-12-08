import { useEffect, useState } from "react";
import type {
  CreateThreadRequest,
  EffortLevel,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";
import { DisbotLogoMark, HarnessGlyph } from "./AgentAvatar.js";

const HARNESS_SHORT: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Google",
  deepseek: "DeepSeek",
};

interface NewSessionFormProps {
  providers: ProviderStatus[];
  defaultCwd: string;
  kind?: "project" | "personal";
  presetRepo?: string;
  showSplitOption?: boolean;
  defaultSplitDirection?: "horizontal" | "vertical";
  framed?: boolean;
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Intent Prompt-First Hub:
 * Write your intent directly at the top and configure Harness · Model · Effort · Directory
 * (or Personal Agent Name when creating a Personal Agent) in one crisp monochrome control rail.
 */
function IntentPromptHubForm({
  providers,
  defaultCwd,
  kind = "project",
  presetRepo,
  showSplitOption = false,
  defaultSplitDirection,
  framed = true,
  onCreate,
  onCancel,
}: NewSessionFormProps) {
  const isPersonal = kind === "personal";
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [repoRoot, setRepoRoot] = useState(presetRepo || defaultCwd);
  const [personalTitle, setPersonalTitle] = useState("");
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
          kind,
          title: isPersonal ? personalTitle.trim() || undefined : undefined,
          provider,
          model: chosenModel,
          effort,
          repoRoot: isPersonal ? "" : repoRoot.trim() || defaultCwd,
          createWorktree: !isPersonal,
          initialPrompt: prompt.trim() || undefined,
        },
        { splitRight },
      );
      setPrompt("");
      setPersonalTitle("");
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const inner = (
    <form className={framed ? "prompt-hub-box" : undefined} onSubmit={handleSubmit}>
      <textarea
        className="prompt-hub-textarea"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="描述你要交给 Agent 完成的任务（可留空直接进入会话）..."
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void handleSubmit(e);
          }
        }}
      />

      {err && (
        <div style={{ padding: "0 18px 10px", color: "var(--danger)", fontSize: 13.5 }}>
          {err}
        </div>
      )}

      <div className="prompt-hub-toolbar">
        {/* Row 1: Harness + Model + Effort */}
        <div className="hub-control-row">
          <div className="hub-control-group">
            {providers.length === 0 ? (
              <span style={{ fontSize: 13.5, color: "var(--text-3)" }}>正在检测 Harness...</span>
            ) : (
              <div className="intent-seg" role="radiogroup" aria-label="选择 Harness">
                {providers.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={provider === p.id}
                    className={`intent-seg-item ${provider === p.id ? "active" : ""}`}
                    onClick={() => setProvider(p.id)}
                    title={p.installed ? p.version ?? p.label : p.installHint}
                  >
                    <HarnessGlyph provider={p.id} size={14} />
                    <span>{HARNESS_SHORT[p.id]}</span>
                    {!p.installed && (
                      <span style={{ fontSize: 11.5, color: "var(--text-4)" }}>未装</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="hub-control-group">
            <select
              className="intent-select"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              title="选择模型"
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
              <option value="__custom__">自定义模型 ID...</option>
            </select>

            <div className="effort-stepper" role="radiogroup" aria-label="选择 Effort">
              {efforts.map((ef) => (
                <button
                  key={ef}
                  type="button"
                  role="radio"
                  aria-checked={effort === ef}
                  className={`effort-step ${effort === ef ? "active" : ""}`}
                  onClick={() => setEffort(ef)}
                >
                  {ef === "medium" ? "med" : ef}
                </button>
              ))}
            </div>
          </div>
        </div>

        {model === "__custom__" && (
          <input
            className="intent-input"
            style={{ width: "100%" }}
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            placeholder="输入自定义模型 ID..."
          />
        )}

        {/* Row 2: Personal Agent Name OR Working Directory (auto worktree) + Primary White CTA */}
        <div className="hub-control-row">
          {isPersonal ? (
            <label className="hub-dir-field" title="个人 Agent 名称（可选）">
              <input
                value={personalTitle}
                onChange={(e) => setPersonalTitle(e.target.value)}
                placeholder="个人 Agent 名称（如：调研助手、邮件管家，可留空）"
              />
              <span className="wt-tag">常驻</span>
            </label>
          ) : (
            <label className="hub-dir-field" title="工作目录（自动创建独立 Git Worktree）">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" style={{ color: "var(--text-3)", flexShrink: 0 }}>
                <path
                  d="M1.8 4.2C1.8 3.4 2.4 2.8 3.2 2.8H6.2L7.5 4.3H12.8C13.6 4.3 14.2 4.9 14.2 5.7V11.8C14.2 12.6 13.6 13.2 12.8 13.2H3.2C2.4 13.2 1.8 12.6 1.8 11.8V4.2Z"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
              </svg>
              <input
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder="/Users/you/project"
                required
              />
              <span className="wt-tag">worktree</span>
            </label>
          )}

          <div className="hub-control-group">
            {showSplitOption && defaultSplitDirection !== "vertical" && (
              <div className="intent-seg">
                <button
                  type="button"
                  className={`intent-seg-item ${!splitRight ? "active" : ""}`}
                  style={{ height: 26, padding: "0 10px", fontSize: 12.5 }}
                  onClick={() => setSplitRight(false)}
                >
                  当前栏
                </button>
                <button
                  type="button"
                  className={`intent-seg-item ${splitRight ? "active" : ""}`}
                  style={{ height: 26, padding: "0 10px", fontSize: 12.5 }}
                  onClick={() => setSplitRight(true)}
                >
                  右侧分屏
                </button>
              </div>
            )}

            {defaultSplitDirection === "vertical" && (
              <span style={{ fontSize: 13, color: "var(--text-3)" }}>下方分屏</span>
            )}

            {onCancel && (
              <button type="button" className="btn btn-sm" onClick={onCancel}>
                取消
              </button>
            )}

            <button type="submit" className="btn btn-primary" disabled={busy}>
              <span>{busy ? "创建中..." : isPersonal ? "创建个人 Agent" : "开始会话"}</span>
              <span style={{ opacity: 0.72, fontFamily: "var(--mono)", fontSize: 12 }}>⌘↵</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  );

  return framed ? <div className="intent-hatch-frame">{inner}</div> : inner;
}

interface NewSessionPanelProps {
  providers: ProviderStatus[];
  defaultCwd: string;
  presetRepo?: string;
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
}

export function NewSessionPanel({
  providers,
  defaultCwd,
  presetRepo,
  onCreate,
}: NewSessionPanelProps) {
  return (
    <div className="prompt-hub-stage">
      <div className="prompt-hub-inner">
        <div className="prompt-hub-head">
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <DisbotLogoMark size={38} />
            <div>
              <h1 className="hub-title">新建工作区会话</h1>
              <p className="hub-sub">自动创建隔离 Git Worktree · 多 Harness 统一调度</p>
            </div>
          </div>
          <span className="kbd-hint">⌘↵ 启动</span>
        </div>

        <IntentPromptHubForm
          providers={providers}
          defaultCwd={defaultCwd}
          presetRepo={presetRepo}
          framed
          onCreate={onCreate}
        />
      </div>
    </div>
  );
}

interface NewSessionModalProps extends NewSessionPanelProps {
  kind?: "project" | "personal";
  defaultSplitDirection?: "horizontal" | "vertical";
  onClose: () => void;
}

export function NewSessionModal({
  providers,
  defaultCwd,
  kind = "project",
  presetRepo,
  defaultSplitDirection,
  onCreate,
  onClose,
}: NewSessionModalProps) {
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal-sheet"
        style={{ maxWidth: 680 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span className="modal-title">
            {kind === "personal" ? "新建个人 Agent" : "新建工作区会话"}
          </span>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <IntentPromptHubForm
          providers={providers}
          defaultCwd={defaultCwd}
          kind={kind}
          presetRepo={presetRepo}
          defaultSplitDirection={defaultSplitDirection}
          showSplitOption
          framed={false}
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
