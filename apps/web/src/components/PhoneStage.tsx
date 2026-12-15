import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "@pilot/contracts";
import type {
  ConsumerPhoneInput,
  ConsumerPhoneStatus,
  DevicesSnapshot,
  PairingSessionPublic,
  PhoneAppItem,
  PhoneStatusResponse,
} from "../api.js";
import { api, readSavedConsumerPhoneName } from "../api.js";
import { resolvePhoneGeometry } from "../lib/phoneDeviceSpecs.js";
import {
  ArrowLeftIcon,
  CameraIcon,
  CheckIcon,
  CloseIcon,
  HandControlIcon,
  HomeIcon,
  KeyboardIcon,
  LockIcon,
  MonitorIcon,
  PhoneIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarLeftIcon,
  SparkleThinIcon,
  StopSquareIcon,
} from "./Icons.js";

function CrosshairIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.5" />
      <path d="M8 1.75v2.25M8 12v2.25M1.75 8H4M12 8h2.25" />
    </svg>
  );
}

function WifiSignalIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2.2 6.6a8.2 8.2 0 0 1 11.6 0" />
      <path d="M4.6 9.1a4.8 4.8 0 0 1 6.8 0" />
      <circle cx="8" cy="11.8" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  );
}

type ConnectionMode = "consumer" | "devicekit";

const PHONE_CONNECTION_MODE_KEY = "disbot.phone.connectionMode";

function readInitialConnectionMode(): ConnectionMode {
  try {
    const saved = window.localStorage.getItem(PHONE_CONNECTION_MODE_KEY);
    if (saved === "devicekit" || saved === "consumer") return saved;
  } catch {
    // ignore storage access issues
  }
  return "consumer";
}

// MIT Snouzy/glisse Response curve: cancels macOS + iOS double pointer acceleration
// while preserving direction (reference = 10 pt, linearity = 0.75).
function applyGlisseResponse(
  dx: number,
  dy: number,
  gain = 0.48,
  linearity = 0.75,
): { dx: number; dy: number } {
  const norm = Math.hypot(dx, dy);
  if (norm <= 0) return { dx: 0, dy: 0 };
  const ref = 10;
  const shaped = linearity >= 0.999 ? norm : ref * Math.pow(norm / ref, linearity);
  const k = (gain * shaped) / norm;
  return { dx: dx * k, dy: dy * k };
}

function mapConsumerKeyName(name: string): string {
  const lower = name.toLowerCase();
  const table: Record<string, string> = {
    return: "Enter",
    enter: "Enter",
    backspace: "Backspace",
    clear: "Backspace",
    forwarddelete: "Delete",
    delete: "Delete",
    tab: "Tab",
    escape: "Escape",
    up: "ArrowUp",
    down: "ArrowDown",
    left: "ArrowLeft",
    right: "ArrowRight",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
  };
  return table[lower] || name;
}

interface PhoneStageProps {
  phoneStatus: PhoneStatusResponse | null;
  devicesSnapshot: DevicesSnapshot | null;
  threads?: Thread[];
  activeAppHint?: PhoneAppItem | null;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onRefreshStatus: () => Promise<void>;
  onRefreshDevices: () => Promise<void>;
  onConnectPhone: () => Promise<void>;
  onReleasePhone: () => Promise<void>;
  onTakeoverPhone: () => Promise<void>;
  onHandbackPhone: () => Promise<void>;
  onClearPhoneOwner: () => Promise<void>;
  onStopPhoneAgent?: () => Promise<void>;
  onForgetConsumerPhone?: () => Promise<void>;
  onSetConsumerMacControl?: (enabled: boolean) => Promise<void>;
  onOpenPairModal: (tab?: "qr" | "runner", targetDeviceId?: string) => void;
  onBindRunner: (deviceId?: string) => Promise<void>;
  onRemoveDevice?: (deviceId: string) => Promise<void>;
  onOpenAssignModal: (app?: PhoneAppItem | null) => void;
  onClose: () => void;
}

interface RippleMark {
  id: number;
  xPct: number;
  yPct: number;
}

