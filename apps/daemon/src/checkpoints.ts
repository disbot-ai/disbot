import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { TurnCheckpoint } from "@pilot/contracts";

const execFileAsync = promisify(execFile);

export interface CheckpointSnapshotResult {
  sha: string;
  refName: string;
  durationMs: number;
}

export interface CheckpointDiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface RestoreCheckpointResult {
  ok: boolean;
  threadId: string;
  turnId: string;
  mode: "before" | "after";
  restoredSha: string;
  backupRef: string | null;
  removedFiles: string[];
  restoredFiles: number;
}

export interface CheckpointManagerOptions {
  /** Directory where per-thread checkpoint JSON metadata is stored (default `~/.pilot/checkpoints`). */
  storageDir?: string;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 96) : "default";
}

function buildCheckpointRef(threadId: string, turnId: string, phase: "before" | "after"): string {
  return `refs/pilot-checkpoints/${sanitizeSegment(threadId)}/${sanitizeSegment(turnId)}-${phase}`;
}

function buildBackupRef(threadId: string): string {
  const ts = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  return `refs/pilot-checkpoints/${sanitizeSegment(threadId)}/pre-restore-${ts}`;
}

async function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string | undefined>,
): Promise<{ stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    ...extraEnv,
  };
  return execFileAsync("git", args, {
    cwd,
    maxBuffer: 32 * 1024 * 1024,
    env,
  });
}

function removeEmptyParentDirs(filePath: string, stopAtDir: string): void {
  const stopResolved = path.resolve(stopAtDir);
  let cur = path.dirname(path.resolve(filePath));
  while (cur.startsWith(stopResolved) && cur !== stopResolved) {
    try {
      const entries = fs.readdirSync(cur);
      if (entries.length > 0) break;
      fs.rmdirSync(cur);
      cur = path.dirname(cur);
    } catch {
      break;
    }
  }
}

/**
 * Non-destructive per-turn Git checkpoint manager modeled on T3 Code's shadow-index snapshots.
 *
 * Uses a temporary `GIT_INDEX_FILE` copy so snapshots capture tracked + untracked working-tree
 * state (respecting `.gitignore`) without ever mutating the user's real `.git/index` or staged
 * changes. Works seamlessly in both standard repositories and linked `git worktree` checkouts.
 */
export class CheckpointManager {
  private readonly storageDir: string;

  constructor(options: CheckpointManagerOptions = {}) {
    this.storageDir =
      options.storageDir ?? path.join(os.homedir(), ".pilot", "checkpoints");
  }

  private getThreadStorePath(threadId: string): string {
    return path.join(this.storageDir, `${sanitizeSegment(threadId)}.json`);
  }

