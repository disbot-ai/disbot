import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentStartOptions,
  ApprovalDecision,
  CanonicalEvent,
  EffortLevel,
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
}

export interface AgentSession {
  readonly provider: ProviderId;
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
