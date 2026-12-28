/**
 * Focus trap for modal dialogs (aria-modal): while mounted, Tab / Shift+Tab cycle inside the dialog, focus that
 * lands outside (click-through, programmatic focus, an element the selector missed) is pulled back, focus moves
 * into the dialog on open, and goes back to whatever opened it on close.
 *
 * `root` = the element that carries role="dialog" (everything that belongs to the modal, menus included).
 * `scope` = optional innermost open layer (e.g. a menu inside the dialog): while it is mounted, Tab cycles there.
 * `initial` = where focus goes on open (default: `root`). Point it at the scrolling content (tabIndex={-1}) rather
 * than making an ancestor of that content focusable: a focusable ancestor catches clicks on plain text and then
 * PageDown / arrows no longer scroll the content.
 *
 * Shared on purpose — FeedbackModal / ExternalImport / RowPeek each carry an inline copy of this; new modals use this.
 */
import { useEffect, type RefObject } from 'react'

const FOCUSABLE = 'button, a[href], input, select, textarea, summary, audio[controls], video[controls], [contenteditable=""], [contenteditable="true"], [tabindex]'

/** Elements Tab can reach inside `box`, in document order. Hidden ones (display:none, visibility:hidden, closed <details>) are skipped. */
export function tabbables(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) =>
    el.tabIndex >= 0
    && !(el as HTMLButtonElement).disabled
    && !el.closest('[hidden], [inert]')
    && el.getClientRects().length > 0
    && getComputedStyle(el).visibility !== 'hidden')
}

export function useFocusTrap(root: RefObject<HTMLElement | null>, opts: { enabled?: boolean; scope?: RefObject<HTMLElement | null>; initial?: RefObject<HTMLElement | null> } = {}): void {
  const { scope, initial, enabled = true } = opts
  useEffect(() => {
    if (!enabled) return
    const opener = document.activeElement as HTMLElement | null
    const box = (): HTMLElement | null => scope?.current ?? root.current
    // Move focus in on open, unless something inside (an autoFocus control) already took it.
    if (root.current && !root.current.contains(document.activeElement)) {
      const panel = root.current.querySelector<HTMLElement>(':scope > [aria-modal="true"]')
      if (panel && !panel.hasAttribute('tabindex')) panel.tabIndex = -1
      ;(initial?.current ?? panel ?? root.current).focus({ preventScroll: true })
    }

    const keydown = (e: KeyboardEvent): void => {
      const area = box()
      if (e.key !== 'Tab' || e.defaultPrevented || !area) return
      const list = tabbables(area)
      const at = document.activeElement as HTMLElement | null
      // A modal stacked above this one (focus is inside another aria-modal) runs its own Tab order.
      if (at && root.current && !root.current.contains(at) && at.closest('[aria-modal="true"], dialog[open]')) return
      const i = at ? list.indexOf(at) : -1
      if (!list.length) { e.preventDefault(); area.focus({ preventScroll: true }); return }
      // Inside the area but not on a stop (scroll container, text): the native order is right; focusin catches an exit.
      if (i < 0 && at && at !== area && area.contains(at)) return
      // Outside, or on the container itself: enter from the matching end.
      if (i < 0) { e.preventDefault(); (e.shiftKey ? list[list.length - 1] : list[0]).focus(); return }
      if (e.shiftKey && i === 0) { e.preventDefault(); list[list.length - 1].focus() }
      else if (!e.shiftKey && i === list.length - 1) { e.preventDefault(); list[0].focus() }
    }
    const focusin = (e: FocusEvent): void => {
      const r = root.current, target = e.target as Node | null
      if (!r || !target || r.contains(target)) return
      // A modal stacked above this one owns focus while it is open.
      if (target instanceof Element && target.closest('[aria-modal="true"], dialog[open]')) return
      const area = box() ?? r
      ;(tabbables(area)[0] ?? area).focus({ preventScroll: true })
    }
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('focusin', focusin, true)
    return () => {
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('focusin', focusin, true)
      if (opener && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [root, scope, initial, enabled])
}
