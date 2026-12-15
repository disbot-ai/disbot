import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 24;
const DEFAULT_MAX_SCROLLBACK_BYTES = 64 * 1024;

/**
 * Self-contained Python 3 PTY host helper.
 *
 * Uses `pty.fork()` for a genuine controlling TTY (`isatty() == True`, ANSI color, job control,
 * `Ctrl+C`, `Tab` completion) and `termios.TIOCSWINSZ` for live resize.
 *
 * Protocol:
 * - stdin  (Node -> Python): NDJSON lines:
 *     {"t":"i","d":"<base64 raw bytes>"}   -> write to PTY master
 *     {"t":"r","c":<cols>,"r":<rows>}      -> ioctl TIOCSWINSZ + SIGWINCH
 * - stdout (Python -> Node): raw PTY byte stream (zero framing overhead)
 */
const PYTHON_PTY_BRIDGE = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

shell = sys.argv[1]
cwd = sys.argv[2]
cols = int(sys.argv[3])
rows = int(sys.argv[4])

pid, master_fd = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except Exception:
        pass
    argv = [shell, "-l"] if os.path.basename(shell) in ("zsh", "bash", "fish") else [shell]
    os.execv(shell, argv)

def set_winsize(r, c):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(4, r), max(10, c), 0, 0))
        try:
            os.killpg(pid, signal.SIGWINCH)
        except Exception:
            try:
                os.kill(pid, signal.SIGWINCH)
            except Exception:
                pass
    except Exception:
        pass

set_winsize(rows, cols)

stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)
sflags = fcntl.fcntl(stdin_fd, fcntl.F_GETFL)
fcntl.fcntl(stdin_fd, fcntl.F_SETFL, sflags | os.O_NONBLOCK)

def terminate_child():
    for sig in (signal.SIGHUP, signal.SIGTERM):
        try:
            os.killpg(pid, sig)
        except Exception:
            try:
                os.kill(pid, sig)
            except Exception:
                pass

def handle_term(_signum, _frame):
    terminate_child()

signal.signal(signal.SIGTERM, handle_term)
signal.signal(signal.SIGINT, handle_term)

cmd_buf = b""
stdin_open = True

try:
    while True:
        watch = [master_fd] + ([stdin_fd] if stdin_open else [])
        try:
            rlist, _, _ = select.select(watch, [], [], 0.25)
        except InterruptedError:
            continue

        if master_fd in rlist:
            try:
                data = os.read(master_fd, 16384)
                if not data:
                    break
                view = memoryview(data)
                written = 0
                while written < len(data):
                    n = os.write(stdout_fd, view[written:])
                    if n <= 0:
                        break
                    written += n
            except OSError as e:
                if e.errno in (errno.EIO, errno.EBADF):
                    break
                if e.errno != errno.EAGAIN:
                    break

        if stdin_open and stdin_fd in rlist:
            try:
                chunk = os.read(stdin_fd, 16384)
                if not chunk:
                    stdin_open = False
                    terminate_child()
                    break
                cmd_buf += chunk
                while b"\n" in cmd_buf:
                    line, cmd_buf = cmd_buf.split(b"\n", 1)
                    if not line:
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                        t = msg.get("t")
                        if t == "i":
                            raw = base64.b64decode(msg.get("d", ""))
                            if raw:
                                view = memoryview(raw)
                                off = 0
                                while off < len(raw):
                                    try:
                                        n = os.write(master_fd, view[off:])
                                        off += n
                                    except BlockingIOError:
                                        select.select([], [master_fd], [], 0.1)
                        elif t == "r":
                            set_winsize(int(msg.get("r", rows)), int(msg.get("c", cols)))
                    except Exception:
                        pass
            except BlockingIOError:
                pass
            except OSError:
                stdin_open = False
                terminate_child()
                break

        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                # Drain any remaining buffered PTY output before exiting
                while True:
                    try:
                        tail = os.read(master_fd, 16384)
                        if not tail:
                            break
                        os.write(stdout_fd, tail)
                    except OSError:
                        break
                code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
                sys.exit(code if code >= 0 else 128 + (-code))
        except ChildProcessError:
            break
