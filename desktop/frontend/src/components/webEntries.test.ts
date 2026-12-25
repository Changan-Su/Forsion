// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseUnitDirectory, directoryFromLegacy, directoryCacheKey, PUBLIC_CACHE_ID } from '../../../shared/unitDirectory'
import { clearWebEntries, currentWebDirectory, primeWebEntries, useWebEntries, webEntriesShown, webEntryBlocked, webEntryRows, webRowFresh, webRowUrl } from './webEntries'

const HOME = 'https://app.example.com/web/'
const OTHER = 'https://other.example.com/web/'
const CENTRAL = 'https://home.example.com/app/'
const API = 'https://api.example.com/api'
const ORG = 'org-bbbb-2222'
const reply = (entries: unknown[]) => ({ entries })
const entry = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ id, url, name: { zh: `入口 ${id}`, en: `Entry ${id}` }, place: null, status: null, ...extra })
const pub = (id: string, url: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'public-island', name: `Unit ${id}`, icon: null, platform: null, group: null, role: 'visitor', roleLabel: null,
  access: 'write', status: 'online', enter: [{ via: 'entry', url }], place: { zh: '远方', en: 'Far' }, ...over,
})
const org = (over: Record<string, unknown> = {}) => ({
  id: ORG, kind: 'org-island', name: 'Team Unit', icon: null, platform: null,
  group: { id: 'org-1', title: { zh: '示例组织', en: 'Example org' } }, role: 'member', roleLabel: { zh: '成员', en: 'Member' },
  access: 'write', status: 'asleep', enter: [{ via: 'workspace', path: `/units/${ORG}/open?member=1` }], ...over,
})
const v1 = (rows: unknown[], home: string | null = CENTRAL) => ({ v: 1, home: { url: home }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows })
const dir = (rows: unknown[], home: string | null = CENTRAL) => parseUnitDirectory(v1(rows, home))!

const publicPage = (here: string) => ({ here, apiBase: API, member: false })

describe('webEntryRows', () => {
  it('home first, then organizations, then public; own devices are not listed', () => {
    const d = dir([
      { id: 'dev-aaaa-1111', kind: 'device', name: 'Laptop', role: 'owner', status: 'online', enter: [{ via: 'device' }] },
      pub('pub-cccc-3333', OTHER), org(),
    ])
    const rows = webEntryRows(d, publicPage(HOME), 'en')
    expect(rows.map((r) => [r.kind, r.id])).toEqual([['home', 'home'], ['org', ORG], ['public', 'pub-cccc-3333']])
    expect(rows[1]).toMatchObject({ url: `${API}/units/${ORG}/open?member=1`, group: { id: 'org-1', title: 'Example org' }, place: 'Member' })
  })

  it('member page: workspace rows resolve against the account origin; current = the Unit in the path', () => {
    const d = dir([org(), pub('pub-cccc-3333', OTHER)])
    const rows = webEntryRows(d, { here: `https://team.example.com/api/units/${ORG}/workspace/`, apiBase: 'https://site.example.com/api', member: true }, 'zh')
    expect(rows.find((r) => r.id === ORG)).toMatchObject({ current: true, url: `https://site.example.com/api/units/${ORG}/open?member=1` })
    // no base: the row is not clickable
    expect(webRowUrl(d.rows[0], null)).toBeNull()
  })

  it('public entry: current is the deepest entry the page is inside', () => {
    const d = dir([pub('root', HOME), pub('beta', `${HOME}beta/`), pub('other', OTHER)].map((r, i) => ({ ...r, id: `pub-dddd-000${i}` })))
    expect(webEntryRows(d, publicPage(`${HOME}beta/notes`), 'en').filter((r) => r.current).map((r) => r.id)).toEqual(['pub-dddd-0001'])
    expect(webEntryRows(d, publicPage(`${HOME}notes`), 'en').filter((r) => r.current).map((r) => r.id)).toEqual(['pub-dddd-0000'])
  })

  it('home.url null: no "My Forsion" row, the rest drawn (revision 2)', () => {
    const rows = webEntryRows(dir([pub('pub-cccc-3333', OTHER)], null), publicPage(HOME), 'en')
    expect(rows.map((r) => r.kind)).toEqual(['public'])
  })

  it('owned public Unit: the web skips the device way in and uses the entry (revision 1)', () => {
    const d = dir([pub('pub-cccc-3333', OTHER, { role: 'owner', enter: [{ via: 'device' }, { via: 'entry', url: OTHER }], device: { lanUrl: 'http://10.0.0.2:4000' } })])
    expect(webEntryRows(d, publicPage(HOME), 'en')[1]).toMatchObject({ url: OTHER })
  })

  it('frozen organization with only a space way in: grey with its reason on the web (revision 3)', () => {
    const d = dir([org({ access: null, blocked: 'frozen', enter: [{ via: 'space', plugin: 'forsion-business' }] })])
    const row = webEntryRows(d, publicPage(HOME), 'en')[1]
    expect(row).toMatchObject({ url: null, blocked: 'frozen' })
    expect(webEntryBlocked(row)).toBe('unavailable')
  })

  it('revision 5: an organization row registered to this account has only desktop ways in: grey, "open on desktop"', () => {
    const d = dir([org({ status: 'online', enter: [{ via: 'device' }, { via: 'frame', webUrl: 'https://x.example.com/web/' }, { via: 'space', plugin: 'forsion-business' }], device: { kind: 'server' } })])
    const row = webEntryRows(d, publicPage(HOME), 'en')[1]
    expect(row).toMatchObject({ url: null, blocked: null, hint: 'openOnDesktop' })
    expect(webEntryBlocked(row)).toBe('unavailable')
    // frozen keeps its own reason
    expect(webEntryRows(dir([org({ access: null, blocked: 'frozen', enter: [{ via: 'space', plugin: 'forsion-business' }] })]), publicPage(HOME), 'en')[1].hint).toBe('frozen')
  })

  it('legacy entry roster builds the same rows (no home)', () => {
    const d = directoryFromLegacy({ webEntriesJson: reply([entry('a', HOME, { status: 'online' }), entry('b', OTHER, { status: 'asleep' })]) })
    const rows = webEntryRows(d, publicPage(HOME), 'zh')
    expect(rows.map((r) => [r.id, r.name, r.current])).toEqual([['entry:a', '入口 a', true], ['entry:b', '入口 b', false]])
  })
})

