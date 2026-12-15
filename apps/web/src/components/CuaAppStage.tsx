import { useCallback, useEffect, useRef, useState } from "react";
import type { SurfaceTarget } from "@pilot/contracts";
import { api } from "../api";
import { CloseIcon, ExternalLinkIcon, MonitorIcon, RefreshIcon } from "./Icons";

function parseCuaTargetId(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

function splitCuaTargetTitle(t: SurfaceTarget): { appName: string; windowTitle: string } {
  const idx = t.title.indexOf(" — ");
  if (idx > 0) {
    return { appName: t.title.slice(0, idx), windowTitle: t.title.slice(idx + 3) };
  }
  return { appName: t.title, windowTitle: t.subtitle ?? "" };
}

interface CuaAppStageProps {
  target: SurfaceTarget;
  isAgentOccupied: boolean;
  onClose: () => void;
}

/**
 * DockDoor-style live window preview powered by native macOS ScreenCaptureKit (SCStream):
 *   - SCShareableContent(onScreenWindowsOnly: false) + SCContentFilter(desktopIndependentWindow:)
 *   - showsCursor = false (your mouse NEVER appears in the preview)
 *   - Event-driven 24fps Retina stream (0 frames when idle, instant live updates on new messages/motion)
 *   - Graceful fallback to Retina PNG snapshot if SCStream is unavailable
 */
export function CuaAppStage({ target, isAgentOccupied, onClose }: CuaAppStageProps) {
  const parsed = parseCuaTargetId(target.targetId);
  const { appName, windowTitle } = splitCuaTargetTitle(target);
  // Windows on another macOS Space are frozen by the system: show the last frame dimmed
  const isLive = isAgentOccupied || target.hostLabel.includes("当前桌面");
  const [iconFailed, setIconFailed] = useState(false);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamReady, setStreamReady] = useState(false);
  const [streamFailed, setStreamFailed] = useState(false);
  const [fallbackImg, setFallbackImg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 2));

  const fetchFallbackPng = useCallback(async () => {
    if (!parsed) return;
    setLoading(true);
    setError(null);
    try {
      const box = bodyRef.current;
      const maxDim = box
        ? Math.max(box.clientWidth, box.clientHeight, 900) * dpr
        : Math.max(window.innerWidth, window.innerHeight, 900) * dpr;
      const res = await api.previewCuaWindow(parsed.pid, parsed.windowId, maxDim);
      if (res.ok && res.dataBase64 && res.mimeType) {
        setFallbackImg(`data:${res.mimeType};base64,${res.dataBase64}`);
        setError(null);
      } else {
        setError(res.error || "当前窗口未显示画面（可能已最小化或隐藏）");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "暂时无法抓取窗口画面");
    } finally {
      setLoading(false);
    }
  }, [dpr, parsed?.pid, parsed?.windowId]);

  const streamUrl = parsed
    ? `/api/surfaces/cua-desktop/stream?windowId=${parsed.windowId}&scale=${dpr}&slot=stage&t=${streamNonce}`
    : null;

  // Explicitly abort the current MJPEG HTTP stream whenever streamUrl changes or unmounts
  useEffect(() => {
    const el = imgRef.current;
    return () => {
      if (el) el.src = "";
    };
  }, [streamUrl]);

  // Safety watchdog: if a window stream doesn't emit a first frame within 4s, fall back to PNG snapshot
  useEffect(() => {
    if (!streamUrl || streamReady || streamFailed) return;
    const timer = window.setTimeout(() => {
      setStreamFailed(true);
      void fetchFallbackPng();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [fetchFallbackPng, streamFailed, streamReady, streamUrl]);

  // If we fell back to static PNG (e.g. window was hidden earlier), auto-reconnect live stream on window focus
  useEffect(() => {
    if (!streamFailed) return;
    const onFocus = () => {
      setStreamFailed(false);
      setStreamReady(false);
      setStreamNonce((n) => n + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [streamFailed]);
  // Reset stream state cleanly whenever switching apps
  useEffect(() => {
    setIconFailed(false);
    setStreamReady(false);
    setStreamFailed(false);
    setFallbackImg(null);
    setError(null);
    setLoading(true);
    setStreamNonce((n) => n + 1);
  }, [target.targetId]);

  const handleReconnect = () => {
    setStreamReady(false);
    setStreamFailed(false);
    setFallbackImg(null);
    setError(null);
    setLoading(true);
    setStreamNonce((n) => n + 1);
  };

  const handleJumpNative = () => {
    if (!parsed) return;
    void api.focusCuaWindow(parsed.pid, parsed.windowId).catch(() => {});
  };

  return (
    <div className="cua-app-stage">
      <div className="cua-app-stage-bar">
        <div className="cua-app-stage-ident">
          {parsed && !iconFailed ? (
            <img
              className="cua-app-stage-icon"
              src={`/api/surfaces/cua-desktop/icon?pid=${parsed.pid}`}
              alt=""
              onError={() => setIconFailed(true)}
            />
          ) : (
            <MonitorIcon size={17} className="cua-app-stage-icon-fallback" />
          )}
          <span className="cua-app-stage-name">{appName}</span>
          <span
            className={`sidebar-web-state-dot ${streamReady && isLive ? "alive" : "sleeping"}`}
            title={
              !isLive
                ? "该窗口在另一个桌面，系统已暂停其画面；显示的是最后一帧。固定到 Disbot 或点击切过去可看最新"
                : streamReady
                  ? "实时画面"
                  : "正在连接实时画面"
            }
            aria-hidden="true"
          />
          {windowTitle && <span className="cua-app-stage-sub">{windowTitle}</span>}
          {isAgentOccupied && <span className="sidebar-agent-tag">Agent 占用</span>}
        </div>
        <div className="cua-app-stage-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={handleReconnect}
            title="重连实时画面"
          >
            <RefreshIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleJumpNative}
            title="直接切到系统原生窗口"
          >
            <ExternalLinkIcon size={12} />
            <span>切到原软件</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="关闭预览"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div
        ref={bodyRef}
        className={`cua-app-stage-body ${isLive ? "" : "stale"}`}
        role="button"
        tabIndex={0}
        onClick={handleJumpNative}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleJumpNative();
          }
        }}
        title="点击任意位置直接切到系统原生窗口"
      >
        {streamUrl && !streamFailed ? (
          <>
            <img
              key={streamUrl}
              ref={imgRef}
              className="cua-app-stage-img"
              src={streamUrl}
              alt={appName}
              draggable={false}
              style={streamReady ? undefined : { opacity: 0, position: "absolute" }}
              onLoad={() => {
                setStreamReady(true);
                setLoading(false);
                setError(null);
              }}
              onError={(e) => {
                // Ignore abort errors from a previously unmounted stream URL
                if (!e.currentTarget.getAttribute("src")) return;
                setStreamFailed(true);
                setStreamReady(false);
                void fetchFallbackPng();
              }}
            />
            {!streamReady && loading && (
              <div className="cua-app-stage-empty">正在连接 {appName} 实时画面…</div>
            )}
          </>
        ) : fallbackImg ? (
          <img
            className="cua-app-stage-img"
            src={fallbackImg}
            alt={appName}
            draggable={false}
          />
        ) : loading ? (
          <div className="cua-app-stage-empty">正在读取 {appName} 画面…</div>
        ) : (
          <div className="cua-app-stage-empty">
            <div>{error || "当前窗口未显示画面（可能已最小化或隐藏）"}</div>
            <div style={{ fontSize: 12.5, color: "var(--text-4)", marginTop: 4 }}>
              点击此处可直接唤起系统原生 {appName}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
