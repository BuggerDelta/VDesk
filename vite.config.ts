import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig(({ command }) => ({
  // Electron 打包后以 file:// 加载，资源路径必须相对；开发时仍用 '/' 以免影响 HMR 与既有验收脚本
  base: command === 'build' ? './' : '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // 使用官方预打包的浏览器单文件构建（约 590KB，已内联 ORT）：未压缩的 transformers.web.js 超过 1MB，
      // 会触发下方注释中的 esbuild 临时文件删除失败；单文件构建同时免去额外拆分 onnxruntime 依赖。
      '@huggingface/transformers': path.resolve(__dirname, 'node_modules/@huggingface/transformers/dist/transformers.min.js'),
    },
  },
  optimizeDeps: {
    // 内置小模型推理引擎体积大且依赖 WASM/Worker 资源，不参与 dev 预构建；运行时按需动态 import
    exclude: ['@huggingface/transformers'],
  },
  build: {
    // 打包成单个大 chunk 时，esbuild 处理 >1MB 输入会把内容写入临时文件再由子进程删除，
    // 在部分 Windows 环境下删除被拒（Access is denied）导致构建失败；拆包后每个 chunk 均 <1MB。
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          // 应用自身代码按页面 / 核心分组：0.3.3 后单入口 chunk 的「转译前代码」超过 1MB，
          // 会再次触发下方注释里的 esbuild 临时文件删除失败，因此把页面、AI、组件拆成独立 chunk。
          if (!id.includes('node_modules')) {
            const segments = id.split(/[\\/]/);
            const modulesAt = segments.lastIndexOf('modules');
            if (modulesAt >= 0 && modulesAt + 1 < segments.length) return 'page-' + segments[modulesAt + 1];
            // core 与 core/ai 互相引用，单独拆出会形成 circular chunk（core -> core-ai -> core），跨 chunk 初始化顺序会抛 ReferenceError 导致生产构建白屏，故并入 core
          if (id.includes('/src/core/ai/')) return 'core';
            if (id.includes('/src/core/')) return 'core';
            if (id.includes('/src/components/')) return 'ui';
            return;
          }
          if (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) return 'react-vendor';
          if (id.includes('node_modules/katex/')) return 'katex';
          if (id.includes('node_modules/dexie/') || id.includes('node_modules/dexie-react-hooks/')) return 'dexie';
          if (id.includes('node_modules/@dnd-kit/')) return 'dnd-kit';
          if (id.includes('node_modules/lucide-react/')) return 'icons';
          if (id.includes('node_modules/jszip/') || id.includes('node_modules/file-saver/')) return 'export-vendor';
          // 内置小模型推理引擎：仅由 settings 页 / 本地对话按需动态加载，独立成异步 chunk，避免拖慢首屏
          if (id.includes('node_modules/@huggingface/transformers/')) return 'local-transformers';
          if (id.includes('node_modules/onnxruntime-web/') || id.includes('node_modules/@huggingface/jinja/') || id.includes('node_modules/@huggingface/tokenizers/')) return 'local-onnxruntime';
          return 'vendor';
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
    watch: {
      // DSH 写文件会在同目录生成临时目录，忽略以避免 Vite 监听器 EBUSY 崩溃
      ignored: [
        '**/.*.tmpdir/**',
        '**/.*.tmp',
        '**/.tmp-*/**',
        '**/artifacts/**',
        '**/dist/**',
        // 安装包 / APK / 临时构建产物很大，构建时被写入会触发 watcher EBUSY 崩溃
        '**/release/**',
        '**/android/**',
        '**/*.exe',
        '**/*.asar',
      ],
    },
  },
}))
