import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ApprovalDecision,
  CanonicalEvent,
  CreateThreadRequest,
  EffortLevel,
  HandoffThreadRequest,
  InlineReviewComment,
  PermissionMode,
  PromptAttachment,
  QueuedMessage,
  SurfaceBinding,
  Thread,
  WorkspaceDiff,
  WsServerMessage,
} from "@pilot/contracts";
import type { AgentSession } from "./adapters/base.js";
import type { AdapterRegistry } from "./adapters/registry.js";
import { CheckpointManager } from "./checkpoints.js";
import type { PilotDb } from "./db.js";
import {
  commitAllChanges,
  computeWorkspaceDiff,
  createIsolatedWorktree,
  getCurrentBranch,
  getRepoRoot,
  isGitRepo,
  removeWorktree,
  squashMergeWorktree,
} from "./git.js";
import { KeepAwakeManager } from "./keep-awake.js";
import {
  abortConsumerPhoneAgent,
  clearConsumerPhoneStopGate,
  getConsumerPhoneStatus,
  setConsumerPhoneTakeover,
} from "./surfaces/phone-consumer.js";
import type { SurfaceRegistry } from "./surfaces/registry.js";

export class PilotOrchestrator {
  private sessions = new Map<string, AgentSession>();
  private sessionBootInflight = new Map<string, Promise<AgentSession>>();
  private sessionPermissionMode = new Map<string, PermissionMode>();
  private activeTurnIds = new Map<string, string>();
  private queues = new Map<string, QueuedMessage[]>();
  private interruptedThreads = new Set<string>();
  private checkpoints = new CheckpointManager();
  private keepAwake = new KeepAwakeManager();

  constructor(
    private db: PilotDb,
    private adapters: AdapterRegistry,
    private surfaces: SurfaceRegistry,
    private daemonBaseUrl: string,
    private broadcast: (msg: WsServerMessage) => void,
  ) {}

  getQueue(threadId: string): QueuedMessage[] {
    return [...(this.queues.get(threadId) ?? [])];
  }

  decorateThread(thread: Thread): Thread {
    return {
      ...thread,
      queuedMessages: this.getQueue(thread.id),
    };
  }

  listThreads(): Thread[] {
    return this.db.listThreads().map((t) => this.decorateThread(t));
  }

  getKeepAwakeStatus() {
    return this.keepAwake.getStatus();
  }

  listCheckpoints(threadId: string) {
    return this.checkpoints.listCheckpoints(threadId);
  }

  async restoreCheckpoint(
    threadId: string,
    turnId: string,
    mode: "before" | "after" = "before",
  ) {
    const thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const result = await this.checkpoints.restoreCheckpoint(thread.cwd, threadId, turnId, mode);
    const diff = await this.getDiff(threadId);
    return { ...result, diff };
  }

  private broadcastThread(thread: Thread | null): void {
    if (!thread) return;
    this.broadcast({ type: "thread.updated", thread: this.decorateThread(thread) });
  }

  private broadcastQueue(threadId: string): void {
    this.broadcast({
      type: "thread.queue_updated",
      threadId,
      queue: this.getQueue(threadId),
    });
  }

