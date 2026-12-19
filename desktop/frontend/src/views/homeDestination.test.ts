import { describe, expect, it, vi } from 'vitest'

vi.mock('../builtins/homepage', () => ({ useHomepageClaimed: () => false }))
vi.mock('../builtins', () => ({ useBuiltins: () => true }))
vi.mock('../features/runtime', () => ({ museAvailable: () => true }))

const { homePlaceOf } = await import('./homeDestination')

// 「放到主页」的落点 = 主页上实际画的那一份(HomepageSlot + HomeWorkspace)
describe('homePlaceOf', () => {
  it('非桌面(PortableHome)和没有目的地的内置主页写本机摆放', () => {
    expect(homePlaceOf(false, { current: { owner: 'human', name: '今日安排.dashboard.md' }, needsDefault: false })).toEqual({ kind: 'layout' })
    expect(homePlaceOf(true, { current: null, needsDefault: false })).toEqual({ kind: 'layout' })
  })
  it('默认主页还没建好时不落到看不见的本机摆放', () => {
    expect(homePlaceOf(true, { current: null, needsDefault: true })).toEqual({ kind: 'pending' })
  })
  it('智库仪表盘主页写那份文件', () => {
    expect(homePlaceOf(true, { current: { vault: true, owner: 'human', name: 'Dashboards/Home.dashboard.md' }, needsDefault: false }))
      .toEqual({ kind: 'vault', path: 'Dashboards/Home.dashboard.md' })
  })
  it('对象库里人的主页(含自动建的今日安排)写那份对象', () => {
    expect(homePlaceOf(true, { current: { owner: 'human', name: '今日安排.dashboard.md', automatic: true }, needsDefault: false }))
      .toEqual({ kind: 'object', name: '今日安排.dashboard.md' })
  })
  it('Muse 和 Agent 的主页只读', () => {
    expect(homePlaceOf(true, { current: { owner: 'muse', name: 'Muse.dashboard.md' }, needsDefault: false })).toEqual({ kind: 'readonly' })
    expect(homePlaceOf(true, { current: { owner: 'human', name: 'board.dashboard.md', slug: 'helper' }, needsDefault: false })).toEqual({ kind: 'readonly' })
  })
  it('账号身份还没确定时(主页还是骨架)文件型主页不写', () => {
    expect(homePlaceOf(true, { current: { vault: true, owner: 'human', name: 'Dashboards/Home.dashboard.md' }, needsDefault: false }, false)).toEqual({ kind: 'pending' })
    expect(homePlaceOf(true, { current: { owner: 'human', name: '今日安排.dashboard.md' }, needsDefault: false }, false)).toEqual({ kind: 'pending' })
    expect(homePlaceOf(true, { current: null, needsDefault: false }, false)).toEqual({ kind: 'layout' })
  })
})
