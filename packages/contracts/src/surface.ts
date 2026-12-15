/**
 * Unified Surface Contract.
 *
 * Every user-owned execution surface — Local/Remote Browser (ego-browser),
 * Local/Remote Desktop (cua-driver / VNC / RDP), Phone (iphone-use / ADB),
 * or Local/Remote CLI (PTY / SSH) — implements this single contract.
 *
 * Design principles:
 * 1. Reuse the user's existing logged-in session through official local/remote bridges;
 *    never scrape or export raw cookie/credential files.
 * 2. One <SurfaceViewport /> UI component renders any surface:
 *    - renderMode = "canvas"   -> visual surfaces (browser / desktop / remote-desktop / phone)
 *    - renderMode = "terminal" -> CLI surfaces (local shell / remote SSH CLI)
 * 3. Human handoff flows into the exact same Attention Inbox as CLI tool approvals.
 */

export type SurfaceKind = "browser" | "desktop" | "phone" | "terminal";

export type SurfaceLocation = "local" | "remote";

export type SurfaceRenderMode = "canvas" | "terminal";

export type SurfacePolicy = "off" | "read_only" | "approve_actions" | "auto";

export type SurfaceControlOwner = "agent" | "human" | "idle";

export interface SurfaceCapabilities {
  liveStream: boolean;
  pointerInput: boolean;
  keyboardInput: boolean;
  touchGestures: boolean;
  terminalStream: boolean;
  semanticSnapshot: boolean;
  nativeFocus: boolean;
  /** e.g. browser URL bar vs phone home/back buttons */
  navigationBar: boolean;
  hardwareButtons: boolean;
  supportsRemote: boolean;
}

export interface SurfaceAdapterInfo {
  id: string;
  kind: SurfaceKind;
  location: SurfaceLocation;
  renderMode: SurfaceRenderMode;
  label: string;
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  capabilities: SurfaceCapabilities;
  installHint: string;
}

export interface SurfaceTarget {
  targetId: string;
  kind: SurfaceKind;
  location: SurfaceLocation;
  renderMode: SurfaceRenderMode;
  hostLabel: string;
  title: string;
  subtitle?: string;
  /** Aspect ratio hint for canvas surfaces (e.g. phone portrait vs browser/desktop landscape). */
  orientation: "landscape" | "portrait";
  /** True when the target reuses the user's already-logged-in profile/device/host. */
  loggedInSession: boolean;
}

export interface SurfaceBinding {
  bindingId: string;
  threadId: string;
  adapterId: string;
  kind: SurfaceKind;
  location: SurfaceLocation;
  renderMode: SurfaceRenderMode;
  hostLabel: string;
  targetId: string;
  title: string;
  orientation: "landscape" | "portrait";
  policy: SurfacePolicy;
  controlOwner: SurfaceControlOwner;
  handoffReason?: string;
  currentUrl?: string;
  streaming: boolean;
  /** Runtime-only diagnostic when a static snapshot cannot be captured (e.g., minimized/protected app). */
  lastError?: string;
  updatedAt: number;
}

export interface SurfaceFrame {
  bindingId: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  /** Base64 encoded frame payload streamed over WebSocket to <SurfaceViewport />. */
  dataBase64: string;
  width: number;
  height: number;
  ts: number;
  url?: string;
  title?: string;
}

export interface SurfaceTerminalChunk {
  bindingId: string;
  data: string;
  ts: number;
}

export type SurfacePointerEvent =
  | {
      type: "click" | "dblclick" | "tap" | "down" | "up" | "move";
      /** Normalized coordinates [0..1] so mouse/touch maps cleanly across any screen ratio. */
      xNorm: number;
      yNorm: number;
      button?: "left" | "right" | "middle";
    }
  | {
      type: "scroll";
      xNorm: number;
      yNorm: number;
      deltaX: number;
      deltaY: number;
    }
  | {
      type: "swipe";
      fromXNorm: number;
      fromYNorm: number;
      toXNorm: number;
      toYNorm: number;
      durationMs?: number;
    };

export interface SurfaceKeyEvent {
  type: "text" | "press";
  text?: string;
  key?: string;
  modifiers?: Array<"Meta" | "Control" | "Alt" | "Shift">;
}

export type SurfaceDeviceAction =
  | { type: "navigate"; url: string }
  | { type: "back" }
  | { type: "forward" }
  | { type: "reload" }
  | { type: "home" }
  | { type: "focus_native" }
  | { type: "handoff_to_human"; reason: string }
  | { type: "resume_agent" };

export interface SurfaceSnapshot {
  bindingId: string;
  kind: SurfaceKind;
  title: string;
  url?: string;
  treeText: string;
  ts: number;
}
