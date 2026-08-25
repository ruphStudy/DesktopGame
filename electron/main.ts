import { app, BrowserWindow, ipcMain } from "electron";
import path from "path";
import {
  initDatabase,
  closeDatabase,
  saveRoundHistory,
  getRecentRoundHistory,
  clearRoundHistory,
  getSetting,
  setSetting,
  type RoundHistoryRecord,
} from "./database";

const isDev = process.env.NODE_ENV === "development";

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 720,
    maximizable: true,
    fullscreenable: true,
    backgroundColor: "#0a0a0a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isDev) {
    win.loadURL("http://localhost:5173");
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

// Narrow, purpose-specific IPC channels only — the renderer never gets
// direct access to Node/SQLite (see preload.ts).
function registerIpcHandlers(): void {
  ipcMain.handle("db:saveRoundHistory", (_event, record: RoundHistoryRecord) => saveRoundHistory(record));

  ipcMain.handle("db:getRecentRoundHistory", (_event, gameType: string, limit: number) =>
    getRecentRoundHistory(gameType, limit),
  );

  ipcMain.handle("db:clearRoundHistory", (_event, gameType: string) => clearRoundHistory(gameType));

  ipcMain.handle("db:getSetting", (_event, key: string) => getSetting(key));

  ipcMain.handle("db:setSetting", (_event, key: string, value: string) => setSetting(key, value));
}

app.whenReady().then(() => {
  initDatabase();
  registerIpcHandlers();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", () => {
  closeDatabase();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
