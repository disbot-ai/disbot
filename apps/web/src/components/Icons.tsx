import { useEffect, useId, useRef, useState } from "react";
import type {
  EffortLevel,
  ModelOption,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  SurfaceKind,
} from "@pilot/contracts";

interface IconProps {
  size?: number;
  className?: string;
}

/* ============================================================================
 * Official AI Harness (CLI / Runtime) Brand Marks
 * Distinct from Model marks so Harness + Model never show duplicate icons!
 *   - Claude Code -> Official Clawd pixel mascot (#D97757)
 *   - Codex       -> Official Codex >_ terminal cloud (indigo-blue gradient)
 *   - Antigravity -> Official Google Antigravity multicolor arch
 * ============================================================================ */

/** Official Claude Code harness mascot (Clawd) */
export function ClaudeCodeHarnessIcon({
  size = 16,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        clipRule="evenodd"
        fillRule="evenodd"
        d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"
        fill={colored ? "#D97757" : "currentColor"}
      />
    </svg>
  );
}

/** Official OpenAI Codex harness mark (cloud with >_ terminal glyph) */
export function CodexHarnessIcon({
  size = 16,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const gradId = `codex-grad-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        clipRule="evenodd"
        fillRule="evenodd"
        d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"
        fill={colored ? `url(#${gradId})` : "currentColor"}
      />
      {colored && (
        <defs>
          <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="0" y2="24">
            <stop stopColor="#B8AEFF" />
            <stop offset="0.52" stopColor="#7C9FFF" />
            <stop offset="1" stopColor="#4252FF" />
          </linearGradient>
        </defs>
      )}
    </svg>
  );
}

const ANTIGRAVITY_ARCH_PATH =
  "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

/** Official Google Antigravity harness mark (4-color Google arch) */
export function AntigravityHarnessIcon({
  size = 16,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const g0 = `agy-g0-${uid}`;
  const g1 = `agy-g1-${uid}`;
  const g2 = `agy-g2-${uid}`;

  if (!colored) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <path d={ANTIGRAVITY_ARCH_PATH} fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d={ANTIGRAVITY_ARCH_PATH} fill="#3186FF" />
      <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${g0})`} />
      <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${g1})`} />
      <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${g2})`} />
      <defs>
        <linearGradient id={g0} gradientUnits="userSpaceOnUse" x1="2" x2="11" y1="20" y2="11">
          <stop stopColor="#08B962" />
          <stop offset="1" stopColor="#08B962" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g1} gradientUnits="userSpaceOnUse" x1="12" x2="21" y1="2" y2="13">
          <stop stopColor="#FC413D" />
          <stop offset="1" stopColor="#FC413D" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g2} gradientUnits="userSpaceOnUse" x1="4" x2="14" y1="5" y2="14">
          <stop stopColor="#FBBC04" />
          <stop offset="0.72" stopColor="#FBBC04" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** Resolves the official Harness (CLI runtime) icon */
export function HarnessBrandIcon({
  provider,
  size = 16,
  colored = true,
  className,
}: {
  provider: ProviderId;
  size?: number;
  colored?: boolean;
  className?: string;
}) {
  if (provider === "claude") {
    return <ClaudeCodeHarnessIcon size={size} colored={colored} className={className} />;
  }
  if (provider === "codex") {
    return <CodexHarnessIcon size={size} colored={colored} className={className} />;
  }
  return <AntigravityHarnessIcon size={size} colored={colored} className={className} />;
}

/**
 * Precision Orbital Arc Gauge for Effort depth:
 *   - low    -> 1/4 arc (90°) + subtle core
 *   - medium -> 1/2 arc (180°) + crisp core
 *   - high   -> 3/4 luminous arc (270°) + bright tip & core
 *   - max    -> Full 360° closed luminous ring + 4-point star core (gentle orbital shimmer)
 */
export function EffortArcIcon({
  level,
  size = 15,
  className,
}: {
  level: string;
  size?: number;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const gradId = `effort-arc-${uid}`;
  const r = 7.1;
  const C = 2 * Math.PI * r; // ~44.61
  const ratio =
    level === "low"
      ? 0.25
      : level === "medium"
        ? 0.5
        : level === "high"
          ? 0.75
          : level === "xhigh" || level === "max"
            ? 1
            : 0.5;
  const dash = C * ratio;
  const isHigh = level === "high";
  const isMax = level === "xhigh" || level === "max";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      className={`effort-arc-svg ${isMax ? "is-max" : ""} ${className ?? ""}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--effort-arc-start)" />
          <stop offset="55%" stopColor="var(--effort-arc-mid)" />
          <stop offset="100%" stopColor="var(--effort-arc-end)" />
        </linearGradient>
      </defs>

      {/* Recessed precision dial track */}
      <circle
        cx="10"
        cy="10"
        r={r}
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="1.65"
      />

      {/* Active precision monochrome arc */}
      <circle
        cx="10"
        cy="10"
        r={r}
        stroke={isHigh || isMax ? `url(#${gradId})` : "currentColor"}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeDasharray={`${dash.toFixed(2)} ${C.toFixed(2)}`}
        transform="rotate(-90 10 10)"
        style={{ transition: "stroke-dasharray 240ms cubic-bezier(0.22, 1, 0.36, 1)" }}
      />

      {/* Center compute core: scales from dot -> radiant 4-point star at Max */}
      {isMax ? (
        <path
          d="M10 6.1C10.38 8.45 11.55 9.62 13.9 10C11.55 10.38 10.38 11.55 10 13.9C9.62 11.55 8.45 10.38 6.1 10C8.45 9.62 9.62 8.45 10 6.1Z"
          fill={`url(#${gradId})`}
        />
      ) : (
        <circle
          cx="10"
          cy="10"
          r={level === "low" ? 1.55 : level === "medium" ? 1.95 : 2.25}
          fill={isHigh ? `url(#${gradId})` : "currentColor"}
          opacity={level === "low" ? 0.72 : 1}
        />
      )}
    </svg>
  );
}

