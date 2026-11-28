import { app, BrowserWindow, ipcMain, dialog, Menu } from "electron";
import path from "path";
import fs from "fs";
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
import { getMachineIdInfo, loadStartupLicenseStatus, importLicenseFile } from "./license/licenseService";
import { LICENSE_PUBLIC_KEY_PEM } from "./license/publicKey";
import {
  activateTerminal,
  deactivateLocally,
  getAccessToken,
  getTerminalStatus,
  setBackendUrl,
  terminalRequest,
} from "./online/terminal";
import { openOperatorDashboard } from "./online/dashboardWindow";

const isDev = process.env.NODE_ENV === "development";
const DEV_SERVER_ORIGIN = "http://localhost:5173";
const MAX_IPC_STRING_LENGTH = 4096;

// Only one Game Zone instance runs at a time; a second launch just refocuses
// the existing window instead of opening a duplicate.
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const existing = BrowserWindow.getAllWindows()[0];
    if (!existing) return;
    if (existing.isMinimized()) existing.restore();
    existing.focus();
  });

  function isAllowedNavigationUrl(url: string): boolean {
    if (isDev) return url.startsWith(DEV_SERVER_ORIGIN);
    return url.startsWith("file://");
  }

  function isValidNonEmptyString(value: unknown, maxLength = MAX_IPC_STRING_LENGTH): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= maxLength;
  }

  function isReservedOnlineKey(key: string): boolean {
    return key.startsWith("online.terminal.") || key === "online.backendUrl";
  }

  function isValidRoundHistoryRecord(value: unknown): value is RoundHistoryRecord {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    return (
      isValidNonEmptyString(record.id) &&
      isValidNonEmptyString(record.gameType) &&
      Number.isFinite(record.completedAt) &&
      Number.isFinite(record.winningSelection) &&
      Number.isFinite(record.totalEntries) &&
      Number.isFinite(record.totalPoints) &&
      Number.isFinite(record.winnerCount) &&
      Number.isFinite(record.totalWinningPoints)
    );
  }

  function createWindow(): void {
    if (!isDev) {
      const indexPath = path.join(__dirname, "../dist/index.html");
      if (!fs.existsSync(indexPath)) {
        dialog.showErrorBox(
          "Game Zone — Missing Application Files",
          "A required application file is missing. Please reinstall Game Zone.",
        );
        app.quit();
        return;
      }
    }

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
        sandbox: true,
      },
    });

    // Renderer never opens new windows/popups — deny them all rather than
    // letting arbitrary content spawn a browser window.
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    // Only the expected dev-server origin (development) or the packaged
    // app's own local files (production) may ever be navigated to.
    win.webContents.on("will-navigate", (event, url) => {
      if (!isAllowedNavigationUrl(url)) {
        event.preventDefault();
      }
    });

    if (isDev) {
      win.loadURL(DEV_SERVER_ORIGIN);
    } else {
      // Packaged builds never depend on a dev server — always the bundled
      // renderer output shipped alongside this compiled main process.
      win.loadFile(path.join(__dirname, "../dist/index.html"));

      // DevTools stay available in development; in a packaged production
      // build, close them immediately if somehow opened, and block the
      // common shortcuts that would open them in the first place.
      win.webContents.on("devtools-opened", () => {
        win.webContents.closeDevTools();
      });

      win.webContents.on("before-input-event", (event, input) => {
        const key = input.key.toLowerCase();
        if (key === "f12") {
          event.preventDefault();
          return;
        }
        if ((input.control || input.meta) && input.shift && (key === "i" || key === "j" || key === "c")) {
          event.preventDefault();
        }
      });
    }
  }

  // Narrow, purpose-specific IPC channels only — the renderer never gets
  // direct access to Node/SQLite (see preload.ts). Every handler validates
  // its own input shape before touching the database/filesystem so a
  // malformed or hostile renderer message can't reach them unchecked.
  function registerIpcHandlers(): void {
    ipcMain.handle("db:saveRoundHistory", (_event, record: unknown) => {
      if (!isValidRoundHistoryRecord(record)) return false;
      return saveRoundHistory(record);
    });

    ipcMain.handle("db:getRecentRoundHistory", (_event, gameType: unknown, limit: unknown) => {
      if (!isValidNonEmptyString(gameType)) return [];
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(limit, 100)) : 10;
      return getRecentRoundHistory(gameType, safeLimit);
    });

    ipcMain.handle("db:clearRoundHistory", (_event, gameType: unknown) => {
      if (!isValidNonEmptyString(gameType)) return false;
      return clearRoundHistory(gameType);
    });

    ipcMain.handle("db:getSetting", (_event, key: unknown) => {
      if (!isValidNonEmptyString(key) || isReservedOnlineKey(key)) return null;
      return getSetting(key);
    });

    ipcMain.handle("db:setSetting", (_event, key: unknown, value: unknown) => {
      if (!isValidNonEmptyString(key) || typeof value !== "string" || value.length > MAX_IPC_STRING_LENGTH * 4) {
        return false;
      }
      // Online credentials/backend URL are main-process only (terminal:* IPC).
      if (isReservedOnlineKey(key)) return false;
      return setSetting(key, value);
    });

    ipcMain.handle("license:getMachineId", () => getMachineIdInfo());

    ipcMain.handle("license:getStatus", () => loadStartupLicenseStatus());

    ipcMain.handle("license:import", (_event, filePath: unknown) => {
      if (!isValidNonEmptyString(filePath)) return { valid: false, error: "UNREADABLE_FILE" };
      return importLicenseFile(filePath);
    });

    // Native file picker restricted to license files, run entirely in the
    // main process — the renderer only ever receives back a chosen path (or
    // null), never raw filesystem access.
    ipcMain.handle("license:selectFile", async () => {
      const win = BrowserWindow.getFocusedWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Select License File",
        properties: ["openFile"],
        filters: [
          { name: "License Files", extensions: ["license"] },
          { name: "All Files", extensions: ["*"] },
        ],
      };
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);

      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0];
    });

    // Online terminal (Sprint 7, additive). Secrets stay in this process; see online/terminal.ts.
    ipcMain.handle("terminal:getStatus", () => getTerminalStatus());
    ipcMain.handle("terminal:setBackendUrl", (_event, url: unknown) => setBackendUrl(url));
    ipcMain.handle("terminal:activate", (_event, code: unknown) => activateTerminal(code));
    ipcMain.handle("terminal:getToken", (_event, force: unknown) => getAccessToken(force === true));
    ipcMain.handle("terminal:deactivate", () => deactivateLocally());
    ipcMain.handle("terminal:request", (_event, op: unknown, args: unknown) => terminalRequest(op, args));
    // Operator Dashboard (Sprint 9A): opens the server dashboard in an isolated in-app window.
    ipcMain.handle("dashboard:open", (event) => openOperatorDashboard(BrowserWindow.fromWebContents(event.sender), isDev));
  }

  app.whenReady().then(() => {
    // Basic integrity check: fail visibly (not silently) if a build was
    // shipped without its signing public key — verification already fails
    // closed in that case (every license is rejected), this just makes the
    // misconfiguration observable instead of a silent permanent lockout.
    if (!isDev && !LICENSE_PUBLIC_KEY_PEM) {
      console.error(
        "[integrity] LICENSE_PUBLIC_KEY_PEM is empty in a production build — every license will fail verification.",
      );
    }

    if (!isDev) {
      // Kiosk-style production app: no menu bar/dev entries. Left in place
      // during development so normal macOS Edit/Window shortcuts keep
      // working while developing.
      Menu.setApplicationMenu(null);
    }

    initDatabase();
    registerIpcHandlers();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on("web-contents-created", (_event, contents) => {
    // Extra safety net alongside setWindowOpenHandler above: never let this
    // app's web contents hand off navigation to an external browser via
    // shell.openExternal-style flows it didn't explicitly request.
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });

  app.on("before-quit", () => {
    closeDatabase();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
