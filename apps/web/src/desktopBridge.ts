export interface NativeWebViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeWebViewSyncPayload {
  bindingId: string;
  url?: string;
  bounds: NativeWebViewBounds;
  visible: boolean;
  zIndex?: number;
  borderRadius?: number;
}

export interface NativeWebTabInfo {
  tabId: string;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
}

export interface NativeWebViewState {
  bindingId: string;
  activeTabId: string;
  tabs: NativeWebTabInfo[];
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface NativeWebViewShortcutEvent {
  bindingId: string;
  action: "focus_url" | "find" | "escape";
}

export interface NativeWebViewFindResult {
  bindingId: string;
  activeMatchOrdinal: number;
  matches: number;
}

export interface DisbotDesktopBridge {
  platform: string;
  engine: "electron-chromium";
  chromiumVersion: string;
  web: {
    syncBounds(payload: NativeWebViewSyncPayload): Promise<NativeWebViewState>;
    hide(bindingId: string): Promise<{ ok: boolean }>;
    destroy(bindingId: string): Promise<{ ok: boolean }>;
    setOccluded(occluded: boolean): Promise<{ ok: boolean }>;
    navigate(bindingId: string, url: string): Promise<NativeWebViewState>;
    action(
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
    ): Promise<NativeWebViewState>;
    newTab(bindingId: string, url?: string): Promise<NativeWebViewState>;
    selectTab(bindingId: string, tabId: string): Promise<NativeWebViewState | null>;
    closeTab(bindingId: string, tabId?: string): Promise<NativeWebViewState | null>;
    reopenTab(bindingId: string): Promise<NativeWebViewState | null>;
    find(
      bindingId: string,
      text: string,
      opts?: { forward?: boolean; findNext?: boolean },
    ): Promise<{ ok: boolean }>;
    stopFind(bindingId: string): Promise<{ ok: boolean }>;
    getState(bindingId: string): Promise<NativeWebViewState | null>;
    onState(listener: (state: NativeWebViewState) => void): () => void;
    onShortcut(listener: (ev: NativeWebViewShortcutEvent) => void): () => void;
    onFindResult(listener: (res: NativeWebViewFindResult) => void): () => void;
  };
}

declare global {
  interface Window {
    disbotDesktop?: DisbotDesktopBridge;
  }
}

export function getDesktopBridge(): DisbotDesktopBridge | null {
  if (typeof window === "undefined") return null;
  return window.disbotDesktop ?? null;
}
