import { execFile } from "node:child_process";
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
  detect(): Promise<ProviderStatus>;
  startSession(
    opts: AgentStartOptions,
    emit: (event: CanonicalEvent) => void,
  ): Promise<AgentSession>;
}

export async function whichBinary(cmd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("which", [cmd], { timeout: 3000 });
    const p = stdout.trim().split("\n")[0]?.trim();
    return p || null;
  } catch {
    return null;
  }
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
