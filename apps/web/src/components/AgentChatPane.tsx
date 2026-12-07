import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  EffortLevel,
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
import { GlassSurfacePopover, type SurfaceViewState } from "./SurfaceViewport.js";

const HARNESS_LABEL: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Google",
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

function statusDotClass(t: Thread): string {
  if (t.attentionBucket === "needs_attention") return "dot-heat";
  if (t.attentionBucket === "running") return "dot-live";
  if (t.attentionBucket === "ready_for_review") return "dot-accent";
  return "dot-idle";
}

interface AgentChatPaneProps {
  thread: Thread;
  collapsed: boolean;
  events: StoredEvent[];
  approvals: ApprovalRequest[];
  diff: WorkspaceDiff | null;
  isDiffExpanded: boolean;
  providers: ProviderStatus[];
  framesByBinding: Record<string, SurfaceFrame>;
  terminalByBinding: Record<string, string>;
  surfaceStateByBinding: Record<string, SurfaceViewState>;
  webAttaching: boolean;
  onFocus: () => void;
  onToggleCollapse: () => void;
  onCloseColumn: () => void;
  onSendMessage: (
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel },
  ) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onClickWeb: () => void;
  onClickSoftware: () => void;
  onToggleDiff: () => void;
  onSetSurfaceState: (bindingId: string, state: SurfaceViewState) => void;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
}

/**
 * Component 3: Minimal Apple Liquid Glass AI Chat Column.
 * - Collapses into a 52px vertical rail on `−`.
 * - Sticky frosted `.glass-nav` header with ONLY Web, 软件, conditional Diff, `−`, `×`.
 * - Floating `.glass-popover-stack` renders State-2 Web/Software popovers inside this chat.
 * - Floating solid-white composer with ONLY 模型, Effort, and 发送.
 */
