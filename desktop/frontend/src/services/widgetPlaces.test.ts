import { describe, expect, it, vi } from 'vitest'

const reads = vi.hoisted(() => ({ pending: [] as Array<(v: string | null) => void> }))
vi.mock('../amadeus/api', () => ({ amadeus: { readTextFile: () => new Promise<string | null>((r) => reads.pending.push(r)) } }))

import { boardPath, boardStateForTest, homeSourceProblem, refreshBoardForTest } from './widgetPlaces'
import { usePageStore } from '../amadeus/store/pageStore'

// 板名的词条在一张表里(不是字面量 t('…')),i18nCoverage 扫不到;漏了词条会落成 `Dashboards/amadeus.default.cardsBoard.dashboard.md`
describe('widget board files', () => {
  it('are named in both languages', () => {
    expect(boardPath('rail', 'zh')).toBe('Dashboards/卡片区.dashboard.md')
    expect(boardPath('rail', 'en')).toBe('Dashboards/Cards.dashboard.md')
    expect(boardPath('today', 'zh')).toBe('Dashboards/今天.dashboard.md')
    expect(boardPath('today', 'en')).toBe('Dashboards/Today.dashboard.md')
  })
})

// 主页那份仪表盘读不懂就不改:解析器会把坏布局静默当空,改完整篇重写 = 原布局丢了
describe('home dashboard source check', () => {
  const ok = '---\namadeus_schema: 3\namadeus_layout: {"type":"stack","children":[]}\n---\n'
  it('rejects missing, empty and broken-layout files before editing', () => {
    expect(homeSourceProblem(null)).toBe('home is not readable')
    expect(homeSourceProblem('')).toBe('home is not understood')
    expect(homeSourceProblem('  \n')).toBe('home is not understood')
    expect(homeSourceProblem(ok.replace('[]}', '[{'))).toBe('home is not understood')
    expect(homeSourceProblem(ok.replace('"stack"', '"rows"'))).toBe('home is not understood')
    expect(homeSourceProblem(ok)).toBeNull()
  })
})

// 换库时还在路上的那次读:读到的是旧库的板,不能记成新库的(系统桌面选单会把旧库的实例带进新库)
const drain = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) { while (reads.pending.length) reads.pending.shift()!(null); await new Promise((r) => setTimeout(r, 0)) }
}
describe('board read across a library switch', () => {
  it('drops a read that finishes after the library changed', async () => {
    usePageStore.setState({ vaultRoot: '/v/a' })
    const p = refreshBoardForTest('rail')
    await Promise.resolve()
    usePageStore.setState({ vaultRoot: '/v/b' })
    await drain()
    await p
    expect(boardStateForTest('rail').status).toBe('loading')
    // 新库读到的照记,带上是哪个库
    const q = refreshBoardForTest('rail')
    await drain()
    await q
    expect(boardStateForTest('rail')).toMatchObject({ status: 'ok', root: '/v/b' })
  })
})

