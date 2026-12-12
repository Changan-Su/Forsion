import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateUIDocument, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import {
  emptyUIState, forgetUIStateForSession, handOffUIState, inputValues, noteUIStateWrittenElsewhere, readUIState, readUIStateStatus,
  reconcileUIState, stateVars, uiStateKey, uiStateSchema, UI_STATE_PREFIX, writeUIState, type UIUserState,
} from './intelligentUiState'

// #1091 IUI-08: semantic state survives revisions, windows and the move off the old 48-card list.
const dinner = validateUIDocument(JSON.parse(readFileSync(new URL('../../../scripts/fixtures/intelligent-ui.json', import.meta.url), 'utf8')).dinner)
const memory = (): Storage & { m: Map<string, string> } => {
  const m = new Map<string, string>()
  return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v) }, removeItem: k => { m.delete(k) }, clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size } }
}
const user = (s: Partial<UIUserState>): UIUserState => ({ ...emptyUIState(), ...s })
const withInputs = (doc: UIDocument, inputs: unknown[], state?: unknown[], noLists = false): UIDocument =>
  validateUIDocument({ ...structuredClone(doc), inputs, ...(noLists ? { blocks: doc.blocks.filter(b => b.kind !== 'checklist') } : {}), ...(state ? { version: 2, state, derived: [] } : {}) })
const key = uiStateKey('s1:m1', 'call', 'dinner')

describe('two views or windows changing one card', () => {
  const picks = validateUIDocument({ version: 1, id: 'card', title: 'Plan', resources: [],
    inputs: [{ id: 'pick', kind: 'choice', multiple: true, label: 'Pick', max: 2,
      options: ['a', 'b', 'c'].map(id => ({ id, label: id })) }],
    blocks: [{ id: 'in', kind: 'controls', inputIds: ['pick'] }] }, { inputs: true })
  const picked = (...items: string[]) => user({ values: { pick: items } })
  it('merges two windows checking and cancelling different options before storage events arrive', () => {
    const storage = memory(), key = 'pick-two-windows'
    const save = (previous: UIUserState, ...items: string[]) =>
      writeUIState(key, picked(...items), storage, undefined, { doc: picks, previous })
    const a = readUIState(key, storage, picks), b = readUIState(key, storage, picks)
    expect(save(a, 'a')).toBe(true)
    expect(save(b, 'b')).toBe(true)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['a', 'b'])
    // B never saw A's choice. B's cancellation leaves A's selection alone.
    expect(save(picked('b'))).toBe(true)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['a'])
    expect(save(picked('a'), 'a', 'c')).toBe(true)
    expect(save(picked('a'), 'a', 'b')).toBe(false)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['a', 'c'])
    expect(save(picked('a', 'c'), 'b', 'c')).toBe(true)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['c', 'b'])
  })
  it('repairs a stale whole-record write per option and honours a later explicit uncheck', () => {
    const storage = memory(), key = 'pick-repair'
    writeUIState(key, picked('a'), storage, 'A', { doc: picks, previous: emptyUIState() })
    const remote = JSON.parse(storage.getItem(UI_STATE_PREFIX + key)!)
    remote.sem.values.pick = ['b']
    remote.by = { ['values\u0000pick\u0000b']: 'other-b' }
    storage.setItem(UI_STATE_PREFIX + key, JSON.stringify(remote))
    noteUIStateWrittenElsewhere(key, storage)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['b', 'a'])
    remote.by['values\u0000pick\u0000a'] = 'unchecked-a'
    storage.setItem(UI_STATE_PREFIX + key, JSON.stringify(remote))
    noteUIStateWrittenElsewhere(key, storage)
    expect(readUIState(key, storage, picks).values.pick).toEqual(['b'])
  })
  it('interleaved edits from two views on stale snapshots both stay', () => {
    const storage = memory()
    const a0 = readUIState(key, storage, dinner), b0 = readUIState(key, storage, dinner)
    const a1 = user({ values: { people: 6 } })
    writeUIState(key, a1, storage, 'A', { doc: dinner, previous: a0 })
    // B never re-read: its snapshot has no people:6.
    const b1 = user({ purchased: { row: true } })
    writeUIState(key, b1, storage, 'B', { doc: dinner, previous: b0 })
    expect(readUIState(key, storage)).toEqual(user({ values: { people: 6 }, purchased: { row: true } }))
    // A clears what it set; B's tick stays.
    writeUIState(key, user({}), storage, 'A', { doc: dinner, previous: a1 })
    expect(readUIState(key, storage)).toEqual(user({ purchased: { row: true } }))
  })

  it("a stale copy another window lands over this window's entry is put back; a deliberate change there is not", () => {
    const storage = memory()
    writeUIState(key, user({ values: { people: 3 } }), storage, 'A', { doc: dinner, previous: emptyUIState() })
    const before = storage.m.get(UI_STATE_PREFIX + key)!
    writeUIState(key, user({ values: { people: 6 } }), storage, 'A', { doc: dinner, previous: user({ values: { people: 3 } }) })
    // The other window read before our write reached it, added a tick and wrote its whole record back.
    const stale = JSON.parse(before)
    stale.sem.purchased = { row: true }; stale.by['purchased\u0000row'] = 'other-1'
    storage.setItem(UI_STATE_PREFIX + key, JSON.stringify(stale))
    noteUIStateWrittenElsewhere(key, storage)
    expect(readUIState(key, storage)).toEqual(user({ values: { people: 6 }, purchased: { row: true } }))
    // Now the other window sets people back to 3 itself: its own write id, so it wins.
    const later = JSON.parse(storage.m.get(UI_STATE_PREFIX + key)!)
    later.sem.values.people = 3; later.by['values\u0000people'] = 'other-2'
    storage.setItem(UI_STATE_PREFIX + key, JSON.stringify(later))
    noteUIStateWrittenElsewhere(key, storage)
    expect(readUIState(key, storage).values.people).toBe(3)
  })
})

