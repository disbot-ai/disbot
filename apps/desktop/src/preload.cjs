const { contextBridge, ipcRenderer } = require("electron");

/**
 * Safe Preload Bridge exposed as `window.disbotDesktop`.
 * Enables the React UI to anchor, resize, navigate, search, and handle
 * real browser shortcuts for native Electron Chromium `WebContentsView` surfaces.
 */
contextBridge.exposeInMainWorld("disbotDesktop", {
  platform: process.platform,
  engine: "electron-chromium",
  chromiumVersion: process.versions.chrome || "",
  web: {
    syncBounds: (payload) => ipcRenderer.invoke("disbot:web:syncBounds", payload),
    hide: (bindingId) => ipcRenderer.invoke("disbot:web:hide", bindingId),
    destroy: (bindingId) => ipcRenderer.invoke("disbot:web:destroy", bindingId),
    setOccluded: (occluded) => ipcRenderer.invoke("disbot:web:setOccluded", Boolean(occluded)),
    navigate: (bindingId, url) => ipcRenderer.invoke("disbot:web:navigate", bindingId, url),
    action: (bindingId, type) => ipcRenderer.invoke("disbot:web:action", bindingId, type),
    find: (bindingId, text, opts) => ipcRenderer.invoke("disbot:web:find", bindingId, text, opts),
    stopFind: (bindingId) => ipcRenderer.invoke("disbot:web:stopFind", bindingId),
    getState: (bindingId) => ipcRenderer.invoke("disbot:web:getState", bindingId),
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("disbot:web:state", handler);
      return () => ipcRenderer.removeListener("disbot:web:state", handler);
    },
    onShortcut: (listener) => {
      const handler = (_event, ev) => listener(ev);
      ipcRenderer.on("disbot:web:shortcut", handler);
      return () => ipcRenderer.removeListener("disbot:web:shortcut", handler);
    },
    onFindResult: (listener) => {
      const handler = (_event, res) => listener(res);
      ipcRenderer.on("disbot:web:findResult", handler);
      return () => ipcRenderer.removeListener("disbot:web:findResult", handler);
    },
  },
});
