import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
// @ts-expect-error type error without @types/node package
import { dirname, resolve } from "node:path";
// @ts-expect-error type error without @types/node package
import { fileURLToPath } from "node:url";

const rootDir = dirname(fileURLToPath(import.meta.url));

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  define: {
    'process.env.IS_PREACT': JSON.stringify('false'),
  },

  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, 'index.html'),
        overlay: resolve(rootDir, 'src/overlay/index.html'),
        annotate: resolve(rootDir, 'src/overlay/annotate.html'),
        hud: resolve(rootDir, 'src/overlay/hud.html'),
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      // 4. `.tmp` holds QA WebView2 profiles. Watching them crashed the dev
      //    server outright: WebView2 holds a lock on its Cookies file and the
      //    watcher died with EBUSY, taking `bun run dev` down with it.
      ignored: ["**/src-tauri/**", "**/.tmp/**"],
    },
  },
}));
