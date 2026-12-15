import { useEffect, useRef, useState } from "react";
import type {
  CreateThreadRequest,
  EffortLevel,
  PermissionMode,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";
import { DisbotLogoMark } from "./AgentAvatar.js";
import {
  ChevronDownIcon,
  CloseIcon,
  EffortSelect,
  FolderIcon,
  HarnessBrandIcon,
  HarnessSelect,
  ModelSelect,
  PERMISSION_MODE_ORDER,
  PermissionModeSelect,
} from "./Icons.js";

function readDefaultPermissionMode(): PermissionMode {
  try {
    const saved = window.localStorage.getItem("disbot:perm:default");
    if (saved === "default" || saved === "acceptEdits" || saved === "plan" || saved === "bypass") {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return "default";
}

function repoBaseName(fullPath: string): string {
  const clean = fullPath.trim().replace(/\/+$/, "");
  if (!clean) return "选择目录";
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

interface NewSessionFormProps {
  providers: ProviderStatus[];
  defaultCwd: string;
  kind?: "project" | "personal";
  presetRepo?: string;
  showSplitOption?: boolean;
  defaultSplitDirection?: "horizontal" | "vertical";
  framed?: boolean;
  onManageAuth?: (provider: ProviderId) => void;
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Intent × Apple Minimalist 1-Row Prompt Hub:
 * Clean writing canvas above, single compact Liquid Glass rail below:
 *   [Harness ▾] [Model ▾] [Effort ▾] | [Directory ▾]  ······  [开始会话]
 */
function IntentPromptHubForm({
  providers,
  defaultCwd,
  kind = "project",
  presetRepo,
  showSplitOption = false,
  defaultSplitDirection,
  framed = true,
  onManageAuth,
  onCreate,
  onCancel,
}: NewSessionFormProps) {
  const isPersonal = kind === "personal";
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(readDefaultPermissionMode);
  const [repoRoot, setRepoRoot] = useState(presetRepo || defaultCwd);
  const [personalTitle, setPersonalTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [splitRight, setSplitRight] = useState(defaultSplitDirection === "horizontal");
  const [dirOpen, setDirOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dirPopoverRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onFocusComposer = () => {
      const ta = promptRef.current;
      if (!ta) return;
      ta.focus();
      const len = ta.value.length;
      ta.setSelectionRange(len, len);
    };
    window.addEventListener("disbot:focus-composer", onFocusComposer);
    return () => window.removeEventListener("disbot:focus-composer", onFocusComposer);
  }, []);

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

  useEffect(() => {
    if (!dirOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (!dirPopoverRef.current?.contains(e.target as Node)) setDirOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDirOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [dirOpen]);

  const activeProvider = providers.find((p) => p.id === provider);
  const models = activeProvider?.models ?? [];

  useEffect(() => {
    const def = activeProvider?.defaultModel ?? models[0]?.id ?? "default";
    setModel(def);
    const obj = models.find((m) => m.id === def);
    const nextEffort =
      obj?.defaultEffort && obj.defaultEffort !== "none" ? obj.defaultEffort : "high";
    setEffort(nextEffort);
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
          permissionMode,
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
    <form
      className={framed ? "prompt-hub-box" : undefined}
      onSubmit={handleSubmit}
    >
      {isPersonal && (
        <div className="personal-title-strip">
          <input
            className="personal-title-input"
            value={personalTitle}
            onChange={(e) => setPersonalTitle(e.target.value)}
            placeholder="个人 Agent 名称（如：调研助手、邮件管家，可留空）"
          />
        </div>
      )}

      <textarea
        ref={promptRef}
        className="prompt-hub-textarea"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="描述你要交给 Agent 完成的任务（Enter 开始，Shift+Enter 换行，Shift+Tab 切换权限模式）..."
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          const mod = e.metaKey || e.ctrlKey;
          if (e.key === "Tab" && e.shiftKey && !mod && !e.altKey) {
            e.preventDefault();
            setPermissionMode((cur) => {
              const next =
                PERMISSION_MODE_ORDER[
                  (PERMISSION_MODE_ORDER.indexOf(cur) + 1) % PERMISSION_MODE_ORDER.length
                ]!;
              try {
                window.localStorage.setItem("disbot:perm:default", next);
              } catch {
                // ignore
              }
              return next;
            });
            return;
          }
          if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e" && efforts.length > 1) {
            e.preventDefault();
            setEffort((cur) => efforts[(efforts.findIndex((x) => x === cur) + 1) % efforts.length]!);
            return;
          }
          if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "m" && models.length > 1) {
            e.preventDefault();
            setModel((cur) => {
              const idx = models.findIndex((m) => m.id === cur);
              return models[(idx + 1) % models.length]!.id;
            });
            return;
          }
          if (e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
            e.preventDefault();
            setPrompt("");
            return;
          }
          if (e.key === "Enter" && e.altKey && !mod) {
            e.preventDefault();
            const ta = e.currentTarget;
            const start = ta.selectionStart;
            const end = ta.selectionEnd;
            setPrompt(`${prompt.slice(0, start)}\n${prompt.slice(end)}`);
            window.requestAnimationFrame(() => ta.setSelectionRange(start + 1, start + 1));
            return;
          }
          if (e.key === "Enter" && (!e.shiftKey || mod)) {
            e.preventDefault();
            void handleSubmit(e);
            return;
          }
          if (e.key === "Escape" && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />

      {model === "__custom__" && (
        <div style={{ padding: "0 20px 10px" }}>
          <input
            className="intent-input"
            style={{ width: "100%" }}
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            placeholder="输入自定义模型 ID..."
          />
        </div>
      )}

      {err && (
        <div style={{ padding: "0 24px 10px", color: "var(--danger)", fontSize: 13 }}>
          {err}
        </div>
      )}

      {/* Minimalist Single-Row Bottom Rail: Harness · Model · Effort | Directory ··· CTA */}
      <div className="prompt-hub-rail">
        <div className="hub-rail-left">
          {providers.length === 0 ? (
            <span style={{ fontSize: 13, color: "var(--text-3)", padding: "0 8px" }}>
              检测 Harness...
            </span>
          ) : (
            <HarnessSelect
              providers={providers}
              value={provider}
              onChange={setProvider}
              onManageAuth={onManageAuth}
              menuDirection="down"
            />
          )}

          <ModelSelect
            provider={provider}
            models={models}
            value={model}
            onChange={setModel}
            menuDirection="down"
          />

          <EffortSelect
            options={efforts}
            value={effort}
            onChange={setEffort}
            menuDirection="down"
          />

          <PermissionModeSelect
            value={permissionMode}
            onChange={(next) => {
              setPermissionMode(next);
              try {
                window.localStorage.setItem("disbot:perm:default", next);
              } catch {
                // ignore
              }
            }}
            menuDirection="down"
          />

          {!isPersonal && (
            <>
              <span className="hub-vsep" aria-hidden="true" />
              <div ref={dirPopoverRef} className="model-select-wrap">
                <button
                  type="button"
                  className={`model-select-trigger dir-pill-trigger ${dirOpen ? "open" : ""}`}
                  onClick={() => setDirOpen((v) => !v)}
                  title={`工作目录：${repoRoot || defaultCwd}（自动隔离 Git Worktree）`}
                >
                  <FolderIcon size={14} />
                  <span className="model-select-label">{repoBaseName(repoRoot || defaultCwd)}</span>
                  <ChevronDownIcon size={12} className="model-select-chev" />
                </button>

                {dirOpen && (
                  <div className="model-select-menu down dir-popover-menu">
                    <div className="select-menu-heading">工作目录 · 自动隔离 Git Worktree</div>
                    <input
                      className="intent-input"
                      style={{ width: "100%", height: 34, fontSize: 13, fontFamily: "var(--mono)" }}
                      value={repoRoot}
                      onChange={(e) => setRepoRoot(e.target.value)}
                      placeholder="/Users/you/project"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setDirOpen(false);
                        }
                      }}
                    />
                    <div style={{ fontSize: 13, color: "var(--text-3)", padding: "2px 2px 0" }}>
                      启动时自动创建独立分支与 Worktree，互不干扰
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {showSplitOption && defaultSplitDirection !== "vertical" && (
            <>
              <span className="hub-vsep" aria-hidden="true" />
              <button
                type="button"
                className={`model-select-trigger ${splitRight ? "open" : ""}`}
                onClick={() => setSplitRight((v) => !v)}
                title="切换在当前栏或右侧分屏打开"
              >
                <span>{splitRight ? "右侧分屏" : "当前栏"}</span>
              </button>
            </>
          )}
        </div>

        <div className="hub-rail-right">
          {onCancel && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
              取消
            </button>
          )}
          <button type="submit" className="btn btn-primary hub-cta-btn" disabled={busy}>
            <span>{busy ? "创建中..." : isPersonal ? "创建" : "开始会话"}</span>
          </button>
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
  onManageAuth?: (provider: ProviderId) => void;
  onCreate: (req: CreateThreadRequest, opts: { splitRight: boolean }) => Promise<void>;
}

export function NewSessionPanel({
  providers,
  defaultCwd,
  presetRepo,
  onManageAuth,
  onCreate,
}: NewSessionPanelProps) {
  return (
    <div className="prompt-hub-stage">
      <div className="prompt-hub-inner">
        <div className="prompt-hub-head">
          <div className="prompt-hub-title-row">
            <DisbotLogoMark size={44} />
            <h1 className="hub-title">Disbot</h1>
          </div>
          <p className="hub-sub">原厂复用外框 · 直接驱动本机已装 Agent 与真实登录态浏览器</p>
        </div>

        <IntentPromptHubForm
          providers={providers}
          defaultCwd={defaultCwd}
          presetRepo={presetRepo}
          framed
          onManageAuth={onManageAuth}
          onCreate={onCreate}
        />

        {providers.length > 0 && (
          <div className="native-reuse-strip" aria-label="本机原厂复用引擎">
            {providers.map((p) => {
              const ready = p.installed && p.authStatus !== "needs_login";
              const sourceText =
                p.reuseSource ??
                (p.id === "claude"
                  ? "~/.claude"
                  : p.id === "codex"
                    ? "~/.codex"
                    : "Keychain");
              return (
                <button
                  key={p.id}
                  type="button"
                  className="native-reuse-chip"
                  onClick={() => {
                    if (p.supportsBrowserLogin && onManageAuth) {
                      onManageAuth(p.id);
                    }
                  }}
                  title={
                    p.installed
                      ? `${p.label}${p.accountLabel ? ` · ${p.accountLabel}` : ""} · 复用 ${sourceText}`
                      : p.installHint
                  }
                >
                  <HarnessBrandIcon provider={p.id} size={14} colored={p.installed} />
                  <span style={{ fontWeight: 500, color: p.installed ? "var(--text)" : "var(--text-3)" }}>
                    {p.label}
                  </span>
                  <span className="native-reuse-source">{p.installed ? sourceText : "未安装"}</span>
                  <span className={`native-reuse-dot ${ready ? "ready" : ""}`} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface NewSessionModalProps extends NewSessionPanelProps {
  defaultSplitDirection?: "horizontal" | "vertical";
  onClose: () => void;
}

export function NewSessionModal({
  providers,
  defaultCwd,
  presetRepo,
  defaultSplitDirection,
  onManageAuth,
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
          <span className="modal-title">新建工作区会话</span>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <CloseIcon size={15} />
          </button>
        </div>
        <IntentPromptHubForm
          providers={providers}
          defaultCwd={defaultCwd}
          kind="project"
          presetRepo={presetRepo}
          defaultSplitDirection={defaultSplitDirection}
          showSplitOption
          framed={false}
          onManageAuth={onManageAuth}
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