export const EffortMeterIcon = EffortArcIcon;

/* ============================================================================
 * Official AI Model & Provider Brand Marks (Authentic Vector SVGs)
 * ============================================================================ */

/** Official Anthropic / Claude starburst mark */
export function ClaudeBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        fill={colored ? "#D97757" : "currentColor"}
        fillRule="nonzero"
      />
    </svg>
  );
}

/** Official OpenAI / Codex interlocking 6-petal blossom mark */
export function OpenAIBrandIcon({ size = 15, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      className={className}
      aria-hidden="true"
    >
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  );
}

/** Official Google 4-color G mark */
export function GoogleBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M23 12.245c0-.905-.075-1.565-.236-2.25h-10.54v4.083h6.186c-.124 1.014-.797 2.542-2.294 3.569l-.021.136 3.332 2.53.23.022C21.779 18.417 23 15.593 23 12.245z"
        fill={colored ? "#4285F4" : "currentColor"}
      />
      <path
        d="M12.225 23c3.03 0 5.574-.978 7.433-2.665l-3.542-2.688c-.948.648-2.22 1.1-3.891 1.1a6.745 6.745 0 01-6.386-4.572l-.132.011-3.465 2.628-.045.124C4.043 20.531 7.835 23 12.225 23z"
        fill={colored ? "#34A853" : "currentColor"}
      />
      <path
        d="M5.84 14.175A6.65 6.65 0 015.463 12c0-.758.138-1.491.361-2.175l-.006-.147-3.508-2.67-.115.054A10.831 10.831 0 001 12c0 1.772.436 3.447 1.197 4.938l3.642-2.763z"
        fill={colored ? "#FBBC05" : "currentColor"}
      />
      <path
        d="M12.225 5.253c2.108 0 3.529.892 4.34 1.638l3.167-3.031C17.787 2.088 15.255 1 12.225 1 7.834 1 4.043 3.469 2.197 7.062l3.63 2.763a6.77 6.77 0 016.398-4.572z"
        fill={colored ? "#EB4335" : "currentColor"}
      />
    </svg>
  );
}

const GEMINI_PATH =
  "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";

