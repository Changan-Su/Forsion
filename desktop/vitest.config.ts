import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  server: { fs: { allow: [resolve(__dirname, '..')] } }, // LCL tests live alongside desktop, including in isolated worktrees.
  resolve: {
    // Phone components tested here must also resolve when only desktop deps are installed.
    dedupe: ['react', 'react-dom', 'zustand', 'lucide-react'],
    alias: {
      '@lcl': resolve(__dirname, '../lcl'),
      '@': resolve(__dirname, 'frontend/src'),
      '@amadeus-shared': resolve(__dirname, 'shared/amadeus'),
      '@amadeus': resolve(__dirname, 'frontend/src/amadeus'),
      '@tangu/ui': resolve(__dirname, 'frontend/src'),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['frontend/src/testSetup.ts'], // 语言钉成 zh,见文件内注释
    include: ['frontend/src/**/*.test.{ts,tsx}', 'electron/**/*.test.ts', 'shared/**/*.test.ts', 'products/**/*.test.ts', '../lcl/engine/**/*.test.ts', '../lcl/spaces/**/*.test.ts'],
  },
})
