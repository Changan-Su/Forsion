import { describe, expect, it } from 'vitest'
import { lanProbeMatches, localPanelGroup, pickUnitRoute, readRememberedVia, rememberVia, remoteUnitId, unitPanelModel, unitWindowRosterState } from './unitPanelModel'
import type { UnitInfo } from '../types'
import { orgSharedUnit, parseUnitDirectory } from '../../../shared/unitDirectory'
import type { LocalUnitRow, LocalUnitsSnapshot } from '../../../shared/localUnits'

const u = (id: string, online: boolean, extra: Partial<UnitInfo> = {}): UnitInfo =>
  ({ id, name: id, platform: 'darwin', icon: null, online, lanUrl: null, ...extra })

describe('pickUnitRoute', () => {
  const lanUnit = (online: boolean) => u('a', online, { lanUrl: 'http://10.0.0.2:8791' })
  const env = (lanOk: boolean, remembered: 'lan' | 'p2p' | 'tunnel' | null = null, p2p = true) => ({ lanOk, p2p, remembered })

  it('never chosen: relay while online, even when LAN and P2P are available', () => {
    expect(pickUnitRoute(lanUnit(true), env(true))).toEqual({ via: 'tunnel' })
    expect(pickUnitRoute(u('a', true), env(false))).toEqual({ via: 'tunnel' })
  })
  it('exception: cloud offline but LAN reachable → direct, not offline', () => {
    expect(pickUnitRoute(lanUnit(false), env(true))).toEqual({ via: 'lan' })
  })
  it('both unreachable → offline (null); a probe without a lanUrl does not count', () => {
    expect(pickUnitRoute(lanUnit(false), env(false))).toBeNull()
    expect(pickUnitRoute(u('a', false), env(true))).toBeNull()
  })
  it('remembered direct: used while the probe answers', () => {
    expect(pickUnitRoute(lanUnit(true), env(true, 'lan'))).toEqual({ via: 'lan' })
    expect(pickUnitRoute(lanUnit(false), env(true, 'lan'))).toEqual({ via: 'lan' })
  })
  it('remembered direct but the probe fails: relay and say so; offline when the relay is down too', () => {
    expect(pickUnitRoute(lanUnit(true), env(false, 'lan'))).toEqual({ via: 'tunnel', downgraded: true })
    expect(pickUnitRoute(lanUnit(false), env(false, 'lan'))).toBeNull()
  })
  it('remembered P2P: needs the cloud and a P2P bridge, else relay / direct exception', () => {
    expect(pickUnitRoute(u('a', true), env(false, 'p2p'))).toEqual({ via: 'p2p' })
    expect(pickUnitRoute(u('a', true), env(false, 'p2p', false))).toEqual({ via: 'tunnel' })
    expect(pickUnitRoute(lanUnit(false), env(true, 'p2p'))).toEqual({ via: 'lan' })
  })
  it('remembered relay behaves like never chosen', () => {
    expect(pickUnitRoute(lanUnit(true), env(true, 'tunnel'))).toEqual({ via: 'tunnel' })
    expect(pickUnitRoute(lanUnit(false), env(true, 'tunnel'))).toEqual({ via: 'lan' })
  })
})

describe('remembered via storage', () => {
  const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }
  it('round-trips the three vias, keyed by device id', () => {
    const s = mem()
    for (const v of ['lan', 'p2p', 'tunnel'] as const) { rememberVia('u1', v, s); expect(readRememberedVia('u1', s)).toBe(v) }
    expect(readRememberedVia('u2', s)).toBeNull()
  })
  it('unknown values and throwing storage read as never chosen, and nothing is written back', () => {
    const s = mem()
    s.m.set('forsion_unit_via:u1', 'wifi')
    expect(readRememberedVia('u1', s)).toBeNull()
    expect(s.m.get('forsion_unit_via:u1')).toBe('wifi')
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') } }
    expect(readRememberedVia('u1', broken)).toBeNull()
    expect(() => rememberVia('u1', 'lan', broken)).not.toThrow()
    expect(readRememberedVia('u1', null)).toBeNull()
  })
  it('refuses unknown vias', () => {
    const s = mem()
    rememberVia('u1', 'wifi' as never, s)
    expect(s.m.size).toBe(0)
  })
})

