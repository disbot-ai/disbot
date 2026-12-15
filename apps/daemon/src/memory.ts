import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionHarness } from "./extensions.js";

export type MemoryScope = "shared" | "global" | "project";

export interface SharedMemorySyncStatus {
  canonicalPath: string;
  exists: boolean;
  updatedAt: number;
  sizeBytes: number;
  harnesses: Record<
    ExtensionHarness,
    {
      targetPath: string;
      linked: boolean;
      hasOwnFile: boolean;
      sizeBytes: number;
    }
  >;
}

export interface MemoryItem {
  id: string;
  name: string;
  description: string;
  category?: string; // e.g. feedback / project / user / reference / rule / summary
  harness: ExtensionHarness | "shared";
  scope: MemoryScope;
  filePath: string;
  projectKey?: string;
  projectLabel?: string;
  projectRoot?: string;
  isIndex?: boolean;
  updatedAt: number;
  sizeBytes: number;
}

export interface MemorySnapshot {
  shared: SharedMemorySyncStatus;
  items: MemoryItem[];
}

const HOME = os.homedir();
const SHARED_MEMORY_PATH = path.join(HOME, ".agents", "MEMORY.md");
const CLAUDE_JSON = path.join(HOME, ".claude.json");
const CLAUDE_PROJECTS_DIR = path.join(HOME, ".claude", "projects");
const CODEX_MEMORIES_DIR = path.join(HOME, ".codex", "memories");
const AGY_RULES_DIR = path.join(HOME, ".gemini", "config", "rules");

const GLOBAL_TARGETS: Record<ExtensionHarness, string> = {
  claude: path.join(HOME, ".claude", "CLAUDE.md"),
  codex: path.join(HOME, ".codex", "AGENTS.md"),
  antigravity: path.join(HOME, ".gemini", "config", "GEMINI.md"),
};

function encodeClaudeProjectKey(absPath: string): string {
  return absPath.replace(/[^A-Za-z0-9]/g, "-");
}

function buildClaudeProjectMap(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    if (fs.existsSync(CLAUDE_JSON)) {
      const doc = JSON.parse(fs.readFileSync(CLAUDE_JSON, "utf8")) as {
        projects?: Record<string, unknown>;
      };
      for (const projPath of Object.keys(doc.projects ?? {})) {
        const key = encodeClaudeProjectKey(projPath);
        if (!map.has(key)) map.set(key, projPath);
      }
    }
  } catch {
    // ignore malformed json
  }
  // Also scan direct children of ~/codex and ~ for Chinese / non-ASCII directory names
  for (const base of [path.join(HOME, "codex"), HOME]) {
    try {
      if (!fs.existsSync(base)) continue;
      for (const entry of fs.readdirSync(base)) {
        if (entry.startsWith(".")) continue;
        const full = path.join(base, entry);
        const key = encodeClaudeProjectKey(full);
        if (!map.has(key)) map.set(key, full);
      }
    } catch {
      // ignore
    }
  }
  return map;
}

function resolveClaudeProject(
  dirName: string,
  projMap: Map<string, string>,
): { projectLabel: string; projectRoot?: string } {
  const known = projMap.get(dirName);
  if (known) {
    const clean = known.replace(/\/+$/, "");
    const label = path.basename(clean) || clean;
    return {
      projectLabel: label,
      projectRoot: fs.existsSync(clean) ? clean : undefined,
    };
  }
  // Shorten Claude scratch workspaces cleanly
  if (dirName.includes("scratch-workspaces")) {
    const m = /(scratch-\d{4}-\d{2}-\d{2})/.exec(dirName);
    return { projectLabel: m ? `Claude ${m[1]}` : "Claude Scratch" };
  }
  // Fallback: strip leading -Users-<user>- prefix
  const homePrefix = `${encodeClaudeProjectKey(HOME)}-`;
  if (dirName.startsWith(homePrefix)) {
    const rest = dirName.slice(homePrefix.length).replace(/^codex-/, "");
    return { projectLabel: rest || "~" };
  }
  return { projectLabel: dirName.replace(/^-+/, "") };
}