describe('review regressions', () => {
  it('a stale copy over an entry this window set twice is put back', () => {
    const storage = memory()
    const before = JSON.stringify({ f: 2, at: 1, sem: { values: {}, purchased: { row: true }, vars: {} }, view: { expanded: {} }, shape: { values: {}, vars: {} }, by: { 'purchased\u0000row': 'b-1' } })
    storage.setItem(UI_STATE_PREFIX + key, before)
    const s1 = user({ purchased: { row: true }, values: { people: 3 } })
    writeUIState(key, s1, storage, 'A', { doc: dinner, previous: user({ purchased: { row: true } }) })
    writeUIState(key, user({ purchased: { row: true }, values: { people: 6 } }), storage, 'A', { doc: dinner, previous: s1 })
    const stale = JSON.parse(before); stale.sem.purchased.extra = true; stale.by['purchased\u0000extra'] = 'b-2'
    storage.setItem(UI_STATE_PREFIX + key, JSON.stringify(stale))
    noteUIStateWrittenElsewhere(key, storage)
    expect(readUIState(key, storage, dinner)).toEqual(user({ values: { people: 6 }, purchased: { row: true, extra: true } }))
  })

  it('a repair puts back the shape with the value', () => {
    const storage = memory()
    const rev2 = withInputs(dinner, [{ id: 'people', kind: 'choice', label: 'Size', initial: 'small', options: [{ id: 'small', label: 'S' }, { id: 'big', label: 'B' }] }, dinner.inputs[1]], undefined, true)
    writeUIState(key, user({ values: { people: 3 } }), storage, 'A', { doc: dinner, previous: emptyUIState() })
    const stale = storage.m.get(UI_STATE_PREFIX + key)!
    writeUIState(key, user({ values: { people: 'big' } }), storage, 'A', { doc: rev2, previous: emptyUIState() })
    storage.setItem(UI_STATE_PREFIX + key, stale)
    noteUIStateWrittenElsewhere(key, storage)
    expect(inputValues(rev2, readUIState(key, storage, rev2)).people).toBe('big')
  })

  it('a hand-off that could not be stored keeps the chat card record', () => {
    const storage = memory(), widget = JSON.stringify(['widget', 'w9', 1])
    writeUIState(key, user({ values: { people: 7 } }), storage)
    storage.setItem(UI_STATE_PREFIX + widget, JSON.stringify({ f: 99 }))
    expect(handOffUIState(key, widget, undefined, storage, dinner).values).toEqual({ people: 7 })
    expect(readUIState(key, storage).values).toEqual({ people: 7 })
    expect(storage.getItem(UI_STATE_PREFIX + widget)).toBe(JSON.stringify({ f: 99 }))
  })

  it("eviction takes chat cards before a saved widget's progress", () => {
    const storage = memory(), widget = JSON.stringify(['widget', 'old', 1])
    writeUIState(widget, user({ purchased: { r: true } }), storage)
    for (let i = 0; i < 205; i++) writeUIState(uiStateKey(`c${i}:m`, 'c', 'd'), user({ purchased: { r: true } }), storage)
    expect(readUIStateStatus(widget, storage)).toBe('ok')
  })
})

