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

/**
 * Geometric Chinese Knot (盘长结 · Pan Chang Knot) SVG mark.
 * Crisp architectural linework — symmetrical diamond lattice, side ear loops,
 * top hanging ring, and balanced dual tassel strands.
 */
export function ChineseKnotGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {/* Top hanging loop */}
      <circle cx="12" cy="3.8" r="1.5" stroke="currentColor" strokeWidth="1.65" />
      {/* Interwoven Pan Chang diamond body */}
      <path
        d="M12 5.4L18.4 11.8L12 18.2L5.6 11.8Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      {/* Internal cross-weave lattice */}
      <path
        d="M8.8 8.6L15.2 15M15.2 8.6L8.8 15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Symmetrical left & right ear loops */}
      <path
        d="M5.6 10.1C3.2 10.1 3.2 13.5 5.6 13.5M18.4 10.1C20.8 10.1 20.8 13.5 18.4 13.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Bottom central knot & dual tassel strands */}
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
  isPersonal = false,
  size = 14,
}: {
  provider: ProviderId;
  isPersonal?: boolean;
  size?: number;
}) {
  if (isPersonal) {
    return <ChineseKnotGlyph size={size + 2} />;
  }
  if (provider === "claude") {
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
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.9L13.3 5V11L8 14.1L2.7 11V5L8 1.9Z"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <path
          d="M6.3 6.5L8.3 8L6.3 9.5M9.2 9.5H10.5"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (provider === "antigravity") {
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

export function SurfaceGlyph({ kind, size = 14 }: { kind: SurfaceKind; size?: number }) {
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
        <path
          d="M5 6.4L7.2 8.2L5 10M8.6 10H11"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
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
  const glyphSize = size === "sm" ? 12 : size === "lg" ? 18 : 14;
  const cls = isPersonal && tone === "neutral" ? "tone-knot" : `tone-${tone}`;
  return (
    <span className={`agent-avatar agent-avatar-${size} ${cls}`} aria-hidden="true">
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
      <SurfaceGlyph kind={kind} size={size === "sm" ? 12 : 14} />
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
