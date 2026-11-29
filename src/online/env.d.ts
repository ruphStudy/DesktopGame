// Typed Vite env vars for the online layer. Merges with vite/client's
// ImportMetaEnv (referenced in src/vite-env.d.ts); no existing file changes.
interface ImportMetaEnv {
  readonly VITE_GAME_MODE?: string;
  readonly VITE_BACKEND_URL?: string;
  readonly VITE_UI_PREVIEW?: string;
}
