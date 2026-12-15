/**
 * Maps a click inside rendered Markdown preview HTML back to the exact character offset
 * in the raw Markdown source, and computes pixel-accurate caret Y inside a <textarea>.
 */

function stripMarkdownWithMap(raw: string, startOffset: number): {
  plain: string;
  toRaw: number[];
} {
  const plainChars: string[] = [];
  const toRaw: number[] = [];
  let i = startOffset;
  let lineStart = true;

  while (i < raw.length) {
    const ch = raw[i]!;

    // Skip block-level markdown prefixes at the start of a line (#, -, *, >, 1.)
    if (lineStart) {
      let j = i;
      while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j += 1;
      const heading = /^#{1,6}\s+/.exec(raw.slice(j));
      const quote = /^>\s?/.exec(raw.slice(j));
      const bullet = /^[-*•]\s+(?:\[[ xX]\]\s+)?/.exec(raw.slice(j));
      const ordered = /^\d+[.)]\s+/.exec(raw.slice(j));
      const fence = /^```[^\n]*$/.exec(raw.slice(j, raw.indexOf("\n", j) === -1 ? raw.length : raw.indexOf("\n", j)));
      if (fence) {
        const nl = raw.indexOf("\n", j);
        i = nl === -1 ? raw.length : nl + 1;
        continue;
      }
      const prefix = heading?.[0] ?? quote?.[0] ?? bullet?.[0] ?? ordered?.[0];
      if (prefix) {
        i = j + prefix.length;
        lineStart = false;
        continue;
      }
      lineStart = false;
    }

    if (ch === "\n") {
      plainChars.push(" ");
      toRaw.push(i);
      lineStart = true;
      i += 1;
      continue;
    }

    // Inline markdown links: [label](url) -> keep label characters mapped to raw positions
    if (ch === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(raw.slice(i));
      if (m) {
        const label = m[1]!;
        for (let k = 0; k < label.length; k += 1) {
          plainChars.push(label[k]!);
          toRaw.push(i + 1 + k);
        }
        i += m[0].length;
        continue;
      }
    }

    // Inline formatting delimiters: **, ~~, `, *
    if ((ch === "*" && raw[i + 1] === "*") || (ch === "~" && raw[i + 1] === "~")) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      i += 1;
      continue;
    }

    plainChars.push(ch);
    toRaw.push(i);
    i += 1;
  }

  // Collapse consecutive whitespace in plain text while preserving exact raw offsets
  const normChars: string[] = [];
  const normToRaw: number[] = [];
  let prevSpace = false;
  for (let k = 0; k < plainChars.length; k += 1) {
    const c = plainChars[k]!;
    const isWs = /\s/.test(c);
    if (isWs) {
      if (!prevSpace) {
        normChars.push(" ");
        normToRaw.push(toRaw[k]!);
        prevSpace = true;
      }
    } else {
      normChars.push(c);
      normToRaw.push(toRaw[k]!);
      prevSpace = false;
    }
  }

  return { plain: normChars.join(""), toRaw: normToRaw };
}

