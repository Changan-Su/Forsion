/**
 * 内置插件「主页」= Home Space、主页和原生工作区左栏。参照旧 `apps/Archived/Forsion-Desktop` 的桌面首页
 * (壁纸 + 大时钟 + AI 输入区 + 底部 Dock)在 LCL 引擎里重写;旧版 Dock 上管的那排「app」,
 * 在 Genesis 里对应的概念就是 **Space**,所以坞直接列 spaceRegistry,不另存一份图标表。
 *
 * 为什么是宿主原生视图而不是真外置插件(同 browser/terminal/calendar 那条理由):外置插件 API 是
 * `new Function(setup(ctx))` + 纯 DOM mount,而这个视图要读 spaceRegistry 并 `setActiveSpace`、
 * 要走 `openNewChat` + appStore.send 的新对话门面 —— 都是宿主内部面。所以做成宿主原生形态,
 * 只在插件页以插件卡露出并可开关:关掉 = 视图反注册 + Space 撤下(ribbon 图标消失)。
 *
 * ⚠️两处注册点(与 builtins/calendar 同一条不对称,理由逐字相同):
 *  · **启动** = `spaces.tsx` 的 SPACES 里按开关声明式带上 —— 保住 ribbon 的默认槽位(注册序 = 默认序,
 *    主页排第一),也保住「上次退出停在主页」的启动恢复(registerSpaces 的 fallback 会把**未注册**的
 *    活动 Space 打回产品默认并持久化)。
 *  · **运行时开关** = installHomepageSpace / removeHomepageSpace(builtins/index 的 applyBuiltin 调,
 *    含跨窗 storage 事件)。installHomepageSpace 幂等,启动那次注册过就不再动。
 *
 * 视图走 lazyRetry:本模块被 builtins/index 静态引,而 index 要能在 node 单测里导入
 * (HomepageView 里的 useApp / engine store 在 node 里活不下来)。
 */
import { installHomeCards } from './homeCards'
import { Suspense, useState } from 'react'
import { FolderOpen, House } from 'lucide-react'
import {
  registerView, registerSpace, unregisterSpace, addRibbonIcon, removeRibbonIcon,
  setActiveSpace, useSpaceStore, useWorkspace, Skeleton,
} from '@lcl/engine'
import type { SpaceDefinition, PersistedPanel, ViewProps } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import type { ViewContribution } from '@amadeus/plugins/types'
import { claimedHostView } from '../../../shared/corePlugins'
import { PluginViewHost } from '../pluginViews'
import { lazyRetry } from '../lazyRetry'
import { registerMessages } from '../i18n'
import { useApp } from '../stores/appStore'
import { useHomeAccount } from '../views/homeAccount'
import { PRODUCT } from '../product'
import { SpaceButton } from '../components/SpaceButton'

const HomepageView = lazyRetry(() => import('../views/HomepageView').then((m) => ({ default: m.HomepageView })))