/** Official Google Gemini multicolor 4-point sparkle mark */
export function GeminiBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const g0 = `gem-g0-${uid}`;
  const g1 = `gem-g1-${uid}`;
  const g2 = `gem-g2-${uid}`;

  if (!colored) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <path d={GEMINI_PATH} fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d={GEMINI_PATH} fill="#3186FF" />
      <path d={GEMINI_PATH} fill={`url(#${g0})`} />
      <path d={GEMINI_PATH} fill={`url(#${g1})`} />
      <path d={GEMINI_PATH} fill={`url(#${g2})`} />
      <defs>
        <linearGradient id={g0} gradientUnits="userSpaceOnUse" x1="7" x2="11" y1="15.5" y2="12">
          <stop stopColor="#08B962" />
          <stop offset="1" stopColor="#08B962" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g1} gradientUnits="userSpaceOnUse" x1="8" x2="11.5" y1="5.5" y2="11">
          <stop stopColor="#F94543" />
          <stop offset="1" stopColor="#F94543" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g2} gradientUnits="userSpaceOnUse" x1="3.5" x2="17.5" y1="13.5" y2="12">
          <stop stopColor="#FABC12" />
          <stop offset="0.46" stopColor="#FABC12" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** Official DeepSeek whale emblem */
export function DeepSeekBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"
        fill={colored ? "#4D6BFE" : "currentColor"}
      />
    </svg>
  );
}

/** Official xAI / Grok slash-orbit mark */
export function GrokBrandIcon({ size = 15, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      className={className}
      aria-hidden="true"
    >
      <path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815" />
    </svg>
  );
}

/** Official Qwen mark */
export function QwenBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"
        fill={colored ? "#615CED" : "currentColor"}
      />
    </svg>
  );
}

