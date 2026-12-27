import { describe, expect, it } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import { convertColumn, previewConvert } from '@amadeus-shared/db/convert'
import { renameOption } from '@amadeus-shared/db/options'
import { addFollowUp, closeFill, convertNotes, dropSpot, duplicateQuestion, freeName, lookWhen, nextColumnName, openFill, openOther, otherOption, pastedLabels, pickWhen, renameKeepingTitles, requireFill, setWhen, settleWhen, swapColumn, trimmedWhen, writeTitle } from './formEditorLogic'
import { tilesFit } from './formTiles'

const db = (): DbFile => ({
  version: 4, name: 'T',
  columns: [{ id: 'a', name: 'Name', type: 'text' }, { id: 'b', name: 'Freq', type: 'select', options: ['x', 'y'], optionColors: { x: 'red' } }],
  rows: [{ id: 'r1', cells: { b: 'x' } }],
  views: [
    { id: 'f', name: 'Form', type: 'form', form: { fields: ['b', 'a'], required: ['b'], desc: { b: 'hint' }, defaults: { b: 'y' } } },
    { id: 'g', name: 'Other', type: 'form', form: { fields: ['b'], labels: { b: 'How often?' } } },
    { id: 't', name: 'Table', type: 'table' },
  ],
}) as DbFile
const NAMES = { first: (c: string) => `${c} (details)`, own: (c: string, o: string) => `${c} (${o})` }
const form = (d: DbFile, id = 'f') => d.views!.find((v) => v.id === id)!.form!

describe('tilesFit', () => {
  it('keeps options side by side while every one fits on a line', () => {
    expect(tilesFit([40, 60, 80, 86], 556)).toBe(true) // 4 列,每列 134.5,文字最多 86.5
  })
  it('one long option stacks the whole question', () => {
    expect(tilesFit([40, 60, 100], 556)).toBe(false)
  })
  it('a very narrow container has one column; an unmeasured one is left alone', () => {
    expect(tilesFit([50], 100)).toBe(true)
    expect(tilesFit([60], 100)).toBe(false)
    expect(tilesFit([999], 0)).toBe(true)
  })
})

describe('dropSpot', () => {
  const row = [{ left: 0, top: 0, right: 100, bottom: 30 }, { left: 106, top: 0, right: 206, bottom: 30 }, { left: 0, top: 36, right: 100, bottom: 66 }]
  it('side by side: nearest option, then left or right half', () => {
    expect(dropSpot(row, 180, 10, false)).toEqual({ index: 1, after: true })
    expect(dropSpot(row, 20, 60, false)).toEqual({ index: 2, after: false })
  })
  it('stacked: only the vertical position counts', () => {
    const col = [{ left: 0, top: 0, right: 100, bottom: 30 }, { left: 0, top: 36, right: 100, bottom: 66 }]
    expect(dropSpot(col, -500, 40, true)).toEqual({ index: 1, after: false })
    expect(dropSpot(col, 0, 900, true)).toEqual({ index: 1, after: true })
    expect(dropSpot([], 0, 0, true)).toBeNull()
  })
})

it('pastedLabels: one option per line, blanks and repeats dropped', () => {
  expect(pastedLabels(' a \r\n\r\nb\na\nc\td')).toEqual(['a', 'b', 'c', 'd'])
})

describe('convertNotes', () => {
  const note = (cells: unknown[], from: string, to: 'select' | 'number') => convertNotes(previewConvert(
    cells.map((v, i) => ({ id: `r${i}`, cells: { c: v } })) as never, { id: 'c', name: 'C', type: from }, { type: to, base: to }))
  it('several picks → only the first one stays', () => {
    expect(note([['x', 'y'], ['x'], []], 'multiselect', 'select')).toEqual([{ kind: 'first', n: 1, filled: 2 }])
  })
  it('text → number tells partial and impossible cells apart', () => {
    expect(note(['30 min', '7', 'abc'], 'text', 'number')).toEqual([{ kind: 'digits', n: 1, filled: 3 }, { kind: 'none', n: 1, filled: 3 }])
  })
  it('too many different values', () => {
    expect(note(Array.from({ length: 51 }, (_, i) => `v${i}`), 'text', 'select')).toEqual([{ kind: 'many', n: 51, filled: 51 }])
  })
})

