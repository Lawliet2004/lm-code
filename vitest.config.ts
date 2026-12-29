import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Lazy panels and highlighters load on first use; a busy machine needs longer than 5s.
  test: {
    // Normalize khroma's .//index.js imports through Vite in VM workers.
    server: { deps: { inline: ['mermaid', 'khroma'] } },
    testTimeout: 20_000,
    pool: 'vmThreads',
    maxWorkers: 4,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'enterprise/admin/src/**/*.test.{ts,tsx}'],
  },
});
