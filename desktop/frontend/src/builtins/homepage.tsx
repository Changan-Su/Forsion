/**
 * 内置插件「主页」= Home Space、主页和原生工作区左栏。主页是一份仪表盘:没选过就是「今日安排」,
 * 也可以是自己的、智库里的或 Agent 的那份(桌面 views/HomeWorkspace,网页和手机 views/PortableHome)。
 * 在插件页以插件卡露出并可开关:关掉 = 视图反注册 + Space 撤下(ribbon 图标消失)。
 *
 * ⚠️两处注册点(与 builtins/calendar 同一条不对称,理由逐字相同):
 *  · **启动** = `spaces.tsx` 的 SPACES 里按开关声明式带上 —— 保住 ribbon 的默认槽位(注册序 = 默认序,
 *    主页排第一),也保住「上次退出停在主页」的启动恢复(registerSpaces 的 fallback 会把**未注册**的
 *    活动 Space 打回产品默认并持久化)。
 *  · **运行时开关** = installHomepageSpace / removeHomepageSpace(builtins/index 的 applyBuiltin 调,
 *    含跨窗 storage 事件)。installHomepageSpace 幂等,启动那次注册过就不再动。
 *
 * 视图走 lazyRetry:本模块被 builtins/index 静态引,而 index 要能在 node 单测里导入
 * (主页视图里的 useApp / engine store 在 node 里活不下来)。
 */
import { installHomeCards } from './homeCards'
import { Suspense } from 'react'
import { create } from 'zustand'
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

registerMessages({
  'homeSync.paused':{zh:'组件同步暂时失败，已保留智库中的版本。请在原主页的导出菜单检查同步。',en:'Widget sync failed. The vault version was kept. Check sync in the original home’s Export menu.'},
  'homeFiles.portableToday': {zh:'今日安排',en:'Daily planner'},
  'homeFiles.localFailure': {zh:'无法读取或保存本机布局，请检查浏览器存储或重新加载。',en:'Cannot read or save the local layout. Check browser storage or reload.'},
  'homeFiles.missingVault': {zh:'当前智库中找不到这份主页。请检查同步状态或选择其他主页。',en:'Home missing in this vault. Check sync or select another home.'},
  'homeFiles.HomeWorkspace': { zh: '主页工作区', en: 'Home workspace' },
  'home.builtinDesc': {
    zh: '用仪表盘安排今天、继续工作。',
    en: 'Plan your day and pick up where you left off.',
  },
  'home.greet.morning': { zh: '早上好', en: 'Good morning' },
  'home.greet.afternoon': { zh: '下午好', en: 'Good afternoon' },
  'home.greet.evening': { zh: '晚上好', en: 'Good evening' },
  'home.greet.night': { zh: '夜深了', en: 'Working late' },
  'home.greet.morning.named': { zh: '早上好，{name}', en: 'Good morning, {name}' },
  'home.greet.afternoon.named': { zh: '下午好，{name}', en: 'Good afternoon, {name}' },
  'home.greet.evening.named': { zh: '晚上好，{name}', en: 'Good evening, {name}' },
  'home.greet.night.named': { zh: '夜深了，{name}', en: 'Working late, {name}' },
  'home.spaceCount': { zh: '{n} 个 Space', en: '{n} Spaces' },
  'home.newFolder': { zh: '新建收纳夹', en: 'New folder' },
  'home.organizer.title': { zh: 'Space 收纳', en: 'Space organizer' },
  'home.organizer.hint': { zh: '拖动调整顺序，拖到收纳夹上即可归类', en: 'Drag to reorder or drop onto a folder.' },
  'home.claimed': { zh: '主页内容现在来自「主页」插件；关掉那个插件就换回内置的。', en: 'Home content now comes from the Home plugin. Turn that plugin off to switch back to the built-in one.' },
})

// 主页插件这一版挂载抛错:当它没接管主页,照常画今日安排。插件重载出新的 item 就再试一次。
const useFailedClaim = create<{ item: ViewContribution | null }>(() => ({ item: null }))

/** 主页视图芯(主页插件化 S1,2026-10-18):核心插件 forsion-home 开着且注册了 `home` 视图 → 画它;
 *  没装、关着、或这一版挂载抛错 → 今日安排(或用户选的那份仪表盘)。Space、`homepage` 视图类型、Ribbon 槽位一律不动
 *  (见 shared/corePlugins 的 HOST_VIEW_CLAIMS)。 */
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
    <Suspense fallback={<Skeleton variant="document" />}><PortableHome account={account}/></Suspense>
  return <Suspense fallback={<Skeleton variant="document" />}>
    <HomeWorkspace key={home} account={home}>{content}</HomeWorkspace>
  </Suspense>
}
function HomepageContent(props: ViewProps) {
  const claim = usePluginStore((s) => claimedHostView(s, 'homepage'))
  const claimed = useHomepageClaimed()
  if (!claim || !claimed) return null
  return (
    <div data-home-body="plugin" style={{ height: '100%', minHeight: 0 }}>
      <PluginViewHost def={claim.item} pluginId={claim.pluginId} onMountError={() => useFailedClaim.setState({ item: claim.item })} {...props} />
    </div>
  )
}

/** 设置 → 插件里内置主页那张卡下面的一行(和日历的 `calendar.yielded` 同一位置)。 */
export function useHomepageClaimed(): boolean {
  const item = usePluginStore((s) => claimedHostView(s, 'homepage')?.item)
  const failed = useFailedClaim((s) => s.item)
  return !!item && item !== failed
}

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

/** 产品档案点名才装(单品变体没有它)。 */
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
