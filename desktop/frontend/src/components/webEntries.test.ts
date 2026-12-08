// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseWebEntries, primeWebEntries, useWebEntries, webEntriesShown, webEntryBlocked, webEntryRows } from './webEntries'

const HOME = 'https://app.example.com/web/'
const OTHER = 'https://other.example.com/web/'
const reply = (entries: unknown[]) => ({ entries })
const entry = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ id, url, name: { zh: `入口 ${id}`, en: `Entry ${id}` }, place: null, status: null, ...extra })

describe('parseWebEntries', () => {
  it('keeps well-formed rows and drops the rest one by one', () => {
    const out = parseWebEntries(reply([
      entry('a', HOME),
      entry('b', OTHER, { status: 'online', place: { zh: '远方', en: 'Far' } }),
      entry('bad-url', 'javascript:alert(1)'),
      entry('query', 'https://x.example.com/web/?next=1'),
      entry('no-base', 'https://x.example.com'),
      entry('http', 'http://x.example.com/web/'),
      entry('dup', HOME),
      // An empty query or fragment survives URL parsing and would make one entry look like two
      entry('empty-query', HOME + '?'),
      entry('empty-hash', HOME + '#'),
      { id: 'no-name', url: 'https://y.example.com/web/' },
      null,
    ]))
    expect(out?.map((e) => e.id)).toEqual(['a', 'b'])
    expect(out?.[1]).toMatchObject({ status: 'online', place: { zh: '远方', en: 'Far' } })
  })
  it('a name in only one language fills the other', () => {
    expect(parseWebEntries(reply([{ id: 'a', url: HOME, name: { en: 'Only English' } }]))?.[0].name).toEqual({ zh: 'Only English', en: 'Only English' })
  })
  it('unknown status words read as unknown; missing status = no status', () => {
    const out = parseWebEntries(reply([entry('a', HOME, { status: 'weird' }), entry('b', OTHER, { status: undefined })]))
    expect(out?.map((e) => e.status)).toEqual(['unknown', null])
  })
  it('a reply that is not a directory is unknown (null), an empty list is empty', () => {
    expect(parseWebEntries(null)).toBeNull()
    expect(parseWebEntries({ detail: 'x' })).toBeNull()
    expect(parseWebEntries(reply([]))).toEqual([])
  })
  it('loopback http entries are accepted (local development)', () => {
    expect(parseWebEntries(reply([entry('a', 'http://127.0.0.1:5000/web/')]))?.length).toBe(1)
  })
})

describe('parseWebEntries, unreadable lists', () => {
  it('a list where no row holds up is unreadable (null), not an empty directory', () => {
    expect(parseWebEntries(reply([entry('bad', 'javascript:alert(1)'), { id: 'no-name', url: HOME }]))).toBeNull()
    expect(parseWebEntries(reply([]))).toEqual([])
  })
})

describe('webEntryRows / webEntriesShown', () => {
  const entries = parseWebEntries(reply([entry('home', HOME), entry('other', OTHER, { status: 'online', place: { zh: '远方', en: 'Far' } })]))!
  it('marks the entry this page is inside, deep links included', () => {
    const rows = webEntryRows(entries, `${OTHER}some/deep/path?x=1#y`, 'en')
    expect(rows.map((r) => r.current)).toEqual([false, true])
    expect(rows[1]).toMatchObject({ name: 'Entry other', place: 'Far', status: 'online' })
  })
  it('nested entries on one origin: only the deepest one the page is inside is current', () => {
    const nested = parseWebEntries(reply([entry('root', HOME), entry('beta', `${HOME}beta/`), entry('other', OTHER)]))!
    expect(webEntryRows(nested, `${HOME}beta/notes`, 'en').map((r) => r.current)).toEqual([false, true, false])
    expect(webEntryRows(nested, `${HOME}notes`, 'en').map((r) => r.current)).toEqual([true, false, false])
  })
  it('shown only with somewhere else to go and this page listed', () => {
    expect(webEntriesShown(webEntryRows(entries, HOME, 'zh'))).toBe(true)
    // another projection of the same Unit (admin) or an unlisted entry: not shown
    expect(webEntriesShown(webEntryRows(entries, 'https://app.example.com/admin/', 'zh'))).toBe(false)
    expect(webEntriesShown(webEntryRows(entries, 'https://elsewhere.example.com/web/', 'zh'))).toBe(false)
    // a lookalike origin is not inside the entry
    expect(webEntriesShown(webEntryRows(entries, 'https://app.example.com.evil.test/web/', 'zh'))).toBe(false)
    // only one entry: nowhere to go
    expect(webEntriesShown(webEntryRows(entries.slice(0, 1), HOME, 'zh'))).toBe(false)
  })
  it('asleep and offline entries are not navigated to; unknown and unlinked ones are', () => {
    expect(webEntryBlocked({ status: 'asleep' })).toBe('asleep')
    expect(webEntryBlocked({ status: 'offline' })).toBe('offline')
    expect(webEntryBlocked({ status: 'unknown' })).toBeNull()
    expect(webEntryBlocked({ status: null })).toBeNull()
    expect(webEntryBlocked({ status: 'online' })).toBeNull()
  })
})

