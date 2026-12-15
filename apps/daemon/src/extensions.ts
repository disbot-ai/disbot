import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ExtensionHarness = "claude" | "codex" | "antigravity";

export interface McpHarnessBinding {
  harness: ExtensionHarness | "disbot";
  scope: "global" | "project" | "builtin";
  configPath: string;
  projectPath?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  envMasked: Record<string, string>;
}

export interface UnifiedMcpServer {
  name: string;
  builtin?: boolean;
  transport: "stdio" | "http";
  summary: string;
  harnesses: Array<ExtensionHarness | "disbot">;
  bindings: McpHarnessBinding[];
}

export interface SkillHarnessBinding {
  harness: ExtensionHarness | "agents";
  path: string;
  isSymlink: boolean;
  resolvedPath: string;
}

export interface UnifiedSkill {
  name: string;
  description: string;
  canonicalPath: string;
  skillMdPath: string;
  harnesses: Array<ExtensionHarness | "agents">;
  bindings: SkillHarnessBinding[];
  updatedAt: number;
}

const HOME = os.homedir();
const CLAUDE_JSON = path.join(HOME, ".claude.json");
const CODEX_TOML = path.join(HOME, ".codex", "config.toml");
const AGY_MCP_JSON = path.join(HOME, ".gemini", "config", "mcp_config.json");
const GEMINI_SETTINGS = path.join(HOME, ".gemini", "settings.json");

const SKILL_ROOTS: Array<{ harness: ExtensionHarness | "agents"; dir: string }> = [
  { harness: "agents", dir: path.join(HOME, ".agents", "skills") },
  { harness: "claude", dir: path.join(HOME, ".claude", "skills") },
  { harness: "codex", dir: path.join(HOME, ".codex", "skills") },
  { harness: "antigravity", dir: path.join(HOME, ".gemini", "config", "skills") },
];

const SECRET_KEY_RE = /(key|token|secret|pass|auth|cookie|credential|private)/i;

function maskEnv(env: Record<string, unknown> | undefined): {
  envKeys: string[];
  envMasked: Record<string, string>;
} {
  if (!env || typeof env !== "object") return { envKeys: [], envMasked: {} };
  const envKeys: string[] = [];
  const envMasked: Record<string, string> = {};
  for (const [k, raw] of Object.entries(env)) {
    envKeys.push(k);
    const val = String(raw ?? "");
    if (SECRET_KEY_RE.test(k) && val.length > 0) {
      envMasked[k] = val.length <= 8 ? "••••••••" : `${val.slice(0, 4)}••••${val.slice(-3)}`;
    } else {
      envMasked[k] = val;
    }
  }
  return { envKeys, envMasked };
}

function summarizeBinding(b: {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
}): string {
  if (b.transport === "http" && b.url) return b.url;
  if (b.command) {
    const rest = (b.args ?? []).slice(0, 2).join(" ");
    return rest ? `${b.command} ${rest}` : b.command;
  }
  return b.transport;
}

// ── Minimal safe TOML reader/writer for Codex `[mcp_servers.<name>]` sections ──
interface RawCodexMcp {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

function parseTomlString(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return s;
}

function parseTomlStringArray(raw: string): string[] {
  const s = raw.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return [];
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    out.push((m[1] ?? m[2] ?? "").replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  }
  return out;
}

function parseCodexTomlMcps(text: string): Record<string, RawCodexMcp> {
  const result: Record<string, RawCodexMcp> = {};
  let currentServer: string | null = null;
  let inEnv = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      const sec = secMatch[1]!.trim();
      const envMatch = /^mcp_servers\.("[^"]+"|[^.]+)\.env$/.exec(sec);
      const srvMatch = /^mcp_servers\.("[^"]+"|[^.]+)$/.exec(sec);
      if (envMatch) {
        currentServer = parseTomlString(envMatch[1]!);
        inEnv = true;
        result[currentServer] ??= {};
        result[currentServer]!.env ??= {};
      } else if (srvMatch) {
        currentServer = parseTomlString(srvMatch[1]!);
        inEnv = false;
        result[currentServer] ??= {};
      } else {
        currentServer = null;
        inEnv = false;
      }
      continue;
    }

    if (!currentServer) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = parseTomlString(line.slice(0, eq));
    const val = line.slice(eq + 1).trim();
    const entry = result[currentServer]!;

