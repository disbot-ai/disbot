import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { session, type CookiesSetDetails } from "electron";
import { DISBOT_USER_PARTITION } from "./browserKernel.js";

const execFileAsync = promisify(execFile);

export interface BrowserImportProfile {
  id: string;
  label: string;
  email?: string;
}

export interface BrowserImportSourceInfo {
  id: string;
  name: string;
  engine: "chromium" | "safari";
  installed: boolean;
  profiles: BrowserImportProfile[];
}

export interface BrowserImportOutcome {
  ok: boolean;
  sourceId: string;
  sourceName: string;
  imported: number;
  skipped: number;
  error?: string;
}

interface ImportedCookie {
  url: string;
  name: string;
  value: string;
  domain: string | undefined;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate: number | undefined;
  sameSite: "unspecified" | "no_restriction" | "lax" | "strict";
}

interface ChromiumSourceDef {
  id: string;
  name: string;
  keychainService: string;
  keychainAccount: string;
  macSegments: string[];
}

const CHROMIUM_SOURCES: ChromiumSourceDef[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    keychainService: "Chrome Safe Storage",
    keychainAccount: "Chrome",
    macSegments: ["Google", "Chrome"],
  },
  {
    id: "arc",
    name: "Arc",
    keychainService: "Arc Safe Storage",
    keychainAccount: "Arc",
    macSegments: ["Arc", "User Data"],
  },
  {
    id: "brave",
    name: "Brave",
    keychainService: "Brave Safe Storage",
    keychainAccount: "Brave",
    macSegments: ["BraveSoftware", "Brave-Browser"],
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    keychainService: "Microsoft Edge Safe Storage",
    keychainAccount: "Microsoft Edge",
    macSegments: ["Microsoft Edge"],
  },
  {
    id: "chromium",
    name: "Chromium",
    keychainService: "Chromium Safe Storage",
    keychainAccount: "Chromium",
    macSegments: ["Chromium"],
  },
  {
    id: "vivaldi",
    name: "Vivaldi",
    keychainService: "Vivaldi Safe Storage",
    keychainAccount: "Vivaldi",
    macSegments: ["Vivaldi"],
  },
];

const KEY_SALT = "saltysalt";
const KEY_LENGTH = 16;
const MAC_KEY_ITERATIONS = 1003;
const AES_CBC_IV = Buffer.alloc(16, 0x20);
const WEBKIT_EPOCH_OFFSET_SECONDS = 11_644_473_600;
const APPLE_EPOCH_OFFSET_SECONDS = 978_307_200;

function bareHost(host: string): string {
  return host.startsWith(".") ? host.slice(1) : host;
}

function cookieScope(host: string, cookiePath: string, secure: boolean): {
  url: string;
  domain: string | undefined;
} {
  const isDomainCookie = host.startsWith(".");
  const unwrapped = bareHost(host);
  const authority =
    unwrapped.includes(":") && !(unwrapped.startsWith("[") && unwrapped.endsWith("]"))
      ? `[${unwrapped}]`
      : unwrapped;
  const safePath = cookiePath.startsWith("/") ? cookiePath : `/${cookiePath}`;
  return {
    url: `${secure ? "https" : "http"}://${authority}${safePath}`,
    domain: isDomainCookie ? host : undefined,
  };
}

function sameSiteFromColumn(value: number): ImportedCookie["sameSite"] {
  if (value === 0) return "no_restriction";
  if (value === 1) return "lax";
  if (value === 2) return "strict";
  return "unspecified";
}

function toUnixSeconds(webkitSeconds: number): number | undefined {
  if (!Number.isFinite(webkitSeconds) || webkitSeconds <= 0) return undefined;
  const unix = Math.floor(webkitSeconds - WEBKIT_EPOCH_OFFSET_SECONDS);
  return unix > 0 ? unix : undefined;
}

function macAppSupport(...segments: string[]): string {
  return path.join(os.homedir(), "Library", "Application Support", ...segments);
}

