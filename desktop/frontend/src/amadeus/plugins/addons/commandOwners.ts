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
      const backup = `${key}.unreadable.${Date.now()}`
      if (localStorage.getItem(backup) !== null) return false
      localStorage.setItem(backup, raw)
      if (localStorage.getItem(key) !== raw) return false
    }
    if (addonId === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify({ addonId }))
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
