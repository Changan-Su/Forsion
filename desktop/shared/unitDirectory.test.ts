import { describe, expect, it, vi } from 'vitest'
import {
  clearDirectoryCaches, deviceUnitInfo, rowHint, validHomeUrl, parseAccountOrigin, parseAccountHint, workspaceHref, publicOnlyDirectory, PUBLIC_CACHE_ID, directoryCacheKey, lanProbeTargets, directoryFromLegacy, mergeDirectory, orgSharedUnit, parseUnitDirectory,
  readDirectoryCache, readUnitDirectory, writeDirectoryCache, type UnitDirectory,
} from './unitDirectory'

const DEV = 'dev-aaaa-1111'
const ORG = 'org-bbbb-2222'
const PUB = 'pub-cccc-3333'
const label = (zh: string, en: string) => ({ zh, en })

const devRow = (over: Record<string, unknown> = {}) => ({
  id: DEV, kind: 'device', name: 'Laptop', icon: null, platform: 'darwin', group: null, role: 'owner', roleLabel: null,
  access: 'write', status: 'online', enter: [{ via: 'device' }], device: { kind: 'desktop', lanUrl: 'http://10.0.0.2:4000', alias: 'lap' }, ...over,
})
const orgRow = (over: Record<string, unknown> = {}) => ({
  id: ORG, kind: 'org-island', name: 'Team Unit', icon: '🏢', platform: 'linux',
  group: { id: 'org-1', title: label('示例组织', 'Example org') }, role: 'admin', roleLabel: label('管理员', 'Admin'),
  access: 'write', status: 'asleep', enter: [{ via: 'workspace', path: `/units/${ORG}/open?member=1` }], ...over,
})
const pubRow = (over: Record<string, unknown> = {}) => ({
  id: PUB, kind: 'public-island', name: 'Public A', icon: null, platform: null, group: null, role: 'visitor', roleLabel: null,
  access: 'write', status: 'online', enter: [{ via: 'entry', url: 'https://a.example.com/web/' }], ...over,
})
const v1 = (rows: unknown[], over: Record<string, unknown> = {}) => ({
  v: 1, home: { url: 'https://home.example.com/app/' },
  sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows, ...over,
})

describe('parseUnitDirectory', () => {
  it('is null when the reply is not v1 (fallback), but an empty v1 is a directory', () => {
    expect(parseUnitDirectory({ units: [] })).toBeNull()
    expect(parseUnitDirectory({ v: 2, rows: [] })).toBeNull()
    expect(parseUnitDirectory({ v: 1, rows: {} })).toBeNull()
    expect(parseUnitDirectory(null)).toBeNull()
    const empty = parseUnitDirectory({ v: 1, rows: [] })
    expect(empty).not.toBeNull()
    expect(empty!.rows).toEqual([])
    // missing sources are unknown, not empty
    expect(empty!.sources).toEqual({ devices: 'unavailable', orgs: 'unavailable', public: 'unavailable', personal: 'unavailable' })
  })

  it('keeps good rows and drops bad ones row by row', () => {
    const d = parseUnitDirectory(v1([
      devRow(), orgRow(), pubRow(),
      devRow({ id: 'bad id!' }),
      orgRow({ id: 'org-dddd-4444', kind: 'something-else' }),
      orgRow({ id: 'org-eeee-5555', role: 'king' }),
      orgRow({ id: 'org-ffff-6666', blocked: 'melted' }),
      orgRow({ id: 'org-gggg-7777', group: null }),
      devRow({ id: 'entry:abc' }), // entry ids are not devices
      pubRow({ id: 'entry:main', enter: [{ via: 'entry', url: 'https://b.example.com/web/' }] }),
    ]))!
    expect(d.rows.map((r) => r.id)).toEqual([DEV, ORG, PUB, 'entry:main'])
  })

  it('accepts a workspace path only when it is exactly this Unit\'s member path', () => {
    const d = parseUnitDirectory(v1([
      orgRow({ enter: [{ via: 'workspace', path: `/units/${ORG}/open?member=1&x=1` }, { via: 'workspace', path: '/units/other-unit-1/open?member=1' }] }),
    ]))!
    expect(d.rows[0].enter).toEqual([])
  })

  it('validates entry urls and home, keeps frame webUrl as a string, checks space plugin ids', () => {
    const d = parseUnitDirectory(v1([
      pubRow({ enter: [{ via: 'entry', url: 'https://a.example.com/web/?x' }, { via: 'entry', url: 'javascript:alert(1)' }, { via: 'entry', url: 'https://a.example.com/web/' }] }),
      orgRow({ enter: [{ via: 'frame', webUrl: 'https://x.example.com/api/units/x/proxy/' }, { via: 'space', plugin: 'Bad Plugin' }, { via: 'space', plugin: 'forsion-business' }, { via: 'teleport' }] }),
    ], { home: { url: 'not a url' } }))!
    expect(d.home).toBeNull()
    expect(d.rows[0].enter).toEqual([{ via: 'entry', url: 'https://a.example.com/web/' }])
    expect(d.rows[1].enter).toEqual([{ via: 'frame', webUrl: 'https://x.example.com/api/units/x/proxy/' }, { via: 'space', plugin: 'forsion-business' }])
  })

  it('records unknown status as unknown', () => {
    const d = parseUnitDirectory(v1([devRow({ status: 'napping' }), orgRow({ status: undefined })]))!
    expect(d.rows.map((r) => r.status)).toEqual(['unknown', 'unknown'])
  })

  // revision 1 (as amended by revision 5): an owned public Unit keeps device + entry and the device object
  it('revision 1: an owned public Unit keeps device + entry and the device object; a device way in without the object is dropped; dedupe by id', () => {
    const d = parseUnitDirectory(v1([
      pubRow({ role: 'owner', enter: [{ via: 'device' }, { via: 'entry', url: 'https://a.example.com/web/' }], device: { kind: 'server', capsLive: true } }),
      pubRow({ name: 'duplicate' }),
      orgRow({ enter: [{ via: 'device' }, { via: 'workspace', path: `/units/${ORG}/open?member=1` }] }),
    ]))!
    expect(d.rows).toHaveLength(2)
    expect(d.rows[0].role).toBe('owner')
    expect(d.rows[0].kind).toBe('public-island')
    expect(d.rows[0].enter.map((e) => e.via)).toEqual(['device', 'entry'])
    expect(d.rows[0].device).toEqual({ kind: 'server', capsLive: true })
    expect(d.rows[1].enter.map((e) => e.via)).toEqual(['workspace'])
    expect(d.rows[1].device).toBeUndefined()
  })

  // revision 2: home may be null; unlinked entries arrive as public rows with id entry:<id>
  it('revision 2: home null is fine and unlinked entries are public rows with status unknown', () => {
    const d = parseUnitDirectory(v1([
      pubRow({ id: 'entry:site', status: 'unknown', enter: [{ via: 'entry', url: 'https://site.example.com/web/' }] }),
    ], { home: null }))!
    expect(d.home).toBeNull()
    // the shape the service sends: the object stays, url is null
    expect(parseUnitDirectory(v1([], { home: { url: null } }))!.home).toBeNull()
    expect(d.rows[0]).toMatchObject({ id: 'entry:site', kind: 'public-island', status: 'unknown', enter: [{ via: 'entry' }] })
  })

  // revision 3: blocked is a note, enter may still hold ways in
  it('revision 3: a frozen organization row keeps its space way in next to blocked', () => {
    const d = parseUnitDirectory(v1([orgRow({ access: null, blocked: 'frozen', enter: [{ via: 'space', plugin: 'forsion-business' }] })]))!
    expect(d.rows[0]).toMatchObject({ blocked: 'frozen', access: null, enter: [{ via: 'space', plugin: 'forsion-business' }] })
    const s = orgSharedUnit(d.rows[0])!
    expect(s.shared).toMatchObject({ enter: 'none', open: { kind: 'space', plugin: 'forsion-business' }, blocked: 'frozen' })
  })
})