describe('content revision and state schema are separate', () => {
  it('a compatible revision keeps every input; the schema does not move with content', () => {
    const storage = memory()
    writeUIState(key, user({ values: { people: 6, main: 'beef' } }), storage, undefined, { doc: dinner, previous: emptyUIState(), contentRevision: 1 })
    const relabeled = withInputs(dinner, [{ ...dinner.inputs[0], label: 'Guests', max: 10 }, { ...dinner.inputs[1], label: 'Main dish' }])
    expect(uiStateSchema(relabeled)).toBe(uiStateSchema(dinner))
    expect(inputValues(relabeled, readUIState(key, storage, relabeled))).toEqual({ people: 6, main: 'beef' })
  })

  it('a field whose shape changed shows its initial value, the old value stays for the older revision', () => {
    const storage = memory()
    writeUIState(key, user({ values: { people: 6, main: 'beef' } }), storage, undefined, { doc: dinner, previous: emptyUIState() })
    // people becomes a choice; main's option set changes (beef is still an id, but the set means something else now).
    const changed = withInputs(dinner, [
      { id: 'people', kind: 'choice', label: 'Size', initial: 'small', options: [{ id: 'small', label: 'Small' }, { id: '6', label: 'Six' }] },
      { ...dinner.inputs[1], initial: 'fish', options: [{ id: 'beef', label: 'Beef stew' }, { id: 'fish', label: 'Fish' }] },
    ], undefined, true)
    expect(uiStateSchema(changed)).not.toBe(uiStateSchema(dinner))
    const seen = readUIState(key, storage, changed)
    expect(inputValues(changed, seen)).toEqual({ people: 'small', main: 'fish' })
    expect(reconcileUIState(changed, readUIState(key, storage), JSON.parse(storage.m.get(UI_STATE_PREFIX + key)!).shape).reset).toEqual(['input:people', 'input:main'])
    // Nothing was written by reading; the older revision still reads its values.
    expect(inputValues(dinner, readUIState(key, storage, dinner))).toEqual({ people: 6, main: 'beef' })
    // An edit under the new revision records the new shape: the older revision now shows its initial value for that field.
    writeUIState(key, user({ values: { main: 'beef' } }), storage, undefined, { doc: changed, previous: seen })
    expect(inputValues(changed, readUIState(key, storage, changed)).main).toBe('beef')
    expect(inputValues(dinner, readUIState(key, storage, dinner))).toEqual({ people: 6, main: 'chicken' })
  })

  it("a state var whose initial changed type is not reused by name; a widened number range is still a number", () => {
    const storage = memory()
    const v1 = withInputs(dinner, dinner.inputs, [{ id: 'budget', initial: 100 }, { id: 'note', initial: null }])
    writeUIState(key, user({ vars: { budget: 250, note: 'spicy' } }), storage, undefined, { doc: v1, previous: emptyUIState() })
    const v2 = withInputs(dinner, dinner.inputs, [{ id: 'budget', initial: ['rent'] }, { id: 'note', initial: null }])
    expect(Object.fromEntries(stateVars(v2, readUIState(key, storage, v2)))).toEqual({ budget: ['rent'], note: 'spicy' })
    const slider = withInputs(dinner, [{ ...dinner.inputs[0], min: 1, max: 20 }, dinner.inputs[1]])
    writeUIState(key, user({ values: { people: 13 } }), storage, undefined, { doc: slider, previous: emptyUIState() })
    expect(inputValues(slider, readUIState(key, storage, slider)).people).toBe(13)
  })

  it('values stored before shapes were kept fall back to a type check', () => {
    const v1 = withInputs(dinner, dinner.inputs, [{ id: 'budget', initial: 100 }, { id: 'note', initial: null }])
    const legacy = user({ values: { people: 'many', main: 'beef' }, vars: { budget: 'lots', note: 3 } })
    const { state, reset } = reconcileUIState(v1, legacy)
    expect(state.values).toEqual({ main: 'beef' }); expect(state.vars).toEqual({ note: 3 })
    expect(reset.sort()).toEqual(['input:people', 'state:budget'])
  })

  it('a chat card saved as a widget hands its moved fields over with their shapes', () => {
    const storage = memory(), widget = JSON.stringify(['widget', 'w1', 1])
    writeUIState(key, user({ values: { people: 6 } }), storage, undefined, { doc: dinner, previous: emptyUIState() })
    expect(handOffUIState(key, widget, undefined, storage, dinner).values).toEqual({ people: 6 })
    expect(JSON.parse(storage.m.get(UI_STATE_PREFIX + widget)!).shape.values).toEqual({ people: 'n' })
    expect(readUIStateStatus(key, storage)).toBe('absent')
  })
})

