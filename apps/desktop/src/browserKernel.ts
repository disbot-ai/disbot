import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BrowserWindow,
  Menu,
  WebContentsView,
  app,
  clipboard,
  session,
  type MenuItemConstructorOptions,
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

export interface WebTabInfo {
  tabId: string;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
  /** True when the Chromium WebContentsView is awake/live in memory; false when persisted/sleeping on disk */
  alive: boolean;
}

export interface WebViewLiveState {
  bindingId: string;
  activeTabId: string;
  tabs: WebTabInfo[];
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface WebViewShortcutEvent {
  bindingId: string;
  action: "focus_url" | "focus_composer" | "find" | "escape" | "close_surface";
}

export interface WebViewFindResult {
  bindingId: string;
  activeMatchOrdinal: number;
  matches: number;
}

interface ManagedTab {
  tabId: string;
  view: WebContentsView | null;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface PersistedWebTab {
  tabId: string;
  url: string;
  title: string;
  favicon?: string;
}

interface PersistedWebSurface {
  activeTabId: string;
  tabs: PersistedWebTab[];
}

interface ManagedSurface {
  bindingId: string;
  tabs: ManagedTab[];
  activeTabId: string;
  closedUrls: string[];
  bounds: WebViewBounds;
  visible: boolean;
  zIndex: number;
  borderRadius: number;
  mountedTabId: string | null;
  lastAppliedBoundsKey: string;
  lastAppliedRadius: number;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "about:blank";
  if (trimmed === "about:blank") return "about:blank";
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

const NEW_TAB_HTML = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>New Tab</title>
<style>
  html, body {
    margin: 0; width: 100%; height: 100%;
    background: #0e0f13; color: #a0a4b0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif;
    display: flex; align-items: center; justify-content: center;
    user-select: none;
  }
  .box { text-align: center; max-width: 420px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; color: #f4f5f7; letter-spacing: -0.02em; }
  p { margin: 0 0 18px; font-size: 13px; color: #737784; }
  .links { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  a {
    color: #d4d7e0; text-decoration: none; font-size: 13px;
    padding: 7px 14px; border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.05);
  }
  a:hover { background: rgba(255,255,255,0.11); color: #fff; }
</style>
</head>
<body>
  <div class="box">
    <h1>New Tab</h1>
    <p>Type a URL in the address bar (⌘L) or choose a shortcut</p>
    <div class="links">
      <a href="https://github.com">GitHub</a>
      <a href="https://www.google.com">Google</a>
      <a href="https://mail.google.com">Gmail</a>
      <a href="https://x.com">X</a>
      <a href="https://www.notion.so">Notion</a>
    </div>
  </div>
</body>
</html>`)}`;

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
 * Multi-Tab Native Chromium Browser Engine for Disbot Desktop.
 *
 * Each Web surface (`bindingId`) holds a real multi-tab Chromium strip (`tabs[]`),
 * all sharing the persistent `persist:disbot-user` profile on disk while keeping
 * tabs & Agents isolated, supporting full Chrome-grade keyboard shortcuts:
 *   Cmd+T, Cmd+W, Cmd+Shift+T, Cmd+1..9, Ctrl+Tab, Cmd+Opt+Left/Right,
 *   Cmd+L, Cmd+F, Cmd+R, Cmd+Shift+R, Cmd+[/], Cmd+/-/0, Cmd+Opt+I.
 */
export class BrowserKernel {
  private surfaces = new Map<string, ManagedSurface>();
  private authWindows = new Map<string, BrowserWindow>();
  private offscreenHostWin: BrowserWindow | null = null;
  private lastMountedOrderKey = "";
  private occluded = false;
  private userAgent = "";
  private activeBindingId: string | null = null;
  private lastShortcutTs = new Map<string, number>();
  private sessionFilePath: string;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private consumeShortcut(key: string, windowMs = 60): boolean {
    const now = Date.now();
    const prev = this.lastShortcutTs.get(key) ?? 0;
    if (now - prev < windowMs) return false;
    this.lastShortcutTs.set(key, now);
    return true;
  }

  constructor(
    private getMainWindow: () => BrowserWindow | null,
    private onStateChanged: (state: WebViewLiveState) => void,
    private onShortcut?: (ev: WebViewShortcutEvent) => void,
    private onFindResult?: (res: WebViewFindResult) => void,
  ) {
    const ses = session.fromPartition(DISBOT_USER_PARTITION);
    this.userAgent = cleanChromeUserAgent(ses.getUserAgent());
    ses.setUserAgent(this.userAgent);
    this.sessionFilePath = path.join(app.getPath("userData"), "disbot-web-sessions.json");
    this.loadPersistedSessions();
  }

  private isTabAlive(tab: ManagedTab | undefined): tab is ManagedTab & { view: WebContentsView } {
    return Boolean(tab && tab.view && !tab.view.webContents.isDestroyed());
  }

  private loadPersistedSessions(): void {
    try {
      if (!fs.existsSync(this.sessionFilePath)) return;
      const raw = fs.readFileSync(this.sessionFilePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, PersistedWebSurface>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [bindingId, saved] of Object.entries(parsed)) {
        if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length === 0) continue;
        const tabs: ManagedTab[] = saved.tabs.map((t) => ({
          tabId: t.tabId || `tab_${crypto.randomUUID().slice(0, 8)}`,
          view: null,
          url: typeof t.url === "string" ? t.url : "",
          title: typeof t.title === "string" && t.title ? t.title : "New Tab",
          favicon: typeof t.favicon === "string" ? t.favicon : undefined,
          isLoading: false,
          canGoBack: false,
          canGoForward: false,
        }));
        const activeTabId = tabs.some((t) => t.tabId === saved.activeTabId)
          ? saved.activeTabId
          : tabs[0]!.tabId;
        this.surfaces.set(bindingId, {
          bindingId,
          tabs,
          activeTabId,
          closedUrls: [],
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          visible: false,
          zIndex: 1,
          borderRadius: 0,
          mountedTabId: null,
          lastAppliedBoundsKey: "",
          lastAppliedRadius: -1,
        });
      }
    } catch {
      // ignore corrupted session file
    }
  }

  private saveSessionsNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const payload: Record<string, PersistedWebSurface> = {};
      for (const [bindingId, surface] of this.surfaces.entries()) {
        if (surface.tabs.length === 0) continue;
        payload[bindingId] = {
          activeTabId: surface.activeTabId,
          tabs: surface.tabs.map((t) => ({
            tabId: t.tabId,
            url: t.url.startsWith("data:text/html") ? "" : t.url,
            title: t.title || "New Tab",
            favicon: t.favicon,
          })),
        };
      }
      fs.mkdirSync(path.dirname(this.sessionFilePath), { recursive: true });
      fs.writeFileSync(this.sessionFilePath, JSON.stringify(payload, null, 2), "utf8");
    } catch {
      // ignore disk errors
    }
  }

  private scheduleSaveSessions(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveSessionsNow();
    }, 350);
  }