registerMessages({
  'homeSync.paused':{zh:'组件同步暂时失败，已保留智库中的版本。请在原主页的导出菜单检查同步。',en:'Widget sync failed. The vault version was kept. Check sync in the original home’s Export menu.'},
  'homeFiles.portableToday': {zh:'今日安排',en:'Daily planner'},
  'homeFiles.portableClassic': {zh:'经典主页',en:'Classic home'},
  'homeFiles.localFailure': {zh:'无法读取或保存本机布局，请检查浏览器存储或重新加载。',en:'Cannot read or save the local layout. Check browser storage or reload.'},
  'homeFiles.missingVault': {zh:'当前智库中找不到这份主页。请检查同步状态或选择其他主页。',en:'Home missing in this vault. Check sync or select another home.'},
  'homeFiles.HomeWorkspace': { zh: '主页工作区', en: 'Home workspace' },
  'home.builtinDesc': {
    zh: '用仪表盘安排今天、继续工作或打开经典主页。',
    en: 'Plan your day, resume work or switch to classic Home.',
  },
  'home.greet.morning': { zh: '早上好', en: 'Good morning' },
  'home.greet.afternoon': { zh: '下午好', en: 'Good afternoon' },
  'home.greet.evening': { zh: '晚上好', en: 'Good evening' },
  'home.greet.night': { zh: '夜深了', en: 'Working late' },
  'home.greet.morning.named': { zh: '早上好，{name}', en: 'Good morning, {name}' },
  'home.greet.afternoon.named': { zh: '下午好，{name}', en: 'Good afternoon, {name}' },
  'home.greet.evening.named': { zh: '晚上好，{name}', en: 'Good evening, {name}' },
  'home.greet.night.named': { zh: '夜深了，{name}', en: 'Working late, {name}' },
  'home.pinnedSpaces': { zh: '前置 Space', en: 'Pinned Spaces' },
  'home.spaceCount': { zh: '{n} 个 Space', en: '{n} Spaces' },
  'home.newFolder': { zh: '新建收纳夹', en: 'New folder' },
  'home.showAll': { zh: '全部 Spaces', en: 'All Spaces' },
  'home.showAllCount': { zh: '全部 · {n}', en: 'All · {n}' },
  'home.organizer.title': { zh: 'Space 收纳', en: 'Space organizer' },
  'home.organizer.hint': { zh: '拖动调整顺序，拖到收纳夹上即可归类；右键空白处也能打开这里', en: 'Drag to reorder or drop onto a folder. Right-click blank space to return here.' },
  'home.noSpaces': { zh: '还没有可打开的 Space', en: 'No Spaces are available yet' },
  'home.folderCount': { zh: '{n} 项', en: '{n} items' },
  'home.folderEmpty': { zh: '把下方架子里的 Space 拖到这个收纳夹上', en: 'Drag a Space from the shelf onto this folder' },
  'home.folderHint': { zh: '拖动可调整顺序，右键可移出收纳夹', en: 'Drag to reorder, or right-click to move an item out' },
  'home.wallpaper.open': { zh: '壁纸与主页外观', en: 'Wallpaper and Home appearance' },
  'home.wallpaper.title': { zh: '主页壁纸', en: 'Home wallpaper' },
  'home.wallpaper.subtitle': { zh: '选择舞台，玻璃和聚焦效果会随之响应', en: 'Choose the stage for glass and focus effects' },
  'home.wallpaper.source': { zh: '壁纸来源', en: 'Wallpaper source' },
  'home.wallpaper.theme': { zh: '主题背景', en: 'Theme' },
  'home.wallpaper.bing': { zh: '必应', en: 'Bing' },
  'home.wallpaper.image': { zh: '图片', en: 'Images' },
  'home.wallpaper.themeHint': { zh: '随深浅模式与主题色变化的 Forsion 图形背景', en: 'Forsion graphic backgrounds that follow appearance and accent colors' },
  'home.wallpaper.preset.orbit': { zh: '星轨', en: 'Orbit' },
  'home.wallpaper.preset.path': { zh: '日行', en: 'Sun path' },
  'home.wallpaper.preset.paper': { zh: '素笺', en: 'Paper' },
  'home.wallpaper.preset.rings': { zh: '扶桑环', en: 'Forsion rings' },
  'home.wallpaper.preset.glyph': { zh: '字阵', en: 'Glyphs' },
  'home.wallpaper.mine': { zh: '我的图片', en: 'My image' },
  'home.wallpaper.upload': { zh: '上传图片', en: 'Upload image' },
  'home.wallpaper.motion': { zh: '动态效果', en: 'Motion' },
  'home.wallpaper.motionHint': { zh: '星轨的行星慢慢公转，日行的日月光晕呼吸，字阵在打字、点空白处时漾开涟漪；素笺、扶桑环不动', en: 'The Orbit planet slowly circles, the Sun path glow breathes, and Glyphs ripple as you type or click empty space; Paper and Forsion rings stay still' },
  'home.wallpaper.motionReduced': { zh: '系统已打开「减弱动态效果」，这里跟着系统', en: 'Reduce motion is on in your system, so this follows it' },
  'home.wallpaper.motionFadeOnly': { zh: '已打开「只淡入淡出」（设置 → 外观），这里跟着它', en: 'Fade only is on (Settings → Appearance), so this follows it' },
  'home.wallpaper.daily': { zh: '每日自动更新', en: 'Update daily' },
  'home.wallpaper.refresh': { zh: '刷新', en: 'Refresh' },
  'home.wallpaper.loading': { zh: '正在获取必应壁纸…', en: 'Loading Bing wallpapers…' },
  'home.wallpaper.bingError': { zh: '暂时无法获取必应壁纸，可以稍后重试', en: 'Bing wallpapers are unavailable right now. Try again later.' },
  'home.wallpaper.customHint': { zh: '原图仅保存在这台设备上，最大 32 MB', en: 'The original stays on this device, up to 32 MB' },
  'home.wallpaper.replace': { zh: '更换图片', en: 'Replace image' },
  'home.wallpaper.remove': { zh: '移除并恢复主题', en: 'Remove and use theme' },
  'home.wallpaper.invalid': { zh: '请选择可读取的图片文件', en: 'Choose a readable image file' },
  'home.wallpaper.tooLarge': { zh: '图片超过 32 MB，请先压缩后再试', en: 'The image is over 32 MB. Compress it and try again.' },
  'home.wallpaper.focusBlur': { zh: '聚焦景深', en: 'Focus depth' },
  'home.wallpaper.focusBlurHint': { zh: '操作输入框、模型或模式等控件时柔化背景', en: 'Soften the stage while using the chat input, model, mode, or related controls' },
  'home.wallpaper.vignette': { zh: '压暗背景', en: 'Dim background' },
  'home.wallpaper.vignetteHint': { zh: '让文字和控件在明亮壁纸上保持清晰', en: 'Keep text and controls legible on bright images' },
  'home.claimed': { zh: '主页内容现在来自「主页」插件；关掉那个插件就换回内置的。', en: 'Home content now comes from the Home plugin. Turn that plugin off to switch back to the built-in one.' },
})

