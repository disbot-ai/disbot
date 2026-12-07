import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
} from "@pilot/contracts";
import { readCliVersion, whichBinary } from "../adapters/base.js";
import type { SurfaceAdapter, SurfaceCallbacks, SurfaceSession } from "./base.js";

/**
 * Persistent worker script executed inside `ego-browser nodejs`.
 * Reuses the user's real logged-in Ego Lite Chromium profile (no blank sandbox kernel),
 * streams live JPEG frames via CDP Page.startScreencast, and forwards interactive
 * mouse/keyboard/navigation/handOff commands over JSONL stdio.
 */
const EGO_WORKER_SCRIPT = `
const rl = (await import("node:readline")).createInterface({ input: process.stdin });
const spaceName = process.env.PILOT_SPACE_NAME || ("pilot-" + Date.now());
const initialUrl = process.env.PILOT_INITIAL_URL || "";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

const task = await taskSpace(spaceName);
const page = task.page("p1");
if (initialUrl) {
  await page.goto(initialUrl, { timeout: 25_000 }).catch(() => {});
}

let viewport = { width: 1280, height: 800 };
let streaming = false;
let streamTimer = null;

async function refreshViewport() {
  try {
    const vp = await page.evaluate(() => ({
      width: window.innerWidth || 1280,
      height: window.innerHeight || 800,
      url: location.href,
      title: document.title,
    }));
    if (vp && vp.width > 0 && vp.height > 0) viewport = vp;
    return vp;
  } catch {
    return viewport;
  }
}

async function pollFrames() {
  if (!streaming) return;
  try {
    const evs = await page.events();
    let gotFrame = false;
    for (const ev of evs || []) {
      const method = ev?.method || ev?.type;
      const params = ev?.params || ev;
      if (method === "Page.screencastFrame" && params?.data) {
        gotFrame = true;
        if (params.sessionId !== undefined) {
          await page.cdp("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
        }
        const meta = params.metadata || {};
        const width = meta.deviceWidth || viewport.width;
        const height = meta.deviceHeight || viewport.height;
        viewport.width = width;
        viewport.height = height;
        send({
          type: "frame",
          mimeType: "image/jpeg",
          dataBase64: params.data,
          width,
          height,
          url: await page.url().catch(() => undefined),
          title: await page.title().catch(() => undefined),
        });
      }
    }
    if (!gotFrame) {
      // Lightweight fallback capture when page is static
      const shot = await page.cdp("Page.captureScreenshot", { format: "jpeg", quality: 70 }).catch(() => null);
      if (shot?.data) {
        const vp = await refreshViewport();
        send({
          type: "frame",
          mimeType: "image/jpeg",
          dataBase64: shot.data,
          width: vp.width || 1280,
          height: vp.height || 800,
          url: vp.url,
          title: vp.title,
        });
      }
    }
  } catch (err) {
    send({ type: "error", message: String(err?.message || err) });
  }
  if (streaming) {
    streamTimer = setTimeout(pollFrames, 450);
  }
}

send({ type: "ready", spaceId: task.spaceId, url: await page.url().catch(() => "") });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let cmd;
  try { cmd = JSON.parse(trimmed); } catch { return; }
  const id = cmd.id;
  try {
    if (cmd.op === "start_stream") {
      streaming = true;
      await page.cdp("Page.startScreencast", {
        format: "jpeg",
        quality: 72,
        maxWidth: 1280,
        maxHeight: 800,
        everyNthFrame: 1,
      }).catch(() => {});
      pollFrames();
      send({ type: "reply", id, ok: true });
    } else if (cmd.op === "stop_stream") {
      streaming = false;
      if (streamTimer) clearTimeout(streamTimer);
      await page.cdp("Page.stopScreencast").catch(() => {});
      send({ type: "reply", id, ok: true });
    } else if (cmd.op === "pointer") {
      const ev = cmd.event;
      const x = Math.round((ev.xNorm ?? 0) * viewport.width);
      const y = Math.round((ev.yNorm ?? 0) * viewport.height);
      if (ev.type === "click" || ev.type === "tap") {
        await page.mouse.click(x, y, { label: "user click in Pilot" });
      } else if (ev.type === "scroll") {
        await page.mouse.move(x, y);
        await page.mouse.wheel(ev.deltaX || 0, ev.deltaY || 0, { label: "user scroll in Pilot" });
      }
      send({ type: "reply", id, ok: true });
    } else if (cmd.op === "key") {
      const ev = cmd.event;
      if (ev.type === "text" && ev.text) {
        await page.keyboard.insertText(ev.text);
      } else if (ev.type === "press" && ev.key) {
        await page.keyboard.press(ev.key);
      }
      send({ type: "reply", id, ok: true });
    } else if (cmd.op === "action") {
      const a = cmd.action;
      if (a.type === "navigate" && a.url) {
        await page.goto(a.url, { timeout: 25_000 });
      } else if (a.type === "reload") {
        await page.reload({ timeout: 25_000 });
      } else if (a.type === "back") {
        await page.evaluate(() => history.back());
      } else if (a.type === "forward") {
        await page.evaluate(() => history.forward());
      } else if (a.type === "handoff_to_human" || a.type === "focus_native") {
        await task.handOff();
      } else if (a.type === "resume_agent") {
        await takeOverTaskSpace(task.spaceId);
      }
      send({ type: "reply", id, ok: true, url: await page.url().catch(() => "") });
    } else if (cmd.op === "snapshot") {
      const treeText = await page.snapshot();
      send({
        type: "reply",
        id,
        ok: true,
        treeText: typeof treeText === "string" ? treeText : JSON.stringify(treeText),
        url: await page.url().catch(() => ""),
        title: await page.title().catch(() => ""),
      });
    } else if (cmd.op === "detach") {
      streaming = false;
      if (streamTimer) clearTimeout(streamTimer);
      await task.finish({ keep: [] }).catch(() => {});
      send({ type: "reply", id, ok: true });
      process.exit(0);
    }
  } catch (err) {
    send({ type: "reply", id, ok: false, error: String(err?.message || err) });
  }
});
`;