describe('revision 5: device way in and object come as a pair; kind changes between reads', () => {
  const regOrg = () => orgRow({ role: 'member', roleLabel: label('成员', 'Member'), status: 'online',
    enter: [{ via: 'device' }, { via: 'frame', webUrl: 'https://x.example.com/web/' }, { via: 'space', plugin: 'forsion-business' }],
    device: { kind: 'server', lanUrl: 'http://10.0.0.9:4000' } })

  it('an organization row registered to this account keeps device + object whatever the role, and enters by the device route', () => {
    const r = parseUnitDirectory(v1([regOrg()]))!.rows[0]
    expect(r).toMatchObject({ kind: 'org-island', role: 'member', device: { kind: 'server', lanUrl: 'http://10.0.0.9:4000' } })
    expect(r.enter.map((e) => e.via)).toEqual(['device', 'frame', 'space'])
    const s = orgSharedUnit(r)!
    expect(s.shared.device).toBe(true)
    expect(s).toMatchObject({ id: ORG, lanUrl: 'http://10.0.0.9:4000', webUrl: 'https://x.example.com/web/' })
    expect(lanProbeTargets([r])).toEqual([{ id: ORG, lanUrl: 'http://10.0.0.9:4000' }])
  })

  it('a device way in without the object, or the object without the way in, drops both and keeps the row', () => {
    const d = parseUnitDirectory(v1([
      pubRow({ role: 'owner', enter: [{ via: 'device' }, { via: 'entry', url: 'https://a.example.com/web/' }] }),
      orgRow({ device: { kind: 'server' } }),
    ]))!
    expect(d.rows).toHaveLength(2)
    expect(d.rows[0].enter.map((e) => e.via)).toEqual(['entry'])
    expect(d.rows[0].device).toBeUndefined()
    expect(d.rows[1].enter.map((e) => e.via)).toEqual(['workspace'])
    expect(d.rows[1].device).toBeUndefined()
  })

  it('kept rows of an unavailable source give way to the same id in this reply (one row, the new kind)', () => {
    const first = parseUnitDirectory(v1([pubRow({ id: DEV })]))!
    const next = parseUnitDirectory(v1([devRow()], { sources: { devices: 'ok', orgs: 'ok', public: 'unavailable', personal: 'absent' } }))!
    const m = mergeDirectory(mergeDirectory(null, first), next)
    expect(m.rows.filter((r) => r.id === DEV).map((r) => r.kind)).toEqual(['device'])
    // and the other way round: a kept device row gives way to a public row of that id
    const back = parseUnitDirectory(v1([pubRow({ id: DEV })], { sources: { devices: 'unavailable', orgs: 'ok', public: 'ok', personal: 'absent' } }))!
    expect(mergeDirectory(m, back).rows.filter((r) => r.id === DEV).map((r) => r.kind)).toEqual(['public-island'])
  })
})

