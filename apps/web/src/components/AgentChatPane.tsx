import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  EffortLevel,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  StoredEvent,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import { InlineSurfaceCard } from "./SurfaceViewport.js";

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Google AGY",
  deepseek: "DeepSeek",
};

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
      if (b) b.outputSummary = ((b.outputSummary ?? "") + ev.outputDelta).slice(-1600);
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

interface AgentChatPaneProps {
  thread: Thread;
  collapsed: boolean;
  focused: boolean;
  events: StoredEvent[];
  approvals: ApprovalRequest[];
  diff: WorkspaceDiff | null;
  providers: ProviderStatus[];
  framesByBinding: Record<string, SurfaceFrame>;
  terminalByBinding: Record<string, string>;
  expandedSurfaceId: string | null;
  onFocus: () => void;
  onToggleCollapse: () => void;
  onCloseColumn: () => void;
  onDeleteThread: () => Promise<void>;
  onSendMessage: (
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode },
  ) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onHandoff: (targetProvider: ProviderId, targetModel?: string, instructions?: string) => Promise<void>;
  onOpenAttachSurface: () => void;
  onExpandDiff: () => void;
  onExpandSurface: (bindingId: string) => void;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
  onDetachSurface: (bindingId: string) => Promise<void>;
}

export function AgentChatPane({
  thread,
  collapsed,
  focused,
  events,
  approvals,
  diff,
  providers,
  framesByBinding,
  terminalByBinding,
  expandedSurfaceId,
  onFocus,
  onToggleCollapse,
  onCloseColumn,
  onDeleteThread,
  onSendMessage,
  onInterrupt,
  onResolveApproval,
  onHandoff,
  onOpenAttachSurface,
  onExpandDiff,
  onExpandSurface,
  onSubscribeSurface,
  onUnsubscribeSurface,
  onSurfacePointer,
  onSurfaceKey,
  onSurfaceTerminalInput,
  onSurfaceAction,
  onDetachSurface,
}: AgentChatPaneProps) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customModel, setCustomModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [turnPerm, setTurnPerm] = useState<PermissionMode>("default");
  const [showHandoff, setShowHandoff] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState<ProviderId>("codex");
  const [handoffModel, setHandoffModel] = useState("default");
  const [handoffNote, setHandoffNote] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const providerInfo = providers.find((p) => p.id === thread.provider);
  const handoffProviderInfo = providers.find((p) => p.id === handoffTarget);
  const blocks = useMemo(() => foldEvents(events), [events]);

  useEffect(() => {
    const def = thread.model ?? providerInfo?.defaultModel ?? providerInfo?.models[0]?.id ?? "default";
    setTurnModel(def);
    const m = providerInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setTurnEffort(m.defaultEffort);
  }, [thread.id, thread.provider, thread.model, providerInfo]);

  useEffect(() => {
    const def = handoffProviderInfo?.defaultModel ?? handoffProviderInfo?.models[0]?.id ?? "default";
    setHandoffModel(def);
  }, [handoffTarget, handoffProviderInfo]);

  useEffect(() => {
    if (!collapsed) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [blocks.length, approvals.length, collapsed]);

  const dotCls =
    thread.attentionBucket === "needs_attention"
      ? "dot-amber"
      : thread.attentionBucket === "running"
        ? "dot-indigo"
        : thread.attentionBucket === "ready_for_review"
          ? "dot-green"
          : "dot-muted";

  // COLLAPSED STATE: sleek 44px vertical obsidian rail (click to expand!)
  if (collapsed) {
    return (
      <div
        className={`chat-rail ${thread.attentionBucket === "needs_attention" ? "needs-attention" : ""}`}
        onClick={onToggleCollapse}
        title={`点击展开：${thread.title} (${PROVIDER_SHORT[thread.provider]})`}
      >
        <span className={`dot ${dotCls}`} />
        <span className="chat-rail-provider">{PROVIDER_SHORT[thread.provider]}</span>
        <span className="chat-rail-title">{thread.title}</span>
        {approvals.length > 0 && (
          <span className="chat-rail-badge" style={{ color: "var(--amber)", borderColor: "var(--amber)" }}>
            !{approvals.length}
          </span>
        )}
        {diff && diff.files.length > 0 && (
          <span className="chat-rail-badge" style={{ color: "var(--green)" }}>
            ±{diff.files.length}
          </span>
        )}
        {thread.surfaces.length > 0 && (
          <span className="chat-rail-badge" style={{ color: "var(--indigo)" }}>
            S{thread.surfaces.length}
          </span>
        )}
      </div>
    );
  }

  const threadModels = providerInfo?.models ?? [];
  const selectedModelObj = threadModels.find((m) => m.id === turnModel);
  const efforts = selectedModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"];
  const inlineSurfaces = thread.surfaces.filter((s) => s.bindingId !== expandedSurfaceId);

  const submitPrompt = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    setPrompt("");
    try {
      const m = turnModel === "__custom__" ? customModel.trim() || undefined : turnModel;
      await onSendMessage(text, { model: m, effort: turnEffort, permissionMode: turnPerm });
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      className={`chat-column ${focused ? "focused" : ""}`}
      onMouseDown={onFocus}
    >
      <div className="chat-header">
        <div className="chat-header-left">
          <span className={`dot ${dotCls}`} />
          <span className="chat-header-title" title={thread.title}>
            {thread.title}
          </span>
          <span className="tag tag-indigo">{PROVIDER_SHORT[thread.provider]}</span>
          {thread.branch && (
            <span className="tag" title={thread.cwd}>
              {thread.branch}
            </span>
          )}
        </div>

        <div className="chat-header-right">
          <button
            className="icon-btn"
            onClick={onExpandDiff}
            title="展开 Git Diff 行内评审"
          >
            Diff{diff && diff.files.length > 0 ? ` (${diff.files.length})` : ""}
          </button>
          <button
            className="icon-btn"
            onClick={onOpenAttachSurface}
            title="给这个 AI 挂载浏览器 / 远程 CLI / 桌面 / 手机"
          >
            + Surface
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              const other =
                providers.find((p) => p.id !== thread.provider && p.installed)?.id ?? "codex";
              setHandoffTarget(other);
              setShowHandoff(true);
            }}
            title="跨模型无损接力"
          >
            换引擎
          </button>
          <button className="icon-btn" onClick={onToggleCollapse} title="缩起聊天框">
            −
          </button>
          <button className="icon-btn" onClick={onCloseColumn} title="从主舞台关闭（会话保留在左栏）">
            ×
          </button>
        </div>
      </div>

      {approvals.map((ap) => (
        <div key={ap.id} className="approval-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <strong style={{ fontSize: 12.5, color: "var(--amber)" }}>{ap.title}</strong>
            <span className="tag tag-amber">{ap.kind}</span>
          </div>
          <pre>{ap.detail}</pre>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {ap.kind === "surface_handoff" ? (
              <button
                className="btn btn-pill btn-xs"
                onClick={() => onResolveApproval(ap.id, "approve")}
              >
                操作完成 — 交还 Agent
              </button>
            ) : (
              <>
                <button
                  className="btn btn-pill btn-xs"
                  onClick={() => onResolveApproval(ap.id, "approve")}
                >
                  允许本次
                </button>
                <button
                  className="btn btn-xs"
                  onClick={() => onResolveApproval(ap.id, "approve_session")}
                >
                  本会话允许
                </button>
                <button
                  className="btn btn-danger btn-xs"
                  onClick={() => onResolveApproval(ap.id, "deny")}
                >
                  拒绝
                </button>
              </>
            )}
          </div>
        </div>
      ))}

      <div className="chat-body">
        <div className="chat-stream">
          {blocks.length === 0 && (
            <div
              style={{
                margin: "auto 0",
                padding: "36px 28px",
                borderRadius: "var(--r-lg)",
                border: "1px solid var(--hairline)",
                background: "var(--card-grad)",
                boxShadow: "var(--specular)",
                textAlign: "center",
                position: "relative",
              }}
            >
              <span className="reticle tl" />
              <span className="reticle tr" />
              <span className="reticle bl" />
              <span className="reticle br" />
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span className="dot dot-green" />
                <span className="tag tag-copper">{PROVIDER_SHORT[thread.provider]}</span>
                {thread.branch && <span className="tag">{thread.branch}</span>}
              </div>
              <h2
                style={{
                  margin: "0 0 8px",
                  fontSize: 26,
                  fontWeight: 600,
                  letterSpacing: "-0.025em",
                  background: "var(--hero-grad)",
                  WebkitBackgroundClip: "text",
                  backgroundClip: "text",
                  color: "transparent",
                }}
              >
                {thread.title}
              </h2>
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  color: "var(--ink-3)",
                  marginBottom: 20,
                }}
              >
                {thread.cwd}
              </div>
              <div style={{ display: "flex", justifyContent: "center", gap: 10, flexWrap: "wrap" }}>
                <button className="btn btn-copper" onClick={onOpenAttachSurface}>
                  + 挂载已登录浏览器 / SSH / App
                </button>
                <button className="btn" onClick={onExpandDiff}>
                  查看 Git Diff
                </button>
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
              <details key={b.key} className="thinking-card">
                <summary>Reasoning</summary>
                <div style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{b.text}</div>
              </details>
            );
          }
          if (b.kind === "tool") {
            return (
              <div key={b.key} className="tool-row">
                <div className="tool-row-head">
                  <span>{b.name}</span>
                  <span
                    className={`tag ${
                      b.status === "ok"
                        ? "tag-green"
                        : b.status === "failed"
                          ? "tag-red"
                          : "tag-indigo"
                    }`}
                  >
                    {b.status}
                  </span>
                </div>
                {b.inputSummary && <pre className="tool-row-body">{b.inputSummary}</pre>}
                {b.outputSummary && <pre className="tool-row-body">{b.outputSummary}</pre>}
              </div>
            );
          }
          return (
            <div
              key={b.key}
              className={`tag ${b.level === "error" ? "tag-red" : ""}`}
              style={{ alignSelf: "flex-start", whiteSpace: "pre-wrap" }}
            >
              {b.text}
            </div>
          );
        })}

        {diff && diff.files.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 12px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--hairline)",
              background: "var(--panel)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
          >
            <span>
              Worktree Diff · {diff.files.length} files{" "}
              <span style={{ color: "var(--green)" }}>+{diff.totalAdditions}</span>{" "}
              <span style={{ color: "var(--red)" }}>-{diff.totalDeletions}</span>
            </span>
            <button className="btn btn-pill btn-xs" onClick={onExpandDiff}>
              审阅 Diff ⤢
            </button>
          </div>
        )}

        <div ref={bottomRef} />
        </div>
      </div>

      {/* FORM 1: Inline Surface Popover Cards bound directly inside this AI chat column */}
      {inlineSurfaces.length > 0 && (
        <div className="inline-surface-dock">
          {inlineSurfaces.map((s) => (
            <InlineSurfaceCard
              key={s.bindingId}
              binding={s}
              frame={framesByBinding[s.bindingId] ?? null}
              terminalText={terminalByBinding[s.bindingId] ?? ""}
              onExpand={() => onExpandSurface(s.bindingId)}
              onSubscribe={onSubscribeSurface}
              onUnsubscribe={onUnsubscribeSurface}
              onPointer={onSurfacePointer}
              onKey={onSurfaceKey}
              onTerminalInput={onSurfaceTerminalInput}
              onAction={onSurfaceAction}
              onDetach={onDetachSurface}
            />
          ))}
        </div>
      )}

      <div className="composer-shell">
        <div className="composer">
          <textarea
            className="composer-box"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={`给 ${PROVIDER_SHORT[thread.provider]} 下指令... (⌘↵ 发送)`}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submitPrompt();
              }
            }}
          />
          {turnModel === "__custom__" && (
            <input
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="输入自定义模型 ID..."
              style={{
                height: 34,
                padding: "0 12px",
                borderRadius: 8,
                border: "1px solid var(--copper-border)",
                background: "var(--ground)",
                fontFamily: "var(--font-mono)",
                fontSize: 12.5,
              }}
            />
          )}
          <div className="composer-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <select
                className="pill-select"
                value={turnModel}
                onChange={(e) => setTurnModel(e.target.value)}
                title="切换模型"
              >
                {threadModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                {!threadModels.some((m) => m.id === turnModel) &&
                  turnModel !== "__custom__" &&
                  turnModel && <option value={turnModel}>{turnModel}</option>}
                <option value="__custom__">自定义模型...</option>
              </select>

              <select
                className="pill-select"
                value={turnEffort}
                onChange={(e) => setTurnEffort(e.target.value as EffortLevel)}
                title="思考强度"
              >
                {efforts.map((ef) => (
                  <option key={ef} value={ef}>
                    {ef}
                  </option>
                ))}
              </select>

              <select
                className="pill-select"
                value={turnPerm}
                onChange={(e) => setTurnPerm(e.target.value as PermissionMode)}
                title="权限模式"
              >
                <option value="default">询问</option>
                <option value="acceptEdits">自动改文件</option>
                <option value="plan">Plan</option>
                <option value="bypass">Auto</option>
              </select>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                className="icon-btn"
                onClick={onDeleteThread}
                title="永久删除会话并清理 Worktree"
                style={{ color: "var(--ink-3)" }}
              >
                删除
              </button>
              {thread.status === "running" && (
                <button className="btn btn-sm" onClick={onInterrupt}>
                  停止
                </button>
              )}
              <button
                className="btn btn-copper btn-sm"
                style={{ height: 34, padding: "0 18px" }}
                disabled={!prompt.trim() || sending}
                onClick={submitPrompt}
              >
                发送 →
              </button>
            </div>
          </div>
        </div>
      </div>

      {showHandoff && (
        <div className="modal-backdrop" onClick={() => setShowHandoff(false)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              await onHandoff(
                handoffTarget,
                handoffModel !== "default" ? handoffModel : undefined,
                handoffNote.trim() || undefined,
              );
              setShowHandoff(false);
              setHandoffNote("");
            }}
          >
            <strong>跨引擎无损接力 (Handoff)</strong>
            <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
              自动打包当前 Worktree Git Diff 与近期目标摘要交给下一家引擎接手，不塞脏日志。
            </div>
            <div className="field-row">
              <div className="field">
                <label>目标引擎</label>
                <select
                  value={handoffTarget}
                  onChange={(e) => setHandoffTarget(e.target.value as ProviderId)}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} {p.installed ? "✓" : "(未安装)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>目标模型</label>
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
              <label>交接说明 (可选)</label>
              <textarea
                rows={3}
                value={handoffNote}
                onChange={(e) => setHandoffNote(e.target.value)}
                placeholder="例如：严格审阅当前改动边界并修复潜在 Bug"
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowHandoff(false)}>
                取消
              </button>
              <button type="submit" className="btn btn-pill">
                立即交接
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
