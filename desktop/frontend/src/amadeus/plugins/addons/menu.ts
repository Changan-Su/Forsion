/**
 * `ctx.base.menu(…)`:往原插件请宿主弹的菜单里加一项(方案 4.2 第二圈)。第 4 步实现;第 1 步只定形状与调用点。
 *
 * 菜单条目今天只有文字和回调,没有固定的名字,所以按菜单里已有的条目文字认菜单;认不准(重名、对不上)就不加。
 * 换了界面语言要么仍加在对的菜单上,要么不加,不会加到别的菜单上(检查第 12 条)。
 *
 * 调用点(host.ts 经开关转到这里):`contextMenuSurface.tsx` 打开菜单那一刻(`menuOpen`);只管插件开的菜单(`owner` 有值)。
 */
import type { PluginText } from '../types'
import type { PluginMenuEntry } from '../contextMenuSurface'
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPresence } from './types'

/** 认菜单:菜单里有一项的文字含 `has`(按当前语言比;给 `{ zh, en }` 两种都认)。 */
export interface AddonMenuMatch {
  has: string | { zh: string; en: string }
}

export interface AddonMenuItem {
  id: string
  label: PluginText
  icon?: string
  run(): void | Promise<void>
}

export interface AddonMenuMembers {
  /** 认一个原插件的菜单。认得准才加,认不准什么都不做(状态里写明)。 */
  menu(match: AddonMenuMatch): { add(item: AddonMenuItem, opts?: { optional?: boolean }): () => void }
}

export function createMenuMembers(_env: AddonFacadeEnv): AddonMenuMembers {
  return {
    menu: () => { throw new AddonNotImplementedError('menu') },
  }
}

/** 打开菜单那一刻:按挂接表往 `owner` 的菜单里加项,并包住返回的句柄(`update` 换行时也要再加一遍)。第 4 步实现;现在原样打开。 */
export function menuOpen<H>(_owner: string, items: readonly PluginMenuEntry[], open: (items: readonly PluginMenuEntry[]) => H): H {
  return open(items)
}

/** 「菜单还在不在」:菜单要原插件弹出来才看得见,这一刻判不了。 */
export function checkMenuTarget(_hook: AddonHookRecord): AddonPresence {
  return 'unknown'
}
