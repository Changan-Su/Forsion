import { startupAppearanceHtml } from './frontend/startupAppearancePlugin'
import { astryxHasFix } from './frontend/astryxHasPlugin'
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import distribution from './build/distribution.cjs'
import { createRequire } from 'node:module'

const profiles = createRequire(import.meta.url)('./build/product.cjs')

const { product: PRODUCT, digest, plugin } = profiles.selectProduct()
const profileStamp = () => ({
  name: 'isolated-product',
  transformIndexHtml(html: string) {
    // Product names are validated before interpolation.
    return digest ? html.replace('<title>Forsion</title>', '<title>' + PRODUCT.displayName + '</title>') : html
  },
  generateBundle(this: import('rollup').PluginContext) {
    if (digest) this.emitFile({ type: 'asset', fileName: profiles.stamp, source: JSON.stringify(digest) })
  },
})
const DEFINE = {
  __FORSION_PRODUCT__: JSON.stringify(PRODUCT),
  __FORSION_BUNDLE_EXTEND__: JSON.stringify(distribution.bundleExtend),
}

export default defineConfig({
  main: {
    define: { ...DEFINE, __FORSION_ENTRY_PLUGIN__: JSON.stringify(plugin ?? null) },
    plugins: [profileStamp(), externalizeDepsPlugin()],
    build: { lib: { entry: resolve('electron/main.ts') } },
    resolve: { alias: { '@amadeus-shared': resolve('shared/amadeus') } },
  },
  preload: {
    define: DEFINE,
    plugins: [profileStamp(), externalizeDepsPlugin()],
    // p2pPreload = 扶桑根 P2P 隐藏窗专用(RTCPeerConnection 住 renderer 侧,主进程没有);
    // 多入口下产物名跟 entry 键走:out/preload/preload.mjs + out/preload/p2pPreload.mjs。
    build: { lib: { entry: { preload: resolve('electron/preload.ts'), p2pPreload: resolve('electron/p2pPreload.ts'), dictationPreload: resolve('electron/dictationPreload.ts') } } },
    resolve: { alias: { '@amadeus-shared': resolve('shared/amadeus') } },
  },
  renderer: {
    root: resolve('frontend'),
    define: DEFINE,
    plugins: [profileStamp(), startupAppearanceHtml(), astryxHasFix(), react()],
    // 依赖预构建缓存放本检出自己的目录、且与台架(frontend/vite.config.ts,原因写在那边)分开;仪器 check:vitecache。
    cacheDir: process.env.FORSION_VITE_CACHE_DIR || resolve('.vite-cache/renderer'),
    // 允许 ?raw 读取 desktop 根目录的 CHANGELOG.md(位于 renderer root=frontend 之外)。
    // 端口避开 Amadeus(5173)/老 desktop dev。
    server: { port: 5273, strictPort: false, fs: { allow: [resolve('.'), resolve('../lcl')] } },
    build: {
      // dictation.html = 语音输入胶囊(桌面作用域浮层)的轻量入口:不起引擎、不装插件(electron/dictation/capsuleWindow.ts)。
      rollupOptions: { input: { index: resolve('frontend/index.html'), dictation: resolve('frontend/dictation.html') } },
    },
    resolve: {
      // lcl 是直接链进源码的 workspace 目录。独立 worktree 下 Vite/Rollup 可能把宿主与
      // 链接源各解析一份 React，最终在打包版直接触发 invalid hook call。
      // @dnd-kit 三件必须与 frontend/vite.config.ts 同列:sortable 消费 core 的 React Context,
      // 预构建拆成两份后外层 DndContext 与 useSortable 各拿一只 Context —— 表现为仪表盘
      // 拖拽把手存在但 listeners 为空、卡片完全拖不动(dev 实测,A/B 负对照坐实)。
      dedupe: ['react', 'react-dom', '@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
      // @amadeus-shared = vendored Amadeus 同构编译器/IPC 契约;@amadeus = vendored Amadeus 渲染层。
      alias: {
        '@lcl': resolve('../lcl'),
        '@': resolve('frontend/src'),
        '@amadeus': resolve('frontend/src/amadeus'),
        '@amadeus-shared': resolve('shared/amadeus'),
        '@tangu/ui': resolve('frontend/src'), // 宿主用 Tangu 界面一律经这个前缀(check:tanguboundary)
      },
    },
  },
})
