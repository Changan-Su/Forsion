/** Letting go of this page while nobody looks at it.
 *
 *  Another Forsion window can show this page in a <webview> and keep it alive in the background (the account's own
 *  cloud Unit, components/UnitSwitcher). An open page keeps its event stream open, and that alone keeps the machine
 *  behind it awake. Before dropping the page the host asks `window.__forsionPreparePageRelease()`; only `true` means it may.
 *
 *  Anything that lives only in this page registers here: `holdPageRelease` for what cannot be saved or cut short
 *  (unsent text, a call, an upload), `savePageBeforeRelease` for what can. Not sure = do not release.
 *  No imports: the modules that register load early. */

type Hold = () => boolean | Promise<boolean>
type Save = () => unknown

declare global {
  interface Window { __forsionPreparePageRelease?: () => Promise<boolean> }
}

const holds = new Set<Hold>()
const saves = new Set<Save>()

/** `held` returns true while the page must stay. A throw counts as true. */
export function holdPageRelease(held: Hold): () => void {
  holds.add(held)
  return () => { holds.delete(held) }
}

/** `save` writes what the page still holds and rejects when it could not. */
export function savePageBeforeRelease(save: Save): () => void {
  saves.add(save)
  return () => { saves.delete(save) }
}

/** Fields typed into since the page loaded. Many forms keep their text in component state only, so a field that is
 *  still there with text in it keeps the page, unless its text is known to be saved elsewhere (savedElsewhere). */
const typed = new Set<Element>()
/** Frames that had the focus: what was done inside cannot be seen from here. */
const frames = new Set<Element>()

/** Note bodies are written by `flushAllScopes` / `saveOpenMdEditors`; the note title reports its own draft. A Chat Box
 *  editor (`.t2c-ed-shell`) inside a note is neither. */
const savedElsewhere = (el: Element): boolean =>
  el.matches('.amx-title-input') || (!!el.closest('.unified-page .ProseMirror, .wsmd-edit .ProseMirror') && !el.closest('.t2c-ed-shell'))

function hasText(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'range' || el.type === 'search') return false
    return el.value !== ''
  }
  if (el instanceof HTMLTextAreaElement) return el.value !== '' && !savedElsewhere(el)
  if (el instanceof HTMLSelectElement) return false
  return !savedElsewhere(el) && !!el.textContent?.trim()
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
  if (fieldsHold()) return true
  for (const hold of [...holds]) if (await hold()) return true
  return false
}

/** True = everything this page held is saved and nothing in it would be cut short. Any failure = false. */
export async function preparePageRelease(): Promise<boolean> {
  try {
    if (await held()) return false
    await Promise.all([...saves].map((save) => save()))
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
