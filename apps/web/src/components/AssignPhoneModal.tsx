import { useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "@pilot/contracts";
import type { PhoneAppItem, PhoneFlowItem } from "../api.js";
import { CloseIcon, HarnessBrandIcon, PhoneIcon, SparkleThinIcon } from "./Icons.js";

export interface AssignPhoneTarget {
  deviceName: string;
  app?: PhoneAppItem | null;
  flow?: PhoneFlowItem | null;
}

interface AssignPhoneModalProps {
  target: AssignPhoneTarget;
  threads: Thread[];
  defaultThreadId: string | null;
  isDrivable: boolean;
  onAssign: (threadId: string, prompt: string) => Promise<void>;
  onClose: () => void;
}

export function AssignPhoneModal({
  target,
  threads,
  defaultThreadId,
  isDrivable,
  onAssign,
  onClose,
}: AssignPhoneModalProps) {
  const orderedThreads = useMemo(() => {
    const projectOnly = threads.filter((t) => t.kind !== "personal");
    const list = projectOnly.length > 0 ? projectOnly : threads;
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [threads]);

  const initialThreadId = useMemo(() => {
    if (defaultThreadId && orderedThreads.some((t) => t.id === defaultThreadId)) {
      return defaultThreadId;
    }
    return orderedThreads[0]?.id ?? "";
  }, [defaultThreadId, orderedThreads]);

  const [selectedThreadId, setSelectedThreadId] = useState(initialThreadId);
  const [prompt, setPrompt] = useState(() => {
    if (target.flow) {
      return `在手机上运行保存的流程「${target.flow.name}」（ID: ${target.flow.id}）并把结果整理汇报给我。`;
    }
    return "";
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setIconFailed(false);
  }, [target.app?.bundle]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  const quickPresets = useMemo(() => {
    if (target.app) {
      return [
        `打开「${target.app.name}」查看最新状态并总结给我`,
        `打开「${target.app.name}」配合当前网页完成跨屏验证`,
        `在「${target.app.name}」里截一张当前页面发给我`,
      ];
    }
    return [
      "查看当前手机屏幕内容并总结给我",
      "配合当前项目网页在手机上完成跨屏操作",
      "帮我检查手机上的待处理消息",
    ];
  }, [target.app]);

  const handleSubmit = async () => {
    if (!selectedThreadId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onAssign(selectedThreadId, prompt.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "交给 Agent 失败");
      setSubmitting(false);
    }
  };

  const heading = target.flow
    ? `把流程「${target.flow.name}」交给 Agent`
    : target.app
      ? `把手机「${target.app.name}」交给 Agent`
      : `把 ${target.deviceName} 交给 Agent`;

  return (
    <div
      className="modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="modal-sheet assign-app-modal">
        <div className="assign-app-head">
          <div className="assign-app-ident">
            {target.app && !iconFailed ? (
              <span className="assign-phone-app-icon-wrap" aria-hidden="true">
                <img
                  className="sidebar-phone-app-icon"
                  src={`/api/phone/app-icon?bundle=${encodeURIComponent(target.app.bundle)}`}
                  alt=""
                  decoding="async"
                  onError={() => setIconFailed(true)}
                />
              </span>
            ) : (
              <span className="phone-stage-icon-badge" style={{ width: 32, height: 32 }} aria-hidden="true">
                <PhoneIcon size={16} />
              </span>
            )}
            <div className="assign-app-title-wrap">
              <div className="assign-app-title">{heading}</div>
              <div className="assign-app-sub">
                {target.app
                  ? `${target.deviceName} · ${target.app.bundle}`
                  : isDrivable
                    ? `${target.deviceName} 实时在线 · 切回会话后右下角显示真机小窗`
                    : `${target.deviceName} 当前待命 · Agent 将通过 Disbot 内置手机工具协同`}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            title="关闭"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="assign-app-body">
          <div className="assign-app-label">选择接手的项目 Agent</div>
          {orderedThreads.length === 0 ? (
            <div className="sidebar-empty-hint" style={{ padding: "14px 8px" }}>
              当前还没有可用项目会话，请先创建一个会话
            </div>
          ) : (
            <div className="assign-app-agent-list">
              {orderedThreads.map((t) => {
                const selected = t.id === selectedThreadId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`assign-app-agent-row ${selected ? "selected" : ""}`}
                    onClick={() => setSelectedThreadId(t.id)}
                  >
                    <HarnessBrandIcon provider={t.provider} size={15} />
                    <span className="assign-app-agent-name">{t.title}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="assign-app-label" style={{ marginTop: 14 }}>
            任务说明
          </div>
          <input
            ref={inputRef}
            className="assign-app-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={
              target.app
                ? `告诉 Agent 要在「${target.app.name}」里做什么…`
                : "告诉 Agent 要在手机上完成什么任务…"
            }
            disabled={submitting}
          />

          <div className="phone-assign-chips">
            {quickPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                className="phone-assign-chip"
                onClick={() => setPrompt(preset)}
              >
                {preset}
              </button>
            ))}
          </div>

          {!isDrivable && (
            <div className="phone-assign-warn">
              真机当前处于待命状态。派发后请先点击「连接手机」或在手机上确认连接，Agent 即可立即接管操作。
            </div>
          )}

          {error && <div className="assign-app-error">{error}</div>}
        </div>

        <div className="assign-app-foot">
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-sm assign-app-confirm"
            disabled={!selectedThreadId || submitting}
            onClick={() => void handleSubmit()}
          >
            <SparkleThinIcon size={13} />
            <span>{submitting ? "正在派发…" : "交给 Agent 并打开会话"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
