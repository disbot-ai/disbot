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

/**
 * Shared live renderer used by BOTH Form 1 (Inline Surface Card inside an AI Chat)
 * and Form 2 (Expanded Full-Stage Surface). Works identically for Logged-In Browser,
 * Local/Remote SSH CLI, Local/Remote Desktop, and Portrait Phone.
 */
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
        <div className="surf-toolbar">
          <button
            type="button"
            className="icon-btn"
            onClick={() => onAction(binding.bindingId, { type: "back" })}
            title="后退"
          >
            ←
          </button>
          <button
            type="button"
            className="icon-btn"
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
              className="surf-url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://..."
            />
          </form>
        </div>
      )}

      {binding.renderMode === "terminal" ? (
        <div className="surf-term">
          <pre ref={termRef} className="surf-term-log">
            {terminalText || `已连接 ${binding.title} (${binding.hostLabel})...\n`}
          </pre>
          <form
            className="surf-term-in"
            onSubmit={(e) => {
              e.preventDefault();
              onTerminalInput(binding.bindingId, cmdInput + "\r");
              setCmdInput("");
            }}
          >
            <span style={{ color: "var(--indigo)" }}>$</span>
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="输入命令回车执行..."
            />
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => onTerminalInput(binding.bindingId, "\x03")}
            >
              ^C
            </button>
          </form>
        </div>
      ) : (
        <div className="surf-stage">
          {frame ? (
            <div
              tabIndex={0}
              className={`surf-frame ${binding.orientation === "portrait" ? "portrait" : ""}`}
              style={compact && binding.orientation === "portrait" ? { maxWidth: 165 } : undefined}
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
            <div style={{ textAlign: "center", color: "var(--ink-2)", padding: 16, fontSize: 12 }}>
              <div style={{ color: "var(--ink)", fontWeight: 500, marginBottom: 4 }}>
                {binding.title}
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-3)" }}>
                {binding.kind === "browser"
                  ? "正在从已登录 ego-browser 推流实时画面..."
                  : binding.kind === "phone"
                    ? "竖屏真机 Surface 槽位已就绪（连接 iphone-use / ADB 后自动推流）"
                    : binding.location === "remote"
                      ? "远程桌面 Surface 槽位已就绪（接入 VNC / 远程节点后自动推流）"
                      : "等待本机桌面画面帧..."}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface InlineSurfaceCardProps extends SurfaceLiveProps {
  onExpand: () => void;
  onDetach: (bindingId: string) => Promise<void>;
}

/**
 * FORM 1: Inline embedded popover card inside its owning AI Agent's chat column.
 * Supports minimizing, interacting directly, taking over / handing back, or clicking ⤢ Expand.
 */
export function InlineSurfaceCard({
  binding,
  frame,
  terminalText,
  onExpand,
  onDetach,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
}: InlineSurfaceCardProps) {
  const [minimized, setMinimized] = useState(false);
  const needsHuman = binding.controlOwner === "human";

  return (
    <div className={`inline-surface-card ${needsHuman ? "attention" : ""}`}>
      <div className="inline-surface-head">
        <div className="inline-surface-meta">
          <span className={`dot ${needsHuman ? "dot-amber" : "dot-green"}`} />
          <strong style={{ color: "var(--ink)" }}>{binding.title}</strong>
          <span style={{ color: "var(--ink-3)" }}>· {binding.hostLabel}</span>
          {needsHuman && <span className="tag tag-amber">人工接管</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {needsHuman ? (
            <button
              className="btn btn-pill btn-xs"
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              交还 Agent
            </button>
          ) : (
            <button
              className="btn btn-xs"
              onClick={() =>
                onAction(binding.bindingId, {
                  type: "handoff_to_human",
                  reason: "用户在聊天框小窗内主动接管",
                })
              }
            >
              接管
            </button>
          )}
          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              className="icon-btn"
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="切到本机原生窗口（如处理 Touch ID / Passkey）"
            >
              ↗原生
            </button>
          )}
          <button
            className="btn btn-xs"
            onClick={onExpand}
            title="展开为大画布（聊天框自动缩到侧边）"
          >
            展开 ⤢
          </button>
          <button
            className="icon-btn"
            onClick={() => setMinimized((m) => !m)}
            title={minimized ? "显示小窗" : "收起小窗"}
          >
            {minimized ? "▾" : "−"}
          </button>
          <button
            className="icon-btn"
            onClick={() => onDetach(binding.bindingId)}
            title="断开此 Surface"
            style={{ color: "var(--red)" }}
          >
            ×
          </button>
        </div>
      </div>

      {!minimized && (
        <div className={`inline-surface-body ${binding.orientation === "portrait" ? "portrait" : ""}`}>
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
      )}
    </div>
  );
}

interface AttachSurfaceModalProps {
  threadId: string;
  threadTitle: string;
  cwd: string;
  adapters: SurfaceAdapterInfo[];
  onAttached: (binding: SurfaceBinding, openExpanded: boolean) => void;
  onClose: () => void;
}

export function AttachSurfaceModal({
  threadId,
  threadTitle,
  cwd,
  adapters,
  onAttached,
  onClose,
}: AttachSurfaceModalProps) {
  const [selectedAdapter, setSelectedAdapter] = useState(adapters[0]?.id ?? "ego-browser");
  const [targets, setTargets] = useState<SurfaceTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState("");
  const [initialUrl, setInitialUrl] = useState("https://github.com");
  const [openMode, setOpenMode] = useState<"inline" | "expanded">("inline");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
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

  const activeAdapter = adapters.find((a) => a.id === selectedAdapter);

  const handleAttach = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { binding } = await api.attachSurface(threadId, {
        adapterId: selectedAdapter,
        targetId: selectedTarget,
        policy: "approve_actions",
        initialUrl: activeAdapter?.kind === "browser" ? initialUrl.trim() || undefined : undefined,
      });
      onAttached(binding, openMode === "expanded");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleAttach}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 14.5 }}>挂载已登录 Surface · {threadTitle}</strong>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
          复用你本机已登录的浏览器 / 远程 SSH / 桌面 App / 远程桌面 / 手机，绑定到当前 AI 会话并同步通过本地 MCP 暴露给该 Agent。
        </div>

        <div className="field">
          <label>Surface 类型</label>
          <select value={selectedAdapter} onChange={(e) => setSelectedAdapter(e.target.value)}>
            {adapters.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} {a.installed ? "✓" : "(待安装)"}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>目标实例</label>
          <select value={selectedTarget} onChange={(e) => setSelectedTarget(e.target.value)}>
            {targets.map((t) => (
              <option key={t.targetId} value={t.targetId}>
                {t.title} — {t.hostLabel}
              </option>
            ))}
          </select>
        </div>

        {activeAdapter?.kind === "browser" && (
          <div className="field">
            <label>初始网址</label>
            <input
              value={initialUrl}
              onChange={(e) => setInitialUrl(e.target.value)}
              placeholder="http://localhost:3000 或 https://..."
            />
          </div>
        )}

        <div className="field">
          <label>打开形式</label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <button
              type="button"
              className={`routing-node ${openMode === "inline" ? "selected" : ""}`}
              onClick={() => setOpenMode("inline")}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--ink)" }}>聊天框内弹窗</div>
                <div style={{ fontSize: 12, color: "var(--ink-2)" }}>嵌入在对应 AI 聊天框里</div>
              </div>
            </button>
            <button
              type="button"
              className={`routing-node ${openMode === "expanded" ? "selected" : ""}`}
              onClick={() => setOpenMode("expanded")}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--ink)" }}>大屏展开 ⤢</div>
                <div style={{ fontSize: 12, color: "var(--ink-2)" }}>铺开画布、聊天框缩到侧边</div>
              </div>
            </button>
          </div>
        </div>

        {activeAdapter && !activeAdapter.installed && (
          <div className="tag tag-amber" style={{ whiteSpace: "normal" }}>
            {activeAdapter.installHint}
          </div>
        )}

        {error && <div className="tag tag-red">{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-pill" disabled={loading || !selectedTarget}>
            {loading ? "连接中..." : "立即挂载"}
          </button>
        </div>
      </form>
    </div>
  );
}