finally:
    try:
        os.close(master_fd)
    except Exception:
        pass
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == 0:
            terminate_child()
            wpid, status = os.waitpid(pid, 0)
        if wpid == pid:
            code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
            sys.exit(code if code >= 0 else 128 + (-code))
    except Exception:
        pass
`;

export interface PtyTerminalManagerOptions {
  onOutput?: (threadId: string, chunk: string, running: boolean) => void;
  onExit?: (threadId: string, exitCode: number | null) => void;
  maxScrollbackBytes?: number;
  pythonPath?: string;
}

export interface PtyOpenResult {
  scrollback: string;
  running: boolean;
  cwd: string;
  cols: number;
  rows: number;
}

export interface PtyStatusResult {
  running: boolean;
  cwd: string | null;
  cols: number;
  rows: number;
  scrollbackBytes: number;
}

interface PtySession {
  threadId: string;
  cwd: string;
  cols: number;
  rows: number;
  child: ChildProcess | null;
  running: boolean;
  scrollback: Buffer;
}

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function resolveShell(): string {
  const candidates = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  for (const shell of candidates) {
    if (fs.existsSync(shell)) return shell;
  }
  return "/bin/sh";
}

function resolveWorkingDir(cwd: string): string {
  if (cwd && fs.existsSync(cwd)) {
    try {
      if (fs.statSync(cwd).isDirectory()) return cwd;
    } catch {
      // fall through
    }
  }
  return os.homedir();
}

function appendScrollback(existing: Buffer, chunk: Buffer, maxBytes: number): Buffer {
  if (chunk.length >= maxBytes) {
    return Buffer.from(chunk.subarray(chunk.length - maxBytes));
  }
  const combined = Buffer.concat([existing, chunk]);
  if (combined.length <= maxBytes) return combined;
  return Buffer.from(combined.subarray(combined.length - maxBytes));
}

/**
 * Persistent per-thread interactive PTY shell manager using an embedded Python 3 `pty.fork()`
 * bridge (zero native C++ `node-pty` ABI risk across Node/Electron upgrades).
 */
export class PtyTerminalManager {
  private readonly sessions = new Map<string, PtySession>();
  private readonly maxScrollbackBytes: number;
  private readonly pythonPath: string;
  private readonly onOutputHook?: (threadId: string, chunk: string, running: boolean) => void;
  private readonly onExitHook?: (threadId: string, exitCode: number | null) => void;

  constructor(options: PtyTerminalManagerOptions = {}) {
    this.maxScrollbackBytes = options.maxScrollbackBytes ?? DEFAULT_MAX_SCROLLBACK_BYTES;
    this.pythonPath = options.pythonPath ?? "python3";
    this.onOutputHook = options.onOutput;
    this.onExitHook = options.onExit;
  }

  /**
   * Opens (or re-attaches to) the persistent interactive PTY shell for `threadId`.
   * If already running, returns existing scrollback without restarting the shell.
   */
  public open(
    threadId: string,
    cwd: string,
    cols?: number,
    rows?: number,
  ): PtyOpenResult {
    const safeCols = clamp(cols, DEFAULT_COLS, 10, 400);
    const safeRows = clamp(rows, DEFAULT_ROWS, 4, 200);
    const existing = this.sessions.get(threadId);

    if (existing && existing.running && existing.child && !existing.child.killed) {
      if (existing.cols !== safeCols || existing.rows !== safeRows) {
        this.resize(threadId, safeCols, safeRows);
      }
      return {
        scrollback: existing.scrollback.toString("utf8"),
        running: true,
        cwd: existing.cwd,
        cols: existing.cols,
        rows: existing.rows,
      };
    }

    const effectiveCwd = resolveWorkingDir(cwd);
    const shell = resolveShell();

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: process.env.LANG || "en_US.UTF-8",
      LC_ALL: process.env.LC_ALL || process.env.LANG || "en_US.UTF-8",
      TERM_PROGRAM: "Disbot",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_CHANNEL_FD;

    const child = spawn(
      this.pythonPath,
      ["-u", "-c", PYTHON_PTY_BRIDGE, shell, effectiveCwd, String(safeCols), String(safeRows)],
      {
        cwd: effectiveCwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const session: PtySession = {
      threadId,
      cwd: effectiveCwd,
      cols: safeCols,
      rows: safeRows,
      child,
      running: true,
      scrollback: Buffer.alloc(0),
    };
    this.sessions.set(threadId, session);

    child.stdout?.on("data", (buf: Buffer) => {
      if (this.sessions.get(threadId) !== session) return;
      session.scrollback = appendScrollback(session.scrollback, buf, this.maxScrollbackBytes);
      this.onOutputHook?.(threadId, buf.toString("utf8"), session.running);
    });

    child.stderr?.on("data", (buf: Buffer) => {
      if (this.sessions.get(threadId) !== session) return;
      session.scrollback = appendScrollback(session.scrollback, buf, this.maxScrollbackBytes);
      this.onOutputHook?.(threadId, buf.toString("utf8"), session.running);
    });

    child.on("error", (err) => {
      if (this.sessions.get(threadId) !== session) return;
      const errMsg = `\r\n[PTY error: ${err.message}]\r\n`;
      session.scrollback = appendScrollback(
        session.scrollback,
        Buffer.from(errMsg, "utf8"),
        this.maxScrollbackBytes,
      );
      session.running = false;
      session.child = null;
      this.onOutputHook?.(threadId, errMsg, false);
      this.onExitHook?.(threadId, 1);
    });

    child.on("close", (code) => {
      if (this.sessions.get(threadId) !== session) return;
      session.running = false;
      session.child = null;
      this.onExitHook?.(threadId, code);
    });

    return {
      scrollback: session.scrollback.toString("utf8"),
      running: true,
      cwd: effectiveCwd,
      cols: safeCols,
      rows: safeRows,
    };
  }

  /**
   * Sends raw input (keystrokes, UTF-8 text, control sequences like `\x03`) to the thread's PTY.
   */
  public write(threadId: string, data: string): boolean {
    const session = this.sessions.get(threadId);
    if (!session || !session.running || !session.child?.stdin || session.child.stdin.destroyed) {
      return false;
    }
    const payload = JSON.stringify({
      t: "i",
      d: Buffer.from(data, "utf8").toString("base64"),
    });
    try {
      session.child.stdin.write(`${payload}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Updates the PTY window dimensions via `TIOCSWINSZ` and notifies the foreground process group.
   */
  public resize(threadId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(threadId);
    if (!session || !session.running || !session.child?.stdin || session.child.stdin.destroyed) {
      return false;
    }
    const safeCols = clamp(cols, session.cols, 10, 400);
    const safeRows = clamp(rows, session.rows, 4, 200);
    session.cols = safeCols;
    session.rows = safeRows;
    const payload = JSON.stringify({ t: "r", c: safeCols, r: safeRows });
    try {
      session.child.stdin.write(`${payload}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Terminates the persistent PTY shell for `threadId` and removes its session.
   */
  public kill(threadId: string): boolean {
    const session = this.sessions.get(threadId);
    if (!session) return false;
    this.sessions.delete(threadId);
    session.running = false;
    const child = session.child;
    session.child = null;
    if (!child) return true;

    try {
      child.stdin?.end();
    } catch {
      // ignore
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      try {
        if (!child.killed) child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 600);
    timer.unref();
    return true;
  }

  public getStatus(threadId: string): PtyStatusResult {
    const session = this.sessions.get(threadId);
    if (!session) {
      return {
        running: false,
        cwd: null,
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
        scrollbackBytes: 0,
      };
    }
    return {
      running: session.running,
      cwd: session.cwd,
      cols: session.cols,
      rows: session.rows,
      scrollbackBytes: session.scrollback.length,
    };
  }

  /**
   * Terminates all active PTY sessions cleanly (for daemon shutdown).
   */
  public disposeAll(): void {
    for (const threadId of Array.from(this.sessions.keys())) {
      this.kill(threadId);
    }
  }
}
