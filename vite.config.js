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
      '@tauri-apps/api/window',
      '@tauri-apps/plugin-dialog',
      '@tauri-apps/plugin-fs',
    ],
  },
  build: {
    outDir: 'dist',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // WebGL 渲染器依赖 Three 的数学、几何与场景核心，分开缓存这两层。
            { name: 'three-core', test: /node_modules\/three\/build\/three\.core\.js$/, priority: 30 },
            { name: 'three-renderer', test: /node_modules\/three\//, priority: 20 },
            { name: 'translations', test: /\/src\/i18n\/langs\.js$/, priority: 10 },
            // 时间轴预览与源码编辑共用粒子脚本编译器和运行时。
            { name: 'particle-runtime', test: /\/src\/script\// },
            // 模板、默认参数和预设脚本共享一组，可随素材更新独立缓存。
            { name: 'effect-presets', test: /\/src\/effects\/(draw-presets|effect-templates|spectral-orbit)\.js$/ },
            // 视口几何包含选中光源线框、拖尾路径采样及其贴图网格。
            { name: 'viewport-geometry', test: /\/src\/(viewport\/(light-guide|ribbon-preview)|effects\/particle-motion-preview)\.js$/ },
          ],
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
