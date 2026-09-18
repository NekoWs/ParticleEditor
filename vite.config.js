import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  optimizeDeps: {
    // 显式列出运行时用到的依赖（含只在动态 import 里出现的），让预打包一次完成，
    // 避免首次加载途中才发现依赖、临时预打包并整页重载。
    include: [
      'three',
      '@codemirror/autocomplete',
      '@codemirror/commands',
      '@codemirror/language',
      '@codemirror/lint',
      '@codemirror/search',
      '@codemirror/state',
      '@codemirror/view',
      '@lezer/highlight',
      'codemirror',
      'meyda',
      'web-audio-beat-detector',
      '@tauri-apps/api/window',
      '@tauri-apps/plugin-dialog',
      '@tauri-apps/plugin-fs',
    ],
  },
  build: {
    outDir: 'dist',
    rolldownOptions: {
      output: {
        // 把 three 单独拆包，避免主 bundle 过大并改善浏览器缓存命中。
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    globals: true,
    setupFiles: ['test/setup.js'],
  },
});
