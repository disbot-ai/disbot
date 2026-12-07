import { useEffect, useState } from "react";
import type {
  CreateThreadRequest,
  EffortLevel,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  SurfaceAdapterInfo,
} from "@pilot/contracts";

interface PilotStageHeroProps {
  providers: ProviderStatus[];
  surfaceAdapters: SurfaceAdapterInfo[];
  defaultCwd: string;
  onCreateThread: (req: CreateThreadRequest) => Promise<void>;
}

const NODE_Y = [32, 86, 140, 194];

export function PilotStageHero({
  providers,
  surfaceAdapters,
  defaultCwd,
  onCreateThread,
}: PilotStageHeroProps) {
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [model, setModel] = useState("default");
  const [customModel, setCustomModel] = useState("");
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [perm, setPerm] = useState<PermissionMode>("default");
  const [repoRoot, setRepoRoot] = useState(defaultCwd);
  const [taskGroup, setTaskGroup] = useState("");
  const [worktree, setWorktree] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!repoRoot && defaultCwd) setRepoRoot(defaultCwd);
  }, [defaultCwd, repoRoot]);

  useEffect(() => {
    const firstInstalled = providers.find((p) => p.installed)?.id;
    if (firstInstalled && !providers.find((p) => p.id === provider)?.installed) {
      setProvider(firstInstalled);
    }
  }, [providers]);

  const activeProvider = providers.find((p) => p.id === provider);
  const models = activeProvider?.models ?? [];
  const activeIdx = Math.max(
    0,
    providers.findIndex((p) => p.id === provider),
  );

  useEffect(() => {
    const def = activeProvider?.defaultModel ?? models[0]?.id ?? "default";
    setModel(def);
    const obj = models.find((m) => m.id === def);
    if (obj?.defaultEffort) setEffort(obj.defaultEffort);
  }, [provider, activeProvider]);

  const efforts =
    models.find((m) => m.id === model)?.supportedEfforts ?? ["low", "medium", "high", "max"];
  const readySurfaces = surfaceAdapters.filter((s) => s.installed).length;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const chosenModel = model === "__custom__" ? customModel.trim() || undefined : model;
      await onCreateThread({
        provider,
        model: chosenModel,
        effort,
        permissionMode: perm,
        repoRoot: repoRoot.trim() || defaultCwd,
        taskGroup: taskGroup.trim() || undefined,
        createWorktree: worktree,
        initialPrompt: prompt.trim() || undefined,
      });
      setPrompt("");
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stage-grid-bg">
      <div className="hero-wrap">
        <div className="hero-badge">
          <span className="dot dot-green" />
          <span>Local-First · 零遥测 · 复用本机登录态</span>
        </div>

        <h1 className="hero-title">
          统一编排你的 3+1 编程引擎，
          <br />
          直连已登录的真实工作环境
        </h1>

        <p className="hero-sub">
          复用本机 Claude Code、Codex CLI、Google Antigravity 与 DeepSeek（dsh）登录态。每个 AI
          聊天框可独立缩起，调用的浏览器、远程 SSH、桌面与手机在框内即刻弹窗，一键展开大屏。
        </p>

        {/* Interactive 3D-minimal routing console card (zerouter.ai × ganbei.cloud) */}
        <div className="routing-frame">
          <span className="reticle tl" />
          <span className="reticle tr" />
          <span className="reticle bl" />
          <span className="reticle br" />

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 16,
              fontFamily: "var(--font-mono)",
              fontSize: 11.5,
              color: "var(--ink-3)",
            }}
          >
            <span>PILOT CONTROL PLANE · LOCAL DAEMON</span>
            <span>SURFACES READY: {readySurfaces}/{surfaceAdapters.length}</span>
          </div>

          <div className="routing-stage">
            {/* Left Floating Telemetry Card */}
            <div className="routing-left-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 600 }}>
                  <span className="dot dot-green" />
                  本地控制面就绪
                </span>
                <span className="tag tag-copper">{provider}</span>
              </div>

              <div style={{ fontSize: 13, color: "var(--ink-2)", lineHeight: 1.55 }}>
                隔离 Git Worktree + 统一 Surface MCP Bridge 已就绪，点击右侧任意引擎切换光束路由。
              </div>

              <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="routing-kv">
                  <span>Worktree</span>
                  <strong>{worktree ? "Isolated" : "Direct"}</strong>
                </div>
                <div className="routing-kv">
                  <span>Surfaces</span>
                  <strong style={{ color: "var(--green)" }}>Logged-In Reuse</strong>
                </div>
                <div className="routing-kv">
                  <span>Telemetry</span>
                  <strong>0 bytes</strong>
                </div>
              </div>
            </div>

            {/* Center Luminous Dial & Curved Light Beams */}
            <div className="routing-center">
              <svg className="routing-svg" viewBox="0 0 360 226" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="beam-copper" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="rgba(229,154,92,0.15)" />
                    <stop offset="45%" stopColor="rgba(246,197,147,0.92)" />
                    <stop offset="100%" stopColor="rgba(229,154,92,0.55)" />
                  </linearGradient>
                </defs>
                {/* Left incoming conduit */}
                <line
                  x1="0"
                  y1="113"
                  x2="130"
                  y2="113"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="1.5"
                />
                {/* 4 outgoing conduits to the 3+1 engines */}
                {providers.map((p, idx) => {
                  const y = NODE_Y[idx] ?? 113;
                  const isSel = idx === activeIdx;
                  return (
                    <path
                      key={p.id}
                      d={`M 230 113 C 285 113, 300 ${y}, 360 ${y}`}
                      fill="none"
                      stroke={isSel ? "url(#beam-copper)" : "rgba(255,255,255,0.11)"}
                      strokeWidth={isSel ? 3.5 : 1.5}
                    />
                  );
                })}
              </svg>

              <div className="core-orb">
                <span className="brand-orb" style={{ width: 34, height: 34, fontSize: 16 }}>
                  P
                </span>
                <span
                  style={{
                    marginTop: 6,
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--ink-2)",
                    letterSpacing: "0.06em",
                  }}
                >
                  PILOT
                </span>
              </div>

              <div
                style={{
                  marginTop: 18,
                  display: "flex",
                  gap: 12,
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  color: "var(--ink-2)",
                  zIndex: 2,
                }}
              >
                {surfaceAdapters.map((s) => (
                  <span key={s.id} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <span className={`dot ${s.installed ? "dot-green" : "dot-muted"}`} />
                    {s.id === "ego-browser"
                      ? "browser"
                      : s.id === "cli-terminal"
                        ? "ssh/cli"
                        : s.id === "cua-desktop"
                          ? "desktop"
                          : s.id === "remote-desktop"
                            ? "remote"
                            : "phone"}
                  </span>
                ))}
              </div>
            </div>

            {/* Right Clickable 3+1 Engine Nodes */}
            <div className="routing-nodes">
              {providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`routing-node ${provider === p.id ? "selected" : ""}`}
                  onClick={() => setProvider(p.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "var(--ink)" }}>
                      {p.label}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11.5,
                        color: "var(--ink-2)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {p.installed ? `${p.models.length} models · ${p.protocol}` : "未安装 CLI"}
                    </div>
                  </div>
                  <span className={`dot ${p.installed ? "dot-green" : "dot-muted"}`} />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Spacious Floating Launch Prompt Dock */}
        <form className="hero-dock" onSubmit={submit}>
          <textarea
            className="hero-textarea"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={`告诉 ${activeProvider?.label ?? "Agent"} 要做什么（留空也可直接打开聊天框）...  ⌘↵ 启动`}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submit(e);
              }
            }}
          />

          {model === "__custom__" && (
            <input
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="输入自定义模型 ID，例如 deepseek-v4-pro / claude-opus-4-6 / gpt-5.6"
              style={{
                height: 36,
                padding: "0 12px",
                borderRadius: 8,
                border: "1px solid var(--copper-border)",
                background: "var(--ground)",
                fontFamily: "var(--font-mono)",
                fontSize: 13,
              }}
            />
          )}

          <div className="field-row">
            <div className="field" style={{ flex: 2 }}>
              <label>工作目录 (Repository)</label>
              <input
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder="/Users/you/project"
                required
              />
            </div>
            <div className="field">
              <label>所属任务组 (可选)</label>
              <input
                value={taskGroup}
                onChange={(e) => setTaskGroup(e.target.value)}
                placeholder="例如：支付联调"
              />
            </div>
          </div>

          {err && <div className="tag tag-red">{err}</div>}

          <div className="hero-dock-row">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <select
                className="pill-select"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                title="选择模型"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value="__custom__">自定义模型 ID...</option>
              </select>

              <select
                className="pill-select"
                value={effort}
                onChange={(e) => setEffort(e.target.value as EffortLevel)}
                title="思考强度"
              >
                {efforts.map((ef) => (
                  <option key={ef} value={ef}>
                    Effort: {ef}
                  </option>
                ))}
              </select>

              <select
                className="pill-select"
                value={perm}
                onChange={(e) => setPerm(e.target.value as PermissionMode)}
                title="权限策略"
              >
                <option value="default">询问审批</option>
                <option value="acceptEdits">自动改文件</option>
                <option value="plan">仅规划</option>
                <option value="bypass">全自动</option>
              </select>

              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 13,
                  color: "var(--ink-2)",
                  marginLeft: 4,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={worktree}
                  onChange={(e) => setWorktree(e.target.checked)}
                />
                隔离 Worktree
              </label>
            </div>

            <button type="submit" className="btn btn-copper" disabled={busy}>
              {busy ? "启动中..." : "启动会话 →"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
