import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PromptAttachment, ToolMediaItem } from "@pilot/contracts";

const HOME_DIR = os.homedir();

export const PILOT_MEDIA_DIR = path.join(HOME_DIR, ".pilot", "media");
export const PILOT_ATTACHMENTS_DIR = path.join(PILOT_MEDIA_DIR, "attachments");
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_DIR_ROOTS: string[] = [
  path.join(HOME_DIR, ".pilot"),
  path.join(HOME_DIR, ".gemini", "antigravity-cli", "brain"),
  path.join(HOME_DIR, ".gemini", "antigravity", "brain"),
];

const ALLOWED_TMP_PREFIXES: string[] = ["/tmp/disbot", "/private/tmp/disbot"];

const EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function normalizeCandidatePath(rawInput: string): string | null {
  let candidate = rawInput.trim();
  if (!candidate) return null;
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(new URL(candidate).pathname);
    } catch {
      candidate = candidate.replace(/^file:\/\//, "");
    }
  }
  if (!path.isAbsolute(candidate)) return null;
  return candidate;
}

function isPathInsideAllowlist(realPath: string): boolean {
  const normalized = path.resolve(realPath);
  for (const root of ALLOWED_DIR_ROOTS) {
    let resolvedRoot = path.resolve(root);
    try {
      resolvedRoot = fs.realpathSync(root);
    } catch {
      // root may not exist yet
    }
    if (normalized === resolvedRoot || normalized.startsWith(resolvedRoot + path.sep)) {
      return true;
    }
  }
  for (const prefix of ALLOWED_TMP_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

export function resolveAllowedMediaFile(
  rawPath: string,
): { ok: true; realPath: string; mimeType: string } | { ok: false; status: number; error: string } {
  const normalized = normalizeCandidatePath(rawPath);
  if (!normalized) {
    return { ok: false, status: 400, error: "Invalid media path" };
  }

  const ext = path.extname(normalized).toLowerCase();
  const mimeType = EXT_TO_MIME[ext];
  if (!mimeType) {
    return { ok: false, status: 403, error: "Unsupported media file type" };
  }

  // Check lexical allowlist before touching disk so unauthorized probes always return 403
  if (!isPathInsideAllowlist(normalized)) {
    return { ok: false, status: 403, error: "Path outside allowlisted media directories" };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(normalized);
  } catch {
    return { ok: false, status: 404, error: "Media file not found" };
  }

  const realExt = path.extname(realPath).toLowerCase();
  const realMime = EXT_TO_MIME[realExt];
  if (!realMime || !isPathInsideAllowlist(realPath)) {
    return { ok: false, status: 403, error: "Resolved media path is not allowlisted" };
  }

  try {
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) {
      return { ok: false, status: 403, error: "Media path is not a regular file" };
    }
  } catch {
    return { ok: false, status: 404, error: "Media file not found" };
  }

  return { ok: true, realPath, mimeType: realMime };
}

export function toMediaUrl(absPath: string): string {
  return `/api/media?path=${encodeURIComponent(absPath)}`;
}

let lastPruneMs = 0;

function pruneOldMediaFiles(): void {
  const now = Date.now();
  if (now - lastPruneMs < 60_000) return;
  lastPruneMs = now;
  try {
    const files = fs
      .readdirSync(PILOT_MEDIA_DIR)
      .map((name) => {
        const full = path.join(PILOT_MEDIA_DIR, name);
        try {
          const st = fs.statSync(full);
          return { full, mtimeMs: st.mtimeMs, isFile: st.isFile() };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtimeMs: number; isFile: boolean } => Boolean(x?.isFile))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    // Retain up to 400 recent screenshots/media artifacts
    for (const stale of files.slice(400)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

export function saveBase64Media(
  base64Data: string,
  mimeType = "image/jpeg",
  prefix = "shot",
): { absPath: string; url: string; mimeType: string } | null {
  try {
    const cleanMime = mimeType.toLowerCase().split(";")[0]?.trim() || "image/jpeg";
    const ext = MIME_TO_EXT[cleanMime] ?? ".jpg";
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "shot";
    fs.mkdirSync(PILOT_MEDIA_DIR, { recursive: true });
    const fileName = `${safePrefix}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`;
    const absPath = path.join(PILOT_MEDIA_DIR, fileName);
    const cleaned = base64Data.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
    const buf = Buffer.from(cleaned, "base64");
    if (buf.length < 16) return null;
    fs.writeFileSync(absPath, buf);
    pruneOldMediaFiles();
    return { absPath, url: toMediaUrl(absPath), mimeType: cleanMime };
  } catch {
    return null;
  }
}

export function savePromptAttachment(input: {
  name?: string;
  mimeType: string;
  dataBase64: string;
}): PromptAttachment {
  const cleanMime =
    String(input.mimeType || "")
      .toLowerCase()
      .split(";")[0]
      ?.trim() || "";
  const ext = MIME_TO_EXT[cleanMime];
  if (!ext) {
    throw new Error(`Unsupported attachment MIME type: ${input.mimeType} (allowed: PNG, JPEG, WEBP, GIF)`);
  }
  const cleaned = String(input.dataBase64 || "")
    .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "")
    .trim();
  if (!cleaned) {
    throw new Error("Attachment dataBase64 is empty");
  }
  const buf = Buffer.from(cleaned, "base64");
  if (buf.length < 16) {
    throw new Error("Attachment image data is invalid or too small");
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`Attachment exceeds 15 MB limit (${Math.round(buf.length / (1024 * 1024))} MB)`);
  }
  fs.mkdirSync(PILOT_ATTACHMENTS_DIR, { recursive: true });
  const id = `att_${crypto.randomUUID().slice(0, 12)}`;
  const rawName = (input.name || "").trim();
  const safeName = rawName ? path.basename(rawName).slice(0, 80) : `${id}${ext}`;
  const fileName = `${id}${ext}`;
  const absPath = path.join(PILOT_ATTACHMENTS_DIR, fileName);
  fs.writeFileSync(absPath, buf);
  return {
    id,
    kind: "image",
    name: safeName,
    mimeType: cleanMime,
    url: toMediaUrl(absPath),
    filePath: absPath,
    sizeBytes: buf.length,
  };
}

export function loadPromptAttachmentData(
  att: PromptAttachment,
): { filePath: string; mimeType: string; dataBase64: string } | null {
  let candidate = att.filePath?.trim() || "";
  if (!candidate && att.url?.startsWith("/api/media?")) {
    try {
      const parsed = new URL(att.url, "http://127.0.0.1");
      candidate = parsed.searchParams.get("path") ?? "";
    } catch {
      candidate = "";
    }
  }
  if (!candidate) return null;
  const resolved = resolveAllowedMediaFile(candidate);
  if (!resolved.ok) return null;
  try {
    const buf = fs.readFileSync(resolved.realPath);
    if (buf.length === 0 || buf.length > MAX_ATTACHMENT_BYTES) return null;
    return {
      filePath: resolved.realPath,
      mimeType: att.mimeType || resolved.mimeType,
      dataBase64: buf.toString("base64"),
    };
  } catch {
    return null;
  }
}

export function extractToolMediaFromText(text: string, fallbackAlt?: string): ToolMediaItem[] {
  if (!text) return [];
  const items: ToolMediaItem[] = [];
  const seen = new Set<string>();

  const pushPath = (rawPath: string, alt?: string) => {
    const resolved = resolveAllowedMediaFile(rawPath);
    if (!resolved.ok) return;
    const url = toMediaUrl(resolved.realPath);
    if (seen.has(url)) return;
    seen.add(url);
    items.push({
      kind: "image",
      url,
      mimeType: resolved.mimeType,
      alt: alt || fallbackAlt || path.basename(resolved.realPath),
    });
  };

  // 1. Explicit [screenshot_media: /api/media?path=...] markers emitted by mcp-bridge
  const markerRe = /\[screenshot_media:\s*(\/api\/media\?path=[^\]\s]+)\]/g;
  for (const m of text.matchAll(markerRe)) {
    const rawUrl = m[1];
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl, "http://127.0.0.1");
      const p = parsed.searchParams.get("path");
      if (p) pushPath(p, fallbackAlt);
    } catch {
      // ignore
    }
  }
  // When mcp-bridge already emitted canonical [screenshot_media: ...] markers,
  // don't also append ACP's duplicate offloaded file:///.../media_0.jpg copy of the same frame.
  if (items.length > 0) return items;

  // 2. Offloaded file:// URIs (e.g., Antigravity ACP "[Resource offloaded to file:///.../media_0.jpg]")
  const fileUriRe = /file:\/\/(\/[^\s"'`\]<>)]+\.(?:jpe?g|png|webp|gif))/gi;
  for (const m of text.matchAll(fileUriRe)) {
    if (m[1]) pushPath(m[1], fallbackAlt);
  }

  // 3. Direct absolute image paths inside allowlisted roots
  const absPathRe = /(\/(?:Users|tmp|private\/tmp)[^\s"'`\]<>)]+\.(?:jpe?g|png|webp|gif))/gi;
  for (const m of text.matchAll(absPathRe)) {
    if (m[1]) pushPath(m[1], fallbackAlt);
  }

  return items;
}

export function extractToolMediaFromValue(
  value: unknown,
  fallbackAlt?: string,
  prefix = "tool",
): { media: ToolMediaItem[]; sanitizedText: string } {
  const items: ToolMediaItem[] = [];
  const seen = new Set<string>();

  const addItem = (item: ToolMediaItem) => {
    if (seen.has(item.url)) return;
    seen.add(item.url);
    items.push(item);
  };

  const textParts: string[] = [];

  const inspect = (node: unknown, depth = 0): void => {
    if (depth > 5 || node == null) return;
    if (typeof node === "string") {
      for (const m of extractToolMediaFromText(node, fallbackAlt)) addItem(m);
      textParts.push(node);
      return;
    }
    if (Array.isArray(node)) {
      const beforeCount = items.length;
      const deferredImages: unknown[] = [];
      for (const el of node) {
        if (el && typeof el === "object" && (el as Record<string, unknown>).type === "image") {
          deferredImages.push(el);
        } else {
          inspect(el, depth + 1);
        }
      }
      // Only materialize raw base64 image blocks if sibling text blocks didn't already carry [screenshot_media: ...]
      for (const imgEl of deferredImages) {
        if (items.length > beforeCount) {
          const obj = imgEl as Record<string, unknown>;
          if (typeof obj.url === "string" && obj.url.startsWith("/api/media?")) {
            inspect(imgEl, depth + 1);
          }
          continue;
        }
        inspect(imgEl, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      // Handle MCP/Claude/Codex image blocks:
      // { type: "image", data: "<base64>", mimeType: "image/jpeg" }
      // { type: "image", source: { type: "base64", data: "<base64>", media_type: "image/png" } }
      if (obj.type === "image") {
        let b64: string | undefined;
        let mime = "image/jpeg";
        if (typeof obj.data === "string" && obj.data.length > 32) {
          b64 = obj.data;
          if (typeof obj.mimeType === "string") mime = obj.mimeType;
          else if (typeof obj.media_type === "string") mime = obj.media_type;
        } else if (obj.source && typeof obj.source === "object") {
          const src = obj.source as Record<string, unknown>;
          if (typeof src.data === "string" && src.data.length > 32) {
            b64 = src.data;
            if (typeof src.media_type === "string") mime = src.media_type;
            else if (typeof src.mimeType === "string") mime = src.mimeType;
          }
        }
        if (b64) {
          const saved = saveBase64Media(b64, mime, prefix);
          if (saved) {
            addItem({
              kind: "image",
              url: saved.url,
              mimeType: saved.mimeType,
              alt: fallbackAlt || "Screenshot",
            });
            textParts.push(`[screenshot_media: ${saved.url}]`);
            return;
          }
        }
        if (typeof obj.url === "string" && obj.url.startsWith("/api/media?")) {
          addItem({
            kind: "image",
            url: obj.url,
            mimeType: typeof obj.mimeType === "string" ? obj.mimeType : "image/jpeg",
            alt: fallbackAlt || "Screenshot",
          });
          textParts.push(`[screenshot_media: ${obj.url}]`);
          return;
        }
      }
      if (obj.type === "text" && typeof obj.text === "string") {
        inspect(obj.text, depth + 1);
        return;
      }
      // Inspect nested fields (content, output, result, rawOutput, Path, path)
      if (Array.isArray(obj.content)) {
        inspect(obj.content, depth + 1);
        return;
      }
      if (typeof obj.Path === "string") {
        for (const m of extractToolMediaFromText(obj.Path, fallbackAlt)) addItem(m);
      }
      if (typeof obj.path === "string") {
        for (const m of extractToolMediaFromText(obj.path, fallbackAlt)) addItem(m);
      }
      try {
        const serialized = JSON.stringify(obj);
        for (const m of extractToolMediaFromText(serialized, fallbackAlt)) addItem(m);
        textParts.push(serialized);
      } catch {
        // ignore
      }
    }
  };

  inspect(value, 0);
  const sanitizedText = textParts.join("\n");
  return { media: items, sanitizedText };
}
