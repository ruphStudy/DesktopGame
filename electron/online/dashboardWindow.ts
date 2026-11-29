import { BrowserWindow, session } from "electron";
import { getBackendUrl } from "./terminal";

// Operator Dashboard inside the desktop app (Sprint 9A).
// Loads the server-hosted Sprint 8 dashboard (single source of UI) in a dedicated
// window of this application, never an external browser:
// - isolated session partition (operator cookie never mixes with the game renderer),
// - no preload / Node access, sandboxed, context-isolated,
// - navigation pinned to <backend>/dashboard/, popups denied, permissions denied.
// Operator sign-in is the existing dashboard login; admin accounts are refused in
// desktop mode by the dashboard and every admin API is ADMIN-only on the server.

const PARTITION = "persist:gz-operator-dashboard";
let dashboardWindow: BrowserWindow | null = null;

export function openOperatorDashboard(parent: BrowserWindow | null, isDev: boolean): { ok: true } {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    if (dashboardWindow.isMinimized()) dashboardWindow.restore();
    dashboardWindow.focus();
    return { ok: true };
  }
  const origin = getBackendUrl();
  const entry = `${origin}/dashboard/?embed=desktop#/overview`;

  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // Sprint 9B: only .license downloads (operator's own machine licenses) are allowed; Electron shows a save dialog.
  if (!ses.listenerCount("will-download")) {
    ses.on("will-download", (_e, item) => {
      if (!/^GameZone-[0-9a-f-]{36}\.license$/i.test(item.getFilename())) item.cancel();
    });
  }

  const win = new BrowserWindow({
    width: parent?.getBounds().width ?? 1440,
    height: parent?.getBounds().height ?? 900,
    minWidth: 1024,
    minHeight: 680,
    parent: parent ?? undefined,
    title: "Operator Dashboard",
    backgroundColor: "#0a0a0a",
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.setMenuBarVisibility(false);

  const allowed = (url: string) => {
    try {
      const u = new URL(url);
      return u.origin === origin && u.pathname.startsWith("/dashboard/");
    } catch {
      return false;
    }
  };
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => {
    if (!allowed(url)) e.preventDefault();
  });
  win.webContents.on("will-redirect", (e, url) => {
    if (!allowed(url)) e.preventDefault();
  });
  if (!isDev) {
    win.webContents.on("devtools-opened", () => win.webContents.closeDevTools());
  }
  // Server unreachable: show a short local message instead of a blank window.
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    if (code === -3 || !allowed(url)) return; // aborted navigations
    const html = `<html><body style="background:#0a0a0a;color:#f5f1e6;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
      <div style="text-align:center"><h2>Operator Dashboard unavailable</h2><p>Cannot reach the game server at ${origin} (${desc}).</p>
      <p>Check the server address in Settings, then close this window and try again.</p></div></body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  win.on("closed", () => {
    dashboardWindow = null;
    parent?.focus();
  });
  dashboardWindow = win;
  void win.loadURL(entry);
  return { ok: true };
}
