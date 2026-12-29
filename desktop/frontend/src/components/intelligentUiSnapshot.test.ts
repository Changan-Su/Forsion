// @vitest-environment happy-dom
// 卡片状态交给模型(#1086 03a)。钉:勾选进度完整进快照(不截前 5 项)、只有改过且模型没看过的卡才随消息带、
// 发过不重发、发过之后改回原样也要再发、折叠 / 放大不算;卡里「继续提问」的消息写进完成项并把这张卡记为已看过。
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { validateUIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { normalizeUIStateSnapshots, uiStateContext } from '../../../../tangu-agent/src/contracts/intelligentUiSnapshot'
import { uiStateReceipt } from '../../../../tangu-agent/src/contracts/intelligentUiReceipt'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { NativeDocument } from './IntelligentUi'
import { CarryReceipt } from './intelligentUiCarry'
import { emptyUIState, formFieldKey, readUIState, UI_STATE_PREFIX, uiExpansionKey, uiStateKey, writeUIState, type UIUserState } from './intelligentUiState'
import { markUICardsSent, pendingUICards, seenUICards, uiCardSignature, uiCardState } from './intelligentUiSnapshot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TASKS = ['求特征值', '求特征向量', '对角化', '混合练习', '换基练习', '正交与投影', '综合卷 A', '综合卷 B', '错题回顾', '公式默写', '真题一套', '查漏补缺']
const raw = {
  version: 1, id: 'study', title: '七天复习计划', resources: [],
  inputs: [{ id: 'minutes', kind: 'number', label: '每天分钟', initial: 40, min: 10, max: 120, step: 10 }],
  blocks: [
    { id: 'controls', kind: 'controls', inputIds: ['minutes'] },
    { id: 'week', kind: 'checklist', title: '本周任务', items: TASKS.map((label, i) => ({ id: `t${i + 1}`, label })) },
    { id: 'next', kind: 'actions', items: [{ id: 'rest', kind: 'model', label: '重新安排剩余任务', prompt: '按我的进度重新安排剩下的任务。' }] },
  ],
}
const doc = validateUIDocument(raw)
const event = { id: 'call_study', name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(raw) }), done: true, isError: false, result: 'Intelligent UI rendered: 七天复习计划' } as unknown as ToolEvent
const messages = [{ id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant', toolEvents: [event] }]
const key = uiStateKey('s1:a1', 'call_study', 'study')
const row = (id: string): string => JSON.stringify(['week', id, null])
const ticked = (...ids: string[]): UIUserState => ({ ...emptyUIState(), purchased: Object.fromEntries(ids.map(id => [row(id), true])) })

beforeEach(() => localStorage.clear())

describe('uiCardState', () => {
  it('carries every item of a twelve-item plan with its tick', () => {
    const s = uiCardState(doc, ticked('t1', 't2'), 'zh')
    expect(s.checklists).toHaveLength(1)
    expect(s.checklists[0].items).toHaveLength(12)
    expect(s.checklists[0].items.filter(i => i.done).map(i => i.label)).toEqual(['求特征值', '求特征向量'])
    expect(s.checklists[0].items.map(i => i.id)).toEqual(TASKS.map((_, i) => `t${i + 1}`))
    expect(s.inputs).toEqual([{ id: 'minutes', label: '每天分钟', value: '40' }])
  })
  it('leaves folds and zoom out', () => {
    const s = { ...ticked('t1'), expanded: { [uiExpansionKey('disclosure', 'x')]: true } }
    expect(uiCardSignature(uiCardState(doc, s, 'zh'))).toBe(uiCardSignature(uiCardState(doc, ticked('t1'), 'zh')))
  })
})

describe('pendingUICards', () => {
  it('sends a card only when it changed since the model last saw it', () => {
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
    writeUIState(key, ticked('t1', 't2'))
    const [card] = pendingUICards('s1', messages, 'zh')
    expect(card.key).toBe(key)
    expect(card.snapshot).toMatchObject({ v: 1, callId: 'call_study', documentId: 'study', title: '七天复习计划' })
    expect(card.snapshot.checklists[0].items.filter(i => i.done)).toHaveLength(2)
    markUICardsSent([card])
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
    writeUIState(key, ticked('t1', 't2', 't3'))
    expect(pendingUICards('s1', messages, 'zh')).toHaveLength(1)
  })
  it('sends a card that went back to how the model wrote it after it saw the ticks', () => {
    writeUIState(key, ticked('t1'))
    markUICardsSent(pendingUICards('s1', messages, 'zh'))
    writeUIState(key, emptyUIState())
    const [card] = pendingUICards('s1', messages, 'zh')
    expect(card.snapshot.checklists[0].items.every(i => !i.done)).toBe(true)
  })
  it('ignores display-only changes, failed cards and skipped ones', () => {
    writeUIState(key, { ...emptyUIState(), expanded: { a: true } })
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
    writeUIState(key, ticked('t1'))
    expect(pendingUICards('s1', [{ id: 'a1', role: 'assistant', toolEvents: [{ ...event, isError: true } as ToolEvent] }], 'zh')).toEqual([])
    expect(pendingUICards('s1', messages, 'zh', { skip: () => true })).toEqual([])
  })
})

describe('marking cards seen', () => {
  function largeForm() {
    const options = Array.from({ length: 8 }, (_, i) => ({ id: 'o' + i, label: 'o'.repeat(159) + i }))
    const inputs = Array.from({ length: 8 }, (_, i) => ({ id: 'p'.repeat(38) + i, kind: 'choice', multiple: true,
      label: 'p'.repeat(159) + i, options, initial: options.map(o => o.id) }))
    const fields = Array.from({ length: 6 }, (_, i) => ({ id: 'f'.repeat(38) + i, kind: 'text' as const,
      label: 'f'.repeat(159) + i, required: true, maxLength: 500 }))
    const full = { ...raw, title: 'T'.repeat(150), inputs, blocks: [
      { kind: 'controls', id: 'controls', inputIds: inputs.map(i => i.id) }, { kind: 'form', id: 'form', fields },
    ] }
    const document = validateUIDocument(full, { inputs: true })
    const answers = fields.map((_, i) => 'answer'.repeat(83) + '-' + i)
    const state = { ...emptyUIState(), values: Object.fromEntries(fields.map((f, i) => [formFieldKey('form', f), answers[i]])) }
    expect(writeUIState(key, state, undefined, undefined, { doc: document })).toBe(true)
    const messages = [{ id: 'a1', role: 'assistant', toolEvents: [{ ...event, arguments: JSON.stringify({ document: JSON.stringify(full) }) }] }]
    const pending = () => pendingUICards('s1', messages, 'en')
    return { pending, answers, inputs, fields, messages, state, document }
  }
  it('carries a confirmed form in one turn and retries only the omitted controls', () => {
    const { pending, answers, inputs, fields, messages, state } = largeForm()
    const first = pending()
    expect(first[0].snapshot.inputs).toHaveLength(14)
    const sent = normalizeUIStateSnapshots(first.map(c => c.snapshot))
    const { text, seen } = uiStateContext(sent)
    expect(text).toContain('…1 more inputs not listed here')
    for (const answer of answers) expect(text).toContain(answer)
    expect(seen[0].inputIds).toEqual([...fields.map(f => 'form:' + f.id), ...inputs.slice(0, 7).map(i => i.id)])
    const cards = uiStateReceipt(sent, seen)
    expect(cards[0]).toMatchObject({ inputIds: seen[0].inputIds, pendingInputs: 1 })
    const host = window.document.createElement('div'), root = createRoot(host)
    act(() => root.render(React.createElement(CarryReceipt, { carry: { cards } })))
    expect(host.textContent).toContain('已带上 13 个字段，剩余 1 个')
    act(() => root.unmount())
    expect(seenUICards(first, [{ callId: 'call_study', documentId: 'study' }])).toEqual([])
    markUICardsSent(seenUICards(first, seen))
    expect(localStorage.getItem('forsion_intelligent_ui_sent_v1')).not.toContain('answer')
    const next = pending()
    expect(next).toHaveLength(1)
    expect(next[0].snapshot.inputs.map(i => i.id)).toEqual([inputs[7].id])
    expect(pending()).toEqual(next)
    const updated = { ...state, values: { ...state.values, [formFieldKey('form', fields[5])]: 'Edited' } }
    const changed = pendingUICards('s1', messages, 'en', { read: () => updated })
    expect(changed[0].snapshot.inputs).toHaveLength(14)
    const edited = uiStateContext(normalizeUIStateSnapshots(changed.map(c => c.snapshot)))
    for (const answer of answers.slice(0, 5)) expect(edited.text).toContain(answer)
    expect(edited.text).toContain('Edited')
    expect(edited.text).not.toContain(answers[5])
    expect(edited.seen[0].inputIds).toContain(inputs[7].id)
    const retry = uiStateContext(normalizeUIStateSnapshots(next.map(c => c.snapshot)))
    expect(retry.text).toContain(inputs[7].label)
    expect(retry.text).not.toContain('answer')
    markUICardsSent(seenUICards(next, retry.seen))
    expect(pending()).toHaveLength(0)
  })
  it('honours an older receipt that already delivered some answers', () => {
    const { pending, answers, document, state } = largeForm()
    const first = pending()
    const legacy = uiCardState(document, state, 'en')
    const sent = normalizeUIStateSnapshots([{ ...first[0].snapshot, inputs: legacy.inputs }])
    const { seen } = uiStateContext(sent)
    expect(seen[0].inputIds).toEqual(legacy.inputs.slice(0, 12).map(i => i.id))
    markUICardsSent(seenUICards([{ ...first[0], signature: uiCardSignature(legacy), snapshot: sent[0] }], seen))
    const retry = pending()
    expect(retry[0].snapshot.inputs.map(i => i.value)).toEqual(answers.slice(4))
    markUICardsSent(seenUICards(retry, uiStateContext([retry[0].snapshot]).seen))
    expect(pending()).toHaveLength(0)
  })

  it('does not report a reset on an unreadable card or overwrite a damaged receipt map', () => {
    writeUIState(key, ticked('t1'))
    const cards = pendingUICards('s1', messages, 'zh')
    markUICardsSent(cards)
    localStorage.setItem(UI_STATE_PREFIX + key, '{incomplete')
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
    localStorage.setItem('forsion_intelligent_ui_sent_v1', '{incomplete')
    markUICardsSent(cards)
    expect(localStorage.getItem('forsion_intelligent_ui_sent_v1')).toBe('{incomplete')
  })

  it('marks only what the engine receipted; an old engine without a receipt leaves the card pending', () => {
    writeUIState(key, ticked('t1'))
    const cards = pendingUICards('s1', messages, 'zh')
    markUICardsSent(seenUICards(cards, undefined))
    expect(pendingUICards('s1', messages, 'zh')).toHaveLength(1)
    markUICardsSent(seenUICards(cards, [{ callId: 'call_study', documentId: 'other' }]))
    expect(pendingUICards('s1', messages, 'zh')).toHaveLength(1)
    markUICardsSent(seenUICards(cards, [{ callId: 'call_study', documentId: 'study' }]))
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
  })
  it('a button message that never went out leaves the card for the next send', () => {
    writeUIState(key, ticked('t1'))
    const failed = pendingUICards('s1', messages, 'zh') // no note: nothing carried
    expect(failed[0].carried).toBeUndefined()
    expect(pendingUICards('s1', messages, 'zh')).toHaveLength(1)
  })
  it('tells apart values that read the same', () => {
    const v2 = validateUIDocument({ ...raw, version: 2, state: [{ id: 'picked', initial: [] }], derived: [] })
    const a = uiCardState(v2, { ...emptyUIState(), vars: { picked: ['red', 'blue'] } }, 'zh'), b = uiCardState(v2, { ...emptyUIState(), vars: { picked: ['red, blue'] } }, 'zh')
    expect(a.state[0].value).toBe(b.state[0].value)
    expect(uiCardSignature(a)).not.toBe(uiCardSignature(b))
  })
})

describe('the card\'s follow-up button', () => {
  let host: HTMLDivElement
  afterEach(() => host?.remove())
  it('writes the ticked items into the message and marks the card as seen', async () => {
    writeUIState(key, ticked('t1', 't2'))
    const asked: string[] = []
    host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(React.createElement(NativeDocument, { doc, complete: true, live: false, stateKey: key, onAsk: (text: string) => asked.push(text) })) })
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('重新安排剩余任务'))!
    await act(async () => { button.click() })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('按我的进度重新安排剩下的任务。')
    expect(asked[0]).toContain('每天分钟: 40')
    expect(asked[0]).toContain('本周任务 · 已完成 2/12 项')
    expect(asked[0]).toContain('☑ 求特征值\n☑ 求特征向量')
    expect(asked[0]).not.toContain('对角化')
    // The send that carries this message skips the card and marks it seen once the run starts.
    const cards = pendingUICards('s1', messages, 'zh')
    expect(cards.map(c => c.carried)).toEqual([true])
    markUICardsSent(seenUICards(cards, undefined))
    expect(pendingUICards('s1', messages, 'zh')).toEqual([])
    expect(readUIState(key).purchased[row('t1')]).toBe(true)
    await act(async () => root.unmount())
  })
})
