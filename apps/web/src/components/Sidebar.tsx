import { useMemo, useState } from "react";
import type { ProviderId, Thread, WorkspaceDiff } from "@pilot/contracts";
import {
  AgentAvatar,
  DisbotLogoMark,
  SurfaceAvatar,
  threadAvatarTone,
} from "./AgentAvatar.js";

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
  personalThread: Thread | null;
  diffByThread: Record<string, WorkspaceDiff>;
  inboxCount: number;
  personalAttentionCount: number;
  inboxDrawerOpen: boolean;
  activeThreadId: string | null;
  hasOpenPanes: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onToggleCollapse: () => void;
  onOpenPersonal: () => void;
  onFocusSurface: (threadId: string, bindingId: string) => void;
  onToggleInbox: () => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { split?: "horizontal" | "vertical" }) => void;
}

/**
 * Orca-faithful Left Sidebar layout in Intent's clean visual language:
 *   1) Brand bar (Chinese Knot seal + Disbot + theme toggle + collapse)
 *   2) Search bar + Inbox top row (like Orca's Search + Tasks)
 *   3) Collapsible `▾ 个人 Agent` section (Orca Bots card + indented Home Chat & active Web/CUA)
 *   4) Collapsible `▾ 项目目录` section (Orca Projects -> Repo -> Worktree cards -> Agent & Web/CUA)
 */
export function Sidebar({
  threads,
  personalThread,
  diffByThread,
  inboxCount,
  personalAttentionCount,
  inboxDrawerOpen,
  activeThreadId,
  hasOpenPanes,
  theme,
  onToggleTheme,
  onToggleCollapse,
  onOpenPersonal,
  onFocusSurface,
  onToggleInbox,
  onOpenNew,
  onOpenThread,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [personalSecOpen, setPersonalSecOpen] = useState(true);
  const [projectsSecOpen, setProjectsSecOpen] = useState(true);
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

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

  const personalActive = Boolean(personalThread && activeThreadId === personalThread.id);
  const personalStatusText = personalAttentionCount > 0
    ? `${personalAttentionCount} 项待处理`
    : personalThread?.status === "running"
      ? `运行中 · ${HARNESS_LABEL[personalThread.provider]}`
      : `就绪 · ${HARNESS_LABEL[personalThread?.provider ?? "claude"]}`;

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="brand-group" onClick={() => onOpenNew()}>
          <DisbotLogoMark size={24} />
          <span className="brand-wordmark">Disbot</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "dark" ? "切换到浅色主题" : "切换到深色石墨主题"}
          >
            {theme === "dark" ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M8 1.5V3M8 13V14.5M1.5 8H3M13 8H14.5M3.4 3.4L4.5 4.5M11.5 11.5L12.6 12.6M12.6 3.4L11.5 4.5M4.5 11.5L3.4 12.6"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M12.8 10.2A5.5 5.5 0 0 1 5.8 3.2a5.5 5.5 0 1 0 7 7Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title="收起侧边栏"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
              <path d="M5.75 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>
        </div>
      </div>

      <div className="sidebar-search-wrap">
        <input
          className="sidebar-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索会话或目录..."
        />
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
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M2.2 9.5L4.1 3.5H11.9L13.8 9.5M2.2 9.5V12.5H13.8V9.5M2.2 9.5H5.8L6.8 11H9.2L10.2 9.5H13.8"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span>Inbox</span>
            </span>
            {inboxCount > 0 && <span className="count-pill">{inboxCount}</span>}
          </button>
        </div>

        <div className="sidebar-divider" />

        {/* Orca Section 1: ▾ 个人 Agent (modeled after Orca `▾ Bots` -> Scout + nested Home Chat / surfaces) */}
        <div className="sidebar-section">
          <div
            className="orca-sec-head"
            onClick={() => setPersonalSecOpen((v) => !v)}
          >
            <span className="orca-sec-title">
              <span style={{ fontSize: 11, color: "var(--text-4)" }}>
                {personalSecOpen ? "▾" : "▸"}
              </span>
              <span>个人 Agent</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24, fontSize: 16 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenPersonal();
              }}
              title="打开个人 Agent"
            >
              +
            </button>
          </div>

          {personalSecOpen && (
            <div>
              <button
                type="button"
                className={`orca-bot-card ${personalActive ? "active" : ""}`}
                onClick={onOpenPersonal}
              >
                <DisbotLogoMark size={34} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="orca-bot-title">个人 Agent</div>
                  <div
                    className="orca-bot-sub"
                    style={personalAttentionCount > 0 ? { color: "var(--attention)" } : undefined}
                  >
                    {personalStatusText}
                  </div>
                </div>
                {personalThread && personalThread.surfaces.length > 0 && (
                  <span className="wt-age">{personalThread.surfaces.length} 窗口</span>
                )}
              </button>

              {personalThread && (
                <div className="orca-children">
                  <button
                    type="button"
                    className={`orca-child-row ${personalActive ? "active" : ""}`}
                    onClick={onOpenPersonal}
                  >
                    <span className="orca-child-left">
                      <AgentAvatar
                        provider={personalThread.provider}
                        tone={threadAvatarTone(personalThread)}
                        size="sm"
                      />
                      <span className="orca-child-label">主对话</span>
                    </span>
                    <span className="wt-age">{formatAge(personalThread.updatedAt)}</span>
                  </button>

                  {personalThread.surfaces.map((s) => (
                    <button
                      key={s.bindingId}
                      type="button"
                      className="orca-child-row"
                      onClick={() => onFocusSurface(personalThread.id, s.bindingId)}
                      title={`打开 ${s.title} 浮窗`}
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
                      <span className="wt-age">{s.kind === "browser" ? "Web" : "CUA"}</span>
                    </button>
                  ))}
                </div>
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
              <span style={{ fontSize: 11, color: "var(--text-4)" }}>
                {projectsSecOpen ? "▾" : "▸"}
              </span>
              <span>项目目录</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24, fontSize: 16 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenNew();
              }}
              title="新建项目会话"
            >
              +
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
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color: "var(--text-3)", flexShrink: 0 }}>
                          <path
                            d="M1.8 4.2C1.8 3.4 2.4 2.8 3.2 2.8H6.2L7.5 4.3H12.8C13.6 4.3 14.2 4.9 14.2 5.7V11.8C14.2 12.6 13.6 13.2 12.8 13.2H3.2C2.4 13.2 1.8 12.6 1.8 11.8V4.2Z"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinejoin="round"
                          />
                        </svg>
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
                        +
                      </button>
                    </div>

                    {!collapsed &&
                      dir.items.map((t) => {
                        const isActive = activeThreadId === t.id;
                        const diff = diffByThread[t.id];
                        return (
                          <div
                            key={t.id}
                            className={`orca-wt-card ${isActive ? "active" : ""}`}
                            onClick={() => onOpenThread(t.id)}
                          >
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
                              <div className="orca-wt-branch" title={t.branch}>
                                {t.branch}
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
                                    tone={threadAvatarTone(t)}
                                    size="sm"
                                  />
                                  <span style={{ fontSize: 13, color: "var(--text-2)" }}>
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
                                  style={{ minHeight: 28, padding: "2px 6px", fontSize: 12.5 }}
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
          className="btn"
          style={{ width: "100%" }}
          onClick={() => onOpenNew()}
        >
          <span>+ 新会话</span>
        </button>
      </div>
    </aside>
  );
}
