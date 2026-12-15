import { useCallback, useEffect, useState } from "react";
import {
  api,
  type DevicesSnapshot,
  type DisbotDeviceRecord,
  type PairingSessionPublic,
  type ProvisionJobState,
  type RunnerSetupReadiness,
} from "../api.js";
import { CheckIcon, CloseIcon, PhoneIcon, RefreshIcon, SparkleThinIcon } from "./Icons.js";

interface PairDeviceModalProps {
  initialTab?: "qr" | "runner";
  runnerReadiness: RunnerSetupReadiness | null;
  targetDeviceId?: string;
  onDevicesUpdated: (snapshot: DevicesSnapshot) => void;
  onClose: () => void;
}

export function PairDeviceModal({
  initialTab = "qr",
  runnerReadiness,
  targetDeviceId,
  onDevicesUpdated,
  onClose,
}: PairDeviceModalProps) {
  const [step, setStep] = useState<"qr" | "runner">(initialTab);
  const [pairing, setPairing] = useState<PairingSessionPublic | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [claimedDevice, setClaimedDevice] = useState<DisbotDeviceRecord | null>(null);
  const [copied, setCopied] = useState(false);
  const [readiness, setReadiness] = useState<RunnerSetupReadiness | null>(runnerReadiness);
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [runnerSuccess, setRunnerSuccess] = useState<string | null>(null);
  const [provisionState, setProvisionState] = useState<ProvisionJobState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReadiness(runnerReadiness);
  }, [runnerReadiness]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const generateQr = useCallback(async () => {
    setQrLoading(true);
    setError(null);
    setClaimedDevice(null);
    try {
      const res = await api.createDevicePairing();
      setPairing(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成二维码失败");
    } finally {
      setQrLoading(false);
    }
  }, []);

  useEffect(() => {
    if (step === "qr" && !pairing && !qrLoading) {
      void generateQr();
    }
  }, [step, pairing, qrLoading, generateQr]);

  useEffect(() => {
    if (step !== "qr" || !pairing || claimedDevice) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getDevicePairingStatus(pairing.id);
        if (cancelled) return;
        if (st.claimed && st.device) {
          setClaimedDevice(st.device);
          const snap = await api.listDevices();
          if (!cancelled) onDevicesUpdated(snap);
        } else if (st.expired) {
          void generateQr();
        }
      } catch {
        // ignore transient poll error
      }
    }, 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, pairing, claimedDevice, onDevicesUpdated, generateQr]);

  useEffect(() => {
    if (step !== "runner" || !provisionState?.running) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getRunnerProvisionState();
        if (cancelled) return;
        setProvisionState(st);
        if (!st.running) {
          const snap = await api.listDevices();
          if (!cancelled) {
            onDevicesUpdated(snap);
            setReadiness(snap.runnerReadiness);
            if (st.phase === "completed") setRunnerSuccess(st.message);
          }
        }
      } catch {
        // ignore poll errors
      }
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, provisionState?.running, onDevicesUpdated]);

  const handleCopyUrl = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleStartProvision = async () => {
    setRunnerBusy(true);
    setError(null);
    setRunnerSuccess(null);
    try {
      const st = await api.startRunnerProvision(claimedDevice?.id ?? targetDeviceId);
      setProvisionState(st);
      if (!st.running) {
        const snap = await api.listDevices();
        onDevicesUpdated(snap);
        setReadiness(snap.runnerReadiness);
        if (st.phase === "completed") setRunnerSuccess(st.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动自动配置失败");
    } finally {
      setRunnerBusy(false);
    }
  };

  const handleBootstrapRunner = async () => {
    setRunnerBusy(true);
    setError(null);
    try {
      const next = await api.bootstrapRunnerDaemon();
      setReadiness(next);
      const snap = await api.listDevices();
      onDevicesUpdated(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动本机真机服务失败");
    } finally {
      setRunnerBusy(false);
    }
  };

  const handleBindRunner = async () => {
    setRunnerBusy(true);
    setError(null);
    try {
      const res = await api.bindScheme1Runner(claimedDevice?.id ?? targetDeviceId);
      onDevicesUpdated(res.snapshot);
      setReadiness(res.snapshot.runnerReadiness);
      setRunnerSuccess(`已开启「${res.device.name}」的真机操控能力`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "开启真机操控失败");
    } finally {
      setRunnerBusy(false);
    }
  };

  const qrImgSrc = pairing
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pairing.qrSvg)}`
    : null;

  const title = step === "qr" ? "添加手机" : "开启 Mac / Agent 操控手机";
  const subtitle =
    step === "qr"
      ? "手机扫码即可同 Wi-Fi 互连，随时指挥 Agent 与查看电脑"
      : "仅首次绑定需插一次线授权，之后日常纯 Wi-Fi 自动续签";

  return (
    <div
      className="modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-sheet pair-modal">
        <div className="assign-app-head">
          <div className="assign-app-ident">
            <span
              className="phone-stage-icon-badge"
              style={{ width: 32, height: 32 }}
              aria-hidden="true"
            >
              <PhoneIcon size={16} />
            </span>
            <div className="assign-app-title-wrap">
              <div className="assign-app-title">{title}</div>
              <div className="assign-app-sub">{subtitle}</div>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="pair-modal-body">
          {step === "qr" ? (
            claimedDevice ? (
              <div className="pair-success-card">
                <span className="pair-success-check" aria-hidden="true">
                  <CheckIcon size={18} />
                </span>
                <div className="pair-success-title">已成功连接「{claimedDevice.name}」</div>
                <div className="pair-success-sub">
                  现在可以在手机上直接指挥 Mac Agent、一键审批并远程查看/操控电脑。
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setStep("runner")}
                  >
                    <SparkleThinIcon size={12} />
                    <span>顺便开启 Mac 操控此手机</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm phone-connect-cta"
                    onClick={onClose}
                  >
                    完成
                  </button>
                </div>
              </div>
            ) : (
              <div className="pair-qr-layout">
                <div className="pair-qr-box">
                  {qrLoading || !qrImgSrc ? (
                    <div className="pair-qr-loading">正在生成二维码…</div>
                  ) : (
                    <img className="pair-qr-img" src={qrImgSrc} alt="局域网配对二维码" />
                  )}
                </div>

                <div className="pair-qr-info">
                  <div className="pair-qr-heading">用手机相机扫码即可连接</div>
                  <div className="pair-qr-desc">
                    确保手机和 Mac 连在同一个 Wi-Fi，扫码直连无需安装或登录第三方账号。
                  </div>

                  {pairing && (
                    <>
                      <div className="pair-code-box">
                        <span className="pair-code-label">或输入 6 位配对码</span>
                        <span className="pair-code-digits">{pairing.formattedCode}</span>
                      </div>

                      <div className="pair-url-row">
                        <span className="pair-url-text ext-mono" title={pairing.url}>
                          http://{pairing.lanIp || "127.0.0.1"}:{pairing.port}/m
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handleCopyUrl()}
                        >
                          {copied ? "已复制" : "复制链接"}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 28, height: 28 }}
                          onClick={() => void generateQr()}
                          title="刷新一次性二维码"
                        >
                          <RefreshIcon size={12} />
                        </button>
                      </div>
                    </>
                  )}

                  <div className="pair-security-note">
                    配对码 5 分钟自动过期；未授权的局域网设备无法访问任何数据。
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="pair-runner-wrap">
              <div className="pair-runner-summary">
                {readiness?.summary || "正在检测本机真机操控环境…"}
              </div>

              <div className="pair-step-list">
                {(readiness?.steps ?? []).map((st, idx) => (
                  <div key={st.id} className={`pair-step-row ${st.done ? "done" : ""}`}>
                    <span className={`pair-step-num ${st.done ? "done" : ""}`}>
                      {st.done ? <CheckIcon size={12} /> : idx + 1}
                    </span>
                    <span className="pair-step-text">
                      <span className="pair-step-label">{st.label}</span>
                      <span className="pair-step-detail">{st.detail}</span>
                    </span>
                  </div>
                ))}
              </div>

              {runnerSuccess && <div className="pair-runner-ok">{runnerSuccess}</div>}

              {provisionState && !runnerSuccess && (
                <div className="pair-runner-summary" style={{ borderColor: "var(--signal-ring)" }}>
                  <div style={{ fontWeight: 600, color: "var(--text)", marginBottom: 4 }}>
                    {provisionState.message}
                  </div>
                  {provisionState.actionHint && (
                    <div style={{ color: "var(--text-3)", fontSize: 12 }}>
                      {provisionState.actionHint}
                    </div>
                  )}
                </div>
              )}

              <div className="pair-runner-actions">
                {readiness && readiness.installed && !readiness.daemonReachable && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={runnerBusy || Boolean(provisionState?.running)}
                    onClick={() => void handleBootstrapRunner()}
                  >
                    {runnerBusy ? "启动中…" : "一键启动本机服务"}
                  </button>
                )}

                {readiness && readiness.deviceBound ? (
                  <button
                    type="button"
                    className="btn btn-sm phone-connect-cta"
                    disabled={runnerBusy || Boolean(provisionState?.running)}
                    onClick={() => void handleBindRunner()}
                  >
                    <SparkleThinIcon size={12} />
                    <span>
                      {runnerBusy
                        ? "正在开启…"
                        : `一键启用「${readiness.device?.name || "本机真机"}」`}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm phone-connect-cta"
                    disabled={runnerBusy || Boolean(provisionState?.running)}
                    onClick={() => void handleStartProvision()}
                  >
                    <SparkleThinIcon size={12} />
                    <span>
                      {provisionState?.running ? "正在检测配置…" : "开始一键配置新机"}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={runnerBusy}
                  onClick={async () => {
                    setRunnerBusy(true);
                    try {
                      const snap = await api.listDevices();
                      onDevicesUpdated(snap);
                      setReadiness(snap.runnerReadiness);
                    } finally {
                      setRunnerBusy(false);
                    }
                  }}
                >
                  <RefreshIcon size={12} />
                  <span>重新检测</span>
                </button>
              </div>
            </div>
          )}

          {error && <div className="assign-app-error">{error}</div>}
        </div>
      </div>
    </div>
  );
}