    if (inEnv) {
      entry.env ??= {};
      entry.env[key] = parseTomlString(val);
    } else if (key === "command") {
      entry.command = parseTomlString(val);
    } else if (key === "url") {
      entry.url = parseTomlString(val);
    } else if (key === "args") {
      entry.args = parseTomlStringArray(val);
    }
  }
  return result;
}

function tomlEscape(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function removeCodexTomlMcp(text: string, name: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      const sec = secMatch[1]!.trim();
      const target = `mcp_servers.${name}`;
      const targetQuoted = `mcp_servers."${name}"`;
      if (
        sec === target ||
        sec === `${target}.env` ||
        sec === targetQuoted ||
        sec === `${targetQuoted}.env`
      ) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

function upsertCodexTomlMcp(
  name: string,
  spec: { transport: "stdio" | "http"; command?: string; args?: string[]; url?: string; env?: Record<string, string> },
): void {
  fs.mkdirSync(path.dirname(CODEX_TOML), { recursive: true });
  const existing = fs.existsSync(CODEX_TOML) ? fs.readFileSync(CODEX_TOML, "utf8") : "";
  const cleaned = removeCodexTomlMcp(existing, name).trimEnd();
  const safeSec = /^[A-Za-z0-9_-]+$/.test(name) ? name : tomlEscape(name);

  const block: string[] = [`[mcp_servers.${safeSec}]`];
  if (spec.transport === "http" && spec.url) {
    block.push(`url = ${tomlEscape(spec.url)}`);
  } else {
    if (spec.command) block.push(`command = ${tomlEscape(spec.command)}`);
    if (spec.args && spec.args.length > 0) {
      block.push(`args = [${spec.args.map(tomlEscape).join(", ")}]`);
    }
  }
  if (spec.env && Object.keys(spec.env).length > 0) {
    block.push("");
    block.push(`[mcp_servers.${safeSec}.env]`);
    for (const [k, v] of Object.entries(spec.env)) {
      const safeK = /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlEscape(k);
      block.push(`${safeK} = ${tomlEscape(v)}`);
    }
  }

  const next = `${cleaned}\n\n${block.join("\n")}\n`;
  fs.writeFileSync(CODEX_TOML, next, "utf8");
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function upsertJsonMcp(
  filePath: string,
  name: string,
  spec: { transport: "stdio" | "http"; command?: string; args?: string[]; url?: string; env?: Record<string, string> },
  style: "claude" | "antigravity" = "claude",
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const doc = readJsonSafe(filePath);
  const servers =
    doc.mcpServers && typeof doc.mcpServers === "object"
      ? { ...(doc.mcpServers as Record<string, unknown>) }
      : {};
  const entry: Record<string, unknown> =
    spec.transport === "http" && spec.url
      ? style === "antigravity"
        ? { url: spec.url }
        : { type: "http", url: spec.url }
      : {
          command: spec.command ?? "",
          args: spec.args ?? [],
          ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {}),
        };
  servers[name] = entry;
  doc.mcpServers = servers;
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function deleteJsonMcp(filePath: string, name: string, includeProjects = false): void {
  if (!fs.existsSync(filePath)) return;
  const doc = readJsonSafe(filePath);
  let changed = false;
  if (doc.mcpServers && typeof doc.mcpServers === "object") {
    const servers = { ...(doc.mcpServers as Record<string, unknown>) };
    if (name in servers) {
      delete servers[name];
      doc.mcpServers = servers;
      changed = true;
    }
  }
  if (includeProjects && doc.projects && typeof doc.projects === "object") {
    const projects = { ...(doc.projects as Record<string, Record<string, unknown>>) };
    for (const [projPath, pObj] of Object.entries(projects)) {
      if (pObj?.mcpServers && typeof pObj.mcpServers === "object") {
        const pMcps = { ...(pObj.mcpServers as Record<string, unknown>) };
        if (name in pMcps) {
          delete pMcps[name];
          projects[projPath] = { ...pObj, mcpServers: pMcps };
          changed = true;
        }
      }
    }
    if (changed) doc.projects = projects;
  }
  if (changed) {
    fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  }
}

export function listUnifiedMcpServers(): UnifiedMcpServer[] {
  const byName = new Map<string, McpHarnessBinding[]>();

  const addBinding = (name: string, b: McpHarnessBinding) => {
    const arr = byName.get(name) ?? [];
    arr.push(b);
    byName.set(name, arr);
  };

  // 0. Disbot Built-in Surface MCP (shared across all 3 harnesses automatically)
  addBinding("disbot-browser", {
    harness: "disbot",
    scope: "builtin",
    configPath: "Disbot Built-in Bridge",
    transport: "http",
    url: "http://127.0.0.1:4310/mcp/surfaces",
    envKeys: [],
    envMasked: {},
  });

  // 1. Claude Code (~/.claude.json)
  const claudeDoc = readJsonSafe(CLAUDE_JSON);
  const claudeTop = (claudeDoc.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, cfg] of Object.entries(claudeTop)) {
    if (!cfg || typeof cfg !== "object") continue;
    const url = typeof cfg.url === "string" ? cfg.url : undefined;
    const command = typeof cfg.command === "string" ? cfg.command : undefined;
    const args = Array.isArray(cfg.args) ? cfg.args.map(String) : undefined;
    const { envKeys, envMasked } = maskEnv(cfg.env as Record<string, unknown> | undefined);
    addBinding(name, {
      harness: "claude",
      scope: "global",
      configPath: CLAUDE_JSON,
      transport: url ? "http" : "stdio",
      command,
      args,
      url,
      envKeys,
      envMasked,
    });
  }
  const claudeProjects = (claudeDoc.projects ?? {}) as Record<string, Record<string, unknown>>;
  for (const [projPath, pObj] of Object.entries(claudeProjects)) {
    const pMcps = (pObj?.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
    for (const [name, cfg] of Object.entries(pMcps)) {
      if (!cfg || typeof cfg !== "object") continue;
      const url = typeof cfg.url === "string" ? cfg.url : undefined;
      const command = typeof cfg.command === "string" ? cfg.command : undefined;
      const args = Array.isArray(cfg.args) ? cfg.args.map(String) : undefined;
      const { envKeys, envMasked } = maskEnv(cfg.env as Record<string, unknown> | undefined);
      addBinding(name, {
        harness: "claude",
        scope: "project",
        configPath: CLAUDE_JSON,
        projectPath: projPath,
        transport: url ? "http" : "stdio",
        command,
        args,
        url,
        envKeys,
        envMasked,
      });
    }
  }

  // 2. Codex (~/.codex/config.toml)
  if (fs.existsSync(CODEX_TOML)) {
    try {
      const codexMap = parseCodexTomlMcps(fs.readFileSync(CODEX_TOML, "utf8"));
      for (const [name, cfg] of Object.entries(codexMap)) {
        const { envKeys, envMasked } = maskEnv(cfg.env);
        addBinding(name, {
          harness: "codex",
          scope: "global",
          configPath: CODEX_TOML,
          transport: cfg.url ? "http" : "stdio",
          command: cfg.command,
          args: cfg.args,
          url: cfg.url,
          envKeys,
          envMasked,
        });
      }
    } catch {
      // ignore parse errors
    }
  }

  // 3. Antigravity (~/.gemini/config/mcp_config.json — official global config, plus legacy ~/.gemini/settings.json)
  const agySeen = new Set<string>();
  for (const agyFile of [AGY_MCP_JSON, GEMINI_SETTINGS]) {
    const doc = readJsonSafe(agyFile);
    const mcps = (doc.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
    for (const [name, cfg] of Object.entries(mcps)) {
      if (!cfg || typeof cfg !== "object") continue;
      if (agyFile === GEMINI_SETTINGS && agySeen.has(name)) continue;
      agySeen.add(name);
      const url =
        typeof cfg.url === "string"
          ? cfg.url
          : typeof cfg.serverUrl === "string"
            ? cfg.serverUrl
            : typeof cfg.httpUrl === "string"
              ? cfg.httpUrl
              : undefined;
      const command = typeof cfg.command === "string" ? cfg.command : undefined;
      const args = Array.isArray(cfg.args) ? cfg.args.map(String) : undefined;
      const { envKeys, envMasked } = maskEnv(cfg.env as Record<string, unknown> | undefined);
      addBinding(name, {
        harness: "antigravity",
        scope: "global",
        configPath: agyFile,
        transport: url ? "http" : "stdio",
        command,
        args,
        url,
        envKeys,
        envMasked,
      });
    }
  }

  const out: UnifiedMcpServer[] = [];
  for (const [name, bindings] of byName.entries()) {
    const primary = bindings[0]!;
    const harnesses = [...new Set(bindings.map((b) => b.harness))];
    out.push({
      name,
      builtin: name === "disbot-browser",
      transport: primary.transport,
      summary: summarizeBinding(primary),
      harnesses,
      bindings,
    });
  }

  return out.sort((a, b) => {
    if (a.builtin && !b.builtin) return -1;
    if (!a.builtin && b.builtin) return 1;
    if (a.harnesses.length !== b.harnesses.length) return b.harnesses.length - a.harnesses.length;
    return a.name.localeCompare(b.name);
  });
}

function findRawMcpSpec(cleanName: string): {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
} | null {
  const claudeDoc = readJsonSafe(CLAUDE_JSON);
  let claudeCfg = (claudeDoc.mcpServers as Record<string, Record<string, unknown>> | undefined)?.[
    cleanName
  ];
  if (!claudeCfg && claudeDoc.projects && typeof claudeDoc.projects === "object") {
    for (const pObj of Object.values(claudeDoc.projects as Record<string, Record<string, unknown>>)) {
      const pMcps = pObj?.mcpServers as Record<string, Record<string, unknown>> | undefined;
      if (pMcps?.[cleanName]) {
        claudeCfg = pMcps[cleanName];
        break;
      }
    }
  }
  if (claudeCfg) {
    return {
      transport: typeof claudeCfg.url === "string" ? "http" : "stdio",
      command: typeof claudeCfg.command === "string" ? claudeCfg.command : undefined,
      args: Array.isArray(claudeCfg.args) ? claudeCfg.args.map(String) : undefined,
      url: typeof claudeCfg.url === "string" ? claudeCfg.url : undefined,
      env:
        claudeCfg.env && typeof claudeCfg.env === "object"
          ? Object.fromEntries(
              Object.entries(claudeCfg.env as Record<string, unknown>).map(([k, v]) => [
                k,
                String(v ?? ""),
              ]),
            )
          : undefined,
    };
  }
  if (fs.existsSync(CODEX_TOML)) {
    const codexCfg = parseCodexTomlMcps(fs.readFileSync(CODEX_TOML, "utf8"))[cleanName];
    if (codexCfg) {
      return {
        transport: codexCfg.url ? "http" : "stdio",
        command: codexCfg.command,
        args: codexCfg.args,
        url: codexCfg.url,
        env: codexCfg.env,
      };
    }
  }
  for (const agyFile of [AGY_MCP_JSON, GEMINI_SETTINGS]) {
    const gemDoc = readJsonSafe(agyFile);
    const gemCfg = (gemDoc.mcpServers as Record<string, Record<string, unknown>> | undefined)?.[
      cleanName
    ];
    if (gemCfg) {
      const url =
        typeof gemCfg.url === "string"
          ? gemCfg.url
          : typeof gemCfg.serverUrl === "string"
            ? gemCfg.serverUrl
            : typeof gemCfg.httpUrl === "string"
              ? gemCfg.httpUrl
              : undefined;
      return {
        transport: url ? "http" : "stdio",
        command: typeof gemCfg.command === "string" ? gemCfg.command : undefined,
        args: Array.isArray(gemCfg.args) ? gemCfg.args.map(String) : undefined,
        url,
        env:
          gemCfg.env && typeof gemCfg.env === "object"
            ? Object.fromEntries(
                Object.entries(gemCfg.env as Record<string, unknown>).map(([k, v]) => [
                  k,
                  String(v ?? ""),
                ]),
              )
            : undefined,
      };
    }
  }
  return null;
}

export function upsertMcpServer(opts: {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  preserveExistingEnv?: boolean;
  harnesses: ExtensionHarness[];
}): UnifiedMcpServer[] {
  const cleanName = opts.name.trim();
  if (!cleanName || cleanName === "disbot-browser") {
    throw new Error("Invalid MCP server name");
  }
  let mergedEnv = opts.env;
  if (opts.preserveExistingEnv) {
    const existing = findRawMcpSpec(cleanName)?.env;
    if (existing || opts.env) {
      mergedEnv = { ...(existing ?? {}), ...(opts.env ?? {}) };
    }
  }
  const finalSpec = { ...opts, env: mergedEnv };
  for (const h of opts.harnesses) {
    if (h === "claude") upsertJsonMcp(CLAUDE_JSON, cleanName, finalSpec, "claude");
    else if (h === "codex") upsertCodexTomlMcp(cleanName, finalSpec);
    else if (h === "antigravity") upsertJsonMcp(AGY_MCP_JSON, cleanName, finalSpec, "antigravity");
  }
  return listUnifiedMcpServers();
}

export function syncMcpServerToHarness(opts: {
  name: string;
  targetHarness: ExtensionHarness;
  enabled: boolean;
}): UnifiedMcpServer[] {
  const cleanName = opts.name.trim();
  if (!cleanName || cleanName === "disbot-browser") {
    throw new Error("Built-in server cannot be modified");
  }
  if (!opts.enabled) {
    if (opts.targetHarness === "claude") deleteJsonMcp(CLAUDE_JSON, cleanName);
    else if (opts.targetHarness === "codex" && fs.existsSync(CODEX_TOML)) {
      const next = removeCodexTomlMcp(fs.readFileSync(CODEX_TOML, "utf8"), cleanName);
      fs.writeFileSync(CODEX_TOML, next, "utf8");
    } else if (opts.targetHarness === "antigravity") {
      deleteJsonMcp(AGY_MCP_JSON, cleanName);
      deleteJsonMcp(GEMINI_SETTINGS, cleanName);
    }
    return listUnifiedMcpServers();
  }

  // Locate unmasked source spec from an existing harness so env secrets transfer intact locally
  const spec = findRawMcpSpec(cleanName);
  if (!spec) throw new Error(`Source configuration for MCP server "${cleanName}" not found`);
  return upsertMcpServer({ name: cleanName, ...spec, harnesses: [opts.targetHarness] });
}

export function syncMcpServersBatch(opts: {
  names: string[];
  targetHarness: ExtensionHarness;
  enabled: boolean;
}): { servers: UnifiedMcpServer[]; syncedCount: number; errors: string[] } {
  let syncedCount = 0;
  const errors: string[] = [];
  for (const rawName of opts.names) {
    const cleanName = rawName.trim();
    if (!cleanName || cleanName === "disbot-browser") continue;
    try {
      syncMcpServerToHarness({
        name: cleanName,
        targetHarness: opts.targetHarness,
        enabled: opts.enabled,
      });
      syncedCount += 1;
    } catch (err) {
      errors.push(`${cleanName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { servers: listUnifiedMcpServers(), syncedCount, errors };
}

export function deleteMcpServer(name: string): UnifiedMcpServer[] {
  const cleanName = name.trim();
  if (!cleanName || cleanName === "disbot-browser") {
    throw new Error("内置 MCP Server 不可删除");
  }
  deleteJsonMcp(CLAUDE_JSON, cleanName, true);
  if (fs.existsSync(CODEX_TOML)) {
    const existing = fs.readFileSync(CODEX_TOML, "utf8");
    const next = removeCodexTomlMcp(existing, cleanName);
    if (next !== existing) {
      fs.writeFileSync(CODEX_TOML, next, "utf8");
    }
  }
  deleteJsonMcp(AGY_MCP_JSON, cleanName, false);
  deleteJsonMcp(GEMINI_SETTINGS, cleanName, false);
  return listUnifiedMcpServers();
}

// ── Skills Scanner & Cross-Harness Symlink Reuse ──────────────────────────────
function parseSkillFrontmatter(mdText: string): { name?: string; description?: string } {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(mdText);
  if (!m) return {};
  const fm = m[1]!;
  let name: string | undefined;
  let description: string | undefined;
  const lines = fm.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const nm = /^name\s*:\s*(.+)$/.exec(line);
    if (nm) {
      name = parseTomlString(nm[1]!);
      continue;
    }
    const dm = /^description\s*:\s*(.*)$/.exec(line);
    if (dm) {
      const inline = dm[1]!.trim();
      if (inline && inline !== "|" && inline !== ">") {
        description = parseTomlString(inline);
      } else {
        const block: string[] = [];
        while (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!)) {
          block.push(lines[++i]!.trim());
        }
        description = block.join(" ").trim();
      }
    }
  }
  return { name, description };
}

export function listUnifiedSkills(): UnifiedSkill[] {
  const byName = new Map<
    string,
    {
      name: string;
      description: string;
      canonicalPath: string;
      skillMdPath: string;
      bindings: SkillHarnessBinding[];
      updatedAt: number;
    }
  >();

  for (const root of SKILL_ROOTS) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root.dir);
    } catch {
      continue;
    }
    for (const entryName of entries) {
      if (entryName.startsWith(".")) continue;
      const entryPath = path.join(root.dir, entryName);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(entryPath);
      } catch {
        continue;
      }
      const isSymlink = lstat.isSymbolicLink();
      let resolvedPath = entryPath;
      try {
        resolvedPath = fs.realpathSync(entryPath);
      } catch {
        continue; // broken symlink
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolvedPath);
      } catch {
        continue;
      }
      if (!stat.isDirectory()) continue;
      const skillMd = path.join(resolvedPath, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;

      let fm: { name?: string; description?: string } = {};
      let mtimeMs = stat.mtimeMs;
      try {
        const mdStat = fs.statSync(skillMd);
        mtimeMs = mdStat.mtimeMs;
        const head = fs.readFileSync(skillMd, "utf8").slice(0, 2048);
        fm = parseSkillFrontmatter(head);
      } catch {
        // ignore
      }

      const key = entryName;
      const existing = byName.get(key);
      const binding: SkillHarnessBinding = {
        harness: root.harness,
        path: entryPath,
        isSymlink,
        resolvedPath,
      };
      if (existing) {
        if (!existing.bindings.some((b) => b.harness === root.harness)) {
          existing.bindings.push(binding);
        }
        if (!existing.description && fm.description) existing.description = fm.description;
        if (root.harness === "agents") {
          existing.canonicalPath = resolvedPath;
          existing.skillMdPath = skillMd;
        }
        if (mtimeMs > existing.updatedAt) existing.updatedAt = mtimeMs;
      } else {
        byName.set(key, {
          name: fm.name || entryName,
          description: fm.description || "",
          canonicalPath: resolvedPath,
          skillMdPath: skillMd,
          bindings: [binding],
          updatedAt: mtimeMs,
        });
      }
    }
  }

  return [...byName.values()]
    .map((item) => ({
      name: item.name,
      description: item.description,
      canonicalPath: item.canonicalPath,
      skillMdPath: item.skillMdPath,
      harnesses: [...new Set(item.bindings.map((b) => b.harness))],
      bindings: item.bindings,
      updatedAt: item.updatedAt,
    }))
    .sort((a, b) => {
      if (a.harnesses.length !== b.harnesses.length) return b.harnesses.length - a.harnesses.length;
      return a.name.localeCompare(b.name);
    });
}

function isAllowedSkillPath(filePath: string): boolean {
  try {
    const resolved = fs.realpathSync(filePath);
    return SKILL_ROOTS.some((r) => {
      if (!fs.existsSync(r.dir)) return false;
      const rootReal = fs.realpathSync(r.dir);
      return resolved === rootReal || resolved.startsWith(`${rootReal}${path.sep}`);
    });
  } catch {
    return false;
  }
}

export function readSkillMarkdown(skillMdPath: string): string {
  if (!skillMdPath.endsWith("SKILL.md") || !isAllowedSkillPath(skillMdPath)) {
    throw new Error("Invalid skill path");
  }
  return fs.readFileSync(skillMdPath, "utf8");
}

export function saveSkillMarkdown(skillMdPath: string, content: string): void {
  if (!skillMdPath.endsWith("SKILL.md") || !isAllowedSkillPath(skillMdPath)) {
    throw new Error("Invalid skill path");
  }
  fs.writeFileSync(skillMdPath, content, "utf8");
}

export function syncSkillToHarness(opts: {
  skillName: string;
  canonicalPath: string;
  targetHarness: ExtensionHarness;
  enabled: boolean;
}): UnifiedSkill[] {
  const dirName = path.basename(opts.canonicalPath);
  if (!dirName || dirName.includes("..") || dirName.includes(path.sep)) {
    throw new Error("Invalid skill directory name");
  }
  const targetRoot = SKILL_ROOTS.find((r) => r.harness === opts.targetHarness);
  if (!targetRoot) throw new Error("Unknown target harness");

  fs.mkdirSync(targetRoot.dir, { recursive: true });
  const linkPath = path.join(targetRoot.dir, dirName);

  if (opts.enabled) {
    if (!fs.existsSync(opts.canonicalPath) || !isAllowedSkillPath(opts.canonicalPath)) {
      throw new Error("Invalid canonical skill path");
    }
    if (!fs.existsSync(linkPath)) {
      const rel = path.relative(targetRoot.dir, opts.canonicalPath);
      fs.symlinkSync(rel, linkPath, "dir");
    }
  } else if (fs.existsSync(linkPath)) {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink()) {
      fs.unlinkSync(linkPath);
    } else {
      throw new Error("该目录下是实体文件而非软链接，为防止误删请在访达中手动移除");
    }
  }

  return listUnifiedSkills();
}

export function syncSkillsBatch(opts: {
  items: Array<{ skillName: string; canonicalPath: string }>;
  targetHarness: ExtensionHarness;
  enabled: boolean;
}): { skills: UnifiedSkill[]; syncedCount: number; errors: string[] } {
  let syncedCount = 0;
  const errors: string[] = [];
  for (const item of opts.items) {
    try {
      syncSkillToHarness({
        skillName: item.skillName,
        canonicalPath: item.canonicalPath,
        targetHarness: opts.targetHarness,
        enabled: opts.enabled,
      });
      syncedCount += 1;
    } catch (err) {
      errors.push(`${item.skillName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { skills: listUnifiedSkills(), syncedCount, errors };
}

export function createNewSkill(opts: {
  slug: string;
  description: string;
  body: string;
  harnesses: ExtensionHarness[];
}): { skill: UnifiedSkill; skills: UnifiedSkill[] } {
  const slug = opts.slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) throw new Error("Skill 名称不能为空（请使用英文/数字/短横线）");

  const canonicalDir = path.join(HOME, ".agents", "skills", slug);
  fs.mkdirSync(canonicalDir, { recursive: true });
  const mdPath = path.join(canonicalDir, "SKILL.md");
  const content = [
    "---",
    `name: ${slug}`,
    `description: ${opts.description.trim() || `${slug} custom skill`}`,
    "---",
    "",
    opts.body.trim() || `# ${slug}\n\nDescribe when and how Agents should follow this skill.`,
    "",
  ].join("\n");
  fs.writeFileSync(mdPath, content, "utf8");

  for (const h of opts.harnesses) {
    syncSkillToHarness({
      skillName: slug,
      canonicalPath: canonicalDir,
      targetHarness: h,
      enabled: true,
    });
  }
  const skills = listUnifiedSkills();
  const created = skills.find((s) => path.basename(s.canonicalPath) === slug) ?? skills[0]!;
  return { skill: created, skills };
}

export function deleteSkill(canonicalPath: string): UnifiedSkill[] {
  if (!canonicalPath || !isAllowedSkillPath(canonicalPath)) {
    throw new Error("无效的 Skill 目录路径");
  }
  const resolvedTarget = fs.realpathSync(canonicalPath);

  // Never allow deleting a root skills directory itself — must be a direct child skill directory containing SKILL.md
  const isDirectSkillChild = SKILL_ROOTS.some((r) => {
    if (!fs.existsSync(r.dir)) return false;
    const rootReal = fs.realpathSync(r.dir);
    return path.dirname(resolvedTarget) === rootReal && resolvedTarget !== rootReal;
  });
  if (!isDirectSkillChild || !fs.existsSync(path.join(resolvedTarget, "SKILL.md"))) {
    throw new Error("仅允许删除包含 SKILL.md 的单个 Skill 目录");
  }

  // First remove any symlinks across all skill roots pointing to this Skill
  for (const root of SKILL_ROOTS) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root.dir);
    } catch {
      continue;
    }
    for (const entryName of entries) {
      const entryPath = path.join(root.dir, entryName);
      try {
        const lst = fs.lstatSync(entryPath);
        if (!lst.isSymbolicLink()) continue;
        const linkReal = fs.realpathSync(entryPath);
        if (linkReal === resolvedTarget) {
          fs.unlinkSync(entryPath);
        }
      } catch {
        // ignore broken symlinks
      }
    }
  }

  // Also remove any remaining real copy with the same folder name in other roots? No — only remove the targeted canonical directory safely!
  if (fs.existsSync(resolvedTarget)) {
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
  }

  return listUnifiedSkills();
}
