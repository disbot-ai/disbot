import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, RefreshIcon, TerminalIcon } from "./Icons.js";

interface AnsiSpan {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
}

const ANSI_STANDARD_COLORS: Record<number, string> = {
  30: "#4b5563",
  31: "#f87171",
  32: "#34d399",
  33: "#fbbf24",
  34: "#60a5fa",
  35: "#c084fc",
  36: "#22d3ee",
  37: "#e5e7eb",
};

const ANSI_BRIGHT_COLORS: Record<number, string> = {
  90: "#6b7280",
  91: "#fca5a5",
  92: "#6ee7b7",
  93: "#fde68a",
  94: "#93c5fd",
  95: "#d8b4fe",
  96: "#67e8f9",
  97: "#ffffff",
};

const ANSI_BG_COLORS: Record<number, string> = {
  40: "rgba(31, 41, 55, 0.7)",
  41: "rgba(239, 68, 68, 0.28)",
  42: "rgba(16, 185, 129, 0.25)",
  43: "rgba(245, 158, 11, 0.25)",
  44: "rgba(59, 130, 246, 0.28)",
  45: "rgba(168, 85, 247, 0.28)",
  46: "rgba(6, 182, 212, 0.25)",
  47: "rgba(229, 231, 235, 0.22)",
  100: "rgba(75, 85, 99, 0.55)",
  101: "rgba(248, 113, 113, 0.32)",
  102: "rgba(52, 211, 153, 0.3)",
  103: "rgba(251, 191, 36, 0.3)",
  104: "rgba(96, 165, 250, 0.32)",
  105: "rgba(192, 132, 252, 0.32)",
  106: "rgba(34, 211, 238, 0.3)",
  107: "rgba(255, 255, 255, 0.28)",
};

/**
 * Lightweight ANSI SGR + carriage-return terminal buffer renderer.
 * Strips OSC title/hyperlink sequences, handles `\r` progress overwrite and `\b` backspace,
 * and preserves 16-color / bold / dim / truecolor SGR styling cleanly in matte dark/light themes.
 */
function renderTerminalBuffer(raw: string): AnsiSpan[][] {
  // 1. Strip OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\) and single-char ESC charset toggles
  const cleaned = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[()#][0-9A-Za-z]/g, "");

  // 2. Track screen lines with basic cursor-to-column-0 on standalone \r and clear-screen on \x1b[2J
  const lines: AnsiSpan[][] = [[]];
  let curLineIdx = 0;

  let fg: string | undefined;
  let bg: string | undefined;
  let bold = false;
  let dim = false;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const line = lines[curLineIdx]!;
    const prev = line[line.length - 1];
    if (
      prev &&
      prev.fg === fg &&
      prev.bg === bg &&
      Boolean(prev.bold) === bold &&
      Boolean(prev.dim) === dim
    ) {
      prev.text += chunk;
    } else {
      line.push({
        text: chunk,
        ...(fg ? { fg } : {}),
        ...(bg ? { bg } : {}),
        ...(bold ? { bold: true } : {}),
        ...(dim ? { dim: true } : {}),
      });
    }
  };

  const applySgr = (paramsStr: string) => {
    const parts = (paramsStr ? paramsStr.split(";") : ["0"]).map((p) => Number(p || 0));
    let i = 0;
    while (i < parts.length) {
      const code = parts[i] ?? 0;
      if (code === 0) {
        fg = undefined;
        bg = undefined;
        bold = false;
        dim = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 39) {
        fg = undefined;
      } else if (code === 49) {
        bg = undefined;
      } else if (code >= 30 && code <= 37) {
        fg = ANSI_STANDARD_COLORS[code];
      } else if (code >= 90 && code <= 97) {
        fg = ANSI_BRIGHT_COLORS[code];
      } else if (ANSI_BG_COLORS[code]) {
        bg = ANSI_BG_COLORS[code];
      } else if ((code === 38 || code === 48) && parts[i + 1] === 2 && i + 4 < parts.length) {
        const rgb = `rgb(${parts[i + 2]}, ${parts[i + 3]}, ${parts[i + 4]})`;
        if (code === 38) fg = rgb;
        else bg = rgb;
        i += 4;
      } else if ((code === 38 || code === 48) && parts[i + 1] === 5 && i + 2 < parts.length) {
        const idx = parts[i + 2] ?? 0;
        if (idx < 8) {
          if (code === 38) fg = ANSI_STANDARD_COLORS[30 + idx];
          else bg = ANSI_BG_COLORS[40 + idx];
        } else if (idx < 16) {
          if (code === 38) fg = ANSI_BRIGHT_COLORS[90 + (idx - 8)];
          else bg = ANSI_BG_COLORS[100 + (idx - 8)];
        }
        i += 2;
      }
      i += 1;
    }
  };

  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i]!;

    // CSI escape sequence: \x1b[ ... <finalByte>
    if (ch === "\x1b" && cleaned[i + 1] === "[") {
      let j = i + 2;
      while (j < cleaned.length && !/[@-~]/.test(cleaned[j]!)) j += 1;
      if (j < cleaned.length) {
        const params = cleaned.slice(i + 2, j);
        const cmd = cleaned[j]!;
        if (cmd === "m") {
          applySgr(params);
        } else if (cmd === "J" && (params === "2" || params === "3")) {
          lines.length = 0;
          lines.push([]);
          curLineIdx = 0;
        } else if (cmd === "K" && (params === "" || params === "0" || params === "2")) {
          if (params === "2") lines[curLineIdx] = [];
        }
        i = j + 1;
        continue;
      }
    }

    if (ch === "\r") {
      if (cleaned[i + 1] === "\n") {
        lines.push([]);
        curLineIdx = lines.length - 1;
        i += 2;
      } else {
        // Carriage return overwrites current line cleanly (progress bars / shell prompt refresh)
        lines[curLineIdx] = [];
        i += 1;
      }
      continue;
    }

    if (ch === "\n") {
      lines.push([]);
      curLineIdx = lines.length - 1;
      i += 1;
      continue;
    }

    if (ch === "\b") {
      const line = lines[curLineIdx]!;
      while (line.length > 0) {
        const last = line[line.length - 1]!;
        if (last.text.length > 1) {
          last.text = last.text.slice(0, -1);
          break;
        }
        line.pop();
        if (last.text.length === 1) break;
      }
      i += 1;
      continue;
    }

    if (ch === "\x07") {
      i += 1;
      continue;
    }

    // Batch plain printable characters until next control / escape char
    let j = i + 1;
    while (j < cleaned.length) {
      const c = cleaned[j]!;
      if (c === "\x1b" || c === "\r" || c === "\n" || c === "\b" || c === "\x07") break;
      j += 1;
    }
    pushText(cleaned.slice(i, j));
    i = j;
  }

  return lines.slice(-600);
}

