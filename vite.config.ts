import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// Tauri webviews (WebKitGTK, WKWebView, WebView2) all support WOFF2 natively;
// stripping KaTeX's legacy .woff/.ttf fallbacks removes ~875 KB of duplicate assets.
function stripLegacyKatexFonts(): Plugin {
  return {
    name: "strip-legacy-katex-fonts",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("katex.min.css")) return null;
      return {
        code: code.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, ""),
        map: null,
      };
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [stripLegacyKatexFonts(), react()],
  worker: { format: "es" },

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
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2022",
    // Keep Rolldown's native automatic chunk splitting: hand-pinning
    // @excalidraw / mermaid into manualChunks pulls shared modules (React /
    // runtime helpers) into multi-MB lazy chunks and forces cold startup to
    // preload them.
  },
}));