describe('rowHint', () => {
  const web = ['entry', 'workspace'] as const
  it('no blocked, a device way in, nothing usable here → open on desktop', () => {
    const r = parseUnitDirectory(v1([orgRow({ enter: [{ via: 'device' }, { via: 'space', plugin: 'forsion-business' }], device: { kind: 'server' } })]))!.rows[0]
    expect(rowHint(r, [...web])).toBe('openOnDesktop')
    expect(rowHint(r, ['device', 'workspace', 'entry', 'frame', 'space'])).toBeNull()
  })
  it('blocked → its reason, before anything else', () => {
    const r = parseUnitDirectory(v1([orgRow({ access: null, blocked: 'frozen', enter: [{ via: 'space', plugin: 'forsion-business' }] })]))!.rows[0]
    expect(rowHint(r, [...web])).toBe('frozen')
    expect(rowHint(r, ['space'])).toBe('frozen')
  })
  it('only entry / workspace ways in, none usable, no blocked → nothing', () => {
    const r = parseUnitDirectory(v1([orgRow()]))!.rows[0]
    expect(rowHint(r, ['entry'])).toBeNull()
    expect(rowHint({ enter: [] }, [...web])).toBeNull()
  })
})

describe('revision 4: public rows name and place', () => {
  it('public rows: name { zh, en } read in both languages, place kept; a string name is accepted too', () => {
    const d = parseUnitDirectory(v1([
      pubRow({ name: label('公共甲', 'Public A'), place: label('上海', 'Shanghai'), roleLabel: label('访客', 'Visitor') }),
      pubRow({ id: 'pub-ffff-0001', name: 'Plain', place: null }),
      pubRow({ id: 'pub-ffff-0002', name: { zh: '', en: '' } }),
    ]))!
    expect(d.rows.map((r) => r.id)).toEqual([PUB, 'pub-ffff-0001'])
    expect(d.rows[0]).toMatchObject({ name: '公共甲', names: label('公共甲', 'Public A'), place: label('上海', 'Shanghai'), roleLabel: label('访客', 'Visitor') })
    expect(d.rows[1]).toMatchObject({ name: 'Plain' })
    expect(d.rows[1].place).toBeUndefined()
  })
  it('device and organization rows: an object name drops the row; a stray place is ignored', () => {
    const d = parseUnitDirectory(v1([devRow({ name: label('电脑', 'Laptop') }), orgRow({ place: label('上海', 'Shanghai') })]))!
    expect(d.rows.map((r) => r.id)).toEqual([ORG])
    expect(d.rows[0].place).toBeUndefined()
  })
  it('the per-account cache keeps both languages of a public name', () => {
    const d = parseUnitDirectory(v1([pubRow({ name: label('公共甲', 'Public A') })]))!
    expect(parseUnitDirectory(JSON.parse(JSON.stringify({ v: 1, home: null, sources: d.sources, rows: d.rows })))!.rows[0].names).toEqual(label('公共甲', 'Public A'))
  })
})

