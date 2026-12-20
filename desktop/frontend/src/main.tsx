import './sandbox/seed' // 插件沙箱首屏的语言 / 主题:必须排第一,store 一被 import 就读 localStorage(普通实例 no-op)
import './amadeus/bridgeShell' // window.amadeus 转发壳(桌面):必须早于任何走到 amadeus/api.ts 的模块(它在求值时捕获);网页 / 台架 no-op
import './styles/layers.css' // 层序:第一份 CSS(seed 不带样式),forsion-guard 最先声明
import './spaceWindowLanding'
import { createRoot } from 'react-dom/client'
import { HostMotionConfig } from './theme/motionTheme'
import { Root } from './Root'
import { productBrand } from './buildProduct'
import { ProductFrame } from './ProductFrame'
import { ErrorBoundary } from './components/ErrorBoundary'
import { installLocalUnitTaskbarIcon } from './components/localUnits'
import './styles/base.css'
import './styles/windowsType.css'
import './amadeus-host.css' // Amadeus Space:vendored 渲染层样式(均 scoped,不碰 Tangu :root)
import { applyTheme, preloadAllThemes } from './theme/loader'
import { resolveInitialEffectiveMode, resolveInitialLang, resolveInitialSkin, resolveInitialBg } from './theme/registry'
import { useTheme } from './stores/themeStore'
import { useApp } from './stores/appStore'
import { LocaleProvider, resolveInitialLocale, translate } from './i18n'
import './i18n.generated' // 注册全量翻译字典(渲染前)
import { installEngine } from './bootstrapEngine'
import { loadTanguEntry } from './coreTangu/load'
import { readTanguChatViews } from './amadeus/plugins/tanguSeam'
import { unitWindowId, windowKind } from './windowKind'
import { DetachedRoot } from './DetachedRoot'
import { UnitWindowRoot } from './UnitWindowRoot'
import { MiniRoot } from './MiniRoot'
import { SyncFocusCapability } from './sync/v2/SyncFocusCapability'
import { FloatingRoot } from './FloatingRoot'
import { PipRoot } from './PipRoot'
import { installComputerUsePipHost } from './computerUsePipHost'
import { installMultiWindow } from './multiWindow'
import { installKeepAwakeReport } from './keepAwakeReport'
import { installTelemetryReport } from './telemetryReport'
import { installCreationAutoVersion } from './creationAutoVersion'
import { installSmoothCaret } from './smoothCaret'
import { installViewportLock } from './viewportLock'
import { applyUiFonts } from './uiFont'
import { recordError } from './diag'
import { startDesktopOnlineVault } from './amadeus/desktopOnlineVault'
import { installAccountTransition } from './services/accountTransition'
import { installTabTitleBar, installMacTrafficLights } from './tabTitleBar'
import { installSandboxHook } from './sandbox/sandboxWindow'
import { installPluginSandboxSurface } from './services/pluginSandboxSurface'
import { installBoardAgentSurface } from './amadeus/boardAgent/surface'

installSandboxHook() // 插件沙箱那份:主进程经 executeJavaScript 调的钩子(普通实例 no-op)
installPluginSandboxSurface() // 用户那份:声明 plugin.sandbox,接 plugin_sandbox 工具的 client_cmd
installBoardAgentSurface() // Tangu 白板工具:Xuan 带 agent 核心时声明 board.agent,接 board_edit / board_look 的 client_cmd

// Register for all desktop windows before workspace/Amadeus initialization.
installAccountTransition()
installTabTitleBar()
installMacTrafficLights()

// 全局错误兜底:ErrorBoundary 只接 React 渲染期异常,接不到事件回调/异步里的未捕获错误,
// 也接不到渲染进程级崩溃。这里至少把它们记到 console(配合主进程崩溃自愈),便于诊断白屏。
window.addEventListener('error', (e) => { console.error('[tangu] window error:', e.error || e.message) })
window.addEventListener('unhandledrejection', (e) => { console.error('[tangu] unhandledrejection:', e.reason) })

// 仅设计预览:#preview 用样例数据渲染新视觉(无后端即可截图评审),正常 app 不受影响。
const isPreview = (() => { try { return location.hash === '#preview' } catch { return false } })()
// 多窗口分流:主进程开卫星窗时经 ?window= 注入(detached=无 ribbon dockview / mini=悬浮卡片)。
const kind = windowKind()
try { document.documentElement.dataset.window = kind } catch { /* ignore */ }
if (!isPreview && kind === 'main') installLocalUnitTaskbarIcon()

// 首屏即按持久化 locale 设 <html lang>(同 FOUC 主题)。
try { document.documentElement.lang = resolveInitialLocale() === 'zh' ? 'zh-CN' : 'en' } catch { /* ignore */ }

// macOS 标题栏为交通灯留白，Windows 的后台进程视图使用内置等宽字体。
const platform = window.tangu?.platform
if (platform === 'darwin') document.documentElement.dataset.platform = 'mac'
if (platform === 'win32') document.documentElement.dataset.platform = 'win'

