import {
  BrowserWindow,
  WebContentsView,
  session,
  type MouseWheelInputEvent,
} from "electron";
import type { SurfaceKeyEvent, SurfacePointerEvent, SurfaceSnapshot } from "@pilot/contracts";

export const DISBOT_USER_PARTITION = "persist:disbot-user";

export interface WebViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WebViewSyncPayload {
  bindingId: string;
  url?: string;
  bounds: WebViewBounds;
  visible: boolean;
  zIndex?: number;
  borderRadius?: number;
}

export interface WebViewLiveState {
  bindingId: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface ManagedView {
  bindingId: string;
  view: WebContentsView;
  bounds: WebViewBounds;
  visible: boolean;
  zIndex: number;
  borderRadius: number;
  mounted: boolean;
  state: WebViewLiveState;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "https://github.com";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

function cleanChromeUserAgent(rawUa: string): string {
  return rawUa
    .replace(/\s*Electron\/[\d.]+/gi, "")
    .replace(/\s*@pilot\/desktop\/[\d.]+/gi, "")
    .replace(/\s*Disbot\/[\d.]+/gi, "")
    .trim();
}

function isLikelyAuthPopup(url: string, features: string): boolean {
  if (/width=\d+|height=\d+/i.test(features)) return true;
  return /(oauth|accounts\.google|login|signin|auth|sso|authorize|passport|appleid)/i.test(url);
}

const SNAPSHOT_SCRIPT = `(() => {
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const title = clean(document.title);
  const url = location.href;
  const lines = [
    "Title: " + title,
    "URL: " + url,
    "Viewport: " + window.innerWidth + "x" + window.innerHeight,
    "",
    "Interactive elements:"
  ];
  const nodes = Array.from(
    document.querySelectorAll("a[href], button, input, textarea, select, [role='button'], [role='link'], [role='tab'], [contenteditable='true']")
  );
  let count = 0;
  for (const el of nodes) {
    if (count >= 120) break;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    if (rect.bottom < 0 || rect.top > window.innerHeight * 2) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || tag;
    const label = clean(
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.innerText ||
      el.getAttribute("title") ||
      el.getAttribute("name") ||
      ""
    ).slice(0, 90);
    const href = tag === "a" ? clean(el.getAttribute("href")).slice(0, 100) : "";
    if (!label && !href && tag !== "input" && tag !== "textarea") continue;
    const cx = ((rect.left + rect.width / 2) / Math.max(1, window.innerWidth)).toFixed(3);
    const cy = ((rect.top + rect.height / 2) / Math.max(1, window.innerHeight)).toFixed(3);
    lines.push(
      "[" + count + "] <" + role + "> " +
      (label ? JSON.stringify(label) : "(unlabeled)") +
      (href ? " -> " + href : "") +
      " @(" + cx + "," + cy + ")"
    );
    count++;
  }
  const bodyText = clean(document.body ? document.body.innerText : "").slice(0, 4500);
  if (bodyText) {
    lines.push("", "Visible text excerpt:", bodyText);
  }
  return { title, url, treeText: lines.join("\\n") };
})()`;

/**
 * Native Chromium Kernel Manager for Disbot Desktop.
 *
 * Manages real Electron `WebContentsView` instances sharing the persistent
 * `persist:disbot-user` Chromium profile (so user logins persist on disk and
 * are shared seamlessly across all Personal & Project Agents while keeping each
 * page isolated and non-interfering).
 */
export class BrowserKernel {
  private views = new Map<string, ManagedView>();
  private occluded = false;
  private userAgent = "";

  constructor(
    private getMainWindow: () => BrowserWindow | null,
    private onStateChanged: (state: WebViewLiveState) => void,
  ) {
    const ses = session.fromPartition(DISBOT_USER_PARTITION);
    this.userAgent = cleanChromeUserAgent(ses.getUserAgent());
    ses.setUserAgent(this.userAgent);
  }

  getChromiumVersion(): string {
    return process.versions.chrome ?? "unknown";
  }

  listStates(): WebViewLiveState[] {
    return [...this.views.values()].map((m) => ({ ...m.state }));
  }

  getState(bindingId: string): WebViewLiveState | null {
    return this.views.get(bindingId)?.state ?? null;
  }

  ensureView(bindingId: string, initialUrl?: string): ManagedView {
    const existing = this.views.get(bindingId);
    if (existing) {
      if (initialUrl && (!existing.state.url || existing.state.url === "about:blank")) {
        void existing.view.webContents.loadURL(normalizeUrl(initialUrl)).catch(() => {});
      }
      return existing;
    }

    const view = new WebContentsView({
      webPreferences: {
        partition: DISBOT_USER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });
    view.setBackgroundColor("#101116");
    const wc = view.webContents;
    if (this.userAgent) wc.setUserAgent(this.userAgent);

    const managed: ManagedView = {
      bindingId,
      view,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      visible: false,
      zIndex: 1,
      borderRadius: 0,
      mounted: false,
      state: {
        bindingId,
        url: initialUrl ? normalizeUrl(initialUrl) : "https://github.com",
        title: "Loading...",
        isLoading: true,
        canGoBack: false,
        canGoForward: false,
      },
    };

    const emitState = () => {
      if (wc.isDestroyed()) return;
      managed.state = {
        bindingId,
        url: wc.getURL() || managed.state.url,
        title: wc.getTitle() || managed.state.title,
        isLoading: wc.isLoading(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      };
      this.onStateChanged({ ...managed.state });
    };

    wc.on("did-start-loading", emitState);
    wc.on("did-stop-loading", emitState);
    wc.on("did-navigate", emitState);
    wc.on("did-navigate-in-page", emitState);
    wc.on("page-title-updated", emitState);

    // Handle OAuth popups in a real shared-session popup window, and normal _blank links inline
    wc.setWindowOpenHandler(({ url, features }) => {
      if (isLikelyAuthPopup(url, features)) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 560,
            height: 700,
            autoHideMenuBar: true,
            webPreferences: {
              partition: DISBOT_USER_PARTITION,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      void wc.loadURL(url).catch(() => {});
      return { action: "deny" };
    });

    this.views.set(bindingId, managed);
    void wc.loadURL(managed.state.url).catch(() => {});
    emitState();
    return managed;
  }

  syncBounds(payload: WebViewSyncPayload): WebViewLiveState {
    const managed = this.ensureView(payload.bindingId, payload.url);
    managed.bounds = {
      x: Math.round(payload.bounds.x),
      y: Math.round(payload.bounds.y),
      width: Math.max(0, Math.round(payload.bounds.width)),
      height: Math.max(0, Math.round(payload.bounds.height)),
    };
    managed.visible = payload.visible && managed.bounds.width > 12 && managed.bounds.height > 12;
    if (typeof payload.zIndex === "number") managed.zIndex = payload.zIndex;
    if (typeof payload.borderRadius === "number") managed.borderRadius = payload.borderRadius;
    this.reconcileNativeTree();
    return { ...managed.state };
  }

  hideView(bindingId: string): void {
    const managed = this.views.get(bindingId);
    if (!managed) return;
    managed.visible = false;
    this.reconcileNativeTree();
  }

  setOccluded(occluded: boolean): void {
    if (this.occluded === occluded) return;
    this.occluded = occluded;
    this.reconcileNativeTree();
  }

  private reconcileNativeTree(): void {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    const root = win.contentView;

    // Remove hidden or occluded views first
    for (const m of this.views.values()) {
      const shouldShow = !this.occluded && m.visible && m.bounds.width > 12 && m.bounds.height > 12;
      if (!shouldShow && m.mounted) {
        try {
          root.removeChildView(m.view);
        } catch {
          // ignore if already detached
        }
        m.mounted = false;
      }
    }

    if (this.occluded) return;

    // Sort visible views by zIndex ascending and ensure correct compositor stacking
    const visibleViews = [...this.views.values()]
      .filter((m) => m.visible && m.bounds.width > 12 && m.bounds.height > 12)
      .sort((a, b) => a.zIndex - b.zIndex);

    for (const m of visibleViews) {
      if (!m.mounted) {
        root.addChildView(m.view);
        m.mounted = true;
      } else {
        // Re-adding ensures z-order matches sorted order when popovers come to front
        root.addChildView(m.view);
      }
      m.view.setBounds(m.bounds);
      if (typeof m.view.setBorderRadius === "function") {
        m.view.setBorderRadius(m.borderRadius);
      }
    }
  }

  async navigate(bindingId: string, url: string): Promise<WebViewLiveState> {
    const managed = this.ensureView(bindingId, url);
    const target = normalizeUrl(url);
    await managed.view.webContents.loadURL(target);
    return { ...managed.state };
  }

  async performAction(
    bindingId: string,
    type: "back" | "forward" | "reload" | "devtools" | "focus",
  ): Promise<WebViewLiveState> {
    const managed = this.ensureView(bindingId);
    const wc = managed.view.webContents;
    if (type === "back" && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (type === "forward" && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (type === "reload") {
      wc.reload();
    } else if (type === "devtools") {
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: "detach" });
    } else if (type === "focus") {
      wc.focus();
    }
    return { ...managed.state };
  }

  async sendPointer(bindingId: string, event: SurfacePointerEvent): Promise<void> {
    const managed = this.ensureView(bindingId);
    const wc = managed.view.webContents;
    const width = Math.max(1, managed.bounds.width || 1280);
    const height = Math.max(1, managed.bounds.height || 800);

    if (event.type === "scroll") {
      const x = Math.round(Math.max(0, Math.min(1, event.xNorm)) * width);
      const y = Math.round(Math.max(0, Math.min(1, event.yNorm)) * height);
      wc.sendInputEvent({
        type: "mouseWheel",
        x,
        y,
        deltaX: Math.round(-event.deltaX),
        deltaY: Math.round(-event.deltaY),
        canScroll: true,
      } satisfies MouseWheelInputEvent);
      return;
    }

    if (event.type === "swipe") {
      return;
    }

    const x = Math.round(Math.max(0, Math.min(1, event.xNorm)) * width);
    const y = Math.round(Math.max(0, Math.min(1, event.yNorm)) * height);
    const button = event.button ?? "left";

    if (event.type === "move") {
      wc.sendInputEvent({ type: "mouseMove", x, y });
      return;
    }

    if (event.type === "down") {
      wc.sendInputEvent({ type: "mouseDown", x, y, button, clickCount: 1 });
      return;
    }

    if (event.type === "up") {
      wc.sendInputEvent({ type: "mouseUp", x, y, button, clickCount: 1 });
      return;
    }

    const clickCount = event.type === "dblclick" ? 2 : 1;
    wc.focus();
    wc.sendInputEvent({ type: "mouseMove", x, y });
    wc.sendInputEvent({ type: "mouseDown", x, y, button, clickCount });
    wc.sendInputEvent({ type: "mouseUp", x, y, button, clickCount });
  }

  async sendKey(bindingId: string, event: SurfaceKeyEvent): Promise<void> {
    const managed = this.ensureView(bindingId);
    const wc = managed.view.webContents;
    wc.focus();
    if (event.type === "text" && event.text) {
      await wc.insertText(event.text);
      return;
    }
    if (event.type === "press" && event.key) {
      const modifiers = (event.modifiers ?? []).map((m) =>
        m === "Meta" ? "meta" : m === "Control" ? "control" : m === "Alt" ? "alt" : "shift",
      ) as Array<"meta" | "control" | "alt" | "shift">;
      wc.sendInputEvent({ type: "keyDown", keyCode: event.key, modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode: event.key, modifiers });
    }
  }

  async captureSnapshot(bindingId: string): Promise<SurfaceSnapshot> {
    const managed = this.ensureView(bindingId);
    const wc = managed.view.webContents;
    const data = (await wc.executeJavaScript(SNAPSHOT_SCRIPT, true)) as {
      title?: string;
      url?: string;
      treeText?: string;
    };
    return {
      bindingId,
      kind: "browser",
      title: data?.title || managed.state.title || "Web",
      url: data?.url || managed.state.url,
      treeText: data?.treeText || `URL: ${managed.state.url}`,
      ts: Date.now(),
    };
  }

  async captureScreenshot(bindingId: string): Promise<{
    mimeType: "image/jpeg";
    dataBase64: string;
    width: number;
    height: number;
    url: string;
    title: string;
  }> {
    const managed = this.ensureView(bindingId);
    const image = await managed.view.webContents.capturePage();
    const size = image.getSize();
    return {
      mimeType: "image/jpeg",
      dataBase64: image.toJPEG(82).toString("base64"),
      width: size.width,
      height: size.height,
      url: managed.state.url,
      title: managed.state.title,
    };
  }

  destroyView(bindingId: string): void {
    const managed = this.views.get(bindingId);
    if (!managed) return;
    const win = this.getMainWindow();
    if (managed.mounted && win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(managed.view);
      } catch {
        // ignore
      }
    }
    if (!managed.view.webContents.isDestroyed()) {
      managed.view.webContents.close({ waitForBeforeUnload: false });
    }
    this.views.delete(bindingId);
  }

  destroyAll(): void {
    for (const id of [...this.views.keys()]) {
      this.destroyView(id);
    }
  }
}
