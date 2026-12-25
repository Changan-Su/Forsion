// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const listSessions = vi.hoisted(() => vi.fn(async (): Promise<Array<{ id: string; busy?: boolean }>> => []))
vi.mock('./backendService', async (original) => ({ ...await original<object>(), listSessions }))

import { installTanguSlice, useApp } from '../stores/appStore'
import { TANGU_SLICE } from '../tangu/store/tanguSlice'
import { preparePageRelease } from './pageRelease'

installTanguSlice(TANGU_SLICE)
beforeEach(() => {
  listSessions.mockReset().mockResolvedValue([])
  useApp.setState({ runningBySession: {}, steerPendingBySession: {}, compactingBySession: {} })
})

describe('Agent work and letting the page go', () => {
  it('nothing running = free to go', async () => {
    listSessions.mockResolvedValue([{ id: 's', busy: false }])
    expect(await preparePageRelease()).toBe(true)
  })
  it('a run this page follows, a queued message, a compaction', async () => {
    useApp.setState({ runningBySession: { s: 'run' } })
    expect(await preparePageRelease()).toBe(false)
    useApp.setState({ runningBySession: {}, steerPendingBySession: { s: [{ id: 'q', text: 'next', localOnly: true }] } as never })
    expect(await preparePageRelease()).toBe(false)
    useApp.setState({ steerPendingBySession: { s: [] }, compactingBySession: { s: 40 } })
    expect(await preparePageRelease()).toBe(false)
    useApp.setState({ compactingBySession: { s: undefined } })
    expect(await preparePageRelease()).toBe(true)
  })
  it('a run this page does not follow (the engine says the session is busy)', async () => {
    listSessions.mockResolvedValue([{ id: 'a' }, { id: 'child', busy: true }])
    expect(await preparePageRelease()).toBe(false)
  })
  it('the engine cannot be read = not known, the page stays', async () => {
    listSessions.mockRejectedValue(new Error('Offline'))
    expect(await preparePageRelease()).toBe(false)
  })
})
