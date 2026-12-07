import { useEffect, useRef, useState } from "react";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceTarget,
} from "@pilot/contracts";
import { api } from "../api.js";

/**
 * 3-state Surface visibility model:
 *   expanded  -> Dedicated side-by-side Web 栏 / 软件栏 column
 *   popover   -> Floating Apple Liquid Glass mini-window inside the owning AI chat column
 *   hidden    -> Completely hidden from the canvas (re-summon via Web / 软件 pill in chat header)
 */
export type SurfaceViewState = "expanded" | "popover" | "hidden";

function stripAnsi(raw: string): string {
  return raw
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\r/g, "")
    .replace(/^\n+/, "");
}

interface SurfaceLiveProps {
  binding: SurfaceBinding;
  frame: SurfaceFrame | null;
  terminalText: string;
  compact?: boolean;
  onSubscribe: (bindingId: string) => void;
  onUnsubscribe: (bindingId: string) => void;
  onPointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onTerminalInput: (bindingId: string, data: string) => void;
  onAction: (bindingId: string, action: SurfaceDeviceAction) => void;
}

/**
 * Shared live Surface viewport used by BOTH State 1 (Expanded Web 栏 / 软件栏)
 * and State 2 (Floating Apple Liquid Glass Popover inside an AI Chat Column).
 */
export function SurfaceLiveBody({
  binding,
  frame,
  terminalText,
  compact = false,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: SurfaceLiveProps) {
  const [urlInput, setUrlInput] = useState(binding.currentUrl ?? "");
  const [cmdInput, setCmdInput] = useState("");
  const termRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setUrlInput(binding.currentUrl ?? "");
  }, [binding.currentUrl]);

  useEffect(() => {
    onSubscribe(binding.bindingId);
    return () => onUnsubscribe(binding.bindingId);
  }, [binding.bindingId, onSubscribe, onUnsubscribe]);

  useEffect(() => {
    if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight;
  }, [terminalText]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yNorm = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onPointer(binding.bindingId, {
      type: binding.kind === "phone" ? "tap" : "click",
      xNorm,
      yNorm,
      button: "left",
    });
    e.currentTarget.focus();
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yNorm = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onPointer(binding.bindingId, {
      type: "scroll",
      xNorm,
      yNorm,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onKey(binding.bindingId, { type: "text", text: e.key });
    } else if (
      ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
    ) {
      e.preventDefault();
      onKey(binding.bindingId, { type: "press", key: e.key });
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {binding.kind === "browser" && (
        <div className="surf-nav">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "0 8px", minHeight: 28 }}
            onClick={() => onAction(binding.bindingId, { type: "back" })}
            title="后退"
          >
            ←
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "0 8px", minHeight: 28 }}
            onClick={() => onAction(binding.bindingId, { type: "reload" })}
            title="刷新"
          >
            ↻
          </button>
          <form
            style={{ display: "flex", flex: 1 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!urlInput.trim()) return;
              const target = /^https?:\/\//i.test(urlInput.trim())
                ? urlInput.trim()
                : `https://${urlInput.trim()}`;
              onAction(binding.bindingId, { type: "navigate", url: target });
            }}
          >
            <input
              className="surf-url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="输入网址回车跳转..."
            />
          </form>
        </div>
      )}

      {binding.renderMode === "terminal" ? (
        <div className="surf-term">
          <pre ref={termRef} className="surf-term-log">
            {stripAnsi(terminalText) || `已连接 ${binding.title} (${binding.hostLabel})...\n`}
          </pre>
          <form
            className="surf-term-in"
            onSubmit={(e) => {
              e.preventDefault();
              onTerminalInput(binding.bindingId, cmdInput + "\r");
              setCmdInput("");
            }}
          >
            <span style={{ color: "var(--accent)" }}>$</span>
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="输入命令回车执行..."
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: "#aeaeb2", minHeight: 26, padding: "0 8px" }}
              onClick={() => onTerminalInput(binding.bindingId, "\x03")}
            >
              ^C
            </button>
          </form>
        </div>
      ) : (
        <div className="surf-canvas-stage">
          {frame ? (
            <div
              tabIndex={0}
              className={`surf-frame ${binding.orientation === "portrait" ? "portrait" : ""}`}
              style={compact && binding.orientation === "portrait" ? { maxWidth: 168 } : undefined}
              onClick={handleClick}
              onWheel={handleWheel}
              onKeyDown={handleKeyDown}
              title="点击交互、滚轮滚动、聚焦后可直接键入"
            >
              <img
                src={`data:${frame.mimeType};base64,${frame.dataBase64}`}
                alt={binding.title}
              />
            </div>
          ) : (
            <div style={{ textAlign: "center", color: "#aeaeb2", padding: 20, fontSize: 13 }}>
              <div style={{ color: "#f5f5f7", fontWeight: 500, marginBottom: 6 }}>
                {binding.title}
              </div>
              <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                {binding.kind === "browser"
                  ? "正在连接已登录浏览器画面..."
                  : binding.kind === "phone"
                    ? "手机 Surface 槽位已就绪"
                    : binding.location === "remote"
                      ? "远程桌面 Surface 槽位已就绪"
                      : "正在获取软件实时画面..."}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface GlassSurfacePopoverProps extends SurfaceLiveProps {
  onExpand: () => void;
  onHide: () => void;
}

/**
 * State 2: Floating Apple Liquid Glass popover inside the owning AI chat column.
 * - Click `展开` -> State 1 (full side-by-side Web 栏 / 软件栏)
 * - Click `−` (`缩起`) -> State 3 (hidden — disappears completely from the canvas!)
 */
export function GlassSurfacePopover({
  binding,
  frame,
  terminalText,
  onExpand,
  onHide,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: GlassSurfacePopoverProps) {
  const needsHuman = binding.controlOwner === "human";
  const label = binding.kind === "browser" ? "Web" : binding.title;

  return (
    <div className="glass-popover">
      <div className="glass-popover-head">
        <div className="glass-popover-title" title={`${binding.title} · ${binding.hostLabel}`}>
          <span className={`status-dot ${needsHuman ? "dot-heat" : "dot-live"}`} />
          <span>{label}</span>
          {needsHuman && (
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--heat)" }}>· 人工接管</span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {needsHuman ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              交还
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minHeight: 28, padding: "0 9px", fontSize: 12 }}
              onClick={() =>
                onAction(binding.bindingId, {
                  type: "handoff_to_human",
                  reason: "用户在弹窗内主动接管",
                })
              }
            >
              接管
            </button>
          )}

          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              ↗
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
            onClick={onExpand}
            title="展开为完整边栏"
          >
            展开
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ minHeight: 28, padding: "0 8px", fontSize: 15 }}
            onClick={onHide}
            title="缩起隐藏（再次点击顶栏 Web / 软件可重新呼出）"
          >
            −
          </button>
        </div>
      </div>

      <div className={`glass-popover-body ${binding.orientation === "portrait" ? "portrait" : ""}`}>
        <SurfaceLiveBody
          binding={binding}
          frame={frame}
          terminalText={terminalText}
          compact
          onSubscribe={onSubscribe}
          onUnsubscribe={onUnsubscribe}
          onPointer={onPointer}
          onKey={onKey}
          onTerminalInput={onTerminalInput}
          onAction={onAction}
        />
      </div>
    </div>
  );
}