export class EgoBrowserSurfaceAdapter implements SurfaceAdapter {
  readonly id = "ego-browser";

  async detect(): Promise<SurfaceAdapterInfo> {
    const binaryPath = await whichBinary("ego-browser");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    return {
      id: this.id,
      kind: "browser",
      location: "local",
      renderMode: "canvas",
      label: "Logged-In Browser (ego-browser)",
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      capabilities: {
        liveStream: true,
        pointerInput: true,
        keyboardInput: true,
        touchGestures: false,
        terminalStream: false,
        semanticSnapshot: true,
        nativeFocus: true,
        navigationBar: true,
        hardwareButtons: false,
        supportsRemote: false,
      },
      installHint: "Install Ego Lite / ego-browser CLI to reuse your logged-in Chromium session.",
    };
  }

  async listTargets(): Promise<SurfaceTarget[]> {
    return [
      {
        targetId: "ego-logged-in-space",
        kind: "browser",
        location: "local",
        renderMode: "canvas",
        hostLabel: "This Mac · Ego Lite",
        title: "Logged-In Browser Space",
        subtitle: "Reuses your existing logged-in Chromium profile via ego-browser",
        orientation: "landscape",
        loggedInSession: true,
      },
    ];
  }

  async attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks): Promise<SurfaceSession> {
    const binaryPath = await whichBinary("ego-browser");
    if (!binaryPath) {
      throw new Error("ego-browser CLI not found in PATH.");
    }

    // Pass worker script via stdin/file-free -e with space name baked into the script
    const scriptWithVars =
      `const PILOT_SPACE_NAME = ${JSON.stringify(`pilot-${binding.threadId.slice(0, 8)}`)};\n` +
      `const PILOT_INITIAL_URL = ${JSON.stringify(binding.currentUrl || "https://example.com")};\n` +
      EGO_WORKER_SCRIPT.replace("process.env.PILOT_SPACE_NAME", "PILOT_SPACE_NAME").replace(
        "process.env.PILOT_INITIAL_URL",
        "PILOT_INITIAL_URL",
      );

    const child: ChildProcessWithoutNullStreams = spawn(binaryPath, ["nodejs", "-e", scriptWithVars], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let nextId = 1;
    const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

    const rpc = (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ ...payload, id }) + "\n");
      });

    const rl = readline.createInterface({ input: child.stdout });
    const readyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ego-browser worker startup timed out")), 15_000);
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === "ready") {
          clearTimeout(timer);
          if (typeof msg.url === "string") {
            callbacks.onBindingUpdate({ currentUrl: msg.url });
          }
          resolve();
        } else if (msg.type === "frame" && typeof msg.dataBase64 === "string") {
          if (typeof msg.url === "string") {
            callbacks.onBindingUpdate({ currentUrl: msg.url });
          }
          callbacks.onFrame({
            bindingId: binding.bindingId,
            mimeType: "image/jpeg",
            dataBase64: msg.dataBase64,
            width: Number(msg.width ?? 1280),
            height: Number(msg.height ?? 800),
            ts: Date.now(),
            url: typeof msg.url === "string" ? msg.url : undefined,
            title: typeof msg.title === "string" ? msg.title : undefined,
          });
        } else if (msg.type === "reply" && typeof msg.id === "number") {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            if (msg.ok) entry.resolve(msg);
            else entry.reject(new Error(String(msg.error ?? "ego-browser error")));
          }
        }
      });

      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`ego-browser worker exited (code=${code})`));
      });
    });

    await readyPromise;

    return {
      bindingId: binding.bindingId,
      async startStream() {
        await rpc({ op: "start_stream" });
        callbacks.onBindingUpdate({ streaming: true });
      },
      async stopStream() {
        await rpc({ op: "stop_stream" }).catch(() => {});
        callbacks.onBindingUpdate({ streaming: false });
      },
      async sendPointer(event: SurfacePointerEvent) {
        await rpc({ op: "pointer", event });
      },
      async sendKey(event: SurfaceKeyEvent) {
        await rpc({ op: "key", event });
      },
      async performAction(action: SurfaceDeviceAction) {
        const res = await rpc({ op: "action", action });
        if (action.type === "handoff_to_human") {
          callbacks.onBindingUpdate({ controlOwner: "human", handoffReason: action.reason });
          callbacks.onHandoffRequested(action.reason);
        } else if (action.type === "resume_agent") {
          callbacks.onBindingUpdate({ controlOwner: "agent", handoffReason: undefined });
        } else if (typeof res.url === "string" && res.url) {
          callbacks.onBindingUpdate({ currentUrl: res.url });
        }
      },
      async snapshot(): Promise<SurfaceSnapshot> {
        const res = await rpc({ op: "snapshot" });
        return {
          bindingId: binding.bindingId,
          kind: "browser",
          title: String(res.title ?? binding.title),
          url: typeof res.url === "string" ? res.url : binding.currentUrl,
          treeText: String(res.treeText ?? ""),
          ts: Date.now(),
        };
      },
      async detach() {
        await rpc({ op: "detach" }).catch(() => {});
        rl.close();
        if (!child.killed) child.kill("SIGTERM");
      },
    };
  }
}
