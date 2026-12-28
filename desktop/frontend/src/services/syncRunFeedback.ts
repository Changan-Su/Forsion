import type { SyncRunResult } from './backendService'
import { registerMessages, type translate } from '../i18n'
import { unreadableSlots, unreadableText } from '../sync/legacyUnreadable'

registerMessages({
  'settings.forsion.lastSyncAttempt': { zh: '上次同步尝试：{time}', en: 'Last sync attempt: {time}' },
  'settings.forsion.syncPartial': { zh: '本轮同步已结束，部分内容已跳过。', en: 'Sync finished with some content skipped.' },
  'settings.forsion.syncRecordLocations': { zh: '记录位置：{paths}', en: 'Record locations: {paths}' },
})

export interface SyncRunFeedback { kind: 'success' | 'partial' | 'error'; text: string; detail?: string }

/** 只解释展示状态：ok 仍是引擎的执行结果；unreadable 不能拿来推算跳过的文件数。 */
export function syncRunFeedback(r: SyncRunResult, t: typeof translate): SyncRunFeedback {
  const slots = unreadableSlots(r)
  const unreadable = unreadableText(slots, t)
  const kind = !r.ok ? 'error' : unreadable ? 'partial' : 'success'
  const summary = kind === 'error' ? t('settings.forsion.syncFail', { e: r.error || '?' })
    : kind === 'partial' ? t('settings.forsion.syncPartial')
      : t('settings.forsion.syncOk', { memory: r.memory, logs: r.logs.length })
  const counts = r.ok && r.agents ? ` · ${r.agents} agent ↑${r.pushed ?? 0} ↓${r.pulled ?? 0}` : ''
  const detail = unreadable ? `${unreadable} ${t('settings.forsion.syncRecordLocations', { paths: slots.join(', ') })}` : undefined
  return { kind, text: summary + counts, detail }
}
