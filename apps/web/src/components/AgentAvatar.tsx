import type { ProviderId, SurfaceKind, Thread } from "@pilot/contracts";

export type AvatarTone = "active" | "attention" | "completed" | "waiting" | "failed" | "neutral";

export function threadAvatarTone(t: Thread | undefined): AvatarTone {
  if (!t) return "neutral";
  if (t.status === "error") return "failed";
  if (t.attentionBucket === "needs_attention") return "attention";
  if (t.attentionBucket === "running") return "active";
  if (t.attentionBucket === "ready_for_review") return "completed";
  return "neutral";
}

export function HarnessGlyph({
  provider,
  isPersonal = false,
  size = 13,
}: {
  provider: ProviderId;
  isPersonal?: boolean;
  size?: number;
}) {
  if (isPersonal) {
    // Disbot signature geometric mark (architectural dual-aperture bot glyph)
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="2.4" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="6" cy="8" r="1.25" fill="currentColor" />
        <circle cx="10" cy="8" r="1.25" fill="currentColor" />
        <path d="M8 1.4V3.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (provider === "claude") {
    // Crisp 8-ray sunburst glyph
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.8V14.2M1.8 8H14.2M3.6 3.6L12.4 12.4M12.4 3.6L3.6 12.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (provider === "codex") {
    // Crisp geometric hex-terminal glyph
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.9L13.3 5V11L8 14.1L2.7 11V5L8 1.9Z"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <path d="M6.3 6.5L8.3 8L6.3 9.5M9.2 9.5H10.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (provider === "antigravity") {
    // Crisp 4-point architectural star
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.8L9.65 6.35L14.2 8L9.65 9.65L8 14.2L6.35 9.65L1.8 8L6.35 6.35L8 1.8Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  // DeepSeek geometric wave/crest
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.2 10.2C4.2 6.8 6.5 5 8.8 5C11.1 5 12.5 6.6 13.8 8.8C12 10.6 10.2 11.4 7.8 11.4C5.4 11.4 3.6 10.9 2.2 10.2Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <circle cx="9.8" cy="7.6" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function SurfaceGlyph({ kind, size = 13 }: { kind: SurfaceKind; size?: number }) {
  if (kind === "browser") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.35" />
        <ellipse cx="8" cy="8" rx="2.7" ry="5.8" stroke="currentColor" strokeWidth="1.2" />
        <path d="M2.4 8H13.6" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  if (kind === "terminal") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.35" />
        <path d="M5 6.4L7.2 8.2L5 10M8.6 10H11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "phone") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
        <path d="M7.2 11.8H8.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.8" width="12" height="8.6" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 13.4H10.5M8 11.4V13.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Intent-signature Semantic Agent Status Avatar Badge (5px squircle).
 * Color-coded directly by Intent's exact semantic tokens:
 *   active -> acid lime (#d3e34c) with diagonal hatch pulse
 *   attention -> warm amber (#ffa240)
 *   completed -> sage green
 *   waiting -> soft violet
 *   failed -> coral red
 *   neutral -> warm stone
 */
export function AgentAvatar({
  provider,
  isPersonal = false,
  tone = "neutral",
  size = "md",
}: {
  provider: ProviderId;
  isPersonal?: boolean;
  tone?: AvatarTone;
  size?: "sm" | "md" | "lg";
}) {
  const glyphSize = size === "sm" ? 11 : size === "lg" ? 16 : 13;
  return (
    <span className={`agent-avatar agent-avatar-${size} tone-${tone}`} aria-hidden="true">
      <HarnessGlyph provider={provider} isPersonal={isPersonal} size={glyphSize} />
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
      <SurfaceGlyph kind={kind} size={size === "sm" ? 11 : 13} />
    </span>
  );
}

export function DisbotLogoMark({ size = 20 }: { size?: number }) {
  return (
    <span className="disbot-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={Math.round(size * 0.72)} height={Math.round(size * 0.72)} viewBox="0 0 16 16" fill="none">
        <path
          d="M5.2 2.2V5.8C5.2 6.6 4.6 7.2 3.8 7.2H2.2M10.8 2.2V5.8C10.8 6.6 11.4 7.2 12.2 7.2H13.8M2.2 9.4H4.2C5 9.4 5.6 10 5.6 10.8V13.8M13.8 9.4H11.8C11 9.4 10.4 10 10.4 10.8V13.8M8 10.2V13.8"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="square"
        />
      </svg>
    </span>
  );
}