interface ThreadTerminalDrawerProps {
  threadId: string;
  cwd: string;
  open: boolean;
  output: string;
  running: boolean;
  exitCode: number | null;
  onOpenPty: (cols: number, rows: number) => void;
  onSendInput: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onKillPty: () => void;
  onClearOutput: () => void;
  onClose: () => void;
}

export const ThreadTerminalDrawer = memo(function ThreadTerminalDrawer({
  threadId,
  cwd,
  open,
  output,
  running,
  exitCode,
  onOpenPty,
  onSendInput,
  onResize,
  onKillPty,
  onClearOutput,
  onClose,
}: ThreadTerminalDrawerProps) {
  const [height, setHeight] = useState(230);
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastDimsRef = useRef<{ cols: number; rows: number }>({ cols: 96, rows: 14 });
  const dragStartRef = useRef<{ y: number; h: number } | null>(null);

  const measureGrid = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return lastDimsRef.current;
    const cols = Math.max(40, Math.min(240, Math.floor((el.clientWidth - 20) / 7.4)));
    const rows = Math.max(6, Math.min(60, Math.floor((el.clientHeight - 16) / 17.5)));
    return { cols, rows };
  }, []);

  // Open / re-attach persistent thread PTY whenever drawer opens or thread switches
  useEffect(() => {
    if (!open) return;
    const dims = measureGrid();
    lastDimsRef.current = dims;
    onOpenPty(dims.cols, dims.rows);
    const raf = window.requestAnimationFrame(() => {
      bodyRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, threadId, measureGrid, onOpenPty]);

  // Keep PTY dimensions synced on container resize
  useEffect(() => {
    if (!open) return;
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => {
      const dims = measureGrid();
      if (
        dims.cols !== lastDimsRef.current.cols ||
        dims.rows !== lastDimsRef.current.rows
      ) {
        lastDimsRef.current = dims;
        onResize(dims.cols, dims.rows);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [open, measureGrid, onResize]);

  // Auto-scroll to bottom on new PTY output
  useEffect(() => {
    if (!open) return;
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [open, output]);

  // Vertical resize drag handle
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      const next = Math.max(140, Math.min(480, Math.round(start.h + (start.y - e.clientY))));
      setHeight(next);
    };
    const onUp = () => {
      setDragging(false);
      dragStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  const parsedLines = useMemo(() => renderTerminalBuffer(output), [output]);

  if (!open) return null;

  const shortCwd = cwd.replace(/^\/Users\/[^/]+/, "~");

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Allow native Cmd+C copy & Cmd+V paste (handled by onPaste)
    if (e.metaKey && e.key.toLowerCase() === "c") return;
    if (e.metaKey && e.key.toLowerCase() === "v") return;

    // Cmd+J closes drawer cleanly
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }

    // Cmd+K clears viewport
    if (e.metaKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      e.stopPropagation();
      onClearOutput();
      return;
    }

    // Ctrl+<letter> terminal control characters
    if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      const lower = e.key.toLowerCase();
      const ctrlMap: Record<string, string> = {
        a: "\x01",
        c: "\x03",
        d: "\x04",
        e: "\x05",
        k: "\x0b",
        l: "\x0c",
        r: "\x12",
        u: "\x15",
        w: "\x17",
        z: "\x1a",
      };
      const seq = ctrlMap[lower];
      if (seq) {
        e.preventDefault();
        e.stopPropagation();
        onSendInput(seq);
        return;
      }
    }

    // Do not swallow other macOS window shortcuts (Cmd+W, Cmd+R, Cmd+L, etc.)
    if (e.metaKey) return;

    const specialMap: Record<string, string> = {
      Enter: "\r",
      Backspace: "\x7f",
      Tab: "\t",
      Escape: "\x1b",
      ArrowUp: "\x1b[A",
      ArrowDown: "\x1b[B",
      ArrowRight: "\x1b[C",
      ArrowLeft: "\x1b[D",
      Home: "\x1b[H",
      End: "\x1b[F",
      Delete: "\x1b[3~",
    };

    if (specialMap[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      onSendInput(specialMap[e.key]!);
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      onSendInput(e.key);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    e.stopPropagation();
    onSendInput(text);
  };

  const handleRestart = () => {
    onKillPty();
    onClearOutput();
    const dims = measureGrid();
    lastDimsRef.current = dims;
    window.setTimeout(() => {
      onOpenPty(dims.cols, dims.rows);
      bodyRef.current?.focus({ preventScroll: true });
    }, 120);
  };

  return (
    <section
      className={`thread-pty-drawer ${focused ? "focused" : ""}`}
      style={{ height }}
      aria-label="交互式工作区终端"
    >
      <div
        className={`thread-pty-resizer ${dragging ? "dragging" : ""}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖拽调整终端高度"
        onMouseDown={(e) => {
          e.preventDefault();
          dragStartRef.current = { y: e.clientY, h: height };
          setDragging(true);
        }}
      />

      <div className="thread-pty-head">
        <div className="thread-pty-head-left">
          <TerminalIcon size={13} />
          <span className="thread-pty-title">终端</span>
          <span
            className={`sidebar-web-state-dot ${running ? "alive" : "sleeping"}`}
            aria-hidden="true"
          />
          <span className="thread-pty-status">
            {running ? "运行中" : exitCode !== null ? `已退出 (${exitCode})` : "待启动"}
          </span>
          <span className="thread-pty-cwd ext-mono" title={cwd}>
            {shortCwd}
          </span>
        </div>

        <div className="thread-pty-head-actions">
          <button
            type="button"
            className="thread-pty-btn"
            onClick={() => {
              onSendInput("\x03");
              bodyRef.current?.focus({ preventScroll: true });
            }}
            title="发送 Ctrl+C 中断当前命令"
          >
            Ctrl+C
          </button>
          <button
            type="button"
            className="thread-pty-btn"
            onClick={() => {
              onClearOutput();
              onSendInput("\x0c");
              bodyRef.current?.focus({ preventScroll: true });
            }}
            title="清空终端显示 (⌘K)"
          >
            清屏
          </button>
          <button
            type="button"
            className="thread-pty-btn"
            onClick={handleRestart}
            title="重新启动当前工作区终端会话"
          >
            <RefreshIcon size={11} />
            <span>重启终端</span>
          </button>
          <button
            type="button"
            className="thread-pty-btn"
            onClick={onClose}
            title="收起终端抽屉 (⌘J)"
          >
            <CloseIcon size={11} />
            <span>收起 (⌘J)</span>
          </button>
        </div>
      </div>

      <div
        ref={bodyRef}
        className="thread-pty-body"
        tabIndex={0}
        role="textbox"
        aria-multiline="true"
        aria-label="交互式终端输出与键盘输入"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onClick={() => bodyRef.current?.focus({ preventScroll: true })}
      >
        {output.length === 0 ? (
          <div className="thread-pty-empty">
            正在连接交互式终端（{shortCwd}）… 点击此处可直接输入命令、Tab 补全、Ctrl+C 中断
          </div>
        ) : (
          <pre className="thread-pty-pre">
            {parsedLines.map((line, lIdx) => (
              <div key={lIdx} className="thread-pty-line">
                {line.length === 0 ? (
                  "\u00a0"
                ) : (
                  line.map((sp, sIdx) => (
                    <span
                      key={sIdx}
                      style={{
                        color: sp.fg,
                        backgroundColor: sp.bg,
                        fontWeight: sp.bold ? 600 : undefined,
                        opacity: sp.dim ? 0.65 : undefined,
                      }}
                    >
                      {sp.text}
                    </span>
                  ))
                )}
              </div>
            ))}
          </pre>
        )}
      </div>
    </section>
  );
});
