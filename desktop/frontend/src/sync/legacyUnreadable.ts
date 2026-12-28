/**
 * 引擎旧同步(Agent 文件同步)这一轮因为本机同步记录读不懂而整个跳过的槽(引擎 #1105 的 SyncRunResult.unreadable)。
 * 以前界面只看 ok,跳过了也照样写「已同步」;这里把它说成人话,设置 › Forsion 账号的记忆同步和设置 › 同步的「我的资料」行共用。
 */
import { registerMessages } from '../i18n'

type TFn = (key: string, vars?: Record<string, string | number>) => string

registerMessages({
  'sync.unreadable.human': { zh: '我的资料', en: 'My profile' },
  'sync.unreadable.settings': { zh: '我的资料里的设置', en: 'Settings in My profile' },
  'sync.unreadable.mirror': { zh: '旧日历的镜像', en: 'The old calendar mirror' },
  'sync.unreadable.agent': { zh: 'Agent「{slug}」', en: 'Agent "{slug}"' },
  'sync.unreadable.skipped': {
    zh: '这几处的同步记录读不懂，这一次没有同步：{what}。文件本身没动。',
    en: 'The sync records for these couldn’t be read, so they weren’t synced this time: {what}. The files themselves weren’t touched.',
  },
  'sync.unreadable.sep': { zh: '、', en: ', ' },
})

/** 引擎回的槽名(按出现顺序去重)。不是字符串数组 = 没有。 */
export function unreadableSlots(r: { unreadable?: unknown } | null | undefined): string[] {
  const v = r?.unreadable
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))]
}

/** 只是「我的资料」那几个槽(USER.md 和 human/ 读写在一起,算一处)。 */
export const isHumanSlot = (slot: string): boolean => slot === 'USER.md' || slot.startsWith('human/')

export function unreadableSlotLabel(slot: string, t: TFn): string {
  if (slot === 'USER.md' || slot === 'human/') return t('sync.unreadable.human')
  if (slot.startsWith('human/Settings')) return t('sync.unreadable.settings')
  if (slot === 'human/.legacy-mirror.json') return t('sync.unreadable.mirror')
  const agent = /^agents\/([^/]+)\/?$/.exec(slot)
  if (agent) return t('sync.unreadable.agent', { slug: agent[1]! })
  return slot
}

/** 整句;没有跳过的槽回 null。 */
export function unreadableText(slots: string[], t: TFn): string | null {
  const labels = [...new Set(slots.map((s) => unreadableSlotLabel(s, t)))]
  if (!labels.length) return null
  return t('sync.unreadable.skipped', { what: labels.join(t('sync.unreadable.sep')) })
}
