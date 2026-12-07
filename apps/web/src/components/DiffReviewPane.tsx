import { useState } from "react";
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

  const handleSendReview = async () => {
    if (comments.length === 0) return;
    setBusy(true);
    try {
      await onSendReview(comments);
      setComments([]);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    const msg = commitMsg.trim() || `chore: ${thread.title}`;
    setBusy(true);
    try {
      await onCommit(msg);
      setCommitMsg("");
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async () => {
    const msg = commitMsg.trim() || `feat: ${thread.title}`;
    setBusy(true);
    try {
      await onMergeWorktree(msg);
      setCommitMsg("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 14px",
          borderBottom: "1px solid var(--hairline)",
          background: "var(--surface-subtle)",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
          <span>{diff?.files.length ?? 0} files</span>
          <span style={{ color: "var(--green)", fontWeight: 600 }}>+{diff?.totalAdditions ?? 0}</span>
          <span style={{ color: "var(--red)", fontWeight: 600 }}>-{diff?.totalDeletions ?? 0}</span>
        </div>
        <button className="btn btn-sm" onClick={onRefresh}>
          Refresh Diff
        </button>
      </div>

      <div className="diff-scroll">
        {!diff || diff.files.length === 0 ? (
          <div className="empty-state">
            <div style={{ fontWeight: 500, color: "var(--ink)" }}>Working tree clean</div>
            <div style={{ fontSize: 12 }}>
              Changes made by the agent appear here automatically. Hover any diff line and click{" "}
              <code>+</code> to leave PR-style inline feedback.
            </div>
          </div>
        ) : (
          diff.files.map((file) => (
            <div key={file.path} className="diff-file">
              <div className="diff-file-head">
                <span>{file.path}</span>
                <span style={{ display: "flex", gap: 6 }}>
                  <span className="pill">{file.status}</span>
                  <span style={{ color: "var(--green)" }}>+{file.additions}</span>
                  <span style={{ color: "var(--red)" }}>-{file.deletions}</span>
                </span>
              </div>
              <table className="diff-table">
                <tbody>
                  {file.hunks.map((hunk, hi) => (
                    <>
                      <tr key={`h-${hi}`} className="diff-hunk">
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
                                title="Add inline comment"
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
                    </>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>

      {draft && (
        <div className="review-tray" style={{ background: "#f0f6ff" }}>
          <div style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>
            Comment on <strong>{draft.path}:{draft.line}</strong>
          </div>
          <textarea
            rows={2}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Write what the agent should change on this line..."
            style={{
              width: "100%",
              padding: "6px 8px",
              borderRadius: 6,
              border: "1px solid var(--hairline-strong)",
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button className="btn btn-sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="btn btn-primary btn-sm" onClick={addDraftComment}>
              Add to Review
            </button>
          </div>
        </div>
      )}

      {comments.length > 0 && (
        <div className="review-tray">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12.5 }}>
              Staged Review Comments ({comments.length})
            </strong>
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={handleSendReview}
            >
              Send {comments.length} Comments to Agent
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
                  fontSize: 12,
                  background: "var(--surface)",
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--hairline)",
                }}
              >
                <span>
                  <code>
                    {c.path}:{c.line}
                  </code>{" "}
                  — {c.comment}
                </span>
                <button
                  style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--ink-tertiary)" }}
                  onClick={() => setComments((prev) => prev.filter((x) => x.id !== c.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="review-tray" style={{ background: "var(--surface)" }}>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            placeholder="Commit / squash message..."
            style={{
              flex: 1,
              padding: "5px 9px",
              borderRadius: 8,
              border: "1px solid var(--hairline-strong)",
              fontSize: 12.5,
            }}
          />
          <button
            className="btn btn-sm"
            disabled={busy || !diff || diff.files.length === 0}
            onClick={handleCommit}
          >
            Commit
          </button>
          {thread.isWorktree && (
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={handleMerge}
              title={`Squash merge into ${thread.baseBranch ?? "main"} and remove worktree`}
            >
              Squash Merge &amp; Clean
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
