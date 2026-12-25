import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrgBackground, orgUnitIsMine, type CurrentAccount, type OrgUnitEntry } from './orgBackground'

const u = (id: string, org: string, accountId = 'acc'): OrgUnitEntry => ({ id, org: { id: org, accountId } })
let units: OrgUnitEntry[] | null, account: CurrentAccount, member: Set<string> | null
let running: Set<string>, exits: Map<string, (code: number | null) => void>
const spawn = vi.fn((e: OrgUnitEntry, onExit: (c: number | null) => void) => { running.add(e.id); exits.set(e.id, onExit); return true })
const retire = vi.fn()
const make = () => createOrgBackground({
  units: () => units, account: () => account, memberOf: () => member, stopped: (id) => !running.has(id), spawn, retire, onChange: () => {}, log: () => {},
})
const die = (id: string, code: number | null = 1): void => { running.delete(id); exits.get(id)!(code) }

beforeEach(() => { vi.useFakeTimers(); units = [u('a', 'o1')]; account = 'acc'; member = null; running = new Set(); exits = new Map(); spawn.mockClear(); retire.mockClear() })
afterEach(() => vi.useRealTimers())

describe('org background', () => {
  it('starts each Unit of the current account once', () => {
    units = [u('a', 'o1'), u('b', 'o2')]
    const bg = make(); bg.sync(); bg.sync()
    expect(spawn.mock.calls.map((c) => c[0].id)).toEqual(['a', 'b'])
  })
  it('starts nothing without organizations', () => { units = []; make().sync(); expect(spawn).not.toHaveBeenCalled() })
  it('leaves everything alone when the sign-in or the roster is unreadable', () => {
    running.add('a'); account = undefined
    const bg = make(); bg.sync()
    account = 'other'; units = null; bg.sync()
    expect(spawn).not.toHaveBeenCalled(); expect(retire).not.toHaveBeenCalled()
  })
  it('stops another account\'s Unit, and all of them after signing out', () => {
    running.add('a'); account = 'other'
    const bg = make(); bg.sync()
    expect(retire).toHaveBeenCalledWith('a', false)
    account = null; bg.sync()
    expect(spawn).not.toHaveBeenCalled(); expect(retire).toHaveBeenCalledTimes(2)
  })
  it('never starts a locked Unit and tells a running one to lock; starts it again once unlocked', () => {
    units = [{ ...u('a', 'o1'), locked: 'removed' }]
    const bg = make(); bg.sync()
    expect(spawn).not.toHaveBeenCalled(); expect(retire).not.toHaveBeenCalled()
    running.add('a'); bg.sync()
    expect(retire).toHaveBeenCalledWith('a', true)
    running.clear(); units = [u('a', 'o1')]; bg.sync()
    expect(spawn).toHaveBeenCalledTimes(1)
  })
  it('skips an organization the account has left, but only when the list says so', () => {
    const bg = make(); member = new Set(['x']); bg.sync()
    expect(spawn).not.toHaveBeenCalled()
    member = null; bg.sync()
    expect(spawn).toHaveBeenCalledTimes(1)
  })
  it('gives up after three retries, then starts over on request', () => {
    const bg = make(); bg.sync()
    for (const ms of [5_000, 30_000, 120_000]) { die('a', 3); vi.advanceTimersByTime(ms) }
    expect(spawn).toHaveBeenCalledTimes(4)
    die('a', 3); vi.advanceTimersByTime(600_000); bg.sync()
    expect(spawn).toHaveBeenCalledTimes(4); expect(bg.failed('a')).toBe(true)
    bg.retry()
    expect(spawn).toHaveBeenCalledTimes(5); expect(bg.failed('a')).toBe(false)
  })
  it('counts from zero again once it stayed up for a while', () => {
    const bg = make(); bg.sync()
    for (let i = 0; i < 6; i++) { vi.advanceTimersByTime(61_000); die('a', 0); vi.advanceTimersByTime(5_000) }
    expect(spawn).toHaveBeenCalledTimes(7); expect(bg.failed('a')).toBe(false)
  })
  it('starts nothing once stopped', () => { const bg = make(); bg.sync(); die('a'); bg.stop(); vi.advanceTimersByTime(200_000); bg.sync(); expect(spawn).toHaveBeenCalledTimes(1) })
  it('starts nothing while an update is being installed, and picks up afterwards', () => {
    const bg = make(); bg.pause(120_000); bg.sync()
    expect(spawn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120_000)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
  it('knows whose Unit it is, or that it doesn\'t know', () => {
    const org = { id: 'o', accountId: 'acc' }
    expect([orgUnitIsMine(org, 'acc'), orgUnitIsMine(org, 'x'), orgUnitIsMine(org, null), orgUnitIsMine(org, undefined)]).toEqual([true, false, false, undefined])
  })
})
