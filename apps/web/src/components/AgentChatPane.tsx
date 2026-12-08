import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { MarkdownContent } from "./MarkdownContent.js";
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

function safeSliceEnd(text: string, idx: number): number {
  if (idx <= 0) return 0;
  if (idx >= text.length) return text.length;
  let end = idx;
  const code = text.charCodeAt(end - 1);
  // Avoid splitting a UTF-16 surrogate pair (emoji / CJK ext)
  if (code >= 0xd800 && code <= 0xdbff && end < text.length) {
    end += 1;
  }
  // Avoid landing between paired Markdown delimiters (** or ~~ or ```) for 1 frame
  if (
    end < text.length &&
    ((text[end - 1] === "*" && text[end] === "*") ||
      (text[end - 1] === "~" && text[end] === "~") ||
      (text[end - 1] === "`" && text[end] === "`"))
  ) {
    end += 1;
  }
  return end;
}

/**
 * 60Hz / 120Hz ProMotion adaptive fluid text streamer.
 * Smooths bursty upstream chunks (e.g. 20–50 chars every ~110ms from ACP/LLM APIs)
 * into continuous frame-paced Markdown rendering without ever replaying settled history.
 */
const SmoothStreamText = memo(function SmoothStreamText({
  text,
  isStreaming,
  markdown = true,
  showCaret = true,
  onTick,
}: {
  text: string;
  isStreaming: boolean;
  markdown?: boolean;
  showCaret?: boolean;
  onTick?: () => void;
}) {
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  // Never replay long historical messages on thread switch; smoothly glide new streaming messages
  const initialLen =
    reducedMotion || !isStreaming || text.length > 96 ? text.length : 0;

  const [shownLen, setShownLen] = useState(initialLen);
  const shownFloatRef = useRef(initialLen);
  const targetRef = useRef(text);
  const streamingRef = useRef(isStreaming);
  const onTickRef = useRef(onTick);
  const rafRef = useRef<number | null>(null);

  targetRef.current = text;
  streamingRef.current = isStreaming;
  onTickRef.current = onTick;

  useEffect(() => {
    if (reducedMotion) {
      shownFloatRef.current = text.length;
      setShownLen(text.length);
      return;
    }

    if (text.length < shownFloatRef.current) {
      shownFloatRef.current = text.length;
      setShownLen(text.length);
      return;
    }

    if (shownFloatRef.current >= text.length) {
      return;
    }

    if (rafRef.current !== null) return;

    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(40, Math.max(4, now - lastTime));
      lastTime = now;

      const target = targetRef.current;
      const remaining = target.length - shownFloatRef.current;

      if (remaining <= 0.05) {
        shownFloatRef.current = target.length;
        setShownLen(target.length);
        onTickRef.current?.();
        rafRef.current = null;
        return;
      }

      const active = streamingRef.current;
      // Adaptive velocity: glides smoothly across ~110ms chunk gaps without stalling or lagging
      const charsPerSec = active
        ? Math.max(52, Math.min(960, 36 + remaining * 7.6))
        : Math.max(220, Math.min(1800, remaining * 16));

      const advance = Math.max(1, (charsPerSec * dt) / 1000);
      const nextFloat = Math.min(target.length, shownFloatRef.current + advance);
      const nextInt = safeSliceEnd(target, Math.floor(nextFloat));
      shownFloatRef.current = Math.max(nextFloat, nextInt);

      setShownLen((prev) => (prev === nextInt ? prev : nextInt));
      onTickRef.current?.();

      if (nextInt < target.length) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  }, [text, isStreaming, reducedMotion]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const visible = shownLen >= text.length ? text : text.slice(0, shownLen);
  const activelyFlowing = isStreaming || shownLen < text.length;

  if (markdown) {
    return (
      <MarkdownContent
        text={visible}
        isStreaming={activelyFlowing}
        showCaret={showCaret && isStreaming}
      />
    );
  }

  if (!activelyFlowing || visible.length === 0) {
    return (
      <>
        {visible}
        {isStreaming && showCaret && <span className="stream-caret" aria-hidden="true" />}
      </>
    );
  }

  const tipChars = Math.min(6, visible.length);
  const splitIdx = safeSliceEnd(visible, Math.max(0, visible.length - tipChars));
  const settled = visible.slice(0, splitIdx);
  const tip = visible.slice(splitIdx);

  return (
    <>
      {settled}
      <span className="stream-tip-ink">{tip}</span>
      {isStreaming && showCaret && <span className="stream-caret" aria-hidden="true" />}
    </>
  );
});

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
  const [optimisticUsers, setOptimisticUsers] = useState<
    Array<{ key: string; text: string; expectedUserIndex: number }>
  >([]);
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customModel, setCustomModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [zOrder, setZOrder] = useState<string[]>([]);
  const paneRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const bringToFront = (bindingId: string) => {
    setZOrder((prev) => [...prev.filter((id) => id !== bindingId), bindingId]);
  };

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom < 96;
  }, []);

  const scrollToBottomIfSticky = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const providerInfo = providers.find((p) => p.id === thread.provider);
  const blocks = useMemo(() => foldEvents(events), [events]);
  const confirmedUserCount = useMemo(
    () => blocks.reduce((acc, b) => acc + (b.kind === "user" ? 1 : 0), 0),
    [blocks],
  );
  const visibleOptimistic = useMemo(
    () => optimisticUsers.filter((m) => m.expectedUserIndex >= confirmedUserCount),
    [optimisticUsers, confirmedUserCount],
  );

  useEffect(() => {
    setOptimisticUsers([]);
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread.id]);

  useEffect(() => {
    if (optimisticUsers.length === 0) return;
    if (optimisticUsers.some((m) => m.expectedUserIndex < confirmedUserCount)) {
      setOptimisticUsers((prev) =>
        prev.filter((m) => m.expectedUserIndex >= confirmedUserCount),
      );
    }
  }, [confirmedUserCount, optimisticUsers]);

  useEffect(() => {
    const def = thread.model ?? providerInfo?.defaultModel ?? providerInfo?.models[0]?.id ?? "default";
    setTurnModel(def);
    const m = providerInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setTurnEffort(m.defaultEffort);
  }, [thread.id, thread.provider, thread.model, providerInfo]);

  useEffect(() => {
    scrollToBottomIfSticky();
  }, [blocks.length, visibleOptimistic.length, approvals.length, scrollToBottomIfSticky]);

  const threadModels = providerInfo?.models ?? [];
  const selectedModelObj = threadModels.find((m) => m.id === turnModel);
  const efforts = (selectedModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"]).filter(
    (e) => e !== "none",
  );

  const popoverSurfaces = thread.surfaces.filter(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "hidden") === "popover",
  );

  const submitPrompt = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    const optKey = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const expectedUserIndex = confirmedUserCount + visibleOptimistic.length;

    // 0ms Optimistic UI paint: show user bubble + alive status immediately before daemon round-trip
    stickToBottomRef.current = true;
    setPrompt("");
    setOptimisticUsers((prev) => [
      ...prev.filter((m) => m.expectedUserIndex >= confirmedUserCount),
      { key: optKey, text, expectedUserIndex },
    ]);
    window.requestAnimationFrame(() => {
      scrollToBottomIfSticky();
    });

    setSending(true);
    try {
      const m = turnModel === "__custom__" ? customModel.trim() || undefined : turnModel;
      await onSendMessage(text, { model: m, effort: turnEffort });
    } catch {
      setOptimisticUsers((prev) => prev.filter((m) => m.key !== optKey));
    } finally {
      setSending(false);
    }
  };

  const hasOptimisticPending = visibleOptimistic.length > 0;
  const effectiveRunning = thread.status === "running" || hasOptimisticPending;
  const lastBlock = blocks[blocks.length - 1];
  const isActivelyStreamingAssistant =
    thread.status === "running" && !hasOptimisticPending && lastBlock?.kind === "assistant";
  const runningLabel = hasOptimisticPending
    ? "思考与连接中..."
    : lastBlock?.kind === "thinking"
      ? "深度思考中..."
      : lastBlock?.kind === "tool" && lastBlock.status === "running"
        ? `执行工具 · ${lastBlock.name}...`
        : "思考与连接中...";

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

      <div ref={scrollRef} className="chat-scroll" onScroll={handleScroll}>
        <div className="chat-stream">
          {blocks.length === 0 && visibleOptimistic.length === 0 && (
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

          {blocks.map((b, idx) => {
            const isTail = idx === blocks.length - 1;
            const isBlockStreaming = thread.status === "running" && isTail;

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
                  <SmoothStreamText
                    text={b.text}
                    isStreaming={isBlockStreaming}
                    markdown
                    showCaret
                    onTick={scrollToBottomIfSticky}
                  />
                </div>
              );
            }
            if (b.kind === "thinking") {
              return (
                <details key={b.key} className="thinking-line">
                  <summary>
                    <SparkleThinIcon size={13} />
                    <span>{isBlockStreaming ? "正在思考" : "思考过程"}</span>
                    {b.text && (
                      <span className="thinking-preview">{firstLine(b.text)}</span>
                    )}
                    <ChevronRightIcon size={13} />
                  </summary>
                  <div className="thinking-body">
                    <SmoothStreamText
                      text={b.text}
                      isStreaming={isBlockStreaming}
                      markdown
                      showCaret={false}
                      onTick={scrollToBottomIfSticky}
                    />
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

          {visibleOptimistic.map((m) => (
            <div key={m.key} className="msg-user msg-enter">
              {m.text}
            </div>
          ))}

          {(blocks.length > 0 || visibleOptimistic.length > 0) &&
            effectiveRunning &&
            !isActivelyStreamingAssistant && (
              <div className="stream-status-row">
                <AgentAvatar
                  provider={thread.provider}
                  isPersonal={thread.kind === "personal"}
                  tone="active"
                  size="sm"
                />
                <span className="stream-status-text">{runningLabel}</span>
              </div>
            )}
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
