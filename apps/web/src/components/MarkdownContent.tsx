import { memo, useEffect, useState, type ReactNode } from "react";
import { CheckIcon, CloseIcon } from "./Icons.js";

export interface LightboxImageItem {
  url: string;
  alt?: string;
  subtitle?: string;
}

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif)(?:[?#].*)?$/i;

export function resolveMediaUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.trim().replace(/^["'<]+|["'>]+$/g, "");
  if (!cleaned) return null;
  if (cleaned.startsWith("/api/media?")) return cleaned;
  if (cleaned.startsWith("data:image/")) return cleaned;
  if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) return cleaned;
  if (cleaned.startsWith("file:///")) {
    let absPath = cleaned.slice("file://".length);
    try {
      absPath = decodeURIComponent(absPath);
    } catch {
      // keep raw path if malformed escape
    }
    if (!IMAGE_EXT_RE.test(absPath)) return null;
    return `/api/media?path=${encodeURIComponent(absPath)}`;
  }
  if (cleaned.startsWith("/") && IMAGE_EXT_RE.test(cleaned)) {
    return `/api/media?path=${encodeURIComponent(cleaned)}`;
  }
  return null;
}

export function MediaLightboxModal({
  item,
  onClose,
}: {
  item: LightboxImageItem | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  return (
    <div
      className="media-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={item.alt || "图片预览"}
      onClick={onClose}
    >
      <div className="media-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="media-lightbox-head">
          <div className="media-lightbox-meta">
            <span className="media-lightbox-title">{item.alt || "画面预览"}</span>
            {item.subtitle && <span className="media-lightbox-sub">{item.subtitle}</span>}
          </div>
          <button
            type="button"
            className="media-lightbox-close"
            onClick={onClose}
            aria-label="关闭预览"
            title="关闭预览 (Esc)"
          >
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="media-lightbox-stage">
          <img
            className="media-lightbox-img"
            src={item.url}
            alt={item.alt || "画面预览"}
            draggable={false}
          />
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * Streaming-Safe & CJK-Friendly Markdown Renderer
 *
 * Designed specifically for 60/120fps LLM streaming in Chinese + English:
 * - Handles CJK bold next to full-width punctuation (e.g. **“默认模板”**（蓝紫）)
 *   which strict CommonMark parsers often fail to parse.
 * - Gracefully handles unclosed **bold**, `code`, and ```fences while streaming
 *   so raw markdown syntax never flashes awkwardly mid-sentence.
 * - Memoizes completed top-level blocks so long responses stay 120fps.
 * ============================================================================ */

type MdBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "code"; lang: string; code: string; closed: boolean }
  | { kind: "quote"; lines: string[] }
  | { kind: "hr" }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "list"; ordered: boolean; start: number; items: MdListItem[] }
  | { kind: "paragraph"; text: string };

interface MdListItem {
  text: string;
  subBlocks: MdBlock[];
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

function isBlockStarter(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^```/.test(t)) return true;
  if (/^#{1,4}\s+/.test(t)) return true;
  if (/^([-*_])\1{2,}\s*$/.test(t)) return true;
  if (/^>\s?/.test(t)) return true;
  if (/^\s*[-*•]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  return false;
}

function parseBlocks(markdown: string): MdBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Fenced code block (including unclosed while streaming)
    const fenceMatch = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (/^```\s*$/.test(lines[i]!.trim())) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]!);
        i += 1;
      }
      blocks.push({ kind: "code", lang, code: codeLines.join("\n"), closed });
      continue;
    }

    // 2. Horizontal rule
    if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    // 3. Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ kind: "heading", level, text: headingMatch[2]!.replace(/\s+#+\s*$/, "") });
      i += 1;
      continue;
    }

    // 4. Blockquote / GitHub-Intent Alert Callout (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        qLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", lines: qLines });
      continue;
    }

    // 5. GFM Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headers = splitTableRow(rawLine);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!.trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }

    // 6. Ordered or Unordered List (supports indented sub-bullets & multi-line items!)
    const ulStart = /^(\s*)([-*•])\s+(.*)$/.exec(rawLine);
    const olStart = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(rawLine);
    if (ulStart || olStart) {
      const ordered = Boolean(olStart);
      const baseIndent = (olStart ? olStart[1]! : ulStart![1]!).length;
      const startNum = olStart ? Number(olStart[2]!) : 1;
      const items: MdListItem[] = [];

      while (i < lines.length) {
        const cur = lines[i]!;
        const curTrim = cur.trim();
        if (!curTrim) {
          // Allow single blank line between list items if next non-empty line continues same list
          let peek = i + 1;
          while (peek < lines.length && !lines[peek]!.trim()) peek += 1;
          if (peek < lines.length) {
            const nextLine = lines[peek]!;
            const nextOl = /^(\s*)(\d+)[.)]\s+/.exec(nextLine);
            const nextUl = /^(\s*)([-*•])\s+/.exec(nextLine);
            const continuesSame = ordered
              ? Boolean(nextOl && nextOl[1]!.length <= baseIndent + 1)
              : Boolean(nextUl && nextUl[1]!.length <= baseIndent + 1);
            if (continuesSame) {
              i = peek;
              continue;
            }
          }
          break;
        }

        const itemMatch = ordered
          ? /^(\s*)(\d+)[.)]\s+(.*)$/.exec(cur)
          : /^(\s*)([-*•])\s+(.*)$/.exec(cur);

        if (!itemMatch || itemMatch[1]!.length > baseIndent + 1) {
          break;
        }

        const headText = ordered ? itemMatch[3]! : itemMatch[3]!;
        const bodyLines: string[] = [];
        i += 1;

        // Gather continuation lines & nested sub-lists belonging to this list item
        while (i < lines.length) {
          const sub = lines[i]!;
          const subTrim = sub.trim();
          if (!subTrim) {
            // Check if there is indented content after blank line
            let peek = i + 1;
            while (peek < lines.length && !lines[peek]!.trim()) peek += 1;
            if (peek < lines.length) {
              const nextIndent = /^(\s*)/.exec(lines[peek]!)![1]!.length;
              const nextIsSibling = ordered
                ? /^(\s*)(\d+)[.)]\s+/.test(lines[peek]!) && nextIndent <= baseIndent + 1
                : /^(\s*)([-*•])\s+/.test(lines[peek]!) && nextIndent <= baseIndent + 1;
              if (!nextIsSibling && nextIndent >= baseIndent + 2) {
                bodyLines.push("");
                i += 1;
                continue;
              }
            }
            break;
          }

          const subIndent = /^(\s*)/.exec(sub)![1]!.length;
          const isSiblingOl = /^(\s*)(\d+)[.)]\s+/.test(sub) && subIndent <= baseIndent + 1;
          const isSiblingUl = /^(\s*)([-*•])\s+/.test(sub) && subIndent <= baseIndent + 1;
          if (isSiblingOl || isSiblingUl) break;
          if (subIndent <= baseIndent && (/^#{1,4}\s+/.test(subTrim) || /^```/.test(subTrim))) {
            break;
          }

          // Dedent nested lines cleanly
          const stripCount = Math.min(subIndent, baseIndent + 2);
          bodyLines.push(sub.slice(stripCount));
          i += 1;
        }

        // Separate plain continuation text vs nested sub-blocks (nested lists/code/etc.)
        const subBlocks = bodyLines.length > 0 ? parseBlocks(bodyLines.join("\n")) : [];
        items.push({ text: headText, subBlocks });
      }

      blocks.push({ kind: "list", ordered, start: startNum, items });
      continue;
    }

    // 7. Paragraph
    const paraLines: string[] = [rawLine];
    i += 1;
    while (i < lines.length) {
      const next = lines[i]!;
      if (!next.trim() || isBlockStarter(next)) break;
      // Stop before a GFM table
      if (next.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) break;
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ kind: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

/**
 * CJK-friendly & streaming-safe inline parser:
 * Supports `inline code`, **bold**, *italic*, ~~strike~~, ![images](url), [links](url), and bare URLs.
 */
function renderInline(
  text: string,
  isStreamingTail: boolean,
  keyPrefix: string,
  onOpenImage?: (img: LightboxImageItem) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let i = 0;
  let buf = "";
  let keyIdx = 0;

  const flushBuf = () => {
    if (!buf) return;
    nodes.push(buf);
    buf = "";
  };

  while (i < text.length) {
    const ch = text[i]!;

    // 1. Inline code: `...`
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close !== -1) {
        flushBuf();
        const code = text.slice(i + 1, close);
        nodes.push(
          <code key={`${keyPrefix}-c${keyIdx++}`} className="md-inline-code">
            {code}
          </code>,
        );
        i = close + 1;
        continue;
      }
      // Mid-stream unclosed inline code: render cleanly without raw backtick flash
      if (isStreamingTail && i + 1 < text.length && !text.slice(i + 1).includes("\n")) {
        flushBuf();
        nodes.push(
          <code key={`${keyPrefix}-c${keyIdx++}`} className="md-inline-code">
            {text.slice(i + 1)}
          </code>,
        );
        break;
      }
    }

    // 2. Bold: **...** (works cleanly even next to Chinese quotes/parens!)
    if (ch === "*" && text[i + 1] === "*") {
      const close = text.indexOf("**", i + 2);
      if (close !== -1 && close > i + 2) {
        flushBuf();
        const inner = text.slice(i + 2, close);
        nodes.push(
          <strong key={`${keyPrefix}-b${keyIdx++}`} className="md-strong">
            {renderInline(inner, false, `${keyPrefix}-b${keyIdx}`, onOpenImage)}
          </strong>,
        );
        i = close + 2;
        continue;
      }
      // Mid-stream unclosed **bold**: render as bold immediately instead of flashing **
      if (isStreamingTail) {
        const rest = text.slice(i + 2);
        if (rest.length > 0 && !rest.includes("\n")) {
          flushBuf();
          nodes.push(
            <strong key={`${keyPrefix}-b${keyIdx++}`} className="md-strong">
              {renderInline(rest, true, `${keyPrefix}-bs${keyIdx}`, onOpenImage)}
            </strong>,
          );
          break;
        }
        // Bare trailing "**" right before content arrives — hide temporarily while streaming
        if (rest.length === 0) break;
      }
    }

    // 3. Strikethrough: ~~...~~
    if (ch === "~" && text[i + 1] === "~") {
      const close = text.indexOf("~~", i + 2);
      if (close !== -1 && close > i + 2) {
        flushBuf();
        nodes.push(
          <del key={`${keyPrefix}-d${keyIdx++}`} className="md-del">
            {renderInline(text.slice(i + 2, close), false, `${keyPrefix}-d${keyIdx}`, onOpenImage)}
          </del>,
        );
        i = close + 2;
        continue;
      }
    }

    // 4. Italic: *...* (single asterisk, not whitespace-padded multiplication)
    if (ch === "*" && text[i + 1] !== "*" && text[i + 1] !== " " && text[i + 1] !== "\n") {
      const close = text.indexOf("*", i + 1);
      if (close !== -1 && close > i + 1 && text[close - 1] !== " " && text[close + 1] !== "*") {
        flushBuf();
        nodes.push(
          <em key={`${keyPrefix}-em${keyIdx++}`} className="md-em">
            {renderInline(text.slice(i + 1, close), false, `${keyPrefix}-em${keyIdx}`, onOpenImage)}
          </em>,
        );
        i = close + 1;
        continue;
      }
    }

    // 4.5. Markdown image: ![alt](url)
    if (ch === "!" && text[i + 1] === "[") {
      const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)\)/.exec(text.slice(i));
      if (imgMatch) {
        const alt = imgMatch[1]!.trim() || "图片";
        const resolved = resolveMediaUrl(imgMatch[2]!);
        if (resolved) {
          flushBuf();
          nodes.push(
            <button
              key={`${keyPrefix}-img${keyIdx++}`}
              type="button"
              className="md-img-btn"
              onClick={() => onOpenImage?.({ url: resolved, alt })}
              title="点击放大查看图片"
            >
              <img className="md-img" src={resolved} alt={alt} loading="lazy" />
            </button>,
          );
          i += imgMatch[0].length;
          continue;
        }
      }
    }

    // 5. Markdown link: [label](url)
    if (ch === "[") {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+|file:\/\/[^\s)]+)\)/.exec(text.slice(i));
      if (linkMatch) {
        flushBuf();
        const label = linkMatch[1]!;
        const href = linkMatch[2]!;
        nodes.push(
          <a
            key={`${keyPrefix}-a${keyIdx++}`}
            className="md-link"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </a>,
        );
        i += linkMatch[0].length;
        continue;
      }
    }

    // 6. Bare http(s) URL
    if (ch === "h" && (text.startsWith("https://", i) || text.startsWith("http://", i))) {
      const urlMatch = /^https?:\/\/[^\s<>"'`）)】》]+/.exec(text.slice(i));
      if (urlMatch) {
        flushBuf();
        const href = urlMatch[0].replace(/[.,;:!?]+$/, "");
        nodes.push(
          <a
            key={`${keyPrefix}-u${keyIdx++}`}
            className="md-link"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {href}
          </a>,
        );
        i += href.length;
        continue;
      }
    }

    // 7. Single line break inside paragraph
    if (ch === "\n") {
      flushBuf();
      nodes.push(<br key={`${keyPrefix}-br${keyIdx++}`} />);
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }

  flushBuf();
  return nodes;
}

