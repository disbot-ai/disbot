import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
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

const execFileAsync = promisify(execFile);

/**
 * Local Native Desktop Surface Adapter backed by `cua-driver`.
 * Reuses the user's already logged-in macOS native apps via accessibility snapshots
 * and live frame capture into the unified <SurfaceViewport />.
 */
export class CuaDesktopSurfaceAdapter implements SurfaceAdapter {
  readonly id = "cua-desktop";

  async detect(): Promise<SurfaceAdapterInfo> {
    const binaryPath = await whichBinary("cua-driver");
    const version = binaryPath ? await readCliVersion(binaryPath) : null;
    return {
      id: this.id,
      kind: "desktop",
      location: "local",
      renderMode: "canvas",
      label: "Local Desktop Apps (cua-driver)",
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
        navigationBar: false,
        hardwareButtons: false,
        supportsRemote: false,
      },
      installHint: "Install cua-driver CLI to drive local logged-in macOS/Windows/Linux apps.",
    };
  }

  async listTargets(): Promise<SurfaceTarget[]> {
    return [
      {
        targetId: "desktop:frontmost",
        kind: "desktop",
        location: "local",
        renderMode: "canvas",
        hostLabel: "This Mac · GUI",
        title: "Active Desktop Window",
        subtitle: "Accessibility-first native app control via cua-driver",
        orientation: "landscape",
        loggedInSession: true,
      },
    ];
  }

  async attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks): Promise<SurfaceSession> {
    const binaryPath = await whichBinary("cua-driver");
    if (!binaryPath) throw new Error("cua-driver CLI not found in PATH.");

    let timer: NodeJS.Timeout | null = null;
    const tmpShot = path.join(os.tmpdir(), `pilot-cua-${binding.bindingId}.jpg`);

    const captureOnce = async () => {
      try {
        await execFileAsync("screencapture", ["-x", "-t", "jpg", tmpShot], { timeout: 5000 });
        const buf = fs.readFileSync(tmpShot);
        callbacks.onFrame({
          bindingId: binding.bindingId,
          mimeType: "image/jpeg",
          dataBase64: buf.toString("base64"),
          width: 1440,
          height: 900,
          ts: Date.now(),
          title: binding.title,
        });
      } catch {
        // Screen Recording permission might not be granted yet
      }
    };

    return {
      bindingId: binding.bindingId,
      async startStream() {
        callbacks.onBindingUpdate({ streaming: true });
        await captureOnce();
        timer = setInterval(() => {
          void captureOnce();
        }, 1200);
      },
      async stopStream() {
        if (timer) clearInterval(timer);
        timer = null;
        callbacks.onBindingUpdate({ streaming: false });
      },
      async sendPointer(_event: SurfacePointerEvent) {
        // Wire cua-driver pixel/token actuation cleanly when interactive desktop policy is approved
      },
      async sendKey(_event: SurfaceKeyEvent) {},
      async performAction(action: SurfaceDeviceAction) {
        if (action.type === "handoff_to_human") {
          callbacks.onBindingUpdate({ controlOwner: "human", handoffReason: action.reason });
          callbacks.onHandoffRequested(action.reason);
        } else if (action.type === "resume_agent") {
          callbacks.onBindingUpdate({ controlOwner: "agent", handoffReason: undefined });
        }
      },
      async snapshot(): Promise<SurfaceSnapshot> {
        const { stdout } = await execFileAsync(binaryPath, ["snapshot"], { timeout: 8000 }).catch(
          () => ({ stdout: "Run `cua-driver` with Accessibility permission enabled to inspect windows." }),
        );
        return {
          bindingId: binding.bindingId,
          kind: "desktop",
          title: binding.title,
          treeText: stdout.slice(0, 12_000),
          ts: Date.now(),
        };
      },
      async detach() {
        if (timer) clearInterval(timer);
        if (fs.existsSync(tmpShot)) fs.rmSync(tmpShot, { force: true });
      },
    };
  }
}
