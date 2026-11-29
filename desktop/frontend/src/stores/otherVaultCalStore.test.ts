// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isHidden, useCalendarConfig } from '../amadeus/store/calendarConfigStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { useMirrorRetirement } from '../sync/v2/mirrorRetirement'
import { otherSideKey, otherVaultDbsNow, useOtherSideCal, watchOtherSideCal } from './otherVaultCalStore'

vi.mock('../sync/vaultSyncStore', async (load) => ({
  ...await load<typeof import('../sync/vaultSyncStore')>(), ensureVaultSyncSubscribed: vi.fn(),
}))

beforeEach(() => {
  localStorage.clear()
  useCalendarConfig.setState({ byVault: {} })
  usePageStore.setState({ vaultRoot: '/Notes', vaultSurface: undefined, vaultSide: 'local', onlineVault: null })
  useMirrorRetirement.setState((s) => ({ done: undefined, failed: false, accountId: null, transitioning: false, accountEpoch: s.accountEpoch + 1 }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('D6 keeps replies from the parked mirror out of the active online library', async () => {
  let finish!: (result: unknown) => void
  const cal = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('amadeusSync', { otherSideCalDbs: cal })
  usePageStore.setState({ vaultRoot: '/Notes' })
  const loading = useOtherSideCal.getState().refresh()
  usePageStore.setState({ vaultRoot: 'cloud://notes', vaultSurface: 'online' })
  await useOtherSideCal.getState().refresh()
  expect(cal).toHaveBeenCalledOnce()
  finish({ root: '/mirror', vaultName: 'Notes', dbs: [] })
  await loading
  expect(useOtherSideCal.getState()).toMatchObject({ loadedFor: otherSideKey(), dbs: [] })
})

const getSource = (name: string) => JSON.stringify({
  version: 1,
  name,
  columns: [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'c2', name: 'Date', type: 'date' }],
  rows: [{ id: 'r1', cells: { c1: 'Review', c2: '2026-11-29' } }],
})
const relayFixture = () => {
  let version = 1
  let readError = false
  let accountGeneration = 'generation-a'
  const file = (path = 'Calendar.db') => ({ path, seq: version, hash: 'hash-' + version })
  const relay = vi.fn(async (channel: string, method: string, path: string, init: { query?: { path?: string }; accountGeneration?: string }) => {
    expect(channel).toBe('cloudvault:fetch')
    expect(method).toBe('GET')
    if (path !== '/amadeus/libraries') expect(init.accountGeneration).toBe(accountGeneration)
    const ok = (json: unknown) => ({ status: 200, json, accountGeneration })
    if (path === '/amadeus/libraries') return ok({ libraries: [
      { id: 'notes', vaultId: 'notes', kind: 'default', prefix: 'Amadeus/' },
      { id: 'notes:Amadeus/Work/', vaultId: 'notes', kind: 'legacy', prefix: 'Amadeus/Work/' },
    ] })
    if (path === '/amadeus/vaults/notes/tree') return ok({ entries: [
      file(), file('Work/Calendar.db'), file('.hidden/Calendar.db'), file('Readme.md'),
    ] })
    if (readError) return { status: 503, accountGeneration }
    expect(path).toBe('/amadeus/vaults/notes/file')
    expect(init.query?.path).toBe('Calendar.db')
    return ok({ ...file(), content: getSource('Calendar ' + version) })
  })
  const otherSideCalDbs = vi.fn(async () => ({
    root: '/mirror', vaultName: 'Mirror', dbs: [{ rel: 'Calendar.db', source: getSource('Mirror calendar') }],
  }))
  vi.stubGlobal('tangu', { cloudInvoke: relay, onCloudVaultEvent: () => () => {} })
  vi.stubGlobal('amadeusSync', { otherSideCalDbs })
  return {
    relay, otherSideCalDbs,
    files: () => relay.mock.calls.filter(([, , path]) => path.endsWith('/file')),
    update: () => { ++version },
    goOffline: () => { readError = true },
    switchAccount: () => { accountGeneration = 'generation-b' },
  }
}
const refresh = () => useOtherSideCal.getState().refresh()

it('B18 reads only Cloud notes databases after retirement and reuses a verified file until it changes', async () => {
  const fixture = relayFixture()
  useMirrorRetirement.setState({ done: true })
  await refresh()
  expect(fixture.otherSideCalDbs).not.toHaveBeenCalled()
  expect(fixture.files()).toHaveLength(1)
  expect(otherVaultDbsNow()).toEqual([expect.objectContaining({
    path: 'otherside:cloud://notes/Calendar.db', name: 'Calendar 1', readonly: true, vaultLabel: '云端笔记',
  })])
  await refresh()
  expect(fixture.files()).toHaveLength(1)
  fixture.update()
  await refresh()
  expect(fixture.files()).toHaveLength(2)
  expect(otherVaultDbsNow()[0]?.name).toBe('Calendar 2')
  fixture.update()
  fixture.goOffline()
  await refresh()
  expect(otherVaultDbsNow()[0]?.name).toBe('Calendar 2')
  expect(fixture.otherSideCalDbs).not.toHaveBeenCalled()
})

it('B18 keeps using the legacy calendar source before retirement or in compatibility mode', async () => {
  const fixture = relayFixture()
  useMirrorRetirement.setState({ done: false })
  await refresh()
  expect(fixture.relay).not.toHaveBeenCalled()
  expect(otherVaultDbsNow()).toEqual([expect.objectContaining({ path: 'otherside:/mirror/Calendar.db', readonly: true })])
})

it('B18 discards the last account snapshot and downloads again, even for the same vault ID and revision', async () => {
  const fixture = relayFixture()
  useMirrorRetirement.setState({ done: true })
  await refresh()
  fixture.switchAccount()
  useMirrorRetirement.setState((s) => ({ done: undefined, accountEpoch: s.accountEpoch + 1 }))
  expect(otherVaultDbsNow()).toEqual([])
  useMirrorRetirement.setState({ done: true })
  await refresh()
  expect(fixture.files()).toHaveLength(2)
  expect(otherVaultDbsNow()[0]?.name).toBe('Calendar 1')
})

it('B18 does not publish a valid in-flight cloud read after an account change at the same local root', async () => {
  const fixture = relayFixture()
  const read = fixture.relay.getMockImplementation()!
  let finish!: () => void
  let started!: () => void
  const reading = new Promise<void>((resolve) => { started = resolve })
  fixture.relay.mockImplementation(async (...args) => {
    const result = await read(...args)
    if (args[2].endsWith('/file')) {
      await new Promise<void>((resolve) => { finish = resolve; started() })
    }
    return result
  })
  useMirrorRetirement.setState({ done: true })
  const inflight = refresh()
  await reading
  useMirrorRetirement.setState((s) => ({ done: undefined, accountEpoch: s.accountEpoch + 1 }))
  finish()
  await inflight
  expect(otherVaultDbsNow()).toEqual([])
  expect(fixture.files()).toHaveLength(1)
  expect(fixture.otherSideCalDbs).not.toHaveBeenCalled()
})

it('P1-1 migrates preferences before publishing the retired view and only from the confirmed account root', async () => {
  const fixture = relayFixture()
  const mirror = 'D:\App Data\Mirror A'
  const previous = `otherside:${mirror}/Calendar.db`
  const other = 'otherside:D:\App Data\Mirror B/Calendar.db'
  const next = 'otherside:cloud://notes/Calendar.db'
  const getRoot = vi.fn(async () => mirror)
  vi.stubGlobal('amadeusLocal', { calendarLegacyMirrorRoot: getRoot })
  useCalendarConfig.getState().toggleHidden('/Notes', previous)
  useCalendarConfig.getState().setColor('/Notes', previous, '#abcdef')
  useCalendarConfig.getState().setColor('/Notes', other, '#001234')
  useMirrorRetirement.setState({ done: false, accountId: 'account-a' })
  await refresh()
  expect(getRoot).not.toHaveBeenCalled()
  expect(useCalendarConfig.getState().byVault['/Notes'].colors[next]).toBeUndefined()

  useMirrorRetirement.setState({ done: true, accountId: null })
  await refresh()
  expect(getRoot).not.toHaveBeenCalled()

  useMirrorRetirement.setState({ accountId: 'account-a' })
  const hiddenAtPublish: boolean[] = []
  const stop = useOtherSideCal.subscribe(({ dbs }) => {
    if (dbs.some((db) => db.path === next)) hiddenAtPublish.push(isHidden('/Notes', useCalendarConfig.getState().byVault, next))
  })
  try {
    await refresh()
    expect(getRoot).toHaveBeenCalledExactlyOnceWith('account-a')
    expect(hiddenAtPublish).toEqual([true])
    expect(useCalendarConfig.getState().byVault['/Notes'].colors[next]).toBe('#abcdef')
    expect(fixture.otherSideCalDbs).toHaveBeenCalledOnce()
  } finally { stop() }
})

it.each([true, false])('P1-2 only skips a 404 after a new tree confirms deletion (%s)', async (deleted) => {
  const fixture = relayFixture()
  const read = fixture.relay.getMockImplementation()!
  let trees = 0
  fixture.relay.mockImplementation(async (...args) => {
    if (args[2].endsWith('/tree')) {
      trees++
      const entries = [{ path: 'Calendar.db', seq: 1, hash: 'hash-1' }]
      if (trees === 1 || !deleted) entries.push({ path: 'Gone.db', seq: 2, hash: 'hash-2' })
      return { status: 200, json: { entries }, accountGeneration: 'generation-a' }
    }
    if (args[3].query?.path === 'Gone.db') return { status: 404, accountGeneration: 'generation-a' }
    return read(...args)
  })
  useMirrorRetirement.setState({ done: true })
  await refresh()
  expect(trees).toBe(2)
  expect(otherVaultDbsNow().map((db) => db.name)).toEqual(deleted ? ['Calendar 1'] : [])
  expect(fixture.otherSideCalDbs).not.toHaveBeenCalled()
})

it.each([true, false])('P1-3 retries the first retirement read with bounded backoff (%s)', async (recover) => {
  vi.useFakeTimers()
  const fixture = relayFixture()
  const failure = { ok: false, error: 'failed' }
  const read = vi.fn(async () => failure as unknown)
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(recover ? { ok: true, value: { mode: 'full', mirrorRetire: { phase: 'blocked', reason: 'unpushed' } } } : failure)
  window.tangu!.cloudInvoke = read
  const stop = watchOtherSideCal()
  try {
    await vi.advanceTimersByTimeAsync(2999)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(12_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(fixture.otherSideCalDbs).toHaveBeenCalledTimes(recover ? 1 : 0)
    expect(otherVaultDbsNow().map((db) => db.name)).toEqual(recover ? ['Mirror calendar'] : [])
  } finally { stop() }
})
