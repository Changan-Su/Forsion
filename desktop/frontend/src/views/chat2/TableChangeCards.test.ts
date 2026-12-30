/** Undo that would show something to visitors again: the card asks first and sends the answer of the engine back. */
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TableExposure } from '../../../../../tangu-agent/src/contracts/tableChange'
import { LocaleProvider, setLocaleGlobal, translate } from '../../i18n'

const calls = vi.hoisted(() => [] as Array<string | undefined>)
const replies = vi.hoisted(() => [] as unknown[])
vi.mock('../../services/backendService', async (real) => ({
  ...await real<object>(),
  tableChangesStatus: async () => ({ known: true }),
  undoTableChanges: async (_t: unknown, _s: string, _ids: string[], confirm?: string) => { calls.push(confirm); return replies.shift() },
}))
const { exposureLines, TableChangeCard } = await import('./TableChangeCards')
const t = (k: string, v?: Record<string, string | number>) => translate(k, v)
const LIST: TableExposure[] = [{ view: '名单', state: 'live', cols: ['电话', '备注'], rows: 3, rowCols: ['姓名'] }, { view: '报名', form: true, state: 'unknown', cols: ['带几个人'], rows: 0, rowCols: [] }]
const spec = { ids: ['tc_1'], db: 'a.db', name: '报名', added: [], edited: [], deleted: [], counts: { added: 0, edited: 0, deleted: 0 }, lines: [{ k: 'view~', name: '名单', what: ['hidden'] }] } as never
let root: ReturnType<typeof createRoot>, at: HTMLElement
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
const button = (text: string) => [...document.querySelectorAll('[data-table-undo-confirm] button')].find((b) => b.textContent === text)
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  calls.length = 0; replies.length = 0; setLocaleGlobal('zh')
  at = document.body.appendChild(document.createElement('div')); root = createRoot(at)
  await act(async () => root.render(createElement(LocaleProvider, null, createElement(TableChangeCard, { spec, sessionId: 's1' })))); await settle()
})
afterEach(() => { act(() => root.unmount()); at.remove(); setLocaleGlobal('zh') })

describe('undo that shows something again', () => {
  it('names columns, rows, questions and views in both languages', () => {
    expect(exposureLines(LIST, t)).toEqual(['「名单」里的「电话」「备注」', '「名单」里的 3 行：「姓名」', '问卷「报名」里的题目「带几个人」（没查到有没有发布）'])
    setLocaleGlobal('en')
    expect(exposureLines(LIST, t)).toEqual(['“电话”, “备注” in “名单”', '3 rows in “名单”: “姓名”', 'Questions in the form “报名”: “带几个人” (could not find out whether it is published)'])
  })
  it('cancel sends nothing more; agreed, the value of the engine goes back', async () => {
    const ask = { ok: false, reason: 'needs_confirm', confirm: 'c1', exposes: LIST }
    replies.push(ask, ask, { ok: true, result: { restored: 1, removed: 0, reinserted: 0, kept: 0 } })
    await click(at.querySelector('[data-table-undo]'))
    expect(document.querySelector('[data-table-undo-confirm]')?.textContent).toContain('「电话」')
    await click(button('取消'))
    expect(document.querySelector('[data-table-undo-confirm]')).toBeNull(); expect(calls).toEqual([undefined])
    await click(at.querySelector('[data-table-undo]')); await click(button('仍然撤销'))
    expect(calls).toEqual([undefined, undefined, 'c1']); expect(at.querySelector('[data-undone]')).not.toBeNull()
  })
  it('asks once more when something else came up meanwhile', async () => {
    replies.push({ ok: false, reason: 'needs_confirm', confirm: 'c1', exposes: LIST }, { ok: false, reason: 'needs_confirm', confirm: 'c2', exposes: LIST.slice(0, 1) })
    await click(at.querySelector('[data-table-undo]')); await click(button('仍然撤销'))
    expect(document.querySelector('[data-table-undo-confirm]')).not.toBeNull(); expect(at.querySelector('[data-undone]')).toBeNull()
  })
})
