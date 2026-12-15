import { useMemo } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  InlineReviewComment,
  StoredEvent,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import { AgentAvatar, threadAvatarTone } from "./AgentAvatar.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { DiffReviewPane } from "./DiffReviewPane.js";
import { CloseIcon, ExternalLinkIcon, InboxIcon, SidebarLeftIcon } from "./Icons.js";
import { MarkdownContent } from "./MarkdownContent.js";

export type InboxSelection =
  | { kind: "approval"; id: string }
  | { kind: "review"; threadId: string };

interface InboxDetailPaneProps {
  selection: InboxSelection;
  approvals: ApprovalRequest[];
  threadsById: Map<string, Thread>;
  eventsByThread: Record<string, StoredEvent[]>;
  diffByThread: Record<string, WorkspaceDiff>;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onRefreshDiff: (threadId: string) => Promise<void>;
  onSendReview: (
    threadId: string,
    comments: InlineReviewComment[],
    generalNote?: string,
  ) => Promise<void>;
  onCommit: (threadId: string, message: string) => Promise<void>;
  onMergeWorktree: (threadId: string, commitMessage: string) => Promise<void>;
}

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function extractLatestAssistantText(events: StoredEvent[]): string {
  let latest = "";
  for (const ev of events) {
    if (ev.event.type === "message.delta") {
      latest = ev.event.text;
    }
  }
  return latest.trim();
}

export function InboxDetailPane({
  selection,
  approvals,
  threadsById,
  eventsByThread,
  diffByThread,
  sidebarCollapsed,
  onToggleSidebar,
  onClose,
  onOpenThread,
  onResolveApproval,
  onRefreshDiff,
  onSendReview,
  onCommit,
  onMergeWorktree,
}: InboxDetailPaneProps) {
  const approval =
    selection.kind === "approval"
      ? approvals.find((a) => a.id === selection.id) ?? null
      : null;

  const threadId =
    selection.kind === "approval" ? approval?.threadId ?? null : selection.threadId;
  const thread = threadId ? threadsById.get(threadId) ?? null : null;
  const diff = threadId ? diffByThread[threadId] ?? null : null;
  const events = threadId ? eventsByThread[threadId] ?? [] : [];

  const latestAssistantText = useMemo(() => extractLatestAssistantText(events), [events]);

  if (selection.kind === "approval" && !approval) {
    return (
      <div className="inbox-mail-stage">
        <header className="inbox-mail-bar">
          <div className="inbox-mail-bar-left">
            {sidebarCollapsed && (
              <button type="button" className="icon-btn" onClick={onToggleSidebar} title="展开侧边栏">
                <SidebarLeftIcon size={16} />
              </button>
            )}
            <InboxIcon size={15} />
            <span className="inbox-mail-bar-title">收件箱</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="返回会话工作区">
            <CloseIcon size={15} />
          </button>
        </header>
        <div className="inbox-mail-empty">
          <div>该权限请求已处理</div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            返回工作区
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="inbox-mail-stage">
      <header className="inbox-mail-bar">
        <div className="inbox-mail-bar-left">
          {sidebarCollapsed && (
            <button type="button" className="icon-btn" onClick={onToggleSidebar} title="展开侧边栏">
              <SidebarLeftIcon size={16} />
            </button>
          )}
          {thread && (
            <AgentAvatar
              provider={thread.provider}
              modelId={thread.model}
              isPersonal={thread.kind === "personal"}
              tone={threadAvatarTone(thread)}
              size="sm"
            />
          )}
          <span className="inbox-mail-bar-title">
            {selection.kind === "approval"
              ? approval!.title
              : thread?.title ?? "Agent 消息"}
          </span>
          {thread && (
            <span className="inbox-mail-bar-meta">
              {thread.provider}
              {thread.branch ? ` · ${thread.branch}` : ""}
            </span>
          )}
        </div>

        <div className="inbox-mail-bar-actions">
          {thread && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onOpenThread(thread.id)}
              title="跳转到完整对话继续交流"
            >
              <ExternalLinkIcon size={13} />
              <span>打开完整会话</span>
            </button>
          )}
          <button type="button" className="icon-btn" onClick={onClose} title="关闭邮件视图 (Esc)">
            <CloseIcon size={15} />
          </button>
        </div>
      </header>

      <div className="inbox-mail-body">
        {selection.kind === "approval" && approval ? (
          <div className="inbox-mail-article">
            <div className="inbox-mail-header-meta">
              <span>来自：{thread ? `${thread.title} (${thread.provider})` : approval.threadId}</span>
              <span>{formatDateTime(approval.createdAt)}</span>
            </div>

            <ApprovalCard
              approval={approval}
              thread={thread ?? undefined}
              variant="inbox"
              onResolve={onResolveApproval}
              onOpenThread={onOpenThread}
            />

            {latestAssistantText && (
              <div className="inbox-mail-context">
                <div className="inbox-mail-section-label">最近 Agent 回复</div>
                <div className="inbox-mail-prose">
                  <MarkdownContent text={latestAssistantText} />
                </div>
              </div>
            )}
          </div>
        ) : thread ? (
          <div className="inbox-mail-article">
            <div className="inbox-mail-header-meta">
              <span>
                {thread.title} · {thread.provider}
                {thread.branch ? ` · ${thread.branch}` : ""}
              </span>
              <span>{formatDateTime(thread.updatedAt)}</span>
            </div>

            {latestAssistantText ? (
              <div className="inbox-mail-prose">
                <MarkdownContent text={latestAssistantText} />
              </div>
            ) : (
              <div className="inbox-mail-empty" style={{ padding: "28px 0" }}>
                <div>暂无可展示的最新文本回复</div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenThread(thread.id)}
                >
                  进入完整会话查看
                </button>
              </div>
            )}

            {diff && diff.files.length > 0 && (
              <div className="inbox-mail-diff-wrap">
                <div className="inbox-mail-section-label">
                  代码变更（+{diff.totalAdditions} / -{diff.totalDeletions}）
                </div>
                <DiffReviewPane
                  thread={thread}
                  diff={diff}
                  onRefresh={() => onRefreshDiff(thread.id)}
                  onSendReview={(comments, note) => onSendReview(thread.id, comments, note)}
                  onCommit={(msg) => onCommit(thread.id, msg)}
                  onMergeWorktree={(msg) => onMergeWorktree(thread.id, msg)}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="inbox-mail-empty">未找到对应会话</div>
        )}
      </div>
    </div>
  );
}
