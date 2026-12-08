import { useEffect, useState } from "react";
import type {
  CreateThreadRequest,
  EffortLevel,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";
import { DisbotLogoMark, HarnessGlyph } from "./AgentAvatar.js";
import { CloseIcon, FolderIcon, ModelSelect } from "./Icons.js";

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

  const handleGlassMove = (e: React.PointerEvent<HTMLFormElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
    e.currentTarget.style.setProperty("--glass-mx", `${x.toFixed(1)}%`);
    e.currentTarget.style.setProperty("--glass-my", `${y.toFixed(1)}%`);
  };

  const inner = (
    <form
      className={framed ? "prompt-hub-box" : undefined}
      onSubmit={handleSubmit}
      onPointerMove={framed ? handleGlassMove : undefined}
    >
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
        <div style={{ padding: "0 26px 12px", color: "var(--danger)", fontSize: 13 }}>
          {err}
        </div>
      )}

      <div className="prompt-hub-toolbar">
        {/* Row 1: Unboxed Harness tabs + Model + Effort */}
        <div className="hub-control-row">
          <div className="hub-control-group">
            {providers.length === 0 ? (
              <span style={{ fontSize: 13, color: "var(--text-3)" }}>正在检测 Harness...</span>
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
                    <HarnessGlyph provider={p.id} size={16} />
                    <span>{HARNESS_SHORT[p.id]}</span>
                    {!p.installed && (
                      <span style={{ fontSize: 13, color: "var(--text-4)" }}>未装</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="hub-control-group">
            <ModelSelect
              provider={provider}
              models={models}
              value={model}
              onChange={setModel}
              menuDirection="down"
            />

            <span className="hub-vsep" aria-hidden="true" />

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

        {/* Row 2: Unboxed Directory line + Single Dominant Pearl-White CTA */}
        <div className="hub-control-row">
          {isPersonal ? (
            <label className="hub-dir-field" title="个人 Agent 名称（可选）">
              <input
                value={personalTitle}
                onChange={(e) => setPersonalTitle(e.target.value)}
                placeholder="个人 Agent 名称（如：调研助手、邮件管家，可留空）"
              />
              <span className="wt-hint">常驻助手</span>
            </label>
          ) : (
            <label className="hub-dir-field" title="工作目录（自动创建独立 Git Worktree）">
              <span style={{ color: "var(--text-3)", display: "inline-flex", flexShrink: 0 }}>
                <FolderIcon size={15} />
              </span>
              <input
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder="/Users/you/project"
                required
              />
              <span className="wt-hint">自动 Worktree</span>
            </label>
          )}

          <div className="hub-control-group">
            {showSplitOption && defaultSplitDirection !== "vertical" && (
              <div className="intent-seg">
                <button
                  type="button"
                  className={`intent-seg-item ${!splitRight ? "active" : ""}`}
                  style={{ height: 30, padding: "0 10px" }}
                  onClick={() => setSplitRight(false)}
                >
                  当前栏
                </button>
                <button
                  type="button"
                  className={`intent-seg-item ${splitRight ? "active" : ""}`}
                  style={{ height: 30, padding: "0 10px" }}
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
              <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
                取消
              </button>
            )}

            <button type="submit" className="btn btn-primary hub-cta-btn" disabled={busy}>
              <span>{busy ? "创建中..." : isPersonal ? "创建个人 Agent" : "开始会话"}</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  );

  return inner;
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
          <div className="prompt-hub-title-row">
            <DisbotLogoMark size={44} />
            <h1 className="hub-title">新建工作区</h1>
          </div>
          <p className="hub-sub">多 Harness 并行调度，自动隔离 Git Worktree，复用本机登录态</p>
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
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <CloseIcon size={15} />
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