/** Official Moonshot / Kimi mark */
export function KimiBrandIcon({
  size = 15,
  colored = true,
  className,
}: IconProps & { colored?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
        fill={colored ? "#1783FF" : "currentColor"}
      />
      <path
        d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Resolves the authentic official AI brand mark from a model ID or provider ID */
export function ModelBrandIcon({
  provider,
  modelId,
  size = 15,
  colored = true,
  className,
}: {
  provider: ProviderId;
  modelId?: string | null;
  size?: number;
  colored?: boolean;
  className?: string;
}) {
  const m = (modelId ?? "").toLowerCase();
  if (m.includes("grok")) {
    return <GrokBrandIcon size={size} className={className} />;
  }
  if (m.includes("qwen")) {
    return <QwenBrandIcon size={size} colored={colored} className={className} />;
  }
  if (m.includes("kimi") || m.includes("moonshot")) {
    return <KimiBrandIcon size={size} colored={colored} className={className} />;
  }
  if (m.includes("claude") || m.includes("sonnet") || m.includes("opus") || m.includes("haiku")) {
    return <ClaudeBrandIcon size={size} colored={colored} className={className} />;
  }
  if (m.includes("gpt") || m.includes("codex") || /^o[1-9]/.test(m)) {
    return <OpenAIBrandIcon size={size} className={className} />;
  }
  if (m.includes("gemini") || m.includes("neon") || m.includes("carbon") || m.includes("hydrogen")) {
    return <GeminiBrandIcon size={size} colored={colored} className={className} />;
  }
  if (m.includes("deepseek")) {
    return <DeepSeekBrandIcon size={size} colored={colored} className={className} />;
  }
  if (provider === "claude") {
    return <ClaudeBrandIcon size={size} colored={colored} className={className} />;
  }
  if (provider === "codex") {
    return <OpenAIBrandIcon size={size} className={className} />;
  }
  return <GoogleBrandIcon size={size} colored={colored} className={className} />;
}

/* ============================================================================
 * Intent-Grade Unified 16×16 Architectural UI Icon Kit (1.5px Stroke Grid)
 * ============================================================================ */

export function SearchIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.7 10.7L13.8 13.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function InboxIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.2 9.4L4 3.4H12L13.8 9.4M2.2 9.4V12.2C2.2 12.75 2.65 13.2 3.2 13.2H12.8C13.35 13.2 13.8 12.75 13.8 12.2V9.4M2.2 9.4H5.6L6.6 11H9.4L10.4 9.4H13.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlusIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function MinusIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M3.5 8H12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function CloseIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M4.2 6.2L8 10L11.8 6.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M6.2 4.2L10 8L6.2 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CheckIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M3.4 8.4L6.5 11.5L12.8 4.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function FolderIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M2 4.2C2 3.4 2.65 2.8 3.4 2.8H6.2L7.5 4.3H12.6C13.35 4.3 14 4.95 14 5.7V11.8C14 12.55 13.35 13.2 12.6 13.2H3.4C2.65 13.2 2 12.55 2 11.8V4.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function GitBranchIcon({ size = 13, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="4.6" cy="3.6" r="1.6" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="4.6" cy="12.4" r="1.6" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="11.4" cy="5.4" r="1.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4.6 5.2V10.8M11.4 7C11.4 9.5 9.2 10.4 6.2 10.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function GitDiffIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M8 3.2V8.8M5.2 6H10.8M5.2 12.2H10.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function GlobeIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.5" />
      <ellipse cx="8" cy="8" rx="2.6" ry="5.8" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.4 8H13.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function MonitorIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2.6" width="12" height="8.6" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 13.4H10.5M8 11.2V13.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function TerminalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 6.4L7.2 8.2L5 10M8.6 10H11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PhoneIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.1 11.8H8.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function SidebarLeftIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.8 2.8V13.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SidebarRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.2 2.8V13.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SplitHorizontalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 2.8V13.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SplitVerticalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2.2 8H13.8" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function MaximizeIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M9.8 2.6H13.4V6.2M6.2 13.4H2.6V9.8M13.2 2.8L9.4 6.6M2.8 13.2L6.6 9.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MinimizeIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M10 6H13.4M10 6V2.6M6 10H2.6M6 10V13.4M10.2 5.8L13.5 2.5M5.8 10.2L2.5 13.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PinIcon({ size = 13, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M9.9 2.4L13.6 6.1M10.9 3.4L7.6 6.7L4.6 7.2L8.8 11.4L9.3 8.4L12.6 5.1M6.7 9.3L2.8 13.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ExternalLinkIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M9.4 2.8H13.2V6.6M13 3L7.4 8.6M11.6 9.2V12.2C11.6 12.75 11.15 13.2 10.6 13.2H3.8C3.25 13.2 2.8 12.75 2.8 12.2V5.4C2.8 4.85 3.25 4.4 3.8 4.4H6.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ArrowLeftIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M12.6 8H3.6M7.2 4.4L3.6 8L7.2 11.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ArrowRightIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M3.4 8H12.4M8.8 4.4L12.4 8L8.8 11.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CodeBracketsIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M5.6 4.4L2.2 8L5.6 11.6M10.4 4.4L13.8 8L10.4 11.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ArrowUpIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M8 12.8V3.4M4.2 7L8 3.2L11.8 7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RefreshIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M13 8A5 5 0 1 1 11.5 4.4L13.2 6M13.2 2.8V6H10"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SunIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M8 1.6V3M8 13V14.4M1.6 8H3M13 8H14.4M3.5 3.5L4.5 4.5M11.5 11.5L12.5 12.5M12.5 3.5L11.5 4.5M4.5 11.5L3.5 12.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function MoonIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M12.9 10.1A5.3 5.3 0 0 1 5.9 3.1a5.4 5.4 0 1 0 7 7Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function HandControlIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.5 3.2L11.8 8.3L8.3 9.2L6.6 12.6L4.5 3.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function StopSquareIcon({ size = 12, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="3.4" y="3.4" width="9.2" height="9.2" rx="2.2" fill="currentColor" />
    </svg>
  );
}

export function PipFloatIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <rect x="7.4" y="7.4" width="4.8" height="3.8" rx="1" fill="currentColor" />
    </svg>
  );
}

export function AlertIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M8 4.4V8.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="8" cy="11.4" r="0.95" fill="currentColor" />
    </svg>
  );
}

