import type { EffortLevel, PermissionMode, ProviderId } from "./agent.js";
import type { SurfaceBinding } from "./surface.js";

export type AttentionBucket =
  | "needs_attention"
  | "ready_for_review"
  | "running"
  | "idle"
  | "archived";

export type ThreadStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "waiting_human_surface"
  | "ready_for_review"
  | "error"
  | "archived";

export interface WorktreeInfo {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  isIsolated: boolean;
}

export type ThreadKind = "project" | "personal";

export interface Thread {
  id: string;
  kind: ThreadKind;
  title: string;
  taskGroup: string | null;
  provider: ProviderId;
  model: string | null;
  providerSessionId: string | null;
  repoRoot: string;
  cwd: string;
  branch: string | null;
  baseBranch: string | null;
  isWorktree: boolean;
  status: ThreadStatus;
  attentionBucket: AttentionBucket;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  surfaces: SurfaceBinding[];
}

export interface ApprovalRequest {
  id: string;
  threadId: string;
  turnId: string;
  kind: "command" | "file_change" | "permission" | "surface_handoff";
  title: string;
  detail: string;
  status: "pending" | "approved" | "denied";
  createdAt: number;
}

export type ApprovalDecision = "approve" | "approve_session" | "deny";

export interface DiffLine {
  type: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked";
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface WorkspaceDiff {
  cwd: string;
  branch: string | null;
  files: DiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  generatedAt: number;
}

export interface InlineReviewComment {
  id: string;
  path: string;
  line: number;
  side: "new" | "old";
  codeContext: string;
  comment: string;
}

export interface CreateThreadRequest {
  kind?: ThreadKind;
  title?: string;
  taskGroup?: string;
  provider: ProviderId;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
  repoRoot: string;
  createWorktree?: boolean;
  baseBranch?: string;
  branchName?: string;
  initialPrompt?: string;
}

export interface SendMessageOptions {
  prompt: string;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
}

export interface HandoffThreadRequest {
  targetProvider: ProviderId;
  targetModel?: string;
  instructions?: string;
}
