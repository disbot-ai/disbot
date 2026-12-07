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

interface SurfaceViewportProps {
  binding: SurfaceBinding;
  frame: SurfaceFrame | null;
  terminalText: string;
  onSubscribe: (bindingId: string) => void;
  onUnsubscribe: (bindingId: string) => void;
  onPointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onTerminalInput: (bindingId: string, data: string) => void;
  onAction: (bindingId: string, action: SurfaceDeviceAction) => void;
  onDetach: (bindingId: string) => Promise<void>;
}

/**
 * ONE unified interactive viewport component for ALL surfaces:
 * - Local Logged-In Browser (ego-browser)
 * - Local / Remote Desktop (cua-driver / VNC)
 * - Real Phone (iphone-use / Android ADB — portrait aspect + hardware buttons)
 * - Local / Remote SSH CLI (terminal stream + input)
 */
export function SurfaceViewport({
  binding,
  frame,
  terminalText,
  onSubscribe,
  onUnsubscribe,
  onPointer,
  onKey,
  onTerminalInput,
  onAction,
  onDetach,
}: SurfaceViewportProps) {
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
    if (termRef.current) {
      termRef.current.scrollTop = termRef.current.scrollHeight;
    }
  }, [terminalText]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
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

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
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

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onKey(binding.bindingId, { type: "text", text: e.key });
    } else if (["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      onKey(binding.bindingId, { type: "press", key: e.key });
    }
  };

  const sendTerminalLine = (e: React.FormEvent) => {
    e.preventDefault();
    onTerminalInput(binding.bindingId, cmdInput + "\r");
    setCmdInput("");
  };

  return (
    <div className="surface-shell">
      <div className="surface-toolbar">
        <span className="pill" style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}>
          {binding.location === "remote" ? "Remote" : "Local"} · {binding.hostLabel}
        </span>
        <span
          className={`pill ${binding.controlOwner === "human" ? "pill-warn" : "pill-ok"}`}
        >
          {binding.controlOwner === "human" ? "Human Control" : "Agent Ready"}
        </span>

        {binding.kind === "browser" && (
          <form
            style={{ display: "flex", flex: 1, gap: 4, minWidth: 160 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (urlInput.trim()) {
                const target = /^https?:\/\//i.test(urlInput.trim())
                  ? urlInput.trim()
                  : `https://${urlInput.trim()}`;
                onAction(binding.bindingId, { type: "navigate", url: target });
              }
            }}
          >
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
              onClick={() => onAction(binding.bindingId, { type: "back" })}
            >
              ←
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
              onClick={() => onAction(binding.bindingId, { type: "reload" })}
            >
              ↻
            </button>
            <input
              className="surface-url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://..."
            />
          </form>
        )}

        {binding.kind === "phone" && (
          <button
            className="btn btn-sm"
            style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
            onClick={() => onAction(binding.bindingId, { type: "home" })}
          >
            Home
          </button>
        )}

        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          {binding.controlOwner !== "human" ? (
            <button
              className="btn btn-sm"
              style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
              onClick={() =>
                onAction(binding.bindingId, {
                  type: "handoff_to_human",
                  reason: "User requested manual control in Pilot",
                })
              }
            >
              Take Over
            </button>
          ) : (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => onAction(binding.bindingId, { type: "resume_agent" })}
            >
              Hand Back to Agent
            </button>
          )}
          {(binding.kind === "browser" || binding.kind === "desktop") && (
            <button
              className="btn btn-sm"
              style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
              onClick={() => onAction(binding.bindingId, { type: "focus_native" })}
              title="Open or focus the native window on this Mac (e.g. for Touch ID / Passkey)"
            >
              ↗ Native
            </button>
          )}
          <button
            className="btn btn-sm"
            style={{ background: "#2c2c30", color: "#ff6b6b", borderColor: "transparent" }}
            onClick={() => onDetach(binding.bindingId)}
          >
            Detach
          </button>
        </div>
      </div>

      {binding.renderMode === "terminal" ? (
        <div className="surface-terminal">
          <pre ref={termRef} className="surface-terminal-log">
            {terminalText || `Connected to ${binding.title} (${binding.hostLabel})...\n`}
          </pre>
          <form className="surface-terminal-input" onSubmit={sendTerminalLine}>
            <span style={{ color: "#60a5fa" }}>$</span>
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="Type command and press Enter (Ctrl+C button on right)..."
            />
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: "#2c2c30", color: "#fff", borderColor: "transparent" }}
              onClick={() => onTerminalInput(binding.bindingId, "\x03")}
            >
              Ctrl+C
            </button>
          </form>
        </div>
      ) : (
        <div className="surface-stage">
          {frame ? (
            <div
              tabIndex={0}
              className={`surface-canvas-frame ${binding.orientation === "portrait" ? "portrait" : ""}`}
              onClick={handleCanvasClick}
              onWheel={handleCanvasWheel}
              onKeyDown={handleCanvasKeyDown}
              title="Click to interact, scroll to wheel, type while focused"
            >
              <img
                src={`data:${frame.mimeType};base64,${frame.dataBase64}`}
                alt={binding.title}
              />
            </div>
          ) : (
            <div className="empty-state" style={{ color: "#a1a1aa" }}>
              <strong style={{ color: "#fff" }}>{binding.title}</strong>
              <div style={{ fontSize: 12.5, maxWidth: 340 }}>
                {binding.kind === "browser"
                  ? "Connecting live stream from your logged-in ego-browser TaskSpace..."
                  : binding.kind === "phone"
                    ? "Unified Phone surface slot ready. Connect iphone-use daemon or Android ADB to stream live frames here."
                    : binding.location === "remote"
                      ? "Unified Remote Desktop slot ready. Point a VNC/WebRTC remote node to stream into this viewport."
                      : "Waiting for live frames from local surface..."}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface AttachSurfaceModalProps {
  threadId: string;
  cwd: string;
  adapters: SurfaceAdapterInfo[];
  onAttached: (binding: SurfaceBinding) => void;
  onClose: () => void;
}

export function AttachSurfaceModal({
  threadId,
  cwd,
  adapters,
  onAttached,
  onClose,
}: AttachSurfaceModalProps) {
  const [selectedAdapter, setSelectedAdapter] = useState(adapters[0]?.id ?? "ego-browser");
  const [targets, setTargets] = useState<SurfaceTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState("");
  const [initialUrl, setInitialUrl] = useState("https://github.com");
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
      onAttached(binding);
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
          <strong style={{ fontSize: 15 }}>Attach Unified Surface</strong>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
          Reuses your existing logged-in browser, SSH hosts, desktop apps, remote desktops, or real
          phones inside the Harness viewport and exposes them to all 3+1 agents via MCP.
        </div>

        <div className="field">
          <label>Surface Type</label>
          <select value={selectedAdapter} onChange={(e) => setSelectedAdapter(e.target.value)}>
            {adapters.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} {a.installed ? "✓" : "(install needed)"}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>Target</label>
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
            <label>Initial URL</label>
            <input
              value={initialUrl}
              onChange={(e) => setInitialUrl(e.target.value)}
              placeholder="http://localhost:3000 or https://..."
            />
          </div>
        )}

        {activeAdapter && !activeAdapter.installed && (
          <div className="pill pill-warn" style={{ whiteSpace: "normal" }}>
            {activeAdapter.installHint}
          </div>
        )}

        {error && <div className="pill pill-danger">{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading || !selectedTarget}>
            {loading ? "Attaching..." : "Attach to Thread"}
          </button>
        </div>
      </form>
    </div>
  );
}
