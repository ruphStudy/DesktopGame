// Development-only UI Preview Mode for the Online Spinner (VITE_UI_PREVIEW=true with `npm run dev`).
// `import.meta.env.DEV` is the literal `false` in every `vite build`, so this flag is constant-false in
// packaged apps and the preview code is dropped from the bundle. The protocol check is a second guard:
// packaged Electron loads the app from file://, the dev server from http://localhost.
import { isOnlineMode } from "./mode";

export const UI_PREVIEW: boolean =
  import.meta.env.DEV &&
  import.meta.env.VITE_UI_PREVIEW === "true" &&
  isOnlineMode() &&
  typeof window !== "undefined" &&
  window.location.protocol === "http:" &&
  ["localhost", "127.0.0.1"].includes(window.location.hostname);