describe('remoteUnitId', () => {
  it('reads the device id from any via, and never from addr: keys', () => {
    expect(remoteUnitId('u-1:tunnel')).toBe('u-1')
    expect(remoteUnitId('u-1:lan')).toBe('u-1')
    expect(remoteUnitId('addr:http://10.0.0.2:8791/')).toBeNull()
    expect(remoteUnitId(null)).toBeNull()
  })
})

describe('unitPanelModel', () => {
  const units = [u('mba', true), u('pc', false), u('host', true), u('phone', true, { kind: 'phone' }), u('mini', false, { lanUrl: 'http://10.0.0.3:8791' })]
  const base = { units, hostUnitId: 'host', lanOk: { mini: true }, p2p: true, remote: { active: false, key: null } }

  it('drops this computer and phones; reachable rows outside (LAN-only counts), offline folded, roster order kept', () => {
    const m = unitPanelModel(base)
    expect(m.localCurrent).toBe(true)
    expect(m.rows.map((r) => [r.key, r.kind === 'unit' && r.via])).toEqual([['mba', 'tunnel'], ['mini', 'lan']])
    expect(m.offline.map((r) => r.key)).toEqual(['pc'])
  })

  it('applies remembered vias and marks a downgrade', () => {
    const m = unitPanelModel({ ...base, units: [u('mba', true, { lanUrl: 'http://10.0.0.5:8791' })], lanOk: {}, remembered: () => 'lan' })
    expect(m.rows[0]).toMatchObject({ via: 'tunnel', downgraded: true })
  })

  it('the device being viewed is checked and never folded, even when it went offline', () => {
    const m = unitPanelModel({ ...base, remote: { active: true, key: 'pc:tunnel' } })
    expect(m.localCurrent).toBe(false)
    expect(m.rows.map((r) => [r.key, r.current])).toEqual([['mba', false], ['pc', true], ['mini', false]])
    expect(m.offline.map((r) => r.key)).toEqual([])
  })

  it('a device opened over another via (settings page LAN row) still counts as current', () => {
    const m = unitPanelModel({ ...base, remote: { active: true, key: 'mba:lan' } })
    expect(m.rows.find((r) => r.key === 'mba')?.current).toBe(true)
  })

  it('a hidden surface (back on this computer) checks this computer again', () => {
    const m = unitPanelModel({ ...base, remote: { active: false, key: 'mba:tunnel' } })
    expect(m.localCurrent).toBe(true)
    expect(m.rows.every((r) => !r.current)).toBe(true)
  })

  it('a typed-in address target shows as its own current row only while viewed', () => {
    const viewing = unitPanelModel({ ...base, remote: { active: true, key: 'addr:http://10.0.0.9:8791/', name: '10.0.0.9:8791' } })
    expect(viewing.rows.at(-1)).toEqual({ kind: 'addr', key: 'addr:http://10.0.0.9:8791/', name: '10.0.0.9:8791', current: true })
    expect(unitPanelModel({ ...base, remote: { active: false, key: 'addr:http://10.0.0.9:8791/' } }).rows.some((r) => r.kind === 'addr')).toBe(false)
  })

  it('no roster (signed out / not loaded) → no device rows at all', () => {
    expect(unitPanelModel({ ...base, units: null })).toMatchObject({ rows: [], offline: [] })
    expect(unitPanelModel({ ...base, units: undefined })).toMatchObject({ rows: [], offline: [] })
  })
})

describe('lanProbeMatches (who answered on the direct address)', () => {
  const meta = (extra: Record<string, unknown> = {}) => ({ instanceId: 'inst', name: 'MacBook-Pro.local', ...extra })

  it('no answer → not reachable', () => {
    expect(lanProbeMatches(null, 'a')).toBe(false)
    expect(lanProbeMatches(undefined, 'a')).toBe(false)
  })
  it('the responder reports a roster id → only the row with that id counts', () => {
    expect(lanProbeMatches(meta({ unitId: 'a' }), 'a')).toBe(true)
    expect(lanProbeMatches(meta({ unitId: 'a' }), 'old-1')).toBe(false)
  })
  it('the responder is this computer itself and reports no id → no row counts; a reported id still decides', () => {
    expect(lanProbeMatches(meta({ self: true }), 'old-1')).toBe(false)
    expect(lanProbeMatches(meta({ self: true, unitId: 'a' }), 'old-1')).toBe(false)
    expect(lanProbeMatches(meta({ self: true, unitId: 'a' }), 'a')).toBe(true)
  })
  it('an older Forsion that does not report a roster id → unknown: reachable as before', () => {
    expect(lanProbeMatches(meta(), 'a')).toBe(true)
    expect(lanProbeMatches(meta({ unitId: null }), 'a')).toBe(true)
    expect(lanProbeMatches(meta({ unitId: '' }), 'a')).toBe(true)
  })
})