function parseFrontmatter(mdText: string): {
  name?: string;
  description?: string;
  type?: string;
} {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(mdText);
  if (!m) return {};
  const lines = m[1]!.split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;
  let type: string | undefined;

  const stripQuotes = (raw: string) => {
    const s = raw.trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
    return s;
  };

  for (const line of lines) {
    const nm = /^\s*name\s*:\s*(.+)$/.exec(line);
    if (nm && !name) name = stripQuotes(nm[1]!);
    const dm = /^\s*description\s*:\s*(.+)$/.exec(line);
    if (dm && !description) description = stripQuotes(dm[1]!);
    const tm = /^\s*type\s*:\s*(.+)$/.exec(line);
    if (tm && !type) type = stripQuotes(tm[1]!);
  }
  return { name, description, type };
}

function extractFirstSnippet(mdText: string): string {
  const stripped = mdText.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, "");
  for (const rawLine of stripped.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^#+\s*/, "").replace(/^[-*]\s*/, "");
    if (line.length > 0) return line.slice(0, 140);
  }
  return "";
}

function isSymlinkTo(targetPath: string, canonicalPath: string): boolean {
  try {
    const lst = fs.lstatSync(targetPath);
    if (!lst.isSymbolicLink()) return false;
    if (!fs.existsSync(canonicalPath)) {
      const linkTarget = path.resolve(path.dirname(targetPath), fs.readlinkSync(targetPath));
      return linkTarget === path.resolve(canonicalPath);
    }
    return fs.realpathSync(targetPath) === fs.realpathSync(canonicalPath);
  } catch {
    return false;
  }
}

export function getSharedMemoryStatus(): SharedMemorySyncStatus {
  let exists = false;
  let updatedAt = 0;
  let sizeBytes = 0;
  if (fs.existsSync(SHARED_MEMORY_PATH)) {
    try {
      const st = fs.statSync(SHARED_MEMORY_PATH);
      exists = true;
      updatedAt = st.mtimeMs;
      sizeBytes = st.size;
    } catch {
      // ignore
    }
  }

  const harnesses = {} as SharedMemorySyncStatus["harnesses"];
  for (const h of ["claude", "codex", "antigravity"] as ExtensionHarness[]) {
    const targetPath = GLOBAL_TARGETS[h];
    const linked = isSymlinkTo(targetPath, SHARED_MEMORY_PATH);
    let hasOwnFile = false;
    let tSize = 0;
    if (!linked && fs.existsSync(targetPath)) {
      try {
        const st = fs.statSync(targetPath);
        tSize = st.size;
        hasOwnFile = st.size > 0;
      } catch {
        // ignore
      }
    }
    harnesses[h] = {
      targetPath,
      linked,
      hasOwnFile,
      sizeBytes: tSize,
    };
  }

  return {
    canonicalPath: SHARED_MEMORY_PATH,
    exists,
    updatedAt,
    sizeBytes,
    harnesses,
  };
}