interface ExpandedSurfaceColumnProps extends SurfaceLiveProps {
  threadTitle: string;
  onShrinkToPopover: () => void;
  onHide: () => void;
  onDetach: (bindingId: string) => Promise<void>;
}

/**
 * State 1: Full side-by-side Web 栏 / 软件栏 column sitting beside its owning AI chat column.
 * - Click `缩成弹窗` -> State 2 (GlassSurfacePopover inside chat column)
 * - Click `收起` -> State 3 (hidden from canvas)
 */
export function ExpandedSurfaceColumn({
  binding,
  threadTitle,
  frame,
  terminalText,
  onShrinkToPopover,
  onHide,
  onDetach,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: ExpandedSurfaceColumnProps) {
  const needsHuman = binding.controlOwner === "human";
  const barTitle = binding.kind === "browser" ? "Web 栏" : binding.title;

  return (
    <section className="expanded-bar-column">
      <header className="glass-nav scrolled">
        <div className="chat-title-group">
          <span className={`status-dot ${needsHuman ? "dot-heat" : "dot-live"}`} />
          <span className="chat-title">{barTitle}</span>
          <span className="chat-subtitle">
            {threadTitle} · {binding.hostLabel}
          </span>
        </div>

        <div className="chat-actions">
          {needsHuman ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              交还 Agent
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onAction(binding.bindingId, {
                  type: "handoff_to_human",
                  reason: "用户在展开栏内接管操作",
                })
              }
            >
              接管
            </button>
          )}

          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              ↗ 原生
            </button>
          )}

          <button type="button" className="btn btn-sm" onClick={onShrinkToPopover}>
            缩成弹窗
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onHide}
            title="隐藏此栏"
          >
            收起
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ color: "var(--text-3)" }}
            onClick={() => onDetach(binding.bindingId)}
            title="彻底断开此连接"
          >
            ×
          </button>
        </div>
      </header>

      <SurfaceLiveBody
        binding={binding}
        frame={frame}
        terminalText={terminalText}
        onSubscribe={onSubscribe}
        onUnsubscribe={onUnsubscribe}
        onPointer={onPointer}
        onKey={onKey}
        onTerminalInput={onTerminalInput}
        onAction={onAction}
      />
    </section>
  );
}

