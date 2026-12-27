/**
 * 成就的界面入口(Ribbon 图标、⌘K 命令、解锁 toast)缺省不出现,开发者选项里打开「显示成就」才有。
 * 关着时成就照常记录,云端成就照常同步。
 * - 开关真源是 localStorage 的 ACHIEVEMENTS_VISIBLE_KEY。每个渲染进程各有一份 Ribbon 与命令注册表:
 *   installEngine 启动时按开关注册一次,再由 watchAchievementsVisible 监听 storage 事件,
 *   别的窗口(设置浮窗、分离窗、同源网页标签)改了开关,本窗读到的就是写好的新值。
 * - 隐藏只摘掉本窗在场的那一格,不走 removeRibbonIcon:它会抹掉持久顺序和收纳夹成员,再打开时就回不到用户摆的位置。
 *   即时打开的图标排在底部末尾,重启后按用户顺序或缺省位置(设备互联之前)。
 * - 解锁 toast 看 Ribbon 里有没有这个图标(useAchievementsShown),入口不在时清掉待播队列,打开后不会连弹一串。
 * Ribbon 的「更多命令」、主页固定入口、插件 spaces.actions()、手机「我」页都按已注册的 Ribbon 条目取,
 * 不注册就一起没了;已经拿到手的旧条目回调不受这里管。
 */
import { useEffect } from 'react'
import { Trophy } from 'lucide-react'
import { addCommand, addRibbonIcon, removeCommand, useRibbonStore } from '@lcl/engine'
import { useApp } from './stores/appStore'
import { translate } from './i18n'
import { hasClaimable, useAchievements } from './achievements/store'
import { isDelegatedAdmin } from './services/delegatedAdmin'

export const ACHIEVEMENTS_VISIBLE_KEY = 'forsion_tangu_achievements_visible'

export function achievementsVisible(): boolean {
  try { return localStorage.getItem(ACHIEVEMENTS_VISIBLE_KEY) === '1' } catch { return false }
}

let watching = false
/** 别的窗口改了开关就按新值重算本窗入口。幂等;installEngine 调一次。 */
export function watchAchievementsVisible(): void {
  if (watching) return
  watching = true
  window.addEventListener('storage', (e) => {
    if (e.key === ACHIEVEMENTS_VISIBLE_KEY || e.key === null) setAchievementsEntry(achievementsVisible())
  })
}

export function setAchievementsEntry(enabled: boolean): void {
  // 委托管理员的 Ribbon / 命令面板只留 Agent 管理相关的,成就通向的面在这个角色下不在。
  if (enabled && !isDelegatedAdmin()) {
    if (!useRibbonStore.getState().items.some((i) => i.id === 'rb-achievements')) {
      addRibbonIcon({
        id: 'rb-achievements', side: 'bottom', icon: Trophy,
        tooltip: () => useApp.getState().tr('achievements.title'),
        onClick: () => useApp.getState().openAchievements(),
        // label 在渲染期求值(读屏):app().tr 要等父组件 effect 才换语言,会晚一拍
        dot: { get: () => hasClaimable(), subscribe: (cb) => useAchievements.subscribe(cb), label: () => translate('achievements.claimable') },
      })
    }
    addCommand({ id: 'open-achievements', icon: Trophy, title: () => useApp.getState().tr('achievements.title'), keywords: 'achievement trophy badge medal 成就 勋章 徽章', run: () => useApp.getState().openAchievements() })
  } else {
    if (useRibbonStore.getState().items.some((i) => i.id === 'rb-achievements')) {
      useRibbonStore.setState((s) => ({ items: s.items.filter((i) => i.id !== 'rb-achievements') }))
    }
    removeCommand('open-achievements')
    if (useApp.getState().achievementsOpen) useApp.getState().closeAchievements()
  }
}

/** 成就入口是否在(Ribbon 里有 rb-achievements)。不在时解锁照常记,待播的 toast 直接清掉。 */
export function useAchievementsShown(): boolean {
  const shown = useRibbonStore((s) => s.items.some((i) => i.id === 'rb-achievements'))
  useEffect(() => {
    if (shown) return
    const drain = (): void => { if (useAchievements.getState().queue.length) useAchievements.setState({ queue: [] }) }
    drain()
    return useAchievements.subscribe(drain)
  }, [shown])
  return shown
}
