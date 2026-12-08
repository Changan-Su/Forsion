/**
 * Account panel, top section on a public web entry: the operator's public Unit directory (webEntries.ts).
 * Same rows as the desktop Unit section (AccountUnitSection): one row per entry, the current one ticked, the others
 * show "Online · <place>" / their place / Asleep / Unreachable; hover reveals ↗ "Open in new tab".
 *
 * Clicking a row is a plain top-level navigation in this tab, after this page's unsaved edits are written (they ride a
 * bridge that stops when the page goes). The URL carries `unit-switch=1`: the receiving entry then asks its sign-in
 * entry again and replaces this tab's older sign-in there only once the current one arrives, so the two entries never
 * show two different accounts in one tab (web/src/unitAccount.ts). Asleep / unreachable entries are not navigated to;
 * the panel says so in place, like an offline device on desktop.
 *
 * The phone 「我」 page gets the same rows as a titled section (webEntrySheetSection, through accountChip.sections).
 *
 * Shown only on a public entry that has a directory with at least two entries and lists this page (webEntriesShown):
 * admin and device projections of the same Unit, and unlisted entries, never draw it.
 */
import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Globe } from 'lucide-react'
import type { SheetMenuSection } from '@lcl/engine'
import { registerMessages, translate, useI18n } from '../i18n'
import { webEntryBlocked, webEntryRows, webEntriesAvailable, webEntriesShown, primeWebEntries, useWebEntries, type WebEntryRow } from './webEntries'

registerMessages({
  'unit.entries.title': { zh: '公共 Unit', en: 'Public Units' },
  'unit.entries.online': { zh: '在线 · {place}', en: 'Online · {place}' },
  'unit.entries.onlineBare': { zh: '在线', en: 'Online' },
  'unit.entries.asleep': { zh: '休眠中', en: 'Asleep' },
  'unit.entries.offline': { zh: '连不上', en: 'Unreachable' },
  'unit.entries.opening': { zh: '正在打开…', en: 'Opening…' },
  'unit.entries.newTab': { zh: '在新标签页打开', en: 'Open in new tab' },
  'unit.entries.noteAsleep': { zh: '{name}在休眠，稍后再试', en: '{name} is asleep. Try again later.' },
  'unit.entries.noteOffline': { zh: '{name}暂时连不上，稍后再试', en: "Can't reach {name} right now. Try again later." },
  'unit.entries.noteUnsaved': { zh: '还有改动没存好，先留在这里，稍后再试', en: "Some changes haven't saved yet, so you're still here. Try again in a moment." },
  'unit.entries.current': { zh: '当前', en: 'Current' },
})

/** This page's address. The harness serves from a path that is no entry; it points this at one (harness seam). */
const pageUrl = (): string => (window as unknown as { __unitEntryHere?: string }).__unitEntryHere ?? location.href

/** The address a row navigates to: the entry URL plus the switch marker (see the header). */
export function webEntrySwitchUrl(url: string): string {
  const u = new URL(url)
  u.searchParams.set('unit-switch', '1')
  return u.href
}

const SAVE_WAIT_MS = 8000
const STATUS_WAIT_MS = 3000
const within = <T,>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p,
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])

export type WebEntryStay = 'asleep' | 'offline' | 'unsaved'

/** Switch this tab to another entry. Resolves with why it stayed, or never (the page is leaving).
 *  - A down state that only came from the cache is checked against the service first (bounded).
 *  - Unsaved edits are written first, with the same strict barrier an account change runs; if that does not finish
 *    in time, the page stays. */
export async function leaveForWebEntry(row: Pick<WebEntryRow, 'url' | 'status'>): Promise<WebEntryStay> {
  let blocked = webEntryBlocked(row)
  if (blocked && !useWebEntries.getState().fresh) {
    await within(useWebEntries.getState().refresh(), STATUS_WAIT_MS).catch(() => {})
    const now = useWebEntries.getState().entries?.find((e) => e.url === row.url)
    if (now && useWebEntries.getState().fresh) blocked = webEntryBlocked(now)
  }
  if (blocked) return blocked
  if (typeof window !== 'undefined' && window.amadeus) {
    try {
      const { flushAllScopes } = await import('../amadeus/store/pageStore')
      await within(flushAllScopes(true), SAVE_WAIT_MS)
    } catch { return 'unsaved' }
  }
  location.assign(webEntrySwitchUrl(row.url))
  return new Promise<never>(() => {})
}

const stayNote = (why: WebEntryStay, name: string): string =>
  translate(why === 'asleep' ? 'unit.entries.noteAsleep' : why === 'offline' ? 'unit.entries.noteOffline' : 'unit.entries.noteUnsaved', { name })

