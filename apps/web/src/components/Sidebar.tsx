import { useMemo, useState } from "react";
import type { ProviderId, Thread, WorkspaceDiff } from "@pilot/contracts";
import {
  AgentAvatar,
  DisbotLogoMark,
  SurfaceAvatar,
  threadAvatarTone,
} from "./AgentAvatar.js";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  GitBranchIcon,
  InboxIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SidebarLeftIcon,
  SunIcon,
} from "./Icons.js";

const HARNESS_LABEL: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Google",
  deepseek: "DeepSeek",
};

function folderName(fullPath: string): string {
  const parts = fullPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || fullPath;
}

function formatAge(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

interface SidebarProps {
  threads: Thread[];
  diffByThread: Record<string, WorkspaceDiff>;
  inboxCount: number;
  attentionCountByThread: Record<string, number>;
  inboxDrawerOpen: boolean;
  activeThreadId: string | null;
  hasOpenPanes: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onToggleCollapse: () => void;
  onCreatePersonal: () => void;
  onFocusSurface: (threadId: string, bindingId: string) => void;
  onToggleInbox: () => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { split?: "horizontal" | "vertical" }) => void;
}

/**
 * Orca-faithful Left Sidebar layout in Disbot's Ganbei monochrome aesthetic:
 *   1) Brand bar (Chinese Knot seal + Disbot + theme toggle + collapse)
 *   2) Search bar + Inbox top row
 *   3) Collapsible `▾ 个人 Agent` section — flat list of individual Personal Agents (no sub-nesting)
 *   4) Collapsible `▾ 项目目录` section — Repo -> Worktree cards -> Agent & Web/CUA
 */
