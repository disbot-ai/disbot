import { useEffect, useRef, useState } from "react";
import type { ModelOption, ProviderId, SurfaceKind } from "@pilot/contracts";

interface IconProps {
  size?: number;
  className?: string;
}

/* ============================================================================
 * Authentic AI Model & Harness Brand Marks (Intent-grade Crisp Vector Logos)
 * ============================================================================ */

/** Official Anthropic / Claude 12-ray starburst mark */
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
      style={colored ? { color: "#D97757" } : undefined}
      aria-hidden="true"
    >
      <path
        d="M12.02 2.25c.56 0 1.02.45 1.03 1.01l.06 5.66 3.92-4.14a1.02 1.02 0 1 1 1.48 1.4l-3.97 4.2 5.61-.62a1.02 1.02 0 1 1 .23 2.03l-5.61.63 4.53 3.45a1.02 1.02 0 0 1-1.24 1.62l-4.53-3.44.62 5.6a1.02 1.02 0 1 1-2.03.23l-.62-5.61-3.46 4.52a1.02 1.02 0 0 1-1.62-1.24l3.45-4.53-5.61.63a1.02 1.02 0 1 1-.23-2.03l5.62-.63L5.03 6.5a1.02 1.02 0 0 1 1.24-1.62l4.53 3.45-.07-5.05c0-.57.45-1.03 1.02-1.03h.27Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Official OpenAI / Codex interlocking 6-petal blossom knot */
export function OpenAIBrandIcon({ size = 15, className }: IconProps) {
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
        d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5ZM3.66 18.3a4.47 4.47 0 0 1-.53-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.14-1.64ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.37 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.11v-5.68a.79.79 0 0 0-.4-.69Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.39.68l-.01 6.72Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Official Google Gemini 4-point concave sparkle mark */
export function GeminiBrandIcon({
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
      style={colored ? { color: "#6EA8FE" } : undefined}
      aria-hidden="true"
    >
      <path
        d="M12 2C12.4 7.6 16.4 11.6 22 12C16.4 12.4 12.4 16.4 12 22C11.6 16.4 7.6 12.4 2 12C7.6 11.6 11.6 7.6 12 2Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Official DeepSeek stylized whale silhouette mark */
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
      style={colored ? { color: "#6B8AFF" } : undefined}
      aria-hidden="true"
    >
      <path
        d="M21.4 8.3c-.9-.4-2.1.1-2.9 1-.9-2.2-3.3-3.9-6.4-4.2-3.5-.3-6.9 1.6-8.4 4.8-1.5 3.1-.7 6.8 1.9 8.9 2.3 1.8 5.6 2.1 8.5.9 2.6-1.1 4.4-3.3 4.8-6 .4-.1.9-.3 1.3-.6 1.2-.9 1.7-2.4 1.6-3.7 0-.5-.1-.9-.4-1.1Zm-11.2 6.8c-1.8.2-3.4-.7-4.1-2.2 1.3.4 2.7.5 4.2.1 1.4-.4 2.6-1.2 3.4-2.2-.3 2.3-1.6 4.1-3.5 4.3Zm4.6-4.7a1.15 1.15 0 1 1 0-2.3 1.15 1.15 0 0 1 0 2.3Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Official xAI / Grok diagonal slash-orbit mark */
export function GrokBrandIcon({ size = 15, className }: IconProps) {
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
        d="M9.3 15.9L19.6 3.5h-2.5L7.9 14.4c-.6-.7-.9-1.6-.9-2.6 0-2.3 1.9-4.2 4.2-4.2 1 0 1.9.3 2.6.9l1.5-1.8A6.5 6.5 0 0 0 11.2 5.3C7.6 5.3 4.7 8.2 4.7 11.8c0 1.6.6 3.1 1.6 4.2L4.4 18.3h2.5l1-1.2c1 .7 2.1 1.2 3.3 1.2 3.6 0 6.5-2.9 6.5-6.5 0-1.1-.3-2.2-.8-3.1l-1.7 2c.2.4.2.7.2 1.1 0 2.3-1.9 4.2-4.2 4.2-.7 0-1.4-.1-1.9-.1Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Resolves the authentic AI brand mark from a model ID or provider ID */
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
  if (provider === "antigravity") {
    return <GeminiBrandIcon size={size} colored={colored} className={className} />;
  }
  return <DeepSeekBrandIcon size={size} colored={colored} className={className} />;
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
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlusIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
    </svg>
  );
}

export function MinusIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path d="M3.5 8H12.5" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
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
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function GitBranchIcon({ size = 13, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="4.6" cy="3.6" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4.6" cy="12.4" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.4" cy="5.4" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.6 5.2V10.8M11.4 7C11.4 9.5 9.2 10.4 6.2 10.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.45" />
      <ellipse cx="8" cy="8" rx="2.6" ry="5.8" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.4 8H13.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function MonitorIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2.6" width="12" height="8.6" rx="1.8" stroke="currentColor" strokeWidth="1.45" />
      <path d="M5.5 13.4H10.5M8 11.2V13.4" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function TerminalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.45" />
      <path d="M5 6.4L7.2 8.2L5 10M8.6 10H11" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PhoneIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.7" stroke="currentColor" strokeWidth="1.45" />
      <path d="M7.1 11.8H8.9" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function SidebarLeftIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.45" />
      <path d="M5.8 2.8V13.2" stroke="currentColor" strokeWidth="1.45" />
    </svg>
  );
}

export function SidebarRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.45" />
      <path d="M10.2 2.8V13.2" stroke="currentColor" strokeWidth="1.45" />
    </svg>
  );
}

