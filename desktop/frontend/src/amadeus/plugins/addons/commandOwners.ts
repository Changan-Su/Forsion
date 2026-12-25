import { effectivePluginId } from '../../../../../shared/products'
import { addonReplaceEnabled } from './flag'
import { addonHooks } from './hookTable'
import type { AddonHookRecord } from './types'

// 一个命令一条记录。运行身份能区分包名相同的不同商店安装，挂接 id 则会随重载改变。
const ownerKey = (baseId: string, commandId: string): string =>
  `forsion.pluginAddons.commandOwner.v1.${JSON.stringify([baseId, commandId])}`

function parseOwner(raw: string): string | undefined {
  try {
    const value = JSON.parse(raw)
    if (typeof value?.addonId === 'string' && Object.keys(value).length === 1) {
      return effectivePluginId('', value.addonId) ?? undefined
    }
  } catch { /* 保留读不出的原文。 */ }
  return undefined
}

/** 已选的拓展停用时仍保留选择。null 表示未选，undefined 表示读不到。 */
export function getCommandOwner(baseId: string, commandId: string): string | null | undefined {
  if (!addonReplaceEnabled()) return null
  try {
    // 不缓存。其他窗口写入或清除选择后，下一次派发直接读新值。
    const raw = localStorage.getItem(ownerKey(baseId, commandId))
    return raw === null ? null : parseOwner(raw)
  } catch { return undefined }
}

function candidates(baseId: string, commandId: string): AddonHookRecord[] {
  if (!addonReplaceEnabled()) return []
  return addonHooks.byBase(baseId, 'replace').filter(h => h.target.name === commandId && h.status === 'ok')
}

/** 只列此刻可选的拓展，顺序不影响派发。 */
export function listCommandOwners(baseId: string, commandId: string): { addonId: string; agent: boolean }[] {
  return candidates(baseId, commandId).map(h => ({ addonId: h.addonId, agent: h.agent === true }))
}

export function selectedCommandHook(baseId: string, commandId: string): AddonHookRecord | undefined {
  const hooks = candidates(baseId, commandId)
  if (!hooks.length) return undefined
  const owner = getCommandOwner(baseId, commandId)
  return hooks.find(h => h.addonId === owner)
}

// 只有显式选用或取消才写。取不到原文、无法备份或备份期间记录变了，都保留原记录。
function writeOwner(key: string, addonId: string | null): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw !== null && parseOwner(raw) === undefined) {
      // 同一毫秒内，两个窗口可能都在写入前读到同一个空备份键。
      const backup = `${key}.unreadable.${Date.now()}-${crypto.randomUUID()}`
      localStorage.setItem(backup, raw)
      if (localStorage.getItem(key) !== raw) return false
    }
    if (addonId === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify({ addonId }))
    resetOutcome(key)
    publish({ key, addonId: '', stopped: false })
    return true
  } catch { return false }
}

/** 候选已撤下或存储失败时返回 false。 */
export function selectCommandOwner(baseId: string, commandId: string, addonId: string): boolean {
  return candidates(baseId, commandId).some(h => h.addonId === addonId)
    && writeOwner(ownerKey(baseId, commandId), addonId)
}

export function clearCommandOwner(baseId: string, commandId: string): boolean {
  return addonReplaceEnabled() && writeOwner(ownerKey(baseId, commandId), null)
}

// A failure describes one invocation, not the add-on's persisted pause. Keep it only in live windows.
const outcomes = new Map<string, { key: string; addonId: string; stopped: boolean }>()
const latest = new Map<string, object>()
const listeners = new Set<() => void>()
let channel: BroadcastChannel | undefined
let revision = 0
const notify = () => {
  revision++
  for (const listener of listeners) try { listener() } catch { /* A view cannot interrupt a command. */ }
}
function publish(value: unknown) {
  try { channel?.postMessage(value) } catch { /* Keep the result in this window. */ }
}
function resetOutcome(key: string) {
  latest.delete(key)
  outcomes.delete(key)
  notify()
}
const receive = (value: { key: string; addonId: string; stopped: boolean }) => {
  if (!value.stopped) return resetOutcome(value.key)
  outcomes.set(value.key, value)
  notify()
}
function connect() {
  if (channel || typeof window === 'undefined' || !window.BroadcastChannel) return
  try {
    channel = new window.BroadcastChannel('forsion.addon-command-result')
    channel.onmessage = ({ data }) => {
      if (data === 'query') { for (const outcome of outcomes.values()) publish(outcome) }
      else if (typeof data?.key === 'string' && typeof data.addonId === 'string' && typeof data.stopped === 'boolean') receive(data)
    }
  } catch { /* Only the current window has an outcome. */ }
}
export function beginCommandOutcome(h: AddonHookRecord) {
  const key = ownerKey(h.baseId, h.target.name)
  const value = { key, addonId: h.addonId, stopped: false }
  connect()
  resetOutcome(key)
  latest.set(key, value)
  publish(value)
  return (stopped: boolean) => {
    if (latest.get(key) !== value) return
    latest.delete(key)
    if (!stopped || getCommandOwner(h.baseId, h.target.name) !== h.addonId) return
    value.stopped = true
    receive(value)
    publish(value)
  }
}
export const ownerRevision = () => revision
export const commandStopped = (baseId: string, commandId: string, addonId: string) =>
  outcomes.get(ownerKey(baseId, commandId))?.addonId === addonId && getCommandOwner(baseId, commandId) === addonId
export function subscribeOwners(listener: () => void) {
  if (!addonReplaceEnabled()) return () => {}
  listeners.add(listener)
  connect()
  publish('query')
  const sync = (e: StorageEvent) => {
    if (!e.key) { latest.clear(); outcomes.clear(); notify() }
    else if (e.key.startsWith('forsion.pluginAddons.commandOwner.v1.')) resetOutcome(e.key)
  }
  window.addEventListener('storage', sync)
  return () => { listeners.delete(listener); window.removeEventListener('storage', sync) }
}