function normText(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export interface PreviewClickAnchor {
  caretOffset: number;
  clientY: number;
}

export function locateMarkdownClick(
  rawMd: string,
  clientX: number,
  clientY: number,
  targetEl: HTMLElement | null,
): PreviewClickAnchor {
  const fmMatch = /^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/.exec(rawMd);
  const bodyStart = fmMatch ? fmMatch[0].length : 0;

  let range: Range | null = null;
  if (typeof document.caretRangeFromPoint === "function") {
    range = document.caretRangeFromPoint(clientX, clientY);
  }

  const blockEl =
    (range?.startContainer instanceof Element
      ? range.startContainer
      : range?.startContainer?.parentElement
    )?.closest("p, li, h1, h2, h3, h4, blockquote, pre, td, th") ??
    targetEl?.closest("p, li, h1, h2, h3, h4, blockquote, pre, td, th") ??
    null;

  let blockFullText = "";
  let prefixLenInBlock = 0;
  let localBefore = "";
  let localAfter = "";

  if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
    const nodeText = range.startContainer.textContent ?? "";
    const off = range.startOffset;
    localBefore = nodeText.slice(Math.max(0, off - 24), off);
    localAfter = nodeText.slice(off, off + 24);
  }

  if (blockEl) {
    blockFullText = normText(blockEl.textContent ?? "");
    if (range && blockEl.contains(range.startContainer)) {
      try {
        const pre = document.createRange();
        pre.setStart(blockEl, 0);
        pre.setEnd(range.startContainer, range.startOffset);
        prefixLenInBlock = normText(pre.toString()).length;
        // Preserve trailing space right before caret if user clicked after a space
        if (/\s$/.test(pre.toString()) && prefixLenInBlock < blockFullText.length) {
          prefixLenInBlock += 1;
        }
      } catch {
        prefixLenInBlock = 0;
      }
    }
  }

  const { plain, toRaw } = stripMarkdownWithMap(rawMd, bodyStart);

  // 1. Best match: locate the exact clicked block in normalized plain text, then apply prefixLenInBlock
  if (blockFullText.length >= 4) {
    let blockIdx = plain.indexOf(blockFullText);
    if (blockIdx === -1 && blockFullText.length > 48) {
      // Try matching a window around the clicked position inside the block
      const winStart = Math.max(0, prefixLenInBlock - 24);
      const winSlice = blockFullText.slice(winStart, winStart + 48).trim();
      if (winSlice.length >= 6) {
        const hit = plain.indexOf(winSlice);
        if (hit !== -1) {
          const caretInPlain = Math.min(
            plain.length - 1,
            Math.max(0, hit + (prefixLenInBlock - winStart)),
          );
          return { caretOffset: toRaw[caretInPlain] ?? bodyStart, clientY };
        }
      }
      // Or try head of the block
      const head = blockFullText.slice(0, 36).trim();
      if (head.length >= 6) blockIdx = plain.indexOf(head);
    }

    if (blockIdx !== -1) {
      const caretInPlain = Math.min(
        plain.length - 1,
        Math.max(0, blockIdx + prefixLenInBlock),
      );
      return { caretOffset: toRaw[caretInPlain] ?? bodyStart, clientY };
    }
  }

  // 2. Direct fallback using text around caret inside the clicked text node
  const combined = normText(localBefore + localAfter);
  if (combined.length >= 4) {
    const idx = plain.indexOf(combined);
    if (idx !== -1) {
      const beforeLen = normText(localBefore).length;
      const caretInPlain = Math.min(plain.length - 1, Math.max(0, idx + beforeLen));
      return { caretOffset: toRaw[caretInPlain] ?? bodyStart, clientY };
    }
  }
  const beforeNorm = normText(localBefore);
  if (beforeNorm.length >= 4) {
    const idx = plain.indexOf(beforeNorm);
    if (idx !== -1) {
      const caretInPlain = Math.min(plain.length - 1, idx + beforeNorm.length);
      return { caretOffset: toRaw[caretInPlain] ?? bodyStart, clientY };
    }
  }
  const afterNorm = normText(localAfter);
  if (afterNorm.length >= 4) {
    const idx = plain.indexOf(afterNorm);
    if (idx !== -1) {
      return { caretOffset: toRaw[idx] ?? bodyStart, clientY };
    }
  }

  return { caretOffset: bodyStart, clientY };
}

/**
 * Measures the exact pixel Y offset of `caretOffset` inside a <textarea>,
 * accounting for wrapped lines and CJK glyph widths.
 */
function measureTextareaCaretY(ta: HTMLTextAreaElement, caretOffset: number): number {
  const style = window.getComputedStyle(ta);
  const mirror = document.createElement("div");
  mirror.style.position = "fixed";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.top = "-9999px";
  mirror.style.left = "-9999px";
  mirror.style.width = `${ta.clientWidth}px`;
  mirror.style.boxSizing = "border-box";
  mirror.style.font = style.font;
  mirror.style.fontFamily = style.fontFamily;
  mirror.style.fontSize = style.fontSize;
  mirror.style.lineHeight = style.lineHeight;
  mirror.style.letterSpacing = style.letterSpacing;
  mirror.style.padding = style.padding;
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.wordWrap = "break-word";
  mirror.style.overflowWrap = "break-word";

  const beforeText = ta.value.slice(0, caretOffset);
  mirror.textContent = beforeText;
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const y = marker.offsetTop;
  document.body.removeChild(mirror);
  return y;
}

export function autoSizeTextarea(ta: HTMLTextAreaElement | null): void {
  if (!ta) return;
  ta.style.height = "auto";
  ta.style.height = `${Math.max(420, ta.scrollHeight + 24)}px`;
}

/**
 * Focuses `ta`, places the caret at `anchor.caretOffset`, auto-sizes the textarea,
 * and scrolls the nearest `.ext-stage-body` so the clicked line lands right where the user clicked.
 */
export function applyCaretAnchorToTextarea(
  ta: HTMLTextAreaElement,
  anchor: PreviewClickAnchor,
): void {
  autoSizeTextarea(ta);
  const clamped = Math.max(0, Math.min(ta.value.length, anchor.caretOffset));
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(clamped, clamped);

  const caretYInTa = measureTextareaCaretY(ta, clamped);
  const scroller = ta.closest(".ext-stage-body") as HTMLElement | null;
  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const taRect = ta.getBoundingClientRect();
    const taTopInScroller = taRect.top - scrollerRect.top + scroller.scrollTop;
    const caretAbsY = taTopInScroller + caretYInTa;
    const desiredOffsetFromTop = Math.max(
      48,
      Math.min(scrollerRect.height - 80, anchor.clientY - scrollerRect.top),
    );
    scroller.scrollTop = Math.max(0, caretAbsY - desiredOffsetFromTop);
  }
}
