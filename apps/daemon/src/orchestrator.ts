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
  SurfaceBinding,
  Thread,
  WorkspaceDiff,
  WsServerMessage,
} from "@pilot/contracts";
import type { AgentSession } from "./adapters/base.js";
import type { AdapterRegistry } from "./adapters/registry.js";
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
import type { SurfaceRegistry } from "./surfaces/registry.js";

export class PilotOrchestrator {
  private sessions = new Map<string, AgentSession>();

  constructor(
    private db: PilotDb,
    private adapters: AdapterRegistry,
    private surfaces: SurfaceRegistry,
    private daemonBaseUrl: string,
    private broadcast: (msg: WsServerMessage) => void,
  ) {}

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

    this.broadcast({ type: "thread.updated", thread });

    if (req.initialPrompt?.trim()) {
      // Fire asynchronously so HTTP response returns immediately while streaming begins over WS
      void this.sendMessage(thread.id, req.initialPrompt.trim(), {
        model: req.model,
        effort: req.effort,
        permissionMode: req.permissionMode,
      }).catch((err) => {
        this.recordError(thread.id, err instanceof Error ? err.message : String(err));
      });
    }

    return thread;
  }

  async sendMessage(
    threadId: string,
    prompt: string,
    turnOpts?: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode },
  ): Promise<void> {
    let thread = this.db.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    // If user switched Claude's model mid-thread, dispose active CLI process so it cleanly --resumes with the new model
    if (
      turnOpts?.model &&
      turnOpts.model !== thread.model &&
      thread.provider === "claude" &&
      this.sessions.has(threadId)
    ) {
      await this.sessions.get(threadId)?.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }

    if (turnOpts?.model && turnOpts.model !== thread.model) {
      thread = this.db.updateThread(threadId, { model: turnOpts.model }) ?? thread;
    }

    const turnId = `turn_${crypto.randomUUID().slice(0, 8)}`;

    // Persist & broadcast turn.started + running immediately BEFORE cold CLI boot
    // so new and existing threads display the user's prompt with zero startup lag.
    const startedEv = this.db.appendEvent(threadId, {
      type: "turn.started",
      turnId,
      prompt,
    });
    this.broadcast({ type: "thread.event", event: startedEv });
    const runningThread = this.db.updateThread(threadId, { status: "running", lastError: null });
    if (runningThread) this.broadcast({ type: "thread.updated", thread: runningThread });

    let session: AgentSession;
    try {
      session = await this.ensureSession(thread, turnOpts);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const logEv = this.db.appendEvent(threadId, {
        type: "system.log",
        level: "error",
        message,
      });
      this.broadcast({ type: "thread.event", event: logEv });
      this.recordError(threadId, message);
      throw err;
    }

    await session.sendPrompt(prompt, turnId, {
      model: turnOpts?.model ?? thread.model ?? undefined,
      effort: turnOpts?.effort,
    });
  }

  async interruptThread(threadId: string): Promise<void> {
    const session = this.sessions.get(threadId);
    if (session) {
      await session.interrupt().catch(() => {});
    }
    const updated = this.db.updateThread(threadId, { status: "idle" });
    if (updated) this.broadcast({ type: "thread.updated", thread: updated });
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
    const active = this.sessions.get(threadId);
    if (active) {
      await active.dispose().catch(() => {});
      this.sessions.delete(threadId);
    }
    for (const b of this.surfaces.listBindings(threadId)) {
      await this.surfaces.detach(b.bindingId).catch(() => {});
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
    for (const s of this.sessions.values()) {
      await s.dispose().catch(() => {});
    }
    this.sessions.clear();
  }

  private async ensureSession(
    thread: Thread,
    turnOpts?: { effort?: EffortLevel; permissionMode?: PermissionMode },
  ): Promise<AgentSession> {
    const existing = this.sessions.get(thread.id);
    if (existing) return existing;

    const adapter = this.adapters.get(thread.provider);
    const customApi = this.db.getSetting<Record<string, { baseUrl?: string; apiKey?: string; model?: string }>>(
      "customApiByProvider",
      {},
    )[thread.provider];

    const session = await adapter.startSession(
      {
        threadId: thread.id,
        provider: thread.provider,
        cwd: thread.cwd,
        model: thread.model ?? undefined,
        effort: turnOpts?.effort,
        permissionMode: turnOpts?.permissionMode,
        resumeSessionId: thread.providerSessionId ?? undefined,
        customApi,
        surfaceMcpUrl: `${this.daemonBaseUrl}/mcp/${thread.id}`,
      },
      (event) => this.handleAgentEvent(thread.id, event),
    );

    this.sessions.set(thread.id, session);
    return session;
  }

  private handleAgentEvent(threadId: string, event: CanonicalEvent): void {
    const stored = this.db.appendEvent(threadId, event);
    this.broadcast({ type: "thread.event", event: stored });

    if (event.type === "session.ready") {
      const t = this.db.updateThread(threadId, {
        providerSessionId: event.providerSessionId,
        model: event.model ?? undefined,
      });
      if (t) this.broadcast({ type: "thread.updated", thread: t });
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
      if (t) this.broadcast({ type: "thread.updated", thread: t });
      return;
    }

    if (event.type === "turn.completed") {
      void this.finalizeTurn(threadId);
      return;
    }

    if (event.type === "turn.failed") {
      this.recordError(threadId, event.error);
    }
  }

  private async finalizeTurn(threadId: string): Promise<void> {
    const thread = this.db.getThread(threadId);
    if (!thread) return;
    const diff = await computeWorkspaceDiff(thread.cwd);
    this.broadcast({ type: "diff.updated", threadId, diff });
    const nextStatus = diff.files.length > 0 ? "ready_for_review" : "idle";
    const updated = this.db.updateThread(threadId, { status: nextStatus, lastError: null });
    if (updated) this.broadcast({ type: "thread.updated", thread: updated });
  }

  private recordError(threadId: string, message: string): void {
    const updated = this.db.updateThread(threadId, { status: "error", lastError: message });
    if (updated) this.broadcast({ type: "thread.updated", thread: updated });
  }
}
