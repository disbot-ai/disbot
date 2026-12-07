import { useMemo, useState } from "react";
import type { Thread, WorkspaceDiff } from "@pilot/contracts";
import { AgentAvatar, DisbotLogoMark, threadAvatarTone } from "./AgentAvatar.js";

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
  inboxDrawerOpen: boolean;
  activeThreadId: string | null;
  hasOpenPanes: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onToggleCollapse: () => void;
  onOpenPersonal: () => void;
  onToggleInbox: () => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { split?: "horizontal" | "vertical" }) => void;
}

/**
 * Component 1: Intent Design Language × Orca Sidebar.
 * - Zero nested white shadow cards (flat architectural hierarchy with disciplined 28/32/42px rows)
 * - Semantic Intent AgentAvatar badges (color-coded by live agent status)
 * - Inline monospace diff stats (+add -del) and relative age
 * - Pure 目录 grouping + pinned 个人 Agent & Inbox
 */
export function Sidebar({
  threads,
  personalThread,
  diffByThread,
  inboxCount,
  inboxDrawerOpen,
  activeThreadId,
  hasOpenPanes,
  theme,
  onToggleTheme,
  onToggleCollapse,
  onOpenPersonal,
  onToggleInbox,
  onOpenNew,
  onOpenThread,
}: SidebarProps) {
  const [query, setQuery] = useState("");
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

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="brand-group" onClick={() => onOpenNew()}>
          <DisbotLogoMark size={20} />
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
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M8 1.5V3M8 13V14.5M1.5 8H3M13 8H14.5M3.4 3.4L4.5 4.5M11.5 11.5L12.6 12.6M12.6 3.4L11.5 4.5M4.5 11.5L3.4 12.6"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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
        {/* Flat pinned utility rows: 个人 Agent + Inbox */}
        <div className="sidebar-section">
          <button
            type="button"
            className={`nav-row ${personalActive ? "active" : ""}`}
            onClick={onOpenPersonal}
          >
            <span className="nav-row-left">
              <AgentAvatar
                provider={personalThread?.provider ?? "claude"}
                isPersonal
                tone={personalThread ? threadAvatarTone(personalThread) : "completed"}
                size="sm"
              />
              <span>个人 Agent</span>
            </span>
            <span className="wt-age">{personalThread ? formatAge(personalThread.updatedAt) : "ready"}</span>
          </button>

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
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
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

        {/* Pure Directory Tree (Orca hierarchy + Intent flat 42px rows) */}
        <div className="sidebar-section">
          <div className="section-head">
            <span className="section-caption">目录</span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 22, height: 22, fontSize: 15 }}
              onClick={() => onOpenNew()}
              title="新建会话"
            >
              +
            </button>
          </div>

          {directories.length === 0 ? (
            <div style={{ padding: "10px 8px", fontSize: 12.5, color: "var(--text-3)" }}>
              {query.trim() ? "没有匹配的会话" : "暂无项目会话"}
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
                        gap: 5,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span style={{ color: "var(--text-4)", fontSize: 10 }}>
                        {collapsed ? "▸" : "▾"}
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
                      +
                    </button>
                  </div>

                  {!collapsed &&
                    dir.items.map((t) => {
                      const isActive = activeThreadId === t.id;
                      const diff = diffByThread[t.id];
                      const hasWeb = t.surfaces.some((s) => s.kind === "browser");
                      const hasApp = t.surfaces.some((s) => s.kind !== "browser");
                      return (
                        <div
                          key={t.id}
                          className={`agent-row ${isActive ? "active" : ""}`}
                          onClick={() => onOpenThread(t.id)}
                        >
                          <AgentAvatar
                            provider={t.provider}
                            tone={threadAvatarTone(t)}
                            size="md"
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 6,
                              }}
                            >
                              <div className="agent-row-title">{t.title}</div>
                              <span className="wt-age">{formatAge(t.updatedAt)}</span>
                            </div>

                            <div className="agent-row-meta">
                              {t.branch ? (
                                <span className="wt-branch" title={t.branch}>
                                  {t.branch}
                                </span>
                              ) : (
                                <span>{t.provider}</span>
                              )}
                              {diff && diff.files.length > 0 && (
                                <span className="diff-stat-badge">
                                  <span className="diff-stat-add">+{diff.totalAdditions}</span>
                                  <span className="diff-stat-del">-{diff.totalDeletions}</span>
                                </span>
                              )}
                              {hasWeb && <span className="wt-chip">Web</span>}
                              {hasApp && <span className="wt-chip">软件</span>}
                            </div>
                          </div>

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
                        </div>
                      );
                    })}
                </div>
              );
            })
          )}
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
