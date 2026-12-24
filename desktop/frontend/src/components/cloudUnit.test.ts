// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectoryRow } from '../../../shared/unitDirectory'
import { CLOUD_UNIT_DEADLINE_MS, CLOUD_UNIT_POLL_MS, cloudUnitFailText, parseCloudUnitStatus, useCloudUnit } from './cloudUnit'
import { cloudUnitPanelRow } from './unitPanelModel'
import { onCloudUnitRoster, useUnitRoster } from './unitRoster'

const ID = 'cccccccc-0000-4000-8000-000000000003'
const WEB = `https://${ID}.unit.example.com/api/units/${ID}/proxy/web/`
const row = (over: Partial<DirectoryRow> = {}): DirectoryRow => ({
  id: ID, kind: 'personal-island', name: 'Island', icon: null, platform: null, group: null, role: 'owner', roleLabel: null, access: 'write',
  status: 'online', enter: [{ via: 'frame', webUrl: WEB }], ...over,
})
const status = (state: string, error: string | null = null) => ({ eligible: true, island: { unitId: null, state, error } })

describe('cloudUnitPanelRow', () => {
  const base = { row: null, offered: true, status: null, phase: null, controls: true, viewingKey: null }
  it('nothing until the service says this account may have one and has not opened it', () => {
    expect(cloudUnitPanelRow(base)).toBeNull() // not read yet
    expect(cloudUnitPanelRow({ ...base, offered: false, status: { eligible: true, state: 'none', error: null } })).toBeNull()
    expect(cloudUnitPanelRow({ ...base, status: { eligible: false, state: 'none', error: null } })).toBeNull()
    expect(cloudUnitPanelRow({ ...base, controls: false, status: { eligible: true, state: 'none', error: null } })).toBeNull()
    expect(cloudUnitPanelRow({ ...base, status: { eligible: true, state: 'none', error: null } })?.action).toBe('open')
  })
  it('being set up (here or on another device): busy, not clickable', () => {
    expect(cloudUnitPanelRow({ ...base, status: { eligible: true, state: 'opening', error: null } })).toMatchObject({ action: null, phase: 'opening' })
    expect(cloudUnitPanelRow({ ...base, phase: 'opening' })).toMatchObject({ action: null, phase: 'opening' })
  })
  it('online, asleep and unreachable can all be entered; paused can only be resumed; turned off can do nothing', () => {
    for (const s of ['online', 'asleep', 'offline'] as const) expect(cloudUnitPanelRow({ ...base, row: row({ status: s }) })).toMatchObject({ action: 'enter', webUrl: WEB, state: s, canPause: true })
    expect(cloudUnitPanelRow({ ...base, row: row({ paused: true, enter: [] }) })).toMatchObject({ action: 'resume', state: 'paused', canPause: false })
    expect(cloudUnitPanelRow({ ...base, row: row({ blocked: 'not-enabled', enter: [] }) })).toMatchObject({ action: null, state: 'closed', canPause: false })
    expect(cloudUnitPanelRow({ ...base, row: row({ blocked: 'not-enabled', paused: true, enter: [] }) })).toMatchObject({ action: null, state: 'closed' })
  })
  it('current only for this very target', () => {
    expect(cloudUnitPanelRow({ ...base, row: row(), viewingKey: `${ID}:cloud` })?.current).toBe(true)
    expect(cloudUnitPanelRow({ ...base, row: row(), viewingKey: `${ID}:shared` })?.current).toBe(false)
  })
})

