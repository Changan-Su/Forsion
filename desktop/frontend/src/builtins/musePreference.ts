// The plugin and its optional standalone Space have independent lifecycles.
// An old enabled plugin, cached layout or last-exit location is not an opt-in.
export const MUSE_SPACE_KEY = 'builtin.muse.standalone'
export function standaloneMuse(): boolean {
  try {
    const value = localStorage.getItem(MUSE_SPACE_KEY)
    if (value !== null) return value === '1'
    return (
      localStorage.getItem('forsion_default_space') === 'muse' ||
      localStorage.getItem('forsion_home_slot_space') === 'muse'
    )
  } catch {
    return false
  }
}
