import { useEffect, useMemo, useState } from "react";
import type {
  CreateThreadRequest,
  CustomApiConfig,
  EffortLevel,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  Thread,
} from "@pilot/contracts";
import { api } from "../api.js";

export type SidebarMode = "directory" | "task";

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "AGY",
  deepseek: "DSH",
};

function dirBasename(fullPath: string): string {
  const parts = fullPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || fullPath;
}

function statusDotClass(t: Thread): string {
  if (t.attentionBucket === "needs_attention") return "dot-amber";
  if (t.attentionBucket === "running") return "dot-indigo";
  if (t.attentionBucket === "ready_for_review") return "dot-green";
  return "dot-muted";
}

interface SidebarProps {
  providers: ProviderStatus[];
  threads: Thread[];
  openThreadIds: string[];
  focusedThreadId: string | null;
  defaultCwd: string;
  mode: SidebarMode;
  theme: "dark" | "light";
  mobileOpen: boolean;
  onModeChange: (m: SidebarMode) => void;
  onToggleTheme: () => void;
  onOpenPalette: () => void;
  onGoHome: () => void;
  onOpenThread: (id: string, opts?: { addColumn?: boolean }) => void;
  onCreateThread: (req: CreateThreadRequest) => Promise<void>;
  onCloseMobile: () => void;
}