describe('useCloudUnit', () => {
  let replies: Array<{ status: number; json?: unknown }>
  const cloudFetch = vi.fn(async (_: { path: string; method?: string }) => replies.shift() ?? { status: 0 })
  const paths = () => cloudFetch.mock.calls.map(([c]) => `${c.method} ${c.path}`)
  beforeEach(() => { vi.useFakeTimers(); replies = []; cloudFetch.mockClear(); window.tangu = { cloudFetch } as never; useCloudUnit.getState().clear() })
  afterEach(() => { vi.useRealTimers(); delete (window as { tangu?: unknown }).tangu })

  it('waits through 202, a dropped read and an unreadable state until it runs', async () => {
    replies = [{ status: 202, json: status('opening') }, { status: 0 }, { status: 503, json: { code: 'PERSONAL_ISLAND_UNAVAILABLE' } }, { status: 200, json: status('running') }]
    const done = useCloudUnit.getState().start('opening')
    expect(useCloudUnit.getState().phase).toBe('opening')
    expect(await useCloudUnit.getState().start('opening')).toBeNull() // a second click while busy does nothing
    await vi.advanceTimersByTimeAsync(CLOUD_UNIT_POLL_MS * 3)
    expect(await done).toEqual({ ok: true })
    expect(paths()).toEqual(['POST /islands/personal/open', 'GET /islands/personal', 'GET /islands/personal', 'GET /islands/personal'])
    expect(useCloudUnit.getState().phase).toBeNull()
  })
  it('says why: refused at once, failed later, or never finished', async () => {
    replies = [{ status: 503, json: { code: 'PERSONAL_ISLAND_FULL', ...status('none', 'full') } }]
    expect(await useCloudUnit.getState().start('opening')).toEqual({ ok: false, reason: 'full' })
    replies = [{ status: 202, json: status('opening') }, { status: 200, json: status('none', 'manager_error') }]
    let done = useCloudUnit.getState().start('opening')
    await vi.advanceTimersByTimeAsync(CLOUD_UNIT_POLL_MS)
    expect(await done).toEqual({ ok: false, reason: 'manager_error' })
    replies = []
    done = useCloudUnit.getState().start('resuming')
    await vi.advanceTimersByTimeAsync(CLOUD_UNIT_DEADLINE_MS + CLOUD_UNIT_POLL_MS)
    expect(await done).toEqual({ ok: false, reason: 'slow' })
    for (const r of ['full', 'manager_error', 'slow']) expect(cloudUnitFailText(r)).not.toMatch(/unit\.cloud|manager/)
  })
  it('account switch while waiting: the late answer is dropped', async () => {
    replies = [{ status: 202, json: status('opening') }, { status: 200, json: status('running') }]
    const done = useCloudUnit.getState().start('opening')
    await vi.advanceTimersByTimeAsync(0)
    useCloudUnit.getState().clear()
    await vi.advanceTimersByTimeAsync(CLOUD_UNIT_POLL_MS)
    expect(await done).toBeNull()
    expect(useCloudUnit.getState()).toMatchObject({ status: null, phase: null })
  })
  it('a slow read that started before an action does not overwrite what the action found', async () => {
    let late: (v: { status: number; json: unknown }) => void = () => {}
    cloudFetch.mockImplementationOnce(() => new Promise((r) => { late = r }))
    const read = useCloudUnit.getState().refresh()
    replies = [{ status: 200, json: status('running') }]
    expect(await useCloudUnit.getState().start('opening')).toEqual({ ok: true })
    late({ status: 200, json: { eligible: true, island: null } })
    await read
    expect(useCloudUnit.getState().status?.state).toBe('running')
  })
  it('paused only when the reply says paused', async () => {
    replies = [{ status: 200, json: status('paused') }, { status: 200, json: null }, { status: 200, json: status('running') }, { status: 0 }]
    expect(await useCloudUnit.getState().pause()).toEqual({ ok: true })
    for (let i = 0; i < 3; i++) expect(await useCloudUnit.getState().pause()).toEqual({ ok: false, reason: 'other' })
  })
  it('a reply of another shape is unknown, not "not opened"', () => {
    for (const j of [null, {}, { eligible: true }, { eligible: true, island: { state: 'new-state' } }]) expect(parseCloudUnitStatus(j)).toBeNull()
    expect(parseCloudUnitStatus({ eligible: true, island: null })).toEqual({ eligible: true, state: 'none', error: null })
  })
})

describe('roster', () => {
  const seen = vi.fn()
  let personal = 'ok'
  let rows: DirectoryRow[] = []
  let code = 200
  const cloudFetch = vi.fn(async () => ({ status: 200, json: { eligible: true, island: null } }))
  beforeEach(() => {
    personal = 'ok'; rows = [row()]; code = 200; seen.mockClear(); cloudFetch.mockClear(); useUnitRoster.getState().clear(); onCloudUnitRoster(seen)
    window.tangu = { cloudFetch, unitsDirectory: async () => ({ status: code, json: { v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal }, rows } }) } as never
  })
  afterEach(() => { onCloudUnitRoster(null); delete (window as { tangu?: unknown }).tangu })

  it('keeps the row and says it is gone only when the service said so', async () => {
    await useUnitRoster.getState().refresh()
    expect(useUnitRoster.getState().cloudRow?.id).toBe(ID)
    expect(seen).toHaveBeenLastCalledWith(ID, true)
    seen.mockClear()
    personal = 'unavailable'; rows = []
    await useUnitRoster.getState().refresh()
    code = 500
    await useUnitRoster.getState().refresh()
    expect(useUnitRoster.getState().cloudRow?.id).toBe(ID)
    expect(seen).not.toHaveBeenCalled()
    code = 200; personal = 'ok'; rows = [row({ paused: true, enter: [] })]
    await useUnitRoster.getState().refresh()
    expect(seen).toHaveBeenLastCalledWith(ID, false)
    expect(useUnitRoster.getState().cloudRow?.paused).toBe(true)
    expect(cloudFetch).not.toHaveBeenCalled()
  })
  it('asks whether it can be opened only when the account may have one and has none; an older service is never asked', async () => {
    rows = []
    await useUnitRoster.getState().refresh()
    expect(cloudFetch).toHaveBeenCalledTimes(1)
    cloudFetch.mockClear(); personal = 'absent'
    await useUnitRoster.getState().refresh()
    code = 404
    await useUnitRoster.getState().refresh()
    expect(cloudFetch).not.toHaveBeenCalled()
  })
})
