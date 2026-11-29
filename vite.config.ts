import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Sprint 11: Content-Security-Policy for the packaged renderer (file://). Dev keeps Vite's HMR working.
// connect-src allows http(s)/ws(s) because the game-server address is operator-configured;
// everything else is local only (no remote scripts, frames, objects or form posts).
const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' http: https: ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
].join("; ");

const cspPlugin = {
  name: "gz-csp",
  apply: "build" as const,
  transformIndexHtml: (html: string) =>
    html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`),
};

export default defineConfig({
  plugins: [react(), cspPlugin],
  base: "./",
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
  },
});