  private readThreadCheckpoints(threadId: string): TurnCheckpoint[] {
    const filePath = this.getThreadStorePath(threadId);
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as TurnCheckpoint[]) : [];
    } catch {
      return [];
    }
  }

  private writeThreadCheckpoints(threadId: string, checkpoints: TurnCheckpoint[]): void {
    fs.mkdirSync(this.storageDir, { recursive: true });
    const filePath = this.getThreadStorePath(threadId);
    const tmpPath = `${filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(checkpoints, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  private upsertCheckpoint(threadId: string, record: TurnCheckpoint): void {
    const list = this.readThreadCheckpoints(threadId);
    const idx = list.findIndex((item) => item.turnId === record.turnId);
    if (idx >= 0) {
      list[idx] = record;
    } else {
      list.push(record);
    }
    this.writeThreadCheckpoints(threadId, list);
  }

  /**
   * Returns the git top-level directory for `cwd`, or `null` if `cwd` is not inside a git work tree.
   */
  public async resolveRepoRoot(cwd: string): Promise<string | null> {
    if (!cwd || !fs.existsSync(cwd)) return null;
    try {
      const { stdout } = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
      const root = stdout.trim();
      return root.length > 0 ? root : null;
    } catch {
      return null;
    }
  }

  public async isGitRepository(cwd: string): Promise<boolean> {
    return (await this.resolveRepoRoot(cwd)) !== null;
  }

  /**
   * Captures a full working-tree snapshot (tracked + untracked, respecting `.gitignore`) using an
   * isolated shadow index copy so the user's real `.git/index` is never modified.
   *
   * Returns `null` gracefully if `cwd` is not a git repository.
   */
  public async captureTreeSnapshot(
    cwd: string,
    refName: string,
  ): Promise<CheckpointSnapshotResult | null> {
    const startedAt = performance.now();
    if (!cwd || !fs.existsSync(cwd)) return null;

    // Single git call resolves repoRoot + real index path (handles worktrees) + optional HEAD
    let repoRoot: string;
    let realIndexPath: string | null = null;
    let headSha: string | null = null;
    try {
      const { stdout } = await runGit(cwd, [
        "rev-parse",
        "--show-toplevel",
        "--git-path",
        "index",
      ]);
      const lines = stdout.trim().split("\n");
      repoRoot = (lines[0] ?? "").trim();
      if (!repoRoot) return null;
      const rawIdx = (lines[1] ?? "").trim();
      if (rawIdx) {
        realIndexPath = path.isAbsolute(rawIdx) ? rawIdx : path.resolve(cwd, rawIdx);
      }
    } catch {
      return null;
    }

    const tmpIndex = path.join(os.tmpdir(), `pilot-idx-${crypto.randomUUID()}`);
    try {
      if (realIndexPath && fs.existsSync(realIndexPath)) {
        fs.copyFileSync(realIndexPath, tmpIndex);
      }

      const shadowEnv = {
        GIT_INDEX_FILE: tmpIndex,
        GIT_AUTHOR_NAME: "Disbot Checkpoint",
        GIT_AUTHOR_EMAIL: "checkpoint@disbot.local",
        GIT_COMMITTER_NAME: "Disbot Checkpoint",
        GIT_COMMITTER_EMAIL: "checkpoint@disbot.local",
      };

      // Run git add -A + optional HEAD lookup concurrently
      const [, headResult] = await Promise.all([
        runGit(repoRoot, ["add", "-A"], shadowEnv),
        runGit(repoRoot, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => null),
      ]);
      if (headResult?.stdout) {
        const trimmed = headResult.stdout.trim();
        if (trimmed) headSha = trimmed;
      }

      const { stdout: treeOut } = await runGit(repoRoot, ["write-tree"], shadowEnv);
      const treeSha = treeOut.trim();
      if (!treeSha) return null;

      const commitArgs = ["commit-tree", treeSha];
      if (headSha) {
        commitArgs.push("-p", headSha);
      }
      commitArgs.push("-m", `Disbot checkpoint (${refName})`);

      const { stdout: commitOut } = await runGit(repoRoot, commitArgs, shadowEnv);
      const commitSha = commitOut.trim();
      if (!commitSha) return null;

      await runGit(repoRoot, ["update-ref", refName, commitSha]);

      return {
        sha: commitSha,
        refName,
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      };
    } catch {
      return null;
    } finally {
      for (const candidate of [tmpIndex, `${tmpIndex}.lock`]) {
        try {
          if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  /**
   * Captures the pre-turn checkpoint for `(threadId, turnId)` and persists its metadata.
   */
  public async captureTurnBefore(opts: {
    cwd: string;
    threadId: string;
    turnId: string;
  }): Promise<TurnCheckpoint | null> {
    const refName = buildCheckpointRef(opts.threadId, opts.turnId, "before");
    const snap = await this.captureTreeSnapshot(opts.cwd, refName);
    if (!snap) return null;

    const record: TurnCheckpoint = {
      turnId: opts.turnId,
      threadId: opts.threadId,
      beforeSha: snap.sha,
      afterSha: null,
      filesChanged: 0,
      additions: 0,
      deletions: 0,
      createdAt: Date.now(),
    };
    this.upsertCheckpoint(opts.threadId, record);
    return record;
  }

  /**
   * Captures the post-turn checkpoint for `(threadId, turnId)`, computes diff numstat against
   * `beforeSha`, and persists the updated metadata.
   */
  public async captureTurnAfter(opts: {
    cwd: string;
    threadId: string;
    turnId: string;
  }): Promise<TurnCheckpoint | null> {
    const refName = buildCheckpointRef(opts.threadId, opts.turnId, "after");
    const snap = await this.captureTreeSnapshot(opts.cwd, refName);
    if (!snap) return null;

    const existing = this.getCheckpoint(opts.threadId, opts.turnId);
    const beforeSha = existing?.beforeSha ?? snap.sha;
    const stats = await this.computeStats(opts.cwd, beforeSha, snap.sha);

    const record: TurnCheckpoint = {
      turnId: opts.turnId,
      threadId: opts.threadId,
      beforeSha,
      afterSha: snap.sha,
      filesChanged: stats.filesChanged,
      additions: stats.additions,
      deletions: stats.deletions,
      createdAt: existing?.createdAt ?? Date.now(),
    };
    this.upsertCheckpoint(opts.threadId, record);
    return record;
  }

  /**
   * Computes `{ filesChanged, additions, deletions }` between two snapshot commit/tree SHAs.
   */
  public async computeStats(
    cwd: string,
    beforeSha: string,
    afterSha: string,
  ): Promise<CheckpointDiffStats> {
    if (!beforeSha || !afterSha || beforeSha === afterSha) {
      return { filesChanged: 0, additions: 0, deletions: 0 };
    }
    const repoRoot = await this.resolveRepoRoot(cwd);
    if (!repoRoot) return { filesChanged: 0, additions: 0, deletions: 0 };

    try {
      const { stdout } = await runGit(repoRoot, ["diff", "--numstat", beforeSha, afterSha]);
      let filesChanged = 0;
      let additions = 0;
      let deletions = 0;

      for (const line of stdout.split("\n")) {
        if (!line.trim()) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        filesChanged += 1;
        const add = Number.parseInt(parts[0] ?? "0", 10);
        const del = Number.parseInt(parts[1] ?? "0", 10);
        if (Number.isFinite(add)) additions += add;
        if (Number.isFinite(del)) deletions += del;
      }

      return { filesChanged, additions, deletions };
    } catch {
      return { filesChanged: 0, additions: 0, deletions: 0 };
    }
  }

  public listCheckpoints(threadId: string): TurnCheckpoint[] {
    return this.readThreadCheckpoints(threadId);
  }

  public getCheckpoint(threadId: string, turnId: string): TurnCheckpoint | null {
    return this.readThreadCheckpoints(threadId).find((item) => item.turnId === turnId) ?? null;
  }

  /**
   * Restores the working tree in `cwd` to match the recorded `"before"` (default) or `"after"`
   * snapshot for `(threadId, turnId)`:
   *   1. Auto-saves a safety backup ref `refs/pilot-checkpoints/<threadId>/pre-restore-<ts>` first.
   *   2. Restores all files from `<targetSha>` using an isolated temporary shadow index so the
   *      user's real `.git/index` stays healthy.
   *   3. Cleanly removes files newly created after `<targetSha>` (both tracked & untracked) by
   *      diffing `<targetSha>` against the pre-restore snapshot.
   */
  public async restoreCheckpoint(
    cwd: string,
    threadId: string,
    turnId: string,
    mode: "before" | "after" = "before",
  ): Promise<RestoreCheckpointResult> {
    const repoRoot = await this.resolveRepoRoot(cwd);
    if (!repoRoot) {
      throw new Error(`Directory is not a git repository: ${cwd}`);
    }

    const record = this.getCheckpoint(threadId, turnId);
    let targetSha = mode === "after" ? record?.afterSha ?? null : record?.beforeSha ?? null;

    if (!targetSha) {
      const refName = buildCheckpointRef(threadId, turnId, mode);
      try {
        const { stdout } = await runGit(repoRoot, ["rev-parse", "--verify", "-q", refName]);
        targetSha = stdout.trim() || null;
      } catch {
        targetSha = null;
      }
    }

    if (!targetSha) {
      throw new Error(`Checkpoint not found for thread=${threadId} turn=${turnId} mode=${mode}`);
    }

    // 1. Always capture a pre-restore safety backup snapshot of current working tree first
    const backupRefName = buildBackupRef(threadId);
    const backupSnap = await this.captureTreeSnapshot(repoRoot, backupRefName);

    // 2. Find files created AFTER targetSha (present in current snapshot, absent in targetSha)
    const filesToRemove: string[] = [];
    if (backupSnap?.sha && backupSnap.sha !== targetSha) {
      const { stdout } = await runGit(repoRoot, [
        "diff",
        "--name-status",
        "--no-renames",
        "-z",
        targetSha,
        backupSnap.sha,
      ]);
      const tokens = stdout.split("\0");
      for (let i = 0; i + 1 < tokens.length; i += 2) {
        const status = tokens[i];
        const relPath = tokens[i + 1];
        if (status === "A" && relPath) {
          filesToRemove.push(relPath);
        }
      }
    }

    // 3. Restore all files from targetSha into the working tree via a temporary shadow index
    //    (preserves the user's real .git/index without clobbering unrelated staged entries)
    const tmpRestoreIndex = path.join(os.tmpdir(), `pilot-restore-idx-${crypto.randomUUID()}`);
    let restoredFiles = 0;
    try {
      const shadowEnv = { GIT_INDEX_FILE: tmpRestoreIndex };
      await runGit(repoRoot, ["read-tree", targetSha], shadowEnv);

      const { stdout: lsOut } = await runGit(repoRoot, ["ls-files", "-z"], shadowEnv);
      const targetFiles = lsOut.split("\0").filter(Boolean);
      restoredFiles = targetFiles.length;

      if (restoredFiles > 0) {
        await runGit(repoRoot, ["checkout-index", "-a", "-f"], shadowEnv);
      }
    } finally {
      for (const candidate of [tmpRestoreIndex, `${tmpRestoreIndex}.lock`]) {
        try {
          if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
        } catch {
          // ignore cleanup errors
        }
      }
    }

    // 4. Remove newly-created files that did not exist in targetSha (and prune empty parents)
    const removedFiles: string[] = [];
    for (const relPath of filesToRemove) {
      const absPath = path.resolve(repoRoot, relPath);
      if (!absPath.startsWith(path.resolve(repoRoot) + path.sep)) continue;
      try {
        if (fs.existsSync(absPath) || fs.lstatSync(absPath).isSymbolicLink()) {
          fs.rmSync(absPath, { recursive: true, force: true });
          removeEmptyParentDirs(absPath, repoRoot);
          removedFiles.push(relPath);
        }
      } catch {
        // File already absent or inaccessible
      }
    }

    // If any removed file happened to be staged in the real index, unstage only those removed paths
    if (removedFiles.length > 0) {
      try {
        await runGit(repoRoot, ["rm", "--cached", "--ignore-unmatch", "-q", "--", ...removedFiles]);
      } catch {
        // ignore if none were staged
      }
    }

    return {
      ok: true,
      threadId,
      turnId,
      mode,
      restoredSha: targetSha,
      backupRef: backupSnap?.refName ?? null,
      removedFiles,
      restoredFiles,
    };
  }

  /**
   * Removes persisted checkpoint metadata and (optionally) git refs for a deleted thread.
   */
  public async deleteThreadCheckpoints(threadId: string, cwd?: string): Promise<void> {
    const filePath = this.getThreadStorePath(threadId);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }

    if (!cwd) return;
    const repoRoot = await this.resolveRepoRoot(cwd);
    if (!repoRoot) return;

    const prefix = `refs/pilot-checkpoints/${sanitizeSegment(threadId)}/`;
    try {
      const { stdout } = await runGit(repoRoot, [
        "for-each-ref",
        "--format=%(refname)",
        prefix,
      ]);
      const refs = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      for (const ref of refs) {
        await runGit(repoRoot, ["update-ref", "-d", ref]).catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }
}
