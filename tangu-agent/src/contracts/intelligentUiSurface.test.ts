import { describe, expect, it } from 'vitest'
import type { ToolEvent, UiMessage } from './clientTypes.js'
import { buildUISurfaces, uiStateKey } from './intelligentUiSurface.js'

const ref = (documentId: string, callId = 'call_0') => ({ callId, documentId })
const question = (id: string, ...cards: ReturnType<typeof ref>[]) => ({
  id, role: 'user' as const, content: 'Revise the plan', timestamp: 1,
  ...(cards.length ? { uiCarry: { cards: cards.map(c => ({ ...c, title: 'Plan', lists: 1, done: 0, total: 2, doneLabels: [] })) } } : {}),
})
function event(id: string, list = 'day', labels = ['Read', 'Write'], callId = 'call_0'): ToolEvent {
  const items = labels.map((label, i) => ({ id: 'item' + i, label }))
  const doc = { id, version: 1, title: 'Plan', inputs: [], resources: [], blocks: [{ kind: 'checklist', id: list, items }] }
  return { id: callId, name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }), done: true, result: 'Rendered' }
}
const answer = (id: string, ...toolEvents: ToolEvent[]): UiMessage => ({ id, role: 'assistant', content: 'Plan', timestamp: 2, toolEvents })
const key = (message: string, doc: string, call = 'call_0') => uiStateKey('s:' + message, call, doc)
const root = (key: string) => ({ surfaceId: key, revision: 1, baseKey: null, latestKey: key })
function freeze<T>(input: T): T {
  if (input && typeof input === 'object') {
    for (const value of Object.values(input)) freeze(value)
    Object.freeze(input)
  }
  return input
}
const first = answer('a', event('one'))
const second = answer('b', event('two', 'day', ['Rest']))
const a = key('a', 'one'), b = key('b', 'two'), c = key('c', 'three')

describe('chat surfaces and revisions', () => {
  it('derives an immutable chain from both forms of receipt and only points forward via latestKey', () => {
    const rows = freeze([first, question('u', ref('one')), second, { ...question('v'), uiStateSeen: [ref('two')] },
      answer('c', event('three', 'day', ['Review']))])
    const before = JSON.stringify(rows)
    const index = buildUISurfaces('s', rows)
    expect(index).toStrictEqual(new Map([
      [a, { ...root(a), latestKey: c }],
      [b, { surfaceId: a, revision: 2, baseKey: a, latestKey: c }],
      [c, { surfaceId: a, revision: 3, baseKey: b, latestKey: c }],
    ]))
    expect(buildUISurfaces('s', rows)).toStrictEqual(index)
    expect(buildUISurfaces('s', JSON.parse(before))).toStrictEqual(index)
    expect(JSON.stringify(rows)).toBe(before)
    expect(a).toBe('["s:a","call_0","one",1]')
    expect(buildUISurfaces('other', rows).has(a)).toBe(false)
    expect(buildUISurfaces('s', rows.slice(0, 3)).get(a)?.latestKey).toBe(b)
  })
  it.each([
    ['no receipt', question('u')],
    ['unknown', { ...question('u'), uiCarry: { cards: [], unconfirmed: [ref('one')] } }],
    ['other document', question('u', ref('other'))],
    ['other call', question('u', ref('one', 'other'))],
  ] as const)('does not infer a link from a list id with %s', (_, user) => {
    expect(buildUISurfaces('s', [first, user, second]).get(b)).toEqual(root(b))
  })
  it('uses the corresponding question, skipping only continuation markers', () => {
    const rows = [first, question('u', ref('one')), { ...question('stop'), content: '<turn_interrupted>' }, { ...question('continue'), content: '<turn_resume>' }]
    expect(buildUISurfaces('s', [...rows, second]).get(b)?.baseKey).toBe(a)
    expect(buildUISurfaces('s', [...rows, question('v'), second]).get(b)).toEqual(root(b))
  })
  it('requires checklist evidence, with two distinct shared labels when list ids change', () => {
    const revision = (...labels: string[]) => buildUISurfaces('s', [first, question('u', ref('one')), answer('b', event('two', 'next', labels))]).get(b)
    expect(revision('Read', ' Write ')).toMatchObject({ revision: 2, baseKey: a })
    expect(revision('Read', 'Review')).toEqual(root(b))
    expect(revision('Read', 'Read')).toEqual(root(b))
    expect(revision('Other')).toEqual(root(b))
  })
  it('never treats another reply to this question as its source, or a repeated event as a new version', () => {
    const rows = [question('u', ref('one')), first, answer('b', event('two'), event('two'))]
    expect([...buildUISurfaces('s', rows)]).toEqual([[a, root(a)], [b, root(b)]])
  })
  it('can reuse both ids across turns but cannot guess between two earlier identical pairs', () => {
    const same = key('b', 'one')
    const rows = [first, question('u', ref('one')), answer('b', event('one')), question('v', ref('one')), answer('c', event('three'))]
    const index = buildUISurfaces('s', rows)
    expect(index.get(a)?.latestKey).toBe(same)
    expect(index.get(same)).toEqual({ surfaceId: a, revision: 2, baseKey: a, latestKey: same })
    expect(index.get(c)).toEqual(root(c))
  })
  it('does not choose between two matching parents or siblings and does not fork a historical version', () => {
    const third = answer('c', event('three'))
    const parents = [first, second, question('u', ref('one'), ref('two')), third]
    expect(buildUISurfaces('s', parents).get(c)).toEqual(root(c))
    const siblings = [first, question('u', ref('one')), second, third]
    expect([...buildUISurfaces('s', siblings).values()]).toEqual([root(a), root(b), root(c)])
    const stale = [first, question('u', ref('one')), second, question('v', ref('one')), third]
    expect(buildUISurfaces('s', stale).get(c)).toEqual(root(c))
  })
  it('counts an ambiguous child against every matching parent', () => {
    const other = answer('b', event('two', 'other', ['Bake', 'Clean']))
    const both = answer('c', event('three', 'day', ['Bake', 'Clean']))
    const onlyFirst = answer('d', event('four', 'day', ['Rest']))
    const index = buildUISurfaces('s', [first, other, question('u', ref('one'), ref('two')), both, onlyFirst])
    expect([...index.values()]).toEqual([root(a), root(b), root(c), root(key('d', 'four'))])
  })
  it('ignores partial, failed, invalid and unrelated tool events', () => {
    for (const change of [{ done: false }, { result: undefined }, { isError: true }, { result: 'Error: failed' }, { arguments: '{' }, { name: 'other' }]) {
      const index = buildUISurfaces('s', [first, question('u', ref('one')), answer('b', { ...event('two'), ...change })])
      expect([...index]).toEqual([[a, root(a)]])
    }
  })
})
