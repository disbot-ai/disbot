import type { ProviderStatus, StoredEvent } from "./agent.js";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceTerminalChunk,
} from "./surface.js";
import type { ApprovalRequest, QueuedMessage, Thread, WorkspaceDiff } from "./thread.js";

export type WsServerMessage =
  | {
      type: "hello";
      version: string;
      providers: ProviderStatus[];
      surfaces: SurfaceAdapterInfo[];
      threads: Thread[];
      pendingApprovals: ApprovalRequest[];
    }
  | {
      type: "providers.updated";
      providers: ProviderStatus[];
    }
  | {
      type: "thread.updated";
      thread: Thread;
    }
  | {
      type: "thread.deleted";
      threadId: string;
    }
  | {
      type: "thread.event";
      event: StoredEvent;
    }
  | {
      type: "approval.created";
      approval: ApprovalRequest;
    }
  | {
      type: "approval.updated";
      approval: ApprovalRequest;
    }
  | {
      type: "diff.updated";
      threadId: string;
      diff: WorkspaceDiff;
    }
  | {
      type: "surface.binding_updated";
      binding: SurfaceBinding;
    }
  | {
      type: "surface.frame";
      frame: SurfaceFrame;
    }
  | {
      type: "surface.terminal_data";
      chunk: SurfaceTerminalChunk;
    }
  | {
      type: "thread.queue_updated";
      threadId: string;
      queue: QueuedMessage[];
    }
  | {
      type: "pty.output";
      threadId: string;
      data: string;
      running: boolean;
    }
  | {
      type: "pty.exit";
      threadId: string;
      exitCode: number | null;
    };

export type WsClientMessage =
  | {
      type: "surface.subscribe";
      bindingId: string;
    }
  | {
      type: "surface.unsubscribe";
      bindingId: string;
    }
  | {
      type: "surface.pointer";
      bindingId: string;
      event: SurfacePointerEvent;
    }
  | {
      type: "surface.key";
      bindingId: string;
      event: SurfaceKeyEvent;
    }
  | {
      type: "surface.terminal_input";
      bindingId: string;
      data: string;
    }
  | {
      type: "surface.terminal_resize";
      bindingId: string;
      cols: number;
      rows: number;
    }
  | {
      type: "surface.action";
      bindingId: string;
      action: SurfaceDeviceAction;
    }
  | {
      type: "pty.open";
      threadId: string;
      cols?: number;
      rows?: number;
    }
  | {
      type: "pty.input";
      threadId: string;
      data: string;
    }
  | {
      type: "pty.resize";
      threadId: string;
      cols: number;
      rows: number;
    }
  | {
      type: "pty.kill";
      threadId: string;
    };
