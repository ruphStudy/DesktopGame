import { contextBridge, ipcRenderer } from "electron";

// Only these specific, purpose-built methods are exposed — never a generic
// ipcRenderer passthrough — keeping contextIsolation/nodeIntegration intact.
contextBridge.exposeInMainWorld("api", {
  history: {
    save: (record: unknown) => ipcRenderer.invoke("db:saveRoundHistory", record),
    getRecent: (gameType: string, limit: number) =>
      ipcRenderer.invoke("db:getRecentRoundHistory", gameType, limit),
    clear: (gameType: string) => ipcRenderer.invoke("db:clearRoundHistory", gameType),
  },
  settings: {
    get: (key: string) => ipcRenderer.invoke("db:getSetting", key),
    set: (key: string, value: string) => ipcRenderer.invoke("db:setSetting", key, value),
  },
  license: {
    getMachineId: () => ipcRenderer.invoke("license:getMachineId"),
    getStatus: () => ipcRenderer.invoke("license:getStatus"),
    selectFile: () => ipcRenderer.invoke("license:selectFile"),
    import: (filePath: string) => ipcRenderer.invoke("license:import", filePath),
    /** Fires when the main process installed a renewed license or corrected the trusted clock. */
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on("license:changed", listener);
      return () => ipcRenderer.removeListener("license:changed", listener);
    },
  },
  // Online terminal (Sprint 7): tokens and whitelisted calls only; the terminal secret never reaches the renderer.
  terminal: {
    getStatus: () => ipcRenderer.invoke("terminal:getStatus"),
    setBackendUrl: (url: string) => ipcRenderer.invoke("terminal:setBackendUrl", url),
    activate: (activationCode: string) => ipcRenderer.invoke("terminal:activate", activationCode),
    getToken: (force?: boolean) => ipcRenderer.invoke("terminal:getToken", force === true),
    deactivate: () => ipcRenderer.invoke("terminal:deactivate"),
    request: (op: string, args?: unknown) => ipcRenderer.invoke("terminal:request", op, args),
    activateWithLicense: () => ipcRenderer.invoke("terminal:activateWithLicense"),
    syncLicense: () => ipcRenderer.invoke("terminal:syncLicense"),
  },
  // Operator Dashboard window (Sprint 9A).
  dashboard: {
    open: () => ipcRenderer.invoke("dashboard:open"),
  },
});
