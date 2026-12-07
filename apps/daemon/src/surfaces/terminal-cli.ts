import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
} from "@pilot/contracts";
import { whichBinary } from "../adapters/base.js";
import type { SurfaceAdapter, SurfaceCallbacks, SurfaceSession } from "./base.js";

function readSshHostAliases(): string[] {
  const cfgPath = path.join(os.homedir(), ".ssh", "config");
  if (!fs.existsSync(cfgPath)) return [];
  try {
    const raw = fs.readFileSync(cfgPath, "utf8");
    const hosts: string[] = [];
    for (const line of raw.split("\n")) {
      const m = /^\s*Host\s+(.+)$/i.exec(line);
      if (!m) continue;
      for (const token of (m[1] ?? "").trim().split(/\s+/)) {
        if (token && !token.includes("*") && !token.includes("?") && !token.startsWith("!")) {
          if (!hosts.includes(token)) hosts.push(token);
        }
      }
    }
    return hosts.slice(0, 20);
  } catch {
    return [];
  }
}

/**
 * Unified CLI Surface Adapter:
 * Supports BOTH local workspace shell AND Remote SSH CLI (reusing user's ~/.ssh/config keys/agents)
 * inside the exact same <SurfaceViewport /> terminal pane!
 */
export class CliSurfaceAdapter implements SurfaceAdapter {
  readonly id = "cli-terminal";

  async detect(): Promise<SurfaceAdapterInfo> {
    const sshPath = await whichBinary("ssh");
    const shellPath = process.env.SHELL || "/bin/zsh";
    return {
      id: this.id,
      kind: "terminal",
      location: sshPath ? "remote" : "local",
      renderMode: "terminal",
      label: "Local & Remote CLI (Shell / SSH)",
      installed: true,
      binaryPath: sshPath || shellPath,
      version: "local + ssh",
      capabilities: {
        liveStream: false,
        pointerInput: false,
        keyboardInput: true,
        touchGestures: false,
        terminalStream: true,
        semanticSnapshot: true,
        nativeFocus: false,
        navigationBar: false,
        hardwareButtons: false,
        supportsRemote: Boolean(sshPath),
      },
      installHint: "Uses your local shell and ~/.ssh/config hosts out of the box.",
    };
  }

  async listTargets(context?: { cwd?: string }): Promise<SurfaceTarget[]> {
    const targets: SurfaceTarget[] = [
      {
        targetId: "local:shell",
        kind: "terminal",
        location: "local",
        renderMode: "terminal",
        hostLabel: "This Mac",
        title: "Local Workspace Shell",
        subtitle: context?.cwd ?? process.cwd(),
        orientation: "landscape",
        loggedInSession: true,
      },
    ];

    for (const alias of readSshHostAliases()) {
      targets.push({
        targetId: `ssh:${alias}`,
        kind: "terminal",
        location: "remote",
        renderMode: "terminal",
        hostLabel: `SSH · ${alias}`,
        title: `Remote CLI (${alias})`,
        subtitle: `Reuses ~/.ssh/config & ssh-agent for ${alias}`,
        orientation: "landscape",
        loggedInSession: true,
      });
    }

    return targets;
  }

  async attach(
    binding: SurfaceBinding,
    callbacks: SurfaceCallbacks,
    context?: { cwd?: string },
  ): Promise<SurfaceSession> {
    const isSsh = binding.targetId.startsWith("ssh:");
    const sshHost = isSsh ? binding.targetId.slice(4) : null;
    const shell = process.env.SHELL || "/bin/zsh";

    const pythonPath = await whichBinary("python3");
    const targetCmd = isSsh ? ["ssh", "-tt", sshHost!] : [shell, "-i"];

    // Allocate a genuine POSIX PTY via python3 stdlib pty (avoids macOS `script` tcgetattr noise on pipes)
    const ptyBridge =
      "import os,pty,select,sys; pid,fd=pty.fork();\n" +
      "if pid==0: os.execvp(sys.argv[1], sys.argv[1:])\n" +
      "while True:\n" +
      " r,_,_=select.select([fd,0],[],[])\n" +
      " if fd in r:\n" +
      "  try:\n" +
      "   d=os.read(fd,4096)\n" +
      "   if not d: break\n" +
      "   os.write(1,d)\n" +
      "  except OSError: break\n" +
      " if 0 in r:\n" +
      "  d=os.read(0,4096)\n" +
      "  if not d: break\n" +
      "  os.write(fd,d)\n";

    const cmd = pythonPath ?? targetCmd[0]!;
    const args = pythonPath ? ["-u", "-c", ptyBridge, ...targetCmd] : targetCmd.slice(1);

    const child: ChildProcessWithoutNullStreams = spawn(cmd, args, {
      cwd: isSsh ? os.homedir() : (context?.cwd || process.cwd()),
      env: { ...process.env, TERM: "dumb", PROMPT_EOL_MARK: "" },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let scrollback = "";
    const pushData = (raw: Buffer) => {
      const data = raw.toString("utf8");
      scrollback = (scrollback + data).slice(-32_000);
      callbacks.onTerminalData({
        bindingId: binding.bindingId,
        data,
        ts: Date.now(),
      });
    };

    child.stdout.on("data", pushData);
    child.stderr.on("data", pushData);
    child.on("exit", (code) => {
      callbacks.onTerminalData({
        bindingId: binding.bindingId,
        data: `\r\n[session exited with code ${code ?? 0}]\r\n`,
        ts: Date.now(),
      });
      callbacks.onBindingUpdate({ streaming: false, controlOwner: "idle" });
    });

    callbacks.onBindingUpdate({ streaming: true });

    return {
      bindingId: binding.bindingId,
      async startStream() {
        if (scrollback) {
          callbacks.onTerminalData({
            bindingId: binding.bindingId,
            data: scrollback,
            ts: Date.now(),
          });
        }
        callbacks.onBindingUpdate({ streaming: true });
      },
      async stopStream() {
        // Keep shell alive in daemon even when browser tab unsubscribes
      },
      async sendPointer(_event: SurfacePointerEvent) {},
      async sendKey(event: SurfaceKeyEvent) {
        if (event.type === "text" && event.text) {
          child.stdin.write(event.text);
        } else if (event.type === "press" && event.key === "Enter") {
          child.stdin.write("\r");
        } else if (event.type === "press" && event.key === "Backspace") {
          child.stdin.write("\x7f");
        } else if (event.type === "press" && event.key === "c" && event.modifiers?.includes("Control")) {
          child.stdin.write("\x03");
        }
      },
      async sendTerminalInput(data: string) {
        child.stdin.write(data);
      },
      async performAction(action: SurfaceDeviceAction) {
        if (action.type === "handoff_to_human") {
          callbacks.onBindingUpdate({ controlOwner: "human", handoffReason: action.reason });
          callbacks.onHandoffRequested(action.reason);
        } else if (action.type === "resume_agent") {
          callbacks.onBindingUpdate({ controlOwner: "agent", handoffReason: undefined });
        }
      },
      async snapshot(): Promise<SurfaceSnapshot> {
        return {
          bindingId: binding.bindingId,
          kind: "terminal",
          title: binding.title,
          treeText: scrollback.slice(-8000),
          ts: Date.now(),
        };
      },
      async detach() {
        if (!child.killed) child.kill("SIGTERM");
      },
    };
  }
}
