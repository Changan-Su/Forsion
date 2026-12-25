// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { cardCarryOf, changedBlockIds, continues } from './intelligentUiCarry'
import { forgetUICardsSent, markUICardsSent, pendingUICards, uiCardSignature, uiCardState } from './intelligentUiSnapshot'
import { emptyUIState, uiStateKey, writeUIState } from './intelligentUiState'
import { withUICarry } from '../tangu/store/tanguSlice'
import { validateUIDocument, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import type { ToolEvent, UiMessage } from '../../../../tangu-agent/src/contracts/clientTypes'

const list = (id: string, labels: string[]) => ({ id, kind: 'checklist', title: id, items: labels.map((label, i) => ({ id: `${id}-${i}`, label })) })
const doc = (id: string, blocks: unknown[]): UIDocument => validateUIDocument({ version: 1, id, title: id, inputs: [], resources: [], blocks })
const WEEK = doc('week', [list('day1', ['Eigenvalues: definition', 'Two exercises', 'Summary']), list('day2', ['Diagonalise', 'Review']), list('day3', ['Mock exam'])])
const REST = doc('rest', [list('tomorrow', ['Summary', 'Quick review']), list('day2', ['Diagonalise', 'Review']), list('day3', ['Mock exam'])])
const QUIZ = doc('quiz', [{ id: 'q', kind: 'text', markdown: 'What is an eigenvalue?' }])
const OTHER = doc('other', [list('a', ['Buy milk', 'Call mum']), list('b', ['Laundry'])])
const ev = (id: string, d: UIDocument, extra: Partial<ToolEvent> = {}): ToolEvent => ({ id, name: 'intelligent_ui', done: true, result: 'Intelligent UI rendered.', arguments: JSON.stringify({ document: JSON.stringify(d) }), ...extra } as ToolEvent)
const receipt = { callId: 'c1', documentId: 'week', title: 'week', lists: 3, done: 2, total: 6, doneLabels: ['Eigenvalues: definition', 'Two exercises'] }
const chat = (answer: Partial<UiMessage>[], carry: UiMessage['uiCarry'] = { cards: [receipt] }): UiMessage[] => [
  { id: 'u1', role: 'user', content: 'plan my week', timestamp: 1 },
  { id: 'a1', role: 'assistant', content: '', status: 'done', toolEvents: [ev('c1', WEEK)], timestamp: 2 },
  { id: 'u2', role: 'user', content: 'schedule the rest', timestamp: 3, uiCarry: carry },
  ...answer.map((m, i) => ({ id: `a2-${i}`, role: 'assistant', content: '', timestamp: 4 + i, ...m } as UiMessage)),
]
const old = (l: UiMessage[]) => cardCarryOf(l, 'a1', 'c1', WEEK)
const fresh = (l: UiMessage[], d = REST, call = 'c2') => cardCarryOf(l, 'a2-0', call, d)

describe('confirmed chat versions (#1097 step 3)', () => {
  it('compares block content by id, ignoring position, removed blocks and object property order', () => {
    const revised = doc('next', [list('day3', ['Mock exam']), list('day2', ['Diagonalise', 'Review again']), list('extra', ['Practice'])])
    const reordered = { ...revised, blocks: revised.blocks.map(({ id, ...b }) => ({ ...b, id })) }
    expect(changedBlockIds(WEEK, reordered)).toEqual(['day2', 'extra'])
    expect(changedBlockIds(WEEK, WEEK)).toEqual([])
    expect(changedBlockIds(WEEK, doc('swap', [{ kind: 'text', id: 'day2', markdown: 'Review' }]))).toEqual(['day2'])
  })
  it('folds only the superseded key even with identical call and document ids', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c1', WEEK)] }, { status: 'done', content: 'Finished' }])
    const a = cardCarryOf(rows, 'a1', 'c1', WEEK, 's')
    expect(a?.version).toEqual({ revision: 1, latest: { key: uiStateKey('s:a2-0', 'c1', 'week'), messageId: 'a2-0', revision: 2 } })
    expect(fresh(rows, WEEK, 'c1')?.version).toEqual({ revision: 2, changed: [] })
  })
  it('targets the latest version from both older cards, comparing only to the direct base', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c2', REST)] }])
    const third = doc('next', [list('tomorrow', ['Summary', 'Quick review']), list('day2', ['Updated']), list('day3', ['Mock exam'])])
    rows.push(
      { id: 'u3', role: 'user', content: 'revise', timestamp: 5, uiCarry: { cards: [{ ...receipt, callId: 'c2', documentId: REST.id, done: 0, doneLabels: [] }] } },
      { id: 'a3', role: 'assistant', content: '', timestamp: 6, status: 'done', toolEvents: [ev('c3', third)] },
    )
    const latest = { key: uiStateKey(':a3', 'c3', third.id), messageId: 'a3', revision: 3 }
    expect(old(rows)?.version).toEqual({ revision: 1, latest })
    expect(fresh(rows)?.version).toEqual({ revision: 2, latest })
    expect(cardCarryOf(rows, 'a3', 'c3', third)).toMatchObject({ version: { revision: 3, changed: ['day2'] }, from: { done: 0 } })
    const cut = [...rows.slice(0, -1), { ...rows.at(-1)!, status: 'stopped' as const }]
    expect(old(cut)?.version?.latest?.revision).toBe(2)
    expect(fresh(cut)?.version?.latest).toBeUndefined()
  })
  it('keeps the previous checks editable on an unfinished or failed turn even after a successful draw', () => {
    const success = { status: 'done' as const, toolEvents: [ev('c2', REST)] }
    for (const rows of [
      ...(['streaming', 'stopped', 'error'] as const).map(status => chat([{ ...success, status }])),
      chat([success, { role: 'user', content: '<turn_interrupted>' }]),
      chat([{ status: 'done', toolEvents: [ev('c2', REST, { isError: true })] }]),
      chat([success], { cards: [], unconfirmed: [receipt] }),
      chat([success], { cards: [] }),
      chat([{ ...success, toolEvents: [ev('c2', REST), ev('c3', REST)] }]),
    ]) {
      expect(old(rows)?.version).toBeUndefined()
      expect(fresh(rows)?.version).toBeUndefined()
    }
  })
  it('can show the version without claiming a tick count for an inputs-only receipt', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c2', REST)] }], { cards: [{ ...receipt, lists: 0, done: 0, total: 0, doneLabels: [] }] })
    expect(fresh(rows)?.version).toEqual({ revision: 2, changed: ['tomorrow'] })
    expect(fresh(rows)?.from?.messageId).toBe('a1')
    expect(fresh(rows)?.from?.done).toBeUndefined()
  })
  it('does not lock a plan after a refused done, even with a successful tool result', () => {
    for (const rows of [
      chat([{ status: 'done', refused: true, toolEvents: [ev('c2', REST)] }]),
      chat([{ status: 'done', toolEvents: [ev('c2', REST)] }, { status: 'done', refused: true }]),
    ]) {
      expect(old(rows)?.version).toBeUndefined()
      expect(fresh(rows)?.version).toBeUndefined()
    }
  })
  it('keeps a desktop plan editable when the new version is a saved widget without a chat anchor', () => {
    const result = 'Rendered. Saved widget "Plan" (id w_plan, rev 1, saved to you)'
    const rows = chat([{ status: 'done', toolEvents: [ev('c2', REST, { result })] }])
    expect(old(rows)?.status?.continued).toBe(true)
    expect(old(rows)?.version).toBeUndefined()
    expect(fresh(rows)?.version).toBeUndefined()
  })
  it('does not fall back to a message-only link for a missing card address', () => {
    const rows = chat([{ id: '', status: 'done', toolEvents: [ev('c2', REST)] }])
    expect(old(rows)?.version).toBeUndefined()
  })
})