  getChromiumVersion(): string {
    return process.versions.chrome ?? "unknown";
  }

  private buildState(surface: ManagedSurface): WebViewLiveState {
    const active = this.getActiveTab(surface);
    const displayUrl = active?.url.startsWith("data:text/html") ? "" : active?.url ?? "";
    return {
      bindingId: surface.bindingId,
      activeTabId: surface.activeTabId,
      tabs: surface.tabs.map((t) => ({
        tabId: t.tabId,
        url: t.url.startsWith("data:text/html") ? "" : t.url,
        title: t.title || "New Tab",
        favicon: t.favicon,
        isLoading: t.isLoading,
        alive: this.isTabAlive(t),
      })),
      url: displayUrl,
      title: active?.title || "New Tab",
      isLoading: active?.isLoading ?? false,
      canGoBack: active?.canGoBack ?? false,
      canGoForward: active?.canGoForward ?? false,
    };
  }

  private emitSurface(surface: ManagedSurface, flushNow = false): void {
    if (flushNow) this.saveSessionsNow();
    else this.scheduleSaveSessions();
    this.onStateChanged(this.buildState(surface));
  }

  /**
   * Warm-restores the active tab of persisted surfaces on startup so tabs stay genuinely
   * awake/live in the background (bright in sidebar, 0ms instant open without cold reload).
   */
  warmRestorePersistedTabs(maxSurfaces = 3): void {
    let woken = 0;
    for (const surface of this.surfaces.values()) {
      if (woken >= maxSurfaces) break;
      const active = this.getActiveTab(surface);
      if (!active || this.isTabAlive(active)) continue;
      if (!active.url || active.url === "about:blank") continue;
      this.wakeTab(surface, active);
      woken += 1;
    }
  }

  private getActiveTab(surface: ManagedSurface): ManagedTab | undefined {
    return surface.tabs.find((t) => t.tabId === surface.activeTabId) ?? surface.tabs[0];
  }

  listStates(): WebViewLiveState[] {
    return [...this.surfaces.values()].map((s) => this.buildState(s));
  }

  getState(bindingId: string): WebViewLiveState | null {
    const s = this.surfaces.get(bindingId);
    return s ? this.buildState(s) : null;
  }

  getFocusedOrActiveSurface(): ManagedSurface | null {
    for (const s of this.surfaces.values()) {
      const active = this.getActiveTab(s);
      if (this.isTabAlive(active) && active.view.webContents.isFocused()) {
        return s;
      }
    }
    if (this.activeBindingId) {
      const s = this.surfaces.get(this.activeBindingId);
      if (s && s.visible && s.mountedTabId) return s;
    }
    const visible = [...this.surfaces.values()]
      .filter((s) => s.visible && s.mountedTabId)
      .sort((a, b) => b.zIndex - a.zIndex);
    return visible[0] ?? null;
  }

