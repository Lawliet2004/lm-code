import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The console shares its components and dependencies with the desktop app.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: { outDir: path.resolve(import.meta.dirname, 'dist'), emptyOutDir: true, sourcemap: false },
  server: {
    port: 8788,
    strictPort: true,
    fs: { allow: [path.resolve(import.meta.dirname, '../..')] },
    proxy: { '/v1': 'http://127.0.0.1:8787' },
  },
});
