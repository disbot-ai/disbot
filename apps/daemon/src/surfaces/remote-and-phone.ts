import type {
  SurfaceAdapterInfo,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  SurfaceSnapshot,
  SurfaceTarget,
} from "@pilot/contracts";
import { whichBinary } from "../adapters/base.js";
import type { SurfaceAdapter, SurfaceCallbacks, SurfaceSession } from "./base.js";

/**
 * First-class plugin slot for Real Phone Surfaces (iphone-use / Android ADB).
 *
 * Uses the exact same SurfaceAdapter contract with `orientation: "portrait"`,
 * `touchGestures: true`, and `hardwareButtons: true`, so plugging in a live iPhone
 * or Android stream works inside <SurfaceViewport /> with ZERO frontend changes.
 */
export class PhoneSurfaceAdapter implements SurfaceAdapter {
  readonly id = "phone-device";

  async detect(): Promise<SurfaceAdapterInfo> {
    const adbPath = await whichBinary("adb");
    const iphoneDaemonReachable = await fetch("http://127.0.0.1:8765/health")
      .then((r) => r.ok)
      .catch(() => false);

    return {
      id: this.id,
      kind: "phone",
      location: "local",
      renderMode: "canvas",
      label: "Phone Device (iphone-use / ADB)",
      installed: Boolean(adbPath || iphoneDaemonReachable),
      binaryPath: iphoneDaemonReachable ? "http://127.0.0.1:8765" : adbPath,
      version: iphoneDaemonReachable ? "iphone-use daemon" : adbPath ? "adb" : null,
      capabilities: {
        liveStream: true,
        pointerInput: true,
        keyboardInput: true,
        touchGestures: true,
        terminalStream: false,
        semanticSnapshot: true,
        nativeFocus: false,
        navigationBar: false,
        hardwareButtons: true,
        supportsRemote: true,
      },
      installHint: "Start the iphone-use daemon (or connect Android via adb) to control your real phone in Pilot.",
    };
  }

  async listTargets(): Promise<SurfaceTarget[]> {
    return [
      {
        targetId: "phone:default",
        kind: "phone",
        location: "local",
        renderMode: "canvas",
        hostLabel: "USB / Wi-Fi Device",
        title: "Real Phone (iPhone / Android)",
        subtitle: "Portrait touch canvas · unified SurfaceAdapter contract",
        orientation: "portrait",
        loggedInSession: true,
      },
    ];
  }

  async attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks): Promise<SurfaceSession> {
    return {
      bindingId: binding.bindingId,
      async startStream() {
        callbacks.onBindingUpdate({ streaming: false });
      },
      async stopStream() {},
      async sendPointer(_event: SurfacePointerEvent) {},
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
        return {
          bindingId: binding.bindingId,
          kind: "phone",
          title: binding.title,
          treeText: "Phone surface slot ready. Connect iphone-use daemon or ADB driver to stream live frames.",
          ts: Date.now(),
        };
      },
      async detach() {},
    };
  }
}

/**
 * First-class plugin slot for Remote Desktop nodes (VNC / RDP / Remote Screen Agent).
 * Shares the exact same `renderMode: "canvas"` contract as local desktop & browser.
 */
export class RemoteDesktopSurfaceAdapter implements SurfaceAdapter {
  readonly id = "remote-desktop";

  async detect(): Promise<SurfaceAdapterInfo> {
    return {
      id: this.id,
      kind: "desktop",
      location: "remote",
      renderMode: "canvas",
      label: "Remote Desktop (VNC / Remote Node)",
      installed: true,
      binaryPath: null,
      version: "bridge-ready",
      capabilities: {
        liveStream: true,
        pointerInput: true,
        keyboardInput: true,
        touchGestures: false,
        terminalStream: false,
        semanticSnapshot: true,
        nativeFocus: false,
        navigationBar: false,
        hardwareButtons: false,
        supportsRemote: true,
      },
      installHint: "Configure a remote VNC/WebRTC endpoint or remote Pilot node to stream remote desktops.",
    };
  }

  async listTargets(): Promise<SurfaceTarget[]> {
    return [
      {
        targetId: "remote-desktop:custom",
        kind: "desktop",
        location: "remote",
        renderMode: "canvas",
        hostLabel: "Remote Host",
        title: "Remote Desktop Session",
        subtitle: "Connects remote GUI desktops into the unified Harness viewport",
        orientation: "landscape",
        loggedInSession: true,
      },
    ];
  }

  async attach(binding: SurfaceBinding, callbacks: SurfaceCallbacks): Promise<SurfaceSession> {
    return {
      bindingId: binding.bindingId,
      async startStream() {
        callbacks.onBindingUpdate({ streaming: false });
      },
      async stopStream() {},
      async sendPointer(_event: SurfacePointerEvent) {},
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
        return {
          bindingId: binding.bindingId,
          kind: "desktop",
          title: binding.title,
          treeText: "Remote desktop slot ready. Configure remote endpoint to begin live frame streaming.",
          ts: Date.now(),
        };
      },
      async detach() {},
    };
  }
}
