import { useMemo, useSyncExternalStore } from 'react'
import { registerMessages } from '../i18n'
import { displayAccountOf } from '../services/backendService'
import { useApp } from '../stores/appStore'
import { useComposerRef, targetKeyOf } from '../services/engine/targets'

registerMessages({
  'agentVisibility.hide': { zh: '在本机隐藏', en: 'Hide on this device' },
  'agentVisibility.show': { zh: '取消隐藏', en: 'Unhide' },
  'agentVisibility.hidden': { zh: '已隐藏', en: 'Hidden' },
  'agentVisibility.reveal': { zh: '显示已隐藏的 Agent', en: 'Show hidden agents' },
  'agentVisibility.hint': { zh: '已隐藏，运行设置保持不变。可在 Agent 名册中恢复。', en: 'Hidden. Run settings are unchanged. Restore from the agent roster.' },
  'agentVisibility.failed': { zh: '无法保存显示偏好，请重试。', en: 'Could not save visibility. Try again.' },
})

const changed = 'forsion-agent-visibility'
const prefix = 'forsion.agent.hidden.'
function subscribe(update: () => void) {
  // A layout or viewport write in another window must not rescan every agent in every composer.
  const storage = (event: StorageEvent) => {
    if (event.key == null || event.key.startsWith(prefix)) update()
  }
  window.addEventListener(changed, update)
  window.addEventListener('storage', storage)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', storage)
  }
}

// Independent keys let two windows hide different agents without replacing a list.
export function visibilityKey(account: string, target: string, slug: string) {
  return prefix + JSON.stringify([account, target, slug])
}
export function setHidden(key: string, hidden: boolean) {
  try {
    const old = localStorage.getItem(key)
    if (old !== null && old !== '1') return false
    if (hidden) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
    window.dispatchEvent(new Event(changed))
    return true
  } catch { return false }
}

export function useAgentVisibility(agents: readonly { slug: string }[] | undefined, sessionId?: string | null) {
  const account = useApp(s => displayAccountOf(s.authInfo) ?? null)
  const target = targetKeyOf(useComposerRef(sessionId))
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (account === null) return '[]'
    try {
      return JSON.stringify(agents?.filter(a => localStorage.getItem(visibilityKey(account, target, a.slug)) === '1').map(a => a.slug) ?? [])
    } catch { return '[]' }
  }, () => '[]')
  const hidden = useMemo(() => new Set<string>(JSON.parse(snapshot)), [snapshot])
  return { hidden, toggle: (slug: string) => account !== null && setHidden(visibilityKey(account, target, slug), !hidden.has(slug)) }
}
