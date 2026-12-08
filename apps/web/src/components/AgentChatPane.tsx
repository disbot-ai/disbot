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
import { AgentAvatar, threadAvatarTone } from "./AgentAvatar.js";
import {
  AlertIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  EffortSelect,
  HarnessBrandIcon,
  ModelSelect,
  SparkleThinIcon,
  StopSquareIcon,
  WrenchIcon,
} from "./Icons.js";
import { IntentSurfacePopover, type SurfaceViewState } from "./SurfaceViewport.js";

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
  onFullscreenSurface: (bindingId: string) => void;
  onHideSurface: (bindingId: string) => void;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
  onManageProviderAuth?: (provider: ProviderId) => void;
}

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
  onFullscreenSurface,
  onHideSurface,
  onSubscribeSurface,
  onUnsubscribeSurface,
  onSurfacePointer,
  onSurfaceKey,
  onSurfaceTerminalInput,
  onSurfaceAction,
  onManageProviderAuth,
}: AgentChatPaneProps) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customModel, setCustomModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [zOrder, setZOrder] = useState<string[]>([]);
  const paneRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const bringToFront = (bindingId: string) => {
    setZOrder((prev) => [...prev.filter((id) => id !== bindingId), bindingId]);
  };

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
    <div
      ref={paneRef}
      style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative" }}
    >
      {approvals.length > 0 && (
        <div className="chat-approval-wrap">
          {approvals.map((ap) => (
            <div key={ap.id} className="approval-banner">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="agent-avatar agent-avatar-sm tone-attention" aria-hidden="true">
                  <AlertIcon size={14} />
                </span>
                <strong style={{ fontSize: 15 }}>{ap.title}</strong>
              </div>
              <pre>{ap.detail}</pre>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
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
              <AgentAvatar
                provider={thread.provider}
                isPersonal={thread.kind === "personal"}
                tone={threadAvatarTone(thread)}
                size="lg"
              />
              <h2 className="chat-empty-title">{thread.title}</h2>
              <p className="chat-empty-sub">
                {thread.kind === "personal"
                  ? `${HARNESS_LABEL[thread.provider]} · 常驻个人 Agent`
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
                  <summary>
                    <SparkleThinIcon size={13} />
                    <span>思考过程</span>
                    <ChevronRightIcon size={13} />
                  </summary>
                  <div
                    style={{
                      whiteSpace: "pre-wrap",
                      marginTop: 6,
                      color: "var(--text-2)",
                      fontSize: 13,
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
                        className={`agent-avatar agent-avatar-sm ${
                          b.status === "ok"
                            ? "tone-completed"
                            : b.status === "failed"
                              ? "tone-failed"
                              : "tone-active"
                        }`}
                        style={{ width: 20, height: 20, borderRadius: 6 }}
                        aria-hidden="true"
                      >
                        <WrenchIcon size={12} />
                      </span>
                      <strong>{b.name}</strong>
                      {b.inputSummary && (
                        <span className="tool-line-preview">{firstLine(b.inputSummary)}</span>
                      )}
                    </span>
                    <span
                      style={{
                        fontFamily: "var(--mono)",
                        fontSize: 13,
                        flexShrink: 0,
                        color:
                          b.status === "ok"
                            ? "var(--text-3)"
                            : b.status === "failed"
                              ? "var(--danger)"
                              : "var(--primary)",
                      }}
                    >
                      {b.status === "running" ? "running" : b.status === "ok" ? "ok" : "error"}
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
                  fontSize: 13,
                  color: b.level === "error" ? "var(--danger)" : "var(--text-3)",
                  padding: "6px 10px",
                  borderRadius: "var(--r-sm)",
                  background: b.level === "error" ? "var(--danger-bg)" : "transparent",
                  whiteSpace: "pre-wrap",
                }}
              >
                {b.text}
              </div>
            );
          })}

          {blocks.length > 0 && thread.status === "running" && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-3)" }}>
              <AgentAvatar
                provider={thread.provider}
                isPersonal={thread.kind === "personal"}
                tone="active"
                size="sm"
              />
              <span>执行中...</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* State 2: Freely Draggable & Resizable Floating Web / CUA Windows */}
      {popoverSurfaces.length > 0 && (
        <div className="float-layer">
          {popoverSurfaces.map((s, idx) => {
            const zIdx = zOrder.indexOf(s.bindingId);
            const zIndex = 20 + (zIdx === -1 ? idx : popoverSurfaces.length + zIdx + 1);
            return (
              <IntentSurfacePopover
                key={s.bindingId}
                binding={s}
                frame={framesByBinding[s.bindingId] ?? null}
                terminalText={terminalByBinding[s.bindingId] ?? ""}
                isAgentRunning={thread.status === "running"}
                onStopAgent={() => void onInterrupt()}
                containerRef={paneRef}
                stackIndex={idx}
                zIndex={zIndex}
                onBringToFront={() => bringToFront(s.bindingId)}
                onExpand={() => onExpandSurface(s.bindingId)}
                onFullscreen={() => onFullscreenSurface(s.bindingId)}
                onHide={() => onHideSurface(s.bindingId)}
                onSubscribe={onSubscribeSurface}
                onUnsubscribe={onUnsubscribeSurface}
                onPointer={onSurfacePointer}
                onKey={onSurfaceKey}
                onTerminalInput={onSurfaceTerminalInput}
                onAction={onSurfaceAction}
              />
            );
          })}
        </div>
      )}

      {/* Architectural Intent Composer */}
      <div className="composer-wrap">
        <div
          className="composer-panel"
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
            const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
            e.currentTarget.style.setProperty("--glass-mx", `${x.toFixed(1)}%`);
            e.currentTarget.style.setProperty("--glass-my", `${y.toFixed(1)}%`);
          }}
        >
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
            <div style={{ padding: "0 12px 8px" }}>
              <input
                className="intent-input"
                style={{ width: "100%" }}
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder="输入自定义模型 ID..."
              />
            </div>
          )}

          <div className="composer-footer">
            <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
              {providerInfo?.supportsBrowserLogin && onManageProviderAuth ? (
                <button
                  type="button"
                  className="composer-harness-badge"
                  style={{ cursor: "pointer" }}
                  onClick={() => onManageProviderAuth(thread.provider)}
                  title={
                    providerInfo.authStatus === "needs_login"
                      ? `点击登录 ${HARNESS_LABEL[thread.provider]}`
                      : `${HARNESS_LABEL[thread.provider]}${providerInfo.accountLabel ? ` · ${providerInfo.accountLabel}` : ""}（点击管理连接）`
                  }
                >
                  <HarnessBrandIcon provider={thread.provider} size={14} />
                  <span>{HARNESS_LABEL[thread.provider]}</span>
                  {providerInfo.authStatus === "needs_login" && (
                    <span className="select-uninstalled-tag">Login</span>
                  )}
                </button>
              ) : (
                <span className="composer-harness-badge" title={`当前执行引擎：${HARNESS_LABEL[thread.provider]}`}>
                  <HarnessBrandIcon provider={thread.provider} size={14} />
                  <span>{HARNESS_LABEL[thread.provider]}</span>
                </span>
              )}

              <span className="hub-vsep" aria-hidden="true" />

              <ModelSelect
                provider={thread.provider}
                models={threadModels}
                value={turnModel}
                onChange={setTurnModel}
                menuDirection="up"
              />

              <EffortSelect
                options={efforts}
                value={turnEffort}
                onChange={setTurnEffort}
                menuDirection="up"
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {thread.status === "running" && (
                <button
                  type="button"
                  className="composer-stop-btn"
                  onClick={onInterrupt}
                  title="停止生成"
                >
                  <StopSquareIcon size={12} />
                </button>
              )}
              <button
                type="button"
                className="composer-send-btn"
                disabled={!prompt.trim() || sending}
                onClick={submitPrompt}
                title="发送 (⌘↵)"
              >
                <ArrowUpIcon size={16} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
