import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createBusinessPlace } from './businessPlace'
import type { CurrentAccount, OrgUnitEntry } from './orgBackground'

let dir: string
let account: CurrentAccount
let members: Set<string> | null
let units: OrgUnitEntry[] | null
let ready: Set<string>
let failed: Set<string>
let seen: string[]
const file = (): string => join(dir, 'business-place.json')
const make = () => createBusinessPlace({
  account: () => account, memberOf: () => members, units: () => units, ready: () => ready, failed: (id) => failed.has(id),
  file: file(), onChange: (p) => seen.push(p.state),
})

beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'business-place-'))
  account = 'a'; members = new Set(['o1']); units = [{ id: 'u1', org: { id: 'o1', accountId: 'a' } }]; ready = new Set(['u1']); failed = new Set(); seen = []
})
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

describe('businessPlace', () => {
  it('每个组织都接手了才收起', () => {
    const p = make()
    members = new Set(['o1', 'o2'])
    p.check()
    expect(p.get().state).toBe('here') // o2 还没有自己的 Unit(例如只读的组织)
    units!.push({ id: 'u2', org: { id: 'o2', accountId: 'a' } })
    ready.add('u2')
    p.check()
    expect(p.get()).toEqual({ state: 'moved', unitIds: ['u1', 'u2'], owner: { accountId: 'a', orgIds: ['o1', 'o2'] } })
  })
  it.each([
    ['登录读不出', () => { account = undefined }],
    ['组织列表没问到', () => { members = null }],
    ['名册读不出', () => { units = null }],
    ['没有组织', () => { members = new Set() }],
    ['没登录', () => { account = null }],
    ['那份 Unit 是别的账号的', () => { units = [{ id: 'u1', org: { id: 'o1', accountId: 'b' } }] }],
    ['商业版在那边还不能用', () => { ready.clear() }],
  ])('没有接手过,%s:照常显示,也不记', (_n, set) => {
    set()
    const p = make()
    p.check()
    vi.advanceTimersByTime(120_000)
    expect(p.get().state).toBe('here')
    expect(seen).toEqual([])
    expect(existsSync(file())).toBe(false)
  })
  it('断开先等一会儿:接上了照旧收着,到时候还没接上就还回来', () => {
    const p = make()
    p.check()
    ready.clear(); p.check()
    expect(p.get().state).toBe('waiting')
    vi.advanceTimersByTime(30_000)
    ready.add('u1'); p.check()
    vi.advanceTimersByTime(120_000)
    expect(p.get().state).toBe('moved')
    ready.clear(); p.check()
    vi.advanceTimersByTime(30_000); p.check() // 中间再核对不重新计时
    vi.advanceTimersByTime(30_000)
    expect(seen).toEqual(['moved', 'waiting', 'moved', 'waiting', 'here'])
    expect(existsSync(file())).toBe(false)
  })
  it('反复起不来、退出登录、退出了组织、换了账号:马上还回来', () => {
    for (const set of [() => { failed.add('u1'); ready.clear() }, () => { account = null }, () => { members = new Set() }, () => { account = 'b'; members = null }]) {
      account = 'a'; members = new Set(['o1']); ready = new Set(['u1']); failed = new Set()
      const p = make()
      p.check()
      set(); p.check()
      expect(p.get().state).toBe('here')
    }
  })
  it('下次启动记得:同一个账号先等着,别的账号照常', () => {
    make().check()
    ready.clear(); members = null
    const again = make()
    again.check()
    expect(again.get().state).toBe('waiting')
    account = 'b'
    const other = make()
    other.check()
    expect(other.get().state).toBe('here')
  })
  it('记的那份坏了:当没记过', () => {
    writeFileSync(file(), '')
    ready.clear()
    const p = make()
    p.check()
    expect(p.get().state).toBe('here')
  })
})
