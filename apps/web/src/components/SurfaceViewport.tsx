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
import {
  getDesktopBridge,
  type BrowserImportSourceInfo,
  type NativeWebViewState,
} from "../desktopBridge.js";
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
  MonitorIcon,
  PipFloatIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarLeftIcon,
  SparkleThinIcon,
  SplitHorizontalIcon,
  StopSquareIcon,
  SurfaceKindIcon,
  TerminalIcon,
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

function displayCompactUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    const path = u.pathname === "/" ? "" : u.pathname;
    const clean = `${u.host.replace(/^www\./, "")}${path}${u.search}`;
    return clean.length > 52 ? `${clean.slice(0, 51)}…` : clean;
  } catch {
    return trimmed.replace(/^https?:\/\//, "");
  }
}

interface DragStartOptions {
  thresholdPx?: number;
  onStationaryClick?: () => void;
}

interface PopoverChromeControls {
  onStartDrag: (e: React.PointerEvent<HTMLElement>, opts?: DragStartOptions) => void;
  onExpand: () => void;
  onFullscreen: () => void;
  onHide: () => void;
}

interface FullscreenBrowserChrome {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSwitchToSplit: () => void;
  onSwitchToPopover: () => void;
  onExitFullscreen: () => void;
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
  popoverChrome?: PopoverChromeControls;
  fullscreenChrome?: FullscreenBrowserChrome;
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
  fullscreen = false,
  layoutRev,
}: {
  bindingId: string;
  initialUrl?: string;
  zIndex?: number;
  borderRadius?: number;
  fullscreen?: boolean;
  layoutRev?: string;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const initialUrlRef = useRef(initialUrl);
  const zIndexRef = useRef(zIndex);
  const borderRadiusRef = useRef(borderRadius);
  const fullscreenRef = useRef(fullscreen);
  const pushNowRef = useRef<(() => void) | null>(null);
  const [standIn, setStandIn] = useState<string | null>(null);
  const [occludedUi, setOccludedUi] = useState(false);

  zIndexRef.current = zIndex;
  borderRadiusRef.current = borderRadius;
  fullscreenRef.current = fullscreen;

  useEffect(() => {
    const desktop = getDesktopBridge();
    const el = slotRef.current;
    if (!desktop || !el) return;

    let rafId = 0;
    let lastKey = "";
    let occluded = false;
    let transitioning = false;
    let disposed = false;

    const ownerPopover = (): HTMLElement | null =>
      el.closest(".intent-popover") as HTMLElement | null;

    const rectsOverlap = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right - 2 &&
      a.right > b.left + 2 &&
      a.top < b.bottom - 2 &&
      a.bottom > b.top + 2;

    /**
     * Zero-thrash occlusion check using pure bounding-box geometry against higher-stacked
     * floating DOM overlays (e.g. CUA workbench or open dropdown menus) — NEVER calls
     * `document.elementFromPoint` or triggers forced sync layouts, and NEVER fires in fullscreen.
     */
    const isCovered = (rect: DOMRect): boolean => {
      if (fullscreenRef.current || rect.width < 24 || rect.height < 24) return false;
      const myPopover = ownerPopover();
      const myZ = myPopover ? Number(window.getComputedStyle(myPopover).zIndex) || zIndexRef.current : zIndexRef.current;

      const overlays = document.querySelectorAll<HTMLElement>(
        ".intent-popover, .agent-cua-pip, .model-select-menu, .effort-scrubber-popover, .dir-popover-menu, .composer-shortcuts-popover",
      );
      for (const node of overlays) {
        if (myPopover && (node === myPopover || myPopover.contains(node))) continue;
        const style = window.getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          continue;
        }
        const nodeZ = Number(style.zIndex) || 0;
        if (node.classList.contains("intent-popover") && nodeZ <= myZ) continue;
        const otherRect = node.getBoundingClientRect();
        if (otherRect.width > 8 && otherRect.height > 8 && rectsOverlap(rect, otherRect)) {
          return true;
        }
      }
      return false;
    };

    const pushBounds = () => {
      if (disposed || transitioning) return;
      const rect = el.getBoundingClientRect();
      const x = Math.round(rect.left);
      const y = Math.round(rect.top);
      const width = Math.max(0, Math.round(rect.width));
      const height = Math.max(0, Math.round(rect.height));
      const curZ = zIndexRef.current;
      const curRadius = borderRadiusRef.current;
      const covered = isCovered(rect);

      if (covered && !occluded) {
        transitioning = true;
        const capture = desktop.web.capturePreview
          ? desktop.web.capturePreview(bindingId).catch(() => null)
          : Promise.resolve(null);
        void capture.then((dataUrl) => {
          if (disposed) return;
          occluded = true;
          setStandIn(dataUrl);
          setOccludedUi(true);
          lastKey = "";
          transitioning = false;
          pushBounds();
        });
        return;
      }
      if (!covered && occluded) {
        occluded = false;
        setOccludedUi(false);
        lastKey = "";
      }

      const visible = width > 12 && height > 12 && !occluded;
      const key = `${x},${y},${width},${height},${curZ},${curRadius},${visible}`;
      if (key === lastKey) return;
      lastKey = key;
      void desktop.web
        .syncBounds({
          bindingId,
          url: initialUrlRef.current,
          bounds: { x, y, width, height },
          visible,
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

    // Watch sibling floating overlays only when not fullscreen (event-driven, zero 120ms polling!)
    let mo: MutationObserver | null = null;
    if (!fullscreenRef.current) {
      const floatHost = el.closest(".chat-pane") ?? document.body;
      mo = new MutationObserver(schedule);
      mo.observe(floatHost, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    }

    return () => {
      disposed = true;
      pushNowRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
      mo?.disconnect();
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      void desktop.web.hide(bindingId).catch(() => {});
    };
  }, [bindingId, fullscreen]);

  useEffect(() => {
    pushNowRef.current?.();
  }, [zIndex, borderRadius, layoutRev]);

  return (
    <div ref={slotRef} className="native-web-slot">
      {occludedUi && standIn && (
        <img className="native-web-standin" src={standIn} alt="" draggable={false} />
      )}
    </div>
  );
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
  popoverChrome,
  fullscreenChrome,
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
  const [importOpen, setImportOpen] = useState(false);
  const [importSources, setImportSources] = useState<BrowserImportSourceInfo[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [cmdInput, setCmdInput] = useState("");
  const [clickRipple, setClickRipple] = useState<{ id: number; x: number; y: number } | null>(null);
  const termRef = useRef<HTMLPreElement>(null);
  const frameImgRef = useRef<HTMLImageElement>(null);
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
        setUrlFocused(true);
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

  // Event-driven sync: after user clicks CUA preview to jump to the native app and later
  // switches back to Disbot, capture ONE fresh snapshot automatically (zero polling).
  const jumpedToNativeRef = useRef(false);
  useEffect(() => {
    if (binding.kind !== "desktop") return;
    let refreshTimer: number | null = null;
    const onWindowFocus = () => {
      if (!jumpedToNativeRef.current) return;
      jumpedToNativeRef.current = false;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        onAction(binding.bindingId, { type: "reload" });
      }, 350);
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [binding.kind, binding.bindingId, onAction]);

  // Never stay stuck on a loading spinner if a window is closed, minimized, or privacy-protected (e.g. 1Password)
  const [snapshotWaitExpired, setSnapshotWaitExpired] = useState(false);
  useEffect(() => {
    if (binding.kind !== "desktop" || frame) {
      setSnapshotWaitExpired(false);
      return;
    }
    setSnapshotWaitExpired(false);
    const t = window.setTimeout(() => setSnapshotWaitExpired(true), 3500);
    return () => window.clearTimeout(t);
  }, [binding.kind, binding.bindingId, frame, binding.lastError]);

  const handleJumpToNative = () => {
    jumpedToNativeRef.current = true;
    onAction(binding.bindingId, { type: "focus_native" });
  };

  useEffect(() => {
    if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight;
  }, [terminalText]);

  /**
   * Computes exact normalized coordinates (0..1) inside an `object-fit: contain` mirrored screenshot,
   * accounting for any dark letterbox margins so clicks land pixel-exact on the target macOS window.
   */
  const computeMirrorCoords = (
    container: HTMLDivElement,
    clientX: number,
    clientY: number,
  ): { xNorm: number; yNorm: number; localX: number; localY: number } | null => {
    const cRect = container.getBoundingClientRect();
    const img = frameImgRef.current;
    const natW = img?.naturalWidth || frame?.width || 0;
    const natH = img?.naturalHeight || frame?.height || 0;
    const imgRect = img ? img.getBoundingClientRect() : cRect;

    let renderLeft = imgRect.left;
    let renderTop = imgRect.top;
    let renderW = imgRect.width;
    let renderH = imgRect.height;

    if (natW > 0 && natH > 0 && imgRect.width > 0 && imgRect.height > 0) {
      const boxRatio = imgRect.width / imgRect.height;
      const imgRatio = natW / natH;
      if (imgRatio > boxRatio) {
        renderW = imgRect.width;
        renderH = imgRect.width / imgRatio;
        renderTop = imgRect.top + (imgRect.height - renderH) / 2;
      } else {
        renderH = imgRect.height;
        renderW = imgRect.height * imgRatio;
        renderLeft = imgRect.left + (imgRect.width - renderW) / 2;
      }
    }

    if (
      clientX < renderLeft ||
      clientX > renderLeft + renderW ||
      clientY < renderTop ||
      clientY > renderTop + renderH
    ) {
      return null;
    }

    return {
      xNorm: Math.max(0, Math.min(1, (clientX - renderLeft) / Math.max(1, renderW))),
      yNorm: Math.max(0, Math.min(1, (clientY - renderTop) / Math.max(1, renderH))),
      localX: clientX - cRect.left,
      localY: clientY - cRect.top,
    };
  };

  const triggerClickRipple = (x: number, y: number) => {
    const id = Date.now();
    setClickRipple({ id, x, y });
    window.setTimeout(() => {
      setClickRipple((cur) => (cur?.id === id ? null : cur));
    }, 380);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const coords = computeMirrorCoords(e.currentTarget, e.clientX, e.clientY);
    if (!coords) return;
    triggerClickRipple(coords.localX, coords.localY);
    onPointer(binding.bindingId, {
      type: binding.kind === "phone" ? "tap" : "click",
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
      button: "left",
    });
    e.currentTarget.focus();
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const coords = computeMirrorCoords(e.currentTarget, e.clientX, e.clientY);
    if (!coords) return;
    onPointer(binding.bindingId, {
      type: "scroll",
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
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

  const handleToggleImportBar = async () => {
    if (!desktop) return;
    const next = !importOpen;
    setImportOpen(next);
    setImportNotice(null);
    if (next) {
      try {
        const sources = await desktop.web.listImportSources();
        setImportSources(sources);
      } catch {
        setImportSources([]);
      }
    }
  };

  const handleImportFrom = async (sourceId: string, profileId: string) => {
    if (!desktop || importingId) return;
    const key = `${sourceId}:${profileId}`;
    setImportingId(key);
    setImportNotice(null);
    try {
      const res = await desktop.web.importCookies(sourceId, profileId);
      if (res.ok) {
        setImportNotice({
          ok: true,
          text: `已从 ${res.sourceName} 导入 ${res.imported} 条登录态，正在刷新页面…`,
        });
        void desktop.web.action(binding.bindingId, "reload");
      } else {
        setImportNotice({ ok: false, text: res.error || "导入失败" });
      }
    } catch (err) {
      setImportNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setImportingId(null);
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

  const tabs = nativeState?.tabs ?? [];
  const activeTab = tabs.find((t) => t.tabId === nativeState?.activeTabId) ?? tabs[0];
  const isUnifiedPopoverBrowser = Boolean(compact && popoverChrome && binding.kind === "browser");
  // In fullscreen Web mode, browser tabs live in the left WEB sidebar — no duplicate horizontal tab bar!
  const showTabStrip =
    useNativeBrowser && desktop && !fullscreen && (!isUnifiedPopoverBrowser || tabs.length > 1);
  const aiActivelyDriving = binding.controlOwner === "agent" && isAgentRunning;
  const hasExplicitHumanLock = binding.controlOwner === "human" && Boolean(binding.handoffReason);

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {isUnifiedPopoverBrowser && popoverChrome && (
        <div
          className="surf-compact-bar"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button, input, .surf-compact-url-pill")) return;
            popoverChrome.onStartDrag(e);
          }}
          title="拖动顶栏移动浮窗"
        >
          <span
            className="surf-compact-grip"
            aria-hidden="true"
            title="按住拖动浮窗"
          >
            <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor">
              <circle cx="2" cy="2" r="1.05" />
              <circle cx="6" cy="2" r="1.05" />
              <circle cx="2" cy="6" r="1.05" />
              <circle cx="6" cy="6" r="1.05" />
              <circle cx="2" cy="10" r="1.05" />
              <circle cx="6" cy="10" r="1.05" />
            </svg>
          </span>

          <div className="surf-compact-nav">
            <button
              type="button"
              className="surf-mini-btn"
              disabled={useNativeBrowser && nativeState ? !nativeState.canGoBack : false}
              onClick={handleBack}
              title="后退 (⌘[)"
            >
              <ArrowLeftIcon size={13} />
            </button>
            {useNativeBrowser && nativeState?.canGoForward && (
              <button
                type="button"
                className="surf-mini-btn"
                onClick={handleForward}
                title="前进 (⌘])"
              >
                <ArrowRightIcon size={13} />
              </button>
            )}
            <button
              type="button"
              className="surf-mini-btn"
              onClick={handleReload}
              title="刷新 (⌘R)"
            >
              <RefreshIcon size={12} />
            </button>
          </div>

          <div className="surf-compact-url-track">
            {urlFocused ? (
              <form
                className="surf-compact-url-wrap focused"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleNavigate(urlInput);
                  setUrlFocused(false);
                  urlInputRef.current?.blur();
                }}
              >
                <span className="surf-compact-favicon" aria-hidden="true">
                  {activeTab?.favicon ? (
                    <img
                      src={activeTab.favicon}
                      alt=""
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <GlobeIcon size={12} />
                  )}
                </span>
                <input
                  ref={urlInputRef}
                  className="surf-compact-url-input"
                  value={urlInput}
                  autoFocus
                  onFocus={(e) => {
                    const el = e.currentTarget;
                    window.requestAnimationFrame(() => el.select());
                  }}
                  onBlur={() => setUrlFocused(false)}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setUrlFocused(false);
                      e.currentTarget.blur();
                      if (useNativeBrowser && desktop) {
                        void desktop.web.action(binding.bindingId, "focus");
                      }
                    }
                  }}
                  placeholder="输入网址回车跳转... (⌘L)"
                />
              </form>
            ) : (
              <div
                className="surf-compact-url-pill"
                role="button"
                tabIndex={0}
                onPointerDown={(e) => {
                  popoverChrome.onStartDrag(e, {
                    thresholdPx: 4,
                    onStationaryClick: () => {
                      setUrlFocused(true);
                      window.requestAnimationFrame(() => {
                        urlInputRef.current?.focus();
                        urlInputRef.current?.select();
                      });
                    },
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setUrlFocused(true);
                  }
                }}
                title="按住拖动浮窗 · 单击编辑网址 (⌘L)"
              >
                <span className="surf-compact-favicon" aria-hidden="true">
                  {activeTab?.favicon ? (
                    <img
                      src={activeTab.favicon}
                      alt=""
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <GlobeIcon size={12} />
                  )}
                </span>
                <span className="surf-compact-url-text">
                  {displayCompactUrl(urlInput) || "输入网址..."}
                </span>
              </div>
            )}
          </div>

          <div className="surf-compact-actions">
            {aiActivelyDriving && (
              <>
                <button
                  type="button"
                  className="surf-mini-pill primary"
                  onClick={handleStopAndTakeControl}
                  title="立刻接管浏览器控制权并暂停 AI"
                >
                  <HandControlIcon size={11} />
                  <span>接管</span>
                </button>
                <button
                  type="button"
                  className="surf-mini-btn popover-stop-btn"
                  onClick={handleStopAndTakeControl}
                  title="紧急停止 AI"
                >
                  <StopSquareIcon size={9} />
                </button>
              </>
            )}

            {hasExplicitHumanLock && (
              <button
                type="button"
                className="surf-mini-pill"
                onClick={handleHandBack}
                title="把浏览器控制权交还给 Agent"
              >
                <span>交还 AI</span>
              </button>
            )}

            <button
              type="button"
              className="surf-mini-btn"
              onClick={popoverChrome.onExpand}
              title="并排分屏展开"
            >
              <SplitHorizontalIcon size={13} />
            </button>
            <button
              type="button"
              className="surf-mini-btn"
              onClick={popoverChrome.onFullscreen}
              title="全屏浏览器"
            >
              <MaximizeIcon size={12} />
            </button>
            <button
              type="button"
              className="surf-mini-btn"
              onClick={popoverChrome.onHide}
              title="收起浮窗 (⌘W)"
            >
              <CloseIcon size={13} />
            </button>
          </div>

          {useNativeBrowser && nativeState?.isLoading && <div className="surf-nav-loading" />}
        </div>
      )}

      {showTabStrip && (
        <div className={`surf-tabstrip ${isUnifiedPopoverBrowser ? "compact" : ""}`}>
          <div className="surf-tabstrip-scroll">
            {tabs.map((t) => {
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

      {binding.kind === "browser" && !isUnifiedPopoverBrowser && (
        <div className="surf-nav">
          {fullscreenChrome?.sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={fullscreenChrome.onToggleSidebar}
              title="展开左侧边栏"
            >
              <SidebarLeftIcon size={15} />
            </button>
          )}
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
            <>
              {fullscreenChrome && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  onClick={() => void desktop.web.newTab(binding.bindingId)}
                  title="新建标签页 (⌘T)"
                >
                  <PlusIcon size={14} />
                </button>
              )}
              {!fullscreenChrome && (
                <button
                  type="button"
                  className={`btn btn-sm surf-import-trigger ${importOpen ? "active" : ""}`}
                  onClick={() => void handleToggleImportBar()}
                  title="一键导入本机 Chrome / Arc / Safari 的登录态（Cookie）到 Disbot"
                >
                  <span>{compact ? "导入态" : "导入登录态"}</span>
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={() => void desktop.web.action(binding.bindingId, "devtools")}
                title="打开 Chrome DevTools (⌥⌘I)"
              >
                <CodeBracketsIcon size={14} />
              </button>
            </>
          )}
          {fullscreenChrome && (
            <>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={fullscreenChrome.onSwitchToSplit}
                title="与所属 Agent 并排分屏"
              >
                <SplitHorizontalIcon size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={fullscreenChrome.onSwitchToPopover}
                title="缩成悬浮窗"
              >
                <PipFloatIcon size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={fullscreenChrome.onExitFullscreen}
                title="返回会话工作区 (Esc)"
              >
                <CloseIcon size={14} />
              </button>
            </>
          )}
          {useNativeBrowser && nativeState?.isLoading && <div className="surf-nav-loading" />}
        </div>
      )}

      {useNativeBrowser && desktop && importOpen && (
        <div className="surf-import-bar">
          <div className="surf-import-row">
            <span className="surf-import-label">复用本机浏览器登录态：</span>
            {importSources.length === 0 ? (
              <span className="surf-import-empty">未检测到本机 Chrome / Arc / Safari</span>
            ) : (
              <div className="surf-import-chips">
                {importSources.flatMap((src) =>
                  src.profiles.map((prof) => {
                    const key = `${src.id}:${prof.id}`;
                    const busy = importingId === key;
                    const label =
                      src.profiles.length > 1 ? `${src.name} (${prof.label})` : src.name;
                    return (
                      <button
                        key={key}
                        type="button"
                        className="surf-import-chip"
                        disabled={Boolean(importingId)}
                        onClick={() => void handleImportFrom(src.id, prof.id)}
                      >
                        {busy ? `导入 ${src.name} 中…` : label}
                      </button>
                    );
                  }),
                )}
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24, marginLeft: "auto", flexShrink: 0 }}
              onClick={() => setImportOpen(false)}
              title="关闭"
            >
              <CloseIcon size={12} />
            </button>
          </div>
          {importNotice && (
            <div className={`surf-import-notice ${importNotice.ok ? "ok" : "err"}`}>
              {importNotice.text}
            </div>
          )}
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
            fullscreen={fullscreen}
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
          <div
            className={`surf-canvas-stage ${compact ? "compact" : ""}`}
            style={fullscreen ? { padding: 14 } : undefined}
          >
            {frame ? (
              binding.kind === "desktop" ? (
                <div
                  role="button"
                  tabIndex={0}
                  className={`surf-frame desktop-jump ${binding.orientation === "portrait" ? "portrait" : ""}`}
                  style={compact && binding.orientation === "portrait" ? { maxWidth: 260 } : undefined}
                  onClick={handleJumpToNative}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleJumpToNative();
                    }
                  }}
                  title="点击画面直接切到系统原生窗口（返回 Disbot 自动同步最新画面）"
                >
                  <img
                    ref={frameImgRef}
                    src={`data:${frame.mimeType};base64,${frame.dataBase64}`}
                    alt={binding.title}
                    draggable={false}
                  />
                  <span className="surf-jump-hint" aria-hidden="true">
                    <ExternalLinkIcon size={12} />
                    <span>点击切到原生窗口</span>
                  </span>
                </div>
              ) : (
                <div
                  tabIndex={0}
                  className={`surf-frame ${binding.orientation === "portrait" ? "portrait" : ""}`}
                  style={compact && binding.orientation === "portrait" ? { maxWidth: 260 } : undefined}
                  onClick={handleClick}
                  onDoubleClick={(e) => {
                    const coords = computeMirrorCoords(e.currentTarget, e.clientX, e.clientY);
                    if (!coords) return;
                    triggerClickRipple(coords.localX, coords.localY);
                    onPointer(binding.bindingId, {
                      type: "dblclick",
                      xNorm: coords.xNorm,
                      yNorm: coords.yNorm,
                      button: "left",
                    });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const coords = computeMirrorCoords(e.currentTarget, e.clientX, e.clientY);
                    if (!coords) return;
                    triggerClickRipple(coords.localX, coords.localY);
                    onPointer(binding.bindingId, {
                      type: "click",
                      xNorm: coords.xNorm,
                      yNorm: coords.yNorm,
                      button: "right",
                    });
                  }}
                  onWheel={handleWheel}
                  onKeyDown={handleKeyDown}
                  title="点击 / 双击 / 右键 / 滚轮直接操控目标窗口，聚焦后可直接键入"
                >
                  <img
                    ref={frameImgRef}
                    src={`data:${frame.mimeType};base64,${frame.dataBase64}`}
                    alt={binding.title}
                    draggable={false}
                  />
                  {clickRipple && (
                    <span
                      key={clickRipple.id}
                      className="surf-click-ripple"
                      style={{ left: clickRipple.x, top: clickRipple.y }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              )
            ) : binding.kind === "desktop" ? (
              <div
                role="button"
                tabIndex={0}
                onClick={handleJumpToNative}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleJumpToNative();
                  }
                }}
                style={{
                  textAlign: "center",
                  color: "#a1a1aa",
                  padding: "24px 20px",
                  fontSize: 13.5,
                  cursor: "pointer",
                  maxWidth: 360,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 10,
                }}
                title="点击直接唤起并切到系统原生窗口"
              >
                <div style={{ color: "#f4f4f6", fontWeight: 600, lineHeight: 1.4 }}>
                  {binding.title}
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.55, color: "#a1a1aa" }}>
                  {binding.lastError
                    ? binding.lastError
                    : snapshotWaitExpired
                      ? "暂未获取到该窗口快照（窗口可能已关闭、最小化或开启了隐私防截屏）。"
                      : "正在抓取单窗口快照… 也可直接点击切到原生窗口"}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleJumpToNative();
                    }}
                  >
                    <ExternalLinkIcon size={12} />
                    <span>直接切到原生窗口</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSnapshotWaitExpired(false);
                      handleReload();
                    }}
                  >
                    <RefreshIcon size={12} />
                    <span>重试快照</span>
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ textAlign: "center", color: "#a1a1aa", padding: 20, fontSize: 14 }}>
                <div style={{ color: "#f4f4f6", fontWeight: 600, marginBottom: 6 }}>
                  {binding.title}
                </div>
                <div style={{ fontSize: 12.5 }}>
                  已复用当前浏览器登录态 · 正在同步画面...
                </div>
              </div>
            )}
          </div>
        )}

        {/* Only render AI perimeter when Agent is actively running — NEVER run 60fps CSS animations behind native WebContentsView */}
        {!useNativeBrowser && (
          <div
            className={`surf-ai-overlay ${aiActivelyDriving ? "active running" : ""}`}
            aria-hidden="true"
          >
            <div className="surf-ai-aura" />
            <div className="surf-ai-frame" />
          </div>
        )}

        {/* Floating Contention Control HUD for non-native (stream/terminal) surfaces */}
        {!useNativeBrowser &&
          (binding.kind === "desktop" ? (
            (!compact || isAgentRunning) && (
              <div className={`surf-hud-wrap ${compact ? "compact" : ""}`}>
                <div className={`surf-hud ${compact ? "compact" : ""} ${isAgentRunning && !isHuman ? "ai-active" : ""}`}>
                  <span className="hud-status">
                    <span
                      className={`hud-dot ${isAgentRunning && !isHuman ? "hud-dot-live" : "hud-dot-human"}`}
                    />
                    <span>
                      {isAgentRunning && !isHuman
                        ? compact
                          ? "Agent 后台执行中"
                          : "Agent 后台执行中 · 动作后自动刷新快照"
                        : isHuman
                          ? "已暂停 Agent 操作 · 点击画面直达原生窗口"
                          : "静态单窗口快照 · 零轮询不闪屏 · 点击画面直达原生窗口"}
                    </span>
                  </span>

                  <div className="hud-actions">
                    <button
                      type="button"
                      className="hud-btn"
                      onClick={handleReload}
                      title="手动刷新一次单窗口快照"
                    >
                      <RefreshIcon size={12} />
                      <span>刷新快照</span>
                    </button>

                    {!compact && (
                      <button
                        type="button"
                        className="hud-btn hud-btn-primary"
                        onClick={handleJumpToNative}
                        title="把系统中的真实 App 窗口切到最前"
                      >
                        <ExternalLinkIcon size={12} />
                        <span>切到原生窗口</span>
                      </button>
                    )}

                    {isHuman && (
                      <button
                        type="button"
                        className="hud-btn"
                        onClick={handleHandBack}
                        title="允许 Agent 继续在后台操控此窗口"
                      >
                        <SparkleThinIcon size={13} />
                        <span>交还 Agent</span>
                      </button>
                    )}

                    {isAgentRunning && (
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
            )
          ) : (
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
          ))}
      </div>

      {/* Flush Native Bottom Control Dock (hidden in fullscreen Web mode unless Agent is actively driving or locked) */}
      {useNativeBrowser && !compact && (!fullscreen || aiActivelyDriving || hasExplicitHumanLock) && (
        <div className={`surf-native-dock ${!isHuman ? "ai-active" : ""}`}>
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

type ResizeDirection = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const RESIZE_EDGES: ReadonlyArray<{ dir: ResizeDirection; cls: string }> = [
  { dir: "n", cls: "float-resize-edge edge-n" },
  { dir: "s", cls: "float-resize-edge edge-s" },
  { dir: "w", cls: "float-resize-edge edge-w" },
  { dir: "e", cls: "float-resize-edge edge-e" },
  { dir: "nw", cls: "float-resize-corner corner-nw" },
  { dir: "ne", cls: "float-resize-corner corner-ne" },
  { dir: "sw", cls: "float-resize-corner corner-sw" },
  { dir: "se", cls: "float-resize-corner corner-se" },
];

function displayPopupHost(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).host || fallback;
  } catch {
    return fallback;
  }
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
 * State 2: Freely Draggable & 8-Way Resizable Floating Web / CUA Window inside its owning AI chat pane.
 * - Drag by Apple Liquid Glass 38px title bar anywhere inside the chat pane
 * - Resize freely from any of 8 edges & corners (min 300x220, default 480x360)
 * - Direct Take Control / Stop HUD right on the drag bar when AI is active
 * - Ego-Lite monochrome silver conic aura while AI drives the window
 * - Seamless 4-state transitions: Floating Popover <-> Split Pane <-> Fullscreen <-> Hidden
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
  const aiActive = binding.controlOwner === "agent" && isAgentRunning;
  const isBrowserPopover = binding.kind === "browser";
  const label =
    binding.kind === "browser"
      ? displayPopupHost(binding.currentUrl, "Web")
      : binding.title;

  const [box, setBox] = useState<FloatingBox | null>(null);
  const [interacting, setInteracting] = useState(false);

  // Initialize generously at bottom-right above the composer (600x440 default, min 320x240)
  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const placeOrClamp = () => {
      const rect = parent.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) return;
      setBox((cur) => {
        const minW = Math.min(320, Math.max(240, rect.width - 24));
        const minH = Math.min(240, Math.max(180, rect.height - 24));
        if (!cur) {
          const defaultW = Math.min(600, Math.max(minW, Math.round(rect.width * 0.72)));
          const defaultH = Math.min(
            binding.orientation === "portrait" ? 480 : 440,
            Math.max(minH, rect.height - 152),
          );
          const pad = 14;
          const composerReserve = 136;
          const x = Math.max(pad, rect.width - defaultW - pad - stackIndex * 22);
          const y = Math.max(pad, rect.height - defaultH - composerReserve - stackIndex * 22);
          return { x, y, w: defaultW, h: defaultH };
        }
        const w = Math.min(cur.w, Math.max(minW, rect.width - 20));
        const h = Math.min(cur.h, Math.max(minH, rect.height - 20));
        const x = Math.max(10, Math.min(cur.x, Math.max(10, rect.width - w - 10)));
        const y = Math.max(10, Math.min(cur.y, Math.max(10, rect.height - h - 10)));
        return { x, y, w, h };
      });
    };

    placeOrClamp();
    const ro = new ResizeObserver(placeOrClamp);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [containerRef, binding.orientation, stackIndex]);

  const startDrag = (e: React.PointerEvent<HTMLElement>, opts?: DragStartOptions) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    if (!box || !containerRef.current) return;
    e.preventDefault();
    onBringToFront();
    const captureEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore if unsupported
    }

    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };
    const threshold = opts?.thresholdPx ?? 0;
    let dragging = threshold === 0;
    if (dragging) setInteracting(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) < threshold) return;
        dragging = true;
        setInteracting(true);
      }
      const nextX = Math.max(10, Math.min(orig.x + dx, Math.max(10, parentRect.width - orig.w - 10)));
      const nextY = Math.max(10, Math.min(orig.y + dy, Math.max(10, parentRect.height - orig.h - 10)));
      setBox({ ...orig, x: Math.round(nextX), y: Math.round(nextY) });
    };

    const cleanup = (ev?: PointerEvent) => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setInteracting(false);
      if (!dragging && ev?.type === "pointerup") {
        opts?.onStationaryClick?.();
      }
    };

    const onUp = (ev: PointerEvent) => cleanup(ev);
    const onCancel = () => cleanup();

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const startResize = (dir: ResizeDirection) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!box || !containerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    onBringToFront();
    setInteracting(true);
    const captureEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };
    const pad = 10;
    const minW = 320;
    const minH = 240;
    const origRight = orig.x + orig.w;
    const origBottom = orig.y + orig.h;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let nextX = orig.x;
      let nextY = orig.y;
      let nextW = orig.w;
      let nextH = orig.h;

      if (dir.includes("e")) {
        const maxW = Math.max(minW, parentRect.width - orig.x - pad);
        nextW = Math.max(minW, Math.min(orig.w + dx, maxW));
      }
      if (dir.includes("w")) {
        const maxW = Math.max(minW, origRight - pad);
        nextW = Math.max(minW, Math.min(orig.w - dx, maxW));
        nextX = origRight - nextW;
      }
      if (dir.includes("s")) {
        const maxH = Math.max(minH, parentRect.height - orig.y - pad);
        nextH = Math.max(minH, Math.min(orig.h + dy, maxH));
      }
      if (dir.includes("n")) {
        const maxH = Math.max(minH, origBottom - pad);
        nextH = Math.max(minH, Math.min(orig.h - dy, maxH));
        nextY = origBottom - nextH;
      }

      setBox({ x: Math.round(nextX), y: Math.round(nextY), w: Math.round(nextW), h: Math.round(nextH) });
    };

    const onUp = () => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      setInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  if (!box) return null;

  return (
    <div
      className={`intent-popover ${interacting ? "interacting" : ""} ${aiActive ? "ai-controlled" : ""}`}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        zIndex,
      }}
      onPointerDown={onBringToFront}
    >
      <div className="intent-popover-frame">
        {!isBrowserPopover && (
          <div
            className="intent-popover-head"
            onPointerDown={(e) => startDrag(e)}
            title="按住标题栏自由拖动位置"
          >
            <div className="intent-popover-title">
              <SurfaceAvatar
                kind={binding.kind}
                tone={needsHuman ? "neutral" : "active"}
                size="sm"
                targetId={binding.targetId}
                title={binding.title}
                hostLabel={binding.hostLabel}
                currentUrl={binding.currentUrl}
              />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
              {aiActive && (
                <span className="popover-ai-pill">
                  <span className="native-reuse-dot ready" aria-hidden="true" />
                  <span>AI</span>
                </span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
              {aiActive && (
                <>
                  <button
                    type="button"
                    className="surf-mini-pill primary"
                    onClick={() => {
                      onStopAgent?.();
                      onAction(binding.bindingId, {
                        type: "handoff_to_human",
                        reason: "用户主动接管控制 (Take Control)",
                      });
                    }}
                    title="立刻接管控制权并暂停 AI"
                  >
                    <HandControlIcon size={11} />
                    <span>接管</span>
                  </button>
                  <button
                    type="button"
                    className="surf-mini-btn popover-stop-btn"
                    onClick={() => {
                      onStopAgent?.();
                      onAction(binding.bindingId, {
                        type: "handoff_to_human",
                        reason: "用户点击 Stop 紧急停止 AI 操作",
                      });
                    }}
                    title="紧急停止 AI"
                  >
                    <StopSquareIcon size={9} />
                  </button>
                </>
              )}

              {binding.kind === "desktop" && (
                <>
                  <button
                    type="button"
                    className="surf-mini-btn"
                    onClick={() => onAction(binding.bindingId, { type: "reload" })}
                    title="刷新单窗口快照"
                  >
                    <RefreshIcon size={12} />
                  </button>
                  <button
                    type="button"
                    className="surf-mini-btn"
                    onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
                    title="切到系统原生窗口"
                  >
                    <ExternalLinkIcon size={12} />
                  </button>
                </>
              )}

              <button
                type="button"
                className="surf-mini-btn"
                onClick={onExpand}
                title="并排分屏展开"
              >
                <SplitHorizontalIcon size={13} />
              </button>

              <button
                type="button"
                className="surf-mini-btn"
                onClick={onFullscreen}
                title="全屏展开"
              >
                <MaximizeIcon size={12} />
              </button>

              <button
                type="button"
                className="surf-mini-btn"
                onClick={onHide}
                title="收起隐藏"
              >
                <CloseIcon size={13} />
              </button>
            </div>
          </div>
        )}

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
            popoverChrome={
              isBrowserPopover
                ? {
                    onStartDrag: startDrag,
                    onExpand,
                    onFullscreen,
                    onHide,
                  }
                : undefined
            }
            onSubscribe={onSubscribe}
            onUnsubscribe={onUnsubscribe}
            onPointer={onPointer}
            onKey={onKey}
            onTerminalInput={onTerminalInput}
            onAction={onAction}
          />
        </div>
      </div>

      {/* 8-direction outer perimeter resize handles — straddle outside WebContentsView so they NEVER get covered or steal button clicks */}
      {RESIZE_EDGES.map(({ dir, cls }) => (
        <div
          key={dir}
          className={cls}
          onPointerDown={startResize(dir)}
          title="拖拽边缘调整浮窗大小"
        />
      ))}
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
  const isFullWebApp = binding.kind === "browser";
  const title = binding.title;

  return (
    <div className="fullscreen-stage">
      {!isFullWebApp && (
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
              targetId={binding.targetId}
              title={binding.title}
              hostLabel={binding.hostLabel}
              currentUrl={binding.currentUrl}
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
          </div>

          <div className="fullscreen-appbar-actions">
            {binding.kind === "desktop" && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onAction(binding.bindingId, { type: "reload" })}
                title="手动刷新一次单窗口快照"
              >
                <RefreshIcon size={13} />
                <span>刷新快照</span>
              </button>
            )}
            {binding.kind === "desktop" && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
                title="把系统中的真实 App 窗口切到最前"
              >
                <ExternalLinkIcon size={13} />
                <span>切到原生窗口</span>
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
      )}

      <SurfaceLiveBody
        binding={binding}
        frame={frame}
        terminalText={terminalText}
        isAgentRunning={isAgentRunning}
        onStopAgent={onStopAgent}
        fullscreen
        fullscreenChrome={
          isFullWebApp
            ? {
                sidebarCollapsed,
                onToggleSidebar,
                onSwitchToSplit,
                onSwitchToPopover,
                onExitFullscreen,
              }
            : undefined
        }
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
  "cua-desktop": "CUA 桌面窗口",
  "local-cli": "终端 / SSH",
  "cli-terminal": "终端 / SSH",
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
  const softwareAdapters = [...adapters.filter((a) => a.kind !== "browser")].sort((a, b) =>
    a.id === "cua-desktop" ? -1 : b.id === "cua-desktop" ? 1 : 0,
  );
  const [selectedAdapter, setSelectedAdapter] = useState(
    softwareAdapters[0]?.id ?? "cua-desktop",
  );
  const [targets, setTargets] = useState<SurfaceTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedAdapter) return;
    let active = true;
    setRefreshing(true);
    setError(null);
    api
      .listSurfaceTargets(selectedAdapter, cwd)
      .then((res) => {
        if (!active) return;
        setTargets(res.targets);
        setSelectedTarget((prev) =>
          res.targets.some((t) => t.targetId === prev)
            ? prev
            : (res.targets[0]?.targetId ?? ""),
        );
      })
      .catch((err) => {
        if (!active) return;
        setTargets([]);
        setError(err instanceof Error ? err.message : "读取窗口列表失败");
      })
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [selectedAdapter, cwd, refreshTick]);

  const activeAdapter = softwareAdapters.find((a) => a.id === selectedAdapter);
  const filteredTargets = targets.filter((t) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      t.title.toLowerCase().includes(q) ||
      t.hostLabel.toLowerCase().includes(q) ||
      (t.subtitle ?? "").toLowerCase().includes(q)
    );
  });

  const handleAttach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTarget) return;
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
      <form
        className="modal-sheet cua-attach-sheet"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleAttach}
      >
        <div className="modal-head">
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span className="modal-title">CUA · 单窗口监工与后台操控</span>
            <span style={{ fontSize: 12, color: "var(--text-3)" }}>
              悬浮窗轻量预览，点击画面直达系统原生窗口 · 返回 Disbot 自动刷新，零轮询不闪屏
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="modal-body">
          {existingBindings.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="orca-sec-title">当前会话已挂载</span>
              <div className="cua-window-list" style={{ maxHeight: 140 }}>
                {existingBindings.map((b, i) => {
                  const st = surfaceStateByBinding[b.bindingId] ?? "hidden";
                  return (
                    <div
                      key={b.bindingId}
                      className="cua-attached-row"
                      style={{
                        borderTop: i > 0 ? "1px solid var(--border-subtle)" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                        <SurfaceAvatar
                          kind={b.kind}
                          tone="active"
                          size="sm"
                          targetId={b.targetId}
                          title={b.title}
                          hostLabel={b.hostLabel}
                          currentUrl={b.currentUrl}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div className="cua-row-title">{b.title}</div>
                          <div className="cua-row-sub">{b.hostLabel}</div>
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
                            监工浮窗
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
            <div className="intent-seg" style={{ width: "100%" }}>
              {softwareAdapters.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`intent-seg-item ${selectedAdapter === a.id ? "active" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => {
                    setSelectedAdapter(a.id);
                    setSearchQuery("");
                  }}
                >
                  <SurfaceKindIcon kind={a.kind} size={14} />
                  <span>{ADAPTER_SHORT_LABEL[a.id] ?? a.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="cua-search-row">
              <input
                className="intent-input"
                style={{ flex: 1, height: 32, fontSize: 13 }}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  selectedAdapter === "cua-desktop"
                    ? "筛选本机打开的 App 或窗口标题..."
                    : "筛选目标..."
                }
              />
              <button
                type="button"
                className="btn btn-sm"
                style={{ height: 32, flexShrink: 0 }}
                disabled={refreshing}
                onClick={() => setRefreshTick((n) => n + 1)}
                title="刷新窗口列表"
              >
                <RefreshIcon size={13} />
                <span>{refreshing ? "扫描中…" : "刷新"}</span>
              </button>
            </div>

            <div className="cua-window-list" role="listbox" aria-label="可监控窗口列表">
              {refreshing && targets.length === 0 ? (
                <div className="cua-window-empty">正在唤醒 cua-driver 扫描本机窗口…</div>
              ) : filteredTargets.length === 0 ? (
                <div className="cua-window-empty">
                  {searchQuery ? "没有匹配的窗口" : "未检测到可用窗口，请先打开目标 App 后点刷新"}
                </div>
              ) : (
                filteredTargets.map((t, idx) => {
                  const selected = t.targetId === selectedTarget;
                  return (
                    <button
                      key={t.targetId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`cua-window-row ${selected ? "selected" : ""}`}
                      style={{
                        borderTop: idx > 0 ? "1px solid var(--border-subtle)" : undefined,
                      }}
                      onClick={() => setSelectedTarget(t.targetId)}
                    >
                      <span className={`cua-radio ${selected ? "checked" : ""}`} aria-hidden="true" />
                      <span className="cua-row-body">
                        <span className="cua-row-title">{t.title}</span>
                        {t.subtitle && <span className="cua-row-sub">{t.subtitle}</span>}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {activeAdapter && !activeAdapter.installed && (
            <div style={{ fontSize: 13, color: "var(--approval-accent)" }}>
              {activeAdapter.installHint}
            </div>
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
            {loading ? "连接中..." : "以单窗口浮窗打开"}
          </button>
        </div>
      </form>
    </div>
  );
}

interface CuaPreviewEntry {
  loading: boolean;
  mimeType?: "image/jpeg" | "image/png";
  dataBase64?: string;
  width?: number;
  height?: number;
  title?: string;
  windowId?: number;
  error?: string;
}

function parseCuaTargetIdClient(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

function splitCuaWindowLabel(target: SurfaceTarget): { appName: string; windowTitle: string } {
  const idx = target.title.indexOf(" — ");
  if (idx !== -1) {
    return {
      appName: target.title.slice(0, idx).trim(),
      windowTitle: target.title.slice(idx + 3).trim(),
    };
  }
  return {
    appName: target.title.trim(),
    windowTitle: target.hostLabel.includes("·")
      ? target.hostLabel.split("·").slice(1).join("·").trim()
      : "",
  };
}

export interface CuaWorkbenchPopoverProps {
  cwd: string;
  existingBindings: SurfaceBinding[];
  externalTargetId?: string | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  zIndex: number;
  onBringToFront: () => void;
  onExpandTarget: (targetId: string) => Promise<void>;
  onFullscreenTarget: (targetId: string) => Promise<void>;
  onOpenTerminal: () => Promise<void>;
  onClose: () => void;
}

/**
 * Header CUA Floating Master-Detail Workbench:
 * - Left (collapsible): live searchable macOS app/window list for 1-click switching
 * - Right: crisp zero-polling single-window static mirror; single click jumps straight to the real native app
 */
export function CuaWorkbenchPopover({
  cwd,
  existingBindings,
  externalTargetId,
  containerRef,
  zIndex,
  onBringToFront,
  onExpandTarget,
  onFullscreenTarget,
  onOpenTerminal,
  onClose,
}: CuaWorkbenchPopoverProps) {
  const [box, setBox] = useState<FloatingBox | null>(null);
  const [interacting, setInteracting] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  const [targets, setTargets] = useState<SurfaceTarget[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [previewByTarget, setPreviewByTarget] = useState<Record<string, CuaPreviewEntry>>({});
  const [actionBusy, setActionBusy] = useState(false);

  const previewReqSeqRef = useRef(0);
  const jumpedTargetRef = useRef<{ targetId: string; pid: number; windowId: number } | null>(null);

  // Place generously at bottom-right above composer (740x440 with list open)
  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const placeOrClamp = () => {
      const rect = parent.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) return;
      setBox((cur) => {
        const minW = Math.min(360, Math.max(260, rect.width - 24));
        const minH = Math.min(260, Math.max(200, rect.height - 24));
        if (!cur) {
          const defaultW = Math.min(760, Math.max(minW, Math.round(rect.width * 0.84)));
          const defaultH = Math.min(450, Math.max(minH, rect.height - 148));
          const pad = 14;
          const composerReserve = 134;
          const x = Math.max(pad, rect.width - defaultW - pad);
          const y = Math.max(pad, rect.height - defaultH - composerReserve);
          return { x, y, w: defaultW, h: defaultH };
        }
        const w = Math.min(cur.w, Math.max(minW, rect.width - 20));
        const h = Math.min(cur.h, Math.max(minH, rect.height - 20));
        const x = Math.max(10, Math.min(cur.x, Math.max(10, rect.width - w - 10)));
        const y = Math.max(10, Math.min(cur.y, Math.max(10, rect.height - h - 10)));
        return { x, y, w, h };
      });
    };

    placeOrClamp();
    const ro = new ResizeObserver(placeOrClamp);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [containerRef]);

  const loadTargets = async (forceRefresh = false) => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await api.listSurfaceTargets("cua-desktop", cwd, forceRefresh);
      setTargets(res.targets);
      setSelectedTargetId((cur) => {
        if (cur && res.targets.some((t) => t.targetId === cur)) return cur;
        const agentActive = existingBindings.find(
          (b) => b.kind === "desktop" && b.controlOwner === "agent",
        );
        if (agentActive && res.targets.some((t) => t.targetId === agentActive.targetId)) {
          return agentActive.targetId;
        }
        return res.targets[0]?.targetId ?? "";
      });
    } catch (err) {
      setListError(err instanceof Error ? err.message : "扫描本机窗口失败");
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    void loadTargets(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd]);

  useEffect(() => {
    if (externalTargetId) {
      setSelectedTargetId(externalTargetId);
    }
  }, [externalTargetId]);

  const fetchPreview = async (targetId: string, force = false) => {
    const parsed = parseCuaTargetIdClient(targetId);
    if (!parsed) return;
    if (!force && previewByTarget[targetId]?.dataBase64 && !previewByTarget[targetId]?.error) {
      return;
    }
    const seq = ++previewReqSeqRef.current;
    setPreviewByTarget((prev) => ({
      ...prev,
      [targetId]: { ...(prev[targetId] ?? {}), loading: true, error: undefined },
    }));
    try {
      const res = await api.previewCuaWindow(parsed.pid, parsed.windowId);
      if (previewReqSeqRef.current < seq - 8) return;
      setPreviewByTarget((prev) => ({
        ...prev,
        [targetId]: {
          loading: false,
          mimeType: res.mimeType,
          dataBase64: res.dataBase64,
          width: res.width,
          height: res.height,
          title: res.title,
          windowId: res.windowId,
          error: res.ok ? undefined : res.error || "无法获取该窗口快照",
        },
      }));
    } catch (err) {
      setPreviewByTarget((prev) => ({
        ...prev,
        [targetId]: {
          loading: false,
          error: err instanceof Error ? err.message : "抓取窗口快照失败，点击可直接切到原生窗口",
        },
      }));
    }
  };

  useEffect(() => {
    if (!selectedTargetId) return;
    if (!previewByTarget[selectedTargetId]) {
      void fetchPreview(selectedTargetId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTargetId]);

  // Event-driven 1-frame refresh when user returns to Disbot after jumping to the native app
  useEffect(() => {
    let refreshTimer: number | null = null;
    const onFocus = () => {
      const jumped = jumpedTargetRef.current;
      if (!jumped) return;
      jumpedTargetRef.current = null;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void fetchPreview(jumped.targetId, true);
      }, 350);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close cleanly with Escape when not typing in search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleToggleList = () => {
    const nextOpen = !listOpen;
    setListOpen(nextOpen);
    const parent = containerRef.current;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const delta = 212;
    setBox((cur) => {
      if (!cur) return cur;
      const rightEdge = cur.x + cur.w;
      const nextW = nextOpen
        ? Math.min(rect.width - 20, Math.max(540, cur.w + delta))
        : Math.max(360, cur.w - delta);
      const nextX = Math.max(10, Math.min(rightEdge - nextW, rect.width - nextW - 10));
      return { ...cur, x: Math.round(nextX), w: Math.round(nextW) };
    });
  };

  const selectedTarget = targets.find((t) => t.targetId === selectedTargetId) ?? null;
  const currentPreview = selectedTargetId ? previewByTarget[selectedTargetId] : undefined;

  const handleJumpSelectedToNative = () => {
    if (!selectedTargetId) return;
    const parsed = parseCuaTargetIdClient(selectedTargetId);
    if (!parsed) return;
    const liveWinId = currentPreview?.windowId ?? parsed.windowId;
    jumpedTargetRef.current = { targetId: selectedTargetId, pid: parsed.pid, windowId: liveWinId };
    void api.focusCuaWindow(parsed.pid, liveWinId).catch(() => {});
  };

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    if (!box || !containerRef.current) return;
    e.preventDefault();
    onBringToFront();
    const captureEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };
    setInteracting(true);

    const onMove = (ev: PointerEvent) => {
      const nextX = Math.max(
        10,
        Math.min(orig.x + (ev.clientX - startX), Math.max(10, parentRect.width - orig.w - 10)),
      );
      const nextY = Math.max(
        10,
        Math.min(orig.y + (ev.clientY - startY), Math.max(10, parentRect.height - orig.h - 10)),
      );
      setBox({ ...orig, x: Math.round(nextX), y: Math.round(nextY) });
    };

    const cleanup = () => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      setInteracting(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const startResize = (dir: ResizeDirection) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!box || !containerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    onBringToFront();
    setInteracting(true);
    const captureEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const parentRect = containerRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...box };
    const pad = 10;
    const minW = listOpen ? 460 : 320;
    const minH = 260;
    const origRight = orig.x + orig.w;
    const origBottom = orig.y + orig.h;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let nextX = orig.x;
      let nextY = orig.y;
      let nextW = orig.w;
      let nextH = orig.h;

      if (dir.includes("e")) {
        const maxW = Math.max(minW, parentRect.width - orig.x - pad);
        nextW = Math.max(minW, Math.min(orig.w + dx, maxW));
      }
      if (dir.includes("w")) {
        const maxW = Math.max(minW, origRight - pad);
        nextW = Math.max(minW, Math.min(orig.w - dx, maxW));
        nextX = origRight - nextW;
      }
      if (dir.includes("s")) {
        const maxH = Math.max(minH, parentRect.height - orig.y - pad);
        nextH = Math.max(minH, Math.min(orig.h + dy, maxH));
      }
      if (dir.includes("n")) {
        const maxH = Math.max(minH, origBottom - pad);
        nextH = Math.max(minH, Math.min(orig.h - dy, maxH));
        nextY = origBottom - nextH;
      }

      setBox({
        x: Math.round(nextX),
        y: Math.round(nextY),
        w: Math.round(nextW),
        h: Math.round(nextH),
      });
    };

    const onUp = () => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      setInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  if (!box) return null;

  const filteredTargets = targets.filter((t) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      t.title.toLowerCase().includes(q) ||
      t.hostLabel.toLowerCase().includes(q) ||
      (t.subtitle ?? "").toLowerCase().includes(q)
    );
  });

  const agentActiveTargetIds = new Set(
    existingBindings
      .filter((b) => b.kind === "desktop" && b.controlOwner === "agent")
      .map((b) => b.targetId),
  );

  const headerTitle =
    currentPreview?.title || selectedTarget?.title || "CUA · 本机应用预览";

  return (
    <div
      className={`intent-popover cua-workbench-popover ${interacting ? "interacting" : ""}`}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        zIndex,
      }}
      onPointerDown={onBringToFront}
    >
      <div className="intent-popover-frame">
        <div
          className="intent-popover-head"
          onPointerDown={startDrag}
          title="按住标题栏自由拖动位置"
        >
          <div className="intent-popover-title">
            <button
              type="button"
              className={`surf-mini-btn ${listOpen ? "is-active" : ""}`}
              onClick={handleToggleList}
              title={listOpen ? "收起左侧应用列表（变纯单窗浮窗）" : "展开左侧应用列表（切换其他应用）"}
            >
              <SidebarLeftIcon size={13} />
            </button>
            <MonitorIcon size={13} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{headerTitle}</span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
            {selectedTargetId && (
              <>
                <button
                  type="button"
                  className="surf-mini-btn"
                  onClick={() => void fetchPreview(selectedTargetId, true)}
                  disabled={currentPreview?.loading}
                  title="刷新当前窗口快照"
                >
                  <RefreshIcon size={12} />
                </button>
                <button
                  type="button"
                  className="surf-mini-btn"
                  onClick={handleJumpSelectedToNative}
                  title="直接切到系统原生窗口"
                >
                  <ExternalLinkIcon size={12} />
                </button>
                <button
                  type="button"
                  className="surf-mini-btn"
                  disabled={actionBusy}
                  onClick={async () => {
                    if (actionBusy) return;
                    setActionBusy(true);
                    try {
                      await onExpandTarget(selectedTargetId);
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  title="并排分屏固定此窗口"
                >
                  <SplitHorizontalIcon size={13} />
                </button>
                <button
                  type="button"
                  className="surf-mini-btn"
                  disabled={actionBusy}
                  onClick={async () => {
                    if (actionBusy) return;
                    setActionBusy(true);
                    try {
                      await onFullscreenTarget(selectedTargetId);
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  title="全屏展开此窗口"
                >
                  <MaximizeIcon size={12} />
                </button>
              </>
            )}

            <button
              type="button"
              className="surf-mini-btn"
              onClick={onClose}
              title="收起 CUA 预览 (Esc)"
            >
              <CloseIcon size={13} />
            </button>
          </div>
        </div>

        <div className="cua-wb-body">
          {listOpen && (
            <aside className="cua-wb-sidebar" aria-label="本机应用窗口列表">
              <div className="cua-wb-search">
                <SearchIcon size={12} className="cua-wb-search-icon" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选应用..."
                  aria-label="筛选应用或窗口"
                />
                <button
                  type="button"
                  className="surf-mini-btn"
                  style={{ width: 22, height: 22 }}
                  disabled={listLoading}
                  onClick={() => void loadTargets(true)}
                  title="重新扫描本机打开的窗口"
                >
                  <RefreshIcon size={11} />
                </button>
              </div>

              <div className="cua-wb-items" role="listbox" aria-label="可切换窗口列表">
                {listLoading && targets.length === 0 ? (
                  <div className="cua-wb-empty">正在扫描本机窗口…</div>
                ) : listError ? (
                  <div className="cua-wb-empty">{listError}</div>
                ) : filteredTargets.length === 0 ? (
                  <div className="cua-wb-empty">
                    {searchQuery ? "没有匹配的应用" : "暂无可用窗口"}
                  </div>
                ) : (
                  filteredTargets.map((t) => {
                    const selected = t.targetId === selectedTargetId;
                    const { appName, windowTitle } = splitCuaWindowLabel(t);
                    const isAgent = agentActiveTargetIds.has(t.targetId);
                    const isCurrentSpace = t.hostLabel.includes("当前桌面");
                    return (
                      <button
                        key={t.targetId}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`cua-wb-item ${selected ? "selected" : ""}`}
                        onClick={() => setSelectedTargetId(t.targetId)}
                        title={t.title}
                      >
                        <span
                          className={`cua-wb-dot ${isAgent ? "agent" : isCurrentSpace ? "cur" : ""}`}
                          aria-hidden="true"
                        />
                        <span className="cua-wb-item-text">
                          <span className="cua-wb-item-app">{appName}</span>
                          {windowTitle && <span className="cua-wb-item-win">{windowTitle}</span>}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="cua-wb-footer">
                <button
                  type="button"
                  className="cua-wb-term-btn"
                  disabled={actionBusy}
                  onClick={async () => {
                    if (actionBusy) return;
                    setActionBusy(true);
                    try {
                      await onOpenTerminal();
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  title="在当前会话打开终端 / SSH"
                >
                  <TerminalIcon size={12} />
                  <span>打开终端 / SSH</span>
                </button>
              </div>
            </aside>
          )}

          <div className="cua-wb-stage">
            {!selectedTarget ? (
              <div className="cua-wb-placeholder">
                <div style={{ color: "#f4f4f6", fontWeight: 600 }}>
                  {listLoading ? "正在读取本机窗口列表…" : "在左侧选择任意本机应用"}
                </div>
                <div style={{ fontSize: 12, color: "#9c9b95" }}>
                  左侧切换应用预览，单击右侧镜像即可直接跳到对应原生窗口
                </div>
              </div>
            ) : currentPreview?.dataBase64 ? (
              <div
                role="button"
                tabIndex={0}
                className={`surf-frame desktop-jump ${selectedTarget.orientation === "portrait" ? "portrait" : ""}`}
                onClick={handleJumpSelectedToNative}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleJumpSelectedToNative();
                  }
                }}
                title="单击画面直接切到系统原生窗口（返回 Disbot 自动刷新）"
              >
                <img
                  src={`data:${currentPreview.mimeType || "image/jpeg"};base64,${currentPreview.dataBase64}`}
                  alt={selectedTarget.title}
                  draggable={false}
                />
                <span className="surf-jump-hint" aria-hidden="true">
                  <ExternalLinkIcon size={12} />
                  <span>点击切到原生窗口</span>
                </span>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                className="cua-wb-placeholder clickable"
                onClick={handleJumpSelectedToNative}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleJumpSelectedToNative();
                  }
                }}
                title="点击直接唤起并切到原生窗口"
              >
                <div style={{ color: "#f4f4f6", fontWeight: 600, lineHeight: 1.4 }}>
                  {selectedTarget.title}
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.55, color: "#a1a1aa" }}>
                  {currentPreview?.error
                    ? currentPreview.error
                    : "正在抓取单窗口静态快照… 也可直接点击切到原生窗口"}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleJumpSelectedToNative();
                    }}
                  >
                    <ExternalLinkIcon size={12} />
                    <span>直接切到原生窗口</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      void fetchPreview(selectedTarget.targetId, true);
                    }}
                  >
                    <RefreshIcon size={12} />
                    <span>重试快照</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {RESIZE_EDGES.map(({ dir, cls }) => (
        <div
          key={dir}
          className={cls}
          onPointerDown={startResize(dir)}
          title="拖拽边缘调整浮窗大小"
        />
      ))}
    </div>
  );
}