export function Sidebar({
  providers,
  threads,
  openThreadIds,
  focusedThreadId,
  defaultCwd,
  mode,
  theme,
  mobileOpen,
  onModeChange,
  onToggleTheme,
  onOpenPalette,
  onGoHome,
  onOpenThread,
  onCreateThread,
  onCloseMobile,
}: SidebarProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [showNew, setShowNew] = useState(false);
  const [showApiModal, setShowApiModal] = useState(false);

  // New Thread form state
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("default");
  const [repoRoot, setRepoRoot] = useState(defaultCwd);
  const [taskGroup, setTaskGroup] = useState("");
  const [createWorktree, setCreateWorktree] = useState(true);
  const [branchName, setBranchName] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Local Custom API settings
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

  const openNewModal = (preset?: { repoRoot?: string; taskGroup?: string }) => {
    const firstInstalled = providers.find((p) => p.installed)?.id ?? "claude";
    setProvider(firstInstalled);
    setRepoRoot(preset?.repoRoot || defaultCwd);
    setTaskGroup(preset?.taskGroup || "");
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

  const grouped = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; subtitle?: string; hasAttention: boolean; threads: Thread[] }
    >();

    for (const t of threads) {
      const key =
        mode === "directory"
          ? t.repoRoot
          : t.taskGroup?.trim() || "__ungrouped__";
      const label =
        mode === "directory"
          ? dirBasename(t.repoRoot)
          : t.taskGroup?.trim() || "独立会话";
      const existing = map.get(key);
      const attn = t.attentionBucket === "needs_attention";
      if (existing) {
        existing.threads.push(t);
        if (attn) existing.hasAttention = true;
      } else {
        map.set(key, {
          key,
          label,
          subtitle: mode === "directory" ? t.repoRoot : undefined,
          hasAttention: attn,
          threads: [t],
        });
      }
    }

    return [...map.values()].sort((a, b) => {
      if (a.hasAttention !== b.hasAttention) return a.hasAttention ? -1 : 1;
      const aLatest = Math.max(...a.threads.map((x) => x.updatedAt));
      const bLatest = Math.max(...b.threads.map((x) => x.updatedAt));
      return bLatest - aLatest;
    });
  }, [threads, mode]);

  const handleCreate = async (e: React.FormEvent) => {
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
        taskGroup: taskGroup.trim() || undefined,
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

  return (
    <aside className={`sidebar ${mobileOpen ? "mobile-open" : ""}`}>
      <div className="sidebar-top">
        <div
          className="brand-mark"
          style={{ cursor: "pointer" }}
          onClick={onGoHome}
          title="回到 Pilot 路由启动舞台"
        >
          <span className="brand-orb">P</span>
          <span>Pilot</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button className="icon-btn" onClick={onOpenPalette} title="命令面板 (⌘K)">
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>⌘K</span>
          </button>
          <button className="icon-btn" onClick={openApiSettings} title="通用 API / DeepSeek 设置">
            API
          </button>
          <button
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "dark" ? "切换亮色" : "切换曜石暗黑"}
          >
            {theme === "dark" ? "☀" : "☾"}
          </button>
        </div>
      </div>

      <div className="sidebar-mode-bar">
        <button
          className={`mode-tab ${mode === "directory" ? "active" : ""}`}
          onClick={() => onModeChange("directory")}
        >
          按目录
        </button>
        <button
          className={`mode-tab ${mode === "task" ? "active" : ""}`}
          onClick={() => onModeChange("task")}
        >
          按任务
        </button>
      </div>

      <div className="sidebar-list">
        {grouped.length === 0 ? (
          <div style={{ padding: "32px 12px", textAlign: "center", color: "var(--ink-2)", fontSize: 12 }}>
            还没有会话。
            <br />
            点下方「+ 新会话」或在中间启动卡开一条。
          </div>
        ) : (
          grouped.map((g) => {
            const isCollapsed = Boolean(collapsedGroups[g.key]);
            return (
              <div key={g.key} className="group-block">
                <div
                  className="group-header"
                  title={g.subtitle || g.label}
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [g.key]: !prev[g.key] }))
                  }
                >
                  <div className="group-title">
                    <span style={{ fontSize: 10, color: "var(--ink-3)" }}>
                      {isCollapsed ? "▸" : "▾"}
                    </span>
                    {g.hasAttention && <span className="dot dot-amber" />}
                    <span>{g.label}</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--ink-3)" }}>
                      {g.threads.length}
                    </span>
                  </div>
                  <button
                    className="group-add"
                    title={mode === "directory" ? `在 ${g.label} 下新建会话` : `在任务「${g.label}」下新建子会话`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openNewModal(
                        mode === "directory"
                          ? { repoRoot: g.key }
                          : {
                              repoRoot: g.threads[0]?.repoRoot ?? defaultCwd,
                              taskGroup: g.key === "__ungrouped__" ? "" : g.key,
                            },
                      );
                    }}
                  >
                    +
                  </button>
                </div>

                {!isCollapsed &&
                  g.threads.map((t) => {
                    const isOpen = openThreadIds.includes(t.id);
                    const isFocused = focusedThreadId === t.id;
                    return (
                      <div
                        key={t.id}
                        className={`thread-row ${isFocused ? "open" : ""}`}
                        onClick={() => {
                          onOpenThread(t.id);
                          onCloseMobile();
                        }}
                      >
                        <span className={`dot ${statusDotClass(t)}`} />
                        <div className="thread-row-main">
                          <div className="thread-row-title">{t.title}</div>
                          <div className="thread-row-sub">
                            <span>{PROVIDER_SHORT[t.provider]}</span>
                            {t.surfaces.length > 0 && (
                              <span style={{ color: "var(--indigo)" }}>· {t.surfaces.length} surf</span>
                            )}
                            {isOpen && <span style={{ color: "var(--green)" }}>· 已开</span>}
                          </div>
                        </div>
                        <div className="thread-row-actions">
                          {!isOpen && openThreadIds.length > 0 && (
                            <button
                              className="icon-btn"
                              style={{ height: 22, padding: "0 5px", fontSize: 11 }}
                              title="并排打开一个新聊天框"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenThread(t.id, { addColumn: true });
                                onCloseMobile();
                              }}
                            >
                              +列
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        <div className="engine-health-row">
          <div className="engine-dots">
            {providers.map((p) => (
              <span
                key={p.id}
                className="engine-dot-item"
                title={p.installed ? `${p.label} (${p.version ?? "OK"})` : p.installHint}
              >
                <span className={`dot ${p.installed ? "dot-green" : "dot-muted"}`} />
                {PROVIDER_SHORT[p.id]}
              </span>
            ))}
          </div>
          <span style={{ fontSize: 10, color: "var(--ink-3)" }}>0 telem</span>
        </div>

        <button className="btn btn-copper" style={{ width: "100%" }} onClick={() => openNewModal()}>
          + 新建会话
        </button>
      </div>

      {showNew && (
        <div className="modal-backdrop" onClick={() => setShowNew(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleCreate}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 14.5 }}>新建 AI 会话</strong>
              <button type="button" className="icon-btn" onClick={() => setShowNew(false)}>
                ✕
              </button>
            </div>

            <div className="field-row">
              <div className="field">
                <label>引擎 (3+1)</label>
                <select value={provider} onChange={(e) => setProvider(e.target.value as ProviderId)}>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} {p.installed ? "✓" : "(未安装)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>模型</label>
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__">自定义模型 ID...</option>
                </select>
              </div>
            </div>

            {model === "__custom__" && (
              <div className="field">
                <label>自定义模型 ID</label>
                <input
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="deepseek-v4-pro / claude-opus-4-6 / gpt-5.6"
                />
              </div>
            )}

            <div className="field-row">
              <div className="field">
                <label>思考强度 (Effort)</label>
                <select value={effort} onChange={(e) => setEffort(e.target.value as EffortLevel)}>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="xhigh">xhigh</option>
                  <option value="max">max</option>
                </select>
              </div>
              <div className="field">
                <label>权限策略</label>
                <select
                  value={permissionMode}
                  onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                >
                  <option value="default">高危操作前询问</option>
                  <option value="acceptEdits">自动接受改文件</option>
                  <option value="plan">仅规划 (只读)</option>
                  <option value="bypass">全自动放行</option>
                </select>
              </div>
            </div>

            <div className="field-row">
              <div className="field" style={{ flex: 2 }}>
                <label>代码目录</label>
                <input
                  value={repoRoot}
                  onChange={(e) => setRepoRoot(e.target.value)}
                  placeholder="/Users/you/project"
                  required
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>所属任务组 (可选)</label>
                <input
                  value={taskGroup}
                  onChange={(e) => setTaskGroup(e.target.value)}
                  placeholder="如：支付回调联调"
                />
              </div>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--ink-2)" }}>
              <input
                type="checkbox"
                checked={createWorktree}
                onChange={(e) => setCreateWorktree(e.target.checked)}
              />
              自动创建隔离 Git Worktree（自动拷贝本地 .env*）
            </label>

            {createWorktree && (
              <div className="field">
                <label>分支名 (可选)</label>
                <input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="feat/my-task"
                />
              </div>
            )}

            <div className="field">
              <label>首条指令 (可选)</label>
              <textarea
                rows={3}
                value={initialPrompt}
                onChange={(e) => setInitialPrompt(e.target.value)}
                placeholder="告诉这个 Agent 要做什么..."
              />
            </div>

            {error && <div className="tag tag-red">{error}</div>}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowNew(false)}>
                取消
              </button>
              <button type="submit" className="btn btn-pill" disabled={submitting}>
                {submitting ? "启动中..." : "创建并打开"}
              </button>
            </div>
          </form>
        </div>
      )}

      {showApiModal && (
        <div className="modal-backdrop" onClick={() => setShowApiModal(false)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              await api.saveSettings(apiSettings);
              setApiSaved(true);
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 14.5 }}>DeepSeek / 通用 API 本地配置</strong>
              <button type="button" className="icon-btn" onClick={() => setShowApiModal(false)}>
                ✕
              </button>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
              仅保存在本机 <code>~/.pilot/pilot.db</code>，按子进程环境变量注入，绝不修改全局配置、零上传。
            </div>
            <div className="field">
              <label>目标 Harness</label>
              <select
                value={apiTarget}
                onChange={(e) => setApiTarget(e.target.value as "deepseek" | "claude")}
              >
                <option value="deepseek">DeepSeek Harness (dsh ACP)</option>
                <option value="claude">Claude Code Harness (Anthropic 兼容端点)</option>
              </select>
            </div>
            <div className="field">
              <label>Base URL</label>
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
              <label>API Key</label>
              <input
                type="password"
                value={currentApiCfg.apiKey ?? ""}
                onChange={(e) => updateApiField("apiKey", e.target.value)}
                placeholder="sk-..."
              />
            </div>
            <div className="field">
              <label>默认模型覆盖 (可选)</label>
              <input
                value={currentApiCfg.model ?? ""}
                onChange={(e) => updateApiField("model", e.target.value)}
                placeholder="deepseek-v4-pro"
              />
            </div>
            {apiSaved && <div className="tag tag-green">已保存到本地 SQLite</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowApiModal(false)}>
                关闭
              </button>
              <button type="submit" className="btn btn-pill">
                保存
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}
