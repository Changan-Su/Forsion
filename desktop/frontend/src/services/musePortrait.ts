import type { NormalAgentDef } from '../types'

export function canChoosePortrait(agent: NormalAgentDef) {
  return agent.slug === 'muse' && agent.createdBy === 'system' && !agent.avatar && agent.legacyMusePortrait === true
}

// A confirmed local, signed-out session has a separate display preference.
// An unknown identity must never read or write the local profile's setting.
export function displayAccountOf(auth?: { accountId?: string | null; loggedIn: boolean } | null) {
  if (!auth && typeof window !== 'undefined' && window.tangu?.platform && !window.tangu.authStatus) return ''
  return auth?.accountId ?? (auth?.loggedIn === false ? '' : undefined)
}

export function portraitKey(account: string) {
  return 'forsion.muse.portrait.' + JSON.stringify(account)
}

export function portraitPreference(account: string) {
  try { return localStorage.getItem(portraitKey(account)) } catch { return undefined }
}

// This affects only the displayed image. No profile update or avatar upload.
export async function displayAvatar(agent: NormalAgentDef, account: string | undefined, fetch: () => Promise<string | null>) {
  if (agent.avatar) return fetch()
  if (account === undefined || !canChoosePortrait(agent) || portraitPreference(account) !== 'builtin') return null
  try {
    const { BUILTIN_AVATARS } = await import('../../../../tangu-agent/src/contracts/builtinAvatarData')
    return URL.createObjectURL(new Blob([Uint8Array.from(atob(BUILTIN_AVATARS.muse), c => c.charCodeAt(0))], { type: 'image/webp' }))
  } catch { return null }
}
