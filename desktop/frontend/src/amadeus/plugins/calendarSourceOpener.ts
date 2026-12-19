/** 日历 / 待办来源的「按来源打开」(2026-12-19,随用随走第 4 项):Muse 起手卡、Muse 建议、主页建议卡里的日历 / 待办来源,
 *  宿主只知道「是日程还是待办 + 标签 + 日期」,条目归日历插件管。日历插件经 `ctx.calendar.registerSourceOpener` 登记一个处理器:
 *  peek = 在点的那个链接旁弹那一条的卡;page = 切到日历、定位到那一天 / 那一条。
 *  没有插件登记(旧插件 / 插件停用)或它回 false → 调用方照旧切日历 Space。同一时刻只认一个处理器(后登记的生效,撤自己的那一个)。 */
import type { PluginCalendarSourceOpener, PluginCalendarSourceRequest } from './types'

let current: { pluginId: string; open: PluginCalendarSourceOpener } | null = null

export function registerCalendarSourceOpener(pluginId: string, open: PluginCalendarSourceOpener): () => void {
  const entry = { pluginId, open }
  current = entry
  return () => { if (current === entry) current = null }
}

/** 交给登记的插件;没有处理器 / 它回 false / 它抛错 → false(调用方退回整页切日历)。 */
export async function openCalendarSourceVia(req: PluginCalendarSourceRequest): Promise<boolean> {
  const entry = current
  if (!entry) return false
  try { return (await entry.open(req)) === true }
  catch (e) { console.warn(`[amadeus] plugin "${entry.pluginId}" calendar source opener failed`, e); return false }
}

export const hasCalendarSourceOpener = (): boolean => !!current