describe('workspace links: the reply\'s accountOrigin first (1.7 #11)', () => {
  const withOrigin = (origin: string | undefined) => parseUnitDirectory({ ...v1([org()]), ...(origin ? { accountOrigin: origin } : {}) })!
  it('public entry (no page origin): the reply\'s origin makes the organization row clickable, at <origin>/api + path', () => {
    const row = webEntryRows(withOrigin('https://account.example.com'), { here: HOME, apiBase: null, member: false }, 'en')[1]
    expect(row).toMatchObject({ kind: 'org', url: `https://account.example.com/api/units/${ORG}/open?member=1`, hint: null })
  })
  it('no accountOrigin in the reply: as before (member page uses its own; public entry is grey)', () => {
    expect(webEntryRows(withOrigin(undefined), { here: HOME, apiBase: API, member: true }, 'en')[1].url).toBe(`${API}/units/${ORG}/open?member=1`)
    const grey = webEntryRows(withOrigin(undefined), { here: HOME, apiBase: null, member: false }, 'en')[1]
    expect(grey.url).toBeNull()
    expect(webEntryBlocked(grey)).toBe('unavailable')
  })
  it('both: the reply wins over the page', () => {
    expect(webEntryRows(withOrigin('https://account.example.com'), { here: HOME, apiBase: API, member: true }, 'en')[1].url)
      .toBe(`https://account.example.com/api/units/${ORG}/open?member=1`)
  })
})

describe('workspace links carry the account the list was read as (as=)', () => {
  it('the reply\'s accountHint goes on member page links, nothing on public entries', () => {
    const HINT = 'Ab-_0123456789abcdefgh'
    const d = parseUnitDirectory({ ...v1([org()]), accountOrigin: 'https://account.example.com', accountHint: HINT })!
    expect(webEntryRows(d, { here: HOME, apiBase: null, member: false }, 'en')[1].url)
      .toBe(`https://account.example.com/api/units/${ORG}/open?member=1&as=${HINT}`)
    const none = parseUnitDirectory({ ...v1([org()]), accountOrigin: 'https://account.example.com' })!
    expect(webEntryRows(none, { here: HOME, apiBase: null, member: false }, 'en')[1].url).toBe(`https://account.example.com/api/units/${ORG}/open?member=1`)
  })
})

describe('fix J: grey wording', () => {
  it('blocked = "access restricted"; not-enabled says nothing; rowHint\'s open-on-desktop is not swallowed', async () => {
    const { blockedText } = await import('./unitDirectoryText')
    expect(blockedText('blocked')).toMatch(/已限制进入|Access restricted/)
    expect(blockedText('not-enabled')).toBeNull()
    expect(blockedText('openOnDesktop')).toMatch(/在桌面打开|Open on desktop/)
    // a restricted public row with no way in carries its reason to the panel
    const row = webEntryRows(dir([pub('pub-cccc-3333', OTHER, { blocked: 'blocked', enter: [] })]), publicPage(HOME), 'en')[1]
    expect(row).toMatchObject({ url: null, hint: 'blocked' })
    expect(blockedText(row.hint)).not.toBeNull()
  })
  it('organization row without a role label: no role text on the web either', () => {
    const row = webEntryRows(dir([org({ roleLabel: null })]), publicPage(HOME), 'zh')[1]
    expect(row.place).toBeNull()
  })
})