export function Sidebar({
  threads,
  diffByThread,
  inboxCount,
  attentionCountByThread,
  inboxDrawerOpen,
  activeThreadId,
  hasOpenPanes,
  theme,
  onToggleTheme,
  onToggleCollapse,
  onCreatePersonal,
  onFocusSurface,
  onToggleInbox,
  onOpenNew,
  onOpenThread,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [personalSecOpen, setPersonalSecOpen] = useState(true);
  const [projectsSecOpen, setProjectsSecOpen] = useState(true);
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const personalThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return threads
      .filter((t) => t.kind === "personal")
      .filter((t) => {
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          t.provider.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [threads, query]);

  const directories = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, { repoRoot: string; name: string; items: Thread[] }>();
    for (const t of threads) {
      if (t.kind === "personal") continue;
      if (q) {
        const hay = `${t.title} ${t.repoRoot} ${t.branch ?? ""} ${t.provider}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const existing = map.get(t.repoRoot);
      if (existing) existing.items.push(t);
      else map.set(t.repoRoot, { repoRoot: t.repoRoot, name: folderName(t.repoRoot), items: [t] });
    }
    return [...map.values()]
      .map((dir) => ({
        ...dir,
        items: [...dir.items].sort((a, b) => b.updatedAt - a.updatedAt),
      }))
      .sort((a, b) => {
        const aLatest = Math.max(...a.items.map((x) => x.updatedAt));
        const bLatest = Math.max(...b.items.map((x) => x.updatedAt));
        return bLatest - aLatest;
      });
  }, [threads, query]);

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="brand-group" onClick={() => onOpenNew()}>
          <DisbotLogoMark size={26} />
          <span className="brand-wordmark">Disbot</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "dark" ? "切换到浅色主题" : "切换到深色石墨主题"}
          >
            {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title="收起侧边栏"
          >
            <SidebarLeftIcon size={16} />
          </button>
        </div>
      </div>

      <div className="sidebar-search-wrap">
        <div className="sidebar-search-box">
          <span className="sidebar-search-icon">
            <SearchIcon size={14} />
          </span>
          <input
            className="sidebar-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索会话或目录..."
          />
        </div>
      </div>

      <div className="sidebar-scroll">
        {/* Top Utility Row: Inbox (Orca Tasks placement) */}
        <div className="sidebar-section">
          <button
            type="button"
            className={`nav-row ${inboxDrawerOpen ? "active" : ""}`}
            onClick={onToggleInbox}
          >
            <span className="nav-row-left">
              <span
                className={`agent-avatar agent-avatar-sm ${inboxCount > 0 ? "tone-attention" : "tone-neutral"}`}
                aria-hidden="true"
              >
                <InboxIcon size={13} />
              </span>
              <span>Inbox</span>
            </span>
            {inboxCount > 0 && <span className="count-pill">{inboxCount}</span>}
          </button>
        </div>

        <div className="sidebar-divider" />

        {/* Orca Section 1: ▾ 个人 Agent — flat list of individual personal agents, no nested sub-rows */}
        <div className="sidebar-section">
          <div
            className="orca-sec-head"
            onClick={() => setPersonalSecOpen((v) => !v)}
          >
            <span className="orca-sec-title">
              <span style={{ color: "var(--text-4)", display: "inline-flex" }}>
                {personalSecOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
              </span>
              <span>个人 Agent</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={(e) => {
                e.stopPropagation();
                onCreatePersonal();
              }}
              title="新建个人 Agent"
            >
              <PlusIcon size={14} />
            </button>
          </div>

          {personalSecOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {personalThreads.length === 0 ? (
                <button
                  type="button"
                  className="orca-bot-card"
                  onClick={onCreatePersonal}
                >
                  <DisbotLogoMark size={32} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="orca-bot-title">创建个人 Agent</div>
                    <div className="orca-bot-sub">常驻助手 · 复用登录态与桌面控制</div>
                  </div>
                </button>
              ) : (
                personalThreads.map((pt) => {
                  const isActive = activeThreadId === pt.id;
                  const isRunning = pt.status === "running";
                  const attn = attentionCountByThread[pt.id] ?? 0;
                  const statusSub =
                    attn > 0
                      ? `${attn} 项待处理 · ${HARNESS_LABEL[pt.provider]}`
                      : isRunning
                        ? `运行中 · ${HARNESS_LABEL[pt.provider]}`
                        : `${HARNESS_LABEL[pt.provider]}${pt.surfaces.length > 0 ? ` · ${pt.surfaces.length} 窗口` : ""}`;
                  return (
                    <div
                      key={pt.id}
                      role="button"
                      tabIndex={0}
                      className={`orca-bot-card ${isActive ? "active" : ""} ${isRunning ? "is-running" : ""}`}
                      onClick={() => onOpenThread(pt.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenThread(pt.id);
                        }
                      }}
                    >
                      {isRunning && (
                        <>
                          <span className="liquid-orb liquid-orb-a" aria-hidden="true" />
                          <span className="liquid-orb liquid-orb-b" aria-hidden="true" />
                        </>
                      )}
                      <AgentAvatar
                        provider={pt.provider}
                        modelId={pt.model}
                        isPersonal
                        tone={threadAvatarTone(pt)}
                        size="md"
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="orca-bot-title">{pt.title}</div>
                        <div className="orca-bot-sub">
                          {isRunning && (
                            <span className="ai-wave-bars" aria-hidden="true">
                              <i />
                              <i />
                              <i />
                            </span>
                          )}
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                            {statusSub}
                          </span>
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                        {hasOpenPanes && (
                          <button
                            type="button"
                            className="split-add-btn"
                            style={{ opacity: undefined }}
                            title="在右侧分屏打开"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenThread(pt.id, { split: "horizontal" });
                            }}
                          >
                            分屏
                          </button>
                        )}
                        {attn > 0 ? (
                          <span className="count-pill">{attn}</span>
                        ) : (
                          <span className="wt-age">{formatAge(pt.updatedAt)}</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        <div className="sidebar-divider" />

        {/* Orca Section 2: ▾ 项目目录 (modeled after Orca `▾ Projects` -> Repo -> Worktree cards -> Agent/Surfaces) */}
        <div className="sidebar-section">
          <div
            className="orca-sec-head"
            onClick={() => setProjectsSecOpen((v) => !v)}
          >
            <span className="orca-sec-title">
              <span style={{ color: "var(--text-4)", display: "inline-flex" }}>
                {projectsSecOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
              </span>
              <span>项目目录</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenNew();
              }}
              title="新建项目会话"
            >
              <PlusIcon size={14} />
            </button>
          </div>

          {projectsSecOpen &&
            (directories.length === 0 ? (
              <div style={{ padding: "10px 8px", fontSize: 13.5, color: "var(--text-3)" }}>
                {query.trim() ? "没有匹配的项目会话" : "暂无项目会话"}
              </div>
            ) : (
              directories.map((dir) => {
                const collapsed = Boolean(collapsedDirs[dir.repoRoot]);
                return (
                  <div key={dir.repoRoot} className="dir-group">
                    <div
                      className="dir-head"
                      title={dir.repoRoot}
                      onClick={() =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir.repoRoot]: !prev[dir.repoRoot] }))
                      }
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span style={{ color: "var(--text-3)", display: "inline-flex", flexShrink: 0 }}>
                          <FolderIcon size={14} />
                        </span>
                        <span>{dir.name}</span>
                      </span>
                      <button
                        type="button"
                        className="dir-add-btn"
                        title={`在 ${dir.name} 下新建会话`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNew(dir.repoRoot);
                        }}
                      >
                        <PlusIcon size={14} />
                      </button>
                    </div>

                    {!collapsed &&
                      dir.items.map((t) => {
                        const isActive = activeThreadId === t.id;
                        const isRunning = t.status === "running";
                        const diff = diffByThread[t.id];
                        return (
                          <div
                            key={t.id}
                            className={`orca-wt-card ${isActive ? "active" : ""} ${isRunning ? "is-running" : ""}`}
                            onClick={() => onOpenThread(t.id)}
                          >
                            {isRunning && (
                              <>
                                <span className="liquid-orb liquid-orb-a" aria-hidden="true" />
                                <span className="liquid-orb liquid-orb-b" aria-hidden="true" />
                              </>
                            )}
                            <div className="orca-wt-top">
                              <span className="orca-wt-title">{t.title}</span>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                {hasOpenPanes && (
                                  <button
                                    type="button"
                                    className="split-add-btn"
                                    title="在右侧分屏打开"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenThread(t.id, { split: "horizontal" });
                                    }}
                                  >
                                    分屏
                                  </button>
                                )}
                                <span className="wt-age">{formatAge(t.updatedAt)}</span>
                              </div>
                            </div>

                            {t.branch && (
                              <div
                                className="orca-wt-branch"
                                title={t.branch}
                                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                              >
                                <GitBranchIcon size={12} />
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                  {t.branch}
                                </span>
                              </div>
                            )}

                            {/* Nested Agent + Web/CUA child rows (Orca Worktree style) */}
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 3,
                                marginTop: 2,
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingTop: 2,
                                }}
                              >
                                <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                                  <AgentAvatar
                                    provider={t.provider}
                                    modelId={t.model}
                                    tone={threadAvatarTone(t)}
                                    size="sm"
                                  />
                                  {isRunning && (
                                    <span className="ai-wave-bars" style={{ color: "var(--liquid-run-ink)" }} aria-hidden="true">
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                  )}
                                  <span style={{ fontSize: 13, color: isRunning ? "var(--liquid-run-ink)" : "var(--text-2)" }}>
                                    {HARNESS_LABEL[t.provider]}
                                    {t.model && t.model !== "default" ? ` · ${t.model}` : ""}
                                  </span>
                                </span>

                                {diff && diff.files.length > 0 && (
                                  <span className="diff-stat-badge">
                                    <span className="diff-stat-add">+{diff.totalAdditions}</span>
                                    <span className="diff-stat-del">-{diff.totalDeletions}</span>
                                  </span>
                                )}
                              </div>

                              {t.surfaces.map((s) => (
                                <button
                                  key={s.bindingId}
                                  type="button"
                                  className="orca-child-row"
                                  style={{ minHeight: 30, padding: "2px 6px", fontSize: 13 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onFocusSurface(t.id, s.bindingId);
                                  }}
                                >
                                  <span className="orca-child-left">
                                    <SurfaceAvatar
                                      kind={s.kind}
                                      tone={s.controlOwner === "human" ? "attention" : "active"}
                                      size="sm"
                                    />
                                    <span className="orca-child-label">
                                      {s.kind === "browser" ? "Web 浮窗" : s.title}
                                    </span>
                                  </span>
                                  <span className="wt-age">
                                    {s.kind === "browser" ? "Web" : "CUA"}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              })
            ))}
        </div>
      </div>

      <div className="sidebar-bottom">
        <button
          type="button"
          className="sidebar-new-btn"
          onClick={() => onOpenNew()}
        >
          <PlusIcon size={15} />
          <span>新会话</span>
        </button>
      </div>
    </aside>
  );
}
