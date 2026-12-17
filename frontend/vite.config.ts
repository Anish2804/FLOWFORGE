/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

// In development the UI calls /api/* on its own origin; Vite proxies to the FastAPI backend.
const apiTarget = process.env.VITE_API_PROXY ?? "http://localhost:8000";

/**
 * GitHub Pages demo (VITE_SNAPSHOT=1): ship the recorded API responses, and give every page of the
 * single-page app a real HTML file so deep links and refreshes work on a static host.
 */
const snapshotDemo = (): Plugin => ({
  name: "flowforge-snapshot-demo",
  apply: "build",
  closeBundle() {
    cpSync("demo-snapshot", "dist/snapshot", { recursive: true });
    const ids = (dir: string) => [...new Set(readdirSync(`demo-snapshot/${dir}`).map((f) => `${dir}/${f.split(".")[0]}`))];
    for (const d of ["workflows", "executions"]) mkdirSync(`dist/${d}`, { recursive: true });
    for (const route of ["404", "workflows", "executions", "workers", "benchmarks", ...ids("workflows"), ...ids("executions")]) {
      cpSync("dist/index.html", `dist/${route}.html`);
    }
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(process.env.VITE_SNAPSHOT === "1" ? [snapshotDemo()] : [])],
  server: {
    port: 5173,
    proxy: { "/api": { target: apiTarget, changeOrigin: true } },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
