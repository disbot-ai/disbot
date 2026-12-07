import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DiffFile, DiffHunk, DiffLine, WorkspaceDiff, WorktreeInfo } from "@pilot/contracts";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args, {
    cwd,
    maxBuffer: 25 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    return true;
  } catch {
    return false;
  }
}

export async function getRepoRoot(dir: string): Promise<string> {
  const { stdout } = await runGit(dir, ["rev-parse", "--show-toplevel"]);
  return stdout.trim();
}

export async function getCurrentBranch(dir: string): Promise<string | null> {
  try {
    const { stdout } = await runGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const b = stdout.trim();
    return b && b !== "HEAD" ? b : null;
  } catch {
    return null;
  }
}

function slugifyBranch(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9/_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "task"
  );
}

/**
 * Create an isolated git worktree under <repoRoot>/.pilot-worktrees/<slug>,
 * copying uncommitted local .env* files so dev servers boot out of the box.
 */
export async function createIsolatedWorktree(opts: {
  repoRoot: string;
  threadId: string;
  baseBranch?: string;
  branchName?: string;
}): Promise<WorktreeInfo> {
  const root = await getRepoRoot(opts.repoRoot);
  const current = (await getCurrentBranch(root)) ?? "main";
  const baseBranch = opts.baseBranch || current;
  const slug = slugifyBranch(opts.branchName || `pilot/${opts.threadId.slice(0, 8)}`);
  const dirName = slug.replace(/\//g, "-") + "-" + opts.threadId.slice(0, 6);
  const worktreesDir = path.join(root, ".pilot-worktrees");
  fs.mkdirSync(worktreesDir, { recursive: true });
  const worktreePath = path.join(worktreesDir, dirName);

  // Add .pilot-worktrees to .git/info/exclude so we never pollute repo's .gitignore
  const excludePath = path.join(root, ".git", "info", "exclude");
  if (fs.existsSync(excludePath)) {
    const excludeText = fs.readFileSync(excludePath, "utf8");
    if (!excludeText.includes(".pilot-worktrees")) {
      fs.appendFileSync(excludePath, "\n.pilot-worktrees/\n");
    }
  }

  await runGit(root, ["worktree", "add", "-b", slug, worktreePath, baseBranch]);

  // Copy local .env* files (non-tracked secrets/config) so worktrees work immediately
  for (const entry of fs.readdirSync(root)) {
    if (entry === ".env" || (entry.startsWith(".env.") && !entry.endsWith(".example"))) {
      const src = path.join(root, entry);
      const dst = path.join(worktreePath, entry);
      if (fs.statSync(src).isFile() && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
      }
    }
  }

  return {
    repoRoot: root,
    worktreePath,
    branch: slug,
    baseBranch,
    isIsolated: true,
  };
}

export async function removeWorktree(opts: {
  repoRoot: string;
  worktreePath: string;
  branch?: string | null;
  deleteBranch?: boolean;
}): Promise<void> {
  await runGit(opts.repoRoot, ["worktree", "remove", "--force", opts.worktreePath]).catch(() => {
    if (fs.existsSync(opts.worktreePath)) {
      fs.rmSync(opts.worktreePath, { recursive: true, force: true });
    }
  });
  await runGit(opts.repoRoot, ["worktree", "prune"]).catch(() => {});
  if (opts.deleteBranch && opts.branch) {
    await runGit(opts.repoRoot, ["branch", "-D", opts.branch]).catch(() => {});
  }
}

/**
 * Authoritative diff computed directly from git (tracked + untracked files),
 * never relying on flaky upstream CLI diff counters.
 */
export async function computeWorkspaceDiff(cwd: string): Promise<WorkspaceDiff> {
  const generatedAt = Date.now();
  if (!(await isGitRepo(cwd))) {
    return { cwd, branch: null, files: [], totalAdditions: 0, totalDeletions: 0, generatedAt };
  }

  const branch = await getCurrentBranch(cwd);

  // Tracked changes against HEAD (or empty tree if initial commit not yet made)
  let rawDiff = "";
  try {
    const { stdout } = await runGit(cwd, ["diff", "HEAD", "--unified=3", "--no-color"]);
    rawDiff = stdout;
  } catch {
    const { stdout } = await runGit(cwd, ["diff", "--unified=3", "--no-color"]).catch(() => ({
      stdout: "",
    }));
    rawDiff = stdout;
  }

  const files = parseUnifiedDiff(rawDiff);

  // Also include untracked non-ignored files so brand-new files appear in Diff Review
  const { stdout: untrackedOut } = await runGit(cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]).catch(() => ({ stdout: "" }));

  for (const relPath of untrackedOut
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 60)) {
    const abs = path.join(cwd, relPath);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue; // skip binary
      const contentLines = buf.toString("utf8").split("\n");
      const lines: DiffLine[] = contentLines.map((content, idx) => ({
        type: "add",
        oldLine: null,
        newLine: idx + 1,
        content,
      }));
      files.push({
        path: relPath,
        status: "untracked",
        additions: lines.length,
        deletions: 0,
        hunks: [
          {
            header: `@@ -0,0 +1,${lines.length} @@`,
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: lines.length,
            lines,
          },
        ],
      });
    } catch {
      // ignore disappeared file
    }
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const f of files) {
    totalAdditions += f.additions;
    totalDeletions += f.deletions;
  }

  return { cwd, branch, files, totalAdditions, totalDeletions, generatedAt };
}