export function AgentChatPane({
  thread,
  collapsed,
  events,
  approvals,
  diff,
  isDiffExpanded,
  providers,
  framesByBinding,
  terminalByBinding,
  surfaceStateByBinding,
  webAttaching,
  onFocus,
  onToggleCollapse,
  onCloseColumn,
  onSendMessage,
  onInterrupt,
  onResolveApproval,
  onClickWeb,
  onClickSoftware,
  onToggleDiff,
  onSetSurfaceState,
  onSubscribeSurface,
  onUnsubscribeSurface,
  onSurfacePointer,
  onSurfaceKey,
  onSurfaceTerminalInput,
  onSurfaceAction,
}: AgentChatPaneProps) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customModel, setCustomModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [scrolled, setScrolled] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const providerInfo = providers.find((p) => p.id === thread.provider);
  const blocks = useMemo(() => foldEvents(events), [events]);

  useEffect(() => {
    const def = thread.model ?? providerInfo?.defaultModel ?? providerInfo?.models[0]?.id ?? "default";
    setTurnModel(def);
    const m = providerInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setTurnEffort(m.defaultEffort);
  }, [thread.id, thread.provider, thread.model, providerInfo]);

  useEffect(() => {
    if (!collapsed) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [blocks.length, approvals.length, collapsed]);

  const dotCls = statusDotClass(thread);

  // Collapsed state: 52px vertical Apple rail
  if (collapsed) {
    return (
      <div
        className="chat-rail"
        onClick={onToggleCollapse}
        title={`点击展开：${thread.title}`}
      >
        <span className={`status-dot ${dotCls}`} />
        <span className="chat-rail-title">{thread.title}</span>
        {approvals.length > 0 && <span className="count-badge">{approvals.length}</span>}
      </div>
    );
  }

  const threadModels = providerInfo?.models ?? [];
  const selectedModelObj = threadModels.find((m) => m.id === turnModel);
  const efforts = (selectedModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"]).filter(
    (e) => e !== "none",
  );

  const browserSurfaces = thread.surfaces.filter((s) => s.kind === "browser");
  const appSurfaces = thread.surfaces.filter((s) => s.kind !== "browser");

  const webVisible = browserSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
  const appVisible = appSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
  const popoverSurfaces = thread.surfaces.filter(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") === "popover",
  );

  const hasDiff = Boolean(diff && diff.files.length > 0);
  const subtitle =
    thread.kind === "personal"
      ? HARNESS_LABEL[thread.provider]
      : `${HARNESS_LABEL[thread.provider]}${thread.branch ? ` · ${thread.branch}` : ""}`;

  const submitPrompt = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    setPrompt("");
    try {
      const m = turnModel === "__custom__" ? customModel.trim() || undefined : turnModel;
      await onSendMessage(text, { model: m, effort: turnEffort });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="chat-column" onMouseDown={onFocus}>
      <header className={`glass-nav ${scrolled ? "scrolled" : ""}`}>
        <div className="chat-title-group">
          <span className={`status-dot ${dotCls}`} />
          <span className="chat-title" title={thread.title}>
            {thread.title}
          </span>
          <span className="chat-subtitle">{subtitle}</span>
        </div>

        <div className="chat-actions">
          <button
            type="button"
            className={`surface-trigger ${webVisible ? "active" : ""}`}
            onClick={onClickWeb}
            disabled={webAttaching}
            title="打开或切换 Web 栏（弹窗 ↔ 展开 ↔ 隐藏）"
          >
            {browserSurfaces.length > 0 && <span className="status-dot dot-live" />}
            {webAttaching ? "连接中..." : "Web"}
          </button>

          <button
            type="button"
            className={`surface-trigger ${appVisible ? "active" : ""}`}
            onClick={onClickSoftware}
            title="打开或管理桌面软件 / 终端 / 远程桌面 / 手机"
          >
            {appSurfaces.length > 0 && <span className="status-dot dot-live" />}
            软件{appSurfaces.length > 1 ? ` · ${appSurfaces.length}` : ""}
          </button>

          {hasDiff && (
            <button
              type="button"
              className={`surface-trigger ${isDiffExpanded ? "active" : ""}`}
              onClick={onToggleDiff}
              title="查看当前 Worktree 代码改动"
            >
              Diff · {diff!.files.length}
            </button>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "0 9px", fontSize: 16 }}
            onClick={onToggleCollapse}
            title="缩起聊天框"
          >
            −
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "0 9px", fontSize: 16 }}
            onClick={onCloseColumn}
            title="从当前视图关闭（会话保留在侧边栏）"
          >
            ×
          </button>
        </div>
      </header>

      {approvals.length > 0 && (
        <div className="chat-approval-wrap">
          {approvals.map((ap) => (
            <div key={ap.id} className="approval-sheet">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="status-dot dot-heat" />
                  <strong style={{ fontSize: 14.5 }}>{ap.title}</strong>
                </div>
              </div>
              <pre>{ap.detail}</pre>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {ap.kind === "surface_handoff" ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onResolveApproval(ap.id, "approve")}
                  >
                    操作完成 — 交还 Agent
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
          ))}
        </div>
      )}

      <div
        className="chat-scroll"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
      >
        <div className="chat-stream">
          {blocks.length === 0 && (
            <div className="chat-empty">
              <h2 className="chat-empty-title">{thread.title}</h2>
              <p className="chat-empty-sub">
                {thread.kind === "personal"
                  ? "你的常驻个人 Agent，可随时点击右上角 Web 或软件协同处理日常任务。"
                  : thread.cwd}
              </p>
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
                <details key={b.key} className="thinking-disclosure">
                  <summary>思考过程</summary>
                  <div style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>{b.text}</div>
                </details>
              );
            }
            if (b.kind === "tool") {
              return (
                <div key={b.key} className="tool-panel">
                  <div className="tool-panel-head">
                    <span>{b.name}</span>
                    <span
                      style={{
                        fontSize: 12,
                        color:
                          b.status === "ok"
                            ? "var(--live)"
                            : b.status === "failed"
                              ? "var(--danger)"
                              : "var(--accent)",
                      }}
                    >
                      {b.status === "running" ? "运行中" : b.status === "ok" ? "完成" : "失败"}
                    </span>
                  </div>
                  {b.inputSummary && <pre className="tool-panel-body">{b.inputSummary}</pre>}
                  {b.outputSummary && <pre className="tool-panel-body">{b.outputSummary}</pre>}
                </div>
              );
            }
            return (
              <div
                key={b.key}
                style={{
                  fontSize: 13.5,
                  color: b.level === "error" ? "var(--danger)" : "var(--text-3)",
                  padding: "6px 12px",
                  borderRadius: "var(--r-thumb)",
                  background: b.level === "error" ? "var(--danger-bg)" : "transparent",
                  whiteSpace: "pre-wrap",
                }}
              >
                {b.text}
              </div>
            );
          })}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* State 2: Floating Apple Liquid Glass Popovers inside this owning AI chat column */}
      {popoverSurfaces.length > 0 && (
        <div className="glass-popover-stack">
          {popoverSurfaces.map((s) => (
            <GlassSurfacePopover
              key={s.bindingId}
              binding={s}
              frame={framesByBinding[s.bindingId] ?? null}
              terminalText={terminalByBinding[s.bindingId] ?? ""}
              onExpand={() => onSetSurfaceState(s.bindingId, "expanded")}
              onHide={() => onSetSurfaceState(s.bindingId, "hidden")}
              onSubscribe={onSubscribeSurface}
              onUnsubscribe={onUnsubscribeSurface}
              onPointer={onSurfacePointer}
              onKey={onSurfaceKey}
              onTerminalInput={onSurfaceTerminalInput}
              onAction={onSurfaceAction}
            />
          ))}
        </div>
      )}

      {/* Floating solid-white Apple composer: strictly Model + Effort + Send */}
      <div className="composer-wrap">
        <div className="composer-panel">
          <textarea
            className="composer-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="输入消息... (⌘↵ 发送)"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submitPrompt();
              }
            }}
          />

          {turnModel === "__custom__" && (
            <input
              className="apple-input"
              style={{ height: 36 }}
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="输入自定义模型 ID..."
            />
          )}

          <div className="composer-footer">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <select
                className="composer-select"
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
                className="composer-select"
                value={turnEffort}
                onChange={(e) => setTurnEffort(e.target.value as EffortLevel)}
                title="Effort"
              >
                {efforts.map((ef) => (
                  <option key={ef} value={ef}>
                    {ef}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {thread.status === "running" && (
                <button type="button" className="btn btn-sm" onClick={onInterrupt}>
                  停止
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!prompt.trim() || sending}
                onClick={submitPrompt}
              >
                发送
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
