import { describe, expect, it } from 'vitest'
import { previewConvert } from '@amadeus-shared/db/convert'
import type { DbFile } from '@amadeus-shared/db/schema'
import { convertNotes, dropSpot, duplicateQuestion, freeName, nextColumnName, pastedLabels, renameKeepingTitles, writeTitle } from './formEditorLogic'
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
  const d = duplicateQuestion(db(), 'f', 'b', 'n')
  expect(d.columns.at(-1)).toEqual({ id: 'n', name: 'Freq 2', type: 'select', options: ['x', 'y'], optionColors: { x: 'red' } })
  expect(form(d)).toMatchObject({ fields: ['b', 'n', 'a'], required: ['b', 'n'], labels: { n: 'Freq' }, desc: { n: 'hint' }, defaults: { n: 'y' } })
  expect(d.rows).toEqual(db().rows)
  expect(duplicateQuestion(d, 'f', 'b', 'n')).toBe(d)
})