describe('carried card state (#1097 step 2)', () => {
  it('follows the answer on the carried card: pending, then continued below', () => {
    expect(old(chat([{ status: 'streaming' }]))?.status).toMatchObject({ tone: 'pending', done: 2 })
    expect(old(chat([]))?.status?.tone).toBe('pending')
    expect(old(chat([{ status: 'done', toolEvents: [ev('c2', REST)] }]))?.status).toEqual({ tone: 'sent', done: 2, continued: true, answerId: 'a2-0' })
  })
  it('counts a successful continuation of an older revision even if another draw failed', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c2', REST)] }])
    rows.push(
      { id: 'u3', role: 'user', content: 'update the first plan', timestamp: 5, uiCarry: { cards: [receipt] } },
      { id: 'a3', role: 'assistant', content: '', status: 'done', timestamp: 6,
        toolEvents: [ev('c3', REST), ev('failed', OTHER, { isError: true, result: 'Error: invalid document' })] },
    )
    expect(old(rows)?.status).toEqual({ tone: 'sent', done: 2, continued: true, answerId: 'a3' })
    expect(cardCarryOf(rows, 'a3', 'c3', REST)?.from).toBeUndefined()
  })
  it('says failed, stopped or unconfirmed as such', () => {
    expect(old(chat([{ status: 'error' }]))?.status?.tone).toBe('failed')
    expect(old(chat([{ status: 'done', toolEvents: [ev('c2', REST, { isError: true, result: 'Error: invalid document' })] }]))?.status?.tone).toBe('failed')
    expect(old(chat([{ status: 'stopped' }]))?.status?.tone).toBe('cut')
    expect(old([...chat([{ status: 'done' }]), { id: 'x', role: 'user', content: '<turn_interrupted>', timestamp: 9 }])?.status?.tone).toBe('cut')
    expect(old(chat([{ status: 'done' }], { cards: [], unconfirmed: [{ callId: 'c1', documentId: 'week', title: 'week', lists: 3 }] }))?.status?.tone).toBe('unknown')
  })
  it('is no longer stopped once Continue brought an answer, and offers Retry only at the end', () => {
    const resumed = [...chat([{ status: 'done' }]), { id: 'x', role: 'user', content: '<turn_interrupted>', timestamp: 9 }, { id: 'y', role: 'user', content: '<turn_resume>', timestamp: 10 }, { id: 'z', role: 'assistant', content: '', status: 'done', toolEvents: [ev('c3', REST)], timestamp: 11 }] as UiMessage[]
    expect(old(resumed)?.status).toMatchObject({ tone: 'sent', continued: true })
    expect(old(chat([{ status: 'error' }]))?.status?.retry).toBe(true)
    const later = [...chat([{ status: 'error' }]), { id: 'u3', role: 'user', content: 'thanks', timestamp: 20 }, { id: 'a3', role: 'assistant', content: '', status: 'done', timestamp: 21 }] as UiMessage[]
    expect(old(later)?.status).toMatchObject({ tone: 'failed' })
    expect(old(later)?.status?.retry).toBeUndefined()
  })
  it('marks the answer card as continuing only on evidence, and lists what was done', () => {
    const l = chat([{ status: 'done', toolEvents: [ev('c2', REST)] }])
    expect(fresh(l)?.from).toEqual({ title: 'week', done: 2, doneLabels: ['Eigenvalues: definition', 'Two exercises'], unknown: false, omitted: true, messageId: 'a1' })
    // The new plan lists a done item again: no "not listed again".
    const again = doc('rest', [list('tomorrow', ['Two exercises', 'Summary']), list('day2', ['Diagonalise', 'Review']), list('day3', ['Mock exam'])])
    expect(fresh(chat([{ status: 'done', toolEvents: [ev('c2', again)] }]), again)?.from?.omitted).toBe(false)
    // A receipt label carries the quantity or a length cut: still recognised as listed.
    const qty = chat([{ status: 'done', toolEvents: [ev('c2', again)] }], { cards: [{ ...receipt, doneLabels: ['Two exercises 2 sets'] }] })
    expect(fresh(qty, again)?.from?.omitted).toBe(false)
  })
  it('matches both ids before the question and lets a revision reuse the pair in a different message', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c1', WEEK)] }])
    rows.splice(2, 0, { id: 'other', role: 'assistant', content: '', timestamp: 2, toolEvents: [ev('c1', OTHER)] })
    expect(fresh(rows, WEEK, 'c1')?.from?.messageId).toBe('a1')
    expect(old(rows)?.status?.continued).toBe(true)
    const ambiguous = [...rows, ...chat([{ status: 'done', toolEvents: [ev('c3', REST)] }]).slice(2).map(m => ({ ...m, id: 'again-' + m.id }))]
    expect(cardCarryOf(ambiguous, 'again-a2-0', 'c3', REST)).toBeNull()
    expect(fresh(ambiguous, WEEK, 'c1')?.status).toBeUndefined()
  })
  it('keeps the unconfirmed hint separate from a confirmed continuation', () => {
    const rows = chat([{ status: 'done', toolEvents: [ev('c2', REST)] }], { cards: [], unconfirmed: [receipt] })
    expect(old(rows)?.status).toMatchObject({ tone: 'unknown', continued: false })
    expect(fresh(rows)?.from).toMatchObject({ unknown: true, done: 0, doneLabels: [] })
  })
  it('claims nothing for an unrelated answer to a message that happened to carry ticks', () => {
    const quiz = chat([{ status: 'done', toolEvents: [ev('c2', QUIZ)] }])
    expect(fresh(quiz, QUIZ)).toBeNull()
    expect(old(quiz)?.status).toMatchObject({ tone: 'sent', continued: false })
    const other = chat([{ status: 'done', toolEvents: [ev('c2', OTHER)] }])
    expect(fresh(other, OTHER)).toBeNull()
    expect(continues(WEEK, OTHER)).toBe(false)
  })
  it('gives no line for a card carried for its inputs alone', () => {
    expect(old(chat([{ status: 'done' }], { cards: [{ ...receipt, lists: 0, done: 0, total: 0, doneLabels: [] }] }))).toBeNull()
  })
  it('merges receipts from a reopen by id, never wiping what is shown', () => {
    const rows: UiMessage[] = [{ id: 'u2', role: 'user', content: 'x', timestamp: 1, uiCarry: { cards: [receipt] } }, { id: 'u3', role: 'user', content: 'y', timestamp: 2 }]
    expect(withUICarry(rows, undefined)).toBe(rows)
    expect(withUICarry(rows, [])).toBe(rows)
    const same = withUICarry(rows, [{ user_message_id: 'u2', cards: [receipt] }])
    expect(same[0]).toBe(rows[0])
    expect(withUICarry(rows, [{ user_message_id: 'u3', cards: [receipt] }])[1].uiCarry?.cards).toEqual([receipt])
  })
  it('lets a retried message carry the ticks again', () => {
    const key = uiStateKey('s:a1', 'c1', 'week')
    const state = { ...emptyUIState(), purchased: { [JSON.stringify(['day1', 'day1-0', null])]: true as const } }
    writeUIState(key, state)
    const messages = [{ id: 'a1', role: 'assistant', toolEvents: [ev('c1', WEEK)] }]
    expect(pendingUICards('s', messages, 'en')).toHaveLength(1)
    markUICardsSent([{ key, signature: uiCardSignature(uiCardState(WEEK, state, 'en')) }])
    expect(pendingUICards('s', messages, 'en')).toHaveLength(0)
    forgetUICardsSent([key])
    expect(pendingUICards('s', messages, 'en')).toHaveLength(1)
  })
})
