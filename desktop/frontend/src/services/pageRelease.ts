/** Letting go of this page while nobody looks at it.
 *
 *  Another Forsion window can show this page in a <webview> and keep it alive in the background (the account's own
 *  cloud Unit, components/UnitSwitcher). An open page keeps its event stream open, and that alone keeps the machine
 *  behind it awake. Before dropping the page the host asks `window.__forsionPreparePageRelease()`; only `true` means it may.
 *  What lives only in this page is registered through tangu-agent/src/contracts/pageRelease.ts; typing is watched here. */
import { pageReleaseState } from '../../../../tangu-agent/src/contracts/pageRelease'

declare global {
  interface Window { __forsionPreparePageRelease?: () => Promise<boolean> }
}

/** Fields typed into since the page loaded. Many forms keep their text in component state only, so a field that is
 *  still there with text in it keeps the page, unless its text is known to be saved elsewhere (noteBody). */
const typed = new Set<Element>()
/** Frames that had the focus: what was done inside cannot be seen from here. */
const frames = new Set<Element>()

/** Note bodies are written by `flushAllScopes` / `saveOpenMdEditors`. Only the body itself: an editor a block brings
 *  along (a Chat Box, `.t2c-ed-shell`) keeps its own text. */
const noteBody = (el: Element): boolean =>
  el.matches('.unified-page .ProseMirror, .wsmd-edit .ProseMirror') && !el.closest('.t2c-ed-shell')

/** A choice usually takes effect at once; in a dialog or a form it may be waiting for its Save button. */
const pendingChoice = (el: Element): boolean => !!el.closest('form, dialog, [role="dialog"]')

function hasText(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'search') return false
    if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'range') return pendingChoice(el)
    return el.value !== ''
  }
  if (el instanceof HTMLTextAreaElement) return el.value !== '' && !el.matches('.amx-title-input') // the note title reports its own draft
  if (el instanceof HTMLSelectElement) return pendingChoice(el)
  return !noteBody(el) && !!el.textContent?.trim()
}

function onInput(e: Event): void {
  const el = e.composedPath()[0] ?? e.target
  if (!(el instanceof Element)) return
  for (const old of typed) if (!old.isConnected) typed.delete(old)
  typed.add(el)
}

function onBlur(): void {
  const el = document.activeElement
  if (el?.tagName === 'IFRAME') frames.add(el)
}

function fieldsHold(): boolean {
  for (const el of typed) if (el.isConnected && hasText(el)) return true
  for (const el of frames) if (el.isConnected) return true
  return false
}

async function held(): Promise<boolean> {
  const { holds, runs } = pageReleaseState()
  if (fieldsHold() || !runs) return true
  for (const hold of [...holds]) if (await hold()) return true
  return await runs() // last: it asks the engine
}

/** True = everything this page held is saved and nothing in it would be cut short. Any failure = false. */
export async function preparePageRelease(): Promise<boolean> {
  try {
    if (await held()) return false
    await Promise.all([...pageReleaseState().saves].map((save) => save()))
    return !await held() // saving takes time: something may have started meanwhile
  } catch {
    return false
  }
}

export function installPageRelease(): () => void {
  document.addEventListener('input', onInput, true)
  window.addEventListener('blur', onBlur)
  window.__forsionPreparePageRelease = preparePageRelease
  return () => {
    document.removeEventListener('input', onInput, true)
    window.removeEventListener('blur', onBlur)
    delete window.__forsionPreparePageRelease
    typed.clear()
    frames.clear()
  }
}
