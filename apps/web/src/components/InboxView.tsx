import type { ApprovalDecision, ApprovalRequest, Thread } from "@pilot/contracts";

interface InboxViewProps {
  approvals: ApprovalRequest[];
  reviewThreads: Thread[];
  threadsById: Map<string, Thread>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onOpenThread: (threadId: string) => void;
}

/**
 * Calm Apple Mail-style Attention Inbox.
 * Shows only items genuinely waiting for human decision (approvals, 2FA handoffs, ready diffs).
 */
export function InboxView({
  approvals,
  reviewThreads,
  threadsById,
  onResolveApproval,
  onOpenThread,
}: InboxViewProps) {
  const total = approvals.length + reviewThreads.length;

  return (
    <div className="centered-view">
      <div className="centered-inner">
        <div>
          <h1 className="apple-h1">Inbox</h1>
          <p className="apple-sub">
            {total === 0
              ? "全部已处理，没有等待你介入的会话。"
              : `当前有 ${total} 项需要你确认或审阅。`}
          </p>
        </div>

        {approvals.length > 0 && (
          <div>
            <div className="section-caption">等待审批与接管</div>
            <div className="form-panel">
              {approvals.map((ap) => {
                const t = threadsById.get(ap.threadId);
                return (
                  <div
                    key={ap.id}
                    className="form-row"
                    style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="status-dot dot-heat" />
                        <strong style={{ fontSize: 15 }}>{ap.title}</strong>
                        {t && <span style={{ fontSize: 13, color: "var(--text-3)" }}>· {t.title}</span>}
                      </div>
                      <button className="btn btn-ghost btn-sm" onClick={() => onOpenThread(ap.threadId)}>
                        查看会话
                      </button>
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        padding: "10px 12px",
                        borderRadius: "var(--r-thumb)",
                        background: "var(--bg)",
                        fontFamily: "var(--mono)",
                        fontSize: 12.5,
                        color: "var(--text-body)",
                        maxHeight: 120,
                        overflow: "auto",
                      }}
                    >
                      {ap.detail}
                    </pre>
                    <div style={{ display: "flex", gap: 8 }}>
                      {ap.kind === "surface_handoff" ? (
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => onResolveApproval(ap.id, "approve")}
                        >
                          已完成 — 交还 Agent
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => onResolveApproval(ap.id, "approve")}
                          >
                            允许
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => onResolveApproval(ap.id, "approve_session")}
                          >
                            本会话允许
                          </button>
                          <button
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
            <div className="section-caption">代码已就绪待审阅</div>
            <div className="form-panel">
              {reviewThreads.map((t) => (
                <div key={t.id} className="form-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="status-dot dot-accent" />
                    <div>
                      <div style={{ fontWeight: 500, fontSize: 15 }}>{t.title}</div>
                      <div style={{ fontSize: 13, color: "var(--text-3)" }}>
                        {t.provider}
                        {t.branch ? ` · ${t.branch}` : ""}
                      </div>
                    </div>
                  </div>
                  <button className="btn btn-sm" onClick={() => onOpenThread(t.id)}>
                    去审阅
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
