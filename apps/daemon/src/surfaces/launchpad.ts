import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPSTATUS_BIN = fs.existsSync(path.resolve(__dirname, "disbot-appstatus"))
  ? path.resolve(__dirname, "disbot-appstatus")
  : path.resolve(__dirname, "../../dist/disbot-appstatus");
const ICON_DIR = path.join(os.homedir(), "Library", "Caches", "disbot", "app-icons");
const ICON_SIZE = 96;

export interface InstalledApp {
  name: string;
  bundlePath: string;
  bundleId: string;
  pid?: number;
}

let appsCache: { ts: number; apps: InstalledApp[] } = { ts: 0, apps: [] };
let appsInflight: Promise<InstalledApp[]> | null = null;

function iconFileFor(bundlePath: string): string {
  const h = crypto.createHash("sha1").update(bundlePath).digest("hex").slice(0, 20);
  return path.join(ICON_DIR, `${h}-${ICON_SIZE}.png`);
}

async function exportIcons(bundlePaths: string[]): Promise<void> {
  if (!fs.existsSync(APPSTATUS_BIN) || bundlePaths.length === 0) return;
  fs.mkdirSync(ICON_DIR, { recursive: true });
  const missing = bundlePaths.filter((p) => !fs.existsSync(iconFileFor(p)));
  // Batch in chunks to keep argv small and let earlier icons land quickly
  for (let i = 0; i < missing.length; i += 24) {
    const chunk = missing.slice(i, i + 24);
    const args = ["--icons", String(ICON_SIZE)];
    for (const p of chunk) args.push(iconFileFor(p), p);
    try {
      await execFileAsync(APPSTATUS_BIN, args, { timeout: 20_000 });
    } catch {
      // ignore broken bundles
    }
  }
}

/** Every installed app (Launchpad), with running pid when open. Cached ~3s. */
export async function listInstalledApps(force = false): Promise<InstalledApp[]> {
  if (process.platform !== "darwin" || !fs.existsSync(APPSTATUS_BIN)) return [];
  if (!force && Date.now() - appsCache.ts < 3000) return appsCache.apps;
  if (appsInflight) return appsInflight;
  appsInflight = (async () => {
    try {
      const { stdout } = await execFileAsync(APPSTATUS_BIN, ["--apps"], {
        timeout: 8000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout.trim()) as { apps?: InstalledApp[] };
      const apps = (Array.isArray(parsed.apps) ? parsed.apps : []).sort((a, b) =>
        a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" }),
      );
      appsCache = { ts: Date.now(), apps };
      // Warm icon disk cache in background so the grid paints instantly
      void exportIcons(apps.map((a) => a.bundlePath));
      return apps;
    } catch {
      return appsCache.apps;
    } finally {
      appsInflight = null;
    }
  })();
  return appsInflight;
}

/** Native app icon PNG by .app path (disk-cached). */
export async function getAppIconByPath(bundlePath: string): Promise<Buffer | null> {
  if (!bundlePath.endsWith(".app") || !fs.existsSync(bundlePath)) return null;
  const file = iconFileFor(bundlePath);
  if (!fs.existsSync(file)) await exportIcons([bundlePath]);
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** Native app icon PNG resolved by app display/bundle name (works even after PID changes). */
export async function getAppIconByName(appName: string): Promise<Buffer | null> {
  const clean = appName.trim().toLowerCase();
  if (!clean) return null;
  const apps = await listInstalledApps();
  const exact = apps.find((a) => {
    const base = path.basename(a.bundlePath, ".app").toLowerCase();
    return a.name.toLowerCase() === clean || base === clean;
  });
  if (exact) return getAppIconByPath(exact.bundlePath);
  const fuzzy = apps.find((a) => {
    const base = path.basename(a.bundlePath, ".app").toLowerCase();
    return (
      a.name.toLowerCase().includes(clean) ||
      clean.includes(a.name.toLowerCase()) ||
      base.includes(clean) ||
      clean.includes(base)
    );
  });
  return fuzzy ? getAppIconByPath(fuzzy.bundlePath) : null;
}

/** Launch or bring an app to the front (LaunchServices also switches to its Space). */
export async function openInstalledApp(bundlePath: string): Promise<{ ok: boolean; error?: string }> {
  if (!bundlePath.endsWith(".app") || !fs.existsSync(bundlePath)) {
    return { ok: false, error: "应用不存在" };
  }
  try {
    await execFileAsync("open", [bundlePath], { timeout: 5000 });
    appsCache.ts = 0;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "打开失败" };
  }
}
