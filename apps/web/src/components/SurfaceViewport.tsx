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
 *   popover   -> Freely draggable & resizable floating Web / CUA window inside the owning AI chat pane
 *   hidden    -> Completely hidden from canvas (re-summon via Web / CUA chip or sidebar)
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
            style={{ width: 26, height: 26 }}
            onClick={() => onAction(binding.bindingId, { type: "back" })}
            title="后退"
          >
            ←
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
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
              style={{ color: "#9c9b95", height: 24, padding: "0 7px" }}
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
            <div style={{ textAlign: "center", color: "#9c9b95", padding: 18, fontSize: 13 }}>
              <div style={{ color: "#e6e5e0", fontWeight: 500, marginBottom: 6 }}>
                {binding.title}
              </div>
              <div style={{ fontSize: 12.5 }}>
                {binding.kind === "browser"
                  ? "正在连接已登录浏览器画面..."
                  : binding.kind === "phone"
                    ? "手机 Surface 槽位已就绪"
                    : binding.location === "remote"
                      ? "远程桌面 Surface 槽位已就绪"
                      : "正在获取 CUA 桌面软件实时画面..."}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface FloatingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface IntentSurfacePopoverProps extends SurfaceLiveProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  stackIndex: number;
  zIndex: number;
  onBringToFront: () => void;
  onExpand: () => void;
  onHide: () => void;
}

/**
 * State 2: Freely Draggable & Resizable Floating Web / CUA Window inside its owning AI chat pane.
 * - Drag by title bar anywhere inside the chat pane (clamped safely inside pane bounds)
 * - Resize freely from bottom-right corner handle
 * - Click `展开` -> State 1 (real Orca split pane)
 * - Click `−` -> State 3 (completely hidden; re-summon via Web / CUA chip or sidebar)
 */
export function IntentSurfacePopover({
  binding,
  frame,
  terminalText,
  containerRef,
  stackIndex,
  zIndex,
  onBringToFront,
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

  const [box, setBox] = useState<FloatingBox | null>(null);
  const [interacting, setInteracting] = useState(false);

  // Initialize cleanly at bottom-right above the composer (useEffect guarantees parent containerRef is attached!)
  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const placeOrClamp = () => {
      const rect = parent.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 100) return;
      setBox((cur) => {
        if (!cur) {
          const defaultW = Math.min(440, Math.max(300, rect.width - 36));
          const defaultH = binding.orientation === "portrait" ? 390 : 320;
          const pad = 16;
          const composerReserve = 148;
          const x = Math.max(pad, rect.width - defaultW - pad - stackIndex * 24);
          const y = Math.max(pad, rect.height - defaultH - composerReserve - stackIndex * 24);
          return { x, y, w: defaultW, h: defaultH };
        }
        const w = Math.min(cur.w, Math.max(280, rect.width - 16));
        const h = Math.min(cur.h, Math.max(210, rect.height - 16));
        const x = Math.max(8, Math.min(cur.x, Math.max(8, rect.width - w - 8)));
        const y = Math.max(8, Math.min(cur.y, Math.max(8, rect.height - h - 8)));
        return { x, y, w, h };
      });
    };

    placeOrClamp();
    const ro = new ResizeObserver(placeOrClamp);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [containerRef, binding.orientation, stackIndex]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (!box || !containerRef.current) return;
    e.preventDefault();
    onBringToFront();
    setInteracting(true);
    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const nextX = Math.max(8, Math.min(orig.x + dx, Math.max(8, parentRect.width - orig.w - 8)));
      const nextY = Math.max(8, Math.min(orig.y + dy, Math.max(8, parentRect.height - orig.h - 8)));
      setBox({ ...orig, x: nextX, y: nextY });
    };

    const onUp = () => {
      setInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!box || !containerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    onBringToFront();
    setInteracting(true);
    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const maxW = Math.max(280, parentRect.width - orig.x - 8);
      const maxH = Math.max(210, parentRect.height - orig.y - 8);
      const nextW = Math.max(280, Math.min(orig.w + dx, maxW));
      const nextH = Math.max(210, Math.min(orig.h + dy, maxH));
      setBox({ ...orig, w: nextW, h: nextH });
    };

    const onUp = () => {
      setInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  if (!box) return null;

  return (
    <div
      className={`intent-popover ${interacting ? "interacting" : ""}`}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        zIndex,
      }}
      onPointerDown={onBringToFront}
    >
      <div
        className="intent-popover-head"
        onPointerDown={startDrag}
        title="按住标题栏自由拖动位置"
      >
        <div className="intent-popover-title">
          <span className="drag-grip" aria-hidden="true">
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
              <circle cx="2.5" cy="3" r="1.1" />
              <circle cx="7.5" cy="3" r="1.1" />
              <circle cx="2.5" cy="7" r="1.1" />
              <circle cx="7.5" cy="7" r="1.1" />
              <circle cx="2.5" cy="11" r="1.1" />
              <circle cx="7.5" cy="11" r="1.1" />
            </svg>
          </span>
          <SurfaceAvatar kind={binding.kind} tone={needsHuman ? "attention" : "active"} size="sm" />
          <span>{label}</span>
          {needsHuman && (
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--attention)" }}>· 人工接管</span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {needsHuman ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ height: 24, padding: "0 8px", fontSize: 12 }}
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              交还
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 24, padding: "0 7px", fontSize: 12 }}
              onClick={() =>
                onAction(binding.bindingId, {
                  type: "handoff_to_human",
                  reason: "用户在浮窗内主动接管",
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
              style={{ width: 24, height: 24, fontSize: 13 }}
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              ↗
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 24, padding: "0 8px", fontSize: 12 }}
            onClick={onExpand}
            title="展开为分屏边栏"
          >
            展开
          </button>

          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24, fontSize: 16 }}
            onClick={onHide}
            title="缩起隐藏（再次点击顶栏 Web / CUA 可重新呼出）"
          >
            −
          </button>
        </div>
      </div>

      <div className="intent-popover-body">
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

        {/* Bottom-right resize grip */}
        <div
          className="float-resize-se"
          onPointerDown={startResize}
          title="拖拽调整浮窗大小"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}

const ADAPTER_SHORT_LABEL: Record<string, string> = {
  "cua-desktop": "CUA 桌面",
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
    softwareAdapters[0]?.id ?? "cua-desktop",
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
          <span className="modal-title">CUA · 软件浮窗</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          {existingBindings.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="orca-sec-title" style={{ fontSize: 12.5 }}>当前会话已连接</span>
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
                        padding: "9px 12px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        borderTop: i > 0 ? "1px solid var(--border-subtle)" : undefined,
                        background: "var(--bg)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                        <SurfaceAvatar kind={b.kind} tone="active" size="sm" />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--text)" }}>
                            {b.title}
                          </div>
                          <div style={{ fontSize: 12, color: "var(--text-3)", fontFamily: "var(--mono)" }}>
                            {b.hostLabel}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
                        {st !== "popover" && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              onChangeState(b.bindingId, "popover");
                              onClose();
                            }}
                          >
                            浮窗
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
            <span className="orca-sec-title" style={{ fontSize: 12.5 }}>类型</span>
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
            <span className="orca-sec-title" style={{ fontSize: 12.5 }}>目标</span>
            <select
              className="intent-select"
              style={{ width: "100%", maxWidth: "none", height: 36 }}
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
            <div style={{ fontSize: 13, color: "var(--attention)" }}>{activeAdapter.installHint}</div>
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
            {loading ? "连接中..." : "以浮窗打开"}
          </button>
        </div>
      </form>
    </div>
  );
}