describe('the same computer registered several times (old rows share one direct address)', () => {
  const lan = 'http://192.168.1.8:8792'
  const roster = ['old-1', 'old-2', 'live', 'old-3'].map((id) => u(id, false, { name: 'MacBook-Pro.local', lanUrl: lan }))
  const panel = (answer: Parameters<typeof lanProbeMatches>[0]) => {
    const lanOk = Object.fromEntries(roster.map((r) => [r.id, lanProbeMatches(answer, r.id)]))
    return unitPanelModel({ units: roster, hostUnitId: 'me', lanOk, p2p: false, remote: { active: false, key: null } })
  }

  it('only the row the responder vouches for is direct; the old rows fold into offline', () => {
    const m = panel({ instanceId: 'inst', name: 'MacBook-Pro.local', unitId: 'live' })
    expect(m.rows.map((r) => [r.key, r.kind === 'unit' && r.via])).toEqual([['live', 'lan']])
    expect(m.offline.map((r) => r.key)).toEqual(['old-1', 'old-2', 'old-3'])
  })
  it('when the responder is this computer itself, every row folds into offline', () => {
    const m = panel({ instanceId: 'inst', name: 'MacBook-Pro.local', unitId: 'me', self: true })
    expect(m.rows).toEqual([])
    expect(m.offline).toHaveLength(4)
  })
  it('when the responder reports this computer\'s roster id, none of the other rows counts', () => {
    const m = panel({ instanceId: 'inst', name: 'MacBook-Pro.local', unitId: 'me' })
    expect(m.rows).toEqual([])
    expect(m.offline).toHaveLength(4)
  })
})

