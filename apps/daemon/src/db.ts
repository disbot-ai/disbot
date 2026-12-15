import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type {
  ApprovalRequest,
  AttentionBucket,
  CanonicalEvent,
  ProviderId,
  StoredEvent,
  SurfaceBinding,
  Thread,
  ThreadStatus,
} from "@pilot/contracts";

export function computeAttentionBucket(status: ThreadStatus): AttentionBucket {
  switch (status) {
    case "waiting_approval":
    case "waiting_human_surface":
    case "error":
      return "needs_attention";
    case "ready_for_review":
      return "ready_for_review";
    case "running":
      return "running";
    case "archived":
      return "archived";
    case "idle":
    default:
      return "idle";
  }
}

export class PilotDb {
  private db: DatabaseSync;
  private stmtInsertEvent!: ReturnType<DatabaseSync["prepare"]>;
  private stmtUpdateEventPayload!: ReturnType<DatabaseSync["prepare"]>;
  private stmtTouchThread!: ReturnType<DatabaseSync["prepare"]>;
  private lastDeltaRowByThread = new Map<
    string,
    {
      seq: number;
      type: "message.delta" | "thinking.delta";
      turnId: string;
      itemId: string;
      text: string;
    }
  >();

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
    this.stmtInsertEvent = this.db.prepare(
      `INSERT INTO events (thread_id, ts, payload) VALUES (?, ?, ?)`,
    );
    this.stmtUpdateEventPayload = this.db.prepare(
      `UPDATE events SET ts = ?, payload = ? WHERE seq = ?`,
    );
    this.stmtTouchThread = this.db.prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'project',
        title TEXT NOT NULL,
        task_group TEXT,
        provider TEXT NOT NULL,
        model TEXT,
        provider_session_id TEXT,
        repo_root TEXT NOT NULL,
        cwd TEXT NOT NULL,
        branch TEXT,
        base_branch TEXT,
        is_worktree INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        payload TEXT NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_events_thread_seq ON events(thread_id, seq);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);

      CREATE TABLE IF NOT EXISTS surface_bindings (
        binding_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        adapter_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT 'local',
        render_mode TEXT NOT NULL DEFAULT 'canvas',
        host_label TEXT NOT NULL DEFAULT 'This Mac',
        target_id TEXT NOT NULL,
        title TEXT NOT NULL,
        orientation TEXT NOT NULL DEFAULT 'landscape',
        policy TEXT NOT NULL DEFAULT 'approve_actions',
        control_owner TEXT NOT NULL DEFAULT 'idle',
        handoff_reason TEXT,
        current_url TEXT,
        streaming INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Safe online migrations for existing local databases
    const cols = this.db.prepare(`PRAGMA table_info(threads)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "task_group")) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN task_group TEXT;`);
    }
    if (!cols.some((c) => c.name === "kind")) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'project';`);
    }
  }

  close(): void {
    this.db.close();
  }

  createThread(input: {
    id: string;
    kind?: "project" | "personal";
    title: string;
    taskGroup?: string | null;
    provider: ProviderId;
    model?: string | null;
    repoRoot: string;
    cwd: string;
    branch?: string | null;
    baseBranch?: string | null;
    isWorktree: boolean;
  }): Thread {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO threads (id, kind, title, task_group, provider, model, repo_root, cwd, branch, base_branch, is_worktree, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)`,
      )
      .run(
        input.id,
        input.kind ?? "project",
        input.title,
        input.taskGroup ?? null,
        input.provider,
        input.model ?? null,
        input.repoRoot,
        input.cwd,
        input.branch ?? null,
        input.baseBranch ?? null,
        input.isWorktree ? 1 : 0,
        now,
        now,
      );
    return this.getThread(input.id)!;
  }

  getThread(id: string): Thread | null {
    const row = this.db
      .prepare(`SELECT * FROM threads WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapThreadRow(row);
  }

  listThreads(): Thread[] {
    const rows = this.db
      .prepare(`SELECT * FROM threads ORDER BY updated_at DESC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapThreadRow(r));
  }

  updateThread(
    id: string,
    patch: Partial<{
      title: string;
      taskGroup: string | null;
      provider: ProviderId;
      model: string | null;
      providerSessionId: string | null;
      status: ThreadStatus;
      lastError: string | null;
      branch: string | null;
      isWorktree: boolean;
      cwd: string;
    }>,
  ): Thread | null {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.title !== undefined) {
      sets.push("title = ?");
      values.push(patch.title);
    }
    if (patch.taskGroup !== undefined) {
      sets.push("task_group = ?");
      values.push(patch.taskGroup);
    }
    if (patch.provider !== undefined) {
      sets.push("provider = ?");
      values.push(patch.provider);
    }
    if (patch.model !== undefined) {
      sets.push("model = ?");
      values.push(patch.model);
    }
    if (patch.providerSessionId !== undefined) {
      sets.push("provider_session_id = ?");
      values.push(patch.providerSessionId);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      values.push(patch.status);
    }
    if (patch.lastError !== undefined) {
      sets.push("last_error = ?");
      values.push(patch.lastError);
    }
    if (patch.branch !== undefined) {
      sets.push("branch = ?");
      values.push(patch.branch);
    }
    if (patch.isWorktree !== undefined) {
      sets.push("is_worktree = ?");
      values.push(patch.isWorktree ? 1 : 0);
    }
    if (patch.cwd !== undefined) {
      sets.push("cwd = ?");
      values.push(patch.cwd);
    }
    sets.push("updated_at = ?");
    values.push(Date.now());
    values.push(id);
    this.db.prepare(`UPDATE threads SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    return this.getThread(id);
  }

  deleteThread(id: string): void {
    this.lastDeltaRowByThread.delete(id);
    this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(id);
  }

  appendEvent(threadId: string, event: CanonicalEvent): StoredEvent {
    const ts = Date.now();

    // Coalesce consecutive text/thinking deltas for the same (turnId, itemId) into one DB row
    // so long streaming turns stay O(1) in SQLite and never overflow listEvents(limit).
    // Note: returned StoredEvent carries only the incremental delta for low-latency WS broadcast!
    if (event.type === "message.delta" || event.type === "thinking.delta") {
      const prev = this.lastDeltaRowByThread.get(threadId);
      if (
        prev &&
        prev.type === event.type &&
        prev.turnId === event.turnId &&
        prev.itemId === event.itemId
      ) {
        prev.text += event.text;
        const mergedEvent: CanonicalEvent = { ...event, text: prev.text };
        this.stmtUpdateEventPayload.run(ts, JSON.stringify(mergedEvent), prev.seq);
        return {
          seq: prev.seq,
          threadId,
          ts,
          event: mergedEvent,
        };
      }
      const res = this.stmtInsertEvent.run(threadId, ts, JSON.stringify(event));
      const seq = Number(res.lastInsertRowid);
      this.lastDeltaRowByThread.set(threadId, {
        seq,
        type: event.type,
        turnId: event.turnId,
        itemId: event.itemId,
        text: event.text,
      });
      this.stmtTouchThread.run(ts, threadId);
      return { seq, threadId, ts, event };
    }

    this.lastDeltaRowByThread.delete(threadId);
    const res = this.stmtInsertEvent.run(threadId, ts, JSON.stringify(event));
    this.stmtTouchThread.run(ts, threadId);
    return {
      seq: Number(res.lastInsertRowid),
      threadId,
      ts,
      event,
    };
  }

  listEvents(threadId: string, limit = 500): StoredEvent[] {
    const rows = this.db
      .prepare(
        `SELECT seq, thread_id, ts, payload FROM (
           SELECT seq, thread_id, ts, payload FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`,
      )
      .all(threadId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      seq: Number(r.seq),
      threadId: String(r.thread_id),
      ts: Number(r.ts),
      event: JSON.parse(String(r.payload)) as CanonicalEvent,
    }));
  }

  createApproval(input: {
    id: string;
    threadId: string;
    turnId: string;
    kind: ApprovalRequest["kind"];
    title: string;
    detail: string;
  }): ApprovalRequest {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO approvals (id, thread_id, turn_id, kind, title, detail, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(input.id, input.threadId, input.turnId, input.kind, input.title, input.detail, now);
    return {
      ...input,
      status: "pending",
      createdAt: now,
    };
  }

  updateApprovalStatus(id: string, status: "approved" | "denied"): ApprovalRequest | null {
    this.db.prepare(`UPDATE approvals SET status = ? WHERE id = ?`).run(status, id);
    const row = this.db
      .prepare(`SELECT * FROM approvals WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapApprovalRow(row) : null;
  }

  listPendingApprovals(threadId?: string): ApprovalRequest[] {
    const rows = threadId
      ? (this.db
          .prepare(`SELECT * FROM approvals WHERE status = 'pending' AND thread_id = ? ORDER BY created_at ASC`)
          .all(threadId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at ASC`)
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapApprovalRow(r));
  }

  /** Find any unclosed turn.started and unclosed tool.started in a thread's event log */
  findUnclosedTurnState(threadId: string): { turnId: string | null; unclosedToolIds: string[] } {
    const events = this.listEvents(threadId, 300);
    let openTurnId: string | null = null;
    const openTools = new Map<string, string>(); // toolId -> turnId
    for (const stored of events) {
      const ev = stored.event;
      if (ev.type === "turn.started") {
        openTurnId = ev.turnId;
        openTools.clear();
      } else if (ev.type === "turn.completed" || ev.type === "turn.failed") {
        if (!openTurnId || ev.turnId === openTurnId) {
          openTurnId = null;
          openTools.clear();
        }
      } else if (ev.type === "tool.started") {
        if (ev.toolId) openTools.set(ev.toolId, ev.turnId);
      } else if (ev.type === "tool.completed") {
        if (ev.toolId) openTools.delete(ev.toolId);
      }
    }
    return {
      turnId: openTurnId,
      unclosedToolIds: Array.from(openTools.keys()),
    };
  }

  /** Clear orphaned approvals, live statuses, and unclosed turn/tool logs left behind on boot */
  resetOrphanedRunState(): void {
    this.db.prepare(`UPDATE approvals SET status = 'denied' WHERE status = 'pending'`).run();
    this.db
      .prepare(
        `UPDATE threads SET status = 'idle' WHERE status IN ('running', 'waiting_approval', 'waiting_human_surface')`,
      )
      .run();
    const threads = this.listThreads();
    for (const t of threads) {
      const unclosed = this.findUnclosedTurnState(t.id);
      if (unclosed.turnId || unclosed.unclosedToolIds.length > 0) {
        const turnId = unclosed.turnId ?? "interrupted";
        for (const toolId of unclosed.unclosedToolIds) {
          this.appendEvent(t.id, {
            type: "tool.completed",
            turnId,
            toolId,
            ok: false,
            outputSummary: "已中止（服务重启）",
          });
        }
        if (unclosed.turnId) {
          this.appendEvent(t.id, {
            type: "turn.completed",
            turnId: unclosed.turnId,
            summary: "已中止（服务重启）",
          });
        }
      }
    }
  }

  upsertSurfaceBinding(binding: SurfaceBinding): void {
    this.db
      .prepare(
        `INSERT INTO surface_bindings (
           binding_id, thread_id, adapter_id, kind, location, render_mode, host_label,
           target_id, title, orientation, policy, control_owner, handoff_reason,
           current_url, streaming, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(binding_id) DO UPDATE SET
           location = excluded.location,
           render_mode = excluded.render_mode,
           host_label = excluded.host_label,
           target_id = excluded.target_id,
           title = excluded.title,
           orientation = excluded.orientation,
           policy = excluded.policy,
           control_owner = excluded.control_owner,
           handoff_reason = excluded.handoff_reason,
           current_url = excluded.current_url,
           streaming = excluded.streaming,
           updated_at = excluded.updated_at`,
      )
      .run(
        binding.bindingId,
        binding.threadId,
        binding.adapterId,
        binding.kind,
        binding.location,
        binding.renderMode,
        binding.hostLabel,
        binding.targetId,
        binding.title,
        binding.orientation,
        binding.policy,
        binding.controlOwner,
        binding.handoffReason ?? null,
        binding.currentUrl ?? null,
        binding.streaming ? 1 : 0,
        binding.updatedAt,
      );
  }

  deleteSurfaceBinding(bindingId: string): void {
    this.db.prepare(`DELETE FROM surface_bindings WHERE binding_id = ?`).run(bindingId);
  }

  listSurfaceBindings(threadId?: string): SurfaceBinding[] {
    const rows = threadId
      ? (this.db
          .prepare(`SELECT * FROM surface_bindings WHERE thread_id = ? ORDER BY updated_at DESC`)
          .all(threadId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM surface_bindings ORDER BY updated_at DESC`)
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapSurfaceRow(r));
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare(`SELECT value FROM kv_settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO kv_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, JSON.stringify(value));
  }

  private mapThreadRow(r: Record<string, unknown>): Thread {
    const status = String(r.status) as ThreadStatus;
    const id = String(r.id);
    return {
      id,
      kind: (r.kind ? String(r.kind) : "project") as Thread["kind"],
      title: String(r.title),
      taskGroup: r.task_group ? String(r.task_group) : null,
      provider: String(r.provider) as ProviderId,
      model: r.model ? String(r.model) : null,
      providerSessionId: r.provider_session_id ? String(r.provider_session_id) : null,
      repoRoot: String(r.repo_root),
      cwd: String(r.cwd),
      branch: r.branch ? String(r.branch) : null,
      baseBranch: r.base_branch ? String(r.base_branch) : null,
      isWorktree: Boolean(r.is_worktree),
      status,
      attentionBucket: computeAttentionBucket(status),
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      surfaces: this.listSurfaceBindings(id),
    };
  }

  private mapApprovalRow(r: Record<string, unknown>): ApprovalRequest {
    return {
      id: String(r.id),
      threadId: String(r.thread_id),
      turnId: String(r.turn_id),
      kind: String(r.kind) as ApprovalRequest["kind"],
      title: String(r.title),
      detail: String(r.detail),
      status: String(r.status) as ApprovalRequest["status"],
      createdAt: Number(r.created_at),
    };
  }

  private mapSurfaceRow(r: Record<string, unknown>): SurfaceBinding {
    return {
      bindingId: String(r.binding_id),
      threadId: String(r.thread_id),
      adapterId: String(r.adapter_id),
      kind: String(r.kind) as SurfaceBinding["kind"],
      location: String(r.location) as SurfaceBinding["location"],
      renderMode: String(r.render_mode) as SurfaceBinding["renderMode"],
      hostLabel: String(r.host_label),
      targetId: String(r.target_id),
      title: String(r.title),
      orientation: String(r.orientation) as SurfaceBinding["orientation"],
      policy: String(r.policy) as SurfaceBinding["policy"],
      controlOwner: String(r.control_owner) as SurfaceBinding["controlOwner"],
      handoffReason: r.handoff_reason ? String(r.handoff_reason) : undefined,
      currentUrl: r.current_url ? String(r.current_url) : undefined,
      streaming: Boolean(r.streaming),
      updatedAt: Number(r.updated_at),
    };
  }
}
