// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const flush = vi.hoisted(() => ({ fn: vi.fn<(strict?: boolean) => Promise<void>>() }))
vi.mock('../amadeus/store/pageStore', () => ({ flushAllScopes: (strict?: boolean) => flush.fn(strict) }))

import { leaveForWebEntry } from './AccountWebEntrySection'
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
    useWebEntries.setState({ entries: null, fresh: false })
  })
  afterEach(() => { vi.restoreAllMocks(); delete w.amadeus; delete w.tangu })

  it('writes unsaved edits first and navigates only once they are written', async () => {
    let done!: () => void
    flush.fn.mockReturnValue(new Promise<void>((r) => { done = r }))
    const leaving = leaveForWebEntry({ url: OTHER, status: 'online' })
    expect(await settledWithin(leaving)).toBe('pending')
    expect(flush.fn).toHaveBeenCalledWith(true)
    expect(assign).not.toHaveBeenCalled()
    done()
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledWith(`${OTHER}?unit-switch=1`)
  })

  it('stays when the edits cannot be written', async () => {
    flush.fn.mockRejectedValue(new Error('A note is being moved'))
    expect(await leaveForWebEntry({ url: OTHER, status: null })).toBe('unsaved')
    expect(assign).not.toHaveBeenCalled()
  })

  it('a down state only from the cache is checked against the service first', async () => {
    flush.fn.mockResolvedValue()
    w.tangu = { unitWebEntries: vi.fn().mockResolvedValue({ status: 200, json: { entries: [
      { id: 'other', url: OTHER, name: { zh: '远方', en: 'Far' }, place: null, status: 'online' },
    ] } }) }
    void leaveForWebEntry({ url: OTHER, status: 'asleep' })
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledOnce()
    // Fresh and still asleep: stays, nothing written, nothing opened
    assign.mockClear(); flush.fn.mockClear()
    useWebEntries.setState({ fresh: true })
    expect(await leaveForWebEntry({ url: OTHER, status: 'asleep' })).toBe('asleep')
    expect(flush.fn).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })
})
