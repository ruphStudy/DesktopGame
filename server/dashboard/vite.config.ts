import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Served by Fastify at /dashboard/ in production; dev server proxies the API and sockets.
export default defineConfig({
  plugins: [react()],
  base: "/dashboard/",
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:4000",
      "/socket.io": { target: "http://127.0.0.1:4000", ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
