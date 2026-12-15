import { useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "@pilot/contracts";
import { CloseIcon, HarnessBrandIcon, MonitorIcon, SparkleThinIcon } from "./Icons";

export interface LaunchpadAppTarget {
  name: string;
  bundlePath: string;
  pid?: number;
}

interface AssignAppModalProps {
  app: LaunchpadAppTarget;
  threads: Thread[];
  defaultThreadId: string | null;
  onAssign: (threadId: string, prompt: string) => Promise<void>;
  onClose: () => void;
}

export function AssignAppModal({
  app,
  threads,
  defaultThreadId,
  onAssign,
  onClose,
}: AssignAppModalProps) {
  const orderedThreads = useMemo(() => {
    return [...threads]
      .filter((t) => t.kind !== "personal")
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [threads]);

  const initialThreadId = useMemo(() => {
    if (defaultThreadId && orderedThreads.some((t) => t.id === defaultThreadId)) {
      return defaultThreadId;
    }
    return orderedThreads[0]?.id ?? "";
  }, [defaultThreadId, orderedThreads]);

  const [selectedThreadId, setSelectedThreadId] = useState(initialThreadId);
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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

  return (
    <div
      className="modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={`把 ${app.name} 交给 Agent`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="modal-sheet assign-app-modal">
        <div className="assign-app-head">
          <div className="assign-app-ident">
            {!iconFailed ? (
              <img
                className="assign-app-icon"
                src={`/api/surfaces/cua-desktop/icon?path=${encodeURIComponent(app.bundlePath)}`}
                alt=""
                onError={() => setIconFailed(true)}
              />
            ) : (
              <MonitorIcon size={22} className="sidebar-web-icon-fallback" />
            )}
            <div className="assign-app-title-wrap">
              <div className="assign-app-title">把 {app.name} 交给 Agent</div>
              <div className="assign-app-sub">
                {app.pid ? "运行中 · 绑定后右下角显示实时画面" : "未启动 · 将自动打开并绑定实时画面"}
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
          <div className="assign-app-label">选择接手的 Agent</div>
          {orderedThreads.length === 0 ? (
            <div className="sidebar-empty-hint" style={{ padding: "14px 8px" }}>
              当前还没有可用 Agent 会话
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
            任务说明（可选）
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
            placeholder={`告诉 Agent 要在 ${app.name} 里做什么，留空则先挂给它待命…`}
            disabled={submitting}
          />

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
            <span>{submitting ? "正在绑定…" : prompt.trim() ? "交给他并开始" : "交给 Agent"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