/** 主页视图芯(主页插件化 S1,2026-10-18):核心插件 forsion-home 开着且注册了 `home` 视图 → 画它;
 *  没装、关着、或这一版挂载抛错 → 画内置那份。Space、`homepage` 视图类型、Ribbon 槽位一律不动(见 shared/corePlugins 的 HOST_VIEW_CLAIMS)。 */
const PortableHome = lazyRetry(() => import('../views/PortableHome'))
const HomeWorkspace = lazyRetry(() => import('../views/HomeWorkspace').then(m => ({ default: m.HomeWorkspace })))
const HomePanel = lazyRetry(() => import('../views/HomeWorkspace').then(m => ({ default: m.HomePanel })))
function HomepageSlot(props: ViewProps) {
  const account = useApp(s => s.authInfo?.accountId ?? '')
  // 本机主页按「上次的账号」先挂:登录用户冷启动、账号还没报上来时也能找到默认项和缓存(只读画面)
  const home = useHomeAccount().account
  const content = <HomepageContent {...props} />
  const claimed = useHomepageClaimed()
  if (!window.tangu?.backendStatus || !window.tangu.platform) return claimed ? content :
    <Suspense fallback={<Skeleton variant="document" />}><PortableHome account={account}>{content}</PortableHome></Suspense>
  return <Suspense fallback={<Skeleton variant="document" />}>
    <HomeWorkspace key={home} account={home}>{content}</HomeWorkspace>
  </Suspense>
}
function HomepageContent(props: ViewProps) {
  const claim = usePluginStore((s) => claimedHostView(s, 'homepage'))
  // 只记「这一版」挂失败:插件重载出新的 item 就再试一次
  const [failed, setFailed] = useState<ViewContribution | null>(null)
  if (claim && claim.item !== failed) {
    return (
      <div data-home-body="plugin" style={{ height: '100%', minHeight: 0 }}>
        <PluginViewHost def={claim.item} pluginId={claim.pluginId} onMountError={() => setFailed(claim.item)} {...props} />
      </div>
    )
  }
  return <Suspense fallback={<Skeleton variant="document" />}><HomepageView {...props} /></Suspense>
}

