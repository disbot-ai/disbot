import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ProviderId,
  ProviderStatus,
  StoredEvent,
  Thread,
} from "@pilot/contracts";

interface ThreadViewProps {
  thread: Thread | null;
  events: StoredEvent[];
  approvals: ApprovalRequest[];
  providers: ProviderStatus[];
  onSendMessage: (prompt: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onHandoff: (targetProvider: ProviderId, instructions?: string) => Promise<void>;
  onDeleteThread: () => Promise<void>;
  onOpenAttachSurface: () => void;
  className?: string;
}

type TimelineBlock =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      name: string;
      inputSummary: string;
      outputSummary?: string;
      status: "running" | "ok" | "failed";
    }
  | { kind: "system"; key: string; level: string; text: string };

function foldEvents(events: StoredEvent[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  const assistantByKey = new Map<string, Extract<TimelineBlock, { kind: "assistant" }>>();
  const thinkingByKey = new Map<string, Extract<TimelineBlock, { kind: "thinking" }>>();
  const toolByKey = new Map<string, Extract<TimelineBlock, { kind: "tool" }>>();

  for (const item of events) {
    const ev = item.event;
    if (ev.type === "turn.started") {
      blocks.push({ kind: "user", key: `u-${item.seq}`, text: ev.prompt });
    } else if (ev.type === "message.delta") {
      const k = `${ev.turnId}:${ev.itemId}`;
      let b = assistantByKey.get(k);
      if (!b) {
        b = { kind: "assistant", key: `a-${item.seq}`, text: "" };
        assistantByKey.set(k, b);
        blocks.push(b);
      }
      b.text += ev.text;
    } else if (ev.type === "thinking.delta") {
      const k = `${ev.turnId}:${ev.itemId}`;
      let b = thinkingByKey.get(k);
      if (!b) {
        b = { kind: "thinking", key: `th-${item.seq}`, text: "" };
        thinkingByKey.set(k, b);
        blocks.push(b);
      }
      b.text += ev.text;
    } else if (ev.type === "tool.started") {
      const k = `${ev.turnId}:${ev.toolId}`;
      const b: Extract<TimelineBlock, { kind: "tool" }> = {
        kind: "tool",
        key: `tool-${item.seq}`,
        name: ev.name,
        inputSummary: ev.inputSummary,
        status: "running",
      };
      toolByKey.set(k, b);
      blocks.push(b);
    } else if (ev.type === "tool.updated") {
      const b = toolByKey.get(`${ev.turnId}:${ev.toolId}`);
      if (b) b.outputSummary = ((b.outputSummary ?? "") + ev.outputDelta).slice(-2000);
    } else if (ev.type === "tool.completed") {
      const b = toolByKey.get(`${ev.turnId}:${ev.toolId}`);
      if (b) {
        b.status = ev.ok ? "ok" : "failed";
        if (ev.outputSummary) b.outputSummary = ev.outputSummary;
      }
    } else if (ev.type === "turn.failed") {
      blocks.push({ kind: "system", key: `err-${item.seq}`, level: "error", text: ev.error });
    } else if (ev.type === "system.log") {
      blocks.push({ kind: "system", key: `log-${item.seq}`, level: ev.level, text: ev.message });
    }
  }

  return blocks;
}

export function ThreadView({
  thread,
  events,
  approvals,
  providers,
  onSendMessage,
  onInterrupt,
  onResolveApproval,
  onHandoff,
  onDeleteThread,
  onOpenAttachSurface,
  className = "",
}: ThreadViewProps) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [showHandoff, setShowHandoff] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState<ProviderId>("codex");
  const [handoffNote, setHandoffNote] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const blocks = useMemo(() => foldEvents(events), [events]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [blocks.length, approvals.length]);

  if (!thread) {
    return (
      <section className={`pane ${className}`}>
        <div className="empty-state">
          <strong style={{ fontSize: 16, color: "var(--ink)" }}>Pilot Control Plane</strong>
          <div style={{ maxWidth: 380, fontSize: 13 }}>
            Select a thread on the left or create a new one. All 3+1 engines share one Git Diff
            Review loop and unified logged-in surfaces (Browser, CLI/SSH, Desktop, Phone).
          </div>
        </div>
      </section>
    );
  }

  const submitPrompt = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    setPrompt("");
    try {
      await onSendMessage(text);
    } finally {
      setSending(false);
    }
  };

  const submitHandoff = async (e: React.FormEvent) => {
    e.preventDefault();
    await onHandoff(handoffTarget, handoffNote.trim() || undefined);
    setShowHandoff(false);
    setHandoffNote("");
  };

  return (
    <section className={`pane ${className}`}>
      <div className="pane-header">
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontWeight: 600,
              fontSize: 14,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {thread.title}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
            <span className="pill pill-accent">{thread.provider}</span>
            {thread.branch && (
              <span className="pill" style={{ fontFamily: "var(--font-mono)" }}>
                {thread.isWorktree ? "wt:" : ""}
                {thread.branch}
              </span>
            )}
            <span className="pill">{thread.status}</span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          <button className="btn btn-sm" onClick={onOpenAttachSurface}>
            + Surface
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              const other = providers.find((p) => p.id !== thread.provider && p.installed)?.id ?? "codex";
              setHandoffTarget(other);
              setShowHandoff(true);
            }}
          >
            Handoff
          </button>
          <button className="btn btn-sm" onClick={onDeleteThread} title="Delete thread & clean worktree">
            Delete
          </button>
        </div>
      </div>

      {approvals.map((ap) => (
        <div key={ap.id} className="approval-banner">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 13 }}>{ap.title}</strong>
            <span className="pill pill-warn">{ap.kind}</span>
          </div>
          <pre>{ap.detail}</pre>
          <div style={{ display: "flex", gap: 8 }}>
            {ap.kind === "surface_handoff" ? (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onResolveApproval(ap.id, "approve")}
              >
                I finished in Surface — Resume Agent
              </button>
            ) : (
              <>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => onResolveApproval(ap.id, "approve")}
                >
                  Approve once
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => onResolveApproval(ap.id, "approve_session")}
                >
                  Approve session
                </button>
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => onResolveApproval(ap.id, "deny")}
                >
                  Deny
                </button>
              </>
            )}
          </div>
        </div>
      ))}

      <div className="timeline">
        {blocks.length === 0 && (
          <div className="empty-state">
            <div style={{ fontSize: 13 }}>
              Ready in <code>{thread.cwd}</code>. Send a prompt below or attach a logged-in surface
              on the right.
            </div>
          </div>
        )}
        {blocks.map((b) => {
          if (b.kind === "user") {
            return (
              <div key={b.key} className="msg-user">
                {b.text}
              </div>
            );
          }
          if (b.kind === "assistant") {
            return (
              <div key={b.key} className="msg-assistant">
                {b.text}
              </div>
            );
          }
          if (b.kind === "thinking") {
            return (
              <details key={b.key} className="thinking-box">
                <summary>Reasoning</summary>
                <div style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{b.text}</div>
              </details>
            );
          }
          if (b.kind === "tool") {
            return (
              <div key={b.key} className="tool-card">
                <div className="tool-card-head">
                  <span>{b.name}</span>
                  <span
                    className={`pill ${
                      b.status === "ok"
                        ? "pill-ok"
                        : b.status === "failed"
                          ? "pill-danger"
                          : "pill-accent"
                    }`}
                  >
                    {b.status}
                  </span>
                </div>
                {b.inputSummary && <pre className="tool-detail">{b.inputSummary}</pre>}
                {b.outputSummary && <pre className="tool-detail">{b.outputSummary}</pre>}
              </div>
            );
          }
          return (
            <div
              key={b.key}
              className={`pill ${b.level === "error" ? "pill-danger" : ""}`}
              style={{ alignSelf: "flex-start", whiteSpace: "pre-wrap" }}
            >
              {b.text}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      <div className="composer">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={`Message ${thread.provider}... (Cmd+Enter to send)`}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void submitPrompt();
            }
          }}
        />
        <div className="composer-bar">
          <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)", fontFamily: "var(--font-mono)" }}>
            {thread.cwd}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            {thread.status === "running" && (
              <button className="btn btn-sm" onClick={onInterrupt}>
                Stop
              </button>
            )}
            <button
              className="btn btn-primary btn-sm"
              disabled={!prompt.trim() || sending}
              onClick={submitPrompt}
            >
              Send
            </button>
          </div>
        </div>
      </div>

      {showHandoff && (
        <div className="modal-backdrop" onClick={() => setShowHandoff(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={submitHandoff}>
            <strong>Cross-Model Handoff</strong>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
              Passes current worktree git diff + recent goal digest to the target engine cleanly
              without dumping raw noisy chat logs.
            </div>
            <div className="field">
              <label>Target Engine</label>
              <select
                value={handoffTarget}
                onChange={(e) => setHandoffTarget(e.target.value as ProviderId)}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} {p.installed ? "✓" : "(not installed)"}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Instructions for Next Engine</label>
              <textarea
                rows={3}
                value={handoffNote}
                onChange={(e) => setHandoffNote(e.target.value)}
                placeholder="e.g. Strictly review the current diff for edge cases and fix any bugs."
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowHandoff(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Hand Off Now
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