function resolveChromiumCookiePath(userDataDir: string, profileId: string): string | null {
  const candidates = [
    path.join(userDataDir, profileId, "Cookies"),
    path.join(userDataDir, profileId, "Network", "Cookies"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function listChromiumProfiles(userDataDir: string): BrowserImportProfile[] {
  if (!fs.existsSync(userDataDir)) return [];

  const localStateMeta: Record<string, { name?: string; email?: string }> = {};
  try {
    const raw = fs.readFileSync(path.join(userDataDir, "Local State"), "utf8");
    const parsed = JSON.parse(raw) as {
      profile?: {
        info_cache?: Record<string, { name?: string; user_name?: string; gaia_name?: string }>;
      };
    };
    const cache = parsed.profile?.info_cache ?? {};
    for (const [k, v] of Object.entries(cache)) {
      if (v) {
        localStateMeta[k] = {
          name: v.name || v.gaia_name || undefined,
          email: v.user_name || undefined,
        };
      }
    }
  } catch {
    // ignore missing or unreadable Local State
  }

  const profiles: BrowserImportProfile[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(userDataDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name !== "Default" && !/^Profile \d+$/.test(entry.name)) continue;
    if (!resolveChromiumCookiePath(userDataDir, entry.name)) continue;
    const meta = localStateMeta[entry.name];
    profiles.push({
      id: entry.name,
      label: meta?.name || entry.name,
      ...(meta?.email ? { email: meta.email } : {}),
    });
  }

  profiles.sort((a, b) => (a.id === "Default" ? -1 : b.id === "Default" ? 1 : a.id.localeCompare(b.id)));
  return profiles;
}

function resolveSafariCookiePath(): string | null {
  const candidates = [
    path.join(os.homedir(), "Library", "Containers", "com.apple.Safari", "Data", "Library", "Cookies", "Cookies.binarycookies"),
    path.join(os.homedir(), "Library", "Cookies", "Cookies.binarycookies"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Lists locally installed browsers eligible for cookie reuse on macOS.
 */
export function listBrowserImportSources(): BrowserImportSourceInfo[] {
  if (process.platform !== "darwin") return [];
  const results: BrowserImportSourceInfo[] = [];

  for (const def of CHROMIUM_SOURCES) {
    const dir = macAppSupport(...def.macSegments);
    const profiles = listChromiumProfiles(dir);
    if (profiles.length > 0) {
      results.push({
        id: def.id,
        name: def.name,
        engine: "chromium",
        installed: true,
        profiles,
      });
    }
  }

  const safariPath = resolveSafariCookiePath();
  if (safariPath) {
    results.push({
      id: "safari",
      name: "Safari",
      engine: "safari",
      installed: true,
      profiles: [{ id: "default", label: "Safari" }],
    });
  }

  return results;
}

async function readMacKeychainPassword(service: string, account: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "/usr/bin/security",
    ["find-generic-password", "-w", "-s", service, "-a", account],
    { timeout: 60_000 },
  );
  return stdout.replace(/\r?\n$/, "");
}

function stripDomainBinding(plaintext: Buffer, domain: string, schemaVersion: number): Buffer | null {
  if (schemaVersion < 24) return plaintext;
  const domainHash = crypto.createHash("sha256").update(domain).digest();
  return plaintext.length >= 32 && plaintext.subarray(0, 32).equals(domainHash)
    ? plaintext.subarray(32)
    : null;
}

function decryptMacChromiumCookie(
  encrypted: Buffer,
  key: Buffer,
  domain: string,
  schemaVersion: number,
): string | null {
  if (encrypted.length === 0) return "";
  const prefix = encrypted.subarray(0, 3).toString("latin1");
  if (prefix === "v10" || prefix === "v11") {
    try {
      const decipher = crypto.createDecipheriv("aes-128-cbc", key, AES_CBC_IV);
      decipher.setAutoPadding(true);
      const plaintext = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
      return stripDomainBinding(plaintext, domain, schemaVersion)?.toString("utf8") ?? null;
    } catch {
      return null;
    }
  }
  return stripDomainBinding(encrypted, domain, schemaVersion)?.toString("utf8") ?? null;
}

async function runSqliteJson<T>(dbPath: string, sql: string): Promise<T[]> {
  const { stdout } = await execFileAsync(
    "/usr/bin/sqlite3",
    ["-readonly", "-json", dbPath, sql],
    { maxBuffer: 64 * 1024 * 1024, timeout: 20_000 },
  );
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  return JSON.parse(trimmed) as T[];
}

async function readChromiumCookies(def: ChromiumSourceDef, profileId: string): Promise<ImportedCookie[]> {
  const userDataDir = macAppSupport(...def.macSegments);
  const cookiePath = resolveChromiumCookiePath(userDataDir, profileId);
  if (!cookiePath) {
    throw new Error(`未找到 ${def.name} (${profileId}) 的 Cookie 数据库`);
  }

  let passphrase: string;
  try {
    passphrase = await readMacKeychainPassword(def.keychainService, def.keychainAccount);
  } catch {
    throw new Error(`需要 macOS 钥匙串授权读取 ${def.name} Safe Storage`);
  }

  const key = crypto.pbkdf2Sync(passphrase, KEY_SALT, MAC_KEY_ITERATIONS, KEY_LENGTH, "sha1");

  // Snapshot the live SQLite jar + WAL/SHM to a temporary directory so we never lock Chrome.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "disbot-cookie-import-"));
  const snapPath = path.join(tmpDir, "Cookies");
  try {
    fs.copyFileSync(cookiePath, snapPath);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${cookiePath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.copyFileSync(sidecar, `${snapPath}${suffix}`);
        } catch {
          // ignore transient WAL copy errors
        }
      }
    }

    const metaRows = await runSqliteJson<{ value: string | number }>(
      snapPath,
      "SELECT value FROM meta WHERE key = 'version' LIMIT 1;",
    ).catch(() => []);
    const schemaVersion = Number(metaRows[0]?.value ?? 23) || 23;

    const query =
      schemaVersion >= 15
        ? `SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path,
            expires_utc / 1000000 AS expires_seconds, is_secure, is_httponly,
            samesite, top_frame_site_key FROM cookies;`
        : `SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path,
            expires_utc / 1000000 AS expires_seconds, is_secure, is_httponly,
            samesite, '' AS top_frame_site_key FROM cookies;`;

    interface RawRow {
      host_key: string;
      name: string;
      value: string;
      encrypted_hex: string;
      path: string;
      expires_seconds: number;
      is_secure: number;
      is_httponly: number;
      samesite: number;
      top_frame_site_key: string;
    }

    const rows = await runSqliteJson<RawRow>(snapPath, query);
    const nowSec = Math.floor(Date.now() / 1000);
    const out: ImportedCookie[] = [];

    for (const row of rows) {
      if (!row.host_key || !row.name) continue;
      if (row.top_frame_site_key && row.top_frame_site_key !== "") continue;

      const expirationDate = toUnixSeconds(Number(row.expires_seconds));
      if (expirationDate !== undefined && expirationDate <= nowSec) continue;

      const encBuf = row.encrypted_hex ? Buffer.from(row.encrypted_hex, "hex") : Buffer.alloc(0);
      const val =
        encBuf.length === 0
          ? row.value ?? ""
          : decryptMacChromiumCookie(encBuf, key, row.host_key, schemaVersion);
      if (val === null) continue;

      const secure = Number(row.is_secure) === 1;
      const scope = cookieScope(row.host_key, row.path || "/", secure);
      out.push({
        url: scope.url,
        name: row.name,
        value: val,
        domain: scope.domain,
        path: row.path || "/",
        secure,
        httpOnly: Number(row.is_httponly) === 1,
        expirationDate,
        sameSite: sameSiteFromColumn(Number(row.samesite)),
      });
    }

    return out;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function readCString(buffer: Buffer, start: number): string {
  const end = buffer.indexOf(0, start);
  return buffer.toString("utf8", start, end === -1 ? buffer.length : end);
}

function parseSafariBinaryCookies(buffer: Buffer): ImportedCookie[] {
  if (buffer.length < 8 || buffer.toString("latin1", 0, 4) !== "cook") {
    throw new Error("Safari Cookie 文件格式无效");
  }
  const pageCount = buffer.readUInt32BE(4);
  if (8 + pageCount * 4 > buffer.length) {
    throw new Error("Safari Cookie 文件已截断");
  }

  const pageSizes: number[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    pageSizes.push(buffer.readUInt32BE(8 + i * 4));
  }

  const cookies: ImportedCookie[] = [];
  const nowSec = Math.floor(Date.now() / 1000);
  let pageStart = 8 + pageCount * 4;

  for (const pageSize of pageSizes) {
    if (pageSize < 12 || pageStart + pageSize > buffer.length) continue;
    const page = buffer.subarray(pageStart, pageStart + pageSize);
    pageStart += pageSize;

    const cookieCount = page.readUInt32LE(4);
    const offsetTableEnd = 12 + cookieCount * 4;
    if (offsetTableEnd > page.length) continue;

    for (let i = 0; i < cookieCount; i += 1) {
      const cookieStart = page.readUInt32LE(8 + i * 4);
      if (cookieStart < offsetTableEnd || cookieStart + 56 > page.length) continue;
      const recordSize = page.readUInt32LE(cookieStart);
      if (recordSize < 56 || cookieStart + recordSize > page.length) continue;

      const rec = page.subarray(cookieStart, cookieStart + recordSize);
      const flags = rec.readUInt32LE(8);
      const urlOffset = rec.readUInt32LE(16);
      const nameOffset = rec.readUInt32LE(20);
      const pathOffset = rec.readUInt32LE(24);
      const valueOffset = rec.readUInt32LE(28);
      const expiry = rec.readDoubleLE(40);

      if ([urlOffset, nameOffset, pathOffset, valueOffset].some((o) => o < 56 || o >= rec.length)) {
        continue;
      }

      const domain = readCString(rec, urlOffset);
      const name = readCString(rec, nameOffset);
      const cookiePath = readCString(rec, pathOffset) || "/";
      const value = readCString(rec, valueOffset);
      if (!domain || !name) continue;

      const expirationDate =
        expiry > 0 ? Math.floor(expiry) + APPLE_EPOCH_OFFSET_SECONDS : undefined;
      if (expirationDate !== undefined && expirationDate <= nowSec) continue;

      const secure = (flags & 0x1) !== 0;
      const scope = cookieScope(domain, cookiePath, secure);
      cookies.push({
        url: scope.url,
        name,
        value,
        domain: scope.domain,
        path: cookiePath,
        secure,
        httpOnly: (flags & 0x4) !== 0,
        expirationDate,
        sameSite: "lax",
      });
    }
  }

  return cookies;
}

async function readSafariCookies(): Promise<ImportedCookie[]> {
  const cookiePath = resolveSafariCookiePath();
  if (!cookiePath) {
    throw new Error("未找到 Safari Cookie 文件");
  }
  try {
    const buf = fs.readFileSync(cookiePath);
    return parseSafariBinaryCookies(buf);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EPERM" || code === "EACCES") {
      throw new Error("读取 Safari Cookie 需要系统“完全磁盘访问权限”（建议优先导入 Chrome / Arc）");
    }
    throw err;
  }
}

/**
 * Imports cookies from a local macOS browser directly into Disbot's persistent Chromium partition
 * (`persist:disbot-user`), reusing real logged-in web sessions seamlessly.
 */
export async function importBrowserCookies(
  sourceId: string,
  profileId = "Default",
): Promise<BrowserImportOutcome> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      sourceId,
      sourceName: sourceId,
      imported: 0,
      skipped: 0,
      error: "当前仅支持 macOS 本机浏览器导入",
    };
  }

  const chromiumDef = CHROMIUM_SOURCES.find((s) => s.id === sourceId);
  const sourceName = sourceId === "safari" ? "Safari" : chromiumDef?.name ?? sourceId;

  try {
    const cookies =
      sourceId === "safari"
        ? await readSafariCookies()
        : chromiumDef
          ? await readChromiumCookies(chromiumDef, profileId)
          : [];

    if (!chromiumDef && sourceId !== "safari") {
      return {
        ok: false,
        sourceId,
        sourceName,
        imported: 0,
        skipped: 0,
        error: `不支持的浏览器来源: ${sourceId}`,
      };
    }

    const ses = session.fromPartition(DISBOT_USER_PARTITION);
    const persistSessionExpiry = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    let imported = 0;
    let skipped = 0;

    // Write in parallel batches of 40 so thousands of cookies import smoothly in <1s
    const batchSize = 40;
    for (let i = 0; i < cookies.length; i += batchSize) {
      const slice = cookies.slice(i, i + batchSize);
      await Promise.all(
        slice.map(async (c) => {
          const isHostPrefix = c.name.startsWith("__Host-");
          const isSecurePrefix = isHostPrefix || c.name.startsWith("__Secure-");
          const effectiveSecure = isSecurePrefix ? true : c.secure;
          const effectivePath = isHostPrefix ? "/" : c.path;
          const effectiveDomain = isHostPrefix ? undefined : c.domain;
          const effectiveUrl =
            effectiveSecure && c.url.startsWith("http://")
              ? `https://${c.url.slice("http://".length)}`
              : c.url;
          const details: CookiesSetDetails = {
            url: effectiveUrl,
            name: c.name,
            value: c.value,
            path: effectivePath,
            secure: effectiveSecure,
            httpOnly: c.httpOnly,
            sameSite: c.sameSite,
            ...(effectiveDomain ? { domain: effectiveDomain } : {}),
            expirationDate:
              c.expirationDate !== undefined ? c.expirationDate : persistSessionExpiry,
          };
          try {
            await ses.cookies.set(details);
            imported += 1;
          } catch {
            skipped += 1;
          }
        }),
      );
    }

    await ses.cookies.flushStore();
    return { ok: true, sourceId, sourceName, imported, skipped };
  } catch (err) {
    return {
      ok: false,
      sourceId,
      sourceName,
      imported: 0,
      skipped: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
