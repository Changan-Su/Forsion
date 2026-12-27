/**
 * 更新状态的订阅(叶子模块:设置页的测试会整个桩掉 UpdateActions,挂载时就要用的这个不能放在那里)。
 */
import type { UpdaterStatusInfo } from '../types'

/**
 * 订阅更新状态,再补读一次当前快照:状态是一次性广播,页面晚于广播打开(更新日志页、关于页)就只剩 idle(Codex 评审 P2)。
 * 先订阅后读快照;快照回来之前已经收到广播,就不用快照(别让旧快照盖掉新事件)。返回退订。
 */
export function subscribeUpdaterStatus(set: (st: UpdaterStatusInfo) => void): () => void {
  let heard = false
  let live = true
  const off = window.tangu?.onUpdaterStatus?.((st) => { heard = true; set(st) })
  // 桩 / 老 preload 可能不给 Promise、甚至当场抛:一律按「没有快照」
  void Promise.resolve().then(() => window.tangu?.getUpdaterStatus?.()).then((st) => { if (live && !heard && st) set(st) }).catch(() => {})
  return () => { live = false; off?.() }
}