describe('local Units: the "This computer" group (localPanelGroup / unitPanelModel.local)', () => {
  const row = (id: string, state: LocalUnitRow['state'], current = false): LocalUnitRow =>
    ({ id, name: id, icon: '', path: `/home/x/Forsion Units/${id}`, displayPath: `~/Forsion Units/${id}`, state, current })
  const snap = (over: Partial<LocalUnitsSnapshot> = {}): LocalUnitsSnapshot => ({
    self: { kind: 'default' },
    units: [row('lab', 'running'), row('demo', 'stopped'), row('old', 'missing'), row('copy', 'mismatch')],
    registry: 'ok', defaultParent: '/home/x/Forsion Units', defaultParentDisplay: '~/Forsion Units', ...over,
  })
  const base = { units: [], hostUnitId: null, lanOk: {}, p2p: false, remote: { active: false, key: null } }

  it('default Unit: every folder row in registry order, none checked; running / stopped usable, missing / mismatch not', () => {
    const g = localPanelGroup(snap(), false, false)
    expect(g.inFolder).toBe(false)
    expect(g.unreadable).toBe(false)
    expect(g.rows.map((r) => [r.unit.id, r.usable, r.checked, r.self])).toEqual([
      ['lab', true, false, false], ['demo', true, false, false], ['old', false, false, false], ['copy', false, false, false],
    ])
    expect(unitPanelModel({ ...base, local: { snapshot: snap() } }).localCurrent).toBe(true)
  })

  it('inside a folder Unit: its own row is checked, "This computer" is not; viewing a remote unchecks both', () => {
    const s = snap({ self: { kind: 'folder', id: 'lab', name: 'lab', icon: '', path: '/home/x/Forsion Units/lab', displayPath: '~/Forsion Units/lab' }, units: [row('lab', 'running', true), row('demo', 'stopped')] })
    const m = unitPanelModel({ ...base, local: { snapshot: s } })
    expect(m.localCurrent).toBe(false)
    expect(m.local.inFolder).toBe(true)
    expect(m.local.rows.map((r) => [r.unit.id, r.self, r.checked])).toEqual([['lab', true, true], ['demo', false, false]])
    const viewing = unitPanelModel({ ...base, local: { snapshot: s }, remote: { active: true, key: 'mba:tunnel' } })
    expect(viewing.localCurrent).toBe(false)
    expect(viewing.local.rows[0]).toMatchObject({ self: true, checked: false })
  })

  it('registry unreadable is not an empty registry: no rows from it, but the folder Unit still shows itself', () => {
    const g = localPanelGroup(snap({ registry: 'unreadable', units: [] }), false, false)
    expect(g).toMatchObject({ unreadable: true, rows: [] })
    const self = { kind: 'folder' as const, id: 'lab', name: 'Lab', icon: '🧪', path: '/p/lab', displayPath: '~/p/lab' }
    const inFolder = localPanelGroup(snap({ registry: 'unreadable', units: [], self }), false, false)
    expect(inFolder.unreadable).toBe(true)
    expect(inFolder.rows.map((r) => [r.unit.id, r.unit.name, r.self, r.checked, r.usable])).toEqual([['lab', 'Lab', true, true, true]])
  })

  it('a failed list() reads as unreadable (even before any snapshot), keeping the last known self', () => {
    expect(localPanelGroup(null, true, false)).toEqual({ inFolder: false, rows: [], orgs: [], unreadable: true })
    const self = { kind: 'folder' as const, id: 'lab', name: 'Lab', icon: '', path: '/p/lab', displayPath: '~/p/lab' }
    const g = localPanelGroup(snap({ self }), true, false)
    expect(g.unreadable).toBe(true)
    expect(g.rows.map((r) => r.unit.id)).toEqual(['lab'])
  })

  it('its own row reported missing / mismatch stays unusable: self only decides the check mark and that it cannot be removed', () => {
    const self = { kind: 'folder' as const, id: 'lab', name: 'Lab', icon: '', path: '/p/lab', displayPath: '~/p/lab' }
    for (const state of ['missing', 'mismatch'] as const) {
      const g = localPanelGroup(snap({ self, units: [row('lab', state, true), row('demo', 'stopped')] }), false, false)
      expect(g.rows.map((r) => [r.unit.id, r.self, r.checked, r.usable])).toEqual([['lab', true, true, false], ['demo', false, false, true]])
    }
  })

  it('registry ok but without a row for itself: the folder Unit adds its own row first', () => {
    const self = { kind: 'folder' as const, id: 'me', name: 'Me', icon: '', path: '/p/me', displayPath: '~/p/me' }
    const g = localPanelGroup(snap({ self, units: [row('demo', 'stopped')] }), false, false)
    expect(g.rows.map((r) => [r.unit.id, r.self])).toEqual([['me', true], ['demo', false]])
  })

  it('no local Units on this host (no snapshot, no failure) → empty group, "This computer" behaves as before', () => {
    const m = unitPanelModel(base)
    expect(m.local).toEqual({ inFolder: false, rows: [], orgs: [], unreadable: false })
    expect(m.localCurrent).toBe(true)
  })
})

describe('unitWindowRosterState (Unit window)', () => {
  const den = u('den-12345', true)
  it('found / missing from a real roster', () => {
    expect(unitWindowRosterState({ status: 200, json: { units: [den] } }, 'den-12345')).toEqual({ state: 'found', unit: den, units: [den] })
    expect(unitWindowRosterState({ status: 200, json: { units: [den] } }, 'gone-12345')).toEqual({ state: 'missing' })
    expect(unitWindowRosterState({ status: 200, json: { units: [] } }, 'den-12345')).toEqual({ state: 'missing' })
  })
  it('signed out is its own state', () => {
    expect(unitWindowRosterState({ status: 401, json: null }, 'den-12345')).toEqual({ state: 'signedOut' })
  })
  it('a failed read is "unknown", never "missing"', () => {
    expect(unitWindowRosterState({ status: 502, json: null }, 'den-12345')).toEqual({ state: 'unknown' })
    expect(unitWindowRosterState({ status: 200, json: null }, 'den-12345')).toEqual({ state: 'unknown' })
    expect(unitWindowRosterState({ status: 200, json: {} }, 'den-12345')).toEqual({ state: 'unknown' })
  })
  it('no roster bridge is not "missing" either', () => {
    expect(unitWindowRosterState(undefined, 'den-12345')).toEqual({ state: 'noBridge' })
  })
  it('a remembered P2P route goes over the relay in the Unit window (no hole punching there)', () => {
    expect(pickUnitRoute(den, { lanOk: false, p2p: false, remembered: 'p2p' })).toEqual({ via: 'tunnel' })
  })
})