export function listUnifiedMemories(): MemorySnapshot {
  const shared = getSharedMemoryStatus();
  const items: MemoryItem[] = [];

  // 1. Standalone non-linked global instruction files (only if non-empty & not symlinked to shared)
  for (const h of ["claude", "codex", "antigravity"] as ExtensionHarness[]) {
    const info = shared.harnesses[h];
    if (!info.linked && info.hasOwnFile) {
      try {
        const st = fs.statSync(info.targetPath);
        const head = fs.readFileSync(info.targetPath, "utf8").slice(0, 1500);
        items.push({
          id: `global:${h}`,
          name: path.basename(info.targetPath),
          description: extractFirstSnippet(head),
          category: "global",
          harness: h,
          scope: "global",
          filePath: info.targetPath,
          isIndex: true,
          updatedAt: st.mtimeMs,
          sizeBytes: st.size,
        });
      } catch {
        // ignore
      }
    }
  }

  // 2. Codex native memories (~/.codex/memories/*.md)
  if (fs.existsSync(CODEX_MEMORIES_DIR)) {
    try {
      for (const file of fs.readdirSync(CODEX_MEMORIES_DIR)) {
        if (!file.endsWith(".md")) continue;
        const full = path.join(CODEX_MEMORIES_DIR, file);
        const st = fs.statSync(full);
        if (!st.isFile() || st.size === 0) continue;
        const head = fs.readFileSync(full, "utf8").slice(0, 1500);
        const fm = parseFrontmatter(head);
        items.push({
          id: `codex:${file}`,
          name: fm.name || file.replace(/\.md$/i, ""),
          description: fm.description || extractFirstSnippet(head),
          category: fm.type || (file === "MEMORY.md" ? "index" : "summary"),
          harness: "codex",
          scope: "global",
          filePath: full,
          isIndex: file === "MEMORY.md",
          updatedAt: st.mtimeMs,
          sizeBytes: st.size,
        });
      }
    } catch {
      // ignore
    }
  }

  // 3. Antigravity global rules (~/.gemini/config/rules/*.md)
  if (fs.existsSync(AGY_RULES_DIR)) {
    try {
      for (const file of fs.readdirSync(AGY_RULES_DIR)) {
        if (!file.endsWith(".md")) continue;
        const full = path.join(AGY_RULES_DIR, file);
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        const head = fs.readFileSync(full, "utf8").slice(0, 1500);
        const fm = parseFrontmatter(head);
        items.push({
          id: `agy-rule:${file}`,
          name: fm.name || file.replace(/\.md$/i, ""),
          description: fm.description || extractFirstSnippet(head),
          category: fm.type || "rule",
          harness: "antigravity",
          scope: "global",
          filePath: full,
          updatedAt: st.mtimeMs,
          sizeBytes: st.size,
        });
      }
    } catch {
      // ignore
    }
  }

  // 4. Claude Code project memories (~/.claude/projects/*/memory/*.md)
  if (fs.existsSync(CLAUDE_PROJECTS_DIR)) {
    const projMap = buildClaudeProjectMap();
    try {
      for (const projDir of fs.readdirSync(CLAUDE_PROJECTS_DIR)) {
        const memDir = path.join(CLAUDE_PROJECTS_DIR, projDir, "memory");
        if (!fs.existsSync(memDir)) continue;
        let memStat: fs.Stats;
        try {
          memStat = fs.statSync(memDir);
        } catch {
          continue;
        }
        if (!memStat.isDirectory()) continue;

        const { projectLabel, projectRoot } = resolveClaudeProject(projDir, projMap);
        let files: string[] = [];
        try {
          files = fs.readdirSync(memDir);
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.endsWith(".md")) continue;
          const full = path.join(memDir, file);
          let st: fs.Stats;
          try {
            st = fs.statSync(full);
          } catch {
            continue;
          }
          if (!st.isFile()) continue;
          const head = fs.readFileSync(full, "utf8").slice(0, 1500);
          const fm = parseFrontmatter(head);
          const isIndex = file === "MEMORY.md";
          items.push({
            id: `claude:${projDir}:${file}`,
            name: isIndex ? `${projectLabel} · 索引` : fm.name || file.replace(/\.md$/i, ""),
            description: fm.description || extractFirstSnippet(head),
            category: fm.type || (isIndex ? "index" : "memory"),
            harness: "claude",
            scope: "project",
            filePath: full,
            projectKey: projDir,
            projectLabel,
            projectRoot,
            isIndex,
            updatedAt: st.mtimeMs,
            sizeBytes: st.size,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return { shared, items };
}

function isAllowedMemoryPath(filePath: string): boolean {
  const abs = path.resolve(filePath);
  if (!abs.endsWith(".md")) return false;
  if (abs === path.resolve(SHARED_MEMORY_PATH)) return true;
  if (Object.values(GLOBAL_TARGETS).some((t) => path.resolve(t) === abs)) return true;

  const allowedDirs = [CLAUDE_PROJECTS_DIR, CODEX_MEMORIES_DIR, AGY_RULES_DIR];
  return allowedDirs.some((dir) => {
    const resolvedDir = path.resolve(dir);
    return abs.startsWith(`${resolvedDir}${path.sep}`);
  });
}

export function readMemoryContent(filePath: string): string {
  if (!isAllowedMemoryPath(filePath)) {
    throw new Error("Invalid memory path");
  }
  if (!fs.existsSync(filePath)) {
    if (path.resolve(filePath) === path.resolve(SHARED_MEMORY_PATH)) {
      return [
        "# 全局共享记忆（Disbot Shared Memory）",
        "",
        "写在这里的偏好与规范会自动同步给已开启软链接的 Harness（Claude Code / Codex / Antigravity）。",
        "",
        "## 协作与沟通偏好",
        "- ",
        "",
        "## 开发与工程约定",
        "- ",
        "",
      ].join("\n");
    }
    throw new Error("Memory file not found");
  }
  return fs.readFileSync(filePath, "utf8");
}

export function saveMemoryContent(filePath: string, content: string): MemorySnapshot {
  if (!isAllowedMemoryPath(filePath)) {
    throw new Error("Invalid memory path");
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return listUnifiedMemories();
}

export function deleteMemoryFile(filePath: string): MemorySnapshot {
  if (!isAllowedMemoryPath(filePath)) {
    throw new Error("Invalid memory path");
  }
  const abs = path.resolve(filePath);
  if (
    abs === path.resolve(SHARED_MEMORY_PATH) ||
    Object.values(GLOBAL_TARGETS).some((t) => path.resolve(t) === abs)
  ) {
    throw new Error("全局核心记忆文件不可删除，请直接清空内容或解除软链接");
  }
  if (fs.existsSync(abs)) {
    fs.unlinkSync(abs);
  }
  return listUnifiedMemories();
}

function ensureSharedMemoryFileExists(): void {
  if (!fs.existsSync(SHARED_MEMORY_PATH)) {
    fs.mkdirSync(path.dirname(SHARED_MEMORY_PATH), { recursive: true });
    fs.writeFileSync(SHARED_MEMORY_PATH, readMemoryContent(SHARED_MEMORY_PATH), "utf8");
  }
}

export function syncSharedMemoryToHarness(opts: {
  targetHarness: ExtensionHarness;
  enabled: boolean;
}): MemorySnapshot {
  const targetPath = GLOBAL_TARGETS[opts.targetHarness];
  if (!targetPath) throw new Error("Unknown target harness");

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (opts.enabled) {
    ensureSharedMemoryFileExists();
    if (isSymlinkTo(targetPath, SHARED_MEMORY_PATH)) {
      return listUnifiedMemories();
    }
    if (fs.existsSync(targetPath) || isDanglingSymlink(targetPath)) {
      const lst = fs.lstatSync(targetPath);
      if (lst.isSymbolicLink()) {
        fs.unlinkSync(targetPath);
      } else {
        const existingText = fs.readFileSync(targetPath, "utf8").trim();
        if (existingText.length > 0) {
          // Preserve existing non-empty instructions: back up and append into shared memory
          fs.copyFileSync(targetPath, `${targetPath}.pre-disbot.bak`);
          const curShared = fs.readFileSync(SHARED_MEMORY_PATH, "utf8").trimEnd();
          const merged = `${curShared}\n\n<!-- Merged from ${path.basename(targetPath)} -->\n${existingText}\n`;
          fs.writeFileSync(SHARED_MEMORY_PATH, merged, "utf8");
        }
        fs.unlinkSync(targetPath);
      }
    }
    const rel = path.relative(path.dirname(targetPath), SHARED_MEMORY_PATH);
    fs.symlinkSync(rel, targetPath, "file");
  } else {
    if (isSymlinkTo(targetPath, SHARED_MEMORY_PATH)) {
      fs.unlinkSync(targetPath);
    } else if (fs.existsSync(targetPath)) {
      throw new Error("该路径不是共享软链接，为保护本地原厂文件已拒绝删除");
    }
  }

  return listUnifiedMemories();
}

function isDanglingSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function promoteMemoryToShared(opts: {
  filePath: string;
  title?: string;
}): { snapshot: MemorySnapshot; sharedPath: string } {
  if (!isAllowedMemoryPath(opts.filePath) || !fs.existsSync(opts.filePath)) {
    throw new Error("Source memory file not found");
  }
  ensureSharedMemoryFileExists();
  const raw = fs.readFileSync(opts.filePath, "utf8");
  const body = raw.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, "").trim();
  if (!body) throw new Error("源记忆内容为空");

  const heading = opts.title?.trim() || path.basename(opts.filePath, ".md");
  const existing = fs.readFileSync(SHARED_MEMORY_PATH, "utf8").trimEnd();
  const block = `\n\n## ${heading}\n\n${body}\n`;
  fs.writeFileSync(SHARED_MEMORY_PATH, `${existing}${block}`, "utf8");
  return { snapshot: listUnifiedMemories(), sharedPath: SHARED_MEMORY_PATH };
}

export function syncMemoryToProjectAgentsMd(opts: {
  filePath: string;
  projectRoot: string;
  title?: string;
}): { targetFile: string; snapshot: MemorySnapshot } {
  if (!isAllowedMemoryPath(opts.filePath) || !fs.existsSync(opts.filePath)) {
    throw new Error("Source memory file not found");
  }
  const resolvedRoot = path.resolve(opts.projectRoot);
  if (!resolvedRoot.startsWith(`${HOME}${path.sep}`) || !fs.existsSync(resolvedRoot)) {
    throw new Error("项目目录不存在或不可写入");
  }
  const raw = fs.readFileSync(opts.filePath, "utf8");
  const body = raw.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, "").trim();
  if (!body) throw new Error("源记忆内容为空");

  const targetFile = path.join(resolvedRoot, "AGENTS.md");
  const heading = opts.title?.trim() || path.basename(opts.filePath, ".md");
  const existing = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, "utf8").trimEnd() : "";
  const next = existing
    ? `${existing}\n\n## ${heading}\n\n${body}\n`
    : `# Project Memory & Instructions\n\n## ${heading}\n\n${body}\n`;
  fs.writeFileSync(targetFile, next, "utf8");
  return { targetFile, snapshot: listUnifiedMemories() };
}

export function createMemoryEntry(opts: {
  target: "shared" | "antigravity-rule";
  title: string;
  body: string;
  harnesses?: ExtensionHarness[];
}): { filePath: string; snapshot: MemorySnapshot } {
  const cleanTitle = opts.title.trim();
  const cleanBody = opts.body.trim();
  if (!cleanTitle || !cleanBody) {
    throw new Error("标题和内容不能为空");
  }

  if (opts.target === "shared") {
    ensureSharedMemoryFileExists();
    const existing = fs.readFileSync(SHARED_MEMORY_PATH, "utf8").trimEnd();
    fs.writeFileSync(SHARED_MEMORY_PATH, `${existing}\n\n## ${cleanTitle}\n\n${cleanBody}\n`, "utf8");
    for (const h of opts.harnesses ?? []) {
      syncSharedMemoryToHarness({ targetHarness: h, enabled: true });
    }
    return { filePath: SHARED_MEMORY_PATH, snapshot: listUnifiedMemories() };
  }

  const slug = cleanTitle
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5-_]+/g, "-")
    .replace(/^-+|-+$/g, "") || `rule-${Date.now()}`;
  fs.mkdirSync(AGY_RULES_DIR, { recursive: true });
  const rulePath = path.join(AGY_RULES_DIR, `${slug}.md`);
  fs.writeFileSync(rulePath, `# ${cleanTitle}\n\n${cleanBody}\n`, "utf8");
  return { filePath: rulePath, snapshot: listUnifiedMemories() };
}