export function SparkleThinIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M8 2.2C8.3 5.5 10.5 7.7 13.8 8C10.5 8.3 8.3 10.5 8 13.8C7.7 10.5 5.5 8.3 2.2 8C5.5 7.7 7.7 5.5 8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function WrenchIcon({ size = 13, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M10.3 2.6a3.3 3.3 0 0 0-3.9 4.4L3 10.4a1.5 1.5 0 1 0 2.1 2.1l3.4-3.4a3.3 3.3 0 0 0 4.4-3.9l-2 2-1.9-1.9 1.3-2.7Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlugIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M6.2 2.4V5.2M9.8 2.4V5.2M4.4 5.2H11.6V7.4C11.6 9.39 9.99 11 8 11C6.01 11 4.4 9.39 4.4 7.4V5.2ZM8 11V13.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BookOpenIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M8 4.1C6.85 3.1 4.9 2.75 2.4 3.1V12.2C4.9 11.85 6.85 12.2 8 13.2M8 4.1C9.15 3.1 11.1 2.75 13.6 3.1V12.2C11.1 11.85 9.15 12.2 8 13.2M8 4.1V13.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MemoryIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M8 3.2C6.9 2.4 5.1 2.6 4.4 3.8C3.2 4.1 2.5 5.3 2.8 6.5C2.2 7.4 2.4 8.8 3.3 9.5C3.2 10.8 4.2 11.9 5.5 12C6.1 12.9 7.2 13.2 8 12.7M8 3.2C9.1 2.4 10.9 2.6 11.6 3.8C12.8 4.1 13.5 5.3 13.2 6.5C13.8 7.4 13.6 8.8 12.7 9.5C12.8 10.8 11.8 11.9 10.5 12C9.9 12.9 8.8 13.2 8 12.7M8 3.2V12.7"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function HomeIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.5 7.4L8 2.8L13.5 7.4M4.2 6.6V13.2H11.8V6.6"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LockIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="3.5" y="7.2" width="9" height="6.3" rx="1.5" stroke="currentColor" strokeWidth="1.45" />
      <path
        d="M5.6 7.2V5.1C5.6 3.77 6.67 2.7 8 2.7C9.33 2.7 10.4 3.77 10.4 5.1V7.2"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function VolumeUpIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.6 6.2H5.1L8.4 3.4V12.6L5.1 9.8H2.6V6.2Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M10.8 5.6C11.7 6.3 12.2 7.1 12.2 8C12.2 8.9 11.7 9.7 10.8 10.4M12.5 4C13.8 5 14.5 6.4 14.5 8C14.5 9.6 13.8 11 12.5 12"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function VolumeDownIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M3 6.2H5.5L8.8 3.4V12.6L5.5 9.8H3V6.2Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M11.3 5.8C12.1 6.4 12.5 7.1 12.5 8C12.5 8.9 12.1 9.6 11.3 10.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CameraIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.5 5.4C2.5 4.74 3.04 4.2 3.7 4.2H5.2L6.2 2.8H9.8L10.8 4.2H12.3C12.96 4.2 13.5 4.74 13.5 5.4V11.8C13.5 12.46 12.96 13 12.3 13H3.7C3.04 13 2.5 12.46 2.5 11.8V5.4Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8.5" r="2.2" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function KeyboardIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="3.8" width="12" height="8.4" rx="1.6" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M4.4 6.4H5.4M7.5 6.4H8.5M10.6 6.4H11.6M4.4 8.6H5.4M10.6 8.6H11.6M6.2 10.2H9.8"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SurfaceKindIcon({ kind, size = 15 }: { kind: SurfaceKind; size?: number }) {
  if (kind === "browser") return <GlobeIcon size={size} />;
  if (kind === "terminal") return <TerminalIcon size={size} />;
  if (kind === "phone") return <PhoneIcon size={size} />;
  return <MonitorIcon size={size} />;
}

/* ============================================================================
 * Intent × Apple Liquid Glass Compact 1-Row Pickers:
 *   - HarnessSelect (Claude Code / Codex / Antigravity)
 *   - ModelSelect   (Official Foundation Model brand marks)
 *   - EffortSelect  (Progressive 4-bar reasoning depth meter)
 * ============================================================================ */

const HARNESS_NAMES: Record<ProviderId, { name: string; sub: string }> = {
  claude: { name: "Claude Code", sub: "复用 ~/.claude" },
  codex: { name: "Codex", sub: "复用 ~/.codex" },
  antigravity: { name: "Antigravity", sub: "复用 Google Keychain" },
};

interface HarnessSelectProps {
  providers: ProviderStatus[];
  value: ProviderId;
  onChange: (value: ProviderId) => void;
  onManageAuth?: (provider: ProviderId) => void;
  menuDirection?: "up" | "down";
}

export function HarnessSelect({
  providers,
  value,
  onChange,
  onManageAuth,
  menuDirection = "down",
}: HarnessSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = providers.find((p) => p.id === value);
  const meta = HARNESS_NAMES[value];

  return (
    <div ref={rootRef} className="model-select-wrap">
      <button
        type="button"
        className={`model-select-trigger harness-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={active?.installed ? `${meta.name} (${active.version ?? "Ready"})` : active?.installHint ?? meta.name}
      >
        <HarnessBrandIcon provider={value} size={15} />
        <span className="model-select-label">{meta.name}</span>
        {active && !active.installed && <span className="select-uninstalled-tag">N/A</span>}
        {active && active.installed && active.authStatus === "needs_login" && (
          <span className="select-uninstalled-tag">Login</span>
        )}
        <ChevronDownIcon size={12} className="model-select-chev" />
      </button>

      {open && (
        <div
          className={`model-select-menu ${menuDirection === "up" ? "up" : "down"}`}
          style={{ minWidth: 236 }}
          role="listbox"
          aria-label="Harness"
        >
          <div className="select-menu-heading">Harness</div>
          {providers.map((p) => {
            const info = HARNESS_NAMES[p.id];
            const selected = p.id === value;
            const subText = !p.installed
              ? "Not installed"
              : p.authStatus === "needs_login"
                ? "Sign in required"
                : p.accountLabel || info.sub;
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={selected}
                className={`model-select-opt ${selected ? "selected" : ""}`}
                onClick={() => {
                  onChange(p.id);
                  setOpen(false);
                }}
              >
                <span className="model-select-opt-left">
                  <HarnessBrandIcon provider={p.id} size={16} />
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0, lineHeight: 1.25 }}>
                    <span className="model-select-opt-text" style={{ color: "var(--text)" }}>
                      {info.name}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--text-3)", fontWeight: 400 }}>
                      {subText}
                    </span>
                  </span>
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                  {p.installed && p.supportsBrowserLogin && onManageAuth && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        onManageAuth(p.id);
                      }}
                    >
                      {p.authStatus === "needs_login" ? "Sign in" : "Account"}
                    </button>
                  )}
                  {selected && <CheckIcon size={14} />}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const EFFORT_META: Record<string, { short: string; label: string }> = {
  none: { short: "Auto", label: "Auto" },
  low: { short: "Low", label: "Low" },
  medium: { short: "Med", label: "Medium" },
  high: { short: "High", label: "High" },
  xhigh: { short: "Extra", label: "Extra" },
  max: { short: "Max", label: "Max" },
};

interface EffortSelectProps {
  options: EffortLevel[];
  value: EffortLevel;
  onChange: (value: EffortLevel) => void;
  menuDirection?: "up" | "down";
}

export function EffortSelect({
  options,
  value,
  onChange,
  menuDirection = "down",
}: EffortSelectProps) {
  const [open, setOpen] = useState(false);
  const [dragPct, setDragPct] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const list = options.length > 0 ? options : (["low", "medium", "high", "max"] as EffortLevel[]);
  const rawIdx = list.indexOf(value);
  const activeIdx = rawIdx >= 0 ? rawIdx : Math.min(2, list.length - 1);
  const maxIdx = Math.max(1, list.length - 1);
  const snappedPct = (activeIdx / maxIdx) * 100;
  const displayPct = dragPct !== null ? dragPct : snappedPct;

  const cur = EFFORT_META[value] ?? { short: value, label: value };

  const applyClientX = (clientX: number, snapOnly: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.round(ratio * maxIdx);
    const chosen = list[idx];
    if (chosen && chosen !== value) {
      onChange(chosen);
    }
    setDragPct(snapOnly ? null : ratio * 100);
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    applyClientX(e.clientX, false);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPct === null) return;
    applyClientX(e.clientX, false);
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPct === null) return;
    applyClientX(e.clientX, true);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = list[Math.min(list.length - 1, activeIdx + 1)];
      if (next) onChange(next);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      const prev = list[Math.max(0, activeIdx - 1)];
      if (prev) onChange(prev);
    }
  };

  return (
    <div ref={rootRef} className="model-select-wrap">
      <button
        type="button"
        className={`model-select-trigger effort-trigger tier-${value} ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Effort: ${cur.label}`}
      >
        <EffortArcIcon level={value} size={15} />
        <span className="model-select-label">{cur.short}</span>
        <ChevronDownIcon size={12} className="model-select-chev" />
      </button>

      {open && (
        <div
          className={`effort-scrubber-popover ${menuDirection === "up" ? "up" : "down"} tier-${value}`}
          role="dialog"
          aria-label="Effort"
        >
          <div className="effort-scrubber-head">
            <span className="effort-scrubber-title">Effort</span>
            <span className="effort-scrubber-readout">
              <EffortArcIcon level={value} size={14} />
              <span>{cur.label}</span>
            </span>
          </div>

          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Effort"
            aria-valuemin={0}
            aria-valuemax={maxIdx}
            aria-valuenow={activeIdx}
            aria-valuetext={cur.label}
            className={`effort-track-area ${dragPct !== null ? "dragging" : ""}`}
            onPointerDown={handleTrackPointerDown}
            onPointerMove={handleTrackPointerMove}
            onPointerUp={handleTrackPointerUp}
            onPointerCancel={() => setDragPct(null)}
            onKeyDown={handleTrackKeyDown}
          >
            <div className="effort-track-groove">
              <div
                className="effort-track-beam"
                style={{ width: `${Math.max(6, displayPct)}%` }}
              />
              {list.map((ef, idx) => {
                const pos = (idx / maxIdx) * 100;
                const lit = idx <= activeIdx;
                return (
                  <span
                    key={ef}
                    className={`effort-track-node ${lit ? "lit" : ""}`}
                    style={{ left: `${pos}%` }}
                  />
                );
              })}
            </div>

            <div
              className="effort-glass-thumb"
              style={{ left: `${displayPct}%` }}
            >
              <span className="effort-glass-thumb-core" />
            </div>
          </div>

          <div
            className="effort-scrubber-stops"
            style={{ gridTemplateColumns: `repeat(${list.length}, 1fr)` }}
          >
            {list.map((ef, idx) => {
              const info = EFFORT_META[ef] ?? { short: ef, label: ef };
              const selected = idx === activeIdx;
              return (
                <button
                  key={ef}
                  type="button"
                  className={`effort-stop-btn ${selected ? "selected" : ""}`}
                  onClick={() => {
                    setDragPct(null);
                    onChange(ef);
                  }}
                >
                  {info.short}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface ModelSelectProps {
  provider: ProviderId;
  models: ModelOption[];
  value: string;
  onChange: (value: string) => void;
  menuDirection?: "up" | "down";
}

export function ModelSelect({
  provider,
  models,
  value,
  onChange,
  menuDirection = "down",
}: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeObj = models.find((m) => m.id === value);
  const displayLabel =
    value === "__custom__"
      ? "Custom model"
      : activeObj?.label ?? (value || "Default Model");

  return (
    <div ref={rootRef} className="model-select-wrap">
      <button
        type="button"
        className={`model-select-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Model"
      >
        <ModelBrandIcon
          provider={provider}
          modelId={value === "__custom__" ? undefined : `${value} ${activeObj?.label ?? ""}`}
          size={16}
        />
        <span className="model-select-label">{displayLabel}</span>
        <ChevronDownIcon size={13} className="model-select-chev" />
      </button>

      {open && (
        <div
          className={`model-select-menu ${menuDirection === "up" ? "up" : "down"}`}
          role="listbox"
        >
          <div className="select-menu-heading">Model</div>
          {models.map((m) => {
            const selected = m.id === value;
            return (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={selected}
                className={`model-select-opt ${selected ? "selected" : ""}`}
                onClick={() => {
                  onChange(m.id);
                  setOpen(false);
                }}
              >
                <span className="model-select-opt-left">
                  <ModelBrandIcon provider={provider} modelId={`${m.id} ${m.label}`} size={16} />
                  <span className="model-select-opt-text">{m.label}</span>
                </span>
                {selected && <CheckIcon size={14} />}
              </button>
            );
          })}

          {!activeObj && value && value !== "__custom__" && (
            <button
              type="button"
              role="option"
              aria-selected
              className="model-select-opt selected"
              onClick={() => setOpen(false)}
            >
              <span className="model-select-opt-left">
                <ModelBrandIcon provider={provider} modelId={value} size={15} />
                <span>{value}</span>
              </span>
              <CheckIcon size={14} />
            </button>
          )}

          <div className="model-select-sep" />
          <button
            type="button"
            role="option"
            aria-selected={value === "__custom__"}
            className={`model-select-opt ${value === "__custom__" ? "selected" : ""}`}
            onClick={() => {
              onChange("__custom__");
              setOpen(false);
            }}
          >
            <span className="model-select-opt-left">
              <SparkleThinIcon size={14} />
              <span>Custom model ID...</span>
            </span>
            {value === "__custom__" && <CheckIcon size={14} />}
          </button>
        </div>
      )}
    </div>
  );
}

export const PERMISSION_MODE_ORDER: PermissionMode[] = [
  "default",
  "acceptEdits",
  "plan",
  "bypass",
];

export const PERMISSION_MODE_META: Record<
  PermissionMode,
  { label: string; short: string; desc: string }
> = {
  default: {
    label: "逐项审批",
    short: "审批",
    desc: "修改文件、执行命令及工具调用前均询问确认",
  },
  acceptEdits: {
    label: "自动改文件",
    short: "自动改写",
    desc: "自动批准工作区文件编辑，命令与敏感操作仍询问",
  },
  plan: {
    label: "仅规划",
    short: "规划",
    desc: "只读分析与制定方案，不直接修改文件或执行命令",
  },
  bypass: {
    label: "全自动",
    short: "全自动",
    desc: "自动放行命令、改文件与内置浏览器工具（登录/验证码仍由你接管）",
  },
};

export function PermissionModeIcon({
  mode,
  size = 14,
  className,
}: {
  mode: PermissionMode;
  size?: number;
  className?: string;
}) {
  if (mode === "acceptEdits") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (mode === "plan") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="3" stroke="currentColor" strokeWidth="1.8" />
        <path d="M8.5 9.5h7M8.5 13h5M8.5 16.5h3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (mode === "bypass") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M12 3 5 6v6c0 4.5 3 8.2 7 9.5 4-1.3 7-5 7-9.5V6l-7-3Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="m9.5 12.2 1.8 1.8 3.6-3.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="5" y="11" width="14" height="9.5" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

interface PermissionModeSelectProps {
  value: PermissionMode;
  onChange: (value: PermissionMode) => void;
  menuDirection?: "up" | "down";
}

export function PermissionModeSelect({
  value,
  onChange,
  menuDirection = "up",
}: PermissionModeSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const meta = PERMISSION_MODE_META[value];

  return (
    <div ref={rootRef} className="model-select-wrap">
      <button
        type="button"
        className={`model-select-trigger perm-select-trigger perm-mode-${value} ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`权限模式：${meta.label}（Shift+Tab 快速切换）`}
      >
        <PermissionModeIcon mode={value} size={13} />
        <span className="model-select-label">{meta.label}</span>
        <ChevronDownIcon size={12} className="model-select-chev" />
      </button>

      {open && (
        <div
          className={`model-select-menu perm-select-menu ${menuDirection === "up" ? "up" : "down"}`}
          role="listbox"
          aria-label="权限模式"
        >
          <div className="select-menu-heading select-menu-heading-row">
            <span>权限模式</span>
            <kbd className="composer-kbd">Shift+Tab</kbd>
          </div>
          {PERMISSION_MODE_ORDER.map((mode) => {
            const info = PERMISSION_MODE_META[mode];
            const selected = mode === value;
            return (
              <button
                key={mode}
                type="button"
                role="option"
                aria-selected={selected}
                className={`model-select-opt perm-select-opt ${selected ? "selected" : ""}`}
                onClick={() => {
                  onChange(mode);
                  setOpen(false);
                }}
              >
                <span className="perm-opt-body">
                  <span className="perm-opt-title-row">
                    <PermissionModeIcon mode={mode} size={13} />
                    <span className="perm-opt-title">{info.label}</span>
                  </span>
                  <span className="perm-opt-desc">{info.desc}</span>
                </span>
                {selected && <CheckIcon size={14} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