const ADAPTER_SHORT_LABEL: Record<string, string> = {
  "cua-desktop": "桌面 App",
  "cli-terminal": "终端 / SSH",
  "remote-desktop": "远程桌面",
  "phone-device": "手机",
};

interface SoftwareAttachModalProps {
  threadId: string;
  cwd: string;
  adapters: SurfaceAdapterInfo[];
  existingBindings: SurfaceBinding[];
  surfaceStateByBinding: Record<string, SurfaceViewState>;
  onChangeState: (bindingId: string, state: SurfaceViewState) => void;
  onDetach: (bindingId: string) => Promise<void>;
  onAttached: (binding: SurfaceBinding) => void;
  onClose: () => void;
}

/**
 * Clean Apple Liquid Glass Sheet for attaching or managing non-browser Software surfaces
 * (Desktop Apps, Local & Remote SSH Terminals, Remote Desktop, Phone).
 */
export function SoftwareAttachModal({
  threadId,
  cwd,
  adapters,
  existingBindings,
  surfaceStateByBinding,
  onChangeState,
  onDetach,
  onAttached,
  onClose,
}: SoftwareAttachModalProps) {
  const softwareAdapters = adapters.filter((a) => a.kind !== "browser");
  const [selectedAdapter, setSelectedAdapter] = useState(
    softwareAdapters[0]?.id ?? "cli-terminal",
  );
  const [targets, setTargets] = useState<SurfaceTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedAdapter) return;
    let active = true;
    api
      .listSurfaceTargets(selectedAdapter, cwd)
      .then((res) => {
        if (!active) return;
        setTargets(res.targets);
        setSelectedTarget(res.targets[0]?.targetId ?? "");
      })
      .catch(() => {
        if (active) setTargets([]);
      });
    return () => {
      active = false;
    };
  }, [selectedAdapter, cwd]);

  const activeAdapter = softwareAdapters.find((a) => a.id === selectedAdapter);

  const handleAttach = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { binding } = await api.attachSurface(threadId, {
        adapterId: selectedAdapter,
        targetId: selectedTarget,
        policy: "approve_actions",
      });
      onAttached(binding);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-scrim" onClick={onClose}>
      <form className="modal-sheet" onClick={(e) => e.stopPropagation()} onSubmit={handleAttach}>
        <div className="modal-head">
          <span className="modal-title">软件栏</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          {existingBindings.length > 0 && (
            <div>
              <div className="section-caption" style={{ paddingLeft: 0 }}>
                当前会话已连接
              </div>
              <div className="unified-panel">
                {existingBindings.map((b) => {
                  const st = surfaceStateByBinding[b.bindingId] ?? "popover";
                  return (
                    <div
                      key={b.bindingId}
                      className="panel-row"
                      style={{ cursor: "default", padding: "10px 14px" }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>
                          {b.title}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-3)" }}>{b.hostLabel}</div>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                        {st !== "popover" && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              onChangeState(b.bindingId, "popover");
                              onClose();
                            }}
                          >
                            弹窗
                          </button>
                        )}
                        {st !== "expanded" && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              onChangeState(b.bindingId, "expanded");
                              onClose();
                            }}
                          >
                            展开
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: "var(--danger)" }}
                          onClick={() => onDetach(b.bindingId)}
                        >
                          断开
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <div className="section-caption" style={{ paddingLeft: 0 }}>
              选择类型
            </div>
            <div className="segmented" style={{ width: "100%" }}>
              {softwareAdapters.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`seg-item ${selectedAdapter === a.id ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setSelectedAdapter(a.id)}
                >
                  {ADAPTER_SHORT_LABEL[a.id] ?? a.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="section-caption" style={{ paddingLeft: 0 }}>
              目标
            </div>
            <select
              className="apple-select"
              style={{ width: "100%", maxWidth: "none" }}
              value={selectedTarget}
              onChange={(e) => setSelectedTarget(e.target.value)}
            >
              {targets.map((t) => (
                <option key={t.targetId} value={t.targetId}>
                  {t.title} — {t.hostLabel}
                </option>
              ))}
            </select>
          </div>

          {activeAdapter && !activeAdapter.installed && (
            <div style={{ fontSize: 13, color: "var(--heat)" }}>{activeAdapter.installHint}</div>
          )}

          {error && <div style={{ fontSize: 13, color: "var(--danger)" }}>{error}</div>}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={loading || !selectedTarget}
          >
            {loading ? "连接中..." : "以弹窗打开"}
          </button>
        </div>
      </form>
    </div>
  );
}
