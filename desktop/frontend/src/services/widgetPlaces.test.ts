import { describe, expect, it } from 'vitest'
import { boardPath, homeSourceProblem } from './widgetPlaces'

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