export function SplitHorizontalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.45" />
      <path d="M8 2.8V13.2" stroke="currentColor" strokeWidth="1.45" />
    </svg>
  );
}

export function SplitVerticalIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.45" />
      <path d="M2.2 8H13.8" stroke="currentColor" strokeWidth="1.45" />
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

export function ExternalLinkIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M9.4 2.8H13.2V6.6M13 3L7.4 8.6M11.6 9.2V12.2C11.6 12.75 11.15 13.2 10.6 13.2H3.8C3.25 13.2 2.8 12.75 2.8 12.2V5.4C2.8 4.85 3.25 4.4 3.8 4.4H6.8"
        stroke="currentColor"
        strokeWidth="1.45"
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
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SunIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.45" />
      <path
        d="M8 1.6V3M8 13V14.4M1.6 8H3M13 8H14.4M3.5 3.5L4.5 4.5M11.5 11.5L12.5 12.5M12.5 3.5L11.5 4.5M4.5 11.5L3.5 12.5"
        stroke="currentColor"
        strokeWidth="1.4"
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
        strokeWidth="1.45"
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
        strokeWidth="1.45"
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
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.4" />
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
        strokeWidth="1.4"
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
        strokeWidth="1.4"
        strokeLinejoin="round"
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
 * Intent × Apple Liquid Glass Model Picker (Shows Authentic Model Brand Icons!)
 * ============================================================================ */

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
      ? "自定义模型"
      : activeObj?.label ?? (value || "Default Model");

  return (
    <div ref={rootRef} className="model-select-wrap">
      <button
        type="button"
        className={`model-select-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="切换模型"
      >
        <ModelBrandIcon
          provider={provider}
          modelId={value === "__custom__" ? undefined : `${value} ${activeObj?.label ?? ""}`}
          size={15}
        />
        <span className="model-select-label">{displayLabel}</span>
        <ChevronDownIcon size={13} className="model-select-chev" />
      </button>

      {open && (
        <div
          className={`model-select-menu ${menuDirection === "up" ? "up" : "down"}`}
          role="listbox"
        >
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
                  <ModelBrandIcon provider={provider} modelId={`${m.id} ${m.label}`} size={15} />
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
              <span>自定义模型 ID...</span>
            </span>
            {value === "__custom__" && <CheckIcon size={14} />}
          </button>
        </div>
      )}
    </div>
  );
}