export function parseUnifiedDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  if (!raw.trim()) return files;

  const chunks = raw.split(/^diff --git /m).filter(Boolean);
  for (const chunk of chunks) {
    const lines = chunk.split("\n");
    const headerLine = lines[0] ?? "";
    const match = /^a\/(.+?)\s+b\/(.+)$/.exec(headerLine);
    const oldPath = match?.[1] ?? "";
    const newPath = match?.[2] ?? oldPath;

    let status: DiffFile["status"] = "modified";
    if (lines.some((l) => l.startsWith("new file mode"))) status = "added";
    else if (lines.some((l) => l.startsWith("deleted file mode"))) status = "deleted";
    else if (lines.some((l) => l.startsWith("rename from"))) status = "renamed";

    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    let oldNum = 0;
    let newNum = 0;
    let additions = 0;
    let deletions = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (line.startsWith("@@ ")) {
        const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        oldNum = Number(hm?.[1] ?? 1);
        const oldCount = Number(hm?.[2] ?? 1);
        newNum = Number(hm?.[3] ?? 1);
        const newCount = Number(hm?.[4] ?? 1);
        currentHunk = {
          header: line,
          oldStart: oldNum,
          oldLines: oldCount,
          newStart: newNum,
          newLines: newCount,
          lines: [],
        };
        hunks.push(currentHunk);
        continue;
      }
      if (!currentHunk) continue;
      if (line.startsWith("\\ No newline")) continue;

      if (line.startsWith("+")) {
        additions++;
        currentHunk.lines.push({
          type: "add",
          oldLine: null,
          newLine: newNum++,
          content: line.slice(1),
        });
      } else if (line.startsWith("-")) {
        deletions++;
        currentHunk.lines.push({
          type: "del",
          oldLine: oldNum++,
          newLine: null,
          content: line.slice(1),
        });
      } else if (line.startsWith(" ")) {
        currentHunk.lines.push({
          type: "context",
          oldLine: oldNum++,
          newLine: newNum++,
          content: line.slice(1),
        });
      }
    }

    files.push({
      path: newPath,
      oldPath: status === "renamed" ? oldPath : undefined,
      status,
      additions,
      deletions,
      hunks,
    });
  }

  return files;
}

export async function commitAllChanges(cwd: string, message: string): Promise<string> {
  await runGit(cwd, ["add", "-A"]);
  const { stdout } = await runGit(cwd, ["commit", "-m", message]);
  return stdout.trim();
}

export async function squashMergeWorktree(opts: {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  commitMessage: string;
  cleanup?: boolean;
}): Promise<{ summary: string }> {
  // Ensure worktree changes are committed on the worktree branch first
  const { stdout: statusOut } = await runGit(opts.worktreePath, ["status", "--porcelain"]);
  if (statusOut.trim()) {
    await commitAllChanges(opts.worktreePath, opts.commitMessage);
  }

  await runGit(opts.repoRoot, ["checkout", opts.baseBranch]);
  await runGit(opts.repoRoot, ["merge", "--squash", opts.branch]);
  const { stdout } = await runGit(opts.repoRoot, ["commit", "-m", opts.commitMessage]);

  if (opts.cleanup) {
    await removeWorktree({
      repoRoot: opts.repoRoot,
      worktreePath: opts.worktreePath,
      branch: opts.branch,
      deleteBranch: true,
    });
  }

  return { summary: stdout.trim() };
}
