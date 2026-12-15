import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  EffortLevel,
  PermissionMode,
  PromptAttachment,
  ProviderId,
  ProviderStatus,
} from "@pilot/contracts";

const execFileAsync = promisify(execFile);

const FALLBACK_BIN_DIRS = [
  path.join(os.homedir(), ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".cargo", "bin"),
];

export interface PromptTurnOptions {
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
  attachments?: PromptAttachment[];
}

export interface AgentSession {
  readonly provider: ProviderId;
  isAlive?(): boolean;
  sendPrompt(prompt: string, turnId: string, opts?: PromptTurnOptions): Promise<void>;
  interrupt(): Promise<void>;
  resolveApproval(approvalId: string, decision: ApprovalDecision): Promise<void>;
  dispose(): Promise<void>;
}

export interface AgentAdapter {
  readonly id: ProviderId;
  detect(force?: boolean): Promise<ProviderStatus>;
  startSession(
    opts: AgentStartOptions,
    emit: (event: CanonicalEvent) => void,
  ): Promise<AgentSession>;
}

export async function whichBinary(cmd: string): Promise<string | null> {
  if (path.isAbsolute(cmd)) {
    try {
      fs.accessSync(cmd, fs.constants.X_OK);
      return cmd;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync("which", [cmd], { timeout: 3000 });
    const p = stdout.trim().split("\n")[0]?.trim();
    if (p) return p;
  } catch {
    // Fall through to well-known user bin directories (important when launched from macOS Finder)
  }
  for (const dir of FALLBACK_BIN_DIRS) {
    const candidate = path.join(dir, cmd);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export async function readCliVersion(bin: string, args = ["--version"]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 5000 });
    const line = (stdout || stderr).trim().split("\n")[0]?.trim();
    return line || null;
  } catch {
    return null;
  }
}

function collectDescendantPids(rootPid: number): number[] {
  if (process.platform === "win32") return [];
  const found: number[] = [];
  const queue: number[] = [rootPid];
  const seen = new Set<number>([rootPid]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    try {
      const out = execFileSync("/usr/bin/pgrep", ["-P", String(cur)], {
        encoding: "utf8",
        timeout: 400,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of out.split(/\s+/)) {
        const pid = Number(line.trim());
        if (Number.isInteger(pid) && pid > 1 && !seen.has(pid)) {
          seen.add(pid);
          found.push(pid);
          queue.push(pid);
        }
      }
    } catch {
      // pgrep exits 1 when there are no child processes
    }
  }
  return found;
}

/**
 * Kills a spawned agent subprocess AND its entire process group / descendant tree
 * (e.g. `agy acp --process-per-session` -> `agy acp --worker` + MCP helpers).
 * Sends SIGTERM immediately, then escalates to SIGKILL after `graceMs` (default 150ms).
 */
export function killProcessTree(pid: number | undefined, graceMs = 150): void {
  if (!pid || pid <= 1) return;
  const descendants = collectDescendantPids(pid);

  const signalAll = (sig: NodeJS.Signals) => {
    if (process.platform !== "win32") {
      try {
        process.kill(-pid, sig);
      } catch {
        // may not be a process group leader
      }
    }
    try {
      process.kill(pid, sig);
    } catch {
      // already exited
    }
    for (const childPid of descendants) {
      try {
        process.kill(childPid, sig);
      } catch {
        // already exited
      }
    }
  };

  signalAll("SIGTERM");
  const timer = setTimeout(() => {
    signalAll("SIGKILL");
  }, Math.max(50, graceMs));
  timer.unref?.();
}
