/**
 * Account panel, top section on a web page (public entry or organization member page): the account's unit directory
 * (webEntries.ts). Same rows as the desktop Unit section (AccountUnitSection): "My Forsion" first (the directory's
 * home), then each organization's Units under its name, then the public Units; the current one ticked, the others show
 * "Online · <place>" / their place or role / Asleep / Unreachable / Frozen …; hover reveals ↗ "Open in new tab".
 * A source the service could not read this time keeps its last rows, with "May be out of date" beside its title.
 *
 * Clicking a row is a plain top-level navigation in this tab, after this page's unsaved edits are written (they ride a
 * bridge that stops when the page goes). The URL carries `unit-switch=1` and nothing else from this page: the receiving
 * page asks its own sign-in again (a public entry through its sign-in entry, a member page through the account check at
 * the gateway) and replaces this tab's older sign-in only once the current one arrives, so two pages never show two
 * different accounts in one tab (web/src/unitAccount.ts). Asleep Units are entered (the page waits for them to wake);
 * unreachable ones, and rows with no way in on the web, are not navigated to: the panel says so in place.
 *
 * The phone 「我」 page gets the same rows as titled sections (webEntrySheetSection, through accountChip.sections).
 *
 * Shown when the directory has a row besides this page (webEntriesShown); "My Forsion" alone draws nothing.
 */
import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Globe, Home, Users } from 'lucide-react'
import type { SheetMenuSection } from '@lcl/engine'
import { registerMessages, translate, useI18n } from '../i18n'
import { directoryRowState } from './unitDirectoryText'
import {
  clearWebEntries, currentWebDirectory, primeWebEntries, useWebEntries, webDirectoryInfo, webEntriesAvailable, webEntriesCacheId,
  webEntriesShown, webEntryBlocked, webEntryRows, webRowFresh, webRowUrl, workspaceBase, type WebEntryRow,
} from './webEntries'
import type { CachedDirectory } from '../../../shared/unitDirectory'

registerMessages({
  'unit.entries.opening': { zh: '正在打开…', en: 'Opening…' },
  'unit.entries.newTab': { zh: '在新标签页打开', en: 'Open in new tab' },
  'unit.entries.noteOffline': { zh: '{name}暂时连不上，稍后再试', en: "Can't reach {name} right now. Try again later." },
  'unit.entries.noteUnavailable': { zh: '现在进不去{name}，刷新页面后再试', en: "Can't open {name} right now. Reload the page and try again." },
  'unit.entries.noteStalled': { zh: '{name}还没打开，没反应的话再点一次', en: "{name} hasn't opened yet. If nothing happens, try again." },
  'unit.entries.noteUnsaved': { zh: '还有改动没存好，先留在这里，稍后再试', en: "Some changes haven't saved yet, so you're still here. Try again in a moment." },
  'unit.entries.current': { zh: '当前', en: 'Current' },
})

/** This page's address. The harness serves from a path that is no entry; it points this at one (harness seam). */
const pageUrl = (): string => (window as unknown as { __unitEntryHere?: string }).__unitEntryHere ?? location.href

/** The address a row navigates to: the row's address plus the switch marker (see the header), nothing else. */
export function webEntrySwitchUrl(url: string): string {
  const u = new URL(url)
  u.searchParams.set('unit-switch', '1')
  return u.href
}

const SAVE_WAIT_MS = 8000
const STATUS_WAIT_MS = 3000
const within = <T,>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p,
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])

/** Why a switch stayed on this page. stalled = the navigation was started but this page is still here after a while. */
export type WebEntryStay = 'offline' | 'unavailable' | 'unsaved' | 'stalled'
const LEAVE_STALL_MS = 10_000

type Target = Pick<WebEntryRow, 'url' | 'status'>
/** The row with this id as the directory has it now: undefined = no directory for this account; null = gone. */
const targetNow = (id: string): Target | null | undefined => {
  const dir = currentWebDirectory(useWebEntries.getState())
  if (!dir) return undefined
  if (id === 'home') return dir.home ? { url: dir.home.url, status: null } : null
  const r = dir.rows.find((x) => x.id === id)
  return r ? { url: webRowUrl(r, workspaceBase(dir, placeNow().apiBase), dir.accountHint), status: r.status === 'unknown' ? null : r.status } : null
}

/** Switch this tab to another row. Resolves with why it stayed; once navigating, only if the page is still here after a while.
 *  - An unreachable state that did not come from this page's own read (cache, or a source kept stale) is checked
 *    against the service first (bounded); the row is then taken again by id, address and all.
 *  - Unsaved edits are written first, with the same strict barrier an account change runs; if that does not finish
 *    in time, the page stays.
 *  - The account changed or the row went away meanwhile: stay. */
