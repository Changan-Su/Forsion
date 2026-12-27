/**
 * 移动端启动模块(被 main.tsx 在垫片就位后动态 import)。
 * 复用 desktop 的主题/i18n/引擎装配(installEngine 注册视图/命令/Space —— inbox/amadeus 的 host gate
 * 在移动端 M0 自然不注册),但渲染 MobileRoot(单列 MobileShell)而非 desktop 的 Dockview Root。
 */
import '@/styles/layers.css' // 层序:必须是第一份 CSS(forsion-guard 最先声明,见 styles/layers.css)
import '@/spaceWindowLanding'
import { seedSingleColumnSpaceWindow } from '@lcl/engine/singleColumnStore'
import { WINDOW_SPACE_ID } from '@lcl/engine'
import { createRoot } from 'react-dom/client'
import { HostMotionConfig } from '@/theme/motionTheme'
import { MobileRoot } from './MobileRoot'
import { IcsSaveToast } from '@/amadeusOverlays'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import '@/styles/base.css'
import '@/amadeus-host.css'
import { applyTheme, preloadAllThemes } from '@/theme/loader'
import { resolveInitialMode, resolveInitialLang, resolveInitialSkin, resolveInitialBg } from '@/theme/registry'
import { useTheme } from '@/stores/themeStore'
import { useApp } from '@/stores/appStore'
import { LocaleProvider, resolveInitialLocale, translate } from '@/i18n'
import '@/i18n.generated'
import { installEngine } from '@/bootstrapEngine'
import { activateTangu } from '@tangu/ui/features/tangu' // 手机照旧静态编进 APK(界面热更新只做桌面)
import { installSmoothCaret } from '@/smoothCaret'
import { installViewportLock } from '@/viewportLock'
import { applyUiFonts } from '@/uiFont'
import { recordError } from '@/diag'
import { installSpaceShortcuts } from './spaceShortcuts'
import { installLauncherIcon } from './launcherIcon'
import { installUnitsEntry } from './UnitsSheet'
import { installLiveIsland } from './liveIsland'
import { installRestoreSnapshot } from './restoreSnapshot'
import { installCallKeep } from './callKeep'
import { installNativeModelPicker } from './nativeModelPicker'
import { installNativeSheet } from './nativeSheet'
import { installNativeChrome } from './nativeChrome'
import { browserChromeInstalled, installBrowserChrome } from './browserChrome'
import { installNativeFilePicker } from './nativeFiles'
import { installIosKeyboard } from './iosKeyboard'
import { installIosLongPress } from './iosLongPress'
import { installShareInbox } from './shareInbox'
import { installPhoneControl } from './phoneControl'
import { installBoardAgentSurface } from '@/amadeus/boardAgent/surface'
import { installLocalEngine } from './localEngine'
import { installPhoneGuideHost } from './phoneGuide'
import { installTapRipple } from './tapRipple'
import { installPhonePageViews } from './phonePages'
import './plugins/penzorMobile.css'
import { App as CapApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'

window.addEventListener('error', (e) => { console.error('[tangu-mobile] window error:', e.error || e.message) })
window.addEventListener('unhandledrejection', (e) => { console.error('[tangu-mobile] unhandledrejection:', e.reason) })

try { document.documentElement.lang = resolveInitialLocale() === 'zh' ? 'zh-CN' : 'en' } catch { /* ignore */ }

let initSeed: string | undefined
let persistedLang: string | null = null
try { initSeed = localStorage.getItem('forsion_theme_seed') || undefined } catch { /* ignore */ }
try { persistedLang = localStorage.getItem('forsion_theme_lang') } catch { /* ignore */ }
try {
  applyTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), resolveInitialMode(), { customColor: initSeed })
  preloadAllThemes()
  document.documentElement.style.removeProperty('background')
  void useTheme.getState().initThemes(persistedLang)
  // ⚠️与 desktop main.tsx 同一行,不能只加一边:appStore 缺省 `tr` 是 `(k) => k`,LocaleProvider
  // 要等 React 挂载才 setTr,而 installEngine() 里的 Space.build() → openView() 跑在那之前 ——
  // 那一刻的 displayName 是裸键且被快照进标签标题(desktop 实测:主页标签写着 `space.home`)。
  // ⚠️check:parity 抓不到这条(`setTr(translate)` 不是「导入名直接调用」那种形态,属它已登记的假阴性)。
  useApp.getState().setTr(translate)
  seedSingleColumnSpaceWindow()
  installEngine(activateTangu, { explicitMediaResume: Capacitor.getPlatform() === 'android' })
  // Preserve the position on interruptions. Resuming the Activity must never start audio on its own.
  const interruptMedia = () => window.dispatchEvent(new Event('forsion:media-interruption'))
  if (Capacitor.isNativePlatform()) void CapApp.addListener('pause', interruptMedia).catch(() => {})
  document.addEventListener('visibilitychange', () => { if (document.hidden) interruptMedia() })
  installNativeModelPicker()
  // Android 原生半屏(菜单 / 输入 / 确认)与原生顶栏:都是可选宿主,非 Android 或插件缺席时整段早退。
  // 顶栏必须在首次渲染前装上,单列壳首帧就不画 Web 胶囊顶栏(否则先闪一下再消失)。
  installNativeSheet()
  installNativeChrome()
  // 网页(Tangu Web / Unit 设备页,webShim / unitShim)也消费同一套移动导航 / 顶栏 / 半屏协议,由 DOM 宿主画。
  // Android 的原生宿主仍由上面安装。移动 App 自己的包(mobileShim,`tangu.mobile`)在普通浏览器里跑时 = 开发 / 台架替身
  // (mobile 的 e2e:* 与 phone-stage / pad-stage 出图台架):照旧走壳自带的 Web 顶栏回落,不装这层。
  // iOS App 没有自己的原生外壳,也用这套 DOM 宿主:两端是同一份导航,差别只在谁来画。
  if (Capacitor.getPlatform() === 'ios' || (!Capacitor.isNativePlatform() && !window.tangu?.mobile)) installBrowserChrome()
  installIosKeyboard()
  installIosLongPress()
  // 按压反馈:Android App 与网页移动壳里是从落点散开的水波纹(别的端仍是 base.css 那层整块变灰)。
  if (Capacitor.getPlatform() === 'android' || browserChromeInstalled()) installTapRipple()
  // 手机 Dock 的「应用」「我」两整页(lcl phoneDock.ts):装上之后,画 Dock 的宿主(原生 / 网页)在竖屏单列时是固定五格。
  installPhonePageViews()
  // 系统文件选择器(window.tangu.pickFiles):原生半屏里点「添加文件」时 WebView 没有用户激活,文件 input 打不开。
  installNativeFilePicker()
  // 丝滑光标:desktop 在 main.tsx 装,移动端走的是本模块 —— 漏装过一轮(用户实报「移动端没生效」)。
  // 缺席即关(设置→外观里开);软键盘的重定位与偏移补偿在 smoothCaret 里接 visualViewport。
  // (旧注释写的「移动端没有设置开关」是错的:不列的只有「常规」页,「外观」页是共用的,
  //  丝滑光标与字体三档的开关在移动端照样渲染 —— 见 SettingsModal 的 theme tab。)
  installSmoothCaret()
  // 视口滚动锁:页面本身永不该滚;滚起来就弹回去(见 viewportLock.ts 的病理与实测)。
  installViewportLock()
  // 界面字体三档:设置→外观里的那三个输入框**没有桌面门控**,移动端本来就能改、改完当场生效
  // (setFont 自己调 applyUiFonts),但启动时没人读回 localStorage → 重启即回退。半坏比没有更糟。
  applyUiFonts()
  // 安卓 Space 快捷方式(长按 app 图标出 Space 列表 / 固定某个 Space 到桌面 / 接住点击)。
  // 必须排在 installEngine 之后:Space 是在那里面注册的,早了发布出去是空名单。
  installSpaceShortcuts()
  // 桌面图标跟随设置里选的内置应用图标。
  if (!WINDOW_SPACE_ID) installLauncherIcon()
  // 分享到 Forsion(系统分享面板送来的文字 / 文件 → 先出半屏挑去处:会话的输入框或一篇笔记)。同样排在 installEngine 之后:要用到 Space 与聊天视图。
  if (!WINDOW_SPACE_ID) installShareInbox()
  // 互联设备入口(⋯ 菜单,Forsion Unit):数据桥在才上架 —— App(mobileShim)有 unitsList,
  // 设备页(unitShim)没有(设备页里不套设备页),自然隐藏。
  // 这台手机(本机引擎,第 1 期):原生 ForsionLocalEngine 在(带启动器的测试渠道包)才装上 window.tangu.localEngine,
  // 「在哪运行」里的「这台手机」一行与侧栏分组都看它;排在 installUnitsEntry 前,弹层第一次打开就读得到状态。
  installLocalEngine()
  installUnitsEntry()
  // 灵动岛:agent 在跑时把进度 / 待审批贴到各家的岛上(Android 16 Live Updates),点岛回到那个会话。
  if (!WINDOW_SPACE_ID) installLiveIsland()
  // 系统还原(后台被杀后回来)时放回上次开着的会话和没发的字;Space 由 resolveStartupTarget 回到上次那个。
  installRestoreSnapshot()
  if (!WINDOW_SPACE_ID) installCallKeep()
  // 手机操控(T1):把原生 PhoneControl 登记成 client surface `phone`(设置行 + startRun 的能力声明)。
  if (!WINDOW_SPACE_ID) installPhoneControl()
  // Tangu 白板工具(同 desktop main.tsx):Xuan 带 agent 核心时声明 board.agent;发起这条 run 的那个窗口执行,所以每个窗口都装。
  installBoardAgentSurface()
  // 手机首次引导:把「在哪运行」「想让它做哪些事」两屏和名册预读登记给共用向导(只在手机 App 的包里,向导挂载前)。
  installPhoneGuideHost()
} catch (err) {
  console.error('[tangu-mobile] init failed, continue to mount:', err)
  recordError('init', err) // 同 desktop main.tsx:被 catch 吞掉的启动错误不派发 window 'error'
}

// framer 也跟系统「减少动态效果」(走查续八 8.3)与设置里的「只淡入淡出」:位移 / 缩放 / 布局动画停,只留透明度;CSS 那半在 styles/base.css。
createRoot(document.getElementById('root')!).render(
  <LocaleProvider>
    <HostMotionConfig>
      <ErrorBoundary>
        <MobileRoot />
        <IcsSaveToast />
      </ErrorBoundary>
    </HostMotionConfig>
  </LocaleProvider>,
)