  async createThread(
    req: CreateThreadRequest,
    opts?: { fixedId?: string },
  ): Promise<Thread> {
    const kind = req.kind ?? "project";
    const resolvedInput = path.resolve(
      kind === "personal" ? req.repoRoot || os.homedir() : req.repoRoot,
    );
    if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolvedInput}`);
    }

    const id =
      opts?.fixedId ??
      (kind === "personal"
        ? `thr_p_${crypto.randomUUID().slice(0, 8)}`
        : `thr_${crypto.randomUUID().slice(0, 10)}`);
    if (opts?.fixedId) {
      const existing = this.db.getThread(opts.fixedId);
      if (existing) return existing;
    }

    const git = kind === "project" ? await isGitRepo(resolvedInput) : false;
    let repoRoot = resolvedInput;
    let cwd = resolvedInput;
    let branch: string | null = null;
    let baseBranch: string | null = null;
    let isWorktree = false;

    if (git) {
      repoRoot = await getRepoRoot(resolvedInput);
      branch = await getCurrentBranch(resolvedInput);
      baseBranch = req.baseBranch || branch;
      if (req.createWorktree !== false) {
        const wt = await createIsolatedWorktree({
          repoRoot,
          threadId: id,
          baseBranch: baseBranch ?? undefined,
          branchName: req.branchName,
        });
        cwd = wt.worktreePath;
        branch = wt.branch;
        baseBranch = wt.baseBranch;
        isWorktree = true;
      }
    }

    const existingPersonalCount =
      kind === "personal"
        ? this.db.listThreads().filter((t) => t.kind === "personal").length
        : 0;
    const title =
      req.title?.trim() ||
      (kind === "personal"
        ? req.initialPrompt
          ? req.initialPrompt.trim().slice(0, 40)
          : existingPersonalCount === 0
            ? "个人 Agent"
            : `个人 Agent ${existingPersonalCount + 1}`
        : req.initialPrompt
          ? req.initialPrompt.trim().slice(0, 56)
          : `${req.provider} · ${path.basename(repoRoot)}`);

    const thread = this.db.createThread({
      id,
      kind,
      title,
      taskGroup: req.taskGroup?.trim() || null,
      provider: req.provider,
      model: req.model ?? null,
      repoRoot,
      cwd,
      branch,
      baseBranch,
      isWorktree,
    });

    this.broadcastThread(thread);

    if (req.initialPrompt?.trim() || (req.attachments && req.attachments.length > 0)) {
      // Fire asynchronously so HTTP response returns immediately while streaming begins over WS
      void this.sendMessage(thread.id, req.initialPrompt?.trim() ?? "", {
        attachments: req.attachments,
        model: req.model,
        effort: req.effort,
        permissionMode: req.permissionMode,
      }).catch((err) => {
        this.recordError(thread.id, err instanceof Error ? err.message : String(err));
      });
    }

    return this.decorateThread(thread);
  }

  async enqueueOrStartMessage(
    threadId: string,
    prompt: string,
    turnOpts?: {
      attachments?: PromptAttachment[];
      model?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionMode;
      forceSteer?: boolean;
    },
  ): Promise<{ queued: boolean; queuedMessage?: QueuedMessage; thread: Thread }> {
    let thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const isCurrentlyRunning =
      this.activeTurnIds.has(threadId) ||
      thread.status === "running" ||
      thread.status === "waiting_approval";

    if (isCurrentlyRunning && !turnOpts?.forceSteer) {
      const queuedMessage: QueuedMessage = {
        id: `q_${crypto.randomUUID().slice(0, 10)}`,
        threadId,
        prompt,
        ...(turnOpts?.attachments && turnOpts.attachments.length > 0
          ? { attachments: turnOpts.attachments }
          : {}),
        ...(turnOpts?.model ? { model: turnOpts.model } : {}),
        ...(turnOpts?.effort ? { effort: turnOpts.effort } : {}),
        ...(turnOpts?.permissionMode ? { permissionMode: turnOpts.permissionMode } : {}),
        createdAt: Date.now(),
      };
      const list = this.queues.get(threadId) ?? [];
      list.push(queuedMessage);
      this.queues.set(threadId, list);
      this.broadcastQueue(threadId);
      const decorated = this.decorateThread(thread);
      this.broadcast({ type: "thread.updated", thread: decorated });
      return { queued: true, queuedMessage, thread: decorated };
    }

    if (turnOpts?.forceSteer && isCurrentlyRunning) {
      await this.interruptThread(threadId);
    }

    this.interruptedThreads.delete(threadId);

    // If user switched Claude's model or permissionMode mid-thread, dispose active CLI process so it cleanly --resumes with the new flags
    const prevMode = this.sessionPermissionMode.get(threadId) ?? "default";
    const nextMode = turnOpts?.permissionMode ?? prevMode;
    if (
      thread.provider === "claude" &&
      this.sessions.has(threadId) &&
      ((turnOpts?.model && turnOpts.model !== thread.model) ||
        (turnOpts?.permissionMode && nextMode !== prevMode))
    ) {
      await this.sessions.get(threadId)?.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }
    if (turnOpts?.permissionMode) {
      this.sessionPermissionMode.set(threadId, turnOpts.permissionMode);
    }

    if (turnOpts?.model && turnOpts.model !== thread.model) {
      thread = this.db.updateThread(threadId, { model: turnOpts.model }) ?? thread;
    }

    const turnId = `turn_${crypto.randomUUID().slice(0, 8)}`;

    // Brand-new user turn clears any prior user-triggered Phone Stop Gate
    clearConsumerPhoneStopGate();
    this.keepAwake.acquire(turnId);

    // Capture non-destructive shadow-index git checkpoint before turn modifies workspace (<50ms)
    const beforeCp = await this.checkpoints
      .captureTurnBefore({ cwd: thread.cwd, threadId, turnId })
      .catch(() => null);

    // Persist & broadcast turn.started + running immediately BEFORE cold CLI boot
    // so new and existing threads display the user's prompt with zero startup lag.
    const startedEv = this.db.appendEvent(threadId, {
      type: "turn.started",
      turnId,
      prompt,
      ...(turnOpts?.attachments && turnOpts.attachments.length > 0
        ? { attachments: turnOpts.attachments }
        : {}),
      ...(beforeCp?.beforeSha ? { checkpointRef: beforeCp.beforeSha } : {}),
    });
    this.activeTurnIds.set(threadId, turnId);
    this.broadcast({ type: "thread.event", event: startedEv });
    const runningThread = this.db.updateThread(threadId, { status: "running", lastError: null });
    this.broadcastThread(runningThread);

    const activeThread = runningThread ?? thread;
    void this.dispatchSessionTurn(activeThread, turnId, prompt, turnOpts).catch((err) => {
      console.error("[pilot] dispatchSessionTurn error:", err);
    });

    return { queued: false, thread: this.decorateThread(activeThread) };
  }

  private async dispatchSessionTurn(
    thread: Thread,
    turnId: string,
    prompt: string,
    turnOpts?: {
      attachments?: PromptAttachment[];
      model?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionMode;
    },
  ): Promise<void> {
    let session: AgentSession;
    try {
      session = await this.ensureSession(thread, turnOpts);
    } catch (err) {
      this.activeTurnIds.delete(thread.id);
      this.keepAwake.release(turnId);
      const message = err instanceof Error ? err.message : String(err);
      const logEv = this.db.appendEvent(thread.id, {
        type: "system.log",
        level: "error",
        message,
      });
      this.broadcast({ type: "thread.event", event: logEv });
      const failedEv = this.db.appendEvent(thread.id, {
        type: "turn.failed",
        turnId,
        error: message,
      });
      this.broadcast({ type: "thread.event", event: failedEv });
      this.recordError(thread.id, message);
      return;
    }

    try {
      await session.sendPrompt(prompt, turnId, {
        model: turnOpts?.model ?? thread.model ?? undefined,
        effort: turnOpts?.effort,
        permissionMode: turnOpts?.permissionMode,
        attachments: turnOpts?.attachments,
      });
    } catch (err) {
      if (this.activeTurnIds.get(thread.id) === turnId) {
        this.activeTurnIds.delete(thread.id);
        this.keepAwake.release(turnId);
        void this.releaseConsumerPhoneIfOwnedByThread(thread.id);
        const message = err instanceof Error ? err.message : String(err);
        const failedEv = this.db.appendEvent(thread.id, {
          type: "turn.failed",
          turnId,
          error: message,
        });
        this.broadcast({ type: "thread.event", event: failedEv });
        this.recordError(thread.id, message);
      }
    }
  }

  async sendMessage(
    threadId: string,
    prompt: string,
    turnOpts?: {
      attachments?: PromptAttachment[];
      model?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionMode;
      forceSteer?: boolean;
    },
  ): Promise<{ queued: boolean; queuedMessage?: QueuedMessage; thread: Thread }> {
    return this.enqueueOrStartMessage(threadId, prompt, turnOpts);
  }

  removeQueuedMessage(
    threadId: string,
    msgId: string,
  ): { ok: boolean; removed: QueuedMessage | null; queue: QueuedMessage[] } {
    const list = this.queues.get(threadId) ?? [];
    const idx = list.findIndex((m) => m.id === msgId);
    if (idx === -1) {
      return { ok: false, removed: null, queue: [...list] };
    }
    const [removed] = list.splice(idx, 1);
    if (list.length === 0) {
      this.queues.delete(threadId);
    } else {
      this.queues.set(threadId, list);
    }
    this.broadcastQueue(threadId);
    const t = this.db.getThread(threadId);
    if (t) this.broadcastThread(t);
    return { ok: true, removed: removed ?? null, queue: [...list] };
  }

  async steerQueuedMessage(
    threadId: string,
    msgId: string,
  ): Promise<{ ok: boolean; steered: QueuedMessage | null; queue: QueuedMessage[]; thread: Thread | null }> {
    const res = this.removeQueuedMessage(threadId, msgId);
    if (!res.ok || !res.removed) {
      const t = this.db.getThread(threadId);
      return { ok: false, steered: null, queue: res.queue, thread: t ? this.decorateThread(t) : null };
    }
    const target = res.removed;
    await this.interruptThread(threadId);
    this.interruptedThreads.delete(threadId);
    clearConsumerPhoneStopGate();
    const started = await this.enqueueOrStartMessage(threadId, target.prompt, {
      attachments: target.attachments,
      model: target.model,
      effort: target.effort,
      permissionMode: target.permissionMode,
      forceSteer: true,
    });
    return {
      ok: true,
      steered: target,
      queue: this.getQueue(threadId),
      thread: started.thread,
    };
  }

  async interruptThread(threadId: string): Promise<void> {
    this.interruptedThreads.add(threadId);

    // Deny any pending approval cards for this thread so UI unblocks immediately
    const pendingApprovals = this.db.listPendingApprovals(threadId);
    for (const ap of pendingApprovals) {
      const resolved = this.db.updateApprovalStatus(ap.id, "denied");
      if (resolved) this.broadcast({ type: "approval.updated", approval: resolved });
    }

    // Hard-stop any in-flight Consumer Phone HID gesture & latch server-side Stop Gate in parallel
    // with cancelling/killing the Agent subprocess tree so Stop completes in <300ms.
    const session = this.sessions.get(threadId);
    await Promise.all([
      abortConsumerPhoneAgent().catch(() => {}),
      session ? session.interrupt().catch(() => {}) : Promise.resolve(),
    ]);
    if (session && session.isAlive && !session.isAlive()) {
      this.sessions.delete(threadId);
    }

    // Close BOTH in-memory active turn AND any orphaned unclosed turn/tool rows in SQLite
    // (critical if daemon restarted mid-turn before the user clicked Stop!)
    const unclosedDb = this.db.findUnclosedTurnState(threadId);
    const danglingTurnId = this.activeTurnIds.get(threadId) ?? unclosedDb.turnId;
    this.activeTurnIds.delete(threadId);
    if (danglingTurnId) {
      this.keepAwake.release(danglingTurnId);
    }

    for (const toolId of unclosedDb.unclosedToolIds) {
      const closedToolEv = this.db.appendEvent(threadId, {
        type: "tool.completed",
        turnId: danglingTurnId ?? "interrupted",
        toolId,
        ok: false,
        outputSummary: "已中止",
      });
      this.broadcast({ type: "thread.event", event: closedToolEv });
    }

    if (danglingTurnId) {
      const completedEv = this.db.appendEvent(threadId, {
        type: "turn.completed",
        turnId: danglingTurnId,
        summary: "已中止",
      });
      this.broadcast({ type: "thread.event", event: completedEv });
    }

    const updated = this.db.updateThread(threadId, { status: "idle", lastError: null });
    this.broadcastThread(updated);
    void this.releaseConsumerPhoneIfOwnedByThread(threadId);
  }

  /**
   * Check whether a Consumer Phone `agentOwner` tag (e.g. `disbot:thr_300ce88c`) corresponds
   * to a currently running turn in memory. Used to auto-heal stale locks when threads are idle.
   */
  hasActiveRunForPhoneOwner(owner: string | null | undefined): boolean {
    const clean = owner?.trim();
    if (!clean) return false;
    if (this.activeTurnIds.size === 0) return false;
    if (clean === "disbot-agent") return true;
    if (clean.startsWith("disbot:")) {
      for (const activeTid of this.activeTurnIds.keys()) {
        if (clean === `disbot:${activeTid}` || clean === `disbot:${activeTid.slice(0, 12)}`) {
          return true;
        }
      }
      return false;
    }
    return false;
  }

  private async releaseConsumerPhoneIfOwnedByThread(threadId: string): Promise<void> {
    try {
      const status = await getConsumerPhoneStatus(false);
      if (!status.bridgeRunning) return;
      const owner = status.agentOwner || status.pausedAgentOwner || null;
      const ownedByThread =
        owner === `disbot:${threadId}` ||
        owner === `disbot:${threadId.slice(0, 12)}` ||
        (owner === "disbot-agent" && this.activeTurnIds.size === 0);
      if (
        ownedByThread &&
        (status.controlOwner === "agent" || Boolean(status.agentOwner) || status.agentPausedByHuman)
      ) {
        await setConsumerPhoneTakeover("release", null);
      }
    } catch {
      // ignore if consumer bridge isn't running
    }
  }

  /**
   * Server-side global hard stop: interrupts EVERY active session in memory,
   * every running/waiting thread in DB, and every thread with an unclosed turn,
   * while latching the Consumer Phone Stop Gate and aborting any mid-gesture HID input.
   */
  async interruptAllActiveThreads(): Promise<string[]> {
    const targetIds = new Set<string>();
    for (const tid of this.sessions.keys()) {
      targetIds.add(tid);
    }
    for (const t of this.db.listThreads()) {
      if (
        t.status === "running" ||
        t.status === "waiting_approval" ||
        t.status === "waiting_human_surface"
      ) {
        targetIds.add(t.id);
      } else {
        const unclosed = this.db.findUnclosedTurnState(t.id);
        if (unclosed.turnId || unclosed.unclosedToolIds.length > 0) {
          targetIds.add(t.id);
        }
      }
    }

    await abortConsumerPhoneAgent().catch(() => {});
    await Promise.all(
      Array.from(targetIds).map((tid) => this.interruptThread(tid).catch(() => {})),
    );
    return Array.from(targetIds);
  }

  /**
   * PR-style Inline Comment feedback loop:
   * Packages all anchored file:line review comments into one sharp prompt and sends back to the agent.
   */
  async sendReviewFeedback(
    threadId: string,
    comments: InlineReviewComment[],
    generalNote?: string,
  ): Promise<void> {
    if (comments.length === 0 && !generalNote?.trim()) {
      throw new Error("No review comments provided.");
    }

    const sections: string[] = [
      "Please address the following inline code review feedback on the current working tree:",
    ];

    comments.forEach((c, idx) => {
      sections.push(
        `\n### ${idx + 1}. ${c.path}:${c.line} (${c.side})\n\`\`\`\n${c.codeContext}\n\`\`\`\nFeedback: ${c.comment}`,
      );
    });

    if (generalNote?.trim()) {
      sections.push(`\n### General note\n${generalNote.trim()}`);
    }

    sections.push("\nApply the requested fixes cleanly and summarize what changed.");
    await this.sendMessage(threadId, sections.join("\n"));
  }

  /**
   * Lossless Cross-Model Handoff:
   * Captures current authoritative git diff + recent conversation digest, switches provider/model,
   * and launches the target engine in the exact same worktree without dumping raw dirty history.
   */
  async handoffThread(threadId: string, req: HandoffThreadRequest): Promise<Thread> {
    const thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const existing = this.sessions.get(threadId);
    if (existing) {
      await existing.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }

    const diff = await computeWorkspaceDiff(thread.cwd);
    const events = this.db.listEvents(threadId, 120);
    const recentPrompts = events
      .filter((e) => e.event.type === "turn.started")
      .slice(-4)
      .map((e) => (e.event.type === "turn.started" ? `- ${e.event.prompt.slice(0, 240)}` : ""));

    const changedFiles = diff.files
      .map((f) => `- ${f.path} (+${f.additions}/-${f.deletions}, ${f.status})`)
      .join("\n");

    const updated = this.db.updateThread(threadId, {
      provider: req.targetProvider,
      model: req.targetModel ?? null,
      providerSessionId: null,
      status: "idle",
      lastError: null,
    })!;

    const logEv = this.db.appendEvent(threadId, {
      type: "system.log",
      level: "info",
      message: `Handed off thread from ${thread.provider} → ${req.targetProvider}${req.targetModel ? ` (${req.targetModel})` : ""}.`,
    });
    this.broadcast({ type: "thread.event", event: logEv });
    this.broadcast({ type: "thread.updated", thread: updated });

    const handoffPrompt = [
      `[Cross-Agent Handoff from ${thread.provider} to ${req.targetProvider}]`,
      `Workspace: ${thread.cwd}${thread.branch ? ` (branch: ${thread.branch})` : ""}`,
      recentPrompts.length > 0 ? `Recent goals:\n${recentPrompts.join("\n")}` : "",
      changedFiles
        ? `Current modified files in worktree:\n${changedFiles}`
        : "No uncommitted file changes yet.",
      req.instructions?.trim()
        ? `Your task now:\n${req.instructions.trim()}`
        : "Review the current changes in the worktree, verify correctness, and advise or fix any issues you find.",
    ]
      .filter(Boolean)
      .join("\n\n");

    void this.sendMessage(threadId, handoffPrompt).catch((err) => {
      this.recordError(threadId, err instanceof Error ? err.message : String(err));
    });

    return updated;
  }

  async resolveApproval(approvalId: string, decision: ApprovalDecision): Promise<void> {
    const pending = this.db.listPendingApprovals().find((a) => a.id === approvalId);
    if (!pending) return;

    const status = decision === "deny" ? "denied" : "approved";
    const updatedApproval = this.db.updateApprovalStatus(approvalId, status);
    if (updatedApproval) {
      this.broadcast({ type: "approval.updated", approval: updatedApproval });
    }

    if (pending.kind === "surface_handoff") {
      // Resume surface control back to agent
      const bindings = this.surfaces.listBindings(pending.threadId);
      for (const b of bindings) {
        if (b.controlOwner === "human") {
          await this.surfaces.performAction(b.bindingId, { type: "resume_agent" }).catch(() => {});
        }
      }
      const nextThread = this.db.updateThread(pending.threadId, { status: "running" });
      if (nextThread) this.broadcast({ type: "thread.updated", thread: nextThread });
      return;
    }

    const session = this.sessions.get(pending.threadId);
    if (session) {
      await session.resolveApproval(approvalId, decision);
    }

    const remaining = this.db.listPendingApprovals(pending.threadId);
    if (remaining.length === 0) {
      const nextThread = this.db.updateThread(pending.threadId, { status: "running" });
      if (nextThread) this.broadcast({ type: "thread.updated", thread: nextThread });
    }
  }

  onSurfaceHandoffRequested(binding: SurfaceBinding, reason: string): void {
    // Never stack duplicate surface handoff alerts for the same thread
    const existing = this.db
      .listPendingApprovals(binding.threadId)
      .find((a) => a.kind === "surface_handoff");
    if (existing) return;
    const approval = this.db.createApproval({
      id: `surf_handoff_${crypto.randomUUID().slice(0, 8)}`,
      threadId: binding.threadId,
      turnId: "surface",
      kind: "surface_handoff",
      title: `需要你接管 (${binding.title})`,
      detail: reason,
    });
    this.broadcast({ type: "approval.created", approval });
    const updated = this.db.updateThread(binding.threadId, { status: "waiting_human_surface" });
    if (updated) this.broadcast({ type: "thread.updated", thread: updated });
  }

  clearSurfaceHandoffs(threadId: string): void {
    const pending = this.db
      .listPendingApprovals(threadId)
      .filter((a) => a.kind === "surface_handoff");
    for (const ap of pending) {
      const updatedApproval = this.db.updateApprovalStatus(ap.id, "approved");
      if (updatedApproval) {
        this.broadcast({ type: "approval.updated", approval: updatedApproval });
      }
    }
    const thread = this.db.getThread(threadId);
    if (thread && thread.status === "waiting_human_surface") {
      const next = this.db.updateThread(threadId, { status: "idle" });
      if (next) this.broadcast({ type: "thread.updated", thread: next });
    }
  }

  async getDiff(threadId: string): Promise<WorkspaceDiff> {
    const thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const diff = await computeWorkspaceDiff(thread.cwd);
    this.broadcast({ type: "diff.updated", threadId, diff });
    return diff;
  }

  async commitThread(threadId: string, message: string): Promise<{ output: string; diff: WorkspaceDiff }> {
    const thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const output = await commitAllChanges(thread.cwd, message);
    const diff = await this.getDiff(threadId);
    return { output, diff };
  }

  async mergeWorktree(
    threadId: string,
    commitMessage: string,
    cleanup = true,
  ): Promise<{ summary: string; thread: Thread }> {
    const thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    if (!thread.isWorktree || !thread.branch || !thread.baseBranch) {
      throw new Error("Thread is not running in an isolated git worktree.");
    }

    // Stop active session before removing worktree directory
    const active = this.sessions.get(threadId);
    if (active) {
      await active.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }

    const res = await squashMergeWorktree({
      repoRoot: thread.repoRoot,
      worktreePath: thread.cwd,
      branch: thread.branch,
      baseBranch: thread.baseBranch,
      commitMessage,
      cleanup,
    });

    const updated = this.db.updateThread(threadId, {
      status: "archived",
      isWorktree: !cleanup,
      cwd: cleanup ? thread.repoRoot : thread.cwd,
    })!;
    this.broadcast({ type: "thread.updated", thread: updated });
    return { summary: res.summary, thread: updated };
  }

  async deleteThread(threadId: string, cleanupWorktree = true): Promise<void> {
    const thread = this.db.getThread(threadId);
    const activeTurnId = this.activeTurnIds.get(threadId);
    if (activeTurnId) {
      this.keepAwake.release(activeTurnId);
      this.activeTurnIds.delete(threadId);
    }
    this.queues.delete(threadId);
    this.interruptedThreads.delete(threadId);
    const active = this.sessions.get(threadId);
    if (active) {
      await active.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }
    for (const b of this.surfaces.listBindings(threadId)) {
      await this.surfaces.detach(b.bindingId).catch(() => {});
    }
    if (thread) {
      await this.checkpoints.deleteThreadCheckpoints(threadId, thread.cwd).catch(() => {});
    }
    if (thread && cleanupWorktree && thread.isWorktree) {
      await removeWorktree({
        repoRoot: thread.repoRoot,
        worktreePath: thread.cwd,
        branch: thread.branch,
        deleteBranch: true,
      }).catch(() => {});
    }
    this.db.deleteThread(threadId);
    this.broadcast({ type: "thread.deleted", threadId });
  }

  async disposeAll(): Promise<void> {
    this.keepAwake.releaseAll();
    for (const s of this.sessions.values()) {
      await s.dispose().catch(() => {});
    }
    this.sessions.clear();
  }

  async warmupThread(threadId: string): Promise<void> {
    if (this.sessions.has(threadId) || this.sessionBootInflight.has(threadId)) return;
    const thread = this.db.getThread(threadId);
    if (!thread) return;
    await this.ensureSession(thread).catch(() => {});
  }

  private async ensureSession(
    thread: Thread,
    turnOpts?: { effort?: EffortLevel; permissionMode?: PermissionMode },
  ): Promise<AgentSession> {
    const existing = this.sessions.get(thread.id);
    if (existing) {
      if (!existing.isAlive || existing.isAlive()) {
        return existing;
      }
      this.sessions.delete(thread.id);
    }

    const inflight = this.sessionBootInflight.get(thread.id);
    if (inflight) return inflight;

    const adapter = this.adapters.get(thread.provider);
    const customApi = this.db.getSetting<Record<string, { baseUrl?: string; apiKey?: string; model?: string }>>(
      "customApiByProvider",
      {},
    )[thread.provider];

    const bootPromise = adapter
      .startSession(
        {
          threadId: thread.id,
          provider: thread.provider,
          cwd: thread.cwd,
          model: thread.model ?? undefined,
          effort: turnOpts?.effort,
          permissionMode: turnOpts?.permissionMode ?? this.sessionPermissionMode.get(thread.id),
          resumeSessionId: thread.providerSessionId ?? undefined,
          customApi,
          surfaceMcpUrl: `${this.daemonBaseUrl}/mcp/${thread.id}`,
        },
        (event) => this.handleAgentEvent(thread.id, event),
      )
      .then((session) => {
        if (turnOpts?.permissionMode) {
          this.sessionPermissionMode.set(thread.id, turnOpts.permissionMode);
        }
        this.sessions.set(thread.id, session);
        return session;
      })
      .finally(() => {
        this.sessionBootInflight.delete(thread.id);
      });

    this.sessionBootInflight.set(thread.id, bootPromise);
    return bootPromise;
  }

  private handleAgentEvent(threadId: string, event: CanonicalEvent): void {
    if (event.type === "turn.completed") {
      this.activeTurnIds.delete(threadId);
      this.keepAwake.release(event.turnId);
      void this.completeTurnWithCheckpoint(threadId, event);
      return;
    }

    const stored = this.db.appendEvent(threadId, event);
    this.broadcast({ type: "thread.event", event: stored });

    if (event.type === "session.ready") {
      const t = this.db.updateThread(threadId, {
        providerSessionId: event.providerSessionId,
        model: event.model ?? undefined,
      });
      this.broadcastThread(t);
      return;
    }

    if (event.type === "approval.requested") {
      const approval = this.db.createApproval({
        id: event.approvalId,
        threadId,
        turnId: event.turnId,
        kind: event.kind,
        title: event.title,
        detail: event.detail,
      });
      this.broadcast({ type: "approval.created", approval });
      const t = this.db.updateThread(threadId, { status: "waiting_approval" });
      this.broadcastThread(t);
      return;
    }

    if (event.type === "turn.failed") {
      this.activeTurnIds.delete(threadId);
      this.keepAwake.release(event.turnId);
      void this.releaseConsumerPhoneIfOwnedByThread(threadId);
      const sess = this.sessions.get(threadId);
      if (sess && sess.isAlive && !sess.isAlive()) {
        this.sessions.delete(threadId);
      }
      this.recordError(threadId, event.error);
    }
  }

  private async completeTurnWithCheckpoint(
    threadId: string,
    event: Extract<CanonicalEvent, { type: "turn.completed" }>,
  ): Promise<void> {
    const thread = this.db.getThread(threadId);
    const afterCp = thread
      ? await this.checkpoints
          .captureTurnAfter({ cwd: thread.cwd, threadId, turnId: event.turnId })
          .catch(() => null)
      : null;

    const enriched: CanonicalEvent = {
      ...event,
      ...(afterCp?.afterSha ? { afterCheckpointRef: afterCp.afterSha } : {}),
      ...(typeof afterCp?.filesChanged === "number" ? { filesChanged: afterCp.filesChanged } : {}),
    };
    const stored = this.db.appendEvent(threadId, enriched);
    this.broadcast({ type: "thread.event", event: stored });

    await this.finalizeTurn(threadId, event.turnId, event.summary);
  }

  private async finalizeTurn(
    threadId: string,
    _turnId?: string,
    summary?: string,
  ): Promise<void> {
    const thread = this.db.getThread(threadId);
    if (!thread) return;
    const diff = await computeWorkspaceDiff(thread.cwd);
    this.broadcast({ type: "diff.updated", threadId, diff });
    const nextStatus = diff.files.length > 0 ? "ready_for_review" : "idle";
    const updated = this.db.updateThread(threadId, { status: nextStatus, lastError: null });
    this.broadcastThread(updated);
    void this.releaseConsumerPhoneIfOwnedByThread(threadId);

    const wasInterrupted =
      this.interruptedThreads.has(threadId) ||
      summary === "已中止" ||
      summary === "stopReason: cancelled";
    this.interruptedThreads.delete(threadId);

    // Auto-drain next FIFO queued message ONLY after a normal turn completion
    // (never auto-fire immediately after user clicked Hard Stop!)
    if (!wasInterrupted) {
      const queue = this.queues.get(threadId);
      if (queue && queue.length > 0) {
        const next = queue.shift()!;
        if (queue.length === 0) {
          this.queues.delete(threadId);
        }
        this.broadcastQueue(threadId);
        void this.enqueueOrStartMessage(threadId, next.prompt, {
          attachments: next.attachments,
          model: next.model,
          effort: next.effort,
          permissionMode: next.permissionMode,
          forceSteer: true,
        }).catch((err) => {
          this.recordError(threadId, err instanceof Error ? err.message : String(err));
        });
      }
    }
  }

  private recordError(threadId: string, message: string): void {
    const updated = this.db.updateThread(threadId, { status: "error", lastError: message });
    this.broadcastThread(updated);
  }
}
