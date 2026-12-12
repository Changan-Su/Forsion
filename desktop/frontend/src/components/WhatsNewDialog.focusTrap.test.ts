// @vitest-environment happy-dom
// What's new is aria-modal: Tab / Shift+Tab must stay inside it (More-actions menu open or not), Esc closes the menu
// before the dialog, and closing hands focus back to the control that opened it. Desktop and phone share this component.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let root: Root, host: HTMLElement, opener: HTMLButtonElement, sidebar: HTMLButtonElement
let mod: typeof import('./WhatsNewDialog')
let tabbables: typeof import('../hooks/useFocusTrap').tabbables

beforeEach(async () => {
  vi.resetModules()
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  window.tangu = { getWebsiteReleases: async () => [] } as any
  mod = await import('./WhatsNewDialog')
  ;({ tabbables } = await import('../hooks/useFocusTrap'))
  const { LocaleProvider } = await import('../i18n')
  // Page around the dialog: the button that opens it, and a sidebar button after it in DOM order (where focus used to escape to).
  opener = Object.assign(document.createElement('button'), { textContent: 'opener' })
  host = document.createElement('div')
  sidebar = Object.assign(document.createElement('button'), { textContent: 'sidebar' })
  document.body.append(opener, host, sidebar)
  root = createRoot(host)
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(mod.WhatsNewHost) })))
}, 30000)
afterEach(async () => {
  await act(async () => root.unmount())
  opener.remove(); host.remove(); sidebar.remove(); delete window.tangu
})

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')
const active = () => document.activeElement as HTMLElement | null
const inDialog = () => !!dialog() && dialog()!.contains(active())
const open = async (mobile = false) => {
  if (mobile) (window.tangu as any).mobile = true
  opener.focus()
  await act(async () => mod.maybeAutoOpenWhatsNew({ phase: 'available', version: '99.0.0', source: 'github', manualInstall: false } as any))
  expect(dialog()).not.toBeNull()
}
// Browser default for Tab: when the keydown is not cancelled, focus moves to the next / previous tabbable in the page.
const press = async (key: string, shiftKey = false) => {
  const target = active() ?? document.body
  const e = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  await act(async () => { target.dispatchEvent(e) })
  if (key !== 'Tab' || e.defaultPrevented) return
  // Next / previous stop in document order relative to the focused element (which need not be a stop itself).
  const all = tabbables(document.body), at = active() ?? document.body
  const after = (el: HTMLElement) => !!(at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && !at.contains(el)
  const before = (el: HTMLElement) => !!(at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)
  const next = shiftKey ? ([...all].reverse().find(before) ?? all.at(-1)) : (all.find((el) => after(el) || at.contains(el) && el !== at) ?? all[0])
  await act(async () => next?.focus())
}
const cycle = async (shiftKey: boolean, times = 14) => {
  const seen = new Set<HTMLElement>()
  for (let n = 0; n < times; n++) {
    await press('Tab', shiftKey)
    expect(inDialog(), `${shiftKey ? 'Shift+' : ''}Tab #${n + 1} left the dialog for ${active()?.outerHTML.slice(0, 80)}`).toBe(true)
    seen.add(active()!)
  }
  return seen
}

for (const mobile of [false, true]) {
  const label = mobile ? 'phone' : 'desktop'

  it(`${label}: focus moves into the dialog and Tab / Shift+Tab cycle inside it`, async () => {
    await open(mobile)
    expect(inDialog()).toBe(true)
    expect(active()?.classList.contains('wn-scroll')).toBe(true) // opens on the scrolling article, keyboard paging works at once
    const stops = tabbables(dialog()!).length
    expect(stops).toBeGreaterThan(2)
    // More presses than stops, so both directions have to wrap around at least once.
    expect((await cycle(false, stops + 3)).size).toBe(stops)
    expect((await cycle(true, stops + 3)).size).toBe(stops)
  })

  it(`${label}: with More actions open Tab stays in the menu; Esc closes the menu, then the dialog, then focus returns to the opener`, async () => {
    await open(mobile)
    const more = document.querySelector<HTMLButtonElement>('.wn-more')!
    await act(async () => more.click())
    const skip = document.querySelector<HTMLElement>('.wn-menu button')!
    expect(skip).not.toBeNull()
    skip.focus()
    // The menu is the only stop while it is open: every press lands back on Skip, never on the panel behind it.
    for (const shift of [false, true, false, true]) {
      await press('Tab', shift)
      expect(active()).toBe(skip)
    }
    await press('Escape')
    expect(document.querySelector('.wn-menu')).toBeNull()
    expect(dialog()).not.toBeNull()
    expect(active()).toBe(more)
    await press('Escape')
    expect(dialog()).toBeNull()
    expect(active()).toBe(opener)
  })

  it(`${label}: focus pushed outside while open is pulled back; closing with the X returns it to the opener`, async () => {
    await open(mobile)
    await act(async () => sidebar.focus())
    expect(inDialog()).toBe(true)
    const close = [...dialog()!.querySelectorAll<HTMLButtonElement>('.wn-head .icon-btn')].at(-1)!
    await act(async () => close.click())
    expect(dialog()).toBeNull()
    expect(active()).toBe(opener)
  })
}
