// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const flush = vi.hoisted(() => ({ fn: vi.fn<(strict?: boolean) => Promise<void>>() }))
vi.mock('../amadeus/store/pageStore', () => ({ flushAllScopes: (strict?: boolean) => flush.fn(strict) }))

import { leaveForWebEntry, stayNote, webEntrySwitchUrl } from './AccountWebEntrySection'
import { useWebEntries } from './webEntries'

const OTHER = 'https://other.example.com/web/'
const settledWithin = (p: Promise<unknown>, ms = 30) => Promise.race([p.then((v) => ({ v })), new Promise((r) => setTimeout(() => r('pending'), ms))])

describe('leaveForWebEntry', () => {
  const w = window as unknown as { amadeus?: unknown; tangu?: Record<string, unknown> }
  let assign: ReturnType<typeof vi.fn>
  beforeEach(() => {
    assign = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign } as unknown as Location)
    w.amadeus = {}
    flush.fn.mockReset()
    useWebEntries.setState({ directory: null, accountId: null, fresh: false })
  })
  afterEach(() => { vi.restoreAllMocks(); delete w.amadeus; delete w.tangu })

  it('writes unsaved edits first and navigates only once they are written', async () => {
    let done!: () => void
    flush.fn.mockReturnValue(new Promise<void>((r) => { done = r }))
    const leaving = leaveForWebEntry({ id: 'other', url: OTHER, status: 'online' })
    expect(await settledWithin(leaving)).toBe('pending')
    expect(flush.fn).toHaveBeenCalledWith(true)
    expect(assign).not.toHaveBeenCalled()
    done()
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
  })

  it('stays when the edits cannot be written', async () => {
    flush.fn.mockRejectedValue(new Error('A note is being moved'))
    expect(await leaveForWebEntry({ id: 'other', url: OTHER, status: null })).toBe('unsaved')
    expect(assign).not.toHaveBeenCalled()
  })

  it('asleep Units are entered (the page waits for them to wake)', async () => {
    flush.fn.mockResolvedValue()
    void leaveForWebEntry({ id: 'other', url: OTHER, status: 'asleep' })
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
  })

  it('fix L: nothing of the source page (its query, its fragment) goes along', async () => {
    flush.fn.mockResolvedValue()
    ;(window as unknown as { __unitEntryHere?: string }).__unitEntryHere = 'https://here.example.com/web/?token=secret&note=1#page-7'
    try {
      void leaveForWebEntry({ id: 'other', url: OTHER, status: 'online' })
      await new Promise((r) => setTimeout(r, 0))
      expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
      const went = String(assign.mock.calls[0][0])
      expect(went).not.toContain('token')
      expect(went).not.toContain('page-7')
    } finally { delete (window as unknown as { __unitEntryHere?: string }).__unitEntryHere }
  })

  const v1 = (rows: unknown[], publicState = 'ok') => ({ status: 200, json: { v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: publicState, personal: 'absent' }, rows } })
  const row = (url: string, status: string) => ({ id: 'pub-cccc-3333', kind: 'public-island', name: 'Far', role: 'visitor', status, enter: [{ via: 'entry', url }] })

  it('fix H: after the recheck the row is taken again by id: its new address is the one opened', async () => {
    flush.fn.mockResolvedValue()
    w.tangu = { unitsDirectory: vi.fn().mockResolvedValue(v1([row('https://new.example.com/web/', 'online')])) }
    void leaveForWebEntry({ id: 'pub-cccc-3333', url: 'https://old.example.com/web/', status: 'offline' })
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledWith('https://new.example.com/web/?unit-switch=1')
  })

  it('fix H: the row went away, or the account changed during the save: stays', async () => {
    flush.fn.mockResolvedValue()
    w.tangu = { unitsDirectory: vi.fn().mockResolvedValue(v1([])) }
    expect(await leaveForWebEntry({ id: 'pub-cccc-3333', url: OTHER, status: 'offline' })).toBe('unavailable')
    // account changes while the edits are being written
    let info = { apiBase: null, accountId: 'acct-a', member: false }
    w.tangu = { unitsDirectory: vi.fn().mockResolvedValue(v1([row(OTHER, 'online')])), unitDirectoryInfo: () => info }
    await useWebEntries.getState().refresh()
    flush.fn.mockImplementation(async () => { info = { ...info, accountId: 'acct-b' } })
    expect(await leaveForWebEntry({ id: 'pub-cccc-3333', url: OTHER, status: 'online' })).toBe('unavailable')
    expect(assign).not.toHaveBeenCalled()
  })

  it('fix H: an offline row of a source kept stale is rechecked even after a fresh read', async () => {
    flush.fn.mockResolvedValue()
    const read = vi.fn()
      .mockResolvedValueOnce(v1([row(OTHER, 'offline')]))
      .mockResolvedValueOnce(v1([], 'unavailable'))
      .mockResolvedValueOnce(v1([row(OTHER, 'online')]))
    w.tangu = { unitsDirectory: read }
    await useWebEntries.getState().refresh()
    await useWebEntries.getState().refresh()
    expect(useWebEntries.getState().fresh).toBe(true)
    void leaveForWebEntry({ id: 'pub-cccc-3333', url: OTHER, status: 'offline' })
    await new Promise((r) => setTimeout(r, 0))
    expect(read).toHaveBeenCalledTimes(3)
    expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
  })

  it('a navigation that never leaves the page releases the panel after a while (later clicks are not swallowed)', async () => {
    vi.useFakeTimers()
    try {
      flush.fn.mockResolvedValue()
      let stayed: string | undefined
      void leaveForWebEntry({ id: 'other', url: OTHER, status: 'online' }).then((v) => { stayed = v })
      await vi.advanceTimersByTimeAsync(0)
      expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
      await vi.advanceTimersByTimeAsync(9_000)
      expect(stayed).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stayed).toBe('stalled')
    } finally { vi.useRealTimers() }
  })

  it('a navigation that throws stays with a reason instead of leaving the panel busy', async () => {
    flush.fn.mockResolvedValue()
    assign.mockImplementation(() => { throw new Error('blocked') })
    expect(await leaveForWebEntry({ id: 'other', url: OTHER, status: 'online' })).toBe('unavailable')
  })

  it('every way of staying says why (a silent click reads as broken)', () => {
    for (const why of ['offline', 'unavailable', 'unsaved', 'stalled'] as const) expect(stayNote(why, 'Hong Kong')).toMatch(/\S/)
    expect(stayNote('unavailable', 'Hong Kong')).toMatch(/Hong Kong/)
  })

  it('a row with no way in on the web stays, nothing written', async () => {
    expect(await leaveForWebEntry({ id: 'x', url: null, status: 'online' })).toBe('unavailable')
    expect(flush.fn).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it('an unreachable state only from the cache is checked against the service first', async () => {
    flush.fn.mockResolvedValue()
    w.tangu = { unitsDirectory: vi.fn().mockResolvedValue({ status: 200, json: { v: 1, home: { url: null }, sources: { devices: 'ok', orgs: 'ok', public: 'ok', personal: 'absent' }, rows: [
      { id: 'pub-cccc-3333', kind: 'public-island', name: 'Far', role: 'visitor', status: 'online', enter: [{ via: 'entry', url: OTHER }] },
    ] } }) }
    void leaveForWebEntry({ id: 'pub-cccc-3333', url: OTHER, status: 'offline' })
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledOnce()
    // Fresh and still unreachable: stays, nothing written, nothing opened
    assign.mockClear(); flush.fn.mockClear()
    useWebEntries.setState({ fresh: true })
    expect(await leaveForWebEntry({ id: 'pub-cccc-3333', url: OTHER, status: 'offline' })).toBe('offline')
    expect(flush.fn).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('webEntrySwitchUrl', () => {
  it('carries nothing from this page but unit-switch=1 (no token, no account, no page state)', () => {
    const ws = 'https://api.example.com/api/units/org-bbbb-2222/open?member=1'
    for (const target of [OTHER, ws]) {
      const out = new URL(webEntrySwitchUrl(target))
      const before = new URL(target)
      expect(out.origin + out.pathname).toBe(before.origin + before.pathname)
      expect(out.hash).toBe('')
      const added = [...out.searchParams.keys()].filter((k) => !before.searchParams.has(k))
      expect(added).toEqual(['unit-switch'])
      expect(out.searchParams.get('unit-switch')).toBe('1')
      for (const [k, v] of before.searchParams) expect(out.searchParams.get(k)).toBe(v)
    }
  })
})
