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
} from "@pilot/contracts";
import { OpticalPresenceDial } from "./OpticalPresenceDial.js";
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

function firstLine(text?: string): string {
  if (!text) return "";
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

interface AgentChatPaneProps {
  thread: Thread;
  events: StoredEvent[];
  approvals: ApprovalRequest[];
  providers: ProviderStatus[];
  framesByBinding: Record<string, SurfaceFrame>;
  terminalByBinding: Record<string, string>;
  surfaceStateByBinding: Record<string, SurfaceViewState>;
  onSendMessage: (
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel },
  ) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onExpandSurface: (bindingId: string) => void;
  onHideSurface: (bindingId: string) => void;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
}

/**
 * Component 3: Orca-inspired AI Chat Body inside a unified tab-group pane.
 * - No duplicated header (tab bar owns title, Web, 软件, Diff, split, collapse).
 * - Calm hairline thinking disclosure & 1-line collapsible tool rows.
 * - Floating Apple Liquid Glass popovers for State-2 Web/Software surfaces.
 * - Clean solid-white composer with Model, Effort, and circular Apple ↑ send button.
 */
export function AgentChatPane({
  thread,
  events,
  approvals,
  providers,
  framesByBinding,
  terminalByBinding,
  surfaceStateByBinding,
  onSendMessage,
  onInterrupt,
  onResolveApproval,
  onExpandSurface,
  onHideSurface,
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
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [blocks.length, approvals.length]);

  const threadModels = providerInfo?.models ?? [];
  const selectedModelObj = threadModels.find((m) => m.id === turnModel);
  const efforts = (selectedModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"]).filter(
    (e) => e !== "none",
  );

  const popoverSurfaces = thread.surfaces.filter(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") === "popover",
  );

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
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative" }}>
      {approvals.length > 0 && (
        <div className="chat-approval-wrap">
          {approvals.map((ap) => (
            <div key={ap.id} className="approval-sheet">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="status-dot dot-heat" />
                <strong style={{ fontSize: 14.5 }}>{ap.title}</strong>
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

      <div className="chat-scroll">
        <div className="chat-stream">
          {blocks.length === 0 && (
            <div className="chat-empty">
              <OpticalPresenceDial running={thread.status === "running"} size={66} />
              <h2 className="chat-empty-title">{thread.title}</h2>
              <p className="chat-empty-sub">
                {thread.kind === "personal"
                  ? `常驻个人 Agent · ${HARNESS_LABEL[thread.provider]}，可随时通过顶栏 Web / 软件协同。`
                  : `${HARNESS_LABEL[thread.provider]}${thread.branch ? ` · ${thread.branch}` : ""} · ${thread.cwd}`}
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
                <details key={b.key} className="thinking-line">
                  <summary>思考过程 ▸</summary>
                  <div
                    style={{
                      whiteSpace: "pre-wrap",
                      marginTop: 8,
                      color: "var(--text-2)",
                      fontSize: 13.5,
                      lineHeight: 1.7,
                    }}
                  >
                    {b.text}
                  </div>
                </details>
              );
            }
            if (b.kind === "tool") {
              return (
                <details key={b.key} className="tool-line">
                  <summary>
                    <span className="tool-line-left">
                      <span
                        className={`status-dot ${
                          b.status === "ok"
                            ? "dot-live"
                            : b.status === "failed"
                              ? "dot-heat"
                              : "dot-accent"
                        }`}
                      />
                      <strong>{b.name}</strong>
                      {b.inputSummary && (
                        <span className="tool-line-preview">{firstLine(b.inputSummary)}</span>
                      )}
                    </span>
                    <span
                      style={{
                        fontSize: 12,
                        flexShrink: 0,
                        color:
                          b.status === "ok"
                            ? "var(--text-3)"
                            : b.status === "failed"
                              ? "var(--danger)"
                              : "var(--accent)",
                      }}
                    >
                      {b.status === "running" ? "运行中" : b.status === "ok" ? "完成" : "失败"}
                    </span>
                  </summary>
                  {b.inputSummary && <pre className="tool-panel-body">{b.inputSummary}</pre>}
                  {b.outputSummary && <pre className="tool-panel-body">{b.outputSummary}</pre>}
                </details>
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

          {blocks.length > 0 && thread.status === "running" && (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
                fontSize: 13.5,
                color: "var(--text-3)",
                paddingTop: 4,
              }}
            >
              <div style={{ width: 26, height: 26, flexShrink: 0 }}>
                <OpticalPresenceDial running size={26} />
              </div>
              <span>思考与执行中...</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* State 2: Floating Apple Liquid Glass Popovers inside this AI chat pane */}
      {popoverSurfaces.length > 0 && (
        <div className="glass-popover-stack">
          {popoverSurfaces.map((s) => (
            <GlassSurfacePopover
              key={s.bindingId}
              binding={s}
              frame={framesByBinding[s.bindingId] ?? null}
              terminalText={terminalByBinding[s.bindingId] ?? ""}
              onExpand={() => onExpandSurface(s.bindingId)}
              onHide={() => onHideSurface(s.bindingId)}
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

      {/* Orca-clean floating solid-white composer: Model · Effort · Circular ↑ Send */}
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
                <button
                  type="button"
                  className="composer-stop-circle"
                  onClick={onInterrupt}
                  title="停止生成"
                >
                  ■
                </button>
              )}
              <button
                type="button"
                className="composer-send-circle"
                disabled={!prompt.trim() || sending}
                onClick={submitPrompt}
                title="发送 (⌘↵)"
              >
                ↑
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