const stateText = (r: WebEntryRow): string | null => {
  if (r.status === 'asleep') return translate('unit.entries.asleep')
  if (r.status === 'offline') return translate('unit.entries.offline')
  if (r.status === 'online') return r.place ? translate('unit.entries.online', { place: r.place }) : translate('unit.entries.onlineBare')
  return r.place
}

/** The phone 「我」 page's section (accountChip.sections): the same directory, read fresh (bounded), or null when
 *  it is not drawn. Picking a row switches like the panel; when it stays, a toast says why. */
export async function webEntrySheetSection(lang: 'zh' | 'en'): Promise<SheetMenuSection | null> {
  if (!webEntriesAvailable()) return null
  primeWebEntries()
  await within(useWebEntries.getState().refresh(), STATUS_WAIT_MS).catch(() => {})
  const entries = useWebEntries.getState().entries
  if (!entries) return null
  const rows = webEntryRows(entries, pageUrl(), lang)
  if (!webEntriesShown(rows)) return null
  let leaving = false
  return {
    title: translate('unit.entries.title'),
    items: rows.map((r) => r.current
      ? { id: `web-entry-${r.id}`, label: r.name, detail: translate('unit.entries.current'), checked: true, icon: <Check size={14} /> }
      : { id: `web-entry-${r.id}`, label: r.name, detail: stateText(r) ?? undefined, icon: <Globe size={14} />,
        run: () => {
          if (leaving) return
          leaving = true
          void leaveForWebEntry(r).then((why) => {
            leaving = false
            window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: stayNote(why, r.name), level: 'warning' } }))
          })
        } }),
  }
}

/** Rows for the panel, or null when the section is not drawn. */
export function useWebEntryPanel(open: boolean, lang: 'zh' | 'en'): WebEntryRow[] | null {
  const entries = useWebEntries((s) => s.entries)
  const available = webEntriesAvailable()
  // Paint the cached list first, refresh behind it each time the panel opens
  useEffect(() => {
    if (!open || !available) return
    primeWebEntries()
    void useWebEntries.getState().refresh()
  }, [open, available])
  if (!open || !available || !entries) return null
  const rows = webEntryRows(entries, pageUrl(), lang)
  return webEntriesShown(rows) ? rows : null
}

export function AccountWebEntrySection({ rows }: { rows: WebEntryRow[] }): React.ReactElement {
  const { t } = useI18n()
  const [note, setNote] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const busy = useRef(false)

  const state = (r: WebEntryRow): string | null => opening === r.id ? t('unit.entries.opening') : stateText(r)
  // A new tab opens right away (a popup blocker only lets the click itself open one), so it goes by the state shown
  const openTab = (r: WebEntryRow): void => {
    const b = webEntryBlocked(r)
    if (b) { setNote(stayNote(b, r.name)); return }
    window.open(webEntrySwitchUrl(r.url), '_blank', 'noopener')
  }
  const go = (r: WebEntryRow, e: React.MouseEvent): void => {
    if (r.current || busy.current) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) { openTab(r); return }
    busy.current = true
    setNote(null)
    setOpening(r.id)
    void leaveForWebEntry(r).then((why) => {
      busy.current = false
      setOpening(null)
      setNote(stayNote(why, r.name))
    })
  }

  return (
    <div className="ap-units" data-testid="account-web-entries">
      <div className="ap-units-list">
        <div className="ap-sec">{t('unit.entries.title')}</div>
        {rows.map((r) => {
          const text = state(r)
          const off = r.status === 'asleep' || r.status === 'offline'
          const row = (
            <button
              key={r.id}
              className={`ap-item ap-unit${r.current ? ' ap-unit--current' : ''}${off ? ' ap-unit--off' : ''}`}
              data-web-entry={r.id}
              aria-current={r.current || undefined}
              onClick={(e) => go(r, e)}
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); go(r, e) } }}
            >
              <span className="ap-unit-ic"><Globe size={14} /></span>
              <span className="ap-unit-name">{r.name}</span>
              <span className="grow" />
              {r.current
                ? <Check size={14} className="ap-unit-check" />
                : text && <span className="ap-dim ap-unit-state">{text}</span>}
            </button>
          )
          if (r.current) return row
          return (
            <div key={r.id} className="ap-unit-wrap">
              {row}
              <button
                type="button"
                className="ap-unit-newwin"
                title={t('unit.entries.newTab')}
                aria-label={`${t('unit.entries.newTab')} · ${r.name}`}
                onClick={() => openTab(r)}
              ><ArrowUpRight size={13} /></button>
            </div>
          )
        })}
      </div>
      {note !== null && <div className="ap-unit-note" role="status">{note}</div>}
    </div>
  )
}