function CodeBlockCard({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="md-code-card">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || "code"}</span>
        <button type="button" className="md-code-copy" onClick={handleCopy}>
          {copied ? (
            <>
              <CheckIcon size={12} />
              <span>已复制</span>
            </>
          ) : (
            <span>复制</span>
          )}
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderBlock(
  block: MdBlock,
  key: string,
  isTailBlock: boolean,
  isStreaming: boolean,
  showCaret: boolean,
  onOpenImage?: (img: LightboxImageItem) => void,
): ReactNode {
  const caret = isTailBlock && isStreaming && showCaret ? (
    <span className="stream-caret" aria-hidden="true" />
  ) : null;

  if (block.kind === "hr") {
    return <hr key={key} className="md-hr" />;
  }

  if (block.kind === "heading") {
    const content = (
      <>
        {renderInline(block.text, isTailBlock && isStreaming, key, onOpenImage)}
        {caret}
      </>
    );
    if (block.level === 1) return <h1 key={key} className="md-h1">{content}</h1>;
    if (block.level === 2) return <h2 key={key} className="md-h2">{content}</h2>;
    if (block.level === 3) return <h3 key={key} className="md-h3">{content}</h3>;
    return <h4 key={key} className="md-h4">{content}</h4>;
  }

  if (block.kind === "code") {
    return (
      <div key={key} className="md-code-wrap">
        <CodeBlockCard lang={block.lang} code={block.code} />
      </div>
    );
  }

  if (block.kind === "quote") {
    const first = block.lines[0]?.trim() ?? "";
    const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(first);
    if (alertMatch) {
      const tone = alertMatch[1]!.toLowerCase();
      const restLines = [alertMatch[2] ?? "", ...block.lines.slice(1)].filter(Boolean);
      return (
        <div key={key} className="md-callout" data-tone={tone}>
          <span className="md-callout-label">{alertMatch[1]!.toUpperCase()}</span>
          {restLines.length > 0 && (
            <div>
              {renderInline(restLines.join("\n"), isTailBlock && isStreaming, key, onOpenImage)}
              {caret}
            </div>
          )}
        </div>
      );
    }
    return (
      <blockquote key={key} className="md-quote">
        {renderInline(block.lines.join("\n"), isTailBlock && isStreaming, key, onOpenImage)}
        {caret}
      </blockquote>
    );
  }

  if (block.kind === "table") {
    return (
      <div key={key} className="md-table-wrap">
        <table className="md-table">
          <thead>
            <tr>
              {block.headers.map((h, hi) => (
                <th key={hi}>{renderInline(h, false, `${key}-th${hi}`, onOpenImage)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, ri) => (
              <tr key={ri}>
                {block.headers.map((_, ci) => (
                  <td key={ci}>
                    {renderInline(row[ci] ?? "", false, `${key}-td${ri}-${ci}`, onOpenImage)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (block.kind === "list") {
    const ListTag = block.ordered ? "ol" : "ul";
    return (
      <ListTag
        key={key}
        className={block.ordered ? "md-ol" : "md-ul"}
        start={block.ordered && block.start !== 1 ? block.start : undefined}
      >
        {block.items.map((item, idx) => {
          const isLastItem = isTailBlock && idx === block.items.length - 1;
          const hasSub = item.subBlocks.length > 0;
          const taskMatch = !block.ordered ? /^\[( |x|X)\]\s+(.*)$/.exec(item.text) : null;
          return (
            <li key={idx} className="md-li" style={taskMatch ? { listStyle: "none", marginLeft: "-1.2em" } : undefined}>
              <div className="md-li-head">
                {taskMatch ? (
                  <span className="md-task-row">
                    <span className={`md-task-box ${taskMatch[1]!.toLowerCase() === "x" ? "checked" : ""}`} aria-hidden="true">
                      {taskMatch[1]!.toLowerCase() === "x" && <CheckIcon size={10} />}
                    </span>
                    <span>
                      {renderInline(taskMatch[2]!, isLastItem && !hasSub && isStreaming, `${key}-li${idx}`, onOpenImage)}
                      {isLastItem && !hasSub ? caret : null}
                    </span>
                  </span>
                ) : (
                  <>
                    {renderInline(item.text, isLastItem && !hasSub && isStreaming, `${key}-li${idx}`, onOpenImage)}
                    {isLastItem && !hasSub ? caret : null}
                  </>
                )}
              </div>
              {hasSub && (
                <div className="md-li-sub">
                  {item.subBlocks.map((sb, si) =>
                    renderBlock(
                      sb,
                      `${key}-li${idx}-s${si}`,
                      isLastItem && si === item.subBlocks.length - 1,
                      isStreaming,
                      showCaret,
                      onOpenImage,
                    ),
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ListTag>
    );
  }

  return (
    <p key={key} className="md-p">
      {renderInline(block.text, isTailBlock && isStreaming, key, onOpenImage)}
      {caret}
    </p>
  );
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  isStreaming = false,
  showCaret = false,
  onOpenImage,
}: {
  text: string;
  isStreaming?: boolean;
  showCaret?: boolean;
  onOpenImage?: (img: LightboxImageItem) => void;
}) {
  const [localLightbox, setLocalLightbox] = useState<LightboxImageItem | null>(null);
  const handleOpenImage = onOpenImage ?? setLocalLightbox;
  const blocks = parseBlocks(text);

  if (blocks.length === 0) {
    return isStreaming && showCaret ? <span className="stream-caret" aria-hidden="true" /> : null;
  }

  return (
    <div className="md-prose">
      {blocks.map((block, idx) =>
        renderBlock(block, `b-${idx}`, idx === blocks.length - 1, isStreaming, showCaret, handleOpenImage),
      )}
      {!onOpenImage && (
        <MediaLightboxModal item={localLightbox} onClose={() => setLocalLightbox(null)} />
      )}
    </div>
  );
});
