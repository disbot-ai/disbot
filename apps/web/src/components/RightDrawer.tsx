import { useEffect, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  InlineReviewComment,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import { AgentAvatar, threadAvatarTone } from "./AgentAvatar.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { DiffReviewPane } from "./DiffReviewPane.js";
import { GitDiffIcon, InboxIcon, SidebarRightIcon } from "./Icons.js";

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
  inboxPulseTick?: number;
  latestApprovalId?: string | null;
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
  inboxPulseTick = 0,
  latestApprovalId = null,
  onResolveApproval,
  onOpenThread,
  onPopDiffToPane,
  onRefreshDiff,
  onSendReview,
  onCommit,
  onMergeWorktree,
}: RightDrawerProps) {
  const [inboxPulsing, setInboxPulsing] = useState(false);

  useEffect(() => {
    if (inboxPulseTick <= 0) return;
    setInboxPulsing(true);
    const timer = window.setTimeout(() => setInboxPulsing(false), 1800);
    return () => window.clearTimeout(timer);
  }, [inboxPulseTick]);

  const inboxTotal = approvals.length + reviewThreads.length;
  const diffCount = focusedDiff?.files.length ?? 0;

  return (
    <aside className={`right-drawer ${inboxPulsing ? "is-pulsing" : ""}`}>
      <div className="right-drawer-head">
        <div className="intent-seg">
          <button
            type="button"
            className={`intent-seg-item ${activeTab === "inbox" ? "active" : ""} ${inboxPulsing ? "inbox-tab-pulsing" : ""}`}
            style={{ height: 30, padding: "0 12px" }}
            onClick={() => onChangeTab("inbox")}
          >
            <span className={`inbox-icon-wrap ${inboxPulsing ? "is-nudging" : ""}`}>
              <InboxIcon size={14} />
            </span>
            <span>Inbox</span>
            {inboxTotal > 0 && (
              <span
                className={`count-pill ${approvals.length > 0 ? "count-pill-attention" : ""} ${inboxPulsing ? "badge-pop" : ""}`}
              >
                {inboxTotal}
                {approvals.length > 0 && <span className="badge-ping-ring" aria-hidden="true" />}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`intent-seg-item ${activeTab === "diff" ? "active" : ""}`}
            style={{ height: 30, padding: "0 12px" }}
            onClick={() => onChangeTab("diff")}
          >
            <GitDiffIcon size={14} />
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
            <SidebarRightIcon size={16} />
          </button>
        </div>
      </div>

      <div className="right-drawer-body">
        {activeTab === "inbox" ? (
          <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 14 }}>
            {inboxTotal === 0 ? (
              <div
                style={{
                  padding: "44px 16px",
                  textAlign: "center",
                  borderRadius: "var(--r-lg)",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--grad-card)",
                }}
              >
                <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text)" }}>
                  全部已处理
                </div>
                <div style={{ fontSize: 13, color: "var(--text-3)", marginTop: 6 }}>
                  没有等待审批、接管或审阅的会话。
                </div>
              </div>
            ) : (
              <>
                {approvals.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div className="inbox-section-head">
                      <span className="inbox-section-title">等待审批与接管</span>
                      {inboxPulsing && <span className="inbox-new-tag">新权限</span>}
                    </div>
                    {approvals.map((ap) => {
                      const t = threadsById.get(ap.threadId);
                      return (
                        <ApprovalCard
                          key={ap.id}
                          approval={ap}
                          variant="inbox"
                          thread={t}
                          isHighlighted={ap.id === latestApprovalId}
                          onResolve={onResolveApproval}
                          onOpenThread={onOpenThread}
                        />
                      );
                    })}
                  </div>
                )}

                {reviewThreads.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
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
                          padding: "10px 12px",
                          border: "1px solid var(--border)",
                          background: "var(--grad-card)",
                        }}
                        onClick={() => onOpenThread(t.id)}
                      >
                        <AgentAvatar provider={t.provider} tone={threadAvatarTone(t)} size="sm" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 15,
                              fontWeight: 500,
                              color: "var(--text)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {t.title}
                          </div>
                          <div style={{ fontSize: 13, color: "var(--text-3)", display: "flex", gap: 6 }}>
                            <span>{t.provider}</span>
                            {t.branch && <span className="orca-wt-branch">· {t.branch}</span>}
                          </div>
                        </div>
                        <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text)" }}>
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
          <div style={{ padding: "48px 16px", textAlign: "center", color: "var(--text-3)", fontSize: 15 }}>
            打开任意会话后，这里会显示当前 Worktree 的代码改动。
          </div>
        )}
      </div>
    </aside>
  );
}
