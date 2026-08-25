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
});
