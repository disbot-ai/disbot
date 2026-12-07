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
import { SurfaceAvatar } from "./AgentAvatar.js";

/**
 * 3-state Surface visibility model:
 *   expanded  -> Orca split tab right beside the owning AI chat pane
 *   popover   -> Floating crisp Intent popover inside the owning AI chat pane
 *   hidden    -> Completely hidden from canvas (re-summon via Web / 软件 chip in tab bar)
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
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => onAction(binding.bindingId, { type: "back" })}
            title="后退"
          >
            ←
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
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
            <span style={{ color: "var(--lime)" }}>$</span>
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="输入命令回车执行..."
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: "#9c9b95", height: 22, padding: "0 6px" }}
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
            <div style={{ textAlign: "center", color: "#9c9b95", padding: 18, fontSize: 12.5 }}>
              <div style={{ color: "#e6e5e0", fontWeight: 500, marginBottom: 4 }}>
                {binding.title}
              </div>
              <div style={{ fontSize: 12 }}>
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

interface IntentSurfacePopoverProps extends SurfaceLiveProps {
  onExpand: () => void;
  onHide: () => void;
}

/**
 * State 2: Floating Intent-styled popover inside its owning AI chat pane.
 * - `展开` -> State 1 (real Orca split tab beside the chat)
 * - `−`    -> State 3 (completely hidden from canvas; re-summon via Web / 软件 chip)
 */
export function IntentSurfacePopover({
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
}: IntentSurfacePopoverProps) {
  const needsHuman = binding.controlOwner === "human";
  const label = binding.kind === "browser" ? "Web" : binding.title;

  return (
    <div className="intent-popover">
      <div className="intent-popover-head">
        <div className="intent-popover-title" title={`${binding.title} · ${binding.hostLabel}`}>
          <SurfaceAvatar kind={binding.kind} tone={needsHuman ? "attention" : "active"} size="sm" />
          <span>{label}</span>
          {needsHuman && (
            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--attention)" }}>· 人工接管</span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {needsHuman ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ height: 22, padding: "0 8px", fontSize: 11.5 }}
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              交还
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 22, padding: "0 7px", fontSize: 11.5 }}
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
              className="icon-btn"
              style={{ width: 22, height: 22, fontSize: 12 }}
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              ↗
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 22, padding: "0 8px", fontSize: 11.5 }}
            onClick={onExpand}
            title="展开为分屏边栏"
          >
            展开
          </button>

          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22, fontSize: 15 }}
            onClick={onHide}
            title="缩起隐藏（再次点击顶栏 Web / 软件可重新呼出）"
          >
            −
          </button>
        </div>
      </div>

      <div className={`intent-popover-body ${binding.orientation === "portrait" ? "portrait" : ""}`}>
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
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          {existingBindings.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="section-caption">当前会话已连接</span>
              <div
                style={{
                  borderRadius: "var(--r-md)",
                  border: "1px solid var(--border)",
                  overflow: "hidden",
                }}
              >
                {existingBindings.map((b, i) => {
                  const st = surfaceStateByBinding[b.bindingId] ?? "popover";
                  return (
                    <div
                      key={b.bindingId}
                      style={{
                        padding: "8px 10px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        borderTop: i > 0 ? "1px solid var(--border-subtle)" : undefined,
                        background: "var(--bg)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <SurfaceAvatar kind={b.kind} tone="active" size="sm" />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text)" }}>
                            {b.title}
                          </div>
                          <div style={{ fontSize: 11, color: "var(--text-3)", fontFamily: "var(--mono)" }}>
                            {b.hostLabel}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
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
                            分屏
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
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

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="section-caption">类型</span>
            <div className="intent-seg" style={{ width: "100%" }}>
              {softwareAdapters.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`intent-seg-item ${selectedAdapter === a.id ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setSelectedAdapter(a.id)}
                >
                  {ADAPTER_SHORT_LABEL[a.id] ?? a.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="section-caption">目标</span>
            <select
              className="intent-select"
              style={{ width: "100%", maxWidth: "none", height: 32 }}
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
            <div style={{ fontSize: 12, color: "var(--attention)" }}>{activeAdapter.installHint}</div>
          )}

          {error && <div style={{ fontSize: 12, color: "var(--danger)" }}>{error}</div>}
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
