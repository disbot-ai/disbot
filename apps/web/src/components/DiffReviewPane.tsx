import { Fragment, useState } from "react";
import type { InlineReviewComment, Thread, WorkspaceDiff } from "@pilot/contracts";

interface DiffReviewPaneProps {
  thread: Thread;
  diff: WorkspaceDiff | null;
  onRefresh: () => Promise<void>;
  onSendReview: (comments: InlineReviewComment[], generalNote?: string) => Promise<void>;
  onCommit: (message: string) => Promise<void>;
  onMergeWorktree: (commitMessage: string) => Promise<void>;
}

interface DraftTarget {
  path: string;
  line: number;
  side: "new" | "old";
  codeContext: string;
}

export function DiffReviewPane({
  thread,
  diff,
  onRefresh,
  onSendReview,
  onCommit,
  onMergeWorktree,
}: DiffReviewPaneProps) {
  const [comments, setComments] = useState<InlineReviewComment[]>([]);
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [draftText, setDraftText] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const addDraftComment = () => {
    if (!draft || !draftText.trim()) return;
    setComments((prev) => [
      ...prev,
      {
        id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        path: draft.path,
        line: draft.line,
        side: draft.side,
        codeContext: draft.codeContext,
        comment: draftText.trim(),
      },
    ]);
    setDraft(null);
    setDraftText("");
  };

  return (
    <div className="diff-wrap">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 14px",
          borderBottom: "1px solid var(--hairline)",
          background: "var(--panel)",
          fontFamily: "var(--font-mono)",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>{diff?.files.length ?? 0} files</span>
          <span style={{ color: "var(--green)" }}>+{diff?.totalAdditions ?? 0}</span>
          <span style={{ color: "var(--red)" }}>-{diff?.totalDeletions ?? 0}</span>
          {thread.branch && <span className="tag">{thread.branch}</span>}
        </div>
        <button className="btn btn-xs" onClick={onRefresh}>
          刷新 Diff
        </button>
      </div>

      <div className="diff-scroll">
        {!diff || diff.files.length === 0 ? (
          <div style={{ padding: "56px 20px", textAlign: "center", color: "var(--ink-2)" }}>
            <div style={{ color: "var(--ink)", fontWeight: 500, marginBottom: 6 }}>
              当前工作区干净，暂无未提交改动
            </div>
            <div style={{ fontSize: 12 }}>
              Agent 修改代码后会实时出现在这里，悬停任意代码行点击 <code>+</code> 即可留 PR 行内批注并一键发回修改。
            </div>
          </div>
        ) : (
          diff.files.map((file) => (
            <div key={file.path} className="diff-file">
              <div className="diff-file-head">
                <span>{file.path}</span>
                <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="tag">{file.status}</span>
                  <span style={{ color: "var(--green)" }}>+{file.additions}</span>
                  <span style={{ color: "var(--red)" }}>-{file.deletions}</span>
                </span>
              </div>
              <table className="diff-table">
                <tbody>
                  {file.hunks.map((hunk, hi) => (
                    <Fragment key={`h-${hi}`}>
                      <tr className="diff-hunk">
                        <td colSpan={4}>{hunk.header}</td>
                      </tr>
                      {hunk.lines.map((line, li) => {
                        const lineNum = line.newLine ?? line.oldLine ?? 1;
                        const side: "new" | "old" = line.newLine !== null ? "new" : "old";
                        const rowCls =
                          line.type === "add"
                            ? "diff-row-add"
                            : line.type === "del"
                              ? "diff-row-del"
                              : "";
                        return (
                          <tr key={`l-${hi}-${li}`} className={rowCls}>
                            <td className="diff-add-btn">
                              <button
                                title="对此行添加批注"
                                onClick={() => {
                                  setDraft({
                                    path: file.path,
                                    line: lineNum,
                                    side,
                                    codeContext: line.content,
                                  });
                                  setDraftText("");
                                }}
                              >
                                +
                              </button>
                            </td>
                            <td className="diff-ln">{line.oldLine ?? ""}</td>
                            <td className="diff-ln">{line.newLine ?? ""}</td>
                            <td>
                              {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                              {line.content}
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>

      {draft && (
        <div className="diff-footer" style={{ background: "var(--elevated)" }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--indigo)" }}>
            行内批注 · {draft.path}:{draft.line}
          </div>
          <textarea
            rows={2}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="写清楚要 Agent 怎么改这行..."
            style={{
              width: "100%",
              padding: "7px 9px",
              borderRadius: 6,
              border: "1px solid var(--hairline-strong)",
              background: "var(--ground)",
              outline: "none",
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button className="btn btn-xs" onClick={() => setDraft(null)}>
              取消
            </button>
            <button className="btn btn-pill btn-xs" onClick={addDraftComment}>
              加入评审列表
            </button>
          </div>
        </div>
      )}

      {comments.length > 0 && (
        <div className="diff-footer" style={{ background: "var(--elevated)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12.5 }}>已暂存批注 ({comments.length})</strong>
            <button
              className="btn btn-pill btn-xs"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onSendReview(comments);
                  setComments([]);
                } finally {
                  setBusy(false);
                }
              }}
            >
              发送 {comments.length} 条批注给 Agent 修改
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 110, overflowY: "auto" }}>
            {comments.map((c) => (
              <div
                key={c.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--hairline)",
                  background: "var(--ground)",
                  fontSize: 12,
                }}
              >
                <span>
                  <code style={{ color: "var(--indigo)" }}>
                    {c.path}:{c.line}
                  </code>{" "}
                  — {c.comment}
                </span>
                <button
                  className="icon-btn"
                  style={{ height: 18, padding: "0 4px" }}
                  onClick={() => setComments((prev) => prev.filter((x) => x.id !== c.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="diff-footer">
        <div style={{ display: "flex", gap: 6 }}>
          <input
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            placeholder="Commit / Squash Merge 说明..."
            style={{
              flex: 1,
              height: 30,
              padding: "0 10px",
              borderRadius: 6,
              border: "1px solid var(--hairline-strong)",
              background: "var(--ground)",
              fontSize: 12,
              outline: "none",
            }}
          />
          <button
            className="btn btn-xs"
            style={{ height: 30 }}
            disabled={busy || !diff || diff.files.length === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await onCommit(commitMsg.trim() || `chore: ${thread.title}`);
                setCommitMsg("");
              } finally {
                setBusy(false);
              }
            }}
          >
            Commit
          </button>
          {thread.isWorktree && (
            <button
              className="btn btn-pill btn-xs"
              style={{ height: 30 }}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onMergeWorktree(commitMsg.trim() || `feat: ${thread.title}`);
                  setCommitMsg("");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Squash Merge &amp; 清理
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