// index.html 的 FOUC 脚本已设 data-theme/data-skin/data-bg/.dark;这里接管为 registry 校验过的 语言×主题色×背景色 并激活其 CSS。
let initSeed: string | undefined
let persistedLang: string | null = null
try { initSeed = localStorage.getItem('forsion_theme_seed') || undefined } catch { /* private mode */ }
// 在 applyTheme 覆写 forsion_theme_lang 之前先抓住原始值:磁盘语言(用户主题)首屏未加载会被回退到 lovable,
// initThemes 据此把它接回来。
try { persistedLang = localStorage.getItem('forsion_theme_lang') } catch { /* private mode */ }
// Tangu 入口:打包版从引擎选中的目录取界面包(界面热更新 4b,coreTangu/load.ts),其余动态 import 编进宿主的那份。
// 拿到之后再装主题 / 引擎、挂 React:dev 里 Tangu 的 <style> 是在 import 求值时插进去的、早于主题样式,打包版照这个先后。
// ⚠️别写成顶层 await:Tangu 的 chunk 和共享表要从本入口的 chunk 里取宿主模块,入口等它们、它们等入口求值完 = 死锁,
// 白屏且一个报错都没有(4b 实测)。
// A disposable trial has only the private sample listener. Never bootstrap the installed plug-in inventory.
if (!window.tangu?.sandbox?.self.deepTrial) void loadTanguEntry().then(async (activateTangu) => {
  if (!isPreview) await startDesktopOnlineVault().catch((err) => recordError('init', err))
  boot(activateTangu)
}, (err) => {
  console.error('[tangu] Tangu UI failed to load:', err)
  recordError('init', err)
})

function boot(activateTangu: Parameters<typeof installEngine>[0]): void {
  // 主题/引擎初始化是模块级副作用,跑在 React 挂载之前 —— 任一处抛错都会让 React 永不挂载 = 白屏。
  // 包 try/catch:即便初始化失败也继续挂载(退化样式总好过白屏)。
  try {
    applyTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), resolveInitialEffectiveMode(), { customColor: initSeed, persist: !productBrand })
    preloadAllThemes()
    document.documentElement.style.removeProperty('background') // 交还给主题 CSS
    // 合并 <home>/themes 的磁盘主题,并把首屏被回退的磁盘语言接回来(迁移出来的 soft-custom 也在这里接管一次)。
    void useTheme.getState().initThemes(persistedLang)
    // ⚠️**先接翻译再注册引擎**:appStore 的缺省 `tr` 是 `(k) => k`,而 LocaleProvider 要等 React 挂载
    // 才 setTr。installEngine() 里的 registerSpaces() → Space.build() → openView() 就发生在这之前,
    // 那一刻取到的 displayName 会是裸键、且被**快照**进标签页标题(实测:主页标签写着 `space.home`)。
    // 详见 i18n.translate 的注释。这行不能挪进 React。
    useApp.getState().setTr(translate)
    // 注册引擎贡献项(视图/命令/ribbon/状态项),须在 WorkspaceHost 挂载前。
    installEngine(activateTangu)
    // 多窗接线:把引擎 detach 缝接到 window.tangu(桌面);web/移动 no-op。须在任何 WbTab 渲染前设好缝。
    installMultiWindow()
    // Computer Use 悬浮小画面:别的窗口替 pip 回答「停止 / 这一轮的状态」(pip 自己没挂上那一轮);pip 窗与 web/移动 no-op。
    installComputerUsePipHost()
    // 有会话运行时不休眠(设置→常规,默认关):在飞 run 数报主进程;web/移动 no-op。
    installKeepAwakeReport()
    // 帮助改进 Forsion:本窗的崩溃 / 卡顿 / 功能使用报给主进程(转给 Extend,发不发它定);没有带遥测的 Extend 时 no-op。
    installTelemetryReport()
    // 造物里的项目:不管在哪个 Space 跑的 agent,一轮跑完宿主都存一版(git 版本历史)。
    installCreationAutoVersion()
    // 丝滑光标(默认关;设置→外观开关)。
    installSmoothCaret()
    // 视口滚动锁:页面本身永不该滚;滚起来就弹回去(见 viewportLock.ts 的病理与实测)。
    installViewportLock()
    // 界面字体覆盖(设置→外观;缺席=跟随主题,不注入任何声明)。
    applyUiFonts()
  } catch (err) {
    console.error('[tangu] init failed, continue to mount:', err)
    recordError('init', err) // 被 catch 吞掉的启动错误不派发 window 'error',手动记进导出日志
  }

  // 不用 React.StrictMode:其开发期 double-invoke 会重复初始化 Amadeus Space 的 Milkdown 编辑器。
  // framer 也跟系统「减少动态效果」(走查续八 8.3)与设置里的「只淡入淡出」:位移 / 缩放 / 布局动画停,只留透明度;CSS 那半在 styles/base.css。
  createRoot(document.getElementById('root')!).render(
    <LocaleProvider>
      <HostMotionConfig>
        <ErrorBoundary>
          {!isPreview && !productBrand && kind === 'main' && <SyncFocusCapability />}
          {isPreview ? <PreviewChat /> : kind === 'mini' ? <MiniRoot /> : kind === 'floating' ? <FloatingRoot /> : kind === 'pip' ? <PipRoot /> : kind === 'detached' ? (unitWindowId() ? <UnitWindowRoot /> : <DetachedRoot />) : productBrand ? <ProductFrame brand={productBrand} /> : <Root />}
        </ErrorBoundary>
      </HostMotionConfig>
    </LocaleProvider>,
  )
}

// 外观预览窗口(#preview)的样例对话是 Tangu 交出来的(核心插件化 2e-7);installEngine() 已在上面跑过,槽已注册
function PreviewChat() {
  const Preview = readTanguChatViews()?.Preview
  return Preview ? <Preview /> : null
}