describe('webEntriesShown / webEntryBlocked', () => {
  it('drawn when there is a row besides this page; "My Forsion" alone is not', () => {
    expect(webEntriesShown(webEntryRows(dir([]), publicPage(HOME), 'zh'))).toBe(false)
    expect(webEntriesShown(webEntryRows(dir([pub('pub-cccc-3333', HOME)]), publicPage(HOME), 'zh'))).toBe(true)
    // only this page and no home: nowhere to go
    expect(webEntriesShown(webEntryRows(dir([pub('pub-cccc-3333', HOME)], null), publicPage(HOME), 'zh'))).toBe(false)
    // an unlisted page still gets the list (any row besides this page)
    expect(webEntriesShown(webEntryRows(dir([pub('pub-cccc-3333', OTHER)], null), publicPage('https://elsewhere.example.com/web/'), 'zh'))).toBe(true)
  })
  it('asleep rows are entered (Q8); offline and rows without a way in are not', () => {
    expect(webEntryBlocked({ url: OTHER, status: 'asleep' })).toBeNull()
    expect(webEntryBlocked({ url: OTHER, status: 'offline' })).toBe('offline')
    expect(webEntryBlocked({ url: OTHER, status: null })).toBeNull()
    expect(webEntryBlocked({ url: null, status: 'online' })).toBe('unavailable')
  })
})