  private attachTabWebContents(
    surface: ManagedSurface,
    tab: ManagedTab,
    targetUrl: string,
    focusAddress = false,
  ): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        partition: DISBOT_USER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });
    view.setBackgroundColor("#0e0f13");
    // Give newly created views a real viewport size immediately so agent snapshot/screenshot work even before UI mounts bounds
    view.setBounds({
      x: 0,
      y: 0,
      width: surface.bounds.width > 12 ? surface.bounds.width : 1280,
      height: surface.bounds.height > 12 ? surface.bounds.height : 800,
    });
    const wc = view.webContents;
    if (this.userAgent) wc.setUserAgent(this.userAgent);

    const isBlank = !targetUrl || targetUrl === "about:blank";
    const loadTarget = isBlank ? NEW_TAB_HTML : normalizeUrl(targetUrl);

    tab.view = view;
    tab.url = isBlank ? "" : loadTarget;
    tab.isLoading = !isBlank;
    tab.canGoBack = false;
    tab.canGoForward = false;
    if (!tab.title || tab.title === "New Tab") {
      tab.title = isBlank ? "New Tab" : "Loading...";
    }

    const refreshTabState = (flushNow = false) => {
      if (wc.isDestroyed()) return;
      const curUrl = wc.getURL();
      tab.url = curUrl.startsWith("data:text/html") ? "" : curUrl || tab.url;
      tab.title = wc.getTitle() || (tab.url ? tab.url : "New Tab");
      tab.isLoading = wc.isLoading();
      tab.canGoBack = wc.navigationHistory.canGoBack();
      tab.canGoForward = wc.navigationHistory.canGoForward();
      this.emitSurface(surface, flushNow);
    };

    wc.on("did-start-loading", () => refreshTabState(false));
    wc.on("did-stop-loading", () => refreshTabState(true));
    wc.on("did-navigate", () => refreshTabState(true));
    wc.on("did-navigate-in-page", () => refreshTabState(true));
    wc.on("page-title-updated", () => refreshTabState(false));
    wc.on("page-favicon-updated", (_e, favicons) => {
      tab.favicon = favicons[0];
      this.emitSurface(surface);
    });
    wc.on("focus", () => {
      this.activeBindingId = surface.bindingId;
    });
    wc.on("found-in-page", (_e, result) => {
      this.onFindResult?.({
        bindingId: surface.bindingId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      });
    });

    // Full native Chromium browser shortcuts inside every WebContentsView tab
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const isMac = process.platform === "darwin";
      const mod = isMac ? input.meta : input.control;
      const key = input.key.toLowerCase();

      // New Tab (Cmd/Ctrl+T)
      if (mod && !input.shift && !input.alt && key === "t") {
        event.preventDefault();
        this.newTab(surface.bindingId);
        return;
      }

      // Reopen Closed Tab (Cmd/Ctrl+Shift+T)
      if (mod && input.shift && key === "t") {
        event.preventDefault();
        this.reopenClosedTab(surface.bindingId);
        return;
      }

      // Close Tab (Cmd/Ctrl+W)
      if (mod && !input.shift && !input.alt && key === "w") {
        event.preventDefault();
        this.closeTab(surface.bindingId);
        return;
      }

      // Switch Tab by number (Cmd/Ctrl+1..9)
      if (mod && !input.shift && !input.alt && /^[1-9]$/.test(key)) {
        event.preventDefault();
        const num = Number(key);
        const idx = num === 9 ? surface.tabs.length - 1 : num - 1;
        const target = surface.tabs[idx];
        if (target) this.selectTab(surface.bindingId, target.tabId);
        return;
      }

      // Next / Prev Tab (Ctrl+Tab, Ctrl+Shift+Tab, Cmd+Opt+Right/Left)
      if (
        (input.control && key === "tab") ||
        (isMac && input.meta && input.alt && (key === "arrowright" || key === "arrowleft"))
      ) {
        event.preventDefault();
        const backwards = input.shift || key === "arrowleft";
        this.cycleTab(surface.bindingId, backwards ? -1 : 1);
        return;
      }

      // Reload / Hard Reload
      if ((mod && key === "r") || key === "f5") {
        event.preventDefault();
        if (input.shift) wc.reloadIgnoringCache();
        else wc.reload();
        return;
      }

      // Back / Forward
      if ((mod && key === "[") || (input.alt && key === "arrowleft")) {
        event.preventDefault();
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        return;
      }
      if ((mod && key === "]") || (input.alt && key === "arrowright")) {
        event.preventDefault();
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        return;
      }

      // Focus Address Bar (Cmd/Ctrl+L)
      if (mod && key === "l") {
        event.preventDefault();
        this.getMainWindow()?.webContents.focus();
        this.onShortcut?.({ bindingId: surface.bindingId, action: "focus_url" });
        return;
      }

      // Find in Page (Cmd/Ctrl+F)
      if (mod && key === "f") {
        event.preventDefault();
        this.getMainWindow()?.webContents.focus();
        this.onShortcut?.({ bindingId: surface.bindingId, action: "find" });
        return;
      }

      // Zoom In / Out / Reset
      if (mod && (key === "=" || key === "+")) {
        event.preventDefault();
        wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
        return;
      }
      if (mod && key === "-") {
        event.preventDefault();
        wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5));
        return;
      }
      if (mod && key === "0") {
        event.preventDefault();
        wc.setZoomLevel(0);
        return;
      }

      // Toggle Chrome DevTools
      if (
        (isMac && input.meta && input.alt && key === "i") ||
        (!isMac && input.control && input.shift && key === "i") ||
        key === "f12"
      ) {
        event.preventDefault();
        if (wc.isDevToolsOpened()) wc.closeDevTools();
        else wc.openDevTools({ mode: "detach" });
        return;
      }

      // Escape: stop loading or close Find bar
      if (key === "escape") {
        if (wc.isLoading()) wc.stop();
        this.onShortcut?.({ bindingId: surface.bindingId, action: "escape" });
      }
    });

    // Native right-click browser context menu (including Open Link in New Tab!)
    wc.on("context-menu", (_event, params) => {
      const items: MenuItemConstructorOptions[] = [
        {
          label: "Back",
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack(),
        },
        {
          label: "Forward",
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward(),
        },
        { label: "Reload", click: () => wc.reload() },
        { type: "separator" },
      ];
      if (params.linkURL) {
        items.push(
          {
            label: "Open Link in New Tab",
            click: () => this.newTab(surface.bindingId, params.linkURL),
          },
          { label: "Copy Link Address", click: () => clipboard.writeText(params.linkURL) },
          { type: "separator" },
        );
      }
      if (params.isEditable) {
        items.push(
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
          { type: "separator" },
        );
      } else if (params.selectionText) {
        items.push({ role: "copy" }, { type: "separator" });
      }
      items.push({
        label: "Inspect Element",
        click: () => {
          wc.inspectElement(params.x, params.y);
          if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: "detach" });
        },
      });
      Menu.buildFromTemplate(items).popup();
    });

    // OAuth popups share persistent session; normal target="_blank" / Cmd+Click opens a real new tab!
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
      this.newTab(surface.bindingId, url);
      return { action: "deny" };
    });

    void wc.loadURL(loadTarget).catch(() => {});
    this.reconcileNativeTree();
    this.emitSurface(surface);

    if (focusAddress) {
      this.getMainWindow()?.webContents.focus();
      setTimeout(() => {
        this.onShortcut?.({ bindingId: surface.bindingId, action: "focus_url" });
      }, 20);
    }

    return view;
  }

  private createTab(surface: ManagedSurface, targetUrl: string, focusAddress = false): ManagedTab {
    const tabId = `tab_${crypto.randomUUID().slice(0, 8)}`;
    const isBlank = !targetUrl || targetUrl === "about:blank";
    const tab: ManagedTab = {
      tabId,
      view: null,
      url: isBlank ? "" : normalizeUrl(targetUrl),
      title: isBlank ? "New Tab" : "Loading...",
      isLoading: !isBlank,
      canGoBack: false,
      canGoForward: false,
    };
    surface.tabs.push(tab);
    surface.activeTabId = tabId;
    this.attachTabWebContents(surface, tab, targetUrl, focusAddress);
    return tab;
  }

  private wakeTab(surface: ManagedSurface, tab: ManagedTab): WebContentsView {
    if (this.isTabAlive(tab)) return tab.view;
    return this.attachTabWebContents(surface, tab, tab.url, false);
  }

  ensureView(bindingId: string, initialUrl?: string): { state: WebViewLiveState } {
    let surface = this.surfaces.get(bindingId);
    if (!surface) {
      surface = {
        bindingId,
        tabs: [],
        activeTabId: "",
        closedUrls: [],
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        visible: false,
        zIndex: 1,
        borderRadius: 0,
        mountedTabId: null,
        lastAppliedBoundsKey: "",
        lastAppliedRadius: -1,
      };
      this.surfaces.set(bindingId, surface);
      this.createTab(surface, initialUrl || "https://github.com");
    } else if (surface.tabs.length === 0) {
      this.createTab(surface, initialUrl || "https://github.com");
    }
    return { state: this.buildState(surface) };
  }

  newTab(bindingId: string, url?: string): WebViewLiveState {
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    if (!url && !this.consumeShortcut(`newTab:${bindingId}`)) {
      return this.buildState(surface);
    }
    const isBlank = !url;
    this.createTab(surface, url ?? "", isBlank);
    return this.buildState(surface);
  }

  selectTab(bindingId: string, tabId: string): WebViewLiveState | null {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return null;
    if (!surface.tabs.some((t) => t.tabId === tabId)) return this.buildState(surface);
    surface.activeTabId = tabId;
    const active = this.getActiveTab(surface);
    if (active) {
      const view = this.wakeTab(surface, active);
      this.reconcileNativeTree();
      if (!view.webContents.isDestroyed()) {
        view.webContents.focus();
      }
    } else {
      this.reconcileNativeTree();
    }
    this.emitSurface(surface);
    return this.buildState(surface);
  }

  cycleTab(bindingId: string, delta: 1 | -1): WebViewLiveState | null {
    const surface = this.surfaces.get(bindingId);
    if (!surface || surface.tabs.length <= 1) return surface ? this.buildState(surface) : null;
    if (!this.consumeShortcut(`cycleTab:${bindingId}:${delta}`)) return this.buildState(surface);
    const curIdx = Math.max(0, surface.tabs.findIndex((t) => t.tabId === surface.activeTabId));
    const nextIdx = (curIdx + delta + surface.tabs.length) % surface.tabs.length;
    return this.selectTab(bindingId, surface.tabs[nextIdx]!.tabId);
  }

  closeTab(bindingId: string, tabId?: string): WebViewLiveState | null {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return null;
    if (!tabId && !this.consumeShortcut(`closeTab:${bindingId}`)) return this.buildState(surface);
    const targetId = tabId ?? surface.activeTabId;
    const idx = surface.tabs.findIndex((t) => t.tabId === targetId);
    if (idx === -1) return this.buildState(surface);

    const [removed] = surface.tabs.splice(idx, 1);
    if (removed) {
      if (removed.url && !removed.url.startsWith("data:")) {
        surface.closedUrls.push(removed.url);
        if (surface.closedUrls.length > 20) surface.closedUrls.shift();
      }
      const win = this.getMainWindow();
      if (removed.view) {
        if (surface.mountedTabId === removed.tabId && win && !win.isDestroyed()) {
          try {
            win.contentView.removeChildView(removed.view);
          } catch {
            // ignore
          }
          surface.mountedTabId = null;
        }
        if (!removed.view.webContents.isDestroyed()) {
          removed.view.webContents.close({ waitForBeforeUnload: false });
        }
      }
    }

    if (surface.tabs.length === 0) {
      // Closing the last tab closes/hides the browser surface (matching Chrome / Arc Cmd+W behavior)
      surface.activeTabId = "";
      this.hideView(bindingId);
      if (this.activeBindingId === bindingId) {
        this.activeBindingId = null;
      }
      this.getMainWindow()?.webContents.focus();
      this.onShortcut?.({ bindingId, action: "close_surface" });
    } else if (surface.activeTabId === targetId) {
      const next = surface.tabs[Math.min(idx, surface.tabs.length - 1)]!;
      surface.activeTabId = next.tabId;
      this.reconcileNativeTree();
      this.emitSurface(surface);
    } else {
      this.reconcileNativeTree();
      this.emitSurface(surface);
    }
    return this.buildState(surface);
  }

  reopenClosedTab(bindingId: string): WebViewLiveState | null {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return null;
    if (!this.consumeShortcut(`reopenTab:${bindingId}`)) return this.buildState(surface);
    const lastUrl = surface.closedUrls.pop();
    if (!lastUrl) return this.buildState(surface);
    return this.newTab(bindingId, lastUrl);
  }

  syncBounds(payload: WebViewSyncPayload): WebViewLiveState {
    this.ensureView(payload.bindingId, payload.url);
    const surface = this.surfaces.get(payload.bindingId)!;
    surface.bounds = {
      x: Math.round(payload.bounds.x),
      y: Math.round(payload.bounds.y),
      width: Math.max(0, Math.round(payload.bounds.width)),
      height: Math.max(0, Math.round(payload.bounds.height)),
    };
    surface.visible = payload.visible && surface.bounds.width > 12 && surface.bounds.height > 12;
    if (typeof payload.zIndex === "number") surface.zIndex = payload.zIndex;
    if (typeof payload.borderRadius === "number") surface.borderRadius = payload.borderRadius;
    if (surface.visible) {
      this.activeBindingId = surface.bindingId;
      const active = this.getActiveTab(surface);
      if (active && !this.isTabAlive(active)) {
        this.wakeTab(surface, active);
      }
    }
    this.reconcileNativeTree();
    return this.buildState(surface);
  }

  hideView(bindingId: string): void {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return;
    surface.visible = false;
    this.reconcileNativeTree();
  }

  /**
   * Fast still of the currently painted active tab (no relayout / load wait), used as a
   * DOM stand-in while a floating DOM layer overlaps the native view (prevents bleed-through).
   */
  async capturePreview(bindingId: string): Promise<string | null> {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return null;
    const active = this.getActiveTab(surface);
    if (!this.isTabAlive(active)) return null;
    try {
      const image = await active.view.webContents.capturePage();
      if (image.isEmpty()) return null;
      return `data:image/jpeg;base64,${image.toJPEG(80).toString("base64")}`;
    } catch {
      return null;
    }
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

    // Detach any non-active or hidden/occluded tab views
    for (const s of this.surfaces.values()) {
      const shouldShow = !this.occluded && s.visible && s.bounds.width > 12 && s.bounds.height > 12;
      for (const tab of s.tabs) {
        const isCurrentMounted = s.mountedTabId === tab.tabId;
        const shouldMountThis = shouldShow && tab.tabId === s.activeTabId;
        if (isCurrentMounted && !shouldMountThis) {
          if (tab.view) {
            try {
              root.removeChildView(tab.view);
            } catch {
              // ignore
            }
          }
          s.mountedTabId = null;
        }
      }
    }

    if (this.occluded) {
      this.lastMountedOrderKey = "";
      return;
    }

    const visibleSurfaces = [...this.surfaces.values()]
      .filter((s) => s.visible && s.bounds.width > 12 && s.bounds.height > 12)
      .sort((a, b) => a.zIndex - b.zIndex);

    const orderKey = visibleSurfaces.map((s) => `${s.bindingId}:${s.activeTabId}`).join("|");
    const needsReorder = orderKey !== this.lastMountedOrderKey;
    this.lastMountedOrderKey = orderKey;

    for (const s of visibleSurfaces) {
      const active = this.getActiveTab(s);
      if (!this.isTabAlive(active)) continue;
      if (needsReorder || s.mountedTabId !== active.tabId) {
        root.addChildView(active.view);
        s.mountedTabId = active.tabId;
        s.lastAppliedBoundsKey = "";
        s.lastAppliedRadius = -1;
      }
      const boundsKey = `${s.bounds.x},${s.bounds.y},${s.bounds.width},${s.bounds.height}`;
      if (s.lastAppliedBoundsKey !== boundsKey) {
        active.view.setBounds(s.bounds);
        s.lastAppliedBoundsKey = boundsKey;
      }
      if (
        typeof active.view.setBorderRadius === "function" &&
        s.lastAppliedRadius !== s.borderRadius
      ) {
        active.view.setBorderRadius(s.borderRadius);
        s.lastAppliedRadius = s.borderRadius;
      }
    }
  }

  async navigate(bindingId: string, url: string): Promise<WebViewLiveState> {
    this.ensureView(bindingId, url);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface);
    if (active) {
      const view = this.wakeTab(surface, active);
      if (!view.webContents.isDestroyed()) {
        const wc = view.webContents;
      const target = normalizeUrl(url);
      try {
        await wc.loadURL(target);
      } catch (err) {
        const code = (err as { code?: string; errno?: number })?.code;
        const errno = (err as { errno?: number })?.errno;
        // Normal HTTP/JS/OAuth redirects throw ERR_ABORTED (-3) in Electron; wait briefly for redirected load to settle
        if (code === "ERR_ABORTED" || errno === -3) {
          await new Promise<void>((resolve) => {
            if (!wc.isLoading()) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              wc.removeListener("did-stop-loading", done);
              resolve();
            }, 5000);
            const done = () => {
              clearTimeout(timer);
              resolve();
            };
            wc.once("did-stop-loading", done);
          });
        } else {
          throw err;
        }
      }
      if (!wc.isDestroyed()) {
        const curUrl = wc.getURL();
        active.url = curUrl.startsWith("data:text/html") ? "" : curUrl || active.url;
        active.title = wc.getTitle() || active.url || "New Tab";
        active.isLoading = wc.isLoading();
        this.emitSurface(surface);
      }
      }
    }
    return this.buildState(surface);
  }

  async performAction(
    bindingId: string,
    type:
      | "back"
      | "forward"
      | "reload"
      | "reload_hard"
      | "devtools"
      | "focus"
      | "zoom_in"
      | "zoom_out"
      | "zoom_reset",
  ): Promise<WebViewLiveState> {
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface);
    if (!active) return this.buildState(surface);
    const wc = this.wakeTab(surface, active).webContents;

    if (type === "back" && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (type === "forward" && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (type === "reload") {
      wc.reload();
    } else if (type === "reload_hard") {
      wc.reloadIgnoringCache();
    } else if (type === "devtools") {
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: "detach" });
    } else if (type === "focus") {
      wc.focus();
    } else if (type === "zoom_in") {
      wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
    } else if (type === "zoom_out") {
      wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5));
    } else if (type === "zoom_reset") {
      wc.setZoomLevel(0);
    }
    return this.buildState(surface);
  }

  findInPage(
    bindingId: string,
    text: string,
    opts?: { forward?: boolean; findNext?: boolean },
  ): void {
    const surface = this.surfaces.get(bindingId);
    const active = surface ? this.getActiveTab(surface) : undefined;
    if (!this.isTabAlive(active)) return;
    if (!text) {
      active.view.webContents.stopFindInPage("clearSelection");
      this.onFindResult?.({ bindingId, activeMatchOrdinal: 0, matches: 0 });
      return;
    }
    active.view.webContents.findInPage(text, {
      forward: opts?.forward ?? true,
      findNext: opts?.findNext ?? false,
    });
  }

  stopFindInPage(bindingId: string): void {
    const surface = this.surfaces.get(bindingId);
    const active = surface ? this.getActiveTab(surface) : undefined;
    if (!this.isTabAlive(active)) return;
    active.view.webContents.stopFindInPage("clearSelection");
    this.onFindResult?.({ bindingId, activeMatchOrdinal: 0, matches: 0 });
  }

  triggerShortcutOnActive(action: "focus_url" | "find"): void {
    const surface = this.getFocusedOrActiveSurface();
    if (!surface) return;
    this.getMainWindow()?.webContents.focus();
    this.onShortcut?.({ bindingId: surface.bindingId, action });
  }

  async sendPointer(bindingId: string, event: SurfacePointerEvent): Promise<void> {
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface);
    if (!active) return;
    const wc = this.wakeTab(surface, active).webContents;
    const width = Math.max(1, surface.bounds.width || 1280);
    const height = Math.max(1, surface.bounds.height || 800);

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

    if (event.type === "swipe") return;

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
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface);
    if (!active) return;
    const wc = this.wakeTab(surface, active).webContents;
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

  private async waitForLoadSettle(wc: Electron.WebContents, timeoutMs = 6000): Promise<void> {
    if (wc.isDestroyed() || !wc.isLoading()) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wc.removeListener("did-stop-loading", done);
        wc.removeListener("did-fail-load", done);
        resolve();
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        wc.removeListener("did-stop-loading", done);
        wc.removeListener("did-fail-load", done);
        resolve();
      };
      wc.once("did-stop-loading", done);
      wc.once("did-fail-load", done);
    });
  }

  private async withLaidOutView<T>(
    surface: ManagedSurface,
    active: ManagedTab,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (surface.mountedTabId === active.tabId && surface.bounds.width > 12 && surface.bounds.height > 12) {
      return fn();
    }
    // Give React's IntentSurfacePopover a short window to mount live bounds if opening in foreground
    const deadline = Date.now() + 450;
    while (Date.now() < deadline) {
      if (surface.mountedTabId === active.tabId && surface.bounds.width > 12 && surface.bounds.height > 12) {
        return fn();
      }
      await new Promise((r) => setTimeout(r, 75));
    }
    const hostWin = this.getOrCreateOffscreenHost();
    if (!hostWin || hostWin.isDestroyed() || !this.isTabAlive(active)) {
      return fn();
    }
    // Temporarily attach to a hidden 1280x800 offscreen BrowserWindow so Chromium lays out DOM & paints pixels
    let tempMounted = false;
    try {
      hostWin.contentView.addChildView(active.view);
      active.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
      tempMounted = true;
      await new Promise((r) => setTimeout(r, 180));
      return await fn();
    } finally {
      if (tempMounted) {
        try {
          if (!hostWin.isDestroyed()) hostWin.contentView.removeChildView(active.view);
        } catch {
          // ignore
        }
        this.lastMountedOrderKey = "";
        this.reconcileNativeTree();
      }
    }
  }

  private getOrCreateOffscreenHost(): BrowserWindow | null {
    if (this.offscreenHostWin && !this.offscreenHostWin.isDestroyed()) {
      return this.offscreenHostWin;
    }
    this.offscreenHostWin = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      useContentSize: true,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        backgroundThrottling: false,
      },
    });
    return this.offscreenHostWin;
  }

  async ensureViewReady(bindingId: string, initialUrl?: string): Promise<{ state: WebViewLiveState }> {
    const res = this.ensureView(bindingId, initialUrl);
    const surface = this.surfaces.get(bindingId);
    const active = surface ? this.getActiveTab(surface) : undefined;
    if (surface && active) {
      const view = this.wakeTab(surface, active);
      if (!view.webContents.isDestroyed()) {
        await this.waitForLoadSettle(view.webContents, 6000);
        const wc = view.webContents;
        if (!wc.isDestroyed()) {
          const curUrl = wc.getURL();
          active.url = curUrl.startsWith("data:text/html") ? "" : curUrl || active.url;
          active.title = wc.getTitle() || active.url || "New Tab";
          active.isLoading = wc.isLoading();
          this.emitSurface(surface);
        }
        return { state: this.buildState(surface) };
      }
    }
    return res;
  }

  async captureSnapshot(bindingId: string): Promise<SurfaceSnapshot> {
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface);
    if (!active) {
      return { bindingId, kind: "browser", title: "Web", url: "", treeText: "", ts: Date.now() };
    }
    const view = this.wakeTab(surface, active);
    await this.waitForLoadSettle(view.webContents, 4000);
    const data = await this.withLaidOutView(surface, active, async () => {
      return (await view.webContents.executeJavaScript(SNAPSHOT_SCRIPT, true)) as {
        title?: string;
        url?: string;
        treeText?: string;
      };
    });
    return {
      bindingId,
      kind: "browser",
      title: data?.title || active.title || "Web",
      url: data?.url || active.url,
      treeText: data?.treeText || `URL: ${active.url}`,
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
    this.ensureView(bindingId);
    const surface = this.surfaces.get(bindingId)!;
    const active = this.getActiveTab(surface)!;
    const view = this.wakeTab(surface, active);
    await this.waitForLoadSettle(view.webContents, 4000);
    const image = await this.withLaidOutView(surface, active, async () => {
      return view.webContents.capturePage();
    });
    const size = image.getSize();
    return {
      mimeType: "image/jpeg",
      dataBase64: image.toJPEG(82).toString("base64"),
      width: size.width,
      height: size.height,
      url: active.url,
      title: active.title,
    };
  }

  destroyView(bindingId: string, persistRemoval = true): void {
    const surface = this.surfaces.get(bindingId);
    if (!surface) return;
    const win = this.getMainWindow();
    for (const tab of surface.tabs) {
      if (tab.view) {
        if (surface.mountedTabId === tab.tabId && win && !win.isDestroyed()) {
          try {
            win.contentView.removeChildView(tab.view);
          } catch {
            // ignore
          }
        }
        if (!tab.view.webContents.isDestroyed()) {
          tab.view.webContents.close({ waitForBeforeUnload: false });
        }
      }
    }
    this.surfaces.delete(bindingId);
    if (persistRemoval) this.scheduleSaveSessions();
  }

  /**
   * Opens an official OAuth authorization URL in a native Chromium window
   * sharing `persist:disbot-user` cookies so existing Disbot Web logins
   * (e.g. Google) are reused seamlessly, and auto-forwards the official callback URL.
   */
  openAuthWindow(opts: {
    sessionId: string;
    url: string;
    callbackPrefix: string;
    daemonCompleteUrl: string;
    title?: string;
  }): void {
    this.closeAuthWindow(opts.sessionId);
    const parent = this.getMainWindow();
    const authWin = new BrowserWindow({
      width: 540,
      height: 740,
      minWidth: 440,
      minHeight: 560,
      title: opts.title || "Sign in",
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      modal: false,
      show: true,
      backgroundColor: "#111216",
      webPreferences: {
        partition: DISBOT_USER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.authWindows.set(opts.sessionId, authWin);

    const wc = authWin.webContents;
    if (this.userAgent) wc.setUserAgent(this.userAgent);

    let forwarded = false;
    const maybeComplete = (navUrl: string) => {
      if (forwarded || !navUrl) return;
      if (
        opts.callbackPrefix &&
        navUrl.startsWith(opts.callbackPrefix) &&
        (navUrl.includes("code=") || navUrl.includes("error="))
      ) {
        forwarded = true;
        void fetch(opts.daemonCompleteUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: opts.sessionId, codeOrUrl: navUrl }),
        }).catch(() => {});
        setTimeout(() => {
          this.closeAuthWindow(opts.sessionId);
        }, 400);
      }
    };

    wc.on("will-redirect", (_e, navUrl) => maybeComplete(navUrl));
    wc.on("did-redirect-navigation", (_e, navUrl) => maybeComplete(navUrl));
    wc.on("did-navigate", (_e, navUrl) => maybeComplete(navUrl));
    wc.on("did-navigate-in-page", (_e, navUrl) => maybeComplete(navUrl));

    authWin.on("closed", () => {
      this.authWindows.delete(opts.sessionId);
    });

    void authWin.loadURL(opts.url);
    authWin.focus();
  }

  closeAuthWindow(sessionId: string): void {
    const existing = this.authWindows.get(sessionId);
    this.authWindows.delete(sessionId);
    if (existing && !existing.isDestroyed()) {
      existing.close();
    }
  }

  destroyAll(): void {
    // Persist all open tabs & flush cookies to disk before shutting down WebContentsViews
    this.saveSessionsNow();
    try {
      void session.fromPartition(DISBOT_USER_PARTITION).cookies.flushStore();
    } catch {
      // ignore
    }
    for (const id of [...this.authWindows.keys()]) {
      this.closeAuthWindow(id);
    }
    for (const id of [...this.surfaces.keys()]) {
      this.destroyView(id, false);
    }
    if (this.offscreenHostWin && !this.offscreenHostWin.isDestroyed()) {
      this.offscreenHostWin.destroy();
    }
    this.offscreenHostWin = null;
  }
}