export function PhoneStage({
  phoneStatus,
  devicesSnapshot,
  threads = [],
  activeAppHint = null,
  sidebarCollapsed,
  onToggleSidebar,
  onRefreshStatus,
  onRefreshDevices,
  onConnectPhone,
  onReleasePhone,
  onTakeoverPhone,
  onHandbackPhone,
  onClearPhoneOwner,
  onStopPhoneAgent,
  onForgetConsumerPhone,
  onSetConsumerMacControl,
  onOpenPairModal,
  onBindRunner,
  onRemoveDevice,
  onOpenAssignModal,
  onClose,
}: PhoneStageProps) {
  const boundDevices = devicesSnapshot?.devices ?? [];
  const hostDevice = devicesSnapshot?.host ?? null;
  const lanIp = devicesSnapshot?.lanIp ?? null;
  const port = devicesSnapshot?.port ?? 4310;
  const runnerReadiness = devicesSnapshot?.runnerReadiness ?? null;
  const boundRunnerDevice =
    boundDevices.find((d) => d.agentExecution.enabled) ?? null;

  const status = phoneStatus?.status ?? null;
  const device = boundRunnerDevice
    ? phoneStatus?.device ?? status?.device ?? null
    : null;
  const deviceName =
    boundRunnerDevice?.name || device?.name || "我的手机";

  const [consumerStatus, setConsumerStatus] = useState<ConsumerPhoneStatus | null>(null);
  const [consumerReachable, setConsumerReachable] = useState(true);
  const [consumerBusy, setConsumerBusy] = useState(false);
  const [macControlBusy, setMacControlBusy] = useState(false);
  const [assistiveTouchBusy, setAssistiveTouchBusy] = useState(false);
  const [assistiveTouchDismissed, setAssistiveTouchDismissed] = useState(false);
  const [btTestBusy, setBtTestBusy] = useState<"home" | "spotlight" | null>(null);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>(readInitialConnectionMode);
  const userPickedModeRef = useRef(false);
  const autoPreparedConsumerRef = useRef(false);

  const diag = phoneStatus?.diagnostics ?? null;
  const deviceKitDrivable = Boolean(boundRunnerDevice && status?.drivable);
  // Decoupled consumer sub-channels: Screen (Wi-Fi/USB) and Control (Bluetooth HID) are 100% independent
  const consumerScreenStreaming = Boolean(
    consumerStatus?.screenChannel?.streaming ?? consumerStatus?.iosBroadcastStreaming,
  );
  const consumerScreenStalled = Boolean(
    consumerStatus?.screenState === "stalled" ||
      (consumerScreenStreaming &&
        typeof consumerStatus?.lastFrameAgeMs === "number" &&
        consumerStatus.lastFrameAgeMs > 15_000),
  );
  const consumerScreenConnected = Boolean(
    consumerStatus?.screenChannel?.connected ??
      consumerStatus?.iosAppConnected ??
      consumerScreenStreaming,
  );
  const consumerControlConnected = Boolean(
    consumerStatus?.controlChannel?.connected ?? consumerStatus?.btHidConnected,
  );
  const consumerControlDiscoverable = Boolean(
    consumerStatus?.controlChannel?.discoverable ?? consumerStatus?.btDiscoverable,
  );
  const consumerBtSuspended = Boolean(
    consumerControlConnected &&
      (consumerStatus?.btHidSuspended ||
        consumerStatus?.controlChannel?.suspended ||
        consumerStatus?.btState === "suspended"),
  );
  // Only show AssistiveTouch warning when live visual verification explicitly failed (never on null/undefined/true or non-streaming!)
  const needsAssistiveTouch = Boolean(
    consumerStatus?.iosAssistiveTouchRunning === false &&
      consumerScreenStreaming &&
      Boolean(consumerStatus?.btHidConnected) &&
      !assistiveTouchDismissed,
  );
  const blePairingAdvertising = Boolean(consumerStatus?.blePairingAdvertising);
  const savedConsumerName = readSavedConsumerPhoneName();
  const consumerLive = consumerScreenStreaming;
  const consumerConnected = Boolean(
    consumerScreenStreaming || consumerScreenConnected || consumerControlConnected,
  );
  const consumerHasPaired = Boolean(
    consumerStatus?.hasPairedDevice ||
      consumerStatus?.btState === "standby" ||
      consumerStatus?.hidDemandMode === "standby" ||
      consumerConnected ||
      (consumerStatus?.hasPairedDevice !== false && Boolean(savedConsumerName)),
  );
  const consumerMacControlActive = Boolean(consumerStatus?.macControlActive);
  const consumerStandby = Boolean(
    consumerHasPaired &&
      (consumerStatus?.btState === "standby" || consumerStatus?.hidDemandMode === "standby") &&
      consumerStatus?.controlOwner !== "agent" &&
      !consumerMacControlActive,
  );
  const consumerDisconnectedPaired = Boolean(
    consumerStatus !== null &&
      consumerHasPaired &&
      !consumerControlConnected &&
      !consumerScreenStreaming &&
      !consumerScreenConnected &&
      !consumerStandby &&
      consumerStatus.btState !== "standby" &&
      consumerStatus.hidDemandMode !== "standby",
  );
  const consumerKnownDeviceName =
    consumerStatus?.btConnectedDeviceName ||
    consumerStatus?.lastKnownDeviceName ||
    consumerStatus?.peerDeviceName ||
    savedConsumerName ||
    "已配对 iPhone";
  const consumerAdvertisingReconnect = Boolean(
    blePairingAdvertising &&
      (consumerStatus?.btState === "out_of_range" || consumerStatus?.btState === "reconnecting"),
  );
  const consumerViewOnlyMessage = consumerHasPaired
    ? consumerAdvertisingReconnect
      ? "电脑已开启「Disbot」蓝牙广播 · 请在手机 Disbot 点「一键配对 / 重连蓝牙」（或在系统蓝牙点选「Disbot」）"
      : consumerStatus?.disconnectReason ||
        "蓝牙键鼠已断开（手机距离较远或蓝牙已关闭）· 当前仅可观看画面，走近电脑后自动恢复控制"
    : `画面已连通（仅观看） · 连接蓝牙「${consumerStatus?.btName || consumerStatus?.macName || hostDevice?.name || "Disbot"}」即可启用键鼠/Agent 点击`;
  const isConsumerMode = connectionMode === "consumer";
  const drivable = isConsumerMode ? consumerLive : deviceKitDrivable;
  const consumerViewOnly = Boolean(
    isConsumerMode && consumerScreenStreaming && !consumerControlConnected && !consumerStandby,
  );

  const reconnecting = Boolean(
    !isConsumerMode &&
      boundRunnerDevice &&
      (status?.reconnecting || status?.warming || diag?.phase === "connecting"),
  );
  const isBlocked = Boolean(!isConsumerMode && boundRunnerDevice && diag?.phase === "blocked");
  const daemonReachable = Boolean(phoneStatus?.daemonReachable);
  const rawOwner = isConsumerMode
    ? consumerStatus?.agentOwner ?? null
    : boundRunnerDevice
      ? status?.owner
      : null;
  const ownerRaw = rawOwner && rawOwner !== "disbot-ui" ? rawOwner : null;
  const ownerThread = useMemo(() => {
    if (!ownerRaw) return null;
    const stripped = ownerRaw.replace(/^disbot:/i, "").trim();
    return (
      threads.find(
        (t) => t.id === stripped || t.id.startsWith(stripped) || stripped.startsWith(t.id),
      ) ?? null
    );
  }, [ownerRaw, threads]);
  const owner = ownerThread?.title || ownerRaw;
  const isOwnerThreadRunning = ownerThread
    ? ownerThread.status === "running"
    : threads.some((t) => t.status === "running");
  const rawPausedOwner = isConsumerMode
    ? consumerStatus?.agentPausedByHuman
      ? consumerStatus.agentOwner
      : null
    : boundRunnerDevice
      ? status?.paused_owner
      : null;
  const pausedOwnerRaw =
    rawPausedOwner && rawPausedOwner !== "disbot-ui" ? rawPausedOwner : null;
  const pausedOwnerThread = useMemo(() => {
    if (!pausedOwnerRaw) return null;
    const stripped = pausedOwnerRaw.replace(/^disbot:/i, "").trim();
    return (
      threads.find(
        (t) => t.id === stripped || t.id.startsWith(stripped) || stripped.startsWith(t.id),
      ) ?? null
    );
  }, [pausedOwnerRaw, threads]);
  const pausedOwner = pausedOwnerThread?.title || pausedOwnerRaw;
  const isHumanTakeover = isConsumerMode
    ? Boolean(drivable && consumerStatus?.agentPausedByHuman)
    : Boolean(drivable && status?.human_takeover);
  const isAgentDriving = isConsumerMode
    ? Boolean(
        drivable &&
          !isHumanTakeover &&
          (consumerStatus?.controlOwner === "agent" || Boolean(owner)),
      )
    : Boolean(
        drivable &&
          !isHumanTakeover &&
          (status?.control_owner === "agent" || Boolean(owner)),
      );
  const canHumanControl = Boolean(
    drivable && !isAgentDriving && !consumerViewOnly && !(isConsumerMode && consumerStandby),
  );
  const isRedacted = Boolean(
    !isConsumerMode &&
      drivable &&
      (status?.capture_redacted || (status?.screen_private_secs ?? 0) > 0),
  );

  const [streamNonce, setStreamNonce] = useState(1);
  const [streamReady, setStreamReady] = useState(false);
  const [streamFailed, setStreamFailed] = useState(false);
  const [fallbackShotUrl, setFallbackShotUrl] = useState<string | null>(null);
  const [liveImgSize, setLiveImgSize] = useState<{ w: number; h: number } | null>(null);
  const geom = resolvePhoneGeometry({
    productType: isConsumerMode ? undefined : device?.product_type,
    model: isConsumerMode ? undefined : boundRunnerDevice?.model || device?.model,
    screenWidth: isConsumerMode
      ? consumerStatus?.logicalWidth || 402
      : status?.screen_width,
    screenHeight: isConsumerMode
      ? consumerStatus?.logicalHeight || 874
      : status?.screen_height,
    liveNaturalWidth: drivable ? liveImgSize?.w : null,
    liveNaturalHeight: drivable ? liveImgSize?.h : null,
  });
  const displayDeviceName = isConsumerMode
    ? consumerStatus?.btConnectedDeviceName ||
      consumerStatus?.lastKnownDeviceName ||
      consumerStatus?.peerDeviceName ||
      savedConsumerName ||
      "消费级无线 iPhone"
    : deviceName;
  const modelLine = isConsumerMode
    ? [
        "Wi‑Fi + 蓝牙 HID",
        `${geom.logicalWidth}×${geom.logicalHeight}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : boundRunnerDevice
      ? [
          boundRunnerDevice.model || device?.model,
          boundRunnerDevice.osVersion || (device?.ios ? `iOS ${device.ios}` : null),
          `${geom.logicalWidth}×${geom.logicalHeight}`,
        ]
          .filter(Boolean)
          .join(" · ")
      : "对称无线互联";
  const [modeBusy, setModeBusy] = useState(false);
  const [ownerBusy, setOwnerBusy] = useState(false);
  const [shotBusy, setShotBusy] = useState(false);
  const [backBusy, setBackBusy] = useState(false);
  const [nativePointerLocked, setNativePointerLocked] = useState(false);
  const [fallbackCursorCaptured, setFallbackCursorCaptured] = useState(false);
  const [relativeClickToAim, setRelativeClickToAim] = useState(false);
  const isAbsolutePointer = Boolean(
    isConsumerMode && consumerStatus?.pointerMode === "absolute",
  );
  const usePointerLockMode = Boolean(
    isConsumerMode && !isAbsolutePointer && !relativeClickToAim,
  );
  const isPointerLocked = Boolean(
    usePointerLockMode && canHumanControl && (nativePointerLocked || fallbackCursorCaptured),
  );
  const [kbdFocused, setKbdFocused] = useState(false);
  const [imeComposing, setImeComposing] = useState("");
  const [kbdEcho, setKbdEcho] = useState<string | null>(null);
  const [lockNudging, setLockNudging] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ripples, setRipples] = useState<RippleMark[]>([]);
  const [inlinePairing, setInlinePairing] = useState<PairingSessionPublic | null>(null);
  const [inlineQrCopied, setInlineQrCopied] = useState(false);
  const [consumerPairing, setConsumerPairing] = useState<PairingSessionPublic | null>(null);
  const [consumerQrLoading, setConsumerQrLoading] = useState(false);
  const [showConsumerQr, setShowConsumerQr] = useState(false);
  const [removingDevice, setRemovingDevice] = useState(false);
  const prevAutoConnectRef = useRef<boolean>(false);
  const prevWasBlockedWaitingRef = useRef<boolean>(false);

  // Auto-advance when user plugs in USB or connects phone to same Wi-Fi while watching Step 1!
  useEffect(() => {
    const waitingOnStep1 = Boolean(
      diag?.liveProbe?.isSavedOfflineRecord ||
        (isBlocked &&
          (diag?.blockedCode === "not_found" ||
            diag?.blockedCode === "reboot_needs_usb" ||
            diag?.blockedCode === "vpn_blocked")),
    );
    const canAuto = Boolean(diag?.canAutoConnect);
    if (waitingOnStep1) {
      prevWasBlockedWaitingRef.current = true;
    }
    if (
      canAuto &&
      !prevAutoConnectRef.current &&
      prevWasBlockedWaitingRef.current &&
      !drivable &&
      !reconnecting &&
      !modeBusy
    ) {
      prevWasBlockedWaitingRef.current = false;
      void onConnectPhone();
    }
    if (drivable) {
      prevWasBlockedWaitingRef.current = false;
    }
    prevAutoConnectRef.current = canAuto;
  }, [
    isBlocked,
    diag?.blockedCode,
    diag?.canAutoConnect,
    diag?.liveProbe?.isSavedOfflineRecord,
    drivable,
    reconnecting,
    modeBusy,
    onConnectPhone,
  ]);

  const loadInlineQr = useCallback(async () => {
    try {
      const res = await api.startMobilePairing();
      setInlinePairing(res);
    } catch {
      // ignore
    }
  }, []);

  const loadConsumerQr = useCallback(async () => {
    setConsumerQrLoading(true);
    try {
      const res = await api.startMobilePairing();
      setConsumerPairing(res);
    } catch {
      // ignore
    } finally {
      setConsumerQrLoading(false);
    }
  }, []);

  const needsUnifiedQr = Boolean(
    isConsumerMode &&
      !consumerLive &&
      ((!consumerControlConnected && !consumerScreenConnected && !consumerHasPaired) ||
        showConsumerQr),
  );

  useEffect(() => {
    if (!needsUnifiedQr) return;
    if (!consumerPairing || consumerPairing.expiresAt - Date.now() < 30_000) {
      void loadConsumerQr();
    }
  }, [needsUnifiedQr, consumerPairing, loadConsumerQr]);

  // Collapse inline QR toggle automatically once live screen begins
  useEffect(() => {
    if (consumerLive) setShowConsumerQr(false);
  }, [consumerLive]);

  useEffect(() => {
    if (!boundRunnerDevice && !inlinePairing) {
      void loadInlineQr();
    }
  }, [boundRunnerDevice, inlinePairing, loadInlineQr]);

  useEffect(() => {
    if (boundRunnerDevice || !inlinePairing) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getDevicePairingStatus(inlinePairing.id);
        if (cancelled) return;
        if (st.claimed) {
          await onRefreshDevices();
          void loadInlineQr();
        } else if (st.expired) {
          void loadInlineQr();
        }
      } catch {
        // ignore
      }
    }, 2200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [boundRunnerDevice, inlinePairing, onRefreshDevices, loadInlineQr]);

  const screenElRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    normX: number;
    normY: number;
    startedAt: number;
  } | null>(null);
  const scrollInFlightRef = useRef<boolean>(false);
  const wheelDeltaYRef = useRef<number>(0);
  const wheelDeltaXRef = useRef<number>(0);
  const wheelAnchorRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const consumerPointerDownRef = useRef<boolean>(false);
  const consumerMoveInFlightRef = useRef<boolean>(false);
  const consumerDeltaAccRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  // MIT YueChen-C/iPhone-use ControlMousePosition: latest-only changed-position coalescer for Absolute Pointer mode
  const absMousePosRef = useRef<{
    last: { x: number; y: number } | null;
    pending: { x: number; y: number; buttons: number } | null;
  }>({ last: null, pending: null });
  const consumerMoveRafRef = useRef<number | null>(null);
  const pointerLockedRef = useRef<boolean>(false);
  const fallbackLastClientRef = useRef<{ x: number; y: number } | null>(null);
  const flickTrackerRef = useRef<{ dir: -1 | 0 | 1; dist: number; dy: number; startedAt: number }>({
    dir: 0,
    dist: 0,
    dy: 0,
    startedAt: 0,
  });
  const macControlActiveRef = useRef<boolean>(false);
  macControlActiveRef.current = consumerMacControlActive;
  const backBusyRef = useRef<boolean>(false);
  pointerLockedRef.current = isPointerLocked;
  const textBatchRef = useRef<string>("");
  const textBatchTimerRef = useRef<number | null>(null);
  const backspaceCountRef = useRef<number>(0);
  const backspaceTimerRef = useRef<number | null>(null);
  const keyboardQueueRef = useRef<
    Array<
      | { kind: "text"; text: string }
      | { kind: "paste"; text: string }
      | { kind: "key"; name: string; modifiers?: string[]; repeat?: number }
    >
  >([]);
  const keyboardDrainingRef = useRef<boolean>(false);
  const isComposingRef = useRef<boolean>(false);
  const lastCommittedRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const kbdEchoTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const lockNudgeTimerRef = useRef<number | null>(null);
  const lastLockWheelFlashRef = useRef<number>(0);

  const flashKbdEcho = useCallback((msg: string, durationMs = 1500) => {
    setKbdEcho(msg);
    if (kbdEchoTimerRef.current !== null) {
      window.clearTimeout(kbdEchoTimerRef.current);
    }
    kbdEchoTimerRef.current = window.setTimeout(() => {
      setKbdEcho(null);
      kbdEchoTimerRef.current = null;
    }, durationMs);
  }, []);

  const flashAgentLockedHint = useCallback(() => {
    const hint = "Agent 正在操控真机 · 点击「接管」即可手动操作";
    flashKbdEcho(hint, 2200);
    setLockNudging(true);
    if (lockNudgeTimerRef.current !== null) {
      window.clearTimeout(lockNudgeTimerRef.current);
    }
    lockNudgeTimerRef.current = window.setTimeout(() => {
      setLockNudging(false);
      lockNudgeTimerRef.current = null;
    }, 650);
  }, [flashKbdEcho]);

  const focusPhoneKeyboard = useCallback(() => {
    if (!canHumanControl) return;
    const el = imeInputRef.current;
    if (!el) return;
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    setKbdFocused(true);
  }, [canHumanControl]);

  const flashNotice = useCallback((msg: string, isErr = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    if (isErr) {
      setActionError(msg);
      setActionNotice(null);
    } else {
      setActionNotice(msg);
      setActionError(null);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setActionNotice(null);
      setActionError(null);
      noticeTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      if (kbdEchoTimerRef.current !== null) {
        window.clearTimeout(kbdEchoTimerRef.current);
      }
      if (textBatchTimerRef.current !== null) {
        window.clearTimeout(textBatchTimerRef.current);
      }
      if (backspaceTimerRef.current !== null) {
        window.clearTimeout(backspaceTimerRef.current);
      }
      if (lockNudgeTimerRef.current !== null) {
        window.clearTimeout(lockNudgeTimerRef.current);
      }
      if (consumerMoveRafRef.current !== null) {
        window.cancelAnimationFrame(consumerMoveRafRef.current);
        consumerMoveRafRef.current = null;
      }
      consumerDeltaAccRef.current = { dx: 0, dy: 0 };
      if (consumerPointerDownRef.current) {
        consumerPointerDownRef.current = false;
        void api
          .sendConsumerPointer({ action: "pointer_delta", dx: 0, dy: 0, buttons: 0 })
          .catch(() => {});
      }
      if (screenElRef.current && document.pointerLockElement === screenElRef.current) {
        try {
          document.exitPointerLock?.();
        } catch {
          // ignore
        }
      }
      // Auto-release Mac desk BLE HID back to standby when leaving PhoneStage so iPhone soft keyboard returns!
      if (macControlActiveRef.current) {
        macControlActiveRef.current = false;
        void api.setConsumerMacControl(false).catch(() => {});
      }
    };
  }, []);

  // Auto-release Mac BLE HID 5s after Disbot window blurs or hides (unless pointer-locked), so picking up the phone feels instant
  useEffect(() => {
    if (!consumerMacControlActive || nativePointerLocked) return;
    let releaseTimer: number | null = null;
    const cancelPendingRelease = () => {
      if (releaseTimer !== null) {
        window.clearTimeout(releaseTimer);
        releaseTimer = null;
      }
    };
    const scheduleRelease = () => {
      if (releaseTimer !== null || document.pointerLockElement) return;
      releaseTimer = window.setTimeout(() => {
        releaseTimer = null;
        if (
          !macControlActiveRef.current ||
          document.pointerLockElement ||
          (document.visibilityState === "visible" && document.hasFocus())
        ) {
          return;
        }
        macControlActiveRef.current = false;
        void api
          .setConsumerMacControl(false)
          .then((res) => {
            if (res.status) setConsumerStatus(res.status);
          })
          .catch(() => {});
      }, 5_000);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        scheduleRelease();
      } else if (document.hasFocus()) {
        cancelPendingRelease();
      }
    };
    const onWindowBlur = () => {
      scheduleRelease();
    };
    const onWindowFocus = () => {
      cancelPendingRelease();
    };
    if (document.visibilityState === "hidden" || !document.hasFocus()) {
      scheduleRelease();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      cancelPendingRelease();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [consumerMacControlActive, nativePointerLocked]);

  // Auto-arm direct Mac keyboard capture whenever human control is unlocked (including right after Take Over!),
  // and immediately blur/pause keyboard capture whenever an Agent takes active control.
  useEffect(() => {
    if (!canHumanControl) {
      if (textBatchTimerRef.current !== null) {
        window.clearTimeout(textBatchTimerRef.current);
        textBatchTimerRef.current = null;
      }
      if (backspaceTimerRef.current !== null) {
        window.clearTimeout(backspaceTimerRef.current);
        backspaceTimerRef.current = null;
      }
      textBatchRef.current = "";
      backspaceCountRef.current = 0;
      keyboardQueueRef.current = [];
      dragStartRef.current = null;
      if (consumerMoveRafRef.current !== null) {
        window.cancelAnimationFrame(consumerMoveRafRef.current);
        consumerMoveRafRef.current = null;
      }
      consumerDeltaAccRef.current = { dx: 0, dy: 0 };
      setNativePointerLocked(false);
      setFallbackCursorCaptured(false);
      fallbackLastClientRef.current = null;
      if (screenElRef.current && document.pointerLockElement === screenElRef.current) {
        try {
          document.exitPointerLock?.();
        } catch {
          // ignore
        }
      }
      if (consumerPointerDownRef.current) {
        consumerPointerDownRef.current = false;
        void api
          .sendConsumerPointer({ action: "pointer_delta", dx: 0, dy: 0, buttons: 0 })
          .catch(() => {});
      }
      if (imeInputRef.current && document.activeElement === imeInputRef.current) {
        imeInputRef.current.blur();
      }
      setKbdFocused(false);
      setImeComposing("");
      return;
    }
    const timer = window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      const inOtherEditable =
        active &&
        active !== imeInputRef.current &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable);
      if (!inOtherEditable) {
        imeInputRef.current?.focus({ preventScroll: true });
        setKbdFocused(true);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [canHumanControl]);

  const refreshConsumerStatus = useCallback(async () => {
    try {
      const next = await api.getConsumerPhoneStatus();
      setConsumerStatus(next);
      setConsumerReachable(true);
      return next;
    } catch {
      setConsumerReachable(false);
      return null;
    }
  }, []);

  // Poll consumer wireless bridge status (faster while in Consumer Mode or actively streaming)
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      await refreshConsumerStatus();
    };
    void poll();
    const intervalMs = isConsumerMode || consumerConnected ? 1800 : 4500;
    const timer = window.setInterval(() => {
      void poll();
    }, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isConsumerMode, consumerConnected, refreshConsumerStatus]);

  // Auto-select Consumer Mode as soon as an iPhone connects or broadcasts over LAN Wi-Fi (unless user manually picked DeviceKit while DeviceKit is live)
  useEffect(() => {
    if (consumerLive && !deviceKitDrivable && !userPickedModeRef.current) {
      setConnectionMode("consumer");
    } else if (consumerConnected && !deviceKitDrivable && !userPickedModeRef.current) {
      setConnectionMode("consumer");
    }
  }, [consumerLive, consumerConnected, deviceKitDrivable]);

  // Auto-prepare Mac Bluetooth discoverability + LAN Wi-Fi discovery service ONLY when bridge isn't running or no phone is paired yet.
  // Never auto-call prepare on a paired standby phone, so opening PhoneStage never grabs BLE HID or suppresses the iPhone soft keyboard!
  useEffect(() => {
    if (!isConsumerMode) {
      autoPreparedConsumerRef.current = false;
      return;
    }
    if (!consumerStatus) return;
    if (
      consumerLive ||
      autoPreparedConsumerRef.current ||
      (consumerStatus.bridgeRunning &&
        (consumerStatus.hasPairedDevice ||
          consumerStatus.btState === "standby" ||
          consumerStatus.hidDemandMode === "standby"))
    ) {
      if (consumerStatus.bridgeRunning) {
        autoPreparedConsumerRef.current = true;
      }
      return;
    }
    autoPreparedConsumerRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.prepareConsumerPhone({ enableDiscoverable: true });
        if (!cancelled) {
          setConsumerStatus(res);
          setConsumerReachable(true);
        }
      } catch {
        // Ignore if daemon consumer bridge hasn't started yet; user can retry via button
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    isConsumerMode,
    consumerLive,
    consumerStatus?.bridgeRunning,
    consumerStatus?.hasPairedDevice,
    consumerStatus?.btState,
    consumerStatus?.hidDemandMode,
  ]);

  const handleSelectConnectionMode = useCallback((nextMode: ConnectionMode) => {
    userPickedModeRef.current = true;
    setConnectionMode(nextMode);
    try {
      window.localStorage.setItem(PHONE_CONNECTION_MODE_KEY, nextMode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleConsumerPrepare = async () => {
    if (consumerBusy) return;
    setConsumerBusy(true);
    try {
      const res = await api.prepareConsumerPhone({ enableDiscoverable: true });
      setConsumerStatus(res);
      setConsumerReachable(true);
      flashNotice(
        consumerDisconnectedPaired
          ? "已触发蓝牙自动重连，请将手机靠近电脑"
          : "已开启局域网 Wi‑Fi 发现与蓝牙 HID 可发现",
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "启动消费级无线服务失败", true);
    } finally {
      setConsumerBusy(false);
    }
  };

  const handleConsumerReconnect = async () => {
    if (consumerBusy || macControlBusy) return;
    setConsumerBusy(true);
    try {
      const res = await api.setConsumerMacControl(true);
      if (res.status) {
        setConsumerStatus(res.status);
        setConsumerReachable(true);
      } else {
        await refreshConsumerStatus();
      }
      if (res.ok && res.status?.btHidConnected) {
        flashNotice("已恢复蓝牙键鼠连接（闲置 15 秒自动归还手机软键盘）");
      } else {
        // Ensure 90s discoverable/re-pair advertising window is open so user can tap "Disbot" on iPhone
        const prep = await api.prepareConsumerPhone({ enableDiscoverable: true }).catch(() => null);
        if (prep) {
          setConsumerStatus(prep);
          setConsumerReachable(true);
        }
        flashNotice(
          "电脑已开启「Disbot」蓝牙广播 · 请在手机 Disbot 点「一键配对 / 重连蓝牙」（或在系统蓝牙点选「Disbot」）",
        );
      }
    } catch {
      try {
        const prep = await api.prepareConsumerPhone({ enableDiscoverable: true });
        setConsumerStatus(prep);
        setConsumerReachable(true);
        flashNotice(
          "电脑已开启「Disbot」蓝牙广播 · 请在手机 Disbot 点「一键配对 / 重连蓝牙」（或在系统蓝牙点选「Disbot」）",
        );
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : "触发蓝牙重连失败", true);
      }
    } finally {
      setConsumerBusy(false);
    }
  };

  const handleSetMacControl = async (enabled: boolean) => {
    if (macControlBusy) return;
    setMacControlBusy(true);
    try {
      if (onSetConsumerMacControl) {
        await onSetConsumerMacControl(enabled);
      } else {
        const res = await api.setConsumerMacControl(enabled);
        if (res.status) setConsumerStatus(res.status);
        if (!res.ok) throw new Error(res.error || (enabled ? "连接蓝牙键鼠失败" : "归还手机失败"));
      }
      await refreshConsumerStatus();
      flashNotice(
        enabled
          ? "已接管电脑键鼠控制（闲置 15 秒自动归还手机软键盘）"
          : "已归还手机原生控制 · 手机软键盘与丝滑触控已恢复",
      );
    } catch (err) {
      flashNotice(
        err instanceof Error ? err.message : enabled ? "连接蓝牙键鼠失败" : "归还手机失败",
        true,
      );
    } finally {
      setMacControlBusy(false);
    }
  };

  const handleForgetConsumerPhoneClick = async () => {
    if (consumerBusy) return;
    setConsumerBusy(true);
    try {
      if (onForgetConsumerPhone) {
        await onForgetConsumerPhone();
      } else {
        const res = await api.forgetConsumerPhone();
        setConsumerStatus(res);
      }
      await refreshConsumerStatus();
      setShowConsumerQr(false);
      flashNotice("已忘记此手机，可随时扫码重新连接");
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "忘记设备失败", true);
    } finally {
      setConsumerBusy(false);
    }
  };

  const handleConsumerStopDiscoverable = async () => {
    if (consumerBusy) return;
    setConsumerBusy(true);
    try {
      const res = await api.stopConsumerDiscoverable();
      setConsumerStatus(res);
      setConsumerReachable(true);
      flashNotice("已暂停本机蓝牙可发现");
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "暂停蓝牙可发现失败", true);
    } finally {
      setConsumerBusy(false);
    }
  };

  const handlePopAssistiveTouch = async () => {
    if (assistiveTouchBusy || !consumerControlConnected) return;
    setAssistiveTouchBusy(true);
    try {
      const res = await api.popConsumerAssistiveTouch();
      if (!res.ok) {
        throw new Error(res.error || "未能弹出辅助触控开关");
      }
      flashNotice("已在手机屏幕顶部弹出「辅助触控」开关，点一下即可开启");
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "弹出辅助触控开关失败", true);
    } finally {
      setAssistiveTouchBusy(false);
    }
  };

  // Independent Bluetooth HID test action (works even when Wi-Fi screen broadcast hasn't started yet)
  const handleConsumerBtQuickTest = async (action: "home" | "spotlight") => {
    if (btTestBusy || !consumerControlConnected) return;
    setBtTestBusy(action);
    try {
      await api.sendConsumerPhoneInput({ action });
      flashNotice(
        action === "home"
          ? "已通过蓝牙 HID 发送「回主屏 (Cmd+H)」"
          : "已通过蓝牙 HID 发送「打开搜索 (Cmd+Space)」",
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "蓝牙 HID 测试指令失败", true);
    } finally {
      setBtTestBusy(null);
    }
  };

  const getFallbackShotUrl = useCallback(
    () =>
      isConsumerMode
        ? `/api/phone/consumer/screenshot?t=${Date.now()}`
        : `/api/phone/screenshot?maxSide=960&t=${Date.now()}`,
    [isConsumerMode],
  );

  // Offscreen preload before swapping fallbackShotUrl so the visible <img> never blanks/flickers on action
  const preloadFallbackShot = useCallback((nextUrl: string) => {
    const pre = new Image();
    pre.onload = () => {
      setFallbackShotUrl(nextUrl);
    };
    pre.src = nextUrl;
  }, []);

  const streamUrl = drivable
    ? isConsumerMode
      ? `${consumerStatus?.streamUrl || "/api/phone/consumer/stream"}?t=${streamNonce}`
      : `/api/phone/stream?streamId=disbot-stage&mode=balanced&t=${streamNonce}`
    : null;

  useEffect(() => {
    const el = imgRef.current;
    return () => {
      if (el) el.src = "";
    };
  }, [streamUrl]);

  useEffect(() => {
    if (!drivable) {
      setStreamReady(false);
      setStreamFailed(false);
      setFallbackShotUrl(null);
      setLiveImgSize(null);
      return;
    }
    setStreamFailed(false);
    setStreamReady(false);
    setStreamNonce((n) => n + 1);
  }, [drivable, isConsumerMode]);

  // Track live MJPEG naturalWidth/naturalHeight so portrait <-> landscape rotation stays 1:1 automatically
  useEffect(() => {
    if (!drivable) return;
    const syncSize = () => {
      const el = imgRef.current;
      if (!el || el.naturalWidth <= 40 || el.naturalHeight <= 40) return;
      setLiveImgSize((prev) =>
        prev && prev.w === el.naturalWidth && prev.h === el.naturalHeight
          ? prev
          : { w: el.naturalWidth, h: el.naturalHeight },
      );
    };
    const timer = window.setInterval(syncSize, 1200);
    return () => window.clearInterval(timer);
  }, [drivable, streamNonce, fallbackShotUrl]);

  useEffect(() => {
    if (!streamUrl || streamReady || streamFailed) return;
    // Never kill an active Consumer MJPEG stream on a static screen timeout; server keeps frames alive
    if (isConsumerMode && consumerScreenStreaming) return;
    const timer = window.setTimeout(() => {
      setStreamFailed(true);
      preloadFallbackShot(getFallbackShotUrl());
      if (isConsumerMode) {
        void refreshConsumerStatus();
      } else {
        void onRefreshStatus();
      }
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [
    streamUrl,
    streamReady,
    streamFailed,
    getFallbackShotUrl,
    preloadFallbackShot,
    isConsumerMode,
    consumerScreenStreaming,
    refreshConsumerStatus,
    onRefreshStatus,
  ]);

  useEffect(() => {
    if (drivable && streamFailed && !fallbackShotUrl) {
      if (isConsumerMode) {
        void refreshConsumerStatus();
      } else {
        void onRefreshStatus();
      }
    }
  }, [drivable, streamFailed, fallbackShotUrl, isConsumerMode, refreshConsumerStatus, onRefreshStatus]);

  const handleReconnectStream = () => {
    setStreamFailed(false);
    setStreamReady(false);
    setFallbackShotUrl(null);
    setStreamNonce((n) => n + 1);
    void onRefreshStatus();
    void refreshConsumerStatus();
  };

  const handleToggleConnection = async () => {
    if (modeBusy) return;
    setModeBusy(true);
    setActionError(null);
    try {
      if (drivable) {
        await onReleasePhone();
        flashNotice("已交还手机控制权");
      } else {
        await onConnectPhone();
        flashNotice("正在建立真机连接…");
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "切换连接状态失败", true);
    } finally {
      setModeBusy(false);
    }
  };

  const handleTakeoverClick = async () => {
    if (ownerBusy) return;
    setOwnerBusy(true);
    try {
      if (isConsumerMode) {
        const res = await api.setConsumerPhoneTakeover("takeover");
        if (res.status) {
          setConsumerStatus(res.status);
        } else {
          await refreshConsumerStatus();
        }
        flashNotice("已接管真机控制权（Wi‑Fi 实时画面保持直连，Agent 已暂停）");
      } else {
        await onTakeoverPhone();
        flashNotice("已接管真机控制权（Wi-Fi 画面保持直连，Agent 已暂停）");
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "接管真机失败", true);
    } finally {
      setOwnerBusy(false);
    }
  };

  const handleHandbackClick = async () => {
    if (ownerBusy) return;
    setOwnerBusy(true);
    try {
      if (isConsumerMode) {
        const res = await api.setConsumerPhoneTakeover("handback");
        if (res.status) {
          setConsumerStatus(res.status);
        } else {
          await refreshConsumerStatus();
        }
        flashNotice(`已将控制权交回给 ${pausedOwner || owner || "Agent"}`);
      } else {
        await onHandbackPhone();
        flashNotice(`已将控制权交回给 ${pausedOwner || owner || "Agent"}`);
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "交回控制权失败", true);
    } finally {
      setOwnerBusy(false);
    }
  };

  const handleClearOwnerClick = async () => {
    if (ownerBusy) return;
    setOwnerBusy(true);
    try {
      if (isConsumerMode) {
        const res = await api.setConsumerPhoneTakeover("release");
        if (res.status) {
          setConsumerStatus(res.status);
        } else {
          await refreshConsumerStatus();
        }
        flashNotice("已结束 Agent 占用");
      } else {
        await onClearPhoneOwner();
        flashNotice("已结束 Agent 占用");
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "结束占用失败", true);
    } finally {
      setOwnerBusy(false);
    }
  };

  const handleStopAgentClick = async () => {
    if (ownerBusy) return;
    setOwnerBusy(true);
    try {
      if (onStopPhoneAgent) {
        await onStopPhoneAgent();
      } else if (isConsumerMode) {
        await api.setConsumerPhoneTakeover("release");
      } else {
        await onClearPhoneOwner();
      }
      await Promise.allSettled([refreshConsumerStatus(), onRefreshStatus()]);
      flashNotice("已中止 Agent 任务并收回手机控制权");
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "中止 Agent 失败", true);
    } finally {
      setOwnerBusy(false);
    }
  };

  const dispatchInput = useCallback(
    async (action: Record<string, unknown>, label?: string) => {
      if (!canHumanControl) return;
      try {
        if (isConsumerMode) {
          const type = String(action.type || "");
          if (type === "tap") {
            await api.sendConsumerPointer({
              action: "tap",
              x: Number(action.x ?? 0.5),
              y: Number(action.y ?? 0.5),
              actor: "human",
              fast: true,
            });
          } else if (type === "swipe") {
            await api.sendConsumerPhoneInput({
              action: "swipe",
              x: Number(action.x1 ?? 0.5),
              y: Number(action.y1 ?? 0.5),
              x2: Number(action.x2 ?? 0.5),
              y2: Number(action.y2 ?? 0.5),
              actor: "human",
              fast: true,
            });
          } else if (type === "text" || type === "paste") {
            const text = String(action.text ?? "");
            if (text) {
              await api.sendConsumerPhoneInput({ action: "type", text, actor: "human", fast: true });
            }
          } else if (type === "key") {
            const keyName = mapConsumerKeyName(String(action.name ?? ""));
            const modifiers = Array.isArray(action.modifiers)
              ? (action.modifiers as string[])
              : undefined;
            const repeat = Math.max(1, Math.min(20, Number(action.repeat ?? 1)));
            for (let i = 0; i < repeat; i += 1) {
              await api.sendConsumerPhoneInput({
                action: "key",
                key: keyName,
                ...(modifiers && modifiers.length > 0 ? { modifiers } : {}),
                actor: "human",
                fast: true,
              });
            }
          } else if (type === "back") {
            await api.sendConsumerPhoneInput({ action: "back", actor: "human", fast: true });
          } else if (type === "reset_cursor") {
            await api.sendConsumerPhoneInput({ action: "reset_cursor", actor: "human", fast: true });
          } else if (type === "shortcut") {
            const name = String(action.name ?? "");
            const shortcutMap: Record<string, ConsumerPhoneInput["action"]> = {
              home: "home",
              spotlight: "spotlight",
              back: "back",
            };
            const mapped = shortcutMap[name];
            if (mapped) {
              await api.sendConsumerPhoneInput({ action: mapped, actor: "human", fast: true });
            }
          }
        } else {
          await api.sendPhoneInput(action);
        }
        if (label) flashNotice(label);
        if (streamFailed) {
          window.setTimeout(() => {
            preloadFallbackShot(getFallbackShotUrl());
          }, 320);
        }
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : "指令发送失败", true);
      }
    },
    [
      canHumanControl,
      isConsumerMode,
      flashNotice,
      streamFailed,
      getFallbackShotUrl,
      preloadFallbackShot,
    ],
  );

  const getNormalizedCoords = (clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // Account for exact rendered image area inside object-fit: contain so coordinates are always 1:1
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
    const x = Math.max(0, Math.min(1, (clientX - left) / width));
    const y = Math.max(0, Math.min(1, (clientY - top) / height));
    return { x, y };
  };

  const spawnRipple = (normX: number, normY: number) => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-4), { id, xPct: normX * 100, yPct: normY * 100 }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 380);
  };

  const drainKeyboardQueue = useCallback(async () => {
    if (keyboardDrainingRef.current) return;
    keyboardDrainingRef.current = true;
    try {
      while (keyboardQueueRef.current.length > 0 && canHumanControl) {
        const item = keyboardQueueRef.current.shift()!;
        if (item.kind === "text") {
          await dispatchInput({ type: "text", text: item.text });
        } else if (item.kind === "paste") {
          await dispatchInput({ type: "paste", text: item.text });
        } else {
          await dispatchInput({
            type: "key",
            name: item.name,
            ...(item.modifiers && item.modifiers.length > 0 ? { modifiers: item.modifiers } : {}),
            ...(item.repeat && item.repeat > 1 ? { repeat: item.repeat } : {}),
          });
        }
      }
    } finally {
      keyboardDrainingRef.current = false;
      if (keyboardQueueRef.current.length > 0 && canHumanControl) {
        void drainKeyboardQueue();
      }
    }
  }, [canHumanControl, dispatchInput]);

  const enqueueKeyboardKey = useCallback(
    (name: string, modifiers?: string[], repeat = 1) => {
      if (!canHumanControl) return;
      const q = keyboardQueueRef.current;
      const last = q[q.length - 1];
      if (
        name === "backspace" &&
        (!modifiers || modifiers.length === 0) &&
        last &&
        last.kind === "key" &&
        last.name === "backspace" &&
        (!last.modifiers || last.modifiers.length === 0)
      ) {
        last.repeat = Math.min(20, (last.repeat ?? 1) + repeat);
      } else {
        q.push({ kind: "key", name, modifiers, repeat });
      }
      void drainKeyboardQueue();
    },
    [canHumanControl, drainKeyboardQueue],
  );

  const flushPendingText = useCallback(() => {
    if (textBatchTimerRef.current !== null) {
      window.clearTimeout(textBatchTimerRef.current);
      textBatchTimerRef.current = null;
    }
    const pending = textBatchRef.current;
    if (!pending) return;
    textBatchRef.current = "";
    const preview = pending.length > 14 ? `${pending.slice(0, 14)}…` : pending;
    flashKbdEcho(`输入「${preview}」`);
    const q = keyboardQueueRef.current;
    const last = q[q.length - 1];
    if (last && last.kind === "text") {
      last.text += pending;
    } else {
      q.push({ kind: "text", text: pending });
    }
    void drainKeyboardQueue();
  }, [drainKeyboardQueue, flashKbdEcho]);

  const flushPendingBackspace = useCallback(() => {
    if (backspaceTimerRef.current !== null) {
      window.clearTimeout(backspaceTimerRef.current);
      backspaceTimerRef.current = null;
    }
    const count = backspaceCountRef.current;
    if (count <= 0) return;
    backspaceCountRef.current = 0;
    flashKbdEcho(count > 1 ? `⌫ 退格 ×${count}` : "⌫ 退格");
    enqueueKeyboardKey("backspace", undefined, count);
  }, [enqueueKeyboardKey, flashKbdEcho]);

  const enqueueTypedText = useCallback(
    (chunk: string, immediate = false) => {
      if (!chunk || !canHumanControl) return;
      // Flush any queued backspace before appending new characters so order is strictly preserved
      flushPendingBackspace();
      const preview = chunk.length > 14 ? `${chunk.slice(0, 14)}…` : chunk;
      if (immediate || !keyboardDrainingRef.current) {
        // Zero-latency send when idle (or IME commit); subsequent chars typed while in-flight coalesce in FIFO queue!
        flushPendingText();
        flashKbdEcho(`输入「${preview}」`);
        const q = keyboardQueueRef.current;
        const last = q[q.length - 1];
        if (last && last.kind === "text") {
          last.text += chunk;
        } else {
          q.push({ kind: "text", text: chunk });
        }
        void drainKeyboardQueue();
        return;
      }
      // Coalesce rapid printable characters directly into the tail of the in-flight FIFO queue
      const q = keyboardQueueRef.current;
      const last = q[q.length - 1];
      if (last && last.kind === "text") {
        last.text += chunk;
        const merged = last.text.length > 14 ? `${last.text.slice(0, 14)}…` : last.text;
        flashKbdEcho(`输入「${merged}」`);
      } else {
        q.push({ kind: "text", text: chunk });
        flashKbdEcho(`输入「${preview}」`);
      }
      void drainKeyboardQueue();
    },
    [canHumanControl, drainKeyboardQueue, flashKbdEcho, flushPendingBackspace, flushPendingText],
  );

  // Global keyboard bridge: while viewing a human-controllable phone (and not typing in Disbot's own inputs),
  // starting to type on the Mac keyboard automatically arms the hidden IME textarea!
  useEffect(() => {
    if (!canHumanControl) return;
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target === imeInputRef.current) return;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      // Never hijack macOS app/window shortcuts like Cmd+Q/W/R/H/M/,/Tab
      if (
        (e.metaKey || e.ctrlKey) &&
        !["a", "c", "v", "x", "z", "backspace", "[", "arrowleft"].includes(e.key.toLowerCase())
      ) {
        return;
      }
      if (e.key === "Meta" || e.key === "Control" || e.key === "Alt" || e.key === "Shift") {
        return;
      }
      imeInputRef.current?.focus({ preventScroll: true });
      setKbdFocused(true);
    };
    window.addEventListener("keydown", onGlobalKeyDown, true);
    return () => window.removeEventListener("keydown", onGlobalKeyDown, true);
  }, [canHumanControl]);

  const handleImeKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!canHumanControl) return;
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    const meta = e.metaKey || e.ctrlKey;
    const lower = e.key.toLowerCase();

    // Let native browser paste event fire cleanly on Cmd/Ctrl+V
    if (meta && lower === "v") {
      return;
    }

    // Forward standard iOS editing combos (Select All / Copy / Cut / Undo / Redo)
    if (meta && ["a", "c", "x", "z"].includes(lower)) {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      const modifiers = e.shiftKey ? ["command", "shift"] : ["command"];
      const labels: Record<string, string> = {
        a: "⌘A 全选",
        c: "⌘C 复制",
        x: "⌘X 剪切",
        z: e.shiftKey ? "⌘⇧Z 重做" : "⌘Z 撤销",
      };
      flashKbdEcho(labels[lower] || `⌘${lower.toUpperCase()}`);
      enqueueKeyboardKey(lower, modifiers);
      return;
    }

    // Back shortcut: Cmd+[ or Cmd+ArrowLeft triggers smart Back
    if (meta && !e.altKey && !e.shiftKey && (e.key === "[" || e.key === "ArrowLeft")) {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      void handleBackClick();
      return;
    }

    // Do not intercept other macOS window shortcuts (Cmd+W, Cmd+Q, Cmd+R, etc.)
    if (meta && lower !== "backspace" && !lower.startsWith("arrow")) {
      return;
    }

    if (e.key === "Backspace") {
      e.preventDefault();
      if (textBatchRef.current.length > 0) {
        const chars = Array.from(textBatchRef.current);
        chars.pop();
        textBatchRef.current = chars.join("");
        return;
      }
      if (meta) {
        flushPendingText();
        flushPendingBackspace();
        flashKbdEcho("⌘⌫ 清空输入框");
        enqueueKeyboardKey("clear");
        return;
      }
      if (e.altKey) {
        flushPendingText();
        flushPendingBackspace();
        flashKbdEcho("⌥⌫ 删除词");
        enqueueKeyboardKey("backspace", ["option"]);
        return;
      }
      flushPendingText();
      flashKbdEcho("⌫ 退格");
      enqueueKeyboardKey("backspace");
      return;
    }

    if (e.key === "Delete") {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      flashKbdEcho("⌦ 向后删除");
      enqueueKeyboardKey("forwarddelete");
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      const modifiers = e.shiftKey ? ["shift"] : [];
      flashKbdEcho(e.shiftKey ? "⇧↵ 换行" : "↵ 回车");
      enqueueKeyboardKey("return", modifiers);
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      const modifiers = e.shiftKey ? ["shift"] : [];
      flashKbdEcho(e.shiftKey ? "⇧⇥ 上一项" : "⇥ Tab");
      enqueueKeyboardKey("tab", modifiers);
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      if (pointerLockedRef.current) {
        exitPhonePointerLock(true);
        return;
      }
      flushPendingText();
      flushPendingBackspace();
      flashKbdEcho("⎋ Esc");
      enqueueKeyboardKey("escape");
      return;
    }

    const navMap: Record<string, { name: string; label: string }> = {
      ArrowUp: { name: "up", label: "↑" },
      ArrowDown: { name: "down", label: "↓" },
      ArrowLeft: { name: "left", label: "←" },
      ArrowRight: { name: "right", label: "→" },
      Home: { name: "home", label: "Home" },
      End: { name: "end", label: "End" },
      PageUp: { name: "pageup", label: "PgUp" },
      PageDown: { name: "pagedown", label: "PgDn" },
    };
    const nav = navMap[e.key];
    if (nav) {
      e.preventDefault();
      flushPendingText();
      flushPendingBackspace();
      const modifiers: string[] = [];
      if (meta) modifiers.push("command");
      if (e.altKey) modifiers.push("option");
      if (e.shiftKey) modifiers.push("shift");
      flashKbdEcho(nav.label);
      enqueueKeyboardKey(nav.name, modifiers);
    }
  };

  const handleImeChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.currentTarget.value;
    const nativeComposing = Boolean(
      (e.nativeEvent as InputEvent | undefined)?.isComposing,
    );
    if (isComposingRef.current || nativeComposing) {
      setImeComposing(val);
      return;
    }
    e.currentTarget.value = "";
    if (!val) return;
    if (
      val === lastCommittedRef.current.text &&
      Date.now() - lastCommittedRef.current.ts < 150
    ) {
      return;
    }
    enqueueTypedText(val, false);
  };

  const handleImeCompositionStart = () => {
    isComposingRef.current = true;
    flushPendingText();
    flushPendingBackspace();
  };

  const handleImeCompositionUpdate = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    setImeComposing(e.data || e.currentTarget.value || "");
  };

  const handleImeCompositionEnd = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    isComposingRef.current = false;
    const committed = e.data || e.currentTarget.value || "";
    e.currentTarget.value = "";
    setImeComposing("");
    if (committed) {
      lastCommittedRef.current = { text: committed, ts: Date.now() };
      enqueueTypedText(committed, true);
    }
  };

  const handleImePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!canHumanControl) return;
    const text = e.clipboardData.getData("text/plain");
    e.preventDefault();
    if (!text) return;
    flushPendingText();
    flushPendingBackspace();
    const preview = text.length > 14 ? `${text.slice(0, 14)}…` : text;
    flashKbdEcho(`⌘V 粘贴「${preview}」`);
    keyboardQueueRef.current.push({ kind: "paste", text });
    void drainKeyboardQueue();
  };

  const handleSaveScreenshot = async () => {
    if (!drivable || shotBusy) return;
    setShotBusy(true);
    flashKbdEcho("正在截屏…");
    try {
      if (isConsumerMode) {
        const resp = await fetch(`/api/phone/consumer/screenshot?t=${Date.now()}`);
        if (!resp.ok) throw new Error(`截屏失败 (${resp.status})`);
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        a.href = url;
        a.download = `disbot-iphone-${stamp}.jpg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        flashKbdEcho("已保存当前画面截屏");
        flashNotice("已保存当前消费级直连画面截屏");
      } else {
        const res = await api.savePhoneScreenshot();
        const msg = res.clipboardCopied
          ? `已截屏并复制剪贴板（桌面已存 ${res.fileName}）`
          : `已保存截屏至桌面：${res.fileName}`;
        flashKbdEcho(res.clipboardCopied ? "已截屏 · 已复制剪贴板并存至桌面" : "已保存截屏至桌面");
        flashNotice(msg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存截屏失败";
      flashKbdEcho(msg);
      flashNotice(msg, true);
    } finally {
      setShotBusy(false);
    }
  };

  const cancelPendingConsumerMove = useCallback(() => {
    consumerDeltaAccRef.current = { dx: 0, dy: 0 };
    absMousePosRef.current.pending = null;
    if (consumerMoveRafRef.current !== null) {
      window.cancelAnimationFrame(consumerMoveRafRef.current);
      consumerMoveRafRef.current = null;
    }
  }, []);

  const exitPhonePointerLock = useCallback(
    (notify = false) => {
      cancelPendingConsumerMove();
      fallbackLastClientRef.current = null;
      flickTrackerRef.current = { dir: 0, dist: 0, dy: 0, startedAt: 0 };
      if (consumerPointerDownRef.current) {
        consumerPointerDownRef.current = false;
        void api
          .sendConsumerPointer({ action: "pointer_delta", dx: 0, dy: 0, buttons: 0 })
          .catch(() => {});
      }
      setNativePointerLocked(false);
      setFallbackCursorCaptured(false);
      if (screenElRef.current && document.pointerLockElement === screenElRef.current) {
        try {
          document.exitPointerLock?.();
        } catch {
          // ignore
        }
      }
      if (notify) {
        flashKbdEcho("已退回电脑鼠标", 1400);
      }
    },
    [cancelPendingConsumerMove, flashKbdEcho],
  );

  // Sync native Pointer Lock state & release any held HID mouse button cleanly on Esc/unlock
  useEffect(() => {
    const onLockChange = () => {
      const locked = Boolean(
        screenElRef.current && document.pointerLockElement === screenElRef.current,
      );
      setNativePointerLocked(locked);
      if (locked) {
        setFallbackCursorCaptured(false);
        flickTrackerRef.current = { dir: 0, dist: 0, dy: 0, startedAt: 0 };
      } else {
        cancelPendingConsumerMove();
        fallbackLastClientRef.current = null;
        if (consumerPointerDownRef.current) {
          consumerPointerDownRef.current = false;
          void api
            .sendConsumerPointer({ action: "pointer_delta", dx: 0, dy: 0, buttons: 0 })
            .catch(() => {});
        }
      }
    };
    const onLockError = () => {
      setNativePointerLocked(false);
      if (isConsumerMode && canHumanControl) {
        setFallbackCursorCaptured(true);
      }
    };
    document.addEventListener("pointerlockchange", onLockChange);
    document.addEventListener("pointerlockerror", onLockError);
    return () => {
      document.removeEventListener("pointerlockchange", onLockChange);
      document.removeEventListener("pointerlockerror", onLockError);
    };
  }, [isConsumerMode, canHumanControl, cancelPendingConsumerMove]);

  // Fallback Esc handler when pointer lock is emulated via cursorCaptured without textarea focus
  useEffect(() => {
    if (!fallbackCursorCaptured) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        exitPhonePointerLock(true);
      }
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [fallbackCursorCaptured, exitPhonePointerLock]);

  // Auto-exit Pointer Lock whenever Absolute Pointer or Click-to-Aim becomes active
  useEffect(() => {
    if (!usePointerLockMode && (nativePointerLocked || fallbackCursorCaptured)) {
      exitPhonePointerLock(false);
    }
  }, [usePointerLockMode, nativePointerLocked, fallbackCursorCaptured, exitPhonePointerLock]);

  const flushAbsolutePointerMove = useCallback(() => {
    if (consumerMoveInFlightRef.current) return;
    const next = absMousePosRef.current.pending;
    absMousePosRef.current.pending = null;
    if (!next || !canHumanControl || !isAbsolutePointer) return;
    consumerMoveInFlightRef.current = true;
    void api
      .sendConsumerPointer({
        action: "pointer_move",
        x: next.x,
        y: next.y,
        buttons: next.buttons,
      })
      .catch(() => {})
      .finally(() => {
        consumerMoveInFlightRef.current = false;
        if (absMousePosRef.current.pending) {
          flushAbsolutePointerMove();
        }
      });
  }, [canHumanControl, isAbsolutePointer]);

  const scheduleAbsolutePointerMove = useCallback(
    (x: number, y: number, buttons: number) => {
      const rx = Number(x.toFixed(4));
      const ry = Number(y.toFixed(4));
      const last = absMousePosRef.current.last;
      if (last && last.x === rx && last.y === ry && buttons === 0) return;
      absMousePosRef.current.last = { x: rx, y: ry };
      absMousePosRef.current.pending = { x: rx, y: ry, buttons };
      if (consumerMoveInFlightRef.current) return;
      if (consumerMoveRafRef.current === null) {
        consumerMoveRafRef.current = window.requestAnimationFrame(() => {
          consumerMoveRafRef.current = null;
          flushAbsolutePointerMove();
        });
      }
    },
    [flushAbsolutePointerMove],
  );

  const flushConsumerDelta = useCallback(
    (forceButtons?: number) => {
      if (!canHumanControl || !isConsumerMode) return;
      const acc = consumerDeltaAccRef.current;

      // Button transitions (mousedown/mouseup) send immediately with any accumulated delta so clicks are <5ms instant
      if (forceButtons !== undefined) {
        if (consumerMoveRafRef.current !== null) {
          window.cancelAnimationFrame(consumerMoveRafRef.current);
          consumerMoveRafRef.current = null;
        }
        const sendX = Number(acc.dx.toFixed(3));
        const sendY = Number(acc.dy.toFixed(3));
        acc.dx = 0;
        acc.dy = 0;
        void api
          .sendConsumerPointer({
            action: "pointer_delta",
            dx: sendX,
            dy: sendY,
            buttons: forceButtons,
          })
          .catch(() => {});
        return;
      }

      if (consumerMoveInFlightRef.current) return;
      if (Math.abs(acc.dx) < 0.05 && Math.abs(acc.dy) < 0.05) return;
      const sendX = Number(acc.dx.toFixed(3));
      const sendY = Number(acc.dy.toFixed(3));
      acc.dx = 0;
      acc.dy = 0;

      consumerMoveInFlightRef.current = true;
      void api
        .sendConsumerPointer({
          action: "pointer_delta",
          dx: sendX,
          dy: sendY,
          buttons: consumerPointerDownRef.current ? 1 : 0,
        })
        .catch(() => {})
        .finally(() => {
          consumerMoveInFlightRef.current = false;
          const rem = consumerDeltaAccRef.current;
          if (Math.abs(rem.dx) >= 0.05 || Math.abs(rem.dy) >= 0.05) {
            flushConsumerDelta();
          }
        });
    },
    [canHumanControl, isConsumerMode],
  );

  const scheduleConsumerDelta = useCallback(
    (rawDx: number, rawDy: number) => {
      if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) return;
      if (rawDx === 0 && rawDy === 0) return;
      const shaped = applyGlisseResponse(rawDx, rawDy, 0.48, 0.75);
      const acc = consumerDeltaAccRef.current;
      acc.dx += shaped.dx;
      acc.dy += shaped.dy;
      if (consumerMoveInFlightRef.current) return;
      if (Math.abs(acc.dx) < 0.05 && Math.abs(acc.dy) < 0.05) return;
      if (consumerMoveRafRef.current === null) {
        consumerMoveRafRef.current = window.requestAnimationFrame(() => {
          consumerMoveRafRef.current = null;
          flushConsumerDelta();
        });
      }
    },
    [flushConsumerDelta],
  );

  const handleBackClick = useCallback(async () => {
    if (!canHumanControl || backBusyRef.current) return;
    backBusyRef.current = true;
    setBackBusy(true);
    flashKbdEcho("正在返回…", 1800);
    try {
      if (isConsumerMode) {
        cancelPendingConsumerMove();
        const res = await api.sendConsumerPhoneInput({
          action: "back",
          actor: "human",
          fast: true,
        });
        const label =
          res.method === "edge_swipe"
            ? "已手势返回"
            : res.method === "nav_button"
              ? "已点击左上角返回"
              : res.method === "keyboard_back"
                ? "已快捷键返回"
                : res.changed === false
                  ? "当前页面无上一级可返回"
                  : "已返回上一级";
        flashKbdEcho(label, 1600);
        flashNotice(label);
      } else {
        await dispatchInput({ type: "back" }, "已返回上一级");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "返回指令失败";
      flashKbdEcho(msg, 1800);
      flashNotice(msg, true);
    } finally {
      backBusyRef.current = false;
      setBackBusy(false);
    }
  }, [canHumanControl, isConsumerMode, cancelPendingConsumerMove, dispatchInput, flashKbdEcho, flashNotice]);

  const handlePointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only send hover entry when hardware Absolute Pointer (0..32767) is active
    if (!drivable || !isAbsolutePointer || !canHumanControl) return;
    const norm = getNormalizedCoords(e.clientX, e.clientY);
    if (!norm) return;
    absMousePosRef.current.last = {
      x: Number(norm.x.toFixed(4)),
      y: Number(norm.y.toFixed(4)),
    };
    absMousePosRef.current.pending = null;
    void api
      .sendConsumerPointer({
        action: "pointer_enter",
        x: absMousePosRef.current.last.x,
        y: absMousePosRef.current.last.y,
        buttons: 0,
      })
      .catch(() => {});
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drivable || !isConsumerMode || !canHumanControl) return;

    // Mode A — Hardware Absolute Pointer (YueChen-C/iPhone-use 0..32767): 1:1 window hover + drag, zero lock needed!
    if (isAbsolutePointer) {
      const norm = getNormalizedCoords(e.clientX, e.clientY);
      if (!norm) return;
      scheduleAbsolutePointerMove(norm.x, norm.y, consumerPointerDownRef.current ? 1 : 0);
      return;
    }

    // Mode B — Relative Pointer Lock: NEVER send hover events while unlocked (eliminates dual-cursor mismatch!)
    if (!usePointerLockMode || !pointerLockedRef.current) return;

    let mx = 0;
    let my = 0;
    if (screenElRef.current && document.pointerLockElement === screenElRef.current) {
      mx = e.movementX;
      my = e.movementY;
    } else {
      const prev = fallbackLastClientRef.current;
      fallbackLastClientRef.current = { x: e.clientX, y: e.clientY };
      if (!prev) return;
      mx = e.clientX - prev.x;
      my = e.clientY - prev.y;
    }
    if (mx === 0 && my === 0) return;

    // Universal-Control strong outward flick release (when not holding mouse button)
    if (!consumerPointerDownRef.current) {
      const now = performance.now();
      const dir: -1 | 0 | 1 = mx > 0 ? 1 : mx < 0 ? -1 : 0;
      const ft = flickTrackerRef.current;
      if (dir !== 0 && dir === ft.dir && now - ft.startedAt <= 120) {
        ft.dist += Math.abs(mx);
        ft.dy += Math.abs(my);
        if (ft.dist >= 300 && ft.dist > ft.dy * 2.5) {
          exitPhonePointerLock(true);
          return;
        }
      } else {
        flickTrackerRef.current = {
          dir,
          dist: Math.abs(mx),
          dy: Math.abs(my),
          startedAt: now,
        };
      }
    }

    scheduleConsumerDelta(mx, my);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drivable) return;
    // Mouse side Back button (button 3) triggers smart Back directly!
    if (e.button === 3) {
      e.preventDefault();
      if (canHumanControl) void handleBackClick();
      return;
    }
    // Right-click while pointer-locked exits back to Mac mouse immediately!
    if (e.button === 2 && usePointerLockMode && pointerLockedRef.current) {
      e.preventDefault();
      exitPhonePointerLock(true);
      return;
    }
    if (e.button !== 0) return;
    if (isAgentDriving) {
      e.preventDefault();
      flashAgentLockedHint();
      return;
    }
    if (isConsumerMode && consumerStandby) {
      e.preventDefault();
      flashKbdEcho("当前已归还手机原生键盘 · 点「用电脑键鼠接管」开始电脑操控", 2600);
      return;
    }
    if (consumerViewOnly) {
      e.preventDefault();
      flashKbdEcho(consumerViewOnlyMessage, 2800);
      return;
    }
    // Focus Mac keyboard passthrough on every interaction with the live phone canvas
    focusPhoneKeyboard();

    // Consumer Mode A — Hardware Absolute Pointer (direct 1:1 press/drag/release)
    if (isAbsolutePointer) {
      const norm = getNormalizedCoords(e.clientX, e.clientY);
      if (!norm) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      cancelPendingConsumerMove();
      const rx = Number(norm.x.toFixed(4));
      const ry = Number(norm.y.toFixed(4));
      absMousePosRef.current.last = { x: rx, y: ry };
      absMousePosRef.current.pending = null;
      consumerPointerDownRef.current = true;
      spawnRipple(rx, ry);
      void api
        .sendConsumerPointer({
          action: "pointer_down",
          x: rx,
          y: ry,
          buttons: 1,
        })
        .catch(() => {});
      return;
    }

    // Consumer Mode B — Relative Single-Cursor Pointer Lock (default in relative mode)
    if (usePointerLockMode) {
      e.preventDefault();
      // Unlocked -> click engages Universal-Control Single-Cursor Pointer Lock (hides Mac arrow!)
      if (!pointerLockedRef.current) {
        cancelPendingConsumerMove();
        fallbackLastClientRef.current = { x: e.clientX, y: e.clientY };
        flickTrackerRef.current = { dir: 0, dist: 0, dy: 0, startedAt: 0 };
        const el = screenElRef.current;
        if (el && typeof el.requestPointerLock === "function") {
          try {
            const ret = el.requestPointerLock() as unknown as Promise<void> | undefined;
            if (ret && typeof ret.catch === "function") {
              ret.catch(() => {
                setFallbackCursorCaptured(true);
              });
            }
          } catch {
            setFallbackCursorCaptured(true);
          }
        } else {
          setFallbackCursorCaptured(true);
        }
        return;
      }

      // Already pointer-locked -> instant raw HID click/drag directly at the iPhone's own cursor!
      consumerPointerDownRef.current = true;
      flushConsumerDelta(1);
      return;
    }

    // Consumer Mode C (Click-to-Aim toggle) or DeviceKit mode -> calibrated tap/swipe on release
    const norm = getNormalizedCoords(e.clientX, e.clientY);
    if (!norm) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      normX: norm.x,
      normY: norm.y,
      startedAt: performance.now(),
    };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isAbsolutePointer) {
      if (e.button !== 0 || !consumerPointerDownRef.current) return;
      consumerPointerDownRef.current = false;
      cancelPendingConsumerMove();
      const normEnd = getNormalizedCoords(e.clientX, e.clientY);
      const rx = normEnd ? Number(normEnd.x.toFixed(4)) : absMousePosRef.current.last?.x;
      const ry = normEnd ? Number(normEnd.y.toFixed(4)) : absMousePosRef.current.last?.y;
      if (rx !== undefined && ry !== undefined) {
        absMousePosRef.current.last = { x: rx, y: ry };
      }
      void api
        .sendConsumerPointer({
          action: "pointer_up",
          ...(rx !== undefined && ry !== undefined ? { x: rx, y: ry } : {}),
          buttons: 0,
        })
        .catch(() => {});
      return;
    }
    if (usePointerLockMode) {
      if (e.button !== 0 || !consumerPointerDownRef.current) return;
      consumerPointerDownRef.current = false;
      flushConsumerDelta(0);
      return;
    }
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start || !canHumanControl) return;
    const normEnd = getNormalizedCoords(e.clientX, e.clientY);
    if (!normEnd) return;
    const dx = e.clientX - start.clientX;
    const dy = e.clientY - start.clientY;
    const dist = Math.hypot(dx, dy);

    if (dist < 10) {
      spawnRipple(normEnd.x, normEnd.y);
      void dispatchInput({
        type: "tap",
        x: Number(normEnd.x.toFixed(4)),
        y: Number(normEnd.y.toFixed(4)),
      });
    } else {
      const elapsedSec = (performance.now() - start.startedAt) / 1000;
      const duration = Number(Math.max(0.11, Math.min(0.34, elapsedSec)).toFixed(2));
      void dispatchInput({
        type: "swipe",
        x1: Number(start.normX.toFixed(4)),
        y1: Number(start.normY.toFixed(4)),
        x2: Number(normEnd.x.toFixed(4)),
        y2: Number(normEnd.y.toFixed(4)),
        duration,
      });
    }
  };

  const handlePointerCancel = () => {
    dragStartRef.current = null;
    if (isAbsolutePointer) {
      cancelPendingConsumerMove();
      if (consumerPointerDownRef.current) {
        consumerPointerDownRef.current = false;
        void api.sendConsumerPointer({ action: "pointer_cancel", buttons: 0 }).catch(() => {});
      }
      return;
    }
    if (usePointerLockMode) {
      cancelPendingConsumerMove();
      if (consumerPointerDownRef.current) {
        consumerPointerDownRef.current = false;
        void api
          .sendConsumerPointer({ action: "pointer_delta", dx: 0, dy: 0, buttons: 0 })
          .catch(() => {});
      }
    }
  };

  const flushWheelScroll = useCallback(async () => {
    if (scrollInFlightRef.current || !canHumanControl) return;
    const dy = wheelDeltaYRef.current;
    const dx = wheelDeltaXRef.current;
    if (Math.abs(dy) < 10 && Math.abs(dx) < 10) {
      wheelDeltaYRef.current = 0;
      wheelDeltaXRef.current = 0;
      return;
    }
    wheelDeltaYRef.current = 0;
    wheelDeltaXRef.current = 0;

    const vertical = Math.abs(dy) >= Math.abs(dx);
    const mag = Math.abs(vertical ? dy : dx);
    const direction = vertical
      ? dy > 0
        ? "up"
        : "down"
      : dx > 0
        ? "left"
        : "right";
    const distance = Number(Math.max(0.12, Math.min(0.42, 0.11 + mag / 420)).toFixed(3));
    const anchor = wheelAnchorRef.current;

    scrollInFlightRef.current = true;
    try {
      if (isConsumerMode) {
        await api.sendConsumerPointer({
          action: "wheel",
          x: Number(anchor.x.toFixed(4)),
          y: Number(anchor.y.toFixed(4)),
          dx: Math.round(dx),
          dy: Math.round(dy),
          fast: true,
        });
      } else {
        await api.sendPhoneInput({
          type: "scroll",
          x: Number(anchor.x.toFixed(4)),
          y: Number(anchor.y.toFixed(4)),
          direction,
          distance,
          duration: 0.14,
        });
      }
      if (streamFailed) {
        window.setTimeout(() => {
          preloadFallbackShot(getFallbackShotUrl());
        }, 280);
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "滚动指令失败", true);
    } finally {
      scrollInFlightRef.current = false;
      if (Math.abs(wheelDeltaYRef.current) >= 12 || Math.abs(wheelDeltaXRef.current) >= 12) {
        void flushWheelScroll();
      }
    }
  }, [
    canHumanControl,
    isConsumerMode,
    flashNotice,
    streamFailed,
    getFallbackShotUrl,
    preloadFallbackShot,
  ]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!drivable) return;
    if (Math.abs(e.deltaY) < 4 && Math.abs(e.deltaX) < 4) return;
    if (isAgentDriving) {
      const now = Date.now();
      if (now - lastLockWheelFlashRef.current > 900) {
        lastLockWheelFlashRef.current = now;
        flashAgentLockedHint();
      }
      return;
    }
    const norm = getNormalizedCoords(e.clientX, e.clientY);
    if (norm) wheelAnchorRef.current = norm;
    wheelDeltaYRef.current = Math.max(-600, Math.min(600, wheelDeltaYRef.current + e.deltaY));
    wheelDeltaXRef.current = Math.max(-600, Math.min(600, wheelDeltaXRef.current + e.deltaX));
    if (!scrollInFlightRef.current) {
      void flushWheelScroll();
    }
  };

  const consumerBtName =
    consumerPairing?.btHostName ||
    consumerStatus?.btName ||
    consumerStatus?.macName ||
    hostDevice?.name ||
    "本机 Mac";

  const statusPillLabel = isConsumerMode
    ? !consumerReachable
      ? "无线桥接未就绪"
      : consumerScreenStalled
        ? "画面信号中断 · 等待恢复"
        : consumerBtSuspended
          ? "已锁屏 · 请解锁手机"
          : isAgentDriving
            ? "✦ AI 正在占用操控手机"
            : consumerStandby
              ? "📱 手机自由使用中"
              : consumerMacControlActive && consumerControlConnected
                ? "⌨️ 电脑键鼠接管中"
                : consumerLive
                  ? consumerControlConnected
                    ? "实时画面 · 在线"
                    : consumerHasPaired
                      ? "蓝牙已断开 · 仅可观看"
                      : "实时画面 · 仅观看"
                  : consumerControlConnected && consumerScreenConnected
                    ? "待开启屏幕共享"
                    : consumerScreenConnected
                      ? consumerHasPaired
                        ? "Wi‑Fi 已连 · 蓝牙已断开"
                        : "Wi‑Fi 已连 · 待蓝牙"
                      : consumerControlConnected
                        ? "蓝牙已连 · 待投屏"
                        : consumerDisconnectedPaired
                          ? consumerStatus?.btState === "reconnecting"
                            ? "正在重连 · 请靠近电脑"
                            : "已断开 · 超出范围或休眠"
                          : consumerControlDiscoverable
                            ? "等待扫码连接"
                            : "等待连接"
    : !boundRunnerDevice
      ? "未开启真机操控"
      : !daemonReachable
        ? "服务未运行"
        : drivable
          ? status?.transport
            ? `${status.transport.toUpperCase()}${status.wda_rtt_ms ? ` · ${Math.round(status.wda_rtt_ms)}ms` : ""}`
            : "实时已连接"
          : reconnecting
            ? "正在连接…"
            : isBlocked
              ? "连接受阻"
              : status?.wda_locked
                ? "已锁屏"
                : status?.released || status?.human_handoff
                  ? "已归还待命"
                  : "未连接";

  const statusPillTitle = isConsumerMode && consumerLive
    ? `Wi‑Fi 屏幕共享在线${consumerStatus?.fps ? ` (${Math.round(consumerStatus.fps)} FPS)` : ""}${consumerControlConnected ? " · 蓝牙键鼠已连接" : " · 仅观看"}`
    : undefined;

  const standbyTitle =
    diag?.title ||
    (!daemonReachable
      ? "本机真机服务未启动"
      : reconnecting
        ? `正在无线连接 ${deviceName}…`
        : `${deviceName} 已交还（待命）`);

  const standbyHint =
    diag?.summary ||
    "点击下方「连接手机」按需建立无线连接；无需拿起手机解锁，同一 Wi-Fi 下即可直接连接并点亮屏幕。";

  if (!boundRunnerDevice && !isConsumerMode) {
    const qrSrc = inlinePairing
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(inlinePairing.qrSvg)}`
      : null;
    const remoteDevices = boundDevices.filter((d) => d.remoteControl.enabled);

    return (
      <div className="phone-stage">
        <div className="phone-stage-bar">
          <div className="phone-stage-bar-left">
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
            <span className="phone-stage-icon-badge" aria-hidden="true">
              <PhoneIcon size={14} />
            </span>
            <span className="phone-stage-name">手机互联</span>
            {remoteDevices.length > 0 && (
              <span className="phone-stage-pill live">已连 {remoteDevices.length} 台</span>
            )}
            <button
              type="button"
              className={`phone-header-mode-pill ${consumerConnected ? "live" : ""}`}
              onClick={() => handleSelectConnectionMode("consumer")}
              title="切换到消费级无线直连（免开发者模式 · Wi‑Fi + 蓝牙 HID）"
            >
              <span className="phone-header-mode-dot" aria-hidden="true" />
              <span>消费级直连 · 免开发者</span>
            </button>
          </div>

          <div className="phone-stage-bar-right">
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                void onRefreshDevices();
                void loadInlineQr();
                void refreshConsumerStatus();
              }}
              title="刷新二维码与设备状态"
            >
              <RefreshIcon size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              title="返回工作区"
            >
              <CloseIcon size={13} />
            </button>
          </div>
        </div>

        <div className="phone-onboard-body">
          <div className="phone-onboard-card">
            <div className="phone-onboard-head">
              <div className="phone-onboard-title">
                {remoteDevices.length > 0 ? "手机已连入 Disbot" : "用手机扫码连接这台 Mac"}
              </div>
              <div className="phone-onboard-sub">
                {remoteDevices.length > 0
                  ? "可在手机上随时指挥 Mac Agent、一键审批 Inbox 并以 UU 远程模式查看和操控电脑；也可以继续扫码添加其他手机。"
                  : "同 Wi-Fi 相机扫一下即可打开 Disbot 手机指挥台：发任务、批权限、远程看/控电脑，零安装零第三方账号。"}
              </div>
            </div>

            {remoteDevices.length > 0 && (
              <div className="phone-onboard-connected-list">
                {remoteDevices.map((d) => (
                  <div key={d.id} className="phone-onboard-connected-row">
                    <span className="pair-success-check" style={{ width: 22, height: 22 }}>
                      <CheckIcon size={12} />
                    </span>
                    <span style={{ fontWeight: 600, fontSize: 13.5 }}>{d.name}</span>
                    <span className="phone-paired-badge">局域网 Wi-Fi 直连</span>
                  </div>
                ))}
              </div>
            )}

            <div className="pair-qr-layout">
              <div className="pair-qr-box">
                {qrSrc ? (
                  <img className="pair-qr-img" src={qrSrc} alt="局域网配对二维码" />
                ) : (
                  <div className="pair-qr-loading">正在生成二维码…</div>
                )}
              </div>

              <div className="pair-qr-info">
                {inlinePairing && (
                  <>
                    <div className="pair-code-box">
                      <span className="pair-code-label">或手机打开下方地址输入 6 位配对码</span>
                      <span className="pair-code-digits">{inlinePairing.formattedCode}</span>
                    </div>

                    <div className="pair-url-row">
                      <span className="pair-url-text ext-mono" title={inlinePairing.url}>
                        http://{inlinePairing.lanIp || "127.0.0.1"}:{inlinePairing.port}/m
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(inlinePairing.url);
                            setInlineQrCopied(true);
                            window.setTimeout(() => setInlineQrCopied(false), 1800);
                          } catch {
                            // ignore
                          }
                        }}
                      >
                        {inlineQrCopied ? "已复制" : "复制链接"}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 28, height: 28 }}
                        onClick={() => void loadInlineQr()}
                        title="刷新一次性二维码"
                      >
                        <RefreshIcon size={12} />
                      </button>
                    </div>
                  </>
                )}

                <div className="pair-security-note">
                  一次性令牌 5 分钟过期；未配对的局域网设备访问会被自动拦截。
                </div>
              </div>
            </div>

            <div className="phone-onboard-upgrade">
              <div className="phone-onboard-upgrade-text">
                <div className="phone-onboard-upgrade-title">需要让 Mac / Agent 直接操控这台 iPhone？</div>
                <div className="phone-onboard-upgrade-sub">
                  支持零数据线、免开发者模式的消费级直连（Wi‑Fi + 蓝牙 HID），也支持开发者真机引擎（DeviceKit）。
                </div>
              </div>
              <div className="phone-onboard-upgrade-actions">
                <button
                  type="button"
                  className="btn btn-sm phone-connect-cta"
                  style={{ flexShrink: 0 }}
                  onClick={() => handleSelectConnectionMode("consumer")}
                >
                  <WifiSignalIcon size={12} />
                  <span>消费级直连（免开发者）</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => onOpenPairModal("runner", remoteDevices[0]?.id)}
                >
                  <SparkleThinIcon size={12} />
                  <span>开发者引擎</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="phone-stage">
      <div className="phone-stage-bar">
        <div className="phone-stage-bar-left">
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
          <span className="phone-stage-icon-badge" aria-hidden="true">
            <PhoneIcon size={14} />
          </span>
          <span className="phone-stage-name">{displayDeviceName}</span>
          <span
            className={`sidebar-web-state-dot ${drivable ? "alive" : "sleeping"}`}
            aria-hidden="true"
          />
          {modelLine && <span className="phone-stage-meta">{modelLine}</span>}
          <span
            className={`phone-stage-pill ${
              isConsumerMode &&
              (consumerScreenStalled ||
                consumerDisconnectedPaired ||
                consumerBtSuspended ||
                (consumerViewOnly && consumerHasPaired))
                ? "warn"
                : isConsumerMode && (consumerStandby || consumerMacControlActive || isAgentDriving)
                  ? "live"
                  : drivable
                    ? "live"
                    : ""
            }`}
            title={
              consumerStandby
                ? "手机原生软键盘与 120Hz 触控可用；AI 任务或点击「用电脑键鼠接管」时 1 秒自动连接"
                : consumerStatus?.disconnectReason || statusPillTitle
            }
          >
            {statusPillLabel}
          </span>
          {!isConsumerMode && (
            <button
              type="button"
              className="phone-header-mode-pill devicekit"
              onClick={() => handleSelectConnectionMode("consumer")}
              title="当前为开发者 USB 模式 (DeviceKit) · 点击切回消费级无线直连"
            >
              <span className="phone-header-mode-dot" aria-hidden="true" />
              <span>开发者模式 · 切回无线直连</span>
            </button>
          )}
          {isAgentDriving && (
            <span className="sidebar-agent-tag" title={`当前由 ${owner || "AI"} 占用`}>
              AI: {owner || "Agent"}
            </span>
          )}
          {isHumanTakeover && (
            <span
              className="sidebar-agent-tag paused"
              title={`你已临时接管真机，${pausedOwner || "AI"} 已暂停`}
            >
              已接管 · {pausedOwner || "AI"} 暂停
            </span>
          )}
          {!isConsumerMode && activeAppHint && (
            <span className="phone-stage-app-hint" title={activeAppHint.bundle}>
              {activeAppHint.name}
            </span>
          )}
        </div>

        <div className="phone-stage-bar-right">
          {isConsumerMode && !isAgentDriving && !isHumanTakeover && consumerHasPaired && (
            consumerMacControlActive && consumerControlConnected ? (
              <button
                type="button"
                className="btn btn-sm phone-return-btn"
                disabled={macControlBusy}
                onClick={() => void handleSetMacControl(false)}
                title="立即释放蓝牙键鼠连接，恢复手机原生软键盘与 120Hz 触控"
              >
                <span>{macControlBusy ? "归还中…" : "📱 归还手机（恢复手机打字）"}</span>
              </button>
            ) : consumerStandby ? (
              <button
                type="button"
                className="btn btn-sm phone-connect-cta"
                disabled={macControlBusy}
                onClick={() => void handleSetMacControl(true)}
                title="按需自动连接蓝牙键鼠（~1 秒），使用 Mac 鼠标与键盘直接操控手机"
              >
                <span>{macControlBusy ? "正在连接蓝牙键鼠…" : "⌨️ 用电脑键鼠接管"}</span>
              </button>
            ) : null
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenPairModal("qr")}
            title="生成局域网二维码，手机扫码即可远程查看和操控这台电脑"
          >
            <PlusIcon size={12} />
            <span>手机扫码控电脑</span>
          </button>

          {!isAgentDriving && !isHumanTakeover && (boundRunnerDevice || isConsumerMode) && (
            <button
              type="button"
              className={`btn btn-sm${consumerStandby ? "" : " phone-connect-cta"}`}
              onClick={() => onOpenAssignModal(activeAppHint)}
              title="把这台真机交给 AI 会话，直接用对话指挥手机完成操作"
            >
              <SparkleThinIcon size={12} />
              <span>让 AI 操控手机</span>
            </button>
          )}

          {isAgentDriving && (
            <>
              {isOwnerThreadRunning && (
                <button
                  type="button"
                  className="btn btn-sm phone-stop-btn"
                  disabled={ownerBusy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleStopAgentClick();
                  }}
                  title="立即停止正在运行的 AI 任务并释放手机控制权"
                >
                  <StopSquareIcon size={11} />
                  <span>{ownerBusy ? "停止中…" : "停止 AI"}</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm phone-connect-cta"
                disabled={ownerBusy}
                onClick={() => void handleTakeoverClick()}
                title="立刻接管真机鼠标与键盘控制权（不断开画面，暂停 AI）"
              >
                <HandControlIcon size={12} />
                <span>{ownerBusy ? "接管中…" : "我来接管手机"}</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={ownerBusy}
                onClick={() => void handleClearOwnerClick()}
                title="结束 AI 占用状态并恢复人工操控"
              >
                结束 AI 占用
              </button>
            </>
          )}

          {isHumanTakeover && (
            <>
              <button
                type="button"
                className="btn btn-sm phone-connect-cta"
                disabled={ownerBusy}
                onClick={() => void handleHandbackClick()}
                title="将控制权交回给 AI 继续执行任务"
              >
                <SparkleThinIcon size={12} />
                <span>{ownerBusy ? "交回中…" : "交回给 AI"}</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={ownerBusy}
                onClick={() => void handleClearOwnerClick()}
                title="结束 AI 占用状态并保持人工操控"
              >
                结束 AI 占用
              </button>
            </>
          )}

          {!isConsumerMode && boundRunnerDevice && daemonReachable && (
            <button
              type="button"
              className={`btn btn-sm ${drivable ? "" : "phone-connect-cta"}`}
              disabled={modeBusy || reconnecting}
              onClick={() => void handleToggleConnection()}
              title={
                drivable
                  ? "断开并交还真机（不占屏幕、不耗电）"
                  : "按需无线连接真机实时画面与操控"
              }
            >
              {modeBusy
                ? "处理中…"
                : reconnecting
                  ? "连接中…"
                  : drivable
                    ? "交还手机"
                    : "连接手机"}
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={handleReconnectStream}
            title="刷新连接状态与画面"
          >
            <RefreshIcon size={13} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="返回工作区"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div className="phone-stage-body">
        <div className="phone-stage-canvas">
          {/* Symmetric top HUD slot (reserves equal height to bottom IME slot so phone never shifts vertically) */}
          <div className="phone-stage-hud-slot top">
            {isAgentDriving && (
              <div className={`phone-screen-owner-bar agent-driving ${lockNudging ? "nudge" : ""}`}>
                <span className="phone-screen-owner-status">
                  <span className="hud-dot hud-dot-live" aria-hidden="true" />
                  <span>
                    ✦ AI（{owner || "Agent"}）{isOwnerThreadRunning ? "正在占用操控手机（手机软键盘暂隐藏）" : "已占用手机"}
                  </span>
                </span>
                <span className="phone-screen-owner-actions">
                  {isOwnerThreadRunning && (
                    <button
                      type="button"
                      className="phone-owner-action-btn danger"
                      disabled={ownerBusy}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleStopAgentClick();
                      }}
                      title="立即停止正在运行的 AI 并收回手机控制权"
                    >
                      <StopSquareIcon size={10} />
                      <span>停止 AI</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="phone-owner-action-btn primary"
                    disabled={ownerBusy}
                    onClick={() => void handleTakeoverClick()}
                    title="立刻接管真机鼠标与键盘控制权（不断开 Wi-Fi 画面）"
                  >
                    <HandControlIcon size={12} />
                    <span>接管</span>
                  </button>
                  <button
                    type="button"
                    className="phone-owner-action-btn subtle"
                    disabled={ownerBusy}
                    onClick={() => void handleClearOwnerClick()}
                    title="结束 Agent 占用状态"
                  >
                    结束占用
                  </button>
                </span>
              </div>
            )}

            {isHumanTakeover && (
              <div className="phone-screen-owner-bar takeover">
                <span className="phone-screen-owner-status">
                  <span className="hud-dot hud-dot-human" aria-hidden="true" />
                  <span>你已接管真机（{pausedOwner || "Agent"} 已暂停）</span>
                </span>
                <span className="phone-screen-owner-actions">
                  <button
                    type="button"
                    className="phone-owner-action-btn primary"
                    disabled={ownerBusy}
                    onClick={() => void handleHandbackClick()}
                    title="把真机控制权交回给 Agent 继续执行"
                  >
                    <SparkleThinIcon size={12} />
                    <span>交回给 Agent</span>
                  </button>
                  <button
                    type="button"
                    className="phone-owner-action-btn subtle"
                    disabled={ownerBusy}
                    onClick={() => void handleClearOwnerClick()}
                    title="结束 Agent 占用状态并转为普通人工模式"
                  >
                    结束占用
                  </button>
                </span>
              </div>
            )}

            {!isAgentDriving && !isHumanTakeover && isConsumerMode && consumerBtSuspended && (
              <div className="phone-screen-owner-bar locked-warning">
                <span className="phone-screen-owner-status">
                  <LockIcon size={12} />
                  <span>手机当前已锁屏 · 请 Face ID 解锁手机屏幕</span>
                </span>
              </div>
            )}

            {!isAgentDriving &&
              !isHumanTakeover &&
              !consumerBtSuspended &&
              isConsumerMode &&
              drivable &&
              consumerStandby && (
                <div className="phone-screen-owner-bar standby-free" role="status">
                  <span className="phone-screen-owner-status">
                    <span className="hud-dot hud-dot-human" aria-hidden="true" />
                    <span>📱 手机自由使用中（手机原生软键盘与触控可用）</span>
                  </span>
                  <span className="phone-screen-owner-actions">
                    <button
                      type="button"
                      className="phone-owner-action-btn primary"
                      disabled={macControlBusy}
                      onClick={() => void handleSetMacControl(true)}
                      title="按需连接蓝牙键鼠（~1 秒）开始电脑直控"
                    >
                      <span>{macControlBusy ? "正在连接蓝牙键鼠…" : "⌨️ 用电脑键鼠接管"}</span>
                    </button>
                  </span>
                </div>
              )}

            {!isAgentDriving &&
              !isHumanTakeover &&
              !consumerBtSuspended &&
              !consumerViewOnly &&
              isConsumerMode &&
              drivable &&
              consumerMacControlActive &&
              consumerControlConnected && (
                <div className="phone-screen-owner-bar mac-active" role="status">
                  <span className="phone-screen-owner-status">
                    <span className="hud-dot hud-dot-live" aria-hidden="true" />
                    <span>⌨️ 电脑键鼠接管中（手机软键盘暂隐藏 · 闲置 15 秒自动归还）</span>
                  </span>
                  <span className="phone-screen-owner-actions">
                    <button
                      type="button"
                      className="phone-owner-action-btn primary"
                      disabled={macControlBusy}
                      onClick={() => void handleSetMacControl(false)}
                      title="立即断开蓝牙键鼠，恢复手机原生软键盘与 120Hz 触控"
                    >
                      <span>{macControlBusy ? "归还中…" : "📱 归还手机"}</span>
                    </button>
                  </span>
                </div>
              )}

            {!isAgentDriving && !isHumanTakeover && !consumerBtSuspended && consumerViewOnly && (
              <div className={`phone-screen-owner-bar ${consumerHasPaired ? "locked-warning" : "view-only"}`} role="status">
                <span className="phone-screen-owner-status">
                  <span className="hud-dot hud-dot-viewonly" aria-hidden="true" />
                  <span>{consumerViewOnlyMessage}</span>
                </span>
                {(!consumerControlDiscoverable || consumerHasPaired) && (
                  <span className="phone-screen-owner-actions">
                    <button
                      type="button"
                      className="phone-owner-action-btn primary"
                      disabled={consumerBusy}
                      onClick={() =>
                        void (consumerHasPaired ? handleConsumerReconnect() : handleConsumerPrepare())
                      }
                      title={
                        consumerHasPaired
                          ? "主动触发蓝牙重连并开启「Disbot」90 秒广播窗口"
                          : `开启本机蓝牙可发现，随后在 iPhone「设置 → 蓝牙」点选「${consumerBtName}」`
                      }
                    >
                      <span>
                        {consumerBusy
                          ? "处理中…"
                          : consumerHasPaired
                            ? "尝试重连"
                            : "开启蓝牙可发现"}
                      </span>
                    </button>
                  </span>
                )}
              </div>
            )}

            {!isAgentDriving &&
              !isHumanTakeover &&
              !consumerBtSuspended &&
              !consumerViewOnly &&
              isConsumerMode &&
              drivable &&
              needsAssistiveTouch && (
                <div className="phone-screen-owner-bar view-only" role="status">
                  <span className="phone-screen-owner-status">
                    <span className="hud-dot hud-dot-viewonly" aria-hidden="true" />
                    <span>检测到手机尚未开启辅助触控</span>
                  </span>
                  <span className="phone-screen-owner-actions">
                    <button
                      type="button"
                      className="phone-owner-action-btn primary"
                      disabled={assistiveTouchBusy}
                      onClick={() => void handlePopAssistiveTouch()}
                      title="通过蓝牙键盘在 iPhone 顶部搜索栏直接弹出「辅助触控」开关，无需翻系统设置"
                    >
                      <span>
                        {assistiveTouchBusy ? "正在弹出…" : "在手机屏幕顶部弹出开关"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="phone-owner-action-btn subtle"
                      onClick={() => setAssistiveTouchDismissed(true)}
                      title="如果手机已经开启辅助触控，点此关闭提示"
                      aria-label="已开启辅助触控，关闭提示"
                    >
                      <span>已开启 ×</span>
                    </button>
                  </span>
                </div>
              )}
          </div>

          <div className="phone-device-stage-row">
            <div
              className={`phone-device-frame ${drivable ? "live" : "standby"} ${
                geom.isLandscape ? "landscape" : "portrait"
              } cutout-${geom.spec.cutout}`}
              style={
                {
                  "--phone-bezel-x": `${geom.isLandscape ? geom.spec.bezelY : geom.spec.bezelX}px`,
                  "--phone-bezel-y": `${geom.isLandscape ? geom.spec.bezelX : geom.spec.bezelY}px`,
                  "--phone-screen-radius": `${geom.spec.screenRadiusPx}px`,
                  "--phone-aspect-w": String(geom.aspectWidth),
                  "--phone-aspect-h": String(geom.aspectHeight),
                } as React.CSSProperties
              }
            >
              {/* Subtle tactile physical side buttons (clickable when human control is unlocked in DeviceKit mode) */}
              {!geom.isLandscape && (
                <>
                  <button
                    type="button"
                    className="phone-side-btn left vol-up"
                    disabled={!canHumanControl || isConsumerMode}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      flashKbdEcho("音量 +");
                      void dispatchInput({ type: "shortcut", name: "volume_up" }, "音量 +");
                    }}
                    title={
                      isConsumerMode
                        ? "消费级蓝牙 HID 模式暂不透传音量键"
                        : isAgentDriving
                          ? "Agent 正在操控真机 · 点击上方「接管」后可调节音量"
                          : "物理侧键：音量 +"
                    }
                    aria-label="音量加"
                  />
                  <button
                    type="button"
                    className="phone-side-btn left vol-down"
                    disabled={!canHumanControl || isConsumerMode}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      flashKbdEcho("音量 -");
                      void dispatchInput({ type: "shortcut", name: "volume_down" }, "音量 -");
                    }}
                    title={
                      isConsumerMode
                        ? "消费级蓝牙 HID 模式暂不透传音量键"
                        : isAgentDriving
                          ? "Agent 正在操控真机 · 点击上方「接管」后可调节音量"
                          : "物理侧键：音量 -"
                    }
                    aria-label="音量减"
                  />
                  <span className="phone-side-btn right power" aria-hidden="true" />
                </>
              )}

              <div className="phone-device-glass">
                {!drivable && geom.spec.cutout === "dynamic-island" && !geom.isLandscape && (
                  <div className="phone-device-island" aria-hidden="true" />
                )}
                {!drivable && geom.spec.cutout === "notch" && !geom.isLandscape && (
                  <div className="phone-device-notch-classic" aria-hidden="true" />
                )}
                {geom.spec.cutout === "classic" && !geom.isLandscape && (
                  <div className="phone-device-speaker" aria-hidden="true" />
                )}

                {drivable ? (
                <div
                  ref={screenElRef}
                  className={`phone-device-screen ${
                    canHumanControl
                      ? usePointerLockMode
                        ? isPointerLocked
                          ? "interactive pointer-locked"
                          : "interactive consumer-unlocked"
                        : "interactive"
                      : "agent-locked"
                  }`}
                  style={{ aspectRatio: `${geom.aspectWidth} / ${geom.aspectHeight}` }}
                  onPointerEnter={handlePointerEnter}
                  onPointerMove={handlePointerMove}
                  onPointerDown={handlePointerDown}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerCancel}
                  onContextMenu={(e) => {
                    if (usePointerLockMode && pointerLockedRef.current) {
                      e.preventDefault();
                    }
                  }}
                  onWheel={handleWheel}
                  title={
                    isAgentDriving
                      ? `Agent (${owner || "Agent"}) 正在操控真机 · 点击上方「接管」即可手动操作`
                      : isAbsolutePointer
                        ? "1:1 绝对指针已就绪 · 直接悬停点击与拖拽，支持 Mac 键盘打字"
                        : usePointerLockMode
                          ? isPointerLocked
                            ? "已接管手机鼠标与键盘 · 按 Esc 或右键退回电脑鼠标"
                            : "点击画面接管手机鼠标（自动隐藏电脑箭头，零偏差直控）"
                          : `1:1 ${geom.spec.label} (${geom.logicalWidth}×${geom.logicalHeight}) · 点按定位点击与拖拽 · 滚轮滚动`
                  }
                >
                {streamUrl && !streamFailed ? (
                  <>
                    <img
                      key={streamUrl}
                      ref={imgRef}
                      className={`phone-device-img${consumerScreenStalled ? " stalled" : ""}`}
                      src={streamUrl}
                      alt={deviceName}
                      draggable={false}
                      style={streamReady ? undefined : { opacity: 0, position: "absolute" }}
                      onLoad={(e) => {
                        setStreamReady(true);
                        const el = e.currentTarget;
                        if (el.naturalWidth > 40 && el.naturalHeight > 40) {
                          setLiveImgSize({ w: el.naturalWidth, h: el.naturalHeight });
                        }
                      }}
                      onError={(e) => {
                        if (!e.currentTarget.getAttribute("src")) return;
                        setStreamFailed(true);
                        setStreamReady(false);
                        preloadFallbackShot(getFallbackShotUrl());
                        if (isConsumerMode) {
                          void refreshConsumerStatus();
                        } else {
                          void onRefreshStatus();
                        }
                      }}
                    />
                    {!streamReady && (
                      <div className="phone-device-placeholder">
                        <span>
                          {isConsumerMode ? "正在拉取 Wi‑Fi 实时画面…" : "正在拉取真机实时画面…"}
                        </span>
                      </div>
                    )}
                  </>
                ) : fallbackShotUrl ? (
                  <img
                    ref={imgRef}
                    className="phone-device-img"
                    src={fallbackShotUrl}
                    alt={deviceName}
                    draggable={false}
                    onLoad={(e) => {
                      const el = e.currentTarget;
                      if (el.naturalWidth > 40 && el.naturalHeight > 40) {
                        setLiveImgSize({ w: el.naturalWidth, h: el.naturalHeight });
                      }
                    }}
                    onError={() => {
                      setFallbackShotUrl(null);
                    }}
                  />
                ) : (
                  <div
                    className="phone-device-placeholder"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                  >
                    <span>实时流暂不可用</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleReconnectStream}
                    >
                      重连画面
                    </button>
                  </div>
                )}

                {isConsumerMode && consumerScreenStalled && (
                  <div className="phone-stalled-overlay" role="status">
                    <div className="phone-stalled-pill">
                      <span className="phone-stalled-dot" aria-hidden="true" />
                      <span>
                        画面传输已中断（手机可能超出 Wi‑Fi 范围或已停止直播）· 正在等待恢复…
                      </span>
                    </div>
                  </div>
                )}

                {isRedacted && (
                  <div className="phone-privacy-overlay">
                    <div className="phone-privacy-title">隐私画面已自动遮挡</div>
                    <div className="phone-privacy-sub">
                      当前为密码或敏感系统界面，请在真机上完成输入后自动恢复。
                    </div>
                  </div>
                )}

                {ripples.map((r) => (
                  <span
                    key={r.id}
                    className="surf-click-ripple"
                    style={{ left: `${r.xPct}%`, top: `${r.yPct}%` }}
                    aria-hidden="true"
                  />
                ))}
              </div>
            ) : (
              <div
                className="phone-device-screen standby"
                style={{ aspectRatio: `${geom.aspectWidth} / ${geom.aspectHeight}` }}
              >
                <div className="phone-standby-content phone-flow-card">
                  {isConsumerMode ? (
                    (() => {
                      const unifiedQrSrc = consumerPairing?.qrSvg
                        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(consumerPairing.qrSvg)}`
                        : null;
                      const btConnectedName =
                        consumerStatus?.btConnectedDeviceName ||
                        consumerStatus?.peerDeviceName ||
                        "iPhone";

                      // State 1 — Returning / Already-Paired Bluetooth (btHidConnected && !screenStreaming)
                      if (consumerControlConnected && !consumerScreenStreaming) {
                        return (
                          <div className="phone-progressive-view">
                            <div className="phone-progressive-pill ok">
                              <CheckIcon size={11} />
                              <span>蓝牙键鼠已自动连接（{btConnectedName}）</span>
                            </div>

                            {consumerBtSuspended && (
                              <div className="phone-bt-suspended-banner" role="status">
                                <LockIcon size={12} />
                                <span>手机当前已锁屏 · 请 Face ID 解锁手机屏幕</span>
                              </div>
                            )}

                            {!consumerBtSuspended && needsAssistiveTouch && (
                              <div className="phone-assistive-banner" role="status">
                                <button
                                  type="button"
                                  className="phone-assistive-btn"
                                  disabled={assistiveTouchBusy}
                                  onClick={() => void handlePopAssistiveTouch()}
                                  title="通过蓝牙键盘在 iPhone 顶部搜索栏直接弹出「辅助触控」开关，点一下即可开启"
                                >
                                  {assistiveTouchBusy
                                    ? "正在手机屏幕顶部弹出开关…"
                                    : "检测到手机尚未开启辅助触控 · 点此在手机屏幕顶部弹出开关"}
                                </button>
                              </div>
                            )}

                            <div className="phone-progressive-hero">
                              <div className="phone-standby-title ready">
                                在手机点「开启屏幕共享」即可看到画面
                              </div>
                              <div className="phone-standby-hint">
                                打开 iPhone 上的 Disbot 点「一键开启屏幕共享」（或下拉控制中心长按录屏选 Disbot）
                              </div>
                            </div>

                            <div className="phone-bt-test-card">
                              <div className="phone-bt-test-title">
                                蓝牙操控已就绪 · 可直接控制手机
                              </div>
                              <div className="phone-bt-test-actions">
                                <button
                                  type="button"
                                  className="phone-bt-test-btn"
                                  disabled={btTestBusy !== null}
                                  onClick={() => void handleConsumerBtQuickTest("home")}
                                  title="通过蓝牙发送 ⌘H，让 iPhone 返回主屏幕"
                                >
                                  <HomeIcon size={12} />
                                  <span>{btTestBusy === "home" ? "发送中…" : "回手机桌面"}</span>
                                </button>
                                <button
                                  type="button"
                                  className="phone-bt-test-btn"
                                  disabled={btTestBusy !== null}
                                  onClick={() => void handleConsumerBtQuickTest("spotlight")}
                                  title="通过蓝牙发送 ⌘Space，打开 iPhone 聚焦搜索"
                                >
                                  <SearchIcon size={12} />
                                  <span>{btTestBusy === "spotlight" ? "发送中…" : "打开手机搜索"}</span>
                                </button>
                              </div>
                            </div>

                            <button
                              type="button"
                              className="phone-qr-expand-link"
                              onClick={() => {
                                const next = !showConsumerQr;
                                setShowConsumerQr(next);
                                if (next && !consumerPairing) void loadConsumerQr();
                              }}
                            >
                              {showConsumerQr
                                ? "收起连接二维码"
                                : "还没装好或需扫码唤醒手机端？显示连接二维码"}
                            </button>

                            {showConsumerQr && (
                              <div className="phone-unified-qr-wrap compact">
                                <div className="phone-unified-qr-box">
                                  {unifiedQrSrc ? (
                                    <img
                                      className="phone-unified-qr-img"
                                      src={unifiedQrSrc}
                                      alt="手机扫码一键连接二维码"
                                    />
                                  ) : (
                                    <div className="phone-unified-qr-loading">
                                      {consumerQrLoading ? "生成二维码…" : "点击下方刷新"}
                                    </div>
                                  )}
                                </div>
                                {consumerPairing?.formattedCode && (
                                  <div className="phone-unified-qr-code">
                                    配对码 <span className="ext-mono">{consumerPairing.formattedCode}</span>
                                  </div>
                                )}
                              </div>
                            )}

                            <button
                              type="button"
                              className="btn"
                              style={{ width: "100%", justifyContent: "center" }}
                              onClick={() => void refreshConsumerStatus()}
                            >
                              刷新连接状态
                            </button>
                          </div>
                        );
                      }

                      // State 3 — Wi-Fi App Connected, Waiting Only for First-Time Bluetooth
                      if (consumerScreenConnected && !consumerControlConnected && !consumerScreenStreaming) {
                        return (
                          <div className="phone-progressive-view">
                            <div className="phone-progressive-pill ok">
                              <CheckIcon size={11} />
                              <span>
                                手机端已连上局域网
                                {consumerStatus?.peerDeviceName ? `（${consumerStatus.peerDeviceName}）` : ""}
                              </span>
                            </div>

                            <div className="phone-progressive-hero">
                              <div className="phone-standby-title">
                                {blePairingAdvertising
                                  ? "请在手机 Disbot 点「一键弹窗配对蓝牙」"
                                  : `请在 iPhone「设置 → 蓝牙」点一下「${consumerBtName}」`}
                              </div>
                              <div className="phone-standby-hint">
                                {blePairingAdvertising
                                  ? `无需翻系统设置，在手机弹窗点「配对」即可自动连上；若未弹出也可在蓝牙设置点选「${consumerBtName}」`
                                  : "仅首次需要确认，之后每次自动重连"}
                              </div>
                            </div>

                            {!consumerControlDiscoverable && (
                              <button
                                type="button"
                                className="btn phone-connect-cta"
                                style={{ width: "100%", justifyContent: "center" }}
                                disabled={consumerBusy}
                                onClick={() => void handleConsumerPrepare()}
                              >
                                {consumerBusy ? "正在开启蓝牙可发现…" : "开启电脑蓝牙可发现"}
                              </button>
                            )}

                            <button
                              type="button"
                              className="btn"
                              style={{ width: "100%", justifyContent: "center" }}
                              onClick={() => void refreshConsumerStatus()}
                            >
                              刷新连接状态
                            </button>
                          </div>
                        );
                      }

                      // State 0a — Healthy Intentional Standby (BLE HID released so iPhone soft keyboard & 120Hz touch work natively!)
                      if (consumerStandby && !consumerScreenStreaming) {
                        return (
                          <div className="phone-progressive-view">
                            <div className="phone-progressive-pill ok">
                              <CheckIcon size={11} />
                              <span>
                                已配对 {consumerKnownDeviceName}（已释放蓝牙，不影响手机打字与滑动）
                              </span>
                            </div>

                            <div className="phone-progressive-hero">
                              <div className="phone-standby-title ready">
                                📱 手机自由使用中
                              </div>
                              <div className="phone-standby-hint">
                                开启屏幕共享后可让 AI 操控（1 秒自动连蓝牙，用完即断）；或点击下方按钮随时用电脑键鼠接管。
                              </div>
                            </div>

                            <button
                              type="button"
                              className="btn phone-connect-cta"
                              style={{ width: "100%", justifyContent: "center" }}
                              disabled={macControlBusy}
                              onClick={() => void handleSetMacControl(true)}
                            >
                              {macControlBusy ? "正在连接蓝牙键鼠…" : "⌨️ 用电脑键鼠接管"}
                            </button>

                            <button
                              type="button"
                              className="phone-qr-expand-link"
                              onClick={() => {
                                const next = !showConsumerQr;
                                setShowConsumerQr(next);
                                if (next && !consumerPairing) void loadConsumerQr();
                              }}
                            >
                              {showConsumerQr ? "收起连接二维码" : "重新扫码连接 / 更换手机"}
                            </button>

                            {showConsumerQr && (
                              <div className="phone-unified-qr-wrap compact">
                                <div className="phone-unified-qr-box">
                                  {unifiedQrSrc ? (
                                    <img
                                      className="phone-unified-qr-img"
                                      src={unifiedQrSrc}
                                      alt="重新扫码连接二维码"
                                    />
                                  ) : (
                                    <div className="phone-unified-qr-loading">
                                      {consumerQrLoading ? "生成二维码…" : "点击下方刷新"}
                                    </div>
                                  )}
                                </div>
                                {consumerPairing?.formattedCode && (
                                  <div className="phone-unified-qr-code">
                                    配对码{" "}
                                    <span className="ext-mono">
                                      {consumerPairing.formattedCode}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}

                            <button
                              type="button"
                              className="phone-forget-link"
                              disabled={consumerBusy}
                              onClick={() => void handleForgetConsumerPhoneClick()}
                            >
                              忘记此手机
                            </button>
                          </div>
                        );
                      }

                      // State 0b — Previously Paired Phone Out-of-Range / Both Disconnected
                      if (consumerDisconnectedPaired) {
                        return (
                          <div className="phone-progressive-view">
                            <div className="phone-progressive-pill warn">
                              <span className="phone-stalled-dot" aria-hidden="true" />
                              <span>
                                {consumerAdvertisingReconnect
                                  ? "蓝牙广播已开启 · 等待手机确认重连"
                                  : consumerStatus?.btState === "reconnecting"
                                    ? "连接已断开 · 正在尝试自动重连"
                                    : "连接已断开 · 正在等待手机回到范围"}
                              </span>
                            </div>

                            <div className="phone-progressive-hero">
                              <div className="phone-standby-title">
                                {consumerKnownDeviceName} 蓝牙与画面已断开
                              </div>
                              <div className="phone-standby-hint">
                                {consumerAdvertisingReconnect
                                  ? "电脑已开启「Disbot」蓝牙广播 · 请在手机 Disbot 点「一键配对 / 重连蓝牙」（或在系统蓝牙点选「Disbot」）"
                                  : consumerStatus?.disconnectReason ||
                                    "手机可能超出了蓝牙/Wi‑Fi 有效距离、关闭了蓝牙或已息屏。将手机靠近电脑后会自动恢复蓝牙键鼠连接。"}
                              </div>
                            </div>

                            <button
                              type="button"
                              className="btn phone-connect-cta"
                              style={{ width: "100%", justifyContent: "center" }}
                              disabled={consumerBusy || macControlBusy}
                              onClick={() => void handleConsumerReconnect()}
                            >
                              {consumerBusy ? "正在尝试重连…" : "立即尝试重连"}
                            </button>

                            <button
                              type="button"
                              className="phone-qr-expand-link"
                              onClick={() => {
                                const next = !showConsumerQr;
                                setShowConsumerQr(next);
                                if (next && !consumerPairing) void loadConsumerQr();
                              }}
                            >
                              {showConsumerQr ? "收起连接二维码" : "重新扫码连接 / 更换手机"}
                            </button>

                            {showConsumerQr && (
                              <div className="phone-unified-qr-wrap compact">
                                <div className="phone-unified-qr-box">
                                  {unifiedQrSrc ? (
                                    <img
                                      className="phone-unified-qr-img"
                                      src={unifiedQrSrc}
                                      alt="重新扫码连接二维码"
                                    />
                                  ) : (
                                    <div className="phone-unified-qr-loading">
                                      {consumerQrLoading ? "生成二维码…" : "点击下方刷新"}
                                    </div>
                                  )}
                                </div>
                                {consumerPairing?.formattedCode && (
                                  <div className="phone-unified-qr-code">
                                    配对码{" "}
                                    <span className="ext-mono">
                                      {consumerPairing.formattedCode}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}

                            <button
                              type="button"
                              className="phone-forget-link"
                              disabled={consumerBusy}
                              onClick={() => void handleForgetConsumerPhoneClick()}
                            >
                              忘记此手机
                            </button>
                          </div>
                        );
                      }

                      // State 2 — Brand-New / Disconnected: Unified 1-QR Connect Screen
                      return (
                        <div className="phone-progressive-view">
                          {!consumerReachable && (
                            <div className="phone-progressive-pill error">
                              <span>无线直连服务暂未响应</span>
                            </div>
                          )}

                          <div className="phone-progressive-hero">
                            <div className="phone-standby-title">
                              手机扫一扫，连接这台电脑
                            </div>
                            <div className="phone-standby-hint">
                              用 iPhone 系统相机或 Disbot 扫码，自动配对局域网并在手机端引导开启
                            </div>
                          </div>

                          <div className="phone-unified-qr-wrap">
                            <div className="phone-unified-qr-box">
                              {unifiedQrSrc ? (
                                <img
                                  className="phone-unified-qr-img"
                                  src={unifiedQrSrc}
                                  alt="手机扫一扫连接电脑二维码"
                                />
                              ) : (
                                <div className="phone-unified-qr-loading">
                                  {consumerQrLoading ? "正在生成二维码…" : "等待生成二维码…"}
                                </div>
                              )}
                            </div>
                            {consumerPairing?.formattedCode && (
                              <div className="phone-unified-qr-code">
                                备用配对码 <span className="ext-mono">{consumerPairing.formattedCode}</span>
                              </div>
                            )}
                          </div>

                          <div className="phone-unified-qr-note">
                            无需翻系统设置：手机扫码后在 App 内弹窗点「配对」→ 点「开始直播」即可完成
                          </div>

                          {!consumerStatus?.bridgeRunning ? (
                            <button
                              type="button"
                              className="btn phone-connect-cta"
                              style={{ width: "100%", justifyContent: "center" }}
                              disabled={consumerBusy}
                              onClick={() => {
                                void handleConsumerPrepare();
                                void loadConsumerQr();
                              }}
                            >
                              {consumerBusy ? "正在开启服务…" : "开启无线直连服务"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              style={{ width: "100%", justifyContent: "center" }}
                              onClick={() => {
                                void refreshConsumerStatus();
                                void loadConsumerQr();
                              }}
                            >
                              刷新连接状态
                            </button>
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <>
                      {/* Real-time live USB / Wi-Fi / VPN hardware status strip */}
                      {diag?.liveProbe && (
                        <div className="phone-live-pills">
                          <span
                            className={`phone-live-pill ${diag.liveProbe.usb.matchedBound ? "ok" : ""}`}
                            title={
                              diag.liveProbe.usb.matchedBound
                                ? "已通过 USB 数据线实时检测到此手机"
                                : "当前未检测到此手机的 USB 连线"
                            }
                          >
                            <span className="phone-live-dot" aria-hidden="true" />
                            <span>
                              USB：{diag.liveProbe.usb.matchedBound ? "已插线" : "未插线"}
                            </span>
                          </span>
                          <span
                            className={`phone-live-pill ${diag.liveProbe.wifi.discovered ? "ok" : ""}`}
                            title={
                              diag.liveProbe.wifi.discovered
                                ? "已在当前局域网实时发现此手机"
                                : "当前局域网未收到此手机的在线广播"
                            }
                          >
                            <span className="phone-live-dot" aria-hidden="true" />
                            <span>
                              Wi-Fi：
                              {diag.liveProbe.wifi.discovered
                                ? diag.liveProbe.wifi.ip
                                  ? `已发现 (${diag.liveProbe.wifi.ip})`
                                  : "已发现"
                                : "未发现"}
                            </span>
                          </span>
                          {diag.liveProbe.vpnOrProxy.detected && (
                            <span
                              className="phone-live-pill error"
                              title={diag.liveProbe.vpnOrProxy.detail || "检测到本机 VPN/TUN"}
                            >
                              <span className="phone-live-dot" aria-hidden="true" />
                              <span>代理 TUN</span>
                            </span>
                          )}
                        </div>
                      )}

                      <div className="phone-flow-header">
                        <div
                          className={`phone-standby-title ${isBlocked ? "error" : diag?.canAutoConnect ? "ready" : ""}`}
                        >
                          {standbyTitle}
                        </div>
                        {diag?.liveProbe?.isSavedOfflineRecord && (
                          <span className="phone-saved-badge">已绑定记录 · 当前离线</span>
                        )}
                        <div className="phone-standby-hint">{standbyHint}</div>
                      </div>

                      {/* Crisp 4-Step Live Serial Connection Stepper */}
                      {diag?.steps && diag.steps.length > 0 && (
                        <div className="phone-flow-stepper">
                          {diag.steps.map((st, idx) => (
                            <div key={st.id} className={`phone-flow-step ${st.status}`}>
                              <span className={`phone-flow-badge ${st.status}`} aria-hidden="true">
                                {st.status === "done" ? (
                                  <CheckIcon size={10} />
                                ) : st.status === "blocked" ? (
                                  "!"
                                ) : (
                                  idx + 1
                                )}
                              </span>
                              <div className="phone-flow-step-body">
                                <div className="phone-flow-step-label">{st.label}</div>
                                <div className="phone-flow-step-detail">{st.detail}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Single Concrete Next Action */}
                      {diag?.actionHint && (
                        <div
                          className={`phone-diag-action ${isBlocked ? "error" : diag.canAutoConnect ? "ready" : ""}`}
                        >
                          {diag.actionHint}
                        </div>
                      )}

                      {daemonReachable && (
                        <button
                          type="button"
                          className="btn phone-connect-cta"
                          style={{ width: "100%", justifyContent: "center", marginTop: 2 }}
                          disabled={modeBusy || reconnecting}
                          onClick={() => void handleToggleConnection()}
                        >
                          {modeBusy || reconnecting
                            ? "正在建立连接…"
                            : diag?.primaryActionLabel || (isBlocked ? "重试连接" : "连接手机")}
                        </button>
                      )}

                      {boundRunnerDevice && onRemoveDevice && !reconnecting && (
                        <button
                          type="button"
                          className="phone-unbind-link"
                          disabled={removingDevice}
                          onClick={async () => {
                            setRemovingDevice(true);
                            try {
                              await onRemoveDevice(boundRunnerDevice.id);
                              await onRefreshStatus();
                            } finally {
                              setRemovingDevice(false);
                            }
                          }}
                        >
                          {removingDevice ? "正在解绑…" : "移除此已绑定设备记录"}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

                {!drivable && geom.spec.hasHomeIndicator && (
                  <div className="phone-device-homebar" aria-hidden="true" />
                )}
                {geom.spec.hasHomeButton && !geom.isLandscape && (
                  <div className="phone-device-homebtn" aria-hidden="true" />
                )}
              </div>
            </div>

            {/* Compact, labeled 4-action hardware rail (mutating buttons locked while Agent drives; Screenshot stays available) */}
            {drivable && (
              <div className="phone-hw-toolbar" role="toolbar" aria-label="真机快捷控制">
                <button
                  type="button"
                  className="phone-hw-btn"
                  disabled={!canHumanControl}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    flashKbdEcho("返回主屏幕");
                    void dispatchInput({ type: "shortcut", name: "home" }, "已返回主屏幕");
                  }}
                  title={
                    isAgentDriving
                      ? "Agent 正在操控真机 · 点击「接管」后可操作主屏"
                      : "返回 iPhone 主屏幕 (Home)"
                  }
                >
                  <HomeIcon size={15} />
                  <span className="phone-hw-label">主屏</span>
                </button>
                <button
                  type="button"
                  className={`phone-hw-btn${backBusy ? " busy" : ""}`}
                  disabled={!canHumanControl || backBusy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    void handleBackClick();
                  }}
                  title={
                    isAgentDriving
                      ? "Agent 正在操控真机 · 点击「接管」后可返回上一页"
                      : "智能返回上一页（边缘手势 → 左上角返回 → 快捷键 · 支持 ⌘[ 或鼠标侧键）"
                  }
                >
                  <ArrowLeftIcon size={15} />
                  <span className="phone-hw-label">{backBusy ? "返回中" : "返回"}</span>
                </button>
                <button
                  type="button"
                  className="phone-hw-btn"
                  disabled={!canHumanControl}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    focusPhoneKeyboard();
                    flashKbdEcho("打开聚焦搜索（可直接打字）");
                    void dispatchInput({ type: "shortcut", name: "spotlight" }, "已打开聚焦搜索");
                  }}
                  title={
                    isAgentDriving
                      ? "Agent 正在操控真机 · 点击「接管」后可打开搜索"
                      : "回到桌面并打开 Spotlight 搜索，随后可直接用电脑键盘打字"
                  }
                >
                  <SearchIcon size={14} />
                  <span className="phone-hw-label">搜索</span>
                </button>
                {isConsumerMode && (
                  <button
                    type="button"
                    className="phone-hw-btn"
                    disabled={!canHumanControl}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      flashKbdEcho("已校准光标 (0, 0)");
                      void dispatchInput({ type: "reset_cursor" }, "已重置虚拟蓝牙光标原点");
                    }}
                    title={
                      isAgentDriving
                        ? "Agent 正在操控真机 · 点击「接管」后可校准光标"
                        : "重置蓝牙 HID 虚拟光标原点至左上角，修正点击偏移"
                    }
                  >
                    <CrosshairIcon size={14} />
                    <span className="phone-hw-label">校准光标</span>
                  </button>
                )}
                <button
                  type="button"
                  className="phone-hw-btn"
                  disabled={shotBusy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleSaveScreenshot()}
                  title={
                    isConsumerMode
                      ? "保存当前消费级直连画面为高清截屏"
                      : "截取高清图：自动复制到 Mac 剪贴板并保存到桌面"
                  }
                >
                  <CameraIcon size={15} />
                  <span className="phone-hw-label">截屏</span>
                </button>
              </div>
            )}
          </div>

          {/* Symmetric bottom HUD slot (Direct Mac Keyboard & Chinese IME status bar aligned to phone centerline) */}
          <div className="phone-stage-hud-slot bottom">
            {drivable &&
              (isAgentDriving ? (
                <div
                  className={`phone-kbd-bar locked ${lockNudging ? "nudge" : ""}`}
                  onClick={flashAgentLockedHint}
                  title="当前由 Agent 独占操控，已自动锁定本机鼠键输入防止冲突；点击上方「接管」即可随时介入"
                >
                  <LockIcon size={12} />
                  <span className={`phone-kbd-text ${kbdEcho ? "echo" : ""}`}>
                    {kbdEcho || "Agent 正在操控 · 点击「接管」可复用 Mac 鼠键介入"}
                  </span>
                </div>
              ) : isConsumerMode && consumerStandby ? (
                <div
                  className="phone-kbd-bar standby-free"
                  title="当前已归还手机原生键盘与触控；点击右侧按钮可在 1 秒内用电脑键鼠接管"
                >
                  <span className="phone-kbd-dot live" aria-hidden="true" />
                  <span className={`phone-kbd-text ${kbdEcho ? "echo" : ""}`}>
                    {kbdEcho || "📱 手机自由使用中（手机原生软键盘与触控可用）"}
                  </span>
                  <button
                    type="button"
                    className="phone-kbd-mode-pill primary"
                    disabled={macControlBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleSetMacControl(true);
                    }}
                  >
                    {macControlBusy ? "连接中…" : "用电脑键鼠接管"}
                  </button>
                </div>
              ) : consumerViewOnly ? (
                <div
                  className="phone-kbd-bar locked"
                  onClick={() => {
                    if (!consumerControlDiscoverable) {
                      void handleConsumerPrepare();
                    } else {
                      flashNotice(`请在 iPhone「设置 → 蓝牙」点选「${consumerBtName}」以启用键鼠控制`);
                    }
                  }}
                  title={`Wi‑Fi 画面通道已独立连通；配对蓝牙「${consumerBtName}」后即可启用 Mac 键鼠与 Agent 点击`}
                >
                  <KeyboardIcon size={13} />
                  <span className={`phone-kbd-text ${kbdEcho ? "echo" : ""}`}>
                    {kbdEcho || consumerViewOnlyMessage}
                  </span>
                </div>
              ) : (
                <div
                  className={`phone-kbd-bar ${kbdFocused ? "active" : ""} ${isPointerLocked ? "pointer-locked" : ""} ${imeComposing ? "composing" : ""}`}
                  onClick={focusPhoneKeyboard}
                  title={
                    isConsumerMode
                      ? isPointerLocked
                        ? "已接管手机鼠标与键盘 · 按 Esc、右键或用力甩出边框退回电脑鼠标"
                        : "点击手机画面接管鼠标（自动隐藏电脑箭头，零偏差直控），同时支持 Mac 键盘打字"
                      : "点击即可直接用 Mac 键盘在手机当前光标处打字（支持中英文、回车、退格、方向键、⌘V 粘贴、⌘A/C/Z）"
                  }
                >
                  <textarea
                    ref={imeInputRef}
                    rows={1}
                    className="phone-ime-capture"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-label="电脑键盘直输到手机"
                    onFocus={() => setKbdFocused(true)}
                    onBlur={() => {
                      flushPendingText();
                      flushPendingBackspace();
                      setKbdFocused(false);
                      setImeComposing("");
                    }}
                    onKeyDown={handleImeKeyDown}
                    onChange={handleImeChange}
                    onCompositionStart={handleImeCompositionStart}
                    onCompositionUpdate={handleImeCompositionUpdate}
                    onCompositionEnd={handleImeCompositionEnd}
                    onPaste={handleImePaste}
                  />
                  <span
                    className={`phone-kbd-dot ${isPointerLocked || kbdFocused ? "live" : ""}`}
                    aria-hidden="true"
                  />
                  <KeyboardIcon size={13} />
                  {imeComposing ? (
                    <span className="phone-kbd-text composing">
                      拼音输入：<strong>{imeComposing}</strong>
                    </span>
                  ) : kbdEcho ? (
                    <span className="phone-kbd-text echo">{kbdEcho}</span>
                  ) : isAbsolutePointer ? (
                    <span className="phone-kbd-text">
                      1:1 绝对指针已就绪 · 直接悬停点击与拖拽，支持 Mac 键盘打字
                    </span>
                  ) : isConsumerMode ? (
                    isPointerLocked ? (
                      <span className="phone-kbd-text">
                        已接管手机鼠标与键盘 · 按 Esc 或右键退回电脑鼠标
                      </span>
                    ) : relativeClickToAim ? (
                      <span className="phone-kbd-text">
                        点按定位模式 · 点击手机画面直接轻触，支持 Mac 键盘打字
                      </span>
                    ) : (
                      <span className="phone-kbd-text">
                        🖱️ 点击手机画面接管鼠标（自动隐藏电脑箭头，零偏差直控）
                      </span>
                    )
                  ) : kbdFocused ? (
                    <span className="phone-kbd-text">
                      电脑键盘已直连 · 直接打字 / 中文拼音 / ⌘V / ↵ / ⌫
                    </span>
                  ) : (
                    <span className="phone-kbd-text">
                      点击画面或此处，直接复用 Mac 键盘输入
                    </span>
                  )}
                  {isConsumerMode && consumerMacControlActive && consumerControlConnected && !isPointerLocked && (
                    <button
                      type="button"
                      className="phone-kbd-mode-pill return-phone"
                      disabled={macControlBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSetMacControl(false);
                      }}
                      title="立即断开蓝牙键鼠，恢复手机原生软键盘与触控"
                    >
                      {macControlBusy ? "归还中…" : "📱 归还手机"}
                    </button>
                  )}
                  {isConsumerMode && !isAbsolutePointer && !isPointerLocked && (
                    <button
                      type="button"
                      className="phone-kbd-mode-pill"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRelativeClickToAim((v) => !v);
                      }}
                      title={
                        relativeClickToAim
                          ? "切回推荐的「锁指针直控」模式（隐藏电脑箭头，零偏差）"
                          : "切换到「点按定位」模式（不锁指针，直接点击画面位置）"
                      }
                    >
                      {relativeClickToAim ? "切回锁指针" : "点按定位"}
                    </button>
                  )}
                </div>
              ))}
          </div>
        </div>

        <aside className="phone-control-rail">
          {(actionNotice || actionError) && (
            <div className={`phone-rail-toast ${actionError ? "error" : "ok"}`}>
              {actionError || actionNotice}
            </div>
          )}

          {/* Simbox-style compact Device Inspector */}
          <div className="phone-rail-card">
            <div className="phone-rail-card-head">
              <span className="phone-rail-card-title">设备信息</span>
              <span className={`phone-inspector-badge ${drivable ? "live" : ""}`} title={statusPillTitle}>
                {!drivable
                  ? "待命"
                  : isAgentDriving
                    ? isOwnerThreadRunning
                      ? "AI 操控中"
                      : "AI 占用中"
                    : isHumanTakeover
                      ? "人工已接管"
                      : isConsumerMode
                        ? "实时画面"
                        : "1:1 实时"}
              </span>
            </div>
            <div className="phone-inspector-grid">
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">机型</span>
                <span className="phone-inspector-v">
                  {isConsumerMode
                    ? consumerStatus?.btConnectedDeviceName ||
                      consumerStatus?.peerDeviceName ||
                      geom.spec.label
                    : geom.spec.label}
                </span>
              </div>
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">系统</span>
                <span className="phone-inspector-v">
                  {isConsumerMode
                    ? "iOS · 消费级免开发者"
                    : boundRunnerDevice?.osVersion || (device?.ios ? `iOS ${device.ios}` : "iOS")}
                </span>
              </div>
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">逻辑屏</span>
                <span className="phone-inspector-v ext-mono">
                  {geom.logicalWidth}×{geom.logicalHeight} ({geom.isLandscape ? "横屏" : "竖屏"})
                </span>
              </div>
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">通道</span>
                <span className="phone-inspector-v ext-mono" title={statusPillTitle}>
                  {isConsumerMode
                    ? drivable
                      ? consumerScreenStalled
                        ? "画面信号中断 · 等待恢复"
                        : consumerViewOnly
                          ? consumerHasPaired
                            ? "蓝牙已断开 · 仅可观看"
                            : "实时画面 · 仅观看"
                          : `${consumerStatus?.transportMode === "ble-hogp" ? "Wi‑Fi + BLE HID" : "Wi‑Fi + 蓝牙 HID"} · ${
                              consumerStatus?.pointerMode === "absolute"
                                ? "绝对定位"
                                : consumerStatus?.pointerMode === "relative-calibrated"
                                  ? "相对校准"
                                  : "在线"
                            }`
                      : consumerControlConnected
                        ? `${consumerStatus?.transportMode === "ble-hogp" ? "BLE HID" : "蓝牙 HID"} 已连 · 待投屏`
                        : consumerDisconnectedPaired
                          ? "已断开 · 超出范围或休眠"
                          : consumerStatus?.awdlAdvertising
                            ? "局域网 Wi‑Fi 就绪 · 待扫码"
                            : "未连接"
                    : drivable
                      ? `${(status?.transport || "wifi").toUpperCase()}${status?.wda_rtt_ms ? ` · ${Math.round(status.wda_rtt_ms)}ms` : ""}`
                      : "未连接"}
                </span>
              </div>
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">控制权</span>
                <span className="phone-inspector-v">
                  {consumerViewOnly
                    ? "仅观看（蓝牙未连）"
                    : !drivable
                      ? isConsumerMode && consumerControlConnected
                        ? "蓝牙 HID 已就绪"
                        : "未连接"
                      : isAgentDriving
                        ? `Agent (${owner || "Agent"})`
                        : isHumanTakeover
                          ? `人工已接管 (${pausedOwner || "Agent"} 暂停)`
                          : "人工直控"}
                </span>
              </div>
              <div className="phone-inspector-row">
                <span className="phone-inspector-k">Mac 键盘</span>
                <span className="phone-inspector-v">
                  {consumerViewOnly
                    ? "配对蓝牙后自动启用"
                    : !drivable
                      ? "连接后自动启用"
                      : isAgentDriving
                        ? "只读锁定（接管后启用）"
                        : kbdFocused
                          ? "已直连画面"
                          : "点击画面启用"}
                </span>
              </div>
            </div>
          </div>

          <div className="phone-rail-card">
            <div className="phone-rail-card-head">
              <span className="phone-rail-card-title">我的设备（对称互联）</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 22, height: 22 }}
                  onClick={() => onOpenPairModal("qr")}
                  title="扫码添加手机"
                >
                  <PlusIcon size={11} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 22, height: 22 }}
                  onClick={() => void onRefreshDevices()}
                  title="刷新设备状态"
                >
                  <RefreshIcon size={11} />
                </button>
              </div>
            </div>
            <div className="phone-net-kv">
              <span>手机访问地址</span>
              <span className="ext-mono">{lanIp ? `${lanIp}:${port}/m` : `127.0.0.1:${port}/m`}</span>
            </div>
            <div className="phone-paired-list">
              {hostDevice && (
                <div className="phone-paired-row">
                  <MonitorIcon size={13} className="sidebar-web-icon-fallback" />
                  <span className="phone-paired-info">
                    <span className="phone-paired-name">
                      {hostDevice.name}
                      <span className="phone-paired-badge">本机 Mac</span>
                    </span>
                    <span className="phone-paired-sub">Agent 主机 · UU 远程推流就绪</span>
                  </span>
                </div>
              )}
              {isConsumerMode && (consumerConnected || consumerHasPaired) && (
                <div className="phone-paired-row">
                  <span
                    className={`sidebar-web-state-dot ${
                      consumerDisconnectedPaired ||
                      consumerScreenStalled ||
                      consumerBtSuspended ||
                      (consumerViewOnly && consumerHasPaired)
                        ? "warn"
                        : "alive"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="phone-paired-info">
                    <span className="phone-paired-name">
                      {consumerKnownDeviceName}
                      <span className="phone-paired-badge">
                        {consumerDisconnectedPaired ? "离线" : "无线直连"}
                      </span>
                    </span>
                    <span className="phone-paired-sub">
                      {consumerDisconnectedPaired
                        ? "已断开 · 靠近电脑自动重连"
                        : consumerScreenStalled
                          ? "画面信号中断 · 等待恢复"
                          : consumerLive
                            ? consumerControlConnected
                              ? "实时画面 · 蓝牙键鼠在线"
                              : "蓝牙已断开 · 仅可观看"
                            : consumerControlConnected
                              ? "蓝牙键鼠已自动连接 · 待开启屏幕共享"
                              : "局域网已连接"}
                    </span>
                  </span>
                </div>
              )}
              {(() => {
                const now = Date.now();
                const visibleInspectorDevices =
                  isConsumerMode && consumerConnected
                    ? boundDevices.filter((d) => {
                        const isLiveRunner = d.agentExecution.enabled && deviceKitDrivable;
                        const recentlyActive = Boolean(
                          d.remoteControl.lastSeenAt && now - d.remoteControl.lastSeenAt < 120_000,
                        );
                        return isLiveRunner || recentlyActive;
                      })
                    : boundDevices;
                if (!consumerConnected && visibleInspectorDevices.length === 0) {
                  return (
                    <div className="phone-paired-empty">
                      还没有在 Disbot 添加手机（不读取系统历史记录）
                    </div>
                  );
                }
                return visibleInspectorDevices.map((d) => {
                  const recentlyActive = Boolean(
                    d.remoteControl.lastSeenAt && now - d.remoteControl.lastSeenAt < 120_000,
                  );
                  return (
                    <div key={d.id} className="phone-paired-row">
                      <span
                        className={`sidebar-web-state-dot ${recentlyActive || (d.agentExecution.enabled && deviceKitDrivable) ? "alive" : "sleeping"}`}
                        aria-hidden="true"
                      />
                      <span className="phone-paired-info">
                        <span className="phone-paired-name">
                          {d.name}
                          {d.remoteControl.enabled && (
                            <span className="phone-paired-badge">控电脑</span>
                          )}
                          {d.agentExecution.enabled && (
                            <span className="phone-paired-badge">真机</span>
                          )}
                        </span>
                        <span className="phone-paired-sub">
                          {[d.model, d.osVersion].filter(Boolean).join(" · ") || "Disbot 已授权设备"}
                        </span>
                      </span>
                    </div>
                  );
                });
              })()}
            </div>
          </div>

          <div className="phone-inspector-mode-footer">
            <button
              type="button"
              className="phone-inspector-mode-link"
              onClick={() =>
                handleSelectConnectionMode(isConsumerMode ? "devicekit" : "consumer")
              }
              title={
                isConsumerMode
                  ? "仅限已开启开发者模式并使用 USB/WDA 调试的高级用户"
                  : "切回默认消费级无线直连（免开发者模式）"
              }
            >
              {isConsumerMode ? "开发者 USB 模式 (DeviceKit)" : "切回默认无线直连模式"}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
