import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { SurfaceBinding, SurfaceTarget, Thread } from "@pilot/contracts";
import { api, readSavedConsumerPhoneName, type ConsumerPhoneStatus, type PhoneStatusResponse } from "../api";
import { resolvePhoneGeometry } from "../lib/phoneDeviceSpecs";
import { CloseIcon, ExternalLinkIcon, LockIcon, MaximizeIcon, MonitorIcon, PhoneIcon, StopSquareIcon } from "./Icons";

const PIP_POS_STORAGE_KEY = "disbot.cuaPip.pos";
const PIP_VIEWPORT_MARGIN = 12;

interface PipPos {
  x: number;
  y: number;
}

function clampPipPos(x: number, y: number, width: number, height: number): PipPos {
  const maxX = Math.max(PIP_VIEWPORT_MARGIN, window.innerWidth - width - PIP_VIEWPORT_MARGIN);
  const maxY = Math.max(PIP_VIEWPORT_MARGIN, window.innerHeight - height - PIP_VIEWPORT_MARGIN);
  return {
    x: Math.round(Math.min(Math.max(x, PIP_VIEWPORT_MARGIN), maxX)),
    y: Math.round(Math.min(Math.max(y, PIP_VIEWPORT_MARGIN), maxY)),
  };
}

function loadSavedPipPos(): PipPos | null {
  try {
    const raw = window.localStorage.getItem(PIP_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PipPos>;
    if (typeof parsed?.x === "number" && Number.isFinite(parsed.x) && typeof parsed?.y === "number" && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function savePipPos(pos: PipPos | null) {
  try {
    if (pos === null) {
      window.localStorage.removeItem(PIP_POS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PIP_POS_STORAGE_KEY, JSON.stringify(pos));
    }
  } catch {
    // ignore storage errors
  }
}

function resolveAgentOwnerThread(rawOwner: string | null | undefined, threads: Thread[]): {
  label: string | null;
  thread: Thread | null;
} {
  if (!rawOwner || rawOwner === "disbot-ui") return { label: null, thread: null };
  const stripped = rawOwner.replace(/^disbot:/i, "").trim();
  const matched =
    threads.find((t) => t.id === stripped || t.id.startsWith(stripped) || stripped.startsWith(t.id)) ??
    null;
  if (matched) {
    return { label: matched.title || matched.id, thread: matched };
  }
  return { label: stripped || rawOwner, thread: null };
}

function PipDragGripIcon() {
  return (
    <svg
      className="agent-cua-pip-grip"
      width="8"
      height="12"
      viewBox="0 0 8 12"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="2" cy="2" r="1.1" />
      <circle cx="6" cy="2" r="1.1" />
      <circle cx="2" cy="6" r="1.1" />
      <circle cx="6" cy="6" r="1.1" />
      <circle cx="2" cy="10" r="1.1" />
      <circle cx="6" cy="10" r="1.1" />
    </svg>
  );
}

function parseCuaTargetId(targetId: string): { pid: number; windowId: number } | null {
  const m = /^cua:(\d+):(\d+)$/.exec(targetId);
  if (!m) return null;
  return { pid: Number(m[1]), windowId: Number(m[2]) };
}

function bindingToTarget(binding: SurfaceBinding): SurfaceTarget {
  return {
    targetId: binding.targetId,
    kind: "desktop",
    location: binding.location,
    renderMode: binding.renderMode,
    hostLabel: `${binding.hostLabel || binding.title} · 当前桌面`,
    title: binding.title,
    orientation: binding.orientation,
    loggedInSession: true,
  };
}

interface PipCardProps {
  thread: Thread;
  binding: SurfaceBinding;
  onExpand: (target: SurfaceTarget) => void;
  onDismiss: (bindingId: string) => void;
  onHeaderDoubleClick?: () => void;
}

function AgentCuaPipCard({ thread, binding, onExpand, onDismiss, onHeaderDoubleClick }: PipCardProps) {
  const parsed = parseCuaTargetId(binding.targetId);
  const [iconFailed, setIconFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const appName = binding.title.includes(" — ")
    ? binding.title.slice(0, binding.title.indexOf(" — "))
    : binding.title;

  const streamUrl = parsed
    ? `/api/surfaces/cua-desktop/stream?windowId=${parsed.windowId}&scale=1&slot=${encodeURIComponent(`pip:${parsed.windowId}`)}`
    : null;

  useEffect(() => {
    const el = imgRef.current;
    return () => {
      if (el) el.src = "";
    };
  }, [streamUrl]);

  if (!parsed || !streamUrl) return null;

  return (
    <div className="agent-cua-pip" role="region" aria-label={`Agent 正在操作 ${appName}`}>
      <div
        className="agent-cua-pip-head cua-pip-head"
        onDoubleClick={onHeaderDoubleClick}
        title="拖动移动悬浮窗 · 双击恢复默认位置"
      >
        <div className="agent-cua-pip-ident">
          <PipDragGripIcon />
          {!iconFailed ? (
            <img
              className="agent-cua-pip-icon"
              src={`/api/surfaces/cua-desktop/icon?pid=${parsed.pid}`}
              alt=""
              onError={() => setIconFailed(true)}
            />
          ) : (
            <MonitorIcon size={14} className="sidebar-web-icon-fallback" />
          )}
          <span className="agent-cua-pip-title">{appName}</span>
          <span className="sidebar-web-state-dot alive" aria-hidden="true" />
          <span className="agent-cua-pip-agent">
            {thread.status === "running" ? `${thread.title} 操作中` : thread.title}
          </span>
        </div>
        <div className="agent-cua-pip-actions">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={() => onExpand(bindingToTarget(binding))}
            title="在主区放大查看"
          >
            <MaximizeIcon size={11} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={() => void api.focusCuaWindow(parsed.pid, parsed.windowId).catch(() => {})}
            title="切到系统原生窗口接管"
          >
            <ExternalLinkIcon size={11} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={() => onDismiss(binding.bindingId)}
            title="收起小窗（Agent 继续在后台运行）"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      </div>
      <div
        className="agent-cua-pip-body"
        role="button"
        tabIndex={0}
        onClick={() => onExpand(bindingToTarget(binding))}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onExpand(bindingToTarget(binding));
          }
        }}
        title="点击放大查看 · 右上角 ↗ 直接切到原软件"
      >
        <img
          key={streamUrl}
          ref={imgRef}
          className="agent-cua-pip-img"
          src={streamUrl}
          alt={appName}
          draggable={false}
          style={ready ? undefined : { opacity: 0, position: "absolute" }}
          onLoad={() => setReady(true)}
        />
        {!ready && <div className="agent-cua-pip-loading">连接 {appName} 实时画面…</div>}
      </div>
    </div>
  );
}

interface PhonePipCardProps {
  phoneStatus?: PhoneStatusResponse | null;
  consumerStatus?: ConsumerPhoneStatus | null;
  threads: Thread[];
  hasRunningThread?: boolean;
  postTaskIdle?: boolean;
  onExpand: () => void;
  onTakeover: () => Promise<void> | void;
  onHandback: () => Promise<void> | void;
  onSetMacControl?: (enabled: boolean) => Promise<void> | void;
  onStop?: () => Promise<void> | void;
  onDismiss: () => void;
  onHeaderDoubleClick?: () => void;
}

function AgentPhonePipCard({
  phoneStatus = null,
  consumerStatus = null,
  threads,
  hasRunningThread = false,
  postTaskIdle = false,
  onExpand,
  onTakeover,
  onHandback,
  onSetMacControl,
  onStop,
  onDismiss,
  onHeaderDoubleClick,
}: PhonePipCardProps) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [liveSize, setLiveSize] = useState<{ w: number; h: number } | null>(null);
  const [tapRipple, setTapRipple] = useState<{ id: number; xPct: number; yPct: number } | null>(
    null,
  );
  const imgRef = useRef<HTMLImageElement | null>(null);
  const tapStartRef = useRef<{
    clientX: number;
    clientY: number;
    normX: number;
    normY: number;
  } | null>(null);

  const isConsumer = Boolean(consumerStatus && !phoneStatus);
  const savedConsumerName = readSavedConsumerPhoneName();
  const devInfo = phoneStatus?.device || phoneStatus?.status?.device || null;
  const deviceName = isConsumer
    ? consumerStatus?.btConnectedDeviceName ||
      consumerStatus?.lastKnownDeviceName ||
      consumerStatus?.peerDeviceName ||
      savedConsumerName ||
      "已配对 iPhone"
    : devInfo?.name || "iPhone";
  const rawOwner = isConsumer
    ? consumerStatus?.agentOwner || null
    : phoneStatus?.status?.owner || null;
  const ownerInfo = resolveAgentOwnerThread(rawOwner, threads);
  const owner = ownerInfo.label;
  const rawPausedOwner = isConsumer
    ? consumerStatus?.agentPausedByHuman
      ? consumerStatus.agentOwner
      : null
    : phoneStatus?.status?.paused_owner || null;
  const pausedOwnerInfo = resolveAgentOwnerThread(rawPausedOwner, threads);
  const pausedOwner = pausedOwnerInfo.label;
  const isHumanTakeover = isConsumer
    ? Boolean(consumerStatus?.agentPausedByHuman)
    : Boolean(phoneStatus?.status?.human_takeover);
  const isAgentDriving = isConsumer
    ? Boolean(!isHumanTakeover && (consumerStatus?.controlOwner === "agent" || Boolean(owner)))
    : Boolean(
        !isHumanTakeover && (phoneStatus?.status?.control_owner === "agent" || Boolean(owner)),
      );
  const isOwnerThreadRunning = ownerInfo.thread
    ? ownerInfo.thread.status === "running"
    : hasRunningThread;
  const isRedacted = Boolean(
    !isConsumer &&
      (phoneStatus?.status?.capture_redacted || (phoneStatus?.status?.screen_private_secs ?? 0) > 0),
  );
  const consumerScreenStreaming = Boolean(
    consumerStatus?.screenChannel?.streaming ?? consumerStatus?.iosBroadcastStreaming,
  );
  const consumerScreenStalled = Boolean(
    isConsumer &&
      (consumerStatus?.screenState === "stalled" ||
        (consumerScreenStreaming &&
          typeof consumerStatus?.lastFrameAgeMs === "number" &&
          consumerStatus.lastFrameAgeMs > 15_000)),
  );
  const consumerBtConnected = Boolean(
    consumerStatus?.controlChannel?.connected ?? consumerStatus?.btHidConnected,
  );
  const consumerBtSuspended = Boolean(
    isConsumer &&
      consumerBtConnected &&
      (consumerStatus?.btHidSuspended ||
        consumerStatus?.controlChannel?.suspended ||
        consumerStatus?.btState === "suspended"),
  );
  const consumerHasPaired = Boolean(
    isConsumer &&
      (consumerStatus?.hasPairedDevice ||
        consumerScreenStreaming ||
        consumerBtConnected ||
        (consumerStatus?.hasPairedDevice !== false && Boolean(savedConsumerName))),
  );
  const consumerMacControlActive = Boolean(isConsumer && consumerStatus?.macControlActive);
  const consumerStandby = Boolean(
    isConsumer &&
      consumerHasPaired &&
      consumerStatus?.btState === "standby" &&
      !isAgentDriving &&
      !consumerMacControlActive,
  );
  const consumerDisconnectedPaired = Boolean(
    isConsumer &&
      consumerHasPaired &&
      !consumerBtConnected &&
      !consumerScreenStreaming &&
      !consumerStandby,
  );
  const consumerBtDroppedWhileStreaming = Boolean(
    isConsumer &&
      consumerHasPaired &&
      consumerScreenStreaming &&
      !consumerBtConnected &&
      !consumerStandby,
  );
  const geom = resolvePhoneGeometry({
    productType: isConsumer ? undefined : devInfo?.product_type,
    model: isConsumer ? undefined : devInfo?.model,
    screenWidth: isConsumer
      ? consumerStatus?.logicalWidth || 402
      : phoneStatus?.status?.screen_width,
    screenHeight: isConsumer
      ? consumerStatus?.logicalHeight || 874
      : phoneStatus?.status?.screen_height,
    liveNaturalWidth: liveSize?.w,
    liveNaturalHeight: liveSize?.h,
  });

  const consumerStreamPath = consumerStatus?.streamUrl || "/api/phone/consumer/stream";
  const streamUrl = isConsumer
    ? consumerStreamPath
    : "/api/phone/stream?streamId=disbot-pip&mode=low";

  useEffect(() => {
    const el = imgRef.current;
    return () => {
      if (el) el.src = "";
    };
  }, [streamUrl]);

  const canDirectControl = Boolean(
    !isAgentDriving &&
      !consumerBtSuspended &&
      !consumerScreenStalled &&
      (isConsumer
        ? consumerScreenStreaming && consumerBtConnected
        : Boolean(phoneStatus?.status?.drivable)),
  );

  const getNormalizedImgCoords = useCallback((clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    let left = rect.left;
    let top = rect.top;
    let width = rect.width;
    let height = rect.height;
    if (el.naturalWidth > 0 && el.naturalHeight > 0) {
      const imgRatio = el.naturalWidth / el.naturalHeight;
      const boxRatio = rect.width / rect.height;
      if (Math.abs(imgRatio - boxRatio) > 0.0005) {
        if (imgRatio > boxRatio) {
          height = rect.width / imgRatio;
          top = rect.top + (rect.height - height) / 2;
        } else {
          width = rect.height * imgRatio;
          left = rect.left + (rect.width - width) / 2;
        }
      }
    }
    return {
      x: Math.max(0, Math.min(1, (clientX - left) / width)),
      y: Math.max(0, Math.min(1, (clientY - top) / height)),
    };
  }, []);

  const handleScreenPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !canDirectControl) return;
      const norm = getNormalizedImgCoords(e.clientX, e.clientY);
      if (!norm) return;
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      tapStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        normX: norm.x,
        normY: norm.y,
      };
    },
    [canDirectControl, getNormalizedImgCoords],
  );

  const handleScreenPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const start = tapStartRef.current;
      tapStartRef.current = null;
      if (!start || !canDirectControl) return;
      e.stopPropagation();
      const normEnd = getNormalizedImgCoords(e.clientX, e.clientY) ?? {
        x: start.normX,
        y: start.normY,
      };
      const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);
      if (dist < 8) {
        const rx = Number(normEnd.x.toFixed(4));
        const ry = Number(normEnd.y.toFixed(4));
        const id = Date.now() + Math.random();
        setTapRipple({ id, xPct: rx * 100, yPct: ry * 100 });
        window.setTimeout(() => {
          setTapRipple((prev) => (prev && prev.id === id ? null : prev));
        }, 360);
        if (isConsumer) {
          void api
            .sendConsumerPointer({ action: "tap", x: rx, y: ry, actor: "human", fast: true })
            .catch(() => {});
        } else {
          void api.sendPhoneInput({ type: "tap", x: rx, y: ry }).catch(() => {});
        }
      } else {
        const x1 = Number(start.normX.toFixed(4));
        const y1 = Number(start.normY.toFixed(4));
        const x2 = Number(normEnd.x.toFixed(4));
        const y2 = Number(normEnd.y.toFixed(4));
        if (isConsumer) {
          void api
            .sendConsumerPhoneInput({ action: "swipe", x: x1, y: y1, x2, y2, actor: "human", fast: true })
            .catch(() => {});
        } else {
          void api
            .sendPhoneInput({ type: "swipe", x1, y1, x2, y2, duration: 0.2 })
            .catch(() => {});
        }
      }
    },
    [canDirectControl, getNormalizedImgCoords, isConsumer],
  );

  const statusText = consumerDisconnectedPaired
    ? "⚠ 手机已超出范围或断开 · 靠近自动恢复"
    : consumerScreenStalled
      ? "⚠ 画面信号中断 · 等待恢复"
      : consumerBtSuspended
        ? "已锁屏 · 请 Face ID 解锁"
        : isHumanTakeover
          ? `已接管 · ${pausedOwner || "AI"} 暂停`
          : isAgentDriving
            ? isOwnerThreadRunning
              ? `✦ AI 正在占用操控手机`
              : `✦ AI (${owner || "Agent"}) 占用中`
            : consumerStandby
              ? postTaskIdle
                ? "✓ 任务完成 · 已归还手机键盘"
                : "📱 手机自由使用 · 已归还键盘"
              : consumerMacControlActive && consumerBtConnected
                ? "⌨️ 电脑键鼠接管中"
                : consumerBtDroppedWhileStreaming
                  ? "⚠ 蓝牙已断开（距离过远）· 靠近自动重连"
                  : isConsumer && !consumerBtConnected
                    ? "仅观看 · 实时画面"
                    : hasRunningThread
                      ? "实时画面 · 运行中"
                      : postTaskIdle && canDirectControl
                        ? "✓ 任务已完成 · 可直接点击画面操作"
                        : canDirectControl
                          ? "✓ 已就绪 · 可直接点击画面操作"
                          : "实时画面 · 在线";
  const isWarnStatus = Boolean(
    consumerDisconnectedPaired ||
      consumerScreenStalled ||
      consumerBtSuspended ||
      consumerBtDroppedWhileStreaming,
  );

  return (
    <div
      className={`agent-cua-pip agent-phone-pip${isAgentDriving ? " agent-driving" : ""}`}
      role="region"
      aria-label={`真机实时画面 ${deviceName}`}
    >
      <div
        className="agent-cua-pip-head cua-pip-head"
        onDoubleClick={onHeaderDoubleClick}
        title="拖动移动悬浮窗 · 双击恢复默认右下角位置"
      >
        <div className="agent-cua-pip-ident">
          <PipDragGripIcon />
          <PhoneIcon size={13} className="sidebar-web-icon-fallback" />
          <span className="agent-cua-pip-title" title={deviceName}>
            {deviceName}
          </span>
          <span
            className={`sidebar-web-state-dot ${isWarnStatus ? "warn" : isOwnerThreadRunning ? "alive" : "sleeping"}`}
            aria-hidden="true"
          />
        </div>
        <div className="agent-cua-pip-actions">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={onExpand}
            title="展开手机主视图"
          >
            <MaximizeIcon size={11} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={onDismiss}
            title="收起手机悬浮窗"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      </div>

      <div className={`agent-phone-pip-subbar${isWarnStatus ? " warn" : ""}`}>
        <span className="agent-cua-pip-agent" title={consumerStatus?.disconnectReason || statusText}>
          {statusText}
        </span>
        <div className="agent-cua-pip-actions">
          {isAgentDriving ? (
            <>
              {isOwnerThreadRunning && onStop && (
                <button
                  type="button"
                  className="agent-phone-pip-stop"
                  disabled={busy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    try {
                      await onStop();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  title="立即停止正在操控手机的 AI"
                >
                  <StopSquareIcon size={9} />
                  <span>中止</span>
                </button>
              )}
              <button
                type="button"
                className="agent-phone-pip-release"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onTakeover();
                    onExpand();
                  } finally {
                    setBusy(false);
                  }
                }}
                title="立刻接管真机并展开主视图（不断开 Wi-Fi 画面）"
              >
                接管
              </button>
            </>
          ) : isHumanTakeover ? (
            <>
              <button
                type="button"
                className="agent-phone-pip-release"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onHandback();
                  } finally {
                    setBusy(false);
                  }
                }}
                title="将控制权交回给 Agent 继续执行"
              >
                交回
              </button>
              <button
                type="button"
                className="agent-phone-pip-expand-btn"
                onClick={onExpand}
                title="展开手机主视图继续手动操作"
              >
                展开
              </button>
            </>
          ) : (
            <>
              {hasRunningThread && onStop && (
                <button
                  type="button"
                  className="agent-phone-pip-stop"
                  disabled={busy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    try {
                      await onStop();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  title="立即中止正在运行的 Agent"
                >
                  <StopSquareIcon size={9} />
                  <span>中止</span>
                </button>
              )}
              {isConsumer && consumerStandby && onSetMacControl && (
                <button
                  type="button"
                  className="agent-phone-pip-release"
                  disabled={busy}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    try {
                      await onSetMacControl(true);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  title="按需连接蓝牙键鼠（~1 秒）开始电脑操控"
                >
                  {busy ? "连接中…" : "电脑接管"}
                </button>
              )}
              {isConsumer && consumerMacControlActive && consumerBtConnected && onSetMacControl && (
                <button
                  type="button"
                  className="agent-phone-pip-release"
                  disabled={busy}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    try {
                      await onSetMacControl(false);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  title="立即归还手机原生软键盘与触控"
                >
                  {busy ? "归还中…" : "归还手机"}
                </button>
              )}
              <button
                type="button"
                className="agent-phone-pip-expand-btn"
                onClick={onExpand}
                title="展开手机主视图"
              >
                展开
              </button>
            </>
          )}
        </div>
      </div>

      {consumerBtSuspended && (
        <div className="agent-phone-pip-locked-bar" role="status">
          <LockIcon size={11} />
          <span>手机当前已锁屏 · 请 Face ID 解锁手机屏幕</span>
        </div>
      )}

      <div
        className={`agent-cua-pip-body agent-phone-pip-body${canDirectControl ? " direct-control" : ""}${consumerDisconnectedPaired ? " disconnected-compact" : ""}`}
        style={
          consumerDisconnectedPaired
            ? undefined
            : { aspectRatio: `${geom.aspectWidth} / ${geom.aspectHeight}` }
        }
        role="button"
        tabIndex={0}
        onPointerDown={handleScreenPointerDown}
        onPointerUp={handleScreenPointerUp}
        onPointerCancel={() => {
          tapStartRef.current = null;
        }}
        onClick={(e) => {
          if (canDirectControl) {
            e.stopPropagation();
            return;
          }
          onExpand();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onExpand();
          }
        }}
        title={
          consumerDisconnectedPaired
            ? "手机已超出连接范围或已断开 · 点击查看重连详情"
            : canDirectControl
              ? "可直接点击或滑动操控手机 · 点右上角「展开」进入大屏"
              : `点击展开完整真机交互视图 (${geom.logicalWidth}×${geom.logicalHeight})`
        }
      >
        {consumerDisconnectedPaired ? (
          <div className="agent-phone-pip-disconnected">
            <span className="phone-stalled-dot" aria-hidden="true" />
            <div className="agent-phone-pip-disconnected-title">
              手机已超出连接范围或已断开
            </div>
            <div className="agent-phone-pip-disconnected-sub">
              靠近电脑自动恢复，点右上角 × 可收起
            </div>
          </div>
        ) : isConsumer && !consumerScreenStreaming ? (
          <div className="agent-cua-pip-loading">
            iPhone 屏幕共享未开启 · 点击展开查看指引
          </div>
        ) : (
          <>
            <img
              ref={imgRef}
              className={`agent-cua-pip-img${consumerScreenStalled ? " stalled" : ""}`}
              src={streamUrl}
              alt={deviceName}
              decoding="async"
              draggable={false}
              style={ready ? undefined : { opacity: 0, position: "absolute" }}
              onLoad={(e) => {
                setReady(true);
                const el = e.currentTarget;
                if (el.naturalWidth > 40 && el.naturalHeight > 40) {
                  setLiveSize((prev) =>
                    prev && prev.w === el.naturalWidth && prev.h === el.naturalHeight
                      ? prev
                      : { w: el.naturalWidth, h: el.naturalHeight },
                  );
                }
              }}
            />
            {!ready && <div className="agent-cua-pip-loading">连接真机画面…</div>}
            {consumerScreenStalled && (
              <div className="agent-phone-pip-stalled">
                画面信号中断 · 等待恢复…
              </div>
            )}
            {tapRipple && (
              <span
                key={tapRipple.id}
                className="agent-phone-pip-ripple"
                style={{ left: `${tapRipple.xPct}%`, top: `${tapRipple.yPct}%` }}
                aria-hidden="true"
              />
            )}
          </>
        )}
        {isRedacted && (
          <div className="agent-phone-pip-redacted">隐私画面已自动遮挡</div>
        )}
      </div>
    </div>
  );
}

