import type {
  ApprovalDecision,
  ApprovalRequest,
  InlineReviewComment,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import { DiffReviewPane } from "./DiffReviewPane.js";

export type RightDrawerTab = "inbox" | "diff";

interface RightDrawerProps {
  activeTab: RightDrawerTab;
  onChangeTab: (tab: RightDrawerTab) => void;
  onClose: () => void;
  approvals: ApprovalRequest[];
  reviewThreads: Thread[];
  threadsById: Map<string, Thread>;
  focusedThread: Thread | null;
  focusedDiff: WorkspaceDiff | null;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  onPopDiffToPane: (threadId: string) => void;
  onRefreshDiff: (threadId: string) => Promise<void>;
  onSendReview: (
    threadId: string,
    comments: InlineReviewComment[],
    generalNote?: string,
  ) => Promise<void>;
  onCommit: (threadId: string, message: string) => Promise<void>;
  onMergeWorktree: (threadId: string, commitMessage: string) => Promise<void>;
}

/**
 * Orca-inspired Right Contextual Drawer:
 * - Inbox tab: approve/deny/handoff waiting items right beside your live panes without switching away!
 * - Diff tab: inspect focused thread's changes or pop them out into a main split pane.
 */
export function RightDrawer({
  activeTab,
  onChangeTab,
  onClose,
  approvals,
  reviewThreads,
  threadsById,
  focusedThread,
  focusedDiff,
  onResolveApproval,
  onOpenThread,
  onPopDiffToPane,
  onRefreshDiff,
  onSendReview,
  onCommit,
  onMergeWorktree,
}: RightDrawerProps) {
  const inboxTotal = approvals.length + reviewThreads.length;
  const diffCount = focusedDiff?.files.length ?? 0;

  return (
    <aside className="right-drawer">
      <div className="right-drawer-head">
        <div className="segmented" style={{ padding: 2 }}>
          <button
            type="button"
            className={`seg-item ${activeTab === "inbox" ? "active" : ""}`}
            style={{ minHeight: 28, padding: "0 12px", fontSize: 13 }}
            onClick={() => onChangeTab("inbox")}
          >
            Inbox
            {inboxTotal > 0 && (
              <span
                className="count-badge"
                style={{ minWidth: 18, height: 18, fontSize: 11, marginLeft: 6, padding: "0 5px" }}
              >
                {inboxTotal}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`seg-item ${activeTab === "diff" ? "active" : ""}`}
            style={{ minHeight: 28, padding: "0 12px", fontSize: 13 }}
            onClick={() => onChangeTab("diff")}
          >
            Diff{diffCount > 0 ? ` · ${diffCount}` : ""}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {activeTab === "diff" && focusedThread && diffCount > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
              onClick={() => onPopDiffToPane(focusedThread.id)}
              title="在主区以分屏打开 Diff"
            >
              主区分屏
            </button>
          )}
          <button
            type="button"
            className="icon-toggle"
            onClick={onClose}
            title="收起右侧面板"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
              <path d="M10.25 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>
        </div>
      </div>

      <div className="right-drawer-body">
        {activeTab === "inbox" ? (
          <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
            {inboxTotal === 0 ? (
              <div style={{ padding: "48px 12px", textAlign: "center" }}>
                <div style={{ fontSize: 15.5, fontWeight: 600, color: "var(--text)" }}>
                  全部已处理
                </div>
                <div style={{ fontSize: 13.5, color: "var(--text-3)", marginTop: 6 }}>
                  当前没有等待审批、接管或审阅的会话。
                </div>
              </div>
            ) : (
              <>
                {approvals.length > 0 && (
                  <div>
                    <div className="section-caption" style={{ paddingLeft: 2 }}>
                      等待审批与接管
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {approvals.map((ap) => {
                        const t = threadsById.get(ap.threadId);
                        return (
                          <div
                            key={ap.id}
                            style={{
                              padding: 14,
                              borderRadius: "var(--r-sheet)",
                              background: "var(--bg)",
                              border: "1px solid var(--hairline)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 10,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "flex-start",
                                gap: 8,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span className="status-dot dot-heat" />
                                <strong style={{ fontSize: 14, color: "var(--text)" }}>
                                  {ap.title}
                                </strong>
                              </div>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ minHeight: 24, padding: "0 8px", fontSize: 12 }}
                                onClick={() => onOpenThread(ap.threadId)}
                              >
                                查看
                              </button>
                            </div>
                            {t && (
                              <div style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: -6 }}>
                                {t.title}
                              </div>
                            )}
                            <pre
                              style={{
                                margin: 0,
                                padding: "8px 10px",
                                borderRadius: 10,
                                background: "var(--surface)",
                                fontFamily: "var(--mono)",
                                fontSize: 12,
                                color: "var(--text-body)",
                                maxHeight: 110,
                                overflow: "auto",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                              }}
                            >
                              {ap.detail}
                            </pre>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              {ap.kind === "surface_handoff" ? (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => onResolveApproval(ap.id, "approve")}
                                >
                                  已完成 · 交还 Agent
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={() => onResolveApproval(ap.id, "approve")}
                                  >
                                    允许
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => onResolveApproval(ap.id, "approve_session")}
                                  >
                                    本会话允许
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    onClick={() => onResolveApproval(ap.id, "deny")}
                                  >
                                    拒绝
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {reviewThreads.length > 0 && (
                  <div>
                    <div className="section-caption" style={{ paddingLeft: 2 }}>
                      待审阅代码
                    </div>
                    <div
                      style={{
                        borderRadius: "var(--r-sheet)",
                        background: "var(--bg)",
                        border: "1px solid var(--hairline)",
                        overflow: "hidden",
                      }}
                    >
                      {reviewThreads.map((t) => (
                        <div
                          key={t.id}
                          className="panel-row"
                          onClick={() => onOpenThread(t.id)}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                            <span className="status-dot dot-accent" />
                            <div style={{ minWidth: 0 }}>
                              <div className="thread-row-title">{t.title}</div>
                              <div className="thread-row-meta">
                                {t.provider}
                                {t.branch ? ` · ${t.branch}` : ""}
                              </div>
                            </div>
                          </div>
                          <span style={{ fontSize: 12.5, color: "var(--accent-link)", flexShrink: 0 }}>
                            审阅
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : focusedThread ? (
          <DiffReviewPane
            thread={focusedThread}
            diff={focusedDiff}
            onRefresh={() => onRefreshDiff(focusedThread.id)}
            onSendReview={(comments, note) => onSendReview(focusedThread.id, comments, note)}
            onCommit={(msg) => onCommit(focusedThread.id, msg)}
            onMergeWorktree={(msg) => onMergeWorktree(focusedThread.id, msg)}
          />
        ) : (
          <div style={{ padding: "48px 16px", textAlign: "center", color: "var(--text-3)", fontSize: 13.5 }}>
            打开任意会话后，这里会显示当前 Worktree 的代码改动。
          </div>
        )}
      </div>
    </aside>
  );
}
