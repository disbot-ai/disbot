import type { ProviderId, SurfaceKind, Thread } from "@pilot/contracts";
import { ModelBrandIcon, SurfaceKindIcon } from "./Icons.js";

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
 * Geometric Chinese Knot (盘长结 · Pan Chang Knot) SVG mark.
 * Crisp architectural linework — symmetrical diamond lattice, side ear loops,
 * top hanging ring, and balanced dual tassel strands.
 */
export function ChineseKnotGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="3.8" r="1.5" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M12 5.4L18.4 11.8L12 18.2L5.6 11.8Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M8.8 8.6L15.2 15M15.2 8.6L8.8 15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M5.6 10.1C3.2 10.1 3.2 13.5 5.6 13.5M18.4 10.1C20.8 10.1 20.8 13.5 18.4 13.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M12 18.2V20.6M9.8 18.8L8.9 22M14.2 18.8L15.1 22"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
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
  if (isPersonal) {
    return <ChineseKnotGlyph size={size + 2} />;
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
  const cls = isPersonal && tone === "neutral" ? "tone-knot" : `tone-${tone}`;
  const keepMonochrome = tone === "active" || tone === "failed";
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

export function SurfaceAvatar({
  kind,
  tone = "neutral",
  size = "sm",
}: {
  kind: SurfaceKind;
  tone?: AvatarTone;
  size?: "sm" | "md";
}) {
  return (
    <span className={`agent-avatar agent-avatar-${size} tone-${tone}`} aria-hidden="true">
      <SurfaceGlyph kind={kind} size={size === "sm" ? 13 : 15} />
    </span>
  );
}

/**
 * Disbot Chinese Knot Brand Seal (中国结印章图标)
 */
export function DisbotLogoMark({ size = 24 }: { size?: number }) {
  return (
    <span className="disbot-mark" style={{ width: size, height: size }} aria-hidden="true">
      <ChineseKnotGlyph size={Math.round(size * 0.78)} />
    </span>
  );
}
