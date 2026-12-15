import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
  SurfaceTerminalChunk,
} from "@pilot/contracts";

export interface SurfaceCallbacks {
  onFrame(frame: SurfaceFrame): void;
  onTerminalData(chunk: SurfaceTerminalChunk): void;
  onBindingUpdate(patch: Partial<SurfaceBinding>): void;
  onHandoffRequested(reason: string): void;
}

export interface SurfaceSession {
  readonly bindingId: string;
  startStream(): Promise<void>;
  stopStream(): Promise<void>;
  sendPointer(event: SurfacePointerEvent): Promise<void>;
  sendKey(event: SurfaceKeyEvent): Promise<void>;
  sendTerminalInput?(data: string): Promise<void>;
  resizeTerminal?(cols: number, rows: number): Promise<void>;
  performAction(action: SurfaceDeviceAction): Promise<void>;
  snapshot(): Promise<SurfaceSnapshot>;
  screenshot?(): Promise<{ mimeType: string; dataBase64: string }>;
  detach(): Promise<void>;
}

export interface SurfaceAdapter {
  readonly id: string;
  detect(): Promise<SurfaceAdapterInfo>;
  listTargets(context?: { cwd?: string; forceRefresh?: boolean }): Promise<SurfaceTarget[]>;
  attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks, context?: { cwd?: string }): Promise<SurfaceSession>;
}
