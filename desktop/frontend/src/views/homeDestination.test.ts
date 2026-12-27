import { describe, expect, it, vi } from 'vitest'

vi.mock('../builtins/homepage', () => ({ useHomepageClaimed: () => false }))
vi.mock('../builtins', () => ({ useBuiltins: () => true }))
vi.mock('../features/runtime', () => ({ museAvailable: () => true }))

const { homePlaceOf, isUnset } = await import('./homeDestination')

// 「放到主页」的落点 = 主页上实际画的那一份(HomepageSlot + HomeWorkspace)
describe('homePlaceOf', () => {
  it('网页 / 手机的今日安排收不了小组件;主页插件接管时写它的摆放', () => {
    expect(homePlaceOf(false, { current: null, claimed: false })).toEqual({ kind: 'none' })
    expect(homePlaceOf(false, { current: null, claimed: true })).toEqual({ kind: 'layout' })
    expect(homePlaceOf(true, { current: null, claimed: true })).toEqual({ kind: 'layout' })
  })
  it('没有画出主页时不落到看不见的本机摆放', () => {
    expect(homePlaceOf(true, { current: null, claimed: false })).toEqual({ kind: 'pending' })
    expect(homePlaceOf(true, { current: null, claimed: false }, false)).toEqual({ kind: 'pending' })
  })
  it('智库仪表盘主页写那份文件', () => {
    expect(homePlaceOf(true, { current: { vault: true, owner: 'human', name: 'Dashboards/Home.dashboard.md' }, claimed: false }))
      .toEqual({ kind: 'vault', path: 'Dashboards/Home.dashboard.md' })
  })
  it('对象库里人的主页(含自动建的今日安排)写那份对象', () => {
    expect(homePlaceOf(true, { current: { owner: 'human', name: '今日安排.dashboard.md', automatic: true }, claimed: false }))
      .toEqual({ kind: 'object', name: '今日安排.dashboard.md' })
  })
  it('Muse 和 Agent 的主页只读', () => {
    expect(homePlaceOf(true, { current: { owner: 'muse', name: 'Muse.dashboard.md' }, claimed: false })).toEqual({ kind: 'readonly' })
    expect(homePlaceOf(true, { current: { owner: 'human', name: 'board.dashboard.md', slug: 'helper' }, claimed: false })).toEqual({ kind: 'readonly' })
  })
  it('账号身份还没确定时(主页还是骨架)文件型主页不写', () => {
    expect(homePlaceOf(true, { current: { vault: true, owner: 'human', name: 'Dashboards/Home.dashboard.md' }, claimed: false }, false)).toEqual({ kind: 'pending' })
    expect(homePlaceOf(true, { current: { owner: 'human', name: '今日安排.dashboard.md' }, claimed: false }, false)).toEqual({ kind: 'pending' })
  })
})

it('没存过和存着 null(取消星标、选过已删的经典主页)都算没选;读不出、解析不了的不算', () => {
  expect([null, 'null'].map(isUnset)).toEqual([true, true])
  expect([undefined, '{', '', '{"owner":"muse"}'].map(isUnset)).toEqual([false, false, false, false])
})
