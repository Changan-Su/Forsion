export const SLASH_CATEGORIES = ['basic', 'ai', 'plugin'] as const
export type SlashCategory = typeof SLASH_CATEGORIES[number]
export const SLASH_TABS = ['all', ...SLASH_CATEGORIES] as const
export type SlashTab = typeof SLASH_TABS[number]

export function slashCategory(item: { category?: SlashCategory }): SlashCategory {
  return item.category ?? 'basic'
}

export function moveSlashCategory(active: SlashTab, key: string): SlashTab | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null
  const index = SLASH_TABS.indexOf(active)
  return SLASH_TABS[(index + (key === 'ArrowRight' ? 1 : -1) + SLASH_TABS.length) % SLASH_TABS.length]
}

/** Every command occupies one ordinary menu row within its category. */
export function moveSlash(count: number, active: number, key: string): number | null {
  if (!count || (key !== 'ArrowUp' && key !== 'ArrowDown')) return null
  return Math.max(0, Math.min(count - 1, active + (key === 'ArrowDown' ? 1 : -1)))
}
