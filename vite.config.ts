import { defineConfig } from 'vite';

// 潮间带调查规划系统 —— Vite 配置
export default defineConfig({
  base: './',
  server: {
    port: 5173,
    host: '127.0.0.1',
    strictPort: false,
  },
  preview: {
    port: 4173,
    host: '127.0.0.1',
  },
  build: {
    target: 'ES2022',
    chunkSizeWarningLimit: 1600,
  },
});
