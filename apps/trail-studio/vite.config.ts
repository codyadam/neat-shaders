import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  worker: { format: "es" },
  // Keep Vite from picking up the parent Next.js app's postcss.config.mjs.
  css: { postcss: { plugins: [] } },
});
