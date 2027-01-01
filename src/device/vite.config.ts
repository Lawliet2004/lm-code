import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** The colors are shared with the window. Its fonts would only make a phone wait. */
function withoutFonts(): Plugin {
  return { name: 'without-fonts', enforce: 'pre', transform: (code, id) => (id.endsWith('tokens.css') ? { code: code.replace(/@font-face\s*\{[^}]*\}/g, ''), map: null } : null) };
}

/** The page for other devices. It is built on its own, so it carries nothing of
 * the window and the window nothing of it. `sharing.rs` serves `dist/device`. */
export default defineConfig({
  root: import.meta.dirname,
  clearScreen: false,
  plugins: [withoutFonts()],
  build: { target: ['es2022', 'safari15.4'], outDir: path.resolve(import.meta.dirname, '../../dist/device'), emptyOutDir: true, modulePreload: { polyfill: false }, reportCompressedSize: false },
});
