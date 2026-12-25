import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Built into static/ so FastAPI serves it from /assets, under the same strict CSP as the rest of the app.
export default defineConfig({
  plugins: [react()],
  base: "/assets/editor/",
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: "../static/editor", emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { proxy: { "/api": process.env.STUDIO_URL || "http://127.0.0.1:3010" } },
});
