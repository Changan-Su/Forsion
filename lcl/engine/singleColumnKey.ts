import { windowLayoutKey } from './windowSpace'
import { WINDOW_SPACE_ID } from './uiMode'
import { contentStorageKey } from './contentStorageScope'

export function singleColumnKey(base: string): string {
  try {
    if (WINDOW_SPACE_ID) return windowLayoutKey(`${base}_space_${WINDOW_SPACE_ID}`)
    const w = new URLSearchParams(location.search).get('window')
    return w && w !== 'main' ? `${base}_${w}` : base
  } catch { return base } // node 测试无 location
}

export function migrateSingleColumnSpaceWindow(id: string, version?: string): void {
  if (id !== WINDOW_SPACE_ID || !version) return
  const key = contentStorageKey(`lcl_sc_recipe_${id}`)
  try {
    const previous = localStorage.getItem(key)
    if (previous && previous !== version) localStorage.removeItem(contentStorageKey(singleColumnKey('lcl_sc_layout_v1')))
    localStorage.setItem(key, version)
  } catch { /* storage unavailable */ }
}
