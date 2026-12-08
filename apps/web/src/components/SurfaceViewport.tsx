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
import { getDesktopBridge, type NativeWebViewState } from "../desktopBridge.js";
import { SurfaceAvatar } from "./AgentAvatar.js";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseIcon,
  CodeBracketsIcon,
  ExternalLinkIcon,
  GlobeIcon,
  HandControlIcon,
  MaximizeIcon,
  MinimizeIcon,
  MinusIcon,
  PipFloatIcon,
  PlusIcon,
  RefreshIcon,
  SidebarLeftIcon,
  SparkleThinIcon,
  SplitHorizontalIcon,
  StopSquareIcon,
  SurfaceKindIcon,
} from "./Icons.js";

/**
 * 4-state Surface visibility model:
 *   popover    -> Freely draggable & resizable floating Web / CUA window inside the owning AI chat pane
 *   expanded   -> Orca split tab right beside the owning AI chat pane
 *   fullscreen -> Full-screen standalone App mode filling the main workspace (work directly, zero interference)
 *   hidden     -> Completely hidden from canvas (re-summon via Web / CUA chip)
 */
export type SurfaceViewState = "expanded" | "popover" | "fullscreen" | "hidden";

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
  isAgentRunning?: boolean;
  onStopAgent?: () => void;
  compact?: boolean;
  fullscreen?: boolean;
  nativeZIndex?: number;
  layoutRev?: string;
  onSubscribe: (bindingId: string) => void;
  onUnsubscribe: (bindingId: string) => void;
  onPointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onTerminalInput: (bindingId: string, data: string) => void;
  onAction: (bindingId: string, action: SurfaceDeviceAction) => void;
}

/**
 * Anchors a real native Electron Chromium `WebContentsView` pixel-for-pixel onto
 * this DOM slot, updating seamlessly on resize, split-pane drag, popover drag, and
 * full-screen transitions, and detaching cleanly on unmount.
 */
function NativeChromiumSlot({
  bindingId,
  initialUrl,
  zIndex = 2,
  borderRadius = 0,
  layoutRev,
}: {
  bindingId: string;
  initialUrl?: string;
  zIndex?: number;
  borderRadius?: number;
  layoutRev?: string;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const initialUrlRef = useRef(initialUrl);
  const zIndexRef = useRef(zIndex);
  const borderRadiusRef = useRef(borderRadius);
  const pushNowRef = useRef<(() => void) | null>(null);

  zIndexRef.current = zIndex;
  borderRadiusRef.current = borderRadius;

  useEffect(() => {
    const desktop = getDesktopBridge();
    const el = slotRef.current;
    if (!desktop || !el) return;

    let rafId = 0;
    let lastKey = "";

    const pushBounds = () => {
      const rect = el.getBoundingClientRect();
      const x = Math.round(rect.left);
      const y = Math.round(rect.top);
      const width = Math.max(0, Math.round(rect.width));
      const height = Math.max(0, Math.round(rect.height));
      const curZ = zIndexRef.current;
      const curRadius = borderRadiusRef.current;
      const key = `${x},${y},${width},${height},${curZ},${curRadius}`;
      if (key === lastKey) return;
      lastKey = key;
      void desktop.web
        .syncBounds({
          bindingId,
          url: initialUrlRef.current,
          bounds: { x, y, width, height },
          visible: width > 12 && height > 12,
          zIndex: curZ,
          borderRadius: curRadius,
        })
        .catch(() => {});
    };

    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(pushBounds);
    };

    pushNowRef.current = schedule;
    pushBounds();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);

    const poll = window.setInterval(pushBounds, 120);

    return () => {
      pushNowRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
      window.clearInterval(poll);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      void desktop.web.hide(bindingId).catch(() => {});
    };
  }, [bindingId]);

  useEffect(() => {
    pushNowRef.current?.();
  }, [zIndex, borderRadius, layoutRev]);

  return <div ref={slotRef} className="native-web-slot" />;
}