describe('unitPanelModel, public Units from the unit directory', () => {
  const dir = parseUnitDirectory({ v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows: [
    { id: 'pub-aaaa-0001', kind: 'public-island', name: 'Public A', role: 'visitor', status: 'asleep', enter: [{ via: 'entry', url: 'https://a.example.com/web/' }], place: { zh: '上海', en: 'Shanghai' } },
    { id: 'own-bbbb-0002', kind: 'public-island', name: 'Mine', role: 'owner', status: 'online', enter: [{ via: 'device' }, { via: 'entry', url: 'https://b.example.com/web/' }], device: { lanUrl: null } },
    { id: 'org-cccc-0003', kind: 'org-island', name: 'Frozen', role: 'member', roleLabel: { zh: '成员', en: 'Member' }, group: { id: 'g1', title: { zh: '组织', en: 'Org' } },
      access: null, status: 'unknown', enter: [{ via: 'space', plugin: 'forsion-business' }], blocked: 'frozen' },
  ] })!
  const base = { units: [], hostUnitId: null, lanOk: {}, p2p: false, remote: { active: false, key: null } }
  it('owned public Unit goes through the device route; others open their entry; asleep rows stay clickable', () => {
    const m = unitPanelModel({ ...base, publicRows: dir.rows.filter((r) => r.kind === 'public-island'), stale: { public: true }, lang: 'en' })
    expect(m.public.map((r) => [r.row.id, r.action?.kind, r.place, r.sleeping])).toEqual([
      ['pub-aaaa-0001', 'entry', 'Shanghai', true],
      ['own-bbbb-0002', 'device', '', false],
    ])
    expect(m.stale).toEqual({ public: true })
  })
  it('revision 5: an organization row registered to this account goes through the device route first, in its group', () => {
    const r = parseUnitDirectory({ v: 1, rows: [{ id: 'org-dddd-0004', kind: 'org-island', name: 'Team box', role: 'admin', roleLabel: { zh: '管理员', en: 'Admin' },
      group: { id: 'g1', title: { zh: '组织', en: 'Org' } }, access: 'write', status: 'online',
      enter: [{ via: 'device' }, { via: 'space', plugin: 'forsion-business' }], device: { kind: 'server' } }] })!.rows[0]
    const m = unitPanelModel({ ...base, shared: [orgSharedUnit(r)!], pluginSpace: () => 'space-1' })
    expect(m.shared[0].title).toBe('组织')
    expect(m.shared[0].rows[0].action).toMatchObject({ kind: 'device', via: 'tunnel' })
    // viewing it through the device route marks it current
    const v = unitPanelModel({ ...base, shared: [orgSharedUnit(r)!], remote: { active: true, key: 'org-dddd-0004:tunnel' } })
    expect(v.shared[0].rows[0].current).toBe(true)
  })
  it('fix J: an organization row with no role label shows no role (not the protocol value)', () => {
    const r = parseUnitDirectory({ v: 1, rows: [{ id: 'org-eeee-0005', kind: 'org-island', name: 'Team', role: 'admin', roleLabel: null,
      group: { id: 'g1', title: { zh: '组织', en: 'Org' } }, access: 'write', status: 'online', enter: [{ via: 'frame', webUrl: 'https://x.example.com/web/' }] }] })!.rows[0]
    expect(unitPanelModel({ ...base, shared: [orgSharedUnit(r)!], lang: 'zh' }).shared[0].rows[0].role).toBe('')
  })
  it('a frozen organization row keeps its space way in when the plugin is there, with the reason', () => {
    const shared = [orgSharedUnit(dir.rows[2])!]
    const on = unitPanelModel({ ...base, shared, pluginSpace: () => 'space-1' }).shared[0].rows[0]
    expect(on).toMatchObject({ action: { kind: 'space', spaceId: 'space-1' }, blocked: 'frozen', statusUnknown: true })
    const off = unitPanelModel({ ...base, shared, pluginSpace: () => null }).shared[0].rows[0]
    expect(off.action).toBeNull()
  })
})
