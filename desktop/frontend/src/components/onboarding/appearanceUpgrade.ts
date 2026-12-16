import { hasLanguage, hasSkin } from '../../theme/registry'

const key = 'forsion.onboarding.genesis2.v1'
export function hasAppearanceMarker(): boolean {
  try { return localStorage.getItem(key) !== null } catch { return true }
}
type Appearance = { lang: string; skin: string; bg: string }

// The marker doubles as a rollback point. Never change the theme if it cannot be saved.
export function recordAppearance(previous: Appearance, upgrading: boolean, storage: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    if (storage.getItem(key) !== null || !hasLanguage('genesis-2')) return false
    const { lang, skin, bg } = previous
    if (!hasLanguage(lang) || !hasSkin(skin) || !hasSkin(bg)) return false
    const change = lang !== 'genesis-2'
    const value = JSON.stringify(change && upgrading ? { lang, skin, bg } : null)
    storage.setItem(key, value)
    return change && storage.getItem(key) === value
  } catch { return false }
}

export function previousAppearance(): Appearance | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && hasLanguage(value.lang) && hasSkin(value.skin) && hasSkin(value.bg)) return value
  } catch { /* Unknown or inaccessible storage. */ }
  return null
}