interface AgentCuaPipDockProps {
  threads: Thread[];
  activeCuaTargetId: string | null;
  onExpandTarget: (target: SurfaceTarget) => void;
  phoneStatus?: PhoneStatusResponse | null;
  consumerStatus?: ConsumerPhoneStatus | null;
  isPhoneStageOpen?: boolean;
  activeThreadHasPhoneCua?: boolean;
  phonePipWakeNonce?: number;
  onOpenPhoneStage?: () => void;
  onTakeoverPhone?: () => Promise<void> | void;
  onHandbackPhone?: () => Promise<void> | void;
  onTakeoverConsumerPhone?: () => Promise<void> | void;
  onHandbackConsumerPhone?: () => Promise<void> | void;
  onSetConsumerMacControl?: (enabled: boolean) => Promise<void> | void;
  onStopPhoneAgent?: () => Promise<void> | void;
}

/**
 * Phone-use style floating live PiP dock: whenever an Agent occupies a native macOS app
 * OR an Agent session owns/pauses/finishes on the physical iPhone (DeviceKit or Consumer Mode)
 * while viewing another stage, floats compact draggable real-time mini-windows and stays open
 * after the task finishes until explicitly closed with × or the phone disconnects.
 */
export function AgentCuaPipDock({
  threads,
  activeCuaTargetId,
  onExpandTarget,
  phoneStatus = null,
  consumerStatus = null,
  isPhoneStageOpen = false,
  activeThreadHasPhoneCua = false,
  phonePipWakeNonce = 0,
  onOpenPhoneStage,
  onTakeoverPhone,
  onHandbackPhone,
  onTakeoverConsumerPhone,
  onHandbackConsumerPhone,
  onSetConsumerMacControl,
  onStopPhoneAgent,
}: AgentCuaPipDockProps) {
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [phoneDismissed, setPhoneDismissed] = useState(false);
  const [phonePipPinned, setPhonePipPinned] = useState(false);
  const [taskJustCompleted, setTaskJustCompleted] = useState(false);
  const prevAgentActiveRef = useRef(false);
  const prevWakeNonceRef = useRef(phonePipWakeNonce);
  const [pipPos, setPipPos] = useState<PipPos | null>(loadSavedPipPos);
  const [dragging, setDragging] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
    width: number;
    height: number;
    moved: boolean;
    lastPos: PipPos;
  } | null>(null);

  const resetPipPos = useCallback(() => {
    setPipPos(null);
    savePipPos(null);
  }, []);

  const handleDockPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Allow dragging on header (.cua-pip-head / .agent-cua-pip-head), subbar, or non-interactive bezel chrome,
    // while skipping interactive buttons, links, inputs, and the clickable live screen body.
    if (target.closest("button, a, input, select, textarea, .agent-cua-pip-body")) return;
    const dockEl = dockRef.current;
    if (!dockEl) return;
    const rect = dockEl.getBoundingClientRect();
    e.preventDefault();
    try {
      dockEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unavailable
    }
    const initialPos = clampPipPos(rect.left, rect.top, rect.width, rect.height);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width: rect.width,
      height: rect.height,
      moved: false,
      lastPos: initialPos,
    };
    setDragging(true);
  }, []);

  const handleDockPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startClientX;
    const dy = e.clientY - st.startClientY;
    if (!st.moved && Math.hypot(dx, dy) < 2) return;
    st.moved = true;
    const next = clampPipPos(st.startLeft + dx, st.startTop + dy, st.width, st.height);
    st.lastPos = next;
    setPipPos(next);
  }, []);

  const finishDockDrag = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    const dockEl = dockRef.current;
    if (dockEl) {
      try {
        if (dockEl.hasPointerCapture(e.pointerId)) {
          dockEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    if (st.moved) {
      savePipPos(st.lastPos);
    }
  }, []);

  // Re-clamp persisted position whenever window resizes or dock size changes
  useEffect(() => {
    if (!pipPos) return;
    const reclamp = () => {
      const rect = dockRef.current?.getBoundingClientRect();
      const w = rect?.width || 224;
      const h = rect?.height || 440;
      setPipPos((prev) => {
        if (!prev) return prev;
        const clamped = clampPipPos(prev.x, prev.y, w, h);
        if (clamped.x === prev.x && clamped.y === prev.y) return prev;
        savePipPos(clamped);
        return clamped;
      });
    };
    reclamp();
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, [Boolean(pipPos)]);

  const hasRunningThread = useMemo(
    () => threads.some((t) => t.status === "running"),
    [threads],
  );

  // DeviceKit Pro phone session
  const phoneDrivable = Boolean(phoneStatus?.status?.drivable);
  const rawPhoneOwner = phoneStatus?.status?.owner ?? null;
  const phoneOwner = rawPhoneOwner && rawPhoneOwner !== "disbot-ui" ? rawPhoneOwner : null;
  const phoneHumanTakeover = Boolean(phoneStatus?.status?.human_takeover);
  const hasPhoneAgentSession = Boolean(phoneOwner) || phoneHumanTakeover;

  // Consumer Wireless (Wi-Fi + Bluetooth HID) phone session
  const consumerStreaming = Boolean(
    consumerStatus?.screenChannel?.streaming ?? consumerStatus?.iosBroadcastStreaming,
  );
  const consumerBtConnected = Boolean(
    consumerStatus?.controlChannel?.connected ?? consumerStatus?.btHidConnected,
  );
  const consumerConnected = Boolean(
    consumerStreaming ||
      consumerBtConnected ||
      consumerStatus?.iosAppConnected ||
      consumerStatus?.screenChannel?.connected,
  );
  const savedConsumerName = readSavedConsumerPhoneName();
  const consumerHasPaired = Boolean(
    consumerStatus?.hasPairedDevice ||
      consumerConnected ||
      (consumerStatus?.hasPairedDevice !== false && Boolean(savedConsumerName)),
  );
  const rawConsumerOwner = consumerStatus?.agentOwner ?? null;
  const consumerOwner =
    rawConsumerOwner && rawConsumerOwner !== "disbot-ui" ? rawConsumerOwner : null;
  const consumerAgentActive = Boolean(
    consumerStatus?.controlOwner === "agent" ||
      Boolean(consumerOwner) ||
      Boolean(consumerStatus?.agentPausedByHuman) ||
      (hasRunningThread && (consumerStreaming || consumerBtConnected)),
  );
  const anyAgentActive = Boolean(hasPhoneAgentSession || consumerAgentActive);
  const anyPhoneConnected = Boolean(phoneDrivable || consumerConnected);
  const anyPhoneKnown = Boolean(anyPhoneConnected || consumerHasPaired);

  // Sticky PiP lifecycle:
  // 1) Pin open once an Agent uses the phone OR the active thread has phone CUA history while connected.
  // 2) Keep open after the task finishes (controlOwner -> "human", status -> "idle") AND show compact amber
  //    out-of-range/disconnected feedback if a pinned paired phone disconnects, instead of vanishing silently!
  // 3) Only unpin if no paired device exists (e.g. forgotten); only hide on explicit × click.
  // 4) Re-open automatically if a new phone task starts (wakeNonce / new Agent ownership).
  useEffect(() => {
    if (!anyPhoneKnown) {
      setPhonePipPinned(false);
      setPhoneDismissed(false);
      setTaskJustCompleted(false);
      prevAgentActiveRef.current = false;
      return;
    }
    if (anyPhoneConnected && (anyAgentActive || activeThreadHasPhoneCua)) {
      setPhonePipPinned(true);
    }
    if (anyAgentActive && !prevAgentActiveRef.current) {
      // Fresh Agent task started -> re-open even if user previously clicked ×
      setPhoneDismissed(false);
      setTaskJustCompleted(false);
    } else if (!anyAgentActive && prevAgentActiveRef.current) {
      // Agent task just finished -> keep PiP open and show completion hint!
      setTaskJustCompleted(true);
    }
    prevAgentActiveRef.current = anyAgentActive;
  }, [anyPhoneKnown, anyPhoneConnected, anyAgentActive, activeThreadHasPhoneCua]);

  useEffect(() => {
    if (phonePipWakeNonce > prevWakeNonceRef.current) {
      prevWakeNonceRef.current = phonePipWakeNonce;
      if (anyPhoneKnown) {
        setPhonePipPinned(true);
        setPhoneDismissed(false);
        setTaskJustCompleted(false);
      }
    }
  }, [phonePipWakeNonce, anyPhoneKnown]);

  const activeItems = useMemo(() => {
    const out: Array<{ thread: Thread; binding: SurfaceBinding }> = [];
    for (const t of threads) {
      for (const s of t.surfaces) {
        if (s.kind !== "desktop" || s.controlOwner !== "agent") continue;
        if (!parseCuaTargetId(s.targetId)) continue;
        if (activeCuaTargetId && s.targetId === activeCuaTargetId) continue;
        if (dismissedIds[s.bindingId]) continue;
        out.push({ thread: t, binding: s });
      }
    }
    return out.sort((a, b) => b.binding.updatedAt - a.binding.updatedAt).slice(0, 2);
  }, [threads, activeCuaTargetId, dismissedIds]);

  // Clear dismissed state if an Agent releases & later re-acquires a surface
  useEffect(() => {
    const liveIds = new Set(
      threads.flatMap((t) =>
        t.surfaces
          .filter((s) => s.kind === "desktop" && s.controlOwner === "agent")
          .map((s) => s.bindingId),
      ),
    );
    setDismissedIds((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const id of Object.keys(prev)) {
        if (liveIds.has(id)) next[id] = true;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [threads]);

  const shouldStayVisible = Boolean(anyAgentActive || phonePipPinned || activeThreadHasPhoneCua);
  const postTaskIdle = Boolean(!anyAgentActive && (taskJustCompleted || activeThreadHasPhoneCua));

  const showDeviceKitPhonePip = Boolean(
    phoneStatus &&
      phoneDrivable &&
      !isPhoneStageOpen &&
      !phoneDismissed &&
      shouldStayVisible &&
      onOpenPhoneStage,
  );

  const showConsumerPhonePip = Boolean(
    !showDeviceKitPhonePip &&
      consumerStatus &&
      (consumerConnected || (consumerHasPaired && (phonePipPinned || activeThreadHasPhoneCua))) &&
      !isPhoneStageOpen &&
      !phoneDismissed &&
      shouldStayVisible &&
      onOpenPhoneStage,
  );

  const showPhonePip = showDeviceKitPhonePip || showConsumerPhonePip;

  if (activeItems.length === 0 && !showPhonePip) return null;

  return (
    <div
      ref={dockRef}
      className={`agent-cua-pip-dock${dragging ? " dragging" : ""}`}
      style={
        pipPos
          ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, right: "auto", bottom: "auto" }
          : undefined
      }
      onPointerDown={handleDockPointerDown}
      onPointerMove={handleDockPointerMove}
      onPointerUp={finishDockDrag}
      onPointerCancel={finishDockDrag}
    >
      {showDeviceKitPhonePip && phoneStatus && onOpenPhoneStage && (
        <AgentPhonePipCard
          key="devicekit-phone-pip"
          phoneStatus={phoneStatus}
          threads={threads}
          hasRunningThread={hasRunningThread}
          postTaskIdle={postTaskIdle}
          onExpand={onOpenPhoneStage}
          onTakeover={() => onTakeoverPhone?.()}
          onHandback={() => onHandbackPhone?.()}
          onStop={onStopPhoneAgent}
          onDismiss={() => setPhoneDismissed(true)}
          onHeaderDoubleClick={resetPipPos}
        />
      )}
      {showConsumerPhonePip && consumerStatus && onOpenPhoneStage && (
        <AgentPhonePipCard
          key="consumer-phone-pip"
          consumerStatus={consumerStatus}
          threads={threads}
          hasRunningThread={hasRunningThread}
          postTaskIdle={postTaskIdle}
          onExpand={onOpenPhoneStage}
          onTakeover={() => onTakeoverConsumerPhone?.()}
          onHandback={() => onHandbackConsumerPhone?.()}
          onSetMacControl={onSetConsumerMacControl}
          onStop={onStopPhoneAgent}
          onDismiss={() => setPhoneDismissed(true)}
          onHeaderDoubleClick={resetPipPos}
        />
      )}
      {activeItems.map(({ thread, binding }) => (
        <AgentCuaPipCard
          key={binding.bindingId}
          thread={thread}
          binding={binding}
          onExpand={onExpandTarget}
          onDismiss={(id) => setDismissedIds((prev) => ({ ...prev, [id]: true }))}
          onHeaderDoubleClick={resetPipPos}
        />
      ))}
    </div>
  );
}
