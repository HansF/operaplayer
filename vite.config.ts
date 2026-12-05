import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Own port: the default 5173 is shared by every Vite app, so a service worker left
  // behind by another project on that origin can hijack this one.
  preview: { port: 5392, strictPort: true },
  server: {
    port: 5391,
    strictPort: true,
    // The ETL workspace holds multi-GB archives; keep the dev watcher out of it.
    watch: { ignored: ["**/data/raw/**", "**/data/extracted/**", "**/etl/**", "**/.venv/**"] },
  },
});
