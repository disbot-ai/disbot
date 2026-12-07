import type {
  ApprovalDecision,
  ApprovalRequest,
  InlineReviewComment,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import { AgentAvatar, threadAvatarTone } from "./AgentAvatar.js";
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
        <div className="intent-seg">
          <button
            type="button"
            className={`intent-seg-item ${activeTab === "inbox" ? "active" : ""}`}
            style={{ height: 28, padding: "0 12px" }}
            onClick={() => onChangeTab("inbox")}
          >
            <span>Inbox</span>
            {inboxTotal > 0 && <span className="count-pill">{inboxTotal}</span>}
          </button>

          <button
            type="button"
            className={`intent-seg-item ${activeTab === "diff" ? "active" : ""}`}
            style={{ height: 28, padding: "0 12px" }}
            onClick={() => onChangeTab("diff")}
          >
            <span>Diff{diffCount > 0 ? ` · ${diffCount}` : ""}</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {activeTab === "diff" && focusedThread && diffCount > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onPopDiffToPane(focusedThread.id)}
              title="在主区以分屏打开 Diff"
            >
              主区分屏
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="收起右侧面板"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
              <path d="M10.25 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>
        </div>
      </div>

      <div className="right-drawer-body">
        {activeTab === "inbox" ? (
          <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 14 }}>
            {inboxTotal === 0 ? (
              <div
                style={{
                  padding: "40px 14px",
                  textAlign: "center",
                  borderRadius: "var(--r-md)",
                  border: "1px dashed var(--border)",
                  background: "var(--surface-hatch)",
                }}
              >
                <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text)" }}>
                  全部已处理
                </div>
                <div style={{ fontSize: 13.5, color: "var(--text-3)", marginTop: 5 }}>
                  没有等待审批、接管或审阅的会话。
                </div>
              </div>
            ) : (
              <>
                {approvals.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        letterSpacing: "0.02em",
                        color: "var(--text-3)",
                      }}
                    >
                      等待审批与接管
                    </span>
                    {approvals.map((ap) => {
                      const t = threadsById.get(ap.threadId);
                      return (
                        <div
                          key={ap.id}
                          style={{
                            padding: 13,
                            borderRadius: "var(--r-md)",
                            background: "var(--sidebar)",
                            border: "1px solid var(--border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                              <span className="agent-avatar agent-avatar-sm tone-attention" aria-hidden="true">!</span>
                              <strong style={{ fontSize: 14, color: "var(--text)" }}>{ap.title}</strong>
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => onOpenThread(ap.threadId)}
                            >
                              查看
                            </button>
                          </div>
                          {t && (
                            <div style={{ fontSize: 13, color: "var(--text-3)", marginTop: -4 }}>
                              {t.title}
                            </div>
                          )}
                          <pre
                            style={{
                              margin: 0,
                              padding: "8px 10px",
                              borderRadius: "var(--r-sm)",
                              border: "1px solid var(--border-subtle)",
                              background: "var(--bg)",
                              fontFamily: "var(--mono)",
                              fontSize: 12.5,
                              color: "var(--text-body)",
                              maxHeight: 120,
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
                )}

                {reviewThreads.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        letterSpacing: "0.02em",
                        color: "var(--text-3)",
                      }}
                    >
                      待审阅代码
                    </span>
                    {reviewThreads.map((t) => (
                      <div
                        key={t.id}
                        className="orca-child-row"
                        style={{
                          padding: "9px 11px",
                          border: "1px solid var(--border)",
                          background: "var(--sidebar)",
                        }}
                        onClick={() => onOpenThread(t.id)}
                      >
                        <AgentAvatar provider={t.provider} tone={threadAvatarTone(t)} size="sm" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 14,
                              fontWeight: 500,
                              color: "var(--text)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {t.title}
                          </div>
                          <div style={{ fontSize: 12.5, color: "var(--text-3)", display: "flex", gap: 6 }}>
                            <span>{t.provider}</span>
                            {t.branch && <span className="orca-wt-branch">· {t.branch}</span>}
                          </div>
                        </div>
                        <span style={{ fontSize: 13, fontWeight: 500, color: "var(--primary)" }}>
                          审阅
                        </span>
                      </div>
                    ))}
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
          <div style={{ padding: "48px 16px", textAlign: "center", color: "var(--text-3)", fontSize: 14 }}>
            打开任意会话后，这里会显示当前 Worktree 的代码改动。
          </div>
        )}
      </div>
    </aside>
  );
}