export function SurfaceLiveBody({
  binding,
  frame,
  terminalText,
  isAgentRunning = false,
  onStopAgent,
  compact = false,
  fullscreen = false,
  nativeZIndex = 2,
  layoutRev,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: SurfaceLiveProps) {
  const desktop = getDesktopBridge();
  const useNativeBrowser = binding.kind === "browser" && Boolean(desktop);
  const [nativeState, setNativeState] = useState<NativeWebViewState | null>(null);
  const [urlInput, setUrlInput] = useState(binding.currentUrl ?? "https://github.com");
  const [urlFocused, setUrlFocused] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findStats, setFindStats] = useState({ active: 0, total: 0 });
  const [cmdInput, setCmdInput] = useState("");
  const termRef = useRef<HTMLPreElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!useNativeBrowser || !desktop) return;
    let alive = true;
    void desktop.web.getState(binding.bindingId).then((st) => {
      if (alive && st) setNativeState(st);
    });
    const offState = desktop.web.onState((st) => {
      if (st.bindingId === binding.bindingId) setNativeState(st);
    });
    const offShortcut = desktop.web.onShortcut((ev) => {
      if (ev.bindingId !== binding.bindingId) return;
      if (ev.action === "focus_url") {
        setTimeout(() => {
          urlInputRef.current?.focus();
          urlInputRef.current?.select();
        }, 0);
      } else if (ev.action === "find") {
        setFindOpen(true);
        setTimeout(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        }, 0);
      } else if (ev.action === "escape") {
        setFindOpen(false);
        void desktop.web.stopFind(binding.bindingId);
      }
    });
    const offFind = desktop.web.onFindResult((res) => {
      if (res.bindingId === binding.bindingId) {
        setFindStats({ active: res.activeMatchOrdinal, total: res.matches });
      }
    });
    return () => {
      alive = false;
      offState();
      offShortcut();
      offFind();
    };
  }, [useNativeBrowser, desktop, binding.bindingId]);

  useEffect(() => {
    if (urlFocused) return;
    if (useNativeBrowser && nativeState) {
      setUrlInput(nativeState.url);
    } else if (binding.currentUrl) {
      setUrlInput(binding.currentUrl);
    }
  }, [useNativeBrowser, nativeState?.url, nativeState?.activeTabId, binding.currentUrl, urlFocused]);

  useEffect(() => {
    if (useNativeBrowser) return;
    onSubscribe(binding.bindingId);
    return () => onUnsubscribe(binding.bindingId);
  }, [binding.bindingId, onSubscribe, onUnsubscribe, useNativeBrowser]);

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

  const isHuman = binding.controlOwner === "human";

  const handleTakeControl = () => {
    onAction(binding.bindingId, {
      type: "handoff_to_human",
      reason: "用户主动接管控制 (Take Control)",
    });
  };

  const handleStopAndTakeControl = () => {
    onStopAgent?.();
    onAction(binding.bindingId, {
      type: "handoff_to_human",
      reason: "用户点击 Stop 紧急停止 Agent 操作",
    });
  };

  const handleHandBack = () => {
    onAction(binding.bindingId, { type: "resume_agent" });
  };

  const handleBack = () => {
    if (useNativeBrowser && desktop) {
      void desktop.web.action(binding.bindingId, "back");
    } else {
      onAction(binding.bindingId, { type: "back" });
    }
  };

  const handleForward = () => {
    if (useNativeBrowser && desktop) {
      void desktop.web.action(binding.bindingId, "forward");
    } else {
      onAction(binding.bindingId, { type: "forward" });
    }
  };

  const handleReload = () => {
    if (useNativeBrowser && desktop) {
      void desktop.web.action(binding.bindingId, "reload");
    } else {
      onAction(binding.bindingId, { type: "reload" });
    }
  };

  const handleNavigate = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const target = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
      ? trimmed
      : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)
        ? `http://${trimmed}`
        : `https://${trimmed}`;
    if (useNativeBrowser && desktop) {
      void desktop.web.navigate(binding.bindingId, target);
    }
    onAction(binding.bindingId, { type: "navigate", url: target });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {useNativeBrowser && desktop && (
        <div className="surf-tabstrip">
          <div className="surf-tabstrip-scroll">
            {(nativeState?.tabs ?? []).map((t) => {
              const active = t.tabId === nativeState?.activeTabId;
              return (
                <div
                  key={t.tabId}
                  role="tab"
                  aria-selected={active}
                  className={`surf-tab-item ${active ? "active" : ""}`}
                  onClick={() => void desktop.web.selectTab(binding.bindingId, t.tabId)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      void desktop.web.closeTab(binding.bindingId, t.tabId);
                    }
                  }}
                  title={t.url ? `${t.title}\n${t.url}` : t.title}
                >
                  {t.favicon ? (
                    <img
                      className="surf-tab-favicon"
                      src={t.favicon}
                      alt=""
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <span className="surf-tab-icon-fallback">
                      <GlobeIcon size={12} />
                    </span>
                  )}
                  <span className="surf-tab-title">{t.title || "New Tab"}</span>
                  <button
                    type="button"
                    className="surf-tab-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      void desktop.web.closeTab(binding.bindingId, t.tabId);
                    }}
                    title="Close Tab (⌘W)"
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="surf-tab-new"
              onClick={() => void desktop.web.newTab(binding.bindingId)}
              title="New Tab (⌘T)"
            >
              <PlusIcon size={13} />
            </button>
          </div>
        </div>
      )}

      {binding.kind === "browser" && (
        <div className="surf-nav">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            disabled={useNativeBrowser && nativeState ? !nativeState.canGoBack : false}
            onClick={handleBack}
            title="后退"
          >
            <ArrowLeftIcon size={14} />
          </button>
          {useNativeBrowser && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              disabled={nativeState ? !nativeState.canGoForward : true}
              onClick={handleForward}
              title="前进"
            >
              <ArrowRightIcon size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={handleReload}
            title="刷新"
          >
            <RefreshIcon size={14} />
          </button>
          <form
            style={{ display: "flex", flex: 1, minWidth: 0 }}
            onSubmit={(e) => {
              e.preventDefault();
              handleNavigate(urlInput);
              (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.blur();
            }}
          >
            <input
              ref={urlInputRef}
              className="surf-url-input"
              value={urlInput}
              onFocus={() => setUrlFocused(true)}
              onBlur={() => setUrlFocused(false)}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur();
                  if (useNativeBrowser && desktop) {
                    void desktop.web.action(binding.bindingId, "focus");
                  }
                }
              }}
              placeholder="输入网址回车跳转... (⌘L)"
            />
          </form>
          {useNativeBrowser && desktop && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => void desktop.web.action(binding.bindingId, "devtools")}
              title="打开 Chrome DevTools (⌥⌘I)"
            >
              <CodeBracketsIcon size={14} />
            </button>
          )}
          {useNativeBrowser && nativeState?.isLoading && <div className="surf-nav-loading" />}
        </div>
      )}

      {useNativeBrowser && desktop && findOpen && (
        <div className="surf-find-bar">
          <input
            ref={findInputRef}
            className="surf-find-input"
            value={findQuery}
            onChange={(e) => {
              const q = e.target.value;
              setFindQuery(q);
              void desktop.web.find(binding.bindingId, q, { forward: true, findNext: false });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (findQuery) {
                  void desktop.web.find(binding.bindingId, findQuery, {
                    forward: !e.shiftKey,
                    findNext: true,
                  });
                }
              } else if (e.key === "Escape") {
                e.preventDefault();
                setFindOpen(false);
                void desktop.web.stopFind(binding.bindingId);
                void desktop.web.action(binding.bindingId, "focus");
              }
            }}
            placeholder="Find in page..."
          />
          <span className="surf-find-count tabular">
            {findQuery ? `${findStats.active} / ${findStats.total}` : ""}
          </span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            disabled={!findQuery}
            onClick={() =>
              void desktop.web.find(binding.bindingId, findQuery, {
                forward: false,
                findNext: true,
              })
            }
            title="Previous (⇧↵)"
          >
            <ArrowLeftIcon size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            disabled={!findQuery}
            onClick={() =>
              void desktop.web.find(binding.bindingId, findQuery, {
                forward: true,
                findNext: true,
              })
            }
            title="Next (↵)"
          >
            <ArrowRightIcon size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => {
              setFindOpen(false);
              void desktop.web.stopFind(binding.bindingId);
              void desktop.web.action(binding.bindingId, "focus");
            }}
            title="Close (Esc)"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}

      <div className={`surf-stage ${useNativeBrowser ? "native-host" : ""}`}>
        {useNativeBrowser ? (
          <NativeChromiumSlot
            bindingId={binding.bindingId}
            initialUrl={binding.currentUrl || "https://github.com"}
            zIndex={fullscreen ? 40 : nativeZIndex}
            borderRadius={0}
            layoutRev={layoutRev}
          />
        ) : binding.renderMode === "terminal" ? (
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
              <span style={{ color: "var(--text)" }}>$</span>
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
          <div className="surf-canvas-stage" style={fullscreen ? { padding: 14 } : undefined}>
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
              <div style={{ textAlign: "center", color: "#a1a1aa", padding: 20, fontSize: 15 }}>
                <div style={{ color: "#f4f4f6", fontWeight: 500, marginBottom: 6 }}>
                  {binding.title}
                </div>
                <div style={{ fontSize: 13 }}>
                  {binding.kind === "browser"
                    ? "已复用当前浏览器登录态 · 正在同步画面..."
                    : binding.kind === "phone"
                      ? "手机 Surface 槽位已就绪"
                      : binding.location === "remote"
                        ? "远程桌面 Surface 槽位已就绪"
                        : "正在同步 CUA 桌面软件实时画面..."}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Restrained Monochrome Silver Perimeter when Agent is in control */}
        <div
          className={`surf-ai-overlay ${!isHuman ? "active" : ""} ${!isHuman && isAgentRunning ? "running" : ""}`}
          aria-hidden="true"
        >
          <div className="surf-ai-aura" />
          <div className="surf-ai-frame" />
        </div>

        {/* Floating Contention Control HUD for non-native (stream/terminal) surfaces */}
        {!useNativeBrowser && (
          <div
            className={`surf-hud-wrap ${compact ? "compact" : ""} ${binding.renderMode === "terminal" ? "above-term" : ""}`}
          >
            <div className={`surf-hud ${compact ? "compact" : ""} ${!isHuman ? "ai-active" : ""}`}>
              <span className="hud-status">
                <span className={`hud-dot ${isHuman ? "hud-dot-human" : "hud-dot-live"}`} />
                <span>
                  {isHuman
                    ? isAgentRunning
                      ? "已接管 · Agent 等待中"
                      : compact
                        ? "你正在操作"
                        : "你正在操作 · 与其他 Agent 互不干扰"
                    : isAgentRunning
                      ? "Agent 正在操作"
                      : compact
                        ? "Agent 控制中"
                        : "Agent 控制中 · 复用登录态"}
                </span>
              </span>

              <div className="hud-actions">
                {isHuman ? (
                  <button
                    type="button"
                    className="hud-btn hud-btn-primary"
                    onClick={handleHandBack}
                    title="把控制权交还给 Agent 继续执行"
                  >
                    <SparkleThinIcon size={13} />
                    <span>交还 Agent</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="hud-btn hud-btn-primary"
                    onClick={handleTakeControl}
                    title="立刻接管鼠标与键盘控制权（Take Control）"
                  >
                    <HandControlIcon size={13} />
                    <span>Take Control</span>
                  </button>
                )}

                {(!isHuman || isAgentRunning) && (
                  <button
                    type="button"
                    className="hud-btn hud-btn-stop"
                    onClick={handleStopAndTakeControl}
                    title="立即停止 Agent 对当前窗口的操作（Stop）"
                  >
                    <StopSquareIcon size={11} />
                    <span>Stop</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Flush Native Bottom Control Dock (always visible & clickable below WebContentsView) */}
      {useNativeBrowser && (
        <div className={`surf-native-dock ${compact ? "compact" : ""} ${!isHuman ? "ai-active" : ""}`}>
          <span className="hud-status">
            <span className={`hud-dot ${isHuman ? "hud-dot-human" : "hud-dot-live"}`} />
            <span>
              {isHuman
                ? isAgentRunning
                  ? "已接管 · Agent 等待中"
                  : compact
                    ? "Chromium · 你正在操作"
                    : "内置 Chromium 内核 · 持久登录态 · 与其他 Agent 互不干扰"
                : isAgentRunning
                  ? "Agent 正在操作"
                  : compact
                    ? "Agent 控制中"
                    : "Agent 控制中 · 内置 Chromium 持久登录态"}
            </span>
          </span>

          <div className="hud-actions">
            {isHuman ? (
              <button
                type="button"
                className="hud-btn hud-btn-primary"
                onClick={handleHandBack}
                title="把控制权交还给 Agent 继续执行"
              >
                <SparkleThinIcon size={13} />
                <span>交还 Agent</span>
              </button>
            ) : (
              <button
                type="button"
                className="hud-btn hud-btn-primary"
                onClick={handleTakeControl}
                title="立刻接管鼠标与键盘控制权（Take Control）"
              >
                <HandControlIcon size={13} />
                <span>Take Control</span>
              </button>
            )}

            {(!isHuman || isAgentRunning) && (
              <button
                type="button"
                className="hud-btn hud-btn-stop"
                onClick={handleStopAndTakeControl}
                title="立即停止 Agent 对当前窗口的操作（Stop）"
              >
                <StopSquareIcon size={11} />
                <span>Stop</span>
              </button>
            )}
          </div>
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
  onFullscreen: () => void;
  onHide: () => void;
}

/**
 * State 2: Freely Draggable & Resizable Floating Web / CUA Window inside its owning AI chat pane.
 * - Drag by title bar anywhere inside the chat pane (clamped safely inside pane bounds)
 * - Resize freely from bottom-right corner handle
 * - Click `分屏` -> State 1 (real Orca split pane)
 * - Click `全屏` -> State 3 (full-screen standalone app mode)
 * - Click `−` -> State 4 (completely hidden; re-summon via Web / CUA chip)
 */
export function IntentSurfacePopover({
  binding,
  frame,
  terminalText,
  isAgentRunning = false,
  onStopAgent,
  containerRef,
  stackIndex,
  zIndex,
  onBringToFront,
  onExpand,
  onFullscreen,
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
      className={`intent-popover ${interacting ? "interacting" : ""} ${!needsHuman ? "ai-controlled" : ""}`}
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
          <SurfaceAvatar kind={binding.kind} tone={needsHuman ? "neutral" : "active"} size="sm" />
          <span>{label}</span>
          <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text-3)" }}>
            · {needsHuman ? "用户控制" : "Agent 控制"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              <ExternalLinkIcon size={13} />
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 26, padding: "0 9px", fontSize: 13 }}
            onClick={onExpand}
            title="并排分屏展开"
          >
            <SplitHorizontalIcon size={13} />
            <span>分屏</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ height: 26, padding: "0 10px", fontSize: 13 }}
            onClick={onFullscreen}
            title="全屏展开为独立应用，直接在里面工作"
          >
            <MaximizeIcon size={12} />
            <span>全屏</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={onHide}
            title="缩起隐藏（再次点击顶栏 Web / CUA 可重新呼出）"
          >
            <MinusIcon size={14} />
          </button>
        </div>
      </div>

      <div className="intent-popover-body">
        <SurfaceLiveBody
          binding={binding}
          frame={frame}
          terminalText={terminalText}
          isAgentRunning={isAgentRunning}
          onStopAgent={onStopAgent}
          compact
          nativeZIndex={zIndex}
          layoutRev={`${box.x},${box.y},${box.w},${box.h},${zIndex}`}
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

interface FullscreenSurfaceStageProps extends SurfaceLiveProps {
  threadTitle: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSwitchToSplit: () => void;
  onSwitchToPopover: () => void;
  onExitFullscreen: () => void;
}

/**
 * State 3: Full-Screen Native App Mode
 * Fills the entire main stage so the user can work directly inside the logged-in web app or
 * CUA desktop software right inside Disbot — zero interference with other Agents running in parallel.
 */
export function FullscreenSurfaceStage({
  binding,
  frame,
  terminalText,
  isAgentRunning = false,
  onStopAgent,
  threadTitle,
  sidebarCollapsed,
  onToggleSidebar,
  onSwitchToSplit,
  onSwitchToPopover,
  onExitFullscreen,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: FullscreenSurfaceStageProps) {
  const title = binding.kind === "browser" ? "Web · 独立工作区" : binding.title;

  return (
    <div className="fullscreen-stage">
      <header className="fullscreen-appbar">
        <div className="fullscreen-appbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleSidebar}
              title="展开左侧边栏"
            >
              <SidebarLeftIcon size={16} />
            </button>
          )}
          <SurfaceAvatar
            kind={binding.kind}
            tone={binding.controlOwner === "human" ? "neutral" : "active"}
            size="md"
          />
          <span className="fullscreen-app-title">{title}</span>
          <button
            type="button"
            className="fullscreen-origin-pill"
            onClick={onExitFullscreen}
            title="返回所属会话"
          >
            <span>来自：{threadTitle}</span>
          </button>
          <span className="fullscreen-mode-tag">全屏独立应用 · 复用登录态 · 互不干扰</span>
        </div>

        <div className="fullscreen-appbar-actions">
          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口"
            >
              <ExternalLinkIcon size={13} />
              <span>原生</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSwitchToSplit}
            title="切换为聊天+应用并排分屏"
          >
            <SplitHorizontalIcon size={13} />
            <span>并排分屏</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSwitchToPopover}
            title="缩回可拖拽悬浮窗"
          >
            <PipFloatIcon size={13} />
            <span>缩成浮窗</span>
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onExitFullscreen}
            title="退出全屏 (Esc)"
          >
            <MinimizeIcon size={13} />
            <span>退出全屏</span>
          </button>
        </div>
      </header>

      <SurfaceLiveBody
        binding={binding}
        frame={frame}
        terminalText={terminalText}
        isAgentRunning={isAgentRunning}
        onStopAgent={onStopAgent}
        fullscreen
        onSubscribe={onSubscribe}
        onUnsubscribe={onUnsubscribe}
        onPointer={onPointer}
        onKey={onKey}
        onTerminalInput={onTerminalInput}
        onAction={onAction}
      />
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
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="modal-body">
          {existingBindings.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="orca-sec-title">当前会话已连接</span>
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
                          <div style={{ fontSize: 15, fontWeight: 500, color: "var(--text)" }}>
                            {b.title}
                          </div>
                          <div style={{ fontSize: 13, color: "var(--text-3)", fontFamily: "var(--mono)" }}>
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
                        {st !== "fullscreen" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              onChangeState(b.bindingId, "fullscreen");
                              onClose();
                            }}
                          >
                            全屏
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
            <span className="orca-sec-title">类型</span>
            <div className="intent-seg" style={{ width: "100%" }}>
              {softwareAdapters.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`intent-seg-item ${selectedAdapter === a.id ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setSelectedAdapter(a.id)}
                >
                  <SurfaceKindIcon kind={a.kind} size={14} />
                  <span>{ADAPTER_SHORT_LABEL[a.id] ?? a.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="orca-sec-title">目标</span>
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
