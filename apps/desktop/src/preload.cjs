const { contextBridge, ipcRenderer } = require("electron");

/**
 * Safe Preload Bridge exposed as `window.disbotDesktop`.
 * Enables the React UI to anchor, resize, navigate, and control real native
 * Electron Chromium `WebContentsView` surfaces seamlessly inside Disbot.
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
    getState: (bindingId) => ipcRenderer.invoke("disbot:web:getState", bindingId),
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("disbot:web:state", handler);
      return () => ipcRenderer.removeListener("disbot:web:state", handler);
    },
  },
});
