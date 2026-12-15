import { useEffect, useState } from "react";
import type { ProviderStatus } from "@pilot/contracts";
import {
  getDesktopBridge,
  type BrowserImportOutcome,
  type BrowserImportSourceInfo,
} from "../desktopBridge.js";
import { DisbotLogoMark } from "./AgentAvatar.js";
import { CheckIcon, CloseIcon, GlobeIcon, HarnessBrandIcon } from "./Icons.js";

export const BROWSER_REUSE_ONBOARDING_KEY = "disbot:onboarding:browserReuse:v1";

export interface SavedBrowserReuseState {
  completedAt: number;
  sourceId: string;
  sourceName: string;
  imported: number;
  skippedByFallback?: boolean;
}

export function readBrowserReuseOnboarding(): SavedBrowserReuseState | null {
  try {
    const raw = window.localStorage.getItem(BROWSER_REUSE_ONBOARDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedBrowserReuseState>;
    if (typeof parsed.completedAt === "number") {
      return {
        completedAt: parsed.completedAt,
        sourceId: parsed.sourceId ?? "",
        sourceName: parsed.sourceName ?? "",
        imported: parsed.imported ?? 0,
        skippedByFallback: Boolean(parsed.skippedByFallback),
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveBrowserReuseOnboarding(state: SavedBrowserReuseState): void {
  try {
    window.localStorage.setItem(BROWSER_REUSE_ONBOARDING_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function BrowserGlyph({ sourceId, size = 15 }: { sourceId: string; size?: number }) {
  if (sourceId === "chrome" || sourceId === "chromium") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.7" />
        <circle cx="12" cy="12" r="3.6" stroke="currentColor" strokeWidth="1.7" />
        <path d="M12 8.4H20.6M8.9 13.8L4.6 6.4M15.1 13.8L10.8 21.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (sourceId === "arc") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 19L12 4.5L19 19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8.4 14.5C9.5 13.6 10.7 13.1 12 13.1C13.3 13.1 14.5 13.6 15.6 14.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }
  if (sourceId === "safari") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.7" />
        <polygon points="15.8,8.2 13.4,13.4 8.2,15.8 10.6,10.6" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    );
  }
  return <GlobeIcon size={size} />;
}

interface OnboardingGateProps {
  mode: "mandatory" | "modal";
  providers: ProviderStatus[];
  savedState?: SavedBrowserReuseState | null;
  onComplete: (saved: SavedBrowserReuseState) => void;
  onClose?: () => void;
}

export function OnboardingGate({
  mode,
  providers,
  savedState,
  onComplete,
  onClose,
}: OnboardingGateProps) {
  const desktop = getDesktopBridge();
  const [loading, setLoading] = useState(true);
  const [sources, setSources] = useState<BrowserImportSourceInfo[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string>("");
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [importing, setImporting] = useState(false);
  const [outcome, setOutcome] = useState<BrowserImportOutcome | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (!desktop) {
        if (alive) setLoading(false);
        return;
      }
      try {
        const list = await desktop.web.listImportSources();
        if (!alive) return;
        setSources(list);
        if (list.length > 0) {
          const preferred =
            list.find((s) => s.id === savedState?.sourceId) ??
            list.find((s) => s.engine === "chromium") ??
            list[0]!;
          setActiveSourceId(preferred.id);
          setSelectedProfileId(preferred.profiles[0]?.id ?? "");
        }
      } catch {
        if (alive) setSources([]);
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [desktop, savedState?.sourceId]);

  const activeSource = sources.find((s) => s.id === activeSourceId) ?? sources[0] ?? null;
  const activeProfile =
    activeSource?.profiles.find((p) => p.id === selectedProfileId) ??
    activeSource?.profiles[0] ??
    null;

  const selectSource = (src: BrowserImportSourceInfo) => {
    setActiveSourceId(src.id);
    setSelectedProfileId(src.profiles[0]?.id ?? "");
    setErrorText(null);
    setOutcome(null);
  };

  const displaySelection = activeSource
    ? activeSource.profiles.length > 1 && activeProfile
      ? `${activeSource.name} (${activeProfile.label})`
      : activeSource.name
    : "";

  const handleImport = async () => {
    if (!desktop || !activeSource || !activeProfile || importing) return;
    setImporting(true);
    setErrorText(null);
    setOutcome(null);
    try {
      const res = await desktop.web.importCookies(activeSource.id, activeProfile.id);
      setOutcome(res);
      if (res.ok) {
        const saved: SavedBrowserReuseState = {
          completedAt: Date.now(),
          sourceId: activeSource.id,
          sourceName: displaySelection,
          imported: res.imported,
        };
        saveBrowserReuseOnboarding(saved);
        window.setTimeout(() => {
          onComplete(saved);
        }, 700);
      } else {
        setErrorText(res.error || "导入失败，请在系统钥匙串弹窗点「允许」后重试");
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleFallbackContinue = () => {
    const saved: SavedBrowserReuseState = {
      completedAt: Date.now(),
      sourceId: "",
      sourceName: "空白登录态",
      imported: 0,
      skippedByFallback: true,
    };
    saveBrowserReuseOnboarding(saved);
    onComplete(saved);
  };

  const allowFallback = !loading && (sources.length === 0 || Boolean(errorText));

  const card = (
    <div
      className={mode === "mandatory" ? "onboarding-card" : "modal-sheet onboarding-modal-sheet"}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Fixed Header (always visible, never scrolls off-screen) */}
      {mode === "modal" ? (
        <div className="modal-head">
          <span className="modal-title">同步本机浏览器登录态</span>
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} title="关闭">
              <CloseIcon size={15} />
            </button>
          )}
        </div>
      ) : (
        <div className="onboarding-head">
          <div className="onboarding-brand-row">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <DisbotLogoMark size={32} />
              <span style={{ fontSize: 15, fontWeight: 650, letterSpacing: "-0.02em" }}>Disbot</span>
            </div>
            <span className="onboarding-step-badge">首次复用设置</span>
          </div>
          <h1 className="onboarding-title">导入本机浏览器登录态</h1>
          <p className="onboarding-sub">
            复用你常用浏览器的真实 Cookie（仅存本机、零上传），进入后无需重复登录。
          </p>
        </div>
      )}

      {/* Middle Section: Browser Segmented Tabs + Compact Hairline Profile List */}
      <div className="onboarding-body">
        {mode === "modal" && savedState && savedState.imported > 0 && (
          <div className="onboarding-saved-banner">
            <CheckIcon size={14} />
            <span>
              上次已从 <strong>{savedState.sourceName}</strong> 同步{" "}
              <strong className="tabular">{savedState.imported}</strong> 条登录态
            </span>
          </div>
        )}

        {loading ? (
          <div className="onboarding-empty">正在扫描本机浏览器…</div>
        ) : sources.length === 0 ? (
          <div className="onboarding-empty">
            未检测到本机 Chrome / Arc / Brave / Edge / Safari 配置文件。
          </div>
        ) : (
          <>
            {/* Segmented Browser Selector */}
            <div className="onboarding-browser-tabs" role="tablist" aria-label="选择浏览器">
              {sources.map((src) => {
                const isActive = activeSource?.id === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    disabled={importing}
                    className={`onboarding-browser-tab ${isActive ? "active" : ""}`}
                    onClick={() => selectSource(src)}
                  >
                    <BrowserGlyph sourceId={src.id} size={14} />
                    <span>{src.name}</span>
                    {src.profiles.length > 1 && (
                      <span className="onboarding-tab-count tabular">{src.profiles.length}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Single Clean Hairline List of Profiles (Internally Scrollable, Zero Nested Cages) */}
            {activeSource && activeSource.profiles.length > 1 ? (
              <div className="onboarding-profile-panel">
                <div className="onboarding-profile-head">
                  <span>选择 {activeSource.name} 配置文件</span>
                  <span className="tabular">{activeSource.profiles.length} 个配置</span>
                </div>
                <div
                  className="onboarding-profile-scroll"
                  role="radiogroup"
                  aria-label={`选择 ${activeSource.name} 配置`}
                >
                  {activeSource.profiles.map((prof) => {
                    const checked = activeProfile?.id === prof.id;
                    return (
                      <button
                        key={prof.id}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        disabled={importing}
                        className={`onboarding-profile-row ${checked ? "selected" : ""}`}
                        onClick={() => {
                          setSelectedProfileId(prof.id);
                          setErrorText(null);
                        }}
                      >
                        <span className="onboarding-radio-dot" aria-hidden="true">
                          {checked && <span className="onboarding-radio-inner" />}
                        </span>
                        <div className="onboarding-profile-main">
                          <span className="onboarding-profile-name">{prof.label}</span>
                          {prof.email && (
                            <span className="onboarding-profile-email">{prof.email}</span>
                          )}
                        </div>
                        <span className="onboarding-profile-dir">{prof.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : activeSource ? (
              <div className="onboarding-single-source-note">
                <BrowserGlyph sourceId={activeSource.id} size={16} />
                <div className="onboarding-profile-main">
                  <span className="onboarding-profile-name">{activeSource.name}</span>
                  <span className="onboarding-profile-email">
                    {activeSource.engine === "safari"
                      ? "读取 Safari BinaryCookies（需要系统完全磁盘访问权限）"
                      : "准备导入默认配置的全部现成登录态"}
                  </span>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Fixed Bottom Action Footer (ALWAYS visible — never pushed off-screen) */}
      <div className="onboarding-footer">
        {outcome?.ok ? (
          <div className="onboarding-status-box ok">
            <CheckIcon size={15} />
            <span>
              已导入 <strong className="tabular">{outcome.imported}</strong> 条登录态
              {mode === "mandatory" ? "，正在进入 Disbot…" : ""}
            </span>
          </div>
        ) : errorText ? (
          <div className="onboarding-status-box err">{errorText}</div>
        ) : (
          <div className="onboarding-micro-hint">
            点击后会弹出 macOS 钥匙串授权，点<strong>「允许」</strong>即可写入本机持久化分区。
          </div>
        )}

        <div className="onboarding-actions">
          {activeSource && activeProfile && (
            <button
              type="button"
              className="btn btn-primary onboarding-primary-btn"
              disabled={importing || Boolean(outcome?.ok)}
              onClick={() => void handleImport()}
            >
              {importing
                ? "正在导入登录态（请在系统弹窗点允许）…"
                : outcome?.ok
                  ? `已完成导入 (${outcome.imported})`
                  : mode === "mandatory"
                    ? `导入 ${displaySelection} 登录态并开始`
                    : `同步 ${displaySelection} 登录态`}
            </button>
          )}

          {mode === "mandatory" && allowFallback && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleFallbackContinue}
            >
              暂以空白浏览器进入
            </button>
          )}
        </div>

        {mode === "mandatory" && providers.length > 0 && (
          <div className="onboarding-agents-footer">
            <span className="onboarding-agents-label">本机 Agent 已复用</span>
            <div className="onboarding-agents-row">
              {providers.map((p) => {
                const ready = p.installed && p.authStatus !== "needs_login";
                return (
                  <span
                    key={p.id}
                    className="onboarding-agent-pill"
                    title={p.reuseSource ? `复用 ${p.reuseSource}` : undefined}
                  >
                    <HarnessBrandIcon provider={p.id} size={12} colored={p.installed} />
                    <span>{p.label}</span>
                    <span className={`native-reuse-dot ${ready ? "ready" : ""}`} aria-hidden="true" />
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (mode === "modal") {
    return (
      <div className="modal-scrim" onClick={onClose}>
        {card}
      </div>
    );
  }

  return <div className="onboarding-stage">{card}</div>;
}
