import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  CreateThreadRequest,
  EffortLevel,
  PermissionMode,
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
  defaultCwd: string;
  onCreateThread: (req: CreateThreadRequest) => Promise<void>;
  onSendMessage: (
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode },
  ) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onHandoff: (targetProvider: ProviderId, targetModel?: string, instructions?: string) => Promise<void>;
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
  defaultCwd,
  onCreateThread,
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

  // Composer model / effort / permission selectors (live per-turn override)
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customTurnModel, setCustomTurnModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [turnPerm, setTurnPerm] = useState<PermissionMode>("default");

  // Handoff modal
  const [showHandoff, setShowHandoff] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState<ProviderId>("codex");
  const [handoffModel, setHandoffModel] = useState<string>("default");
  const [handoffNote, setHandoffNote] = useState("");

  // Quick Launch state (when no thread selected)
  const [quickProvider, setQuickProvider] = useState<ProviderId>("claude");
  const [quickModel, setQuickModel] = useState<string>("default");
  const [quickCustomModel, setQuickCustomModel] = useState("");
  const [quickEffort, setQuickEffort] = useState<EffortLevel>("high");
  const [quickPerm, setQuickPerm] = useState<PermissionMode>("default");
  const [quickRepo, setQuickRepo] = useState(defaultCwd);
  const [quickWorktree, setQuickWorktree] = useState(true);
  const [quickPrompt, setQuickPrompt] = useState("");
  const [quickErr, setQuickErr] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickRepo && defaultCwd) setQuickRepo(defaultCwd);
  }, [defaultCwd, quickRepo]);

  // Sync quick launch model list when switching provider
  const quickProviderInfo = providers.find((p) => p.id === quickProvider);
  useEffect(() => {
    const def = quickProviderInfo?.defaultModel ?? quickProviderInfo?.models[0]?.id ?? "default";
    setQuickModel(def);
    const m = quickProviderInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setQuickEffort(m.defaultEffort);
  }, [quickProvider, quickProviderInfo]);

  // Sync active thread composer model when switching threads
  const activeProviderInfo = providers.find((p) => p.id === thread?.provider);
  useEffect(() => {
    if (!thread) return;
    const def =
      thread.model ??
      activeProviderInfo?.defaultModel ??
      activeProviderInfo?.models[0]?.id ??
      "default";
    setTurnModel(def);
    const m = activeProviderInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setTurnEffort(m.defaultEffort);
  }, [thread?.id, thread?.provider, thread?.model, activeProviderInfo]);

  // Sync handoff model list
  const handoffProviderInfo = providers.find((p) => p.id === handoffTarget);
  useEffect(() => {
    const def = handoffProviderInfo?.defaultModel ?? handoffProviderInfo?.models[0]?.id ?? "default";
    setHandoffModel(def);
  }, [handoffTarget, handoffProviderInfo]);

  const blocks = useMemo(() => foldEvents(events), [events]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [blocks.length, approvals.length]);

  if (!thread) {
    const qModels = quickProviderInfo?.models ?? [];
    const selectedQModelObj = qModels.find((m) => m.id === quickModel);
    const qEfforts = selectedQModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"];

    const startQuick = async (e: React.FormEvent) => {
      e.preventDefault();
      setSending(true);
      setQuickErr(null);
      try {
        const finalModel =
          quickModel === "__custom__" ? quickCustomModel.trim() || undefined : quickModel;
        await onCreateThread({
          provider: quickProvider,
          model: finalModel,
          effort: quickEffort,
          permissionMode: quickPerm,
          repoRoot: quickRepo.trim() || defaultCwd,
          createWorktree: quickWorktree,
          initialPrompt: quickPrompt.trim() || undefined,
        });
        setQuickPrompt("");
      } catch (err) {
        setQuickErr(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
    };

    return (
      <section className={`pane ${className}`} style={{ background: "var(--ground)" }}>
        <div className="empty-state">
          <form className="quick-launch" onSubmit={startQuick}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 17, color: "var(--ink)", letterSpacing: "-0.02em" }}>
                  Pilot Control Plane
                </strong>
                <span className="pill pill-ok">Zero Telemetry</span>
              </div>
              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 4 }}>
                Pick an engine, model, and effort level to launch an isolated Git worktree thread.
              </div>
            </div>

            <div className="engine-grid">
              {providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`engine-card ${quickProvider === p.id ? "selected" : ""}`}
                  onClick={() => setQuickProvider(p.id)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 12.5, color: "var(--ink)" }}>{p.label}</strong>
                    <span className={`status-dot ${p.installed ? "dot-on" : "dot-off"}`} />
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      color: "var(--ink-secondary)",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {p.installed
                      ? `${p.version || p.protocol} · ${p.models.length} models`
                      : "Not installed"}
                  </span>
                </button>
              ))}
            </div>

            <div className="field-row">
              <div className="field" style={{ flex: 2 }}>
                <label>Model</label>
                <select value={quickModel} onChange={(e) => setQuickModel(e.target.value)}>
                  {qModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__">Custom model ID...</option>
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Effort</label>
                <select
                  value={quickEffort}
                  onChange={(e) => setQuickEffort(e.target.value as EffortLevel)}
                >
                  {qEfforts.map((ef) => (
                    <option key={ef} value={ef}>
                      {ef}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Permissions</label>
                <select
                  value={quickPerm}
                  onChange={(e) => setQuickPerm(e.target.value as PermissionMode)}
                >
                  <option value="default">Ask</option>
                  <option value="acceptEdits">Accept Edits</option>
                  <option value="plan">Plan</option>
                  <option value="bypass">Auto</option>
                </select>
              </div>
            </div>

            {quickModel === "__custom__" && (
              <div className="field">
                <label>Custom Model ID</label>
                <input
                  value={quickCustomModel}
                  onChange={(e) => setQuickCustomModel(e.target.value)}
                  placeholder="e.g. deepseek-v4-pro / claude-opus-4-6 / gpt-5.6"
                />
              </div>
            )}

            <div className="field">
              <label>Repository / Working Directory</label>
              <input
                value={quickRepo}
                onChange={(e) => setQuickRepo(e.target.value)}
                placeholder="/Users/you/project"
                required
              />
            </div>

            <div className="field">
              <label>Task Prompt (optional)</label>
              <textarea
                rows={3}
                value={quickPrompt}
                onChange={(e) => setQuickPrompt(e.target.value)}
                placeholder="What should this agent build, inspect, or refactor?"
              />
            </div>

            {quickErr && <div className="pill pill-danger">{quickErr}</div>}

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12.5,
                  color: "var(--ink-secondary)",
                }}
              >
                <input
                  type="checkbox"
                  checked={quickWorktree}
                  onChange={(e) => setQuickWorktree(e.target.checked)}
                />
                Isolated Git worktree
              </label>
              <button type="submit" className="btn btn-primary" disabled={sending}>
                {sending ? "Starting..." : "Start Thread"}
              </button>
            </div>
          </form>
        </div>
      </section>
    );
  }

  const threadModels = activeProviderInfo?.models ?? [];
  const selectedTurnModelObj = threadModels.find((m) => m.id === turnModel);
  const turnEfforts = selectedTurnModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"];

  const submitPrompt = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    setPrompt("");
    try {
      const modelToSend =
        turnModel === "__custom__" ? customTurnModel.trim() || undefined : turnModel;
      await onSendMessage(text, {
        model: modelToSend,
        effort: turnEffort,
        permissionMode: turnPerm,
      });
    } finally {
      setSending(false);
    }
  };

  const submitHandoff = async (e: React.FormEvent) => {
    e.preventDefault();
    await onHandoff(
      handoffTarget,
      handoffModel !== "default" ? handoffModel : undefined,
      handoffNote.trim() || undefined,
    );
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
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2, flexWrap: "wrap" }}>
            <span className="pill pill-accent">{thread.provider}</span>
            {thread.model && thread.model !== "default" && (
              <span className="pill" style={{ fontFamily: "var(--font-mono)" }}>
                {thread.model}
              </span>
            )}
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
              const other =
                providers.find((p) => p.id !== thread.provider && p.installed)?.id ?? "codex";
              setHandoffTarget(other);
              setShowHandoff(true);
            }}
          >
            Handoff
          </button>
          <button
            className="btn btn-sm"
            onClick={onDeleteThread}
            title="Delete thread & clean worktree"
          >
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
              Ready in <code>{thread.cwd}</code>. Pick a model below and send a prompt, or attach a
              logged-in surface on the right.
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
        {turnModel === "__custom__" && (
          <input
            value={customTurnModel}
            onChange={(e) => setCustomTurnModel(e.target.value)}
            placeholder="Type custom model ID..."
            style={{
              padding: "5px 9px",
              borderRadius: 8,
              border: "1px solid var(--hairline-strong)",
              fontSize: 12,
              fontFamily: "var(--font-mono)",
            }}
          />
        )}
        <div className="composer-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <select
              className="mini-select"
              value={turnModel}
              onChange={(e) => setTurnModel(e.target.value)}
              title="Switch model mid-thread"
            >
              {threadModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
              {!threadModels.some((m) => m.id === turnModel) &&
                turnModel !== "__custom__" &&
                turnModel && <option value={turnModel}>{turnModel}</option>}
              <option value="__custom__">Custom model...</option>
            </select>

            <select
              className="mini-select"
              value={turnEffort}
              onChange={(e) => setTurnEffort(e.target.value as EffortLevel)}
              title="Reasoning effort"
            >
              {turnEfforts.map((ef) => (
                <option key={ef} value={ef}>
                  effort: {ef}
                </option>
              ))}
            </select>

            <select
              className="mini-select"
              value={turnPerm}
              onChange={(e) => setTurnPerm(e.target.value as PermissionMode)}
              title="Permission mode"
            >
              <option value="default">Ask</option>
              <option value="acceptEdits">Accept Edits</option>
              <option value="plan">Plan</option>
              <option value="bypass">Auto</option>
            </select>
          </div>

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
            <div className="field-row">
              <div className="field" style={{ flex: 1 }}>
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
              <div className="field" style={{ flex: 1 }}>
                <label>Target Model</label>
                <select value={handoffModel} onChange={(e) => setHandoffModel(e.target.value)}>
                  {(handoffProviderInfo?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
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
