import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPSTATUS_BIN = fs.existsSync(path.resolve(__dirname, "disbot-appstatus"))
  ? path.resolve(__dirname, "disbot-appstatus")
  : path.resolve(__dirname, "../../dist/disbot-appstatus");

export interface UnreadSignal {
  title: string;
  bundlePath: string;
  badge: string;
}

// ── Unread signals (cached, refreshed in background; reading AX takes ~1s) ──
// Sources: app menu-bar status item count (e.g. WeChat; no notification permission needed,
// works across Spaces) and Dock badges (needs the app's notification badge permission).
let cache: { ts: number; dock: UnreadSignal[]; menuBar: Record<string, string> } = {
  ts: 0,
  dock: [],
  menuBar: {},
};
let inflight: Promise<void> | null = null;
let watchedPids: number[] = [];

async function refresh(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      if (process.platform !== "darwin" || !fs.existsSync(APPSTATUS_BIN)) return;
      const { stdout } = await execFileAsync(APPSTATUS_BIN, watchedPids.slice(0, 40).map(String), {
        timeout: 6000,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        items?: UnreadSignal[];
        menuBar?: Record<string, string>;
      };
      cache = {
        ts: Date.now(),
        dock: Array.isArray(parsed.items) ? parsed.items : [],
        menuBar: parsed.menuBar && typeof parsed.menuBar === "object" ? parsed.menuBar : {},
      };
    } catch {
      cache = { ...cache, ts: Date.now() };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * Unread counts keyed by .app bundle path.
 * `runningApps` = pid + bundlePath of running apps whose menu-bar counts should be read.
 */
export async function getUnreadByBundle(
  runningApps: Array<{ pid: number; bundlePath: string }>,
): Promise<Record<string, string>> {
  const pids = [...new Set(runningApps.map((a) => a.pid))].sort((a, b) => a - b);
  const changed = pids.length !== watchedPids.length || pids.some((p, i) => p !== watchedPids[i]);
  if (changed) watchedPids = pids;
  const age = Date.now() - cache.ts;
  if (cache.ts === 0 || (changed && pids.length > 0)) {
    await refresh();
  } else if (age > 2500) {
    void refresh();
  }

  const out: Record<string, string> = {};
  for (const d of cache.dock) out[d.bundlePath] = d.badge;
  // Prefer menu-bar counts (no notification permission needed)
  for (const app of runningApps) {
    const mb = cache.menuBar[String(app.pid)];
    if (mb) out[app.bundlePath] = mb;
  }
  return out;
}