export async function leaveForWebEntry(row: Pick<WebEntryRow, 'id' | 'url' | 'status'>): Promise<WebEntryStay> {
  const who = webEntriesCacheId()
  let target: Target = { url: row.url, status: row.status }
  if (webEntryBlocked(target) === 'offline' && !webRowFresh(row.id)) {
    await within(useWebEntries.getState().refresh(), STATUS_WAIT_MS).catch(() => {})
    if (webEntriesCacheId() !== who) return 'unavailable'
    if (webRowFresh(row.id)) target = targetNow(row.id) ?? target
    else if (targetNow(row.id) === null) return 'unavailable'
  }
  const blocked = webEntryBlocked(target)
  if (blocked) return blocked
  if (typeof window !== 'undefined' && window.amadeus) {
    try {
      // the module load is inside the deadline too: a load that never finishes must not keep the panel busy
      await within(import('../amadeus/store/pageStore').then(({ flushAllScopes }) => flushAllScopes(true)), SAVE_WAIT_MS)
    } catch { return 'unsaved' }
  }
  if (webEntriesCacheId() !== who) return 'unavailable'
  const after = targetNow(row.id)
  if (after === null) return 'unavailable'
  if (after) {
    const again = webEntryBlocked(after)
    if (again) return again
    target = after
  }
  try { location.assign(webEntrySwitchUrl(target.url!)) } catch { return 'unavailable' }
  // Normally the page unloads before this. A navigation that was cancelled or never went anywhere must not keep the
  // panel busy (every later click would be swallowed without a word).
  return new Promise<WebEntryStay>((resolve) => setTimeout(() => resolve('stalled'), LEAVE_STALL_MS))
}

// Every stay says why: a click that changes nothing and says nothing reads as broken.
const STAY_NOTE: Record<WebEntryStay, string> = { offline: 'unit.entries.noteOffline', unavailable: 'unit.entries.noteUnavailable',
  unsaved: 'unit.entries.noteUnsaved', stalled: 'unit.entries.noteStalled' }
export const stayNote = (why: WebEntryStay, name: string): string => translate(STAY_NOTE[why], { name })

const rowName = (r: WebEntryRow): string => r.kind === 'home' ? translate('unit.directory.home') : r.name

const stateText = (r: WebEntryRow): string | null => {
  if (r.kind === 'home') return translate('unit.directory.personal')
  // public: 「状态 · 地点」 for every status; organization: role first, then the reason and the status
  return directoryRowState({ public: r.kind === 'public', status: r.status, label: r.place, hint: r.hint })
}

/** Rows split into the panel's groups: home first (no title), each organization, then the public Units. */
export interface WebEntryGroup { key: string; title: string | null; stale: boolean; rows: WebEntryRow[] }
export function webEntryGroups(rows: readonly WebEntryRow[], stale: CachedDirectory['stale'] = {}): WebEntryGroup[] {
  const out: WebEntryGroup[] = []
  for (const r of rows) {
    const key = r.kind === 'home' ? 'home' : r.kind === 'public' ? 'public' : `org:${r.group?.id ?? ''}`
    let g = out.find((x) => x.key === key)
    if (!g) {
      const title = r.kind === 'home' ? null : r.kind === 'public' ? translate('unit.entries.title') : r.group?.title ?? null
      out.push(g = { key, title, stale: r.kind === 'public' ? !!stale.public : r.kind === 'org' ? !!stale.orgs : false, rows: [] })
    }
    g.rows.push(r)
  }
  return out
}

const placeNow = (): { here: string; apiBase: string | null; member: boolean } => {
  const info = webDirectoryInfo()
  return { here: pageUrl(), apiBase: info?.apiBase ?? null, member: !!info?.member }
}

/** The phone 「我」 page's sections (accountChip.sections): the same directory, read fresh (bounded), or null when
 *  it is not drawn. Picking a row switches like the panel; when it stays, a toast says why. */