describe('lifecycle', () => {
  it('the old list of 48 moves over once, losslessly; a card written since wins; it is gone only after all read back', () => {
    const storage = memory()
    const old = Array.from({ length: 50 }, (_, i) => ({ key: uiStateKey(`s${i}:m`, 'c', 'd'), state: { values: { people: i }, purchased: { [`r${i}`]: true }, expanded: { [`x${i}`]: true }, vars: {} } }))
    storage.setItem('forsion_intelligent_ui_v1', JSON.stringify(old))
    storage.setItem(UI_STATE_PREFIX + old[49].key, JSON.stringify({ f: 2, at: 1, sem: { values: { people: 99 }, purchased: {}, vars: {} }, view: { expanded: {} }, shape: { values: {}, vars: {} }, by: {} }))
    expect(readUIState(old[10].key, storage)).toEqual(user({ values: { people: 10 }, purchased: { r10: true }, expanded: { x10: true } }))
    expect(storage.getItem('forsion_intelligent_ui_v1')).toBeNull()
    // The old reader read the last 48: 2..49.
    for (let i = 2; i < 49; i++) expect(readUIState(old[i].key, storage).values.people).toBe(i)
    expect(readUIState(old[49].key, storage).values.people).toBe(99)
    expect(readUIStateStatus(old[0].key, storage)).toBe('absent')
  })

  it('storage full during the move: the old list stays whole and nothing it held is lost', () => {
    const storage = memory(), set = storage.setItem
    storage.setItem('forsion_intelligent_ui_v1', JSON.stringify([{ key: key, state: { values: { people: 5 } } }]))
    storage.setItem = (k, v) => { if (k.startsWith(UI_STATE_PREFIX)) throw new DOMException('full', 'QuotaExceededError'); set(k, v) }
    expect(readUIState(key, storage).values).toEqual({})
    expect(JSON.parse(storage.getItem('forsion_intelligent_ui_v1')!)).toHaveLength(1)
  })

  it('an unreadable record is set aside before it is replaced; a newer format is never overwritten', () => {
    const storage = memory()
    storage.setItem(UI_STATE_PREFIX + key, '{half')
    expect(readUIStateStatus(key, storage)).toBe('unreadable')
    expect(readUIState(key, storage)).toEqual(emptyUIState())
    writeUIState(key, user({ values: { people: 6 } }), storage)
    expect(storage.getItem('forsion_iui_state_unreadable:' + key)).toBe('{half')
    expect(readUIState(key, storage).values).toEqual({ people: 6 })
    const newer = JSON.stringify({ f: 9, whatever: true })
    storage.setItem(UI_STATE_PREFIX + key, newer)
    expect(readUIStateStatus(key, storage)).toBe('newer')
    writeUIState(key, user({ values: { people: 7 } }), storage)
    expect(storage.getItem(UI_STATE_PREFIX + key)).toBe(newer)
  })

  it("deleting a chat deletes its cards' records and nothing else", () => {
    const storage = memory(), widget = JSON.stringify(['widget', 's1', 1])
    for (const k of [key, uiStateKey('s1:m2', 'c', 'd'), uiStateKey('s10:m1', 'c', 'd'), widget]) writeUIState(k, user({ values: { people: 6 } }), storage)
    forgetUIStateForSession('s1', storage)
    expect([key, uiStateKey('s1:m2', 'c', 'd'), uiStateKey('s10:m1', 'c', 'd'), widget].map(k => readUIStateStatus(k, storage))).toEqual(['absent', 'absent', 'ok', 'ok'])
  })

  it('a bounded cache: past the limit, cards holding only folds go before cards with progress', () => {
    const storage = memory()
    writeUIState(uiStateKey('p:m', 'c', 'd'), user({ purchased: { r: true } }), storage)
    for (let i = 0; i < 205; i++) writeUIState(uiStateKey(`f${i}:m`, 'c', 'd'), user({ expanded: { x: true } }), storage)
    expect(readUIStateStatus(uiStateKey('p:m', 'c', 'd'), storage)).toBe('ok')
    expect([...storage.m.keys()].filter(k => k.startsWith(UI_STATE_PREFIX))).toHaveLength(200)
  })
})