describe('names', () => {
  it('counts on from the number of columns and skips taken names', () => {
    expect(nextColumnName([{ name: 'Q3' }, { name: 'x' }], (n) => `Q${n}`)).toBe('Q4')
    expect(freeName(db().columns, 'Freq')).toBe('Freq 2')
    expect(freeName(db().columns, 'Freq', 'b')).toBe('Freq')
  })
  it('writing a title leaves the column name alone', () => {
    const d = writeTitle(db(), 'f', 'b', 'How often do you use it?')
    expect(form(d).labels).toEqual({ b: 'How often do you use it?' })
    expect(d.columns[1].name).toBe('Freq')
  })
  it('a new question names its column once, only while the default name is still there', () => {
    const first = writeTitle(db(), 'f', 'b', 'Name', 'Freq')
    expect(first.columns[1].name).toBe('Name 2') // 和别的列重名
    expect(form(first).labels).toEqual({ b: 'Name' })
    expect(writeTitle(first, 'f', 'b', 'Later', 'Freq').columns[1].name).toBe('Name 2')
  })
  it('renaming a column keeps every form title', () => {
    const d = renameKeepingTitles(db(), 'b', 'Frequency')
    expect(d.columns[1].name).toBe('Frequency')
    expect(form(d).labels).toEqual({ b: 'Freq' })
    expect(form(d, 'g').labels).toEqual({ b: 'How often?' })
    const same = db()
    expect(renameKeepingTitles(same, 'b', 'Freq')).toBe(same)
  })
})

it('duplicateQuestion copies the settings, not the answers, right after the original', () => {
  const renamed = renameOption(renameOption(db(), 'b', 'x', 'z'), 'b', 'z', 'x') // leaves a trail of old names on the column
  expect(renamed.columns[1].optionWas).toBeTruthy()
  const d = duplicateQuestion(renamed, 'f', 'b', 'n', NAMES)
  expect(d.columns.at(-1)).toEqual({ id: 'n', name: 'Freq 2', type: 'select', options: ['x', 'y'], optionColors: { x: 'red' } })
  expect(form(d)).toMatchObject({ fields: ['b', 'n', 'a'], required: ['b', 'n'], labels: { n: 'Freq' }, desc: { n: 'hint' }, defaults: { n: 'y' } })
  expect(d.rows).toEqual(db().rows)
  expect(duplicateQuestion(d, 'f', 'b', 'n', NAMES)).toBe(d)
})

const colNamed = (d: DbFile, name: string) => d.columns.filter((c) => c.name === name)

describe('fill-in options', () => {
  it('adds the option and one text column next to the question', () => {
    const d = openOther(db(), 'f', 'b', 'Other', 'n1', NAMES)
    expect(d.columns.map((c) => c.id)).toEqual(['a', 'b', 'n1'])
    expect(d.columns[1].options).toEqual(['x', 'y', 'Other'])
    expect(form(d).fills).toEqual({ b: { Other: { col: 'n1' } } })
    expect(form(d).fields).toEqual(['b', 'a'])
    expect(openOther(d, 'f', 'b', 'Other', 'n1', NAMES)).toBe(d)
    // the option is gone by the time this runs: nothing is written, and it does not come back
    const start = db()
    expect(openFill(start, 'f', 'b', 'Other', 'n1', NAMES)).toBe(start)
  })
  it('a second option names its column after itself; turning one back on returns to its old column', () => {
    let d = openFill(db(), 'f', 'b', 'x', 'n1', NAMES)
    d = openFill(d, 'f', 'b', 'y', 'n2', NAMES)
    expect(d.columns.filter((c) => c.id[0] === 'n').map((c) => c.name).sort()).toEqual(['Freq (details)', 'Freq (y)'])
    d = closeFill(d, 'f', 'b', 'x')
    d = closeFill(d, 'f', 'b', 'y')
    expect(form(d).fills).toEqual({})
    expect(d.columns).toHaveLength(4)
    d = openFill(openFill(d, 'f', 'b', 'y', 'n3', NAMES), 'f', 'b', 'x', 'n4', NAMES)
    expect(form(d).fills).toEqual({ b: { y: { col: 'n2' }, x: { col: 'n1' } } })
    expect(d.columns).toHaveLength(4)
  })
  it('a column that has answers goes back to the option they were written for, never to another one', () => {
    let d = openFill(db(), 'f', 'b', 'x', 'n1', NAMES)
    d = closeFill({ ...d, rows: [{ id: 'r1', cells: { b: 'x', n1: 'a podcast' } }] }, 'f', 'b', 'x')
    d = openFill(d, 'f', 'b', 'y', 'n2', NAMES)
    expect(form(d).fills).toEqual({ b: { y: { col: 'n2' } } })
    expect(d.columns.find((c) => c.id === 'n2')!.name).toBe('Freq (y)')
    d = openFill(d, 'f', 'b', 'x', 'n3', NAMES)
    expect(form(d).fills).toEqual({ b: { y: { col: 'n2' }, x: { col: 'n1' } } })
    expect(d.columns).toHaveLength(4)
  })
  it('never takes over a column that is a question, and never makes two columns with one name', () => {
    const start = db()
    start.columns.push({ id: 'q', name: 'Freq (details)', type: 'text' })
    start.views![0].form!.fields!.push('q')
    const d = openFill(start, 'f', 'b', 'x', 'n1', NAMES)
    expect(form(d).fills!.b.x.col).toBe('n1')
    expect(colNamed(d, 'Freq (details)')).toHaveLength(1)
  })
  it('required is the default; only “may skip” is stored', () => {
    const d = openFill(db(), 'f', 'b', 'x', 'n1', NAMES), skip = requireFill(d, 'f', 'b', 'x', false)
    expect(form(skip).fills!.b.x).toEqual({ col: 'n1', optional: true })
    expect(form(requireFill(skip, 'f', 'b', 'x', true)).fills!.b.x).toEqual({ col: 'n1' })
  })
  it('knows “Other” in both languages', () => {
    expect(otherOption(['a', 'Other'])).toBe('Other')
    expect(otherOption(['其它'])).toBe('其它')
    expect(otherOption(['Other tools'])).toBeUndefined()
  })
  it('a duplicated question gets fill-in columns of its own, and keeps the condition', () => {
    let d = openFill(openFill(db(), 'f', 'b', 'x', 'n1', NAMES), 'f', 'b', 'y', 'n2', NAMES)
    d = requireFill(d, 'f', 'b', 'y', false)
    const two = duplicateQuestion(d, 'f', 'b', 'c', NAMES)
    expect(form(two).fills).toEqual({ ...form(d).fills, c: { x: { col: 'c_1' }, y: { col: 'c_2', optional: true } } })
    expect(two.columns.filter((c) => c.id.startsWith('c_')).map((c) => c.name).sort()).toEqual(['Freq 2 (details)', 'Freq 2 (y)'])
    expect(form(two).fields).toEqual(['b', 'c', 'a'])
    d = setWhen(d, 'f', 'a', { col: 'b', in: ['x'] })
    expect(form(duplicateQuestion(d, 'f', 'a', 'c', NAMES)).when).toEqual({ a: { col: 'b', in: ['x'] }, c: { col: 'b', in: ['x'] } })
  })
})