describe('useWebEntries', () => {
  const t = window as unknown as { tangu?: Record<string, unknown> }
  let saved: Record<string, unknown> | undefined
  const info = (accountId: string | null) => () => ({ apiBase: API, accountId, member: false })
  beforeEach(() => { saved = t.tangu; localStorage.clear(); useWebEntries.setState({ directory: null, accountId: null, fresh: false }) })
  afterEach(() => { t.tangu = saved })

  it('a failed refresh keeps the last directory (read failure is not empty); 5xx does not fall back', async () => {
    const legacy = vi.fn()
    const read = vi.fn()
      .mockResolvedValueOnce({ status: 200, json: v1([pub('pub-cccc-3333', OTHER)]) })
      .mockResolvedValueOnce({ status: 500, json: null })
      .mockRejectedValueOnce(new Error('network'))
    t.tangu = { ...saved, unitsDirectory: read, unitWebEntries: legacy, unitDirectoryInfo: info('acct-1') }
    for (let i = 0; i < 3; i++) await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.length).toBe(1)
    expect(legacy).not.toHaveBeenCalled()
  })
  it('falls back to the entry roster on 404 and on a missing directory bridge', async () => {
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValue({ status: 404, json: null }),
      unitWebEntries: vi.fn().mockResolvedValue({ status: 200, json: reply([entry('a', HOME), entry('b', OTHER)]) }), unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual(['entry:a', 'entry:b'])
    useWebEntries.setState({ directory: null })
    t.tangu = { ...saved, unitWebEntries: vi.fn().mockResolvedValue({ status: 200, json: reply([entry('c', OTHER)]) }), unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual(['entry:c'])
  })
  it('caches per account and primes only that account; 401 clears', async () => {
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValueOnce({ status: 200, json: v1([pub('pub-cccc-3333', OTHER)]) }).mockResolvedValueOnce({ status: 401, json: null }), unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    expect(localStorage.getItem(directoryCacheKey('acct-1'))).not.toBeNull()
    useWebEntries.setState({ directory: null, accountId: null })
    primeWebEntries()
    expect(useWebEntries.getState().directory?.rows.length).toBe(1)
    expect(useWebEntries.getState().fresh).toBe(false)
    // another account sees nothing of it
    t.tangu = { ...t.tangu, unitDirectoryInfo: info('acct-2') }
    primeWebEntries()
    expect(useWebEntries.getState().directory).toBeNull()
    t.tangu = { ...t.tangu, unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory).toBeNull()
    expect(localStorage.getItem(directoryCacheKey('acct-1'))).toBeNull()
  })
  it('a source the service could not read keeps its rows, marked stale', async () => {
    const second = { ...v1([]), sources: { devices: 'ok', orgs: 'ok', public: 'unavailable', personal: 'absent' } }
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValueOnce({ status: 200, json: v1([pub('pub-cccc-3333', OTHER)]) }).mockResolvedValueOnce({ status: 200, json: second }), unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual(['pub-cccc-3333'])
    expect(useWebEntries.getState().directory?.stale).toEqual({ public: true })
  })
  it('P: a member page read that answers 503 keeps the list and does not fall back', async () => {
    const legacy = vi.fn()
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValueOnce({ status: 200, json: v1([org()]) }).mockResolvedValueOnce({ status: 503, json: { error: 'unavailable' } }),
      unitWebEntries: legacy, unitDirectoryInfo: () => ({ apiBase: API, accountId: 'member:u1', member: true }) }
    await useWebEntries.getState().refresh()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual([ORG])
    expect(useWebEntries.getState().directory?.stale).toEqual({})
    expect(legacy).not.toHaveBeenCalled()
  })
  it('fix A: a reply that lands after the account changed is dropped, and the new account does not join it', async () => {
    let land!: (v: unknown) => void
    const readA = vi.fn().mockReturnValue(new Promise((r) => { land = r }))
    t.tangu = { ...saved, unitsDirectory: readA, unitDirectoryInfo: info('acct-a') }
    const pa = useWebEntries.getState().refresh()
    // switch to B: the page clears, B's read is its own
    const readB = vi.fn().mockResolvedValue({ status: 200, json: v1([pub('pub-bbbb-0002', OTHER)]) })
    t.tangu = { ...saved, unitsDirectory: readB, unitDirectoryInfo: info('acct-b') }
    clearWebEntries()
    const pb = useWebEntries.getState().refresh()
    expect(readB).toHaveBeenCalledTimes(1)
    await pb
    land({ status: 200, json: v1([pub('pub-aaaa-0001', OTHER)]) })
    await pa
    expect(useWebEntries.getState()).toMatchObject({ accountId: 'acct-b' })
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual(['pub-bbbb-0002'])
    expect(localStorage.getItem(directoryCacheKey('acct-a'))).toBeNull()
  })
  it('fix A: a directory that is not the signed-in account\'s is not drawn', () => {
    t.tangu = { ...saved, unitsDirectory: vi.fn(), unitDirectoryInfo: info('acct-b') }
    useWebEntries.setState({ directory: { ...dir([pub('pub-aaaa-0001', OTHER)]), stale: {} }, accountId: 'acct-a' })
    expect(currentWebDirectory(useWebEntries.getState())).toBeNull()
  })
  it('fix H: rows of a source kept stale are not fresh', async () => {
    const second = { ...v1([org()]), sources: { devices: 'ok', orgs: 'ok', public: 'unavailable', personal: 'absent' } }
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValueOnce({ status: 200, json: v1([pub('pub-cccc-3333', OTHER), org()]) }).mockResolvedValueOnce({ status: 200, json: second }), unitDirectoryInfo: info('acct-1') }
    await useWebEntries.getState().refresh()
    expect(webRowFresh('pub-cccc-3333')).toBe(true)
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().fresh).toBe(true)
    expect(webRowFresh('pub-cccc-3333')).toBe(false)
    expect(webRowFresh(ORG)).toBe(true)
  })
  it('fix I: priming or writing for one account removes the other accounts\' keys', async () => {
    localStorage.setItem(directoryCacheKey('acct-a'), JSON.stringify({ v: 1, rows: [] }))
    t.tangu = { ...saved, unitsDirectory: vi.fn().mockResolvedValue({ status: 200, json: v1([]) }), unitDirectoryInfo: info('acct-b') }
    primeWebEntries()
    expect(localStorage.getItem(directoryCacheKey('acct-a'))).toBeNull()
    localStorage.setItem(directoryCacheKey('acct-c'), JSON.stringify({ v: 1, rows: [] }))
    await useWebEntries.getState().refresh()
    expect(localStorage.getItem(directoryCacheKey('acct-c'))).toBeNull()
    expect(localStorage.getItem(directoryCacheKey('acct-b'))).not.toBeNull()
  })
  it('fix I: an older bridge with only the entry roster (no account id) keeps a shared public cache across reloads', async () => {
    t.tangu = { ...saved, unitWebEntries: vi.fn().mockResolvedValueOnce({ status: 200, json: reply([entry('a', HOME), entry('b', OTHER)]) }).mockResolvedValueOnce({ status: 503, json: null }) }
    await useWebEntries.getState().refresh()
    expect(localStorage.getItem(directoryCacheKey(PUBLIC_CACHE_ID))).not.toBeNull()
    // reload during an outage: the list is there
    useWebEntries.setState({ directory: null, accountId: null, fresh: false })
    primeWebEntries()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().directory?.rows.map((r) => r.id)).toEqual(['entry:a', 'entry:b'])
  })
  it('concurrent refreshes share one request', async () => {
    const read = vi.fn().mockResolvedValue({ status: 200, json: v1([]) })
    t.tangu = { ...saved, unitsDirectory: read, unitDirectoryInfo: info('acct-1') }
    await Promise.all([useWebEntries.getState().refresh(), useWebEntries.getState().refresh()])
    expect(read).toHaveBeenCalledTimes(1)
  })
})
