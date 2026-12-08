/**
 * Account panel, top section on a public web entry: the operator's public Unit directory (webEntries.ts).
 * Same rows as the desktop Unit section (AccountUnitSection): one row per entry, the current one ticked, the others
 * show "Online · <place>" / their place / Asleep / Unreachable; hover reveals ↗ "Open in new tab".
 *
 * Clicking a row is a plain top-level navigation in this tab. The URL carries `unit-switch=1`: the receiving entry
 * then drops this tab's own sign-in there and takes the visitor's current one again through its login handoff, so the
 * two entries never show two different accounts in one tab (web/src/unitAccount.ts). Asleep / unreachable entries are
 * not navigated to; the panel says so in place, like an offline device on desktop.
 *
 * Shown only on a public entry that has a directory with at least two entries and lists this page (webEntriesShown):
 * admin and device projections of the same Unit, and unlisted entries, never draw it.
 */
import React, { useEffect, useState } from 'react'
import { ArrowUpRight, Check, Globe } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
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
})

/** This page's address. The harness serves from a path that is no entry; it points this at one (harness seam). */
const pageUrl = (): string => (window as unknown as { __unitEntryHere?: string }).__unitEntryHere ?? location.href

/** The address a row navigates to: the entry URL plus the switch marker (see the header). */
export function webEntrySwitchUrl(url: string): string {
  const u = new URL(url)
  u.searchParams.set('unit-switch', '1')
  return u.href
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

  const state = (r: WebEntryRow): string | null => {
    if (opening === r.id) return t('unit.entries.opening')
    if (r.status === 'asleep') return t('unit.entries.asleep')
    if (r.status === 'offline') return t('unit.entries.offline')
    if (r.status === 'online') return r.place ? t('unit.entries.online', { place: r.place }) : t('unit.entries.onlineBare')
    return r.place
  }
  const blockedNote = (r: WebEntryRow): string | null => {
    const b = webEntryBlocked(r)
    return b === 'asleep' ? t('unit.entries.noteAsleep', { name: r.name }) : b === 'offline' ? t('unit.entries.noteOffline', { name: r.name }) : null
  }
  const openTab = (r: WebEntryRow): void => {
    const n = blockedNote(r)
    if (n) { setNote(n); return }
    window.open(webEntrySwitchUrl(r.url), '_blank', 'noopener')
  }
  const go = (r: WebEntryRow, e: React.MouseEvent): void => {
    if (r.current) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) { openTab(r); return }
    const n = blockedNote(r)
    if (n) { setNote(n); return }
    setNote(null)
    setOpening(r.id)
    location.assign(webEntrySwitchUrl(r.url))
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
