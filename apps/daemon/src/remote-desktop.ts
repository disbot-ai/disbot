import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function resolveRemoteInputBin(): string | null {
  const candidates = [
    path.resolve(__dirname, "disbot-remoteinput"),
    path.resolve(__dirname, "../dist/disbot-remoteinput"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export interface RemoteDesktopInputPayload {
  type: "click" | "tap" | "double_click" | "right_click" | "scroll" | "text" | "key";
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  text?: string;
  submit?: boolean;
  name?: string;
}

export async function dispatchRemoteDesktopInput(
  payload: RemoteDesktopInputPayload,
): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "darwin") {
    return { ok: false, error: "Remote desktop input is currently supported on macOS hosts." };
  }
  const bin = resolveRemoteInputBin();
  if (!bin) {
    return { ok: false, error: "disbot-remoteinput native helper not built." };
  }

  return new Promise((resolve) => {
    const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve({ ok: false, error: "Remote input timed out" });
    }, 5000);

    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as { ok?: boolean; error?: string };
        resolve({ ok: Boolean(parsed.ok), error: parsed.error });
      } catch {
        resolve({ ok: false, error: stderr.trim() || stdout.trim() || "Remote input failed" });
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });

    child.stdin?.end(JSON.stringify(payload));
  });
}
