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
  activeView: "workspace" | "inbox" | "new";
  openThreadIds: string[];
  focusedThreadId: string | null;
  onOpenPersonal: () => void;
  onOpenInbox: () => void;
  onOpenNew: (presetRepo?: string) => void;
  onOpenThread: (id: string, opts?: { addColumn?: boolean }) => void;
}

export function Sidebar({
  threads,
  personalThread,
  inboxCount,
  activeView,
  openThreadIds,
  focusedThreadId,
  onOpenPersonal,
  onOpenInbox,
  onOpenNew,
  onOpenThread,
}: SidebarProps) {
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  // Pure directory grouping for project threads (personal thread lives pinned at top!)
  const directories = useMemo(() => {
    const map = new Map<string, { repoRoot: string; name: string; items: Thread[] }>();
    for (const t of threads) {
      if (t.kind === "personal") continue;
      const existing = map.get(t.repoRoot);
      if (existing) existing.items.push(t);
      else map.set(t.repoRoot, { repoRoot: t.repoRoot, name: folderName(t.repoRoot), items: [t] });
    }
    return [...map.values()].sort((a, b) => {
      const aLatest = Math.max(...a.items.map((x) => x.updatedAt));
      const bLatest = Math.max(...b.items.map((x) => x.updatedAt));
      return bLatest - aLatest;
    });
  }, [threads]);

  const personalActive =
    activeView === "workspace" && Boolean(personalThread && focusedThreadId === personalThread.id);

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="brand-wordmark" onClick={() => onOpenNew()}>
          Disbot
        </span>
      </div>

      <div className="sidebar-scroll">
        {/* Top pinned unified white surface: 个人 Agent + Inbox */}
        <div className="unified-panel">
          <button
            className={`panel-row ${personalActive ? "active" : ""}`}
            onClick={onOpenPersonal}
          >
            <span className="panel-row-left">
              <span
                className={`status-dot ${personalThread ? statusDot(personalThread) : "dot-live"}`}
              />
              <span>个人 Agent</span>
            </span>
          </button>

          <button
            className={`panel-row ${activeView === "inbox" ? "active" : ""}`}
            onClick={onOpenInbox}
          >
            <span className="panel-row-left">
              <span className={`status-dot ${inboxCount > 0 ? "dot-heat" : "dot-idle"}`} />
              <span>Inbox</span>
            </span>
            {inboxCount > 0 && <span className="count-badge">{inboxCount}</span>}
          </button>
        </div>

        {/* Pure Directory Tree */}
        <div>
          <div className="section-caption">目录</div>
          {directories.length === 0 ? (
            <div className="unified-panel" style={{ padding: "18px 16px", fontSize: 13.5, color: "var(--text-3)" }}>
              暂无项目会话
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
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {collapsed ? "▸ " : "▾ "}
                      {dir.name}
                    </span>
                    <button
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
                        const isOpen = openThreadIds.includes(t.id);
                        const isActive = activeView === "workspace" && focusedThreadId === t.id;
                        return (
                          <div
                            key={t.id}
                            className={`thread-row ${isActive ? "active" : ""}`}
                            onClick={() => onOpenThread(t.id)}
                          >
                            <span className={`status-dot ${statusDot(t)}`} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="thread-row-title">{t.title}</div>
                              <div className="thread-row-meta">{HARNESS_LABEL[t.provider]}</div>
                            </div>
                            {!isOpen && openThreadIds.length > 0 && (
                              <button
                                className="split-add-btn"
                                title="并排打开"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenThread(t.id, { addColumn: true });
                                }}
                              >
                                并排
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

      <div className="sidebar-bottom">
        <button className="btn btn-primary" style={{ width: "100%", height: 42 }} onClick={() => onOpenNew()}>
          + 新会话
        </button>
      </div>
    </aside>
  );
}
