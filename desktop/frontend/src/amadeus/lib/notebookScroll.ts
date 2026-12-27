import { useSyncExternalStore } from 'react'
import type { NotebookView } from '@amadeus-shared/notebook'

export type NotebookScrollPref = 'follow' | 'flip' | 'vertical'

/** One device-only choice. The notebook directory remains the shared source of its own view. */
export const NOTEBOOK_SCROLL_PREF_KEY = 'amadeus.notebook.scroll'
const NOTEBOOK_SCROLL_PREF_EVENT = 'amadeus:notebook-scroll-pref'

const validPref = (value: unknown): value is NotebookScrollPref => value === 'follow' || value === 'flip' || value === 'vertical'

export function readNotebookScrollPref(): NotebookScrollPref {
  try {
    const value = localStorage.getItem(NOTEBOOK_SCROLL_PREF_KEY)
    return validPref(value) ? value : 'follow'
  } catch {
    return 'follow'
  }
}

/** Persist a user choice. A storage failure leaves the effective preference at the safe follow default. */
export function setNotebookScrollPref(pref: NotebookScrollPref): void {
  if (!validPref(pref)) return
  try { localStorage.setItem(NOTEBOOK_SCROLL_PREF_KEY, pref) } catch { /* Private mode or a full store: keep follow on the next read. */ }
  try { window.dispatchEvent(new Event(NOTEBOOK_SCROLL_PREF_EVENT)) } catch { /* Non-browser test or host. */ }
}

export function subscribeNotebookScrollPref(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key === NOTEBOOK_SCROLL_PREF_KEY) listener()
  }
  window.addEventListener(NOTEBOOK_SCROLL_PREF_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(NOTEBOOK_SCROLL_PREF_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useNotebookScrollPref(): NotebookScrollPref {
  return useSyncExternalStore(subscribeNotebookScrollPref, readNotebookScrollPref, () => 'follow')
}

export function effectiveNotebookView(
  pref: NotebookScrollPref,
  view: NotebookView,
  canVertical: boolean,
): { view: NotebookView; from: 'device' | 'notebook' | 'unsupported' } {
  const requested = pref === 'vertical' ? 'vertical' : pref === 'flip' ? 'flip' : view === 'vertical' ? 'vertical' : 'flip'
  if (requested === 'vertical' && !canVertical) return { view: 'flip', from: 'unsupported' }
  return { view: requested, from: pref === 'follow' ? 'notebook' : 'device' }
}
