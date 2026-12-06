import { defineConfig } from 'vite';

/**
 * Vite ビルドおよび開発サーバー設定
 */
export default defineConfig({
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
