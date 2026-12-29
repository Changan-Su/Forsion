/** The lines of a changed table and the body of its approval card: every kind says something in both languages, names stay text. */
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { DESIGN_LINE_KINDS, type DesignLine, type TableSetupApproval } from '../../../../../tangu-agent/src/contracts/tableChange'
import { LocaleProvider, setLocaleGlobal, translate } from '../../i18n'
import { tableQuestion } from '../../components/ApprovalCard'
import { DesignAsk, DesignLines } from './TableDesignView'

const t = (k: string, v?: Record<string, unknown>) => translate(k, v as Record<string, string | number>)
const plain = (html: string): string => html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&quot;/g, '"')
const lines = (l: DesignLine[], over: object = {}): string => plain(renderToStaticMarkup(createElement(DesignLines, { lines: l, ...over })))
/** With the provider of the app: without it the view falls back to Chinese. */
const live = (l: DesignLine[], asking: boolean): string => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const at = document.createElement('div'), root = createRoot(at)
  act(() => root.render(createElement(LocaleProvider, null, createElement(DesignLines, { lines: l, first: 99, ask: asking }))))
  const html = at.innerHTML; act(() => root.unmount()); return plain(html)
}
const ask = (over: Partial<TableSetupApproval>): TableSetupApproval => ({ v: 1, action: 'design', name: '报名', db: 'a.db', lines: [], loss: [], uses: [], ...over })
const body = (a: TableSetupApproval): string => plain(renderToStaticMarkup(createElement(DesignAsk, { table: a })))
afterEach(() => setLocaleGlobal('zh'))

const EVERY: DesignLine[] = [
  { k: 'col+', name: 'A', type: 'date' }, { k: 'colname', name: 'A', to: 'B', n: 1 }, { k: 'coltype', name: 'A', from: 'text', to: 'number', n: 31 }, { k: 'colformat', name: 'A' }, { k: 'colmove', name: 'A', by: 'B' }, { k: 'col-', name: 'A', n: 0 },
  { k: 'opt+', name: 'A', values: ['x'], n: 1 }, { k: 'optname', name: 'A', from: 'x', to: 'y', n: 4, chips: { x: 1 } }, { k: 'optmerge', name: 'A', from: 'x', to: 'y', n: 0 }, { k: 'opt-', name: 'A', values: ['x'], n: 2 }, { k: 'optorder', name: 'A' },
  { k: 'view+', name: 'V', type: 'board', by: '状态' }, { k: 'viewname', name: 'V', to: 'W' }, { k: 'view~', name: 'V', what: ['filters', 'sort'] }, { k: 'view-', name: 'V', type: 'form' },
  { k: 'form~', name: 'F', form: 'F', what: ['title'] }, { k: 'q+', name: 'Q', form: 'F', n: 2, what: ['required'] }, { k: 'q~', name: 'Q', to: 'R', form: 'F', what: ['label', 'optional'] }, { k: 'qmove', name: 'Q', form: 'F', n: 1 }, { k: 'q-', name: 'Q', form: 'F', n: 12, open: ['P'] },
]

describe('the lines', () => {
  it('have words for every kind, in both languages, done and about to be done', () => {
    expect(new Set(EVERY.map((l) => l.k))).toEqual(DESIGN_LINE_KINDS)
    for (const locale of ['zh', 'en'] as const) for (const asking of [false, true]) {
      setLocaleGlobal(locale)
      const s = live(EVERY, asking)
      expect(s).not.toMatch(/tabledesign\.|\{|undefined/)
      if (locale === 'en') expect(s.replace(/状态/g, '')).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
  it('say what happened as in the design', () => {
    expect(lines([EVERY[16]!])).toBe('|加了一题「Q」|必填 · 第 2 题|')
    expect(lines([EVERY[7]!])).toBe('|「A」的选项 |x| |→| |y|4 行跟着改|')
    expect(lines([EVERY[19]!])).toBe('|从问卷里拿掉「Q」|列和 12 份回答还在|「P」 原来的出现条件没有了，以后每次都问|')
    expect(lines([EVERY[5]!])).toBe('|删了空列「A」|没有内容|')
    expect(lines([EVERY[11]!])).toBe('|加了视图「V」|看板 · 按状态分|')
    expect(lines([EVERY[16]!], { ask: true })).toBe('|加一题「Q」|必填 · 第 2 题|')
  })
  it('show five first and count the rest', () => { expect(lines(EVERY)).toContain('还有 15 处') })
  it('names stay text', () => {
    const s = renderToStaticMarkup(createElement(DesignLines, { lines: [{ k: 'col+', name: '[x](https://e.example)<img src=x>\u202e', type: 'text' }] }))
    expect(s).not.toMatch(/<a |<img|\u202e/)
  })
})

describe('the approval card', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `人 ${i}`, before: `号码 ${i}` }))
  it('one column that goes: asked by name, three rows first, who uses it below', () => {
    const a = ask({ lines: [{ k: 'col-', name: '联系方式', n: 12 }], loss: [{ k: 'delete', col: '联系方式', head: '称呼', total: 12, rows: rows(12) }], uses: [{ k: 'question', name: '报名表', n: 2, col: '联系方式' }, { k: 'widget', name: '统计', col: '联系方式' }], unchecked: true })
    expect(tableQuestion(a, t)).toBe('从「报名」删掉「联系方式」这一列？')
    const s = body(a)
    expect(s).toContain('|称呼|会删掉的内容|人 0|号码 0|人 1|号码 1|人 2|号码 2|还有 9 行|')
    expect(s).toContain('问卷「报名表」的第 2 题会一起消失|小组件「统计」用到这一列，会读不到|还有别处没查到|')
    expect(s).not.toContain('删掉一列')
  })
  it('a type change lists only the cells that do not carry over whole', () => {
    const a = ask({ lines: [{ k: 'coltype', name: '页数', from: 'text', to: 'number', n: 29 }], loss: [{ k: 'convert', col: '页数', from: 'text', to: 'number', head: '书名', total: 2, whole: 29, rows: [{ title: '甲', before: '约 500', after: 500 }, { title: '乙', before: '上下两册' }] }] })
    expect(tableQuestion(a, t)).toBe('把「报名」的「页数」从文本换成数字？')
    expect(body(a)).toBe('|书名|换过去会怎样|甲|约 500|→|500|乙|上下两册|→|显示为空，原文留着|另外 29 行原样过去|')
  })
  it('several changes are all listed, and says who sees them', () => {
    const a = ask({ lines: [EVERY[16]!, { k: 'col-', name: 'A', n: 1 }], loss: [{ k: 'delete', col: 'A', head: '称呼', total: 1, rows: rows(1) }], published: { state: 'live', form: true, views: ['报名表'] } })
    expect(tableQuestion(a, t)).toBe('改「报名」的 2 处？'); expect(tableQuestion(a, t, false)).toBe('改「报名」的 2 处')
    expect(body(a)).toMatch(/加一题「Q」.*删掉一列「A」.*「A」里会删掉的内容.*这份问卷发布着，批准后填写的人马上看到/)
    expect(body(ask({ lines: [EVERY[16]!], published: { state: 'unknown', form: true, views: ['报名表'] } }))).toContain('没查到这份问卷有没有发布')
  })
})