describe('conditions', () => {
  const linked = () => setWhen(db(), 'f', 'a', { col: 'b', in: ['x'] })
  const fields = (d: DbFile, f: string[]): DbFile => ({ ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fields: f } } : v)) })
  it('clearing leaves an empty map, not a missing key', () => {
    expect(form(setWhen(linked(), 'f', 'a', null)).when).toEqual({})
    expect(form(setWhen(linked(), 'f', 'a', { col: 'b', in: [] })).when).toEqual({})
  })
  it('follow-ups go below the question, after the ones already there', () => {
    let d = addFollowUp(db(), 'f', 'b', 'x', { id: 'n1', name: 'Q3' })
    d = addFollowUp(d, 'f', 'b', 'y', { id: 'n2', name: 'Q4' })
    expect(form(d).fields).toEqual(['b', 'n1', 'n2', 'a'])
    expect(form(d).when).toEqual({ n1: { col: 'b', in: ['x'] }, n2: { col: 'b', in: ['y'] } })
    expect(d.columns.at(-1)).toEqual({ id: 'n2', name: 'Q4', type: 'text' })
    expect(addFollowUp(d, 'f', 'b', 'y', { id: 'n2', name: 'Q4' })).toBe(d)
    expect(addFollowUp(d, 'f', 'b', 'gone', { id: 'n3', name: 'Q5' })).toBe(d)
  })
  it('moving above, removing the question it looks at, or changing its type drops the condition and says which', () => {
    const d = linked()
    for (const next of [fields(d, ['a', 'b']), fields(d, ['a']), convertColumn(d, 'b', { type: 'text', base: 'text' })]) {
      const r = settleWhen(d, next, 'f')
      expect(r.lost).toEqual(['a'])
      expect(form(r.db).when).toEqual({})
    }
  })
  it('removing the conditional question itself is not reported; unrelated edits keep a condition that was already off', () => {
    const d = linked(), gone = settleWhen(d, fields(d, ['b']), 'f')
    expect(gone.lost).toEqual([])
    expect(form(gone.db).when).toEqual({})
    const off = convertColumn(d, 'b', { type: 'text', base: 'text' }), next = writeTitle(off, 'f', 'a', 'Why?')
    expect(settleWhen(off, next, 'f')).toEqual({ db: next, lost: [] })
  })
  it('breaking one condition leaves another that was already off alone', () => {
    const start = db()
    start.columns.push({ id: 's', name: 'S', type: 'select', options: ['x'] }, { id: 'c', name: 'C', type: 'text' })
    let d = setWhen(setWhen(fields(start, ['b', 's', 'a', 'c']), 'f', 'a', { col: 'b', in: ['x'] }), 'f', 'c', { col: 's', in: ['x'] })
    d = convertColumn(d, 'b', { type: 'text', base: 'text' })
    const r = settleWhen(d, fields(d, ['b', 'a', 'c', 's']), 'f')
    expect(r.lost).toEqual(['c'])
    expect(form(r.db).when).toEqual({ a: { col: 'b', in: ['x'] } })
  })
  it('options are added and removed on the latest table, not on what was on screen', () => {
    const d = pickWhen(linked(), 'f', 'a', 'b', 'y', true)
    expect(form(d).when).toEqual({ a: { col: 'b', in: ['x', 'y'] } })
    expect(form(pickWhen(d, 'f', 'a', 'b', 'x', false)).when).toEqual({ a: { col: 'b', in: ['y'] } })
    expect(form(pickWhen(linked(), 'f', 'a', 'b', 'x', false)).when).toEqual({})
    expect(pickWhen(d, 'f', 'a', 'b', 'x', true)).toBe(d)
    expect(pickWhen(d, 'f', 'a', 'b', 'gone', true)).toBe(d)
    const above = fields(db(), ['a', 'b'])
    expect(pickWhen(above, 'f', 'a', 'b', 'x', true)).toBe(above)
  })
  it('looking at another question starts from its first option, and does nothing once the condition is gone', () => {
    const start = linked()
    start.columns.push({ id: 's', name: 'S', type: 'select', options: ['p', 'q'] })
    const d = fields(start, ['b', 's', 'a'])
    expect(form(lookWhen(d, 'f', 'a', 's')).when).toEqual({ a: { col: 's', in: ['p'] } })
    const none = setWhen(d, 'f', 'a', null)
    expect(lookWhen(none, 'f', 'a', 's')).toBe(none)
  })
  it('saving to another column carries the condition along', () => {
    const d = linked()
    d.columns.push({ id: 'c', name: 'C', type: 'text' }, { id: 's', name: 'S', type: 'select', options: ['x', 'z'] })
    expect(form(swapColumn(d, 'f', 'a', 'c', 'Why?'))).toMatchObject({ fields: ['b', 'c'], labels: { c: 'Why?' }, when: { c: { col: 'b', in: ['x'] } } })
    const moved = settleWhen(d, swapColumn(d, 'f', 'b', 's', undefined), 'f')
    expect(moved.lost).toEqual([])
    expect(form(moved.db)).toMatchObject({ fields: ['s', 'a'], required: ['s'], desc: { s: 'hint' }, when: { a: { col: 's', in: ['x'] } } })
    expect(trimmedWhen(d, moved.db, 'f')).toEqual([])
  })
  it('options the new column does not have leave the condition; with none left it is dropped', () => {
    const d = pickWhen(linked(), 'f', 'a', 'b', 'y', true)
    d.columns.push({ id: 's', name: 'S', type: 'select', options: ['y', 'z'] }, { id: 'e', name: 'E', type: 'select', options: ['z'] })
    const some = settleWhen(d, swapColumn(d, 'f', 'b', 's', undefined), 'f')
    expect(form(some.db).when).toEqual({ a: { col: 's', in: ['y'] } })
    expect([some.lost, trimmedWhen(d, some.db, 'f')]).toEqual([[], ['a']])
    const none = settleWhen(d, swapColumn(d, 'f', 'b', 'e', undefined), 'f')
    expect(form(none.db).when).toEqual({})
    expect([none.lost, trimmedWhen(d, none.db, 'f')]).toEqual([['a'], []])
  })
  it('saving to another column does nothing when the question left the form or the column is taken', () => {
    const d = openFill(db(), 'f', 'b', 'x', 'n1', NAMES), out = fields(d, ['b'])
    expect(swapColumn(out, 'f', 'a', 'n1', undefined)).toBe(out)
    for (const to of ['b', 'n1', 'missing']) expect(swapColumn(d, 'f', 'a', to, undefined)).toBe(d)
    d.columns.push({ id: 'c', name: 'C', type: 'text' })
    expect(form(swapColumn(d, 'f', 'a', 'c', undefined))).not.toHaveProperty('when') // never written as {} on the user's behalf
  })
})
