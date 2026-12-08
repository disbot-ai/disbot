import { useEffect, useState } from "react";
import type { ProviderAuthSession, ProviderStatus } from "@pilot/contracts";
import { api } from "../api.js";
import { CheckIcon, CloseIcon, GlobeIcon, HarnessBrandIcon } from "./Icons.js";

interface ProviderAuthModalProps {
  provider: ProviderStatus;
  onProvidersUpdated: (providers: ProviderStatus[]) => void;
  onClose: () => void;
}

/**
 * 2-Tier Google / Harness Connection Modal:
 *   Tier 1: Reuse existing local macOS Keychain / CLI credentials silently.
 *   Tier 2: Start official `agy acp --login` PKCE flow inside Disbot's persistent
 *           Chromium window (`persist:disbot-user`) to reuse Google Web cookies,
 *           with a 1-click System Browser fallback and callback paste box.
 */
export function ProviderAuthModal({
  provider,
  onProvidersUpdated,
  onClose,
}: ProviderAuthModalProps) {
  const [session, setSession] = useState<ProviderAuthSession | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!session || session.status !== "pending") return;
    const timer = window.setInterval(() => {
      api
        .getProviderAuth(provider.id, session.sessionId)
        .then(({ session: next }) => {
          setSession(next);
          if (next.status === "completed") {
            void api.refreshProviders().then((res) => onProvidersUpdated(res.providers));
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [session?.sessionId, session?.status, provider.id, onProvidersUpdated]);

  const handleClose = () => {
    if (session && session.status === "pending") {
      void api.cancelProviderAuth(provider.id, session.sessionId).catch(() => {});
    }
    onClose();
  };

  const handleRefreshLocal = async () => {
    setRefreshing(true);
    setErr(null);
    try {
      const res = await api.refreshProviders();
      onProvidersUpdated(res.providers);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  };

  const handleStartOAuth = async (mode: "disbot-web" | "system-browser") => {
    setBusy(true);
    setErr(null);
    try {
      const { session: next } = await api.startProviderAuth(provider.id, mode);
      setSession(next);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleFallbackSystemBrowser = async () => {
    if (!session) return;
    setBusy(true);
    setErr(null);
    try {
      const { session: next } = await api.openProviderAuthInSystemBrowser(
        provider.id,
        session.sessionId,
      );
      setSession(next);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !codeInput.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.completeProviderAuth(provider.id, session.sessionId, codeInput.trim());
      setSession(res.session);
      if (res.providers) onProvidersUpdated(res.providers);
      if (res.session.status === "failed") {
        setErr(res.session.error || "授权失败，请重试");
      } else if (res.session.status === "completed") {
        setCodeInput("");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const isAuthenticated = provider.authStatus === "authenticated";

  return (
    <div className="modal-scrim" onClick={handleClose}>
      <div
        className="modal-sheet"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <HarnessBrandIcon provider={provider.id} size={18} />
            <span className="modal-title">{provider.label} 连接状态</span>
          </div>
          <button type="button" className="icon-btn" onClick={handleClose} title="关闭">
            <CloseIcon size={15} />
          </button>
        </div>

        <div style={{ padding: "18px 22px 22px", display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Tier 1: Local Keychain Status */}
          <div
            style={{
              padding: "14px 16px",
              borderRadius: "var(--r-md)",
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: isAuthenticated ? "#34c759" : "var(--text-3)",
                    display: "inline-block",
                  }}
                />
                <strong style={{ fontSize: 14, color: "var(--text)" }}>
                  {isAuthenticated
                    ? `已复用本机登录态${provider.accountLabel ? ` · ${provider.accountLabel}` : ""}`
                    : "尚未检测到本机 Google 登录态"}
                </strong>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleRefreshLocal}
                disabled={refreshing}
              >
                {refreshing ? "检测中..." : "重新检测"}
              </button>
            </div>

            <div style={{ fontSize: 13, color: "var(--text-3)", lineHeight: 1.55 }}>
              {isAuthenticated ? (
                <>
                  CLI v{provider.version ?? "?"} · 已实时拉取{" "}
                  <strong style={{ color: "var(--text-2)" }}>{provider.models.length}</strong> 个账号可用模型，
                  可直接发起会话。如需切换账号，可使用下方官方 OAuth 重新登录。
                </>
              ) : (
                <>
                  优先复用本机 Keychain 凭证；未登录时，将在 Disbot 内置浏览器（共享已登录的 Web Cookie）中打开官方 Google OAuth 页面完成授权。
                </>
              )}
            </div>
          </div>

          {/* Tier 2: Official Browser OAuth Flow */}
          {!session || session.status === "cancelled" || session.status === "failed" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className={isAuthenticated ? "btn" : "btn btn-primary"}
                  style={{ flex: 1, minWidth: 200, justifyContent: "center" }}
                  disabled={busy}
                  onClick={() => void handleStartOAuth("disbot-web")}
                >
                  <GlobeIcon size={14} />
                  <span>
                    {busy
                      ? "正在拉起官方授权..."
                      : isAuthenticated
                        ? "在内置浏览器切换 Google 账号"
                        : "在内置浏览器登录 Google"}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => void handleStartOAuth("system-browser")}
                  title="当 Google 要求系统 Chrome 或 Passkey 校验时使用"
                >
                  系统浏览器登录
                </button>
              </div>
            </div>
          ) : session.status === "completed" ? (
            <div
              style={{
                padding: "12px 14px",
                borderRadius: "var(--r-md)",
                border: "1px solid var(--border)",
                background: "var(--surface-2)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13.5, color: "var(--text)" }}>
                <CheckIcon size={15} />
                Google 官方授权已完成，凭证已写入本机 Keychain 并刷新模型列表。
              </span>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleClose}>
                开始使用
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleCompleteManual}
              style={{
                padding: "14px 16px",
                borderRadius: "var(--r-md)",
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text)" }}>
                {session.openedIn === "disbot-web"
                  ? "已在 Disbot 内置浏览器打开 Google 官方登录页"
                  : "请在浏览器中完成 Google 官方授权"}
              </div>
              <div style={{ fontSize: 12.5, color: "var(--text-3)", lineHeight: 1.55 }}>
                {session.openedIn === "disbot-web"
                  ? "点击允许授权后会自动回填并关闭窗口。如果 Google 要求 Passkey 或系统 Chrome 校验，可点下方切到系统浏览器完成授权，再把最终页面链接或授权码粘贴到这里："
                  : "完成授权后，请复制浏览器落地页的完整链接（或页面显示的授权码）粘贴到下方："}
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="intent-input"
                  style={{ flex: 1, height: 34, fontSize: 13, fontFamily: "var(--mono)" }}
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="粘贴回调 URL（https://antigravity.google/oauth-callback?...）或授权码"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !codeInput.trim()}
                >
                  {busy ? "验证中..." : "提交"}
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={handleFallbackSystemBrowser}
                >
                  改用系统浏览器打开
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    void api.cancelProviderAuth(provider.id, session.sessionId).catch(() => {});
                    setSession(null);
                  }}
                >
                  取消授权
                </button>
              </div>
            </form>
          )}

          {err && (
            <div style={{ fontSize: 13, color: "var(--danger)", lineHeight: 1.5 }}>{err}</div>
          )}
        </div>
      </div>
    </div>
  );
}