describe('directoryFromLegacy', () => {
  const units = [{ id: DEV, name: 'Laptop', platform: 'darwin', icon: null, online: false, sleeping: true, lanUrl: 'http://10.0.0.2:4000' }]
  const shared = [{ id: ORG, name: 'Team Unit', platform: 'linux', icon: null, online: true,
    shared: { group: { id: 'org-1', title: label('示例组织', 'Example org') }, roleLabel: label('管理员', 'Admin'), enter: 'none', workspacePath: `/units/${ORG}/open?member=1` } }]

  it('device roster: devices + orgs, public unavailable, no home', () => {
    const d = directoryFromLegacy({ unitsJson: { units, shared } })
    expect(d.home).toBeNull()
    expect(d.sources).toEqual({ devices: 'ok', orgs: 'ok', public: 'unavailable', personal: 'unavailable' })
    expect(d.rows[0]).toMatchObject({ id: DEV, kind: 'device', role: 'owner', status: 'asleep', enter: [{ via: 'device' }] })
    expect(d.rows[1]).toMatchObject({ id: ORG, kind: 'org-island', role: 'admin', enter: [{ via: 'workspace' }] })
  })

  it('older reply marks a sleeping Unit online and sleeping: read as asleep, handed back the same way', () => {
    const d = directoryFromLegacy({ unitsJson: { units: [{ ...units[0], online: true }], shared: [{ ...shared[0], sleeping: true }] } })
    expect(d.rows.map((r) => r.status)).toEqual(['asleep', 'asleep'])
    expect(deviceUnitInfo(d.rows[0])).toMatchObject({ online: true, sleeping: true })
    expect(orgSharedUnit(d.rows[1])).toMatchObject({ online: true, sleeping: true })
  })

  it('fix C: no shared key = unavailable (not absent); shared not an array = unavailable; unknown role label = member', () => {
    expect(directoryFromLegacy({ unitsJson: { units } }).sources.orgs).toBe('unavailable')
    expect(directoryFromLegacy({ unitsJson: { units, shared: 'x' } }).sources.orgs).toBe('unavailable')
    const d = directoryFromLegacy({ unitsJson: { units: [], shared: [{ ...shared[0], shared: { ...shared[0].shared, roleLabel: label('观察员', 'Observer') } }] } })
    expect(d.rows[0].role).toBe('member')
  })

  it('entry roster: public rows, devices and orgs unavailable, unlinked entries become public rows', () => {
    const d = directoryFromLegacy({ webEntriesJson: { entries: [
      { id: 'a', url: 'https://a.example.com/web/', name: label('甲', 'A'), place: label('上海', 'Shanghai'), status: 'asleep' },
      { id: 'main', url: 'https://site.example.com/web/', name: label('主站', 'Main'), place: null, status: null },
    ] } })
    expect(d.home).toBeNull()
    expect(d.sources).toEqual({ devices: 'unavailable', orgs: 'unavailable', public: 'ok', personal: 'unavailable' })
    expect(d.rows.map((r) => [r.id, r.kind, r.status, r.enter.map((e) => e.via)])).toEqual([
      ['entry:a', 'public-island', 'asleep', ['entry']],
      ['entry:main', 'public-island', 'unknown', ['entry']],
    ])
    expect(d.rows[0].names).toEqual(label('甲', 'A'))
  })
})

