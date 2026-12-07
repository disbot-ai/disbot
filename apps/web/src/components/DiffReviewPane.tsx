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

/**
 * Calm Apple Liquid Glass Diff Review Pane.
 * Only opened when the workspace actually has uncommitted changes.
 */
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
          padding: "10px 20px",
          borderBottom: "1px solid var(--hairline)",
          background: "var(--surface)",
          fontFamily: "var(--mono)",
          fontSize: 13,
          color: "var(--text-2)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="tabular">{diff?.files.length ?? 0} 个文件</span>
          <span className="tabular" style={{ color: "var(--live)", fontWeight: 600 }}>
            +{diff?.totalAdditions ?? 0}
          </span>
          <span className="tabular" style={{ color: "var(--danger)", fontWeight: 600 }}>
            -{diff?.totalDeletions ?? 0}
          </span>
          {thread.branch && <span style={{ color: "var(--text-3)" }}>· {thread.branch}</span>}
        </div>
        <button type="button" className="btn btn-sm" onClick={onRefresh}>
          刷新
        </button>
      </div>

      <div className="diff-scroll">
        {!diff || diff.files.length === 0 ? (
          <div style={{ padding: "56px 20px", textAlign: "center", color: "var(--text-3)" }}>
            <div style={{ color: "var(--text)", fontWeight: 600, fontSize: 16, marginBottom: 6 }}>
              工作区干净
            </div>
            <div style={{ fontSize: 14 }}>当前没有未提交的代码改动。</div>
          </div>
        ) : (
          diff.files.map((file) => (
            <div key={file.path} className="diff-file">
              <div className="diff-file-head">
                <span style={{ color: "var(--text)", fontWeight: 500 }}>{file.path}</span>
                <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <span style={{ color: "var(--text-3)", fontSize: 12 }}>{file.status}</span>
                  <span className="tabular" style={{ color: "var(--live)" }}>
                    +{file.additions}
                  </span>
                  <span className="tabular" style={{ color: "var(--danger)" }}>
                    -{file.deletions}
                  </span>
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
                                type="button"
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
                            <td style={{ color: "var(--text)" }}>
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
        <div className="diff-footer">
          <div style={{ fontFamily: "var(--mono)", fontSize: 12.5, color: "var(--accent)" }}>
            行内批注 · {draft.path}:{draft.line}
          </div>
          <textarea
            rows={2}
            className="apple-input"
            style={{ height: "auto", padding: "10px 12px" }}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="写清楚要 Agent 怎么改这行..."
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => setDraft(null)}>
              取消
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={addDraftComment}>
              加入评审
            </button>
          </div>
        </div>
      )}

      {comments.length > 0 && (
        <div className="diff-footer">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 14 }}>已暂存批注 ({comments.length})</strong>
            <button
              type="button"
              className="btn btn-primary btn-sm"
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
              发送 {comments.length} 条批注给 Agent
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 120, overflowY: "auto" }}>
            {comments.map((c) => (
              <div
                key={c.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 12px",
                  borderRadius: "var(--r-thumb)",
                  background: "var(--bg)",
                  fontSize: 13,
                }}
              >
                <span>
                  <code style={{ fontFamily: "var(--mono)", color: "var(--accent)" }}>
                    {c.path}:{c.line}
                  </code>{" "}
                  — {c.comment}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ minHeight: 24, padding: "0 6px" }}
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
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="apple-input"
            style={{ height: 36 }}
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            placeholder="Commit / Merge 说明..."
          />
          <button
            type="button"
            className="btn btn-sm"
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
              type="button"
              className="btn btn-primary btn-sm"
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
              Merge &amp; 清理
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
