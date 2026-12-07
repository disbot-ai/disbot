import { useMemo, useState } from "react";
import type { ProviderId, Thread } from "@pilot/contracts";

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
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function statusDot(t: Thread): string {
  if (t.attentionBucket === "needs_attention") return "dot-heat";
  if (t.attentionBucket === "running") return "dot-live";
  if (t.attentionBucket === "ready_for_review") return "dot-accent";
  return "dot-idle";
}

interface SidebarProps {
  threads: Thread[];
  personalThread: Thread | null;
  inboxCount: number;
  inboxDrawerOpen: boolean;
  activeThreadId: string | null;
  hasOpenPanes: boolean;
  onToggleCollapse: () => void;
  onOpenPersonal: () => void;
  onToggleInbox: () => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { split?: "horizontal" | "vertical" }) => void;
}

/**
 * Component 1: Orca-inspired Apple Liquid Glass Sidebar.
 * - Top bar: Disbot wordmark + `[◧]` collapse toggle
 * - Quick search filter
 * - Top pinned unified white panel: 个人 Agent + Inbox
 * - Pure 目录 tree with compact Orca worktree cards (status · title · age · branch · harness · split action)
 */
export function Sidebar({
  threads,
  personalThread,
  inboxCount,
  inboxDrawerOpen,
  activeThreadId,
  hasOpenPanes,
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
        <span className="brand-wordmark" onClick={() => onOpenNew()}>
          Disbot
        </span>
        <button
          type="button"
          className="icon-toggle"
          onClick={onToggleCollapse}
          title="收起侧边栏"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
            <path d="M5.75 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
          </svg>
        </button>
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
        {/* Top pinned unified white panel: 个人 Agent + Inbox */}
        <div className="unified-panel">
          <button
            type="button"
            className={`panel-row ${personalActive ? "active" : ""}`}
            onClick={onOpenPersonal}
          >
            <span className="panel-row-left">
              <span
                className={`status-dot ${personalThread ? statusDot(personalThread) : "dot-live"}`}
              />
              <span>个人 Agent</span>
            </span>
            <span style={{ fontSize: 12, color: "var(--text-3)" }}>
              {personalThread ? HARNESS_LABEL[personalThread.provider] : "常驻"}
            </span>
          </button>

          <button
            type="button"
            className={`panel-row ${inboxDrawerOpen ? "active" : ""}`}
            onClick={onToggleInbox}
          >
            <span className="panel-row-left">
              <span className={`status-dot ${inboxCount > 0 ? "dot-heat" : "dot-idle"}`} />
              <span>Inbox</span>
            </span>
            {inboxCount > 0 && <span className="count-badge">{inboxCount}</span>}
          </button>
        </div>

        {/* Pure Directory Tree (Orca Projects -> Worktree cards) */}
        <div>
          <div className="section-head">
            <div className="section-caption">目录</div>
            <button
              type="button"
              className="icon-toggle"
              style={{ width: 24, height: 24, fontSize: 16 }}
              onClick={() => onOpenNew()}
              title="新建会话"
            >
              +
            </button>
          </div>

          {directories.length === 0 ? (
            <div
              className="unified-panel"
              style={{ padding: "16px 14px", fontSize: 13.5, color: "var(--text-3)" }}
            >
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
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {collapsed ? "▸ " : "▾ "}
                      {dir.name}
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

                  {!collapsed && (
                    <div className="unified-panel">
                      {dir.items.map((t) => {
                        const isActive = activeThreadId === t.id;
                        const hasWeb = t.surfaces.some((s) => s.kind === "browser");
                        const hasApp = t.surfaces.some((s) => s.kind !== "browser");
                        return (
                          <div
                            key={t.id}
                            className={`thread-row ${isActive ? "active" : ""}`}
                            onClick={() => onOpenThread(t.id)}
                          >
                            <span
                              className={`status-dot ${statusDot(t)}`}
                              style={{ alignSelf: "flex-start", marginTop: 6 }}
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
                                <div className="thread-row-title">{t.title}</div>
                                <span className="wt-age">{formatAge(t.updatedAt)}</span>
                              </div>
                              <div className="wt-meta-row">
                                <span>{HARNESS_LABEL[t.provider]}</span>
                                {t.branch && (
                                  <span className="wt-branch" title={t.branch}>
                                    · {t.branch}
                                  </span>
                                )}
                                {hasWeb && <span className="wt-mini-pill">Web</span>}
                                {hasApp && <span className="wt-mini-pill">软件</span>}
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
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="sidebar-bottom" style={{ padding: "10px 14px" }}>
        <button
          type="button"
          className="btn"
          style={{ width: "100%", height: 38 }}
          onClick={() => onOpenNew()}
        >
          + 新会话
        </button>
      </div>
    </aside>
  );
}
