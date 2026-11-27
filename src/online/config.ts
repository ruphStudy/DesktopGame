// Client-side online settings. Only read when isOnlineMode() is true.

const DEFAULT_BACKEND_URL = "http://localhost:4000";

export const BACKEND_URL: string = (import.meta.env.VITE_BACKEND_URL || DEFAULT_BACKEND_URL).replace(/\/+$/, "");

export const API_BASE = `${BACKEND_URL}/api/v1`;

/** Local settings keys owned by the online layer (never `spinner.*`). */
export const ONLINE_SETTING_KEYS = {
  soundEnabled: "online.spinner.soundEnabled",
} as const;

/** Reconnect backoff (ms), see architecture §7.6. */
export const RECONNECT_DELAY_MIN_MS = 1000;
export const RECONNECT_DELAY_MAX_MS = 10000;

/** Clock sync (architecture §7.3). */
export const CLOCK_SYNC_SAMPLES = 5;
export const CLOCK_RESYNC_INTERVAL_MS = 30000;