describe('useWebEntries', () => {
  const t = window as unknown as { tangu?: Record<string, unknown> }
  let saved: Record<string, unknown> | undefined
  beforeEach(() => { saved = t.tangu; localStorage.clear(); useWebEntries.setState({ entries: null, fresh: false }) })
  afterEach(() => { t.tangu = saved })

  it('a failed refresh keeps the last list (read failure is not empty)', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce({ status: 200, json: reply([entry('home', HOME), entry('other', OTHER)]) })
      .mockResolvedValueOnce({ status: 500, json: null })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ status: 200, json: { wrong: true } })
    t.tangu = { ...saved, unitWebEntries: read }
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().entries?.length).toBe(2)
    for (let i = 0; i < 3; i++) await useWebEntries.getState().refresh()
    expect(read).toHaveBeenCalledTimes(4)
    expect(useWebEntries.getState().entries?.length).toBe(2)
  })
  it('a reply whose rows all fail to hold up keeps the last list and its cache', async () => {
    t.tangu = { ...saved, unitWebEntries: vi.fn()
      .mockResolvedValueOnce({ status: 200, json: reply([entry('home', HOME), entry('other', OTHER)]) })
      .mockResolvedValueOnce({ status: 200, json: reply([entry('bad', 'https://x.example.com')]) }) }
    await useWebEntries.getState().refresh()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().entries?.length).toBe(2)
    useWebEntries.setState({ entries: null })
    primeWebEntries()
    expect(useWebEntries.getState().entries?.length).toBe(2)
  })
  it('only a list read from the service during this page counts as fresh', async () => {
    t.tangu = { ...saved, unitWebEntries: vi.fn().mockResolvedValueOnce({ status: 200, json: reply([entry('home', HOME), entry('other', OTHER)]) }).mockResolvedValueOnce({ status: 500, json: null }) }
    await useWebEntries.getState().refresh()
    useWebEntries.setState({ entries: null, fresh: false })
    primeWebEntries()
    expect(useWebEntries.getState().fresh).toBe(false)
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().fresh).toBe(false)
  })
  it('an empty list from the service clears it', async () => {
    t.tangu = { ...saved, unitWebEntries: vi.fn().mockResolvedValueOnce({ status: 200, json: reply([entry('home', HOME), entry('other', OTHER)]) }).mockResolvedValueOnce({ status: 200, json: reply([]) }) }
    await useWebEntries.getState().refresh()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().entries).toEqual([])
  })
  it('primes from this origin\'s cache before the first refresh', async () => {
    t.tangu = { ...saved, unitWebEntries: vi.fn().mockResolvedValue({ status: 200, json: reply([entry('home', HOME), entry('other', OTHER)]) }) }
    await useWebEntries.getState().refresh()
    useWebEntries.setState({ entries: null })
    primeWebEntries()
    expect(useWebEntries.getState().entries?.map((e) => e.id)).toEqual(['home', 'other'])
  })
  it('concurrent refreshes share one request', async () => {
    const read = vi.fn().mockResolvedValue({ status: 200, json: reply([]) })
    t.tangu = { ...saved, unitWebEntries: read }
    await Promise.all([useWebEntries.getState().refresh(), useWebEntries.getState().refresh()])
    expect(read).toHaveBeenCalledTimes(1)
  })
})
