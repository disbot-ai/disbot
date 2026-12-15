import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PilotDb, computeAttentionBucket } from "../db.js";
import {
  computeWorkspaceDiff,
  createIsolatedWorktree,
  parseUnifiedDiff,
  removeWorktree,
  squashMergeWorktree,
} from "../git.js";
import { startPilotDaemon } from "../index.js";

test("PilotDb persists threads, events, approvals, and attention buckets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-db-test-"));
  const db = new PilotDb(path.join(dir, "pilot.db"));
  try {
    const t = db.createThread({
      id: "thr_test1",
      title: "Fix auth",
      provider: "claude",
      repoRoot: dir,
      cwd: dir,
      isWorktree: false,
    });
    assert.equal(t.attentionBucket, "idle");

    const updated = db.updateThread(t.id, { status: "waiting_human_surface" })!;
    assert.equal(updated.attentionBucket, "needs_attention");
    assert.equal(computeAttentionBucket("ready_for_review"), "ready_for_review");

    const ev = db.appendEvent(t.id, { type: "turn.started", turnId: "t1", prompt: "hello" });
    assert.equal(ev.seq, 1);
    assert.equal(db.listEvents(t.id).length, 1);

    const ap = db.createApproval({
      id: "ap_1",
      threadId: t.id,
      turnId: "t1",
      kind: "surface_handoff",
      title: "Complete 2FA",
      detail: "Tap Approve in browser",
    });
    assert.equal(ap.status, "pending");
    assert.equal(db.listPendingApprovals(t.id).length, 1);
    db.updateApprovalStatus("ap_1", "approved");
    assert.equal(db.listPendingApprovals(t.id).length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Git worktree isolation copies .env, computes authoritative diff, and squash-merges cleanly", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-git-test-"));
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@pilot.local"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Pilot Test"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
    fs.writeFileSync(path.join(repo, ".env"), "SECRET=local-only\n");
    execFileSync("git", ["add", "app.ts", ".gitignore"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repo });

    const wt = await createIsolatedWorktree({
      repoRoot: repo,
      threadId: "thr_abc12345",
      branchName: "feat/demo",
    });
    assert.ok(fs.existsSync(path.join(wt.worktreePath, ".env")));

    fs.writeFileSync(path.join(wt.worktreePath, "app.ts"), "export const x = 2;\nexport const y = 3;\n");
    fs.writeFileSync(path.join(wt.worktreePath, "newfile.txt"), "hello world\n");

    const diff = await computeWorkspaceDiff(wt.worktreePath);
    assert.equal(diff.files.length, 2);
    assert.equal(diff.totalAdditions, 4);
    assert.equal(diff.totalDeletions, 1);

    await squashMergeWorktree({
      repoRoot: repo,
      worktreePath: wt.worktreePath,
      branch: wt.branch,
      baseBranch: wt.baseBranch,
      commitMessage: "feat: demo update",
      cleanup: true,
    });

    assert.ok(!fs.existsSync(wt.worktreePath));
    assert.ok(fs.readFileSync(path.join(repo, "app.ts"), "utf8").includes("export const y = 3;"));
  } finally {
    await removeWorktree({ repoRoot: repo, worktreePath: path.join(repo, ".pilot-worktrees") }).catch(() => {});
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("parseUnifiedDiff handles multi-hunk patches", () => {
  const sample = [
    "diff --git a/foo.ts b/foo.ts",
    "index 111..222 100644",
    "--- a/foo.ts",
    "+++ b/foo.ts",
    "@@ -1,2 +1,3 @@",
    " line1",
    "-line2",
    "+line2-edited",
    "+line3",
  ].join("\n");
  const files = parseUnifiedDiff(sample);
  assert.equal(files.length, 1);
  assert.equal(files[0]?.additions, 2);
  assert.equal(files[0]?.deletions, 1);
  assert.equal(files[0]?.hunks[0]?.lines[2]?.newLine, 2);
});

test("Pilot daemon boots cleanly with zero telemetry, detects providers & surfaces, and serves MCP bridge", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-srv-test-"));
  const daemon = await startPilotDaemon({
    host: "127.0.0.1",
    port: 0,
    dbPath: path.join(dir, "pilot.db"),
  });
  const addr = daemon.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 4310;
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.telemetry, false);

    const boot = await fetch(`http://127.0.0.1:${port}/api/bootstrap`).then((r) => r.json());
    const providerIds = (boot.providers as Array<{ id: string }>).map((p) => p.id);
    assert.deepEqual(providerIds, ["claude", "codex", "antigravity"]);

    const surfaceKinds = new Set((boot.surfaces as Array<{ kind: string }>).map((s) => s.kind));
    assert.ok(surfaceKinds.has("browser"));
    assert.ok(surfaceKinds.has("terminal"));
    assert.ok(surfaceKinds.has("desktop"));

    const mcpInit = await fetch(`http://127.0.0.1:${port}/mcp/thr_demo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }).then((r) => r.json());
    assert.ok(Array.isArray(mcpInit.result?.tools));
    assert.ok(mcpInit.result.tools.some((t: { name: string }) => t.name === "browser_open"));
    assert.ok(mcpInit.result.tools.some((t: { name: string }) => t.name === "surface_handoff"));

    const deferredList = await fetch(
      `http://127.0.0.1:${port}/mcp/thr_demo?exposure=deferred-proxy`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      },
    ).then((r) => r.json());
    assert.deepEqual(
      deferredList.result?.tools.map((t: { name: string }) => t.name),
      ["browser_tool_search", "browser_tool_call"],
    );

    const personal1 = await fetch(`http://127.0.0.1:${port}/api/personal-agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert.equal(personal1.thread.id, "thr_personal");
    assert.equal(personal1.thread.kind, "personal");
    assert.equal(personal1.thread.isWorktree, false);

    const personal2 = await fetch(`http://127.0.0.1:${port}/api/personal-agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert.equal(personal2.thread.id, personal1.thread.id);
  } finally {
    await daemon.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
