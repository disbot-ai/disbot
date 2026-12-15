import { useEffect, useState } from "react";
import type { ProviderId, SurfaceKind, Thread } from "@pilot/contracts";
import { HarnessBrandIcon, ModelBrandIcon, SurfaceKindIcon } from "./Icons.js";

export type AvatarTone = "active" | "attention" | "completed" | "waiting" | "failed" | "neutral";

export function threadAvatarTone(t: Thread | undefined): AvatarTone {
  if (!t) return "neutral";
  if (t.status === "error") return "failed";
  if (t.attentionBucket === "needs_attention") return "attention";
  if (t.attentionBucket === "running") return "active";
  if (t.attentionBucket === "ready_for_review") return "completed";
  return "neutral";
}

/**
 * Disbot Architectural Nested-Frame Mark ("嵌套框架 · 原厂复用外框").
 * Expresses Disbot's core identity: a clean outer frame hosting the user's
 * real original AI apps & logged-in browser without replacing them.
 */
export function DisbotFrameGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="2.75"
        y="2.75"
        width="18.5"
        height="18.5"
        rx="5.25"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <rect
        x="7.25"
        y="7.25"
        width="9.5"
        height="9.5"
        rx="2.6"
        stroke="currentColor"
        strokeWidth="1.65"
        opacity="0.88"
      />
      <rect x="10.4" y="10.4" width="3.2" height="3.2" rx="1" fill="currentColor" />
    </svg>
  );
}

export function HarnessGlyph({
  provider,
  modelId,
  isPersonal = false,
  colored = true,
  size = 15,
}: {
  provider: ProviderId;
  modelId?: string | null;
  isPersonal?: boolean;
  colored?: boolean;
  size?: number;
}) {
  // Always keep the original native app's official mark so users recognize their reused app
  if (isPersonal) {
    return <HarnessBrandIcon provider={provider} size={size} colored={colored} />;
  }
  return <ModelBrandIcon provider={provider} modelId={modelId} size={size} colored={colored} />;
}

export function SurfaceGlyph({ kind, size = 14 }: { kind: SurfaceKind; size?: number }) {
  return <SurfaceKindIcon kind={kind} size={size} />;
}

export function AgentAvatar({
  provider,
  modelId,
  isPersonal = false,
  tone = "neutral",
  size = "md",
}: {
  provider: ProviderId;
  modelId?: string | null;
  isPersonal?: boolean;
  tone?: AvatarTone;
  size?: "sm" | "md" | "lg";
}) {
  const glyphSize = size === "sm" ? 13 : size === "lg" ? 20 : 15;
  const cls = `tone-${tone}`;
  const keepMonochrome = tone === "failed";
  return (
    <span className={`agent-avatar agent-avatar-${size} ${cls}`} aria-hidden="true">
      <HarnessGlyph
        provider={provider}
        modelId={modelId}
        isPersonal={isPersonal}
        colored={!keepMonochrome}
        size={glyphSize}
      />
    </span>
  );
}

function extractDesktopAppName(title?: string, hostLabel?: string): string {
  if (title && title.includes(" — ")) return title.slice(0, title.indexOf(" — ")).trim();
  if (title && title.trim()) return title.trim();
  if (hostLabel) return hostLabel.split(" · ")[0]?.trim() ?? "";
  return "";
}

export function SurfaceAvatar({
  kind,
  tone = "neutral",
  size = "sm",
  iconSrc,
  targetId,
  title,
  hostLabel,
  currentUrl,
}: {
  kind: SurfaceKind;
  tone?: AvatarTone;
  size?: "sm" | "md";
  iconSrc?: string | null;
  targetId?: string;
  title?: string;
  hostLabel?: string;
  currentUrl?: string | null;
}) {
  let resolvedSrc = iconSrc || null;
  if (!resolvedSrc && kind === "desktop") {
    const pidMatch = targetId ? /^cua:(\d+):/.exec(targetId) : null;
    const appName = extractDesktopAppName(title, hostLabel);
    const qs = new URLSearchParams();
    if (pidMatch) qs.set("pid", pidMatch[1]!);
    if (appName) qs.set("name", appName);
    if (qs.toString()) {
      resolvedSrc = `/api/surfaces/cua-desktop/icon?${qs.toString()}`;
    }
  } else if (!resolvedSrc && kind === "browser" && currentUrl) {
    try {
      const u = new URL(currentUrl);
      if (u.protocol === "http:" || u.protocol === "https:") {
        resolvedSrc = `${u.origin}/favicon.ico`;
      }
    } catch {
      // ignore invalid url
    }
  }

  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [resolvedSrc]);

  if (resolvedSrc && !imgFailed) {
    return (
      <span
        className={`surface-native-avatar surface-native-avatar-${size} ${
          kind === "browser" ? "is-favicon" : ""
        }`}
        aria-hidden="true"
      >
        <img
          src={resolvedSrc}
          alt=""
          className="surface-native-icon"
          onError={() => setImgFailed(true)}
        />
      </span>
    );
  }

  return (
    <span className={`agent-avatar agent-avatar-${size} tone-${tone}`} aria-hidden="true">
      <SurfaceGlyph kind={kind} size={size === "sm" ? 13 : 15} />
    </span>
  );
}

/**
 * Disbot Nested-Frame Brand Mark
 */
export function DisbotLogoMark({ size = 24 }: { size?: number }) {
  return (
    <span className="disbot-mark" style={{ width: size, height: size }} aria-hidden="true">
      <DisbotFrameGlyph size={Math.round(size * 0.78)} />
    </span>
  );
}
