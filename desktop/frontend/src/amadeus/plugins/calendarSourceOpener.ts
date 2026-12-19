/** 日历 / 待办来源的「按来源打开」(2026-12-19,随用随走第 4 项):Muse 起手卡、Muse 建议、主页建议卡里的日历 / 待办来源,
 *  宿主只知道「是日程还是待办 + 标签 + 日期」,条目归日历插件管。日历插件经 `ctx.calendar.registerSourceOpener` 登记一个处理器:
 *  peek = 在点的那个链接旁弹那一条的卡;page = 切到日历、定位到那一天 / 那一条。
 *  多个插件都登记时后登记的先问,它回 false / 抛错 / 超时再问下一个;都不接 → 调用方照旧切日历 Space。
 *  撤掉一个只撤它自己,别人的不受影响。 */
import type { PluginCalendarSourceOpener, PluginCalendarSourceRequest } from './types'

interface Entry { pluginId: string; open: PluginCalendarSourceOpener }
let stack: Entry[] = []

/** 一个处理器最多等这么久(插件等数据有自己的上限;这里兜住永不 resolve 的)。 */
export const OPENER_TIMEOUT_MS = 5000

export function registerCalendarSourceOpener(pluginId: string, open: PluginCalendarSourceOpener): () => void {
  const entry: Entry = { pluginId, open }
  stack = [...stack, entry]
  return () => { stack = stack.filter((e) => e !== entry) }
}

function ask(entry: Entry, req: PluginCalendarSourceRequest, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) })
  const answer = (async () => (await entry.open(req)) === true)()
    .catch((e) => { console.warn(`[amadeus] plugin "${entry.pluginId}" calendar source opener failed`, e); return false })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

/** 从后登记的问起;有一个回 true 就算接住。都不接 → false(调用方退回整页切日历)。 */
export async function openCalendarSourceVia(req: PluginCalendarSourceRequest, timeoutMs = OPENER_TIMEOUT_MS): Promise<boolean> {
  for (const entry of [...stack].reverse()) {
    if (!stack.includes(entry)) continue // 等上一个的时候被撤了
    if (await ask(entry, req, timeoutMs)) return true
  }
  return false
}

export const hasCalendarSourceOpener = (): boolean => stack.length > 0