export async function webEntrySheetSection(lang: 'zh' | 'en'): Promise<SheetMenuSection[] | null> {
  if (!webEntriesAvailable()) return null
  primeWebEntries()
  await within(useWebEntries.getState().refresh(), STATUS_WAIT_MS).catch(() => {})
  const dir = currentWebDirectory(useWebEntries.getState())
  if (!dir) return null
  const rows = webEntryRows(dir, placeNow(), lang)
  if (!webEntriesShown(rows)) return null
  let leaving = false
  return webEntryGroups(rows, dir.stale).map((g) => ({
    ...(g.title ? { title: g.stale ? `${g.title} · ${translate('unit.directory.stale')}` : g.title } : {}),
    items: g.rows.map((r) => r.current
      ? { id: `web-entry-${r.id}`, label: rowName(r), detail: translate('unit.entries.current'), checked: true, icon: <Check size={14} /> }
      : { id: `web-entry-${r.id}`, label: rowName(r), detail: stateText(r) ?? undefined, icon: r.kind === 'home' ? <Home size={14} /> : r.kind === 'org' ? <Users size={14} /> : <Globe size={14} />,
        ...(r.url ? { run: () => {
          if (leaving) return
          leaving = true
          void leaveForWebEntry(r).then((why) => {
            leaving = false
            const text = stayNote(why, rowName(r))
            if (text) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text, level: 'warning' } }))
          })
        } } : { disabled: true }) }),
  }))
}

/** Groups for the panel, or null when the section is not drawn. */
export function useWebEntryPanel(open: boolean, lang: 'zh' | 'en'): WebEntryGroup[] | null {
  const dir = useWebEntries((s) => currentWebDirectory(s))
  const available = webEntriesAvailable()
  // Paint the cached list first, refresh behind it each time the panel opens
  useEffect(() => {
    if (!open || !available) return
    primeWebEntries()
    void useWebEntries.getState().refresh()
  }, [open, available])
  // Sign-out / account switch: drop the directory (the cache is per account; the next read fills the new one)
  useEffect(() => {
    if (!available) return
    const off = window.tangu?.onAuthChanged?.(() => clearWebEntries())
    return typeof off === 'function' ? off : undefined
  }, [available])
  if (!open || !available || !dir) return null
  const rows = webEntryRows(dir, placeNow(), lang)
  return webEntriesShown(rows) ? webEntryGroups(rows, dir.stale) : null
}

export function AccountWebEntrySection({ groups }: { groups: WebEntryGroup[] }): React.ReactElement {
  const { t } = useI18n()
  const [note, setNote] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const busy = useRef(false)

  const state = (r: WebEntryRow): string | null => opening === r.id ? t('unit.entries.opening') : stateText(r)
  // A new tab opens right away (a popup blocker only lets the click itself open one), so it goes by the state shown
  const openTab = (r: WebEntryRow): void => {
    const b = webEntryBlocked(r)
    if (b) { setNote(stayNote(b, rowName(r))); return }
    window.open(webEntrySwitchUrl(r.url!), '_blank', 'noopener')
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
      setNote(stayNote(why, rowName(r)))
    })
  }
  const icon = (r: WebEntryRow): React.ReactElement => r.kind === 'home' ? <Home size={14} /> : r.kind === 'org' ? <Users size={14} /> : <Globe size={14} />

  return (
    <div className="ap-units" data-testid="account-web-entries">
      <div className="ap-units-list">
        {groups.map((g) => (
          <React.Fragment key={g.key}>
            {g.title && (
              <div className="ap-sec" data-web-entry-group={g.key}>
                {g.title}{g.stale && <span data-directory-stale="">{` · ${t('unit.directory.stale')}`}</span>}
              </div>
            )}
            {g.rows.map((r) => {
              const text = state(r)
              const inner = (
                <>
                  <span className="ap-unit-ic">{icon(r)}</span>
                  <span className="ap-unit-name">{rowName(r)}</span>
                  <span className="grow" />
                  {r.current
                    ? <Check size={14} className="ap-unit-check" />
                    : text && <span className="ap-dim ap-unit-state">{text}</span>}
                </>
              )
              // No way in on the web (frozen organization opened only in the desktop plugin, …): grey, with the reason
              if (!r.url && !r.current) {
                return <div key={r.id} className="ap-item ap-unit ap-unit--inert" data-web-entry={r.id} aria-disabled="true">{inner}</div>
              }
              const off = r.status === 'offline'
              const row = (
                <button
                  key={r.id}
                  className={`ap-item ap-unit${r.current ? ' ap-unit--current' : ''}${off ? ' ap-unit--off' : ''}`}
                  data-web-entry={r.id}
                  aria-current={r.current || undefined}
                  onClick={(e) => go(r, e)}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); go(r, e) } }}
                >
                  {inner}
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
                    aria-label={`${t('unit.entries.newTab')} · ${rowName(r)}`}
                    onClick={() => openTab(r)}
                  ><ArrowUpRight size={13} /></button>
                </div>
              )
            })}
          </React.Fragment>
        ))}
      </div>
      {note !== null && <div className="ap-unit-note" role="status">{note}</div>}
    </div>
  )
}