describe('readUnitDirectory', () => {
  const legacyUnits = vi.fn(async () => ({ status: 200, json: { units: [{ id: DEV, name: 'Laptop', platform: null, icon: null, online: true }] } }))
  const good = async () => ({ status: 200, json: v1([devRow()]) })

  it('uses the new interface when it answers v1', async () => {
    const r = await readUnitDirectory({ directory: good, legacyUnits })
    expect(r).toMatchObject({ kind: 'ok', via: 'directory' })
  })

  it('old Extend + new client: no directory bridge, or the call rejects for a missing channel → falls back', async () => {
    expect(await readUnitDirectory({ legacyUnits })).toMatchObject({ kind: 'ok', via: 'legacy' })
    const missing = async () => { throw new Error("Error invoking remote method 'units:directory': Error: No handler registered for 'units:directory'") }
    expect(await readUnitDirectory({ directory: missing, legacyUnits })).toMatchObject({ kind: 'ok', via: 'legacy' })
  })

  it('fix D: only Electron\'s missing-handler wording falls back; other bridge errors keep what we had', async () => {
    const legacy = vi.fn(legacyUnits)
    for (const msg of ['Network not available', 'not supported', 'unknown channel', 'x is not a function']) {
      expect(await readUnitDirectory({ directory: async () => { throw new Error(msg) }, legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    }
    expect(legacy).not.toHaveBeenCalled()
  })

  it('fix D: a 200 whose body could not be read (null / not an object) is a failed read, not a fallback', async () => {
    const legacy = vi.fn(legacyUnits)
    expect(await readUnitDirectory({ directory: async () => ({ status: 200, json: null }), legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(await readUnitDirectory({ directory: async () => ({ status: 200, json: 'oops' }), legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(legacy).not.toHaveBeenCalled()
  })

  it('new Extend + old service: 404 → falls back', async () => {
    const r = await readUnitDirectory({ directory: async () => ({ status: 404, json: { error: 'not found' } }), legacyUnits })
    expect(r).toMatchObject({ kind: 'ok', via: 'legacy' })
    if (r.kind === 'ok') expect(r.directory.rows[0].id).toBe(DEV)
  })

  it('200 with the old { units } shape → falls back', async () => {
    const r = await readUnitDirectory({ directory: async () => ({ status: 200, json: { units: [] } }), legacyUnits })
    expect(r).toMatchObject({ kind: 'ok', via: 'legacy' })
  })

  it('5xx, network errors and timeouts do not fall back; 401 is signed out', async () => {
    const legacy = vi.fn(legacyUnits)
    expect(await readUnitDirectory({ directory: async () => ({ status: 503, json: null }), legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    // P: a member page's same-origin read error comes back as 503 with a body; still unknown
    expect(await readUnitDirectory({ directory: async () => ({ status: 503, json: { error: 'directory unavailable' } }), legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(await readUnitDirectory({ directory: async () => ({ status: 502, json: { units: [] } }), legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(await readUnitDirectory({ directory: async () => { throw new Error('fetch failed') }, legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(await readUnitDirectory({ directory: async () => { throw new Error('timeout') }, legacyUnits: legacy })).toEqual({ kind: 'unknown' })
    expect(legacy).not.toHaveBeenCalled()
    expect(await readUnitDirectory({ directory: async () => ({ status: 401, json: null }), legacyUnits: legacy })).toEqual({ kind: 'signedOut' })
  })

  it('no bridge at all → none; legacy failures are unknown / signed out', async () => {
    expect(await readUnitDirectory({})).toEqual({ kind: 'none' })
    expect(await readUnitDirectory({ legacyUnits: async () => ({ status: 500, json: null }) })).toEqual({ kind: 'unknown' })
    expect(await readUnitDirectory({ legacyWebEntries: async () => ({ status: 401, json: null }) })).toEqual({ kind: 'signedOut' })
  })
})

describe('mergeDirectory', () => {
  const first = parseUnitDirectory(v1([devRow(), orgRow(), pubRow()]))!

  it('unavailable keeps the last rows of that source and marks it stale; ok replaces; absent clears', () => {
    const next: UnitDirectory = { home: null, sources: { devices: 'ok', orgs: 'unavailable', public: 'absent', personal: 'absent' }, rows: [] }
    const m = mergeDirectory(mergeDirectory(null, first), next)
    expect(m.rows.map((r) => r.id)).toEqual([ORG])
    expect(m.stale).toEqual({ orgs: true })
    // the stale mark survives another unavailable read, and clears once the source is ok again
    const m2 = mergeDirectory(m, { ...next, sources: { ...next.sources, devices: 'unavailable' } })
    expect(m2.stale).toEqual({ orgs: true })
    expect(mergeDirectory(m2, first).stale).toEqual({})
  })

  it('R: the same cache fed absent vs unavailable: absent clears that source (no stale), unavailable keeps it stale', () => {
    const prev = mergeDirectory(null, first)
    const src = { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' } as const
    const absent = mergeDirectory(prev, { home: null, sources: { ...src, devices: 'absent' }, rows: [orgRow(), pubRow()].map((r) => parseUnitDirectory(v1([r]))!.rows[0]) })
    expect(absent.rows.map((r) => r.id)).toEqual([ORG, PUB])
    expect(absent.stale).toEqual({})
    const unavailable = mergeDirectory(prev, { home: null, sources: { ...src, devices: 'unavailable' }, rows: [orgRow(), pubRow()].map((r) => parseUnitDirectory(v1([r]))!.rows[0]) })
    expect(unavailable.rows.map((r) => r.id)).toEqual([DEV, ORG, PUB])
    expect(unavailable.stale).toEqual({ devices: true })
  })

  it('merge 1: ok but with a row that did not parse: the last rows not read this time stay, stale; complete ok removes them', () => {
    const prev = mergeDirectory(null, parseUnitDirectory(v1([orgRow(), orgRow({ id: 'org-cccc-3333', name: 'Second' })]))!)
    const broken = parseUnitDirectory(v1([orgRow({ name: 'Team renamed' }), orgRow({ id: 'org-cccc-3333', group: { id: 'org-1', title: 3 } })]))!
    expect(broken.sources.orgs).toBe('ok')
    const m = mergeDirectory(prev, broken)
    expect(m.rows.map((r) => [r.id, r.name])).toEqual([[ORG, 'Team renamed'], ['org-cccc-3333', 'Second']])
    expect(m.stale).toEqual({ orgs: true })
    const whole = mergeDirectory(m, parseUnitDirectory(v1([orgRow()]))!)
    expect(whole.rows.map((r) => r.id)).toEqual([ORG])
    expect(whole.stale).toEqual({})
  })

  it('merge 2: a source unavailable but its row still in the reply: the row is taken, the rest of the cache stays stale', () => {
    const prev = mergeDirectory(null, parseUnitDirectory(v1([orgRow(), orgRow({ id: 'org-cccc-3333', name: 'Second' })]))!)
    const next = parseUnitDirectory(v1([orgRow({ name: 'Team now' })], { sources: { devices: 'ok', orgs: 'unavailable', public: 'ok', personal: 'absent' } }))!
    const m = mergeDirectory(prev, next)
    expect(m.rows.map((r) => [r.id, r.name])).toEqual([[ORG, 'Team now'], ['org-cccc-3333', 'Second']])
    expect(m.stale).toEqual({ orgs: true })
  })

  it('Q: organizations unavailable on the very first read: no organization rows and nothing marked stale', () => {
    const m = mergeDirectory(null, parseUnitDirectory(v1([devRow()], { sources: { devices: 'ok', orgs: 'unavailable', public: 'ok', personal: 'absent' } }))!)
    expect(m.rows.filter((r) => r.kind === 'org-island')).toEqual([])
    expect(m.stale).toEqual({})
    // with organization rows from before: kept and marked stale, read after read
    const kept = mergeDirectory(mergeDirectory(null, first), parseUnitDirectory(v1([devRow()], { sources: { devices: 'ok', orgs: 'unavailable', public: 'ok', personal: 'absent' } }))!)
    expect(kept.rows.map((r) => r.id)).toContain(ORG)
    expect(kept.stale).toEqual({ orgs: true })
  })

  it('fix C: falling back to an older reply keeps the sources it cannot tell (stale) and the last home', () => {
    const withPersonal = parseUnitDirectory(v1([devRow(), orgRow(), pubRow(), { ...pubRow({ id: 'per-dddd-4444', kind: 'personal-island', name: 'Mine' }) }],
      { sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'ok' } }))!
    const prev = mergeDirectory(null, withPersonal)
    const legacy = directoryFromLegacy({ unitsJson: { units: [] } })
    const m = mergeDirectory(prev, legacy, { keepHome: true })
    expect(m.rows.map((r) => r.id).sort()).toEqual([ORG, PUB, 'per-dddd-4444'].sort())
    expect(m.stale).toEqual({ orgs: true, public: true, personal: true })
    expect(m.home).toEqual({ url: 'https://home.example.com/app/' })
    // a v1 read takes its own home, null included
    expect(mergeDirectory(prev, parseUnitDirectory(v1([], { home: { url: null } }))!).home).toBeNull()
  })
})

describe('accountOrigin (1.7 #11)', () => {
  it('a bare origin under the home.url rule; a trailing slash on it is tidied away; anything else is null', () => {
    for (const [raw, out] of [
      ['https://account.example.com', 'https://account.example.com'],
      ['https://account.example.com/', 'https://account.example.com'],
      ['https://account.example.com:8443', 'https://account.example.com:8443'],
      ['http://localhost:3000', 'http://localhost:3000'],
      ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080'],
    ] as const) {
      expect(parseAccountOrigin(raw)).toBe(out)
      expect(parseUnitDirectory(v1([], { accountOrigin: raw }))!.accountOrigin).toBe(out)
    }
    for (const bad of ['https://account.example.com/api', 'https://account.example.com/x/', 'http://account.example.com', 'https://u:p@account.example.com',
      'https://account.example.com/?a=1', 'https://account.example.com#x', '', null, 42, undefined]) {
      expect(parseAccountOrigin(bad)).toBeNull()
    }
    expect(parseUnitDirectory(v1([]))!.accountOrigin).toBeNull()
    expect(directoryFromLegacy({ unitsJson: { units: [] } }).accountOrigin).toBeNull()
  })
  it('merge: this reply\'s value when it is a v1 read; the last one on a fallback; kept in the cache', () => {
    const prev = mergeDirectory(null, parseUnitDirectory(v1([], { accountOrigin: 'https://account.example.com' }))!)
    expect(prev.accountOrigin).toBe('https://account.example.com')
    expect(mergeDirectory(prev, directoryFromLegacy({ unitsJson: { units: [] } }), { keepHome: true }).accountOrigin).toBe('https://account.example.com')
    expect(mergeDirectory(prev, parseUnitDirectory(v1([]))!).accountOrigin).toBeNull()
    const m = new Map<string, string>()
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
    writeDirectoryCache(s, 'acct-1', prev)
    expect(readDirectoryCache(s, 'acct-1')!.accountOrigin).toBe('https://account.example.com')
  })
})

describe('accountHint: the account a member page link continues with (as=)', () => {
  const HINT = 'Ab-_0123456789abcdefgh'
  it('22 URL-safe characters or nothing; links carry it, the path itself unchanged', () => {
    expect(parseAccountHint(HINT)).toBe(HINT)
    for (const bad of ['', 'short', HINT + 'x', 'Ab-_0123456789abcdefg=', 'x"><script>alert(1)</scr', null, 42, undefined]) expect(parseAccountHint(bad)).toBeNull()
    expect(parseUnitDirectory(v1([], { accountHint: HINT }))!.accountHint).toBe(HINT)
    expect(parseUnitDirectory(v1([]))!.accountHint).toBeNull()
    expect(workspaceHref('https://a.example/api/', '/units/u1/open?member=1', HINT)).toBe(`https://a.example/api/units/u1/open?member=1&as=${HINT}`)
    expect(workspaceHref('https://a.example/api', '/units/u1/open?member=1', null)).toBe('https://a.example/api/units/u1/open?member=1')
    expect(workspaceHref('https://a.example/api', '/units/u1/open?member=1', '&evil=1')).toBe('https://a.example/api/units/u1/open?member=1')
  })
  it('merge and cache like accountOrigin: a v1 read takes its own, a fallback keeps the last; kept per account', () => {
    const prev = mergeDirectory(null, parseUnitDirectory(v1([], { accountHint: HINT }))!)
    expect(prev.accountHint).toBe(HINT)
    expect(mergeDirectory(prev, directoryFromLegacy({ unitsJson: { units: [] } }), { keepHome: true }).accountHint).toBe(HINT)
    expect(mergeDirectory(prev, parseUnitDirectory(v1([]))!).accountHint).toBeNull()
    const m = new Map<string, string>()
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
    writeDirectoryCache(s, 'acct-1', prev)
    expect(readDirectoryCache(s, 'acct-1')!.accountHint).toBe(HINT)
    expect(publicOnlyDirectory(prev).accountHint).toBeNull()
  })
})

describe('fix B: home url', () => {
  it('https with any path, root or no trailing slash; http only on localhost; no credentials, query or fragment', () => {
    for (const ok of ['https://home.example.com/', 'https://home.example.com', 'https://home.example.com/app', 'https://home.example.com/app/', 'http://localhost:5173/', 'http://127.0.0.1:8080/app']) {
      expect(validHomeUrl(ok)).toBe(true)
      expect(parseUnitDirectory(v1([], { home: { url: ok } }))!.home).toEqual({ url: ok })
    }
    for (const bad of ['http://home.example.com/', 'https://u:p@home.example.com/', 'https://home.example.com/?a=1', 'https://home.example.com/#x', 'https://home.example.com/?', 'javascript:alert(1)', 'ftp://home.example.com/', '', null, 3]) {
      expect(validHomeUrl(bad)).toBe(false)
      expect(parseUnitDirectory(v1([], { home: { url: bad } }))!.home).toBeNull()
    }
  })
})

describe('fix F: a row that does not parse marks its source incomplete', () => {
  it('a broken organization row: orgs incomplete; a broken row of unknown kind: every source', () => {
    const d = parseUnitDirectory(v1([orgRow({ group: { id: 'org-1', title: 3 } }), pubRow()]))!
    expect(d.rows.map((r) => r.id)).toEqual([PUB])
    expect(d.incomplete).toEqual({ orgs: true })
    expect(parseUnitDirectory(v1([{ kind: 'mystery' }]))!.incomplete).toEqual({ devices: true, orgs: true, public: true, personal: true })
    // a duplicate is not a broken row
    expect(parseUnitDirectory(v1([pubRow(), pubRow()]))!.incomplete).toBeUndefined()
  })
})

describe('fix G: a device row without the device way in is never routable', () => {
  it('online, but its device way in was dropped (no object): not online, no direct address', () => {
    const r = parseUnitDirectory(v1([devRow({ device: undefined })]))!.rows[0]
    expect(r.enter).toEqual([])
    expect(deviceUnitInfo(r)).toMatchObject({ online: false })
    expect(deviceUnitInfo(r).lanUrl).toBeUndefined()
    expect(deviceUnitInfo(r).sleeping).toBeUndefined()
  })
})

describe('fix J: organization row without a role label shows no role', () => {
  it('roleLabel null: an empty label, not the protocol value', () => {
    const s = orgSharedUnit(parseUnitDirectory(v1([orgRow({ roleLabel: null })]))!.rows[0])!
    expect(s.shared.roleLabel).toEqual({ zh: '', en: '' })
  })
})

describe('directory cache', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return {
      getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) },
      get length() { return m.size }, key: (i: number) => [...m.keys()][i] ?? null, map: m,
    }
  }
  it('is keyed by account and cleared for every account', () => {
    const s = mem()
    const dir = mergeDirectory(null, parseUnitDirectory(v1([devRow()]))!)
    writeDirectoryCache(s, 'acct-1', dir)
    expect(readDirectoryCache(s, 'acct-2')).toBeNull()
    expect(readDirectoryCache(s, 'acct-1')!.rows[0].id).toBe(DEV)
    expect(s.map.has(directoryCacheKey('acct-1'))).toBe(true)
    writeDirectoryCache(s, null, dir) // no account: never persisted
    expect([...s.map.keys()]).toEqual([directoryCacheKey('acct-1')])
    s.setItem('other', 'x')
    clearDirectoryCaches(s)
    expect([...s.map.keys()]).toEqual(['other'])
  })
  it('fix I: clearing can keep one account; the shared public key holds public rows only', () => {
    const s = mem()
    const dir = mergeDirectory(null, parseUnitDirectory(v1([devRow(), orgRow(), pubRow()]))!)
    writeDirectoryCache(s, 'acct-1', dir)
    writeDirectoryCache(s, 'acct-2', dir)
    clearDirectoryCaches(s, 'acct-2')
    expect([...s.map.keys()]).toEqual([directoryCacheKey('acct-2')])
    const pub = publicOnlyDirectory(dir)
    expect(pub.rows.map((r) => r.id)).toEqual([PUB])
    expect(pub.sources).toEqual({ devices: 'unavailable', orgs: 'unavailable', public: 'ok', personal: 'unavailable' })
    writeDirectoryCache(s, PUBLIC_CACHE_ID, pub)
    expect(readDirectoryCache(s, PUBLIC_CACHE_ID)!.rows.map((r) => r.id)).toEqual([PUB])
  })
})

describe('lanProbeTargets', () => {
  it('an owned public Unit with a device route is probed for a direct route; visitors and device rows are not', () => {
    const d = parseUnitDirectory(v1([
      devRow(),
      pubRow({ role: 'owner', enter: [{ via: 'device' }, { via: 'entry', url: 'https://a.example.com/web/' }], device: { lanUrl: 'http://10.0.0.9:4000' } }),
      pubRow({ id: 'pub-eeee-9999', device: { lanUrl: 'http://10.0.0.8:4000' } }),
    ]))!
    expect(lanProbeTargets(d.rows)).toEqual([{ id: PUB, lanUrl: 'http://10.0.0.9:4000' }])
  })
})

describe('device kind is kept as sent', () => {
  it('an unfamiliar kind survives parsing and the roster projection, any case; only a non-string or over-long one is dropped', () => {
    const row = (kind: unknown) => ({ id: 'dev-aaaa-1111', kind: 'device', name: 'Box', role: 'owner', status: 'online', enter: [{ via: 'device' }], device: { kind } })
    const d = parseUnitDirectory({ v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows: [row('hosted-unit')] })!
    expect(d.rows[0].device?.kind).toBe('hosted-unit')
    expect(deviceUnitInfo(d.rows[0]).kind).toBe('hosted-unit')
    const parse = (k: unknown) => parseUnitDirectory({ v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows: [row(k)] })!.rows[0]
    expect(parse('SERVER').device?.kind).toBe('SERVER')
    expect(deviceUnitInfo(parse('SERVER')).kind).toBe('SERVER')
    expect(parse('Not A Kind').device?.kind).toBe('Not A Kind')
    for (const k of [3, null, '', 'x'.repeat(33)]) expect(parse(k).device?.kind).toBeUndefined()
  })
})

describe('a reply in the shape the service sends parses whole', () => {
  it('own device, owned public Unit, organization rows (member, owner, frozen), public and unlinked entries: no row dropped', () => {
    const device = { kind: 'desktop', caps: { engine: 'ready' }, capsAt: '2026-12-01T00:00:00.000Z', capsLive: true, lanUrl: 'http://10.0.0.2:4000', alias: null, registeredName: 'Box', lastSeenAt: '2026-12-01T00:00:00.000Z' }
    const group = { id: 'org:42', title: { zh: '团队', en: 'Team' } }
    const member = { zh: '成员', en: 'Member' }
    const owner = { zh: '所有者', en: 'Owner' }
    const rows = [
      { id: 'dev-aaaa-0001', kind: 'device', name: 'Box', icon: null, platform: 'darwin', group: null, role: 'owner', roleLabel: owner, access: 'write', status: 'online', enter: [{ via: 'device' }], device },
      { id: 'pub-bbbb-0002', kind: 'public-island', name: { zh: '公共', en: 'Public' }, place: { zh: '上海', en: 'Shanghai' }, icon: null, platform: null, group: null, role: 'owner', roleLabel: owner, access: 'write', status: 'asleep', enter: [{ via: 'device' }, { via: 'entry', url: 'https://a.example.com/web/' }], device: { ...device, kind: 'server' } },
      { id: 'org-cccc-0003', kind: 'org-island', name: 'Team Unit', icon: null, platform: 'linux', group, role: 'member', roleLabel: member, access: 'write', status: 'online', enter: [{ via: 'workspace', path: '/units/org-cccc-0003/open?member=1' }, { via: 'space', plugin: 'team-plugin' }] },
      { id: 'org-dddd-0004', kind: 'org-island', name: 'Mine', icon: null, platform: 'linux', group, role: 'admin', roleLabel: { zh: '管理员', en: 'Admin' }, access: 'write', status: 'unknown', enter: [{ via: 'device' }, { via: 'frame', webUrl: 'https://u.example.com/api/units/org-dddd-0004/proxy/' }, { via: 'space', plugin: 'team-plugin' }], device: { ...device, kind: 'server' } },
      { id: 'org-eeee-0005', kind: 'org-island', name: 'Frozen', icon: null, platform: null, group, role: 'member', roleLabel: member, access: null, status: 'offline', enter: [{ via: 'space', plugin: 'team-plugin' }], blocked: 'frozen' },
      { id: 'pub-ffff-0006', kind: 'public-island', name: { zh: '另一个', en: 'Other' }, place: null, icon: null, platform: null, group: null, role: 'visitor', roleLabel: { zh: '访客', en: 'Visitor' }, access: 'write', status: 'online', enter: [], blocked: 'blocked' },
      { id: 'entry:site-2', kind: 'public-island', name: { zh: '入口', en: 'Entry' }, place: null, icon: null, platform: null, group: null, role: 'visitor', roleLabel: { zh: '访客', en: 'Visitor' }, access: 'write', status: 'unknown', enter: [{ via: 'entry', url: 'https://b.example.com/web/' }] },
    ]
    const d = parseUnitDirectory({ v: 1, home: { url: null }, accountOrigin: 'https://account.example.com', sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows })!
    expect(d.accountOrigin).toBe('https://account.example.com')
    expect(d.rows.map((r) => r.id)).toEqual(rows.map((r) => r.id))
    expect(d.rows.map((r) => r.enter.map((e) => e.via))).toEqual(rows.map((r) => r.enter.map((e) => e.via)))
    expect(d.incomplete).toBeUndefined()
    // the member-page view of the same reply: no device rows, objects or ways in, devices absent
    const view = (rows as Array<{ id: string; kind: string; enter: Array<{ via: string }>; device?: unknown }>)
      .filter((r) => r.kind !== 'device').map(({ device: _d, ...r }) => ({ ...r, enter: r.enter.filter((e) => e.via !== 'device') }))
    const m = parseUnitDirectory({ v: 1, home: { url: 'https://home.example.com/' }, sources: { devices: 'absent', orgs: 'ok', public: 'ok', personal: 'absent' }, rows: view })!
    expect(m.rows.map((r) => r.id)).toEqual(view.map((r) => r.id))
    expect(m.incomplete).toBeUndefined()
    expect(m.home).toEqual({ url: 'https://home.example.com/' })
  })
})