/** 设置 → 插件里内置主页那张卡下面的一行(和日历的 `calendar.yielded` 同一位置)。 */
export const useHomepageClaimed = (): boolean => usePluginStore((s) => !!claimedHostView(s, 'homepage'))

const ws = () => useWorkspace.getState()
const app = () => useApp.getState()

// The file workspace needs the same local engine as HomepageSlot. Web and phone use the portable picker.
const HOME_LEFT: PersistedPanel = { type: 'home-workspace', params: {} }
const HOME_SIDE_VIEWS: Record<'left' | 'right', PersistedPanel[]> = {
  left: typeof window !== 'undefined' && window.tangu?.backendStatus && window.tangu.platform ? [HOME_LEFT] : [], right: [],
}

export const homepageSpace: SpaceDefinition = {
  id: 'home',
  name: () => app().tr('space.home'),
  icon: House,
  sidebarDefaults: HOME_SIDE_VIEWS,
  pinned: { main: [{ type: 'homepage', params: {} }], left: HOME_SIDE_VIEWS.left },
  // 进主页先看到主页本体:在主页里开了别的视图、切走再切回来,前台仍是主页(2026-10-18 用户定)。桌面也认,手机另有 onePage。
  mainPage: { type: 'homepage', params: {} },
  // 手机上主页就是主页这一页:不开标签,在它里面点开的对话 / 笔记去它们自己的 Space 开(2026-10-11 用户定:
  // 「主页就主页维持的好好地」「主页不让开标签」)。别去掉。
  onePage: true,
  // 手机上主页那一页就是第一层,不管它的左栏里有没有东西。原来靠「主页没有左栏」隐式成立;左栏里一旦有面板(启动时
  // 跟着上一个 Space 的布局带进来的),两级导航就把主页当成「先看列表」的 Space,进来看到的是别人的列表(2026-10-12)。
  listFirst: false,
  build() {
    ws().setSidebarDefaults(HOME_SIDE_VIEWS)
    ws().openView('homepage', {}, 'main')
    // Stash the pinned workspace for the first toggle. Restored layouts bypass build().
    if (HOME_SIDE_VIEWS.left.length) ws().initializeSidebar('left', false)
  },
}

/** 产品档案点名才装(单品变体没有它)。收纳架在任何宿主都成立;
 *  Composer2 由视图自己按 Tangu Space 是否注册决定露不露。 */
export const homepageAvailable = (): boolean => PRODUCT.spaces.includes('home')

/** 视图注册(启动 + 运行时开启共用)。 */
export function installHomepageViews(): void {
  installHomeCards('home')
  if (HOME_SIDE_VIEWS.left.length) registerView({
    type: HOME_LEFT.type, kind: 'aux', singleton: true,
    displayName: () => app().tr('homeFiles.HomeWorkspace'), icon: FolderOpen,
    factory: () => <Suspense fallback={<Skeleton variant="list" />}><HomePanel /></Suspense>,
  })
  registerView({
    type: 'homepage',
    kind: 'page',
    displayName: () => app().tr('space.home'),
    icon: House,
    factory: (props) => <HomepageSlot {...props} />,
    closable: true,
    singleton: true,
  })
}

/** Space + ribbon 图标(幂等:启动那次由 registerSpaces 按槽位注册过就不重复)。 */
export function installHomepageSpace(): void {
  if (useSpaceStore.getState().spaces.some((s) => s.id === homepageSpace.id)) return
  registerSpace(homepageSpace)
  addRibbonIcon({
    id: `space:${homepageSpace.id}`,
    side: 'top',
    component: ({ expanded }) => <SpaceButton space={homepageSpace} expanded={expanded} />,
  })
}

/** 撤下 Space:停在主页里就先切走(切走会顺手把该 Space 的布局存进命名槽)。
 *  **不删命名布局** —— 重新启用即原样回来(同 builtins/calendar 与 userSpaces.removePluginSpace)。 */
export function removeHomepageSpace(): void {
  if (useSpaceStore.getState().activeSpaceId === homepageSpace.id) setActiveSpace(PRODUCT.defaultSpace)
  unregisterSpace(homepageSpace.id)
  removeRibbonIcon(`space:${homepageSpace.id}`)
}
