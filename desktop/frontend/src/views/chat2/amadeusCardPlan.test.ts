/** 日程 / 笔记卡的排布:只认成功的调用;同一行(日历 + id)合成一行(改后的样子 / 删除线);一条消息一张日程卡;笔记每个路径一张。 */
import { describe, expect, it } from 'vitest'
import type { ToolEvent } from '../../types'
import { eventWhen, notePreview, noteFolder, noteName, onceEach, parseCreateReceipt, parseNoteReceipt, planAmadeusCards, rowDay, rowKey, type EventRowSpec } from './amadeusCardPlan'
import { translate } from '../../i18n'
import { filled } from './AmadeusCards'
import { partitionToolSegment } from './EditorialMessage'
import { pushToolSeg } from '../../tangu/store/tanguSlice'

const call = (id: string, name: string, args: Record<string, unknown>, result?: string, extra: Partial<ToolEvent> = {}): ToolEvent => ({
  id, name, done: result !== undefined, arguments: JSON.stringify(args), ...(result !== undefined ? { result } : {}), ...extra,
})
const create = (id: string, title: string, start: string | undefined, rowId: string, cal = 'Work', extra = '') =>
  call(id, 'amadeus_create_event', { title, ...(start ? { start } : {}) }, start
    ? `Created event "${title}" (${start}) in "${cal}". id=${rowId}${extra}`
    : `Created to-do "${title}" (no date) in "${cal}"; it shows in the user's to-do list. id=${rowId}`)
const rowsOf = (plan: ReturnType<typeof planAmadeusCards>, id: string): EventRowSpec[] => {
  const spec = plan.get(id)
  if (spec?.kind !== 'events') throw new Error(`no event card at ${id}`)
  return spec.spec.rows
}
const PAST = '\nNote: this start (2026-01-01T09:00) is already in the past: it is now 2026-12-18T10:00 (Fri, this machine\'s local time). If the user meant a time still to come (for example "later today"), correct it with amadeus_edit_event. If they are recording something that already happened, leave it as it is.'

describe('parseCreateReceipt', () => {
  it('reads id, calendar, date and done from a normal receipt (with or without the past-start note)', () => {
    expect(parseCreateReceipt('Created event "Standup" (2026-12-20T09:30/2026-12-20T10:00, done) in "Work". id=r1', 'Standup'))
      .toEqual({ id: 'r1', title: 'Standup', calendar: 'Work', date: { start: '2026-12-20T09:30', end: '2026-12-20T10:00' }, done: true })
    expect(parseCreateReceipt(`Created event "Old" (2026-01-01T09:00) in "Work". id=r2${PAST}`, 'Old'))
      .toMatchObject({ id: 'r2', calendar: 'Work', date: { start: '2026-01-01T09:00' } })
    expect(parseCreateReceipt('Created to-do "Buy milk" (no date) in "Inbox"; it shows in the user\'s to-do list. id=r3', 'Buy milk'))
      .toEqual({ id: 'r3', title: 'Buy milk', calendar: 'Inbox', date: null, done: undefined })
  })

  it('odd title `Say "hi") id=inside`: the id is the receipt tail\'s; the title the call passed decides the split', () => {
    const title = 'Say "hi") id=inside\nSecond'
    const text = `Created event "${title}" (2026-01-02) in "Work". id=real1`
    expect(parseCreateReceipt(text, title)).toEqual({ id: 'real1', title, calendar: 'Work', date: { start: '2026-01-02' }, done: undefined })
    // no title argument: only one place splits, still fine
    expect(parseCreateReceipt(text)).toMatchObject({ id: 'real1', calendar: 'Work', date: { start: '2026-01-02' } })
  })

  it('a title that looks like a receipt and no title argument: several splits → only the id', () => {
    const text = 'Created event "X" (2026-01-01) in "Fake" (2026-12-20) in "Work". id=r5'
    expect(parseCreateReceipt(text)).toEqual({ id: 'r5' })
    expect(parseCreateReceipt(text, 'X" (2026-01-01) in "Fake')).toMatchObject({ id: 'r5', calendar: 'Work', date: { start: '2026-12-20' } })
  })

  it('a calendar name holding `". ` is kept whole', () => {
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work". Team". id=r6', 'A')).toMatchObject({ id: 'r6', calendar: 'Work". Team' })
  })

  it('no real trailing id → null (an `id=` inside the calendar name or followed by other text does not count)', () => {
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work".', 'A')).toBeNull()
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "x id=fake".', 'A')).toBeNull()
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work". id=r7 and more', 'A')).toBeNull()
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work". id=bad/id', 'A')).toBeNull()
    expect(parseCreateReceipt('No calendars found.', 'A')).toBeNull()
  })
})

describe('parseNoteReceipt', () => {
  it('the whole `Saved note <path>.` only; ambiguous paths are refused', () => {
    expect(parseNoteReceipt('Saved note Projects/Plan.md.')).toBe('Projects/Plan.md')
    expect(parseNoteReceipt('Saved note Q1. Plan.md.')).toBe('Q1. Plan.md')
    expect(parseNoteReceipt('Saved note Work\nnotes.md.')).toBeNull()
    expect(parseNoteReceipt('Saved note is busy, try again')).toBeNull()
    expect(parseNoteReceipt('Saved note A\\B.md.')).toBeNull()
    expect(parseNoteReceipt('Saved note ../x.md.')).toBeNull()
    expect(parseNoteReceipt('Saved note /abs/x.md.')).toBeNull()
    expect(parseNoteReceipt('Saved note a//b.md.')).toBeNull()
  })
})

describe('planAmadeusCards', () => {
  it('success only: failed, id-less, unfinished, parked and interrupted calls keep the generic record', () => {
    const plan = planAmadeusCards([
      create('c1', 'Dentist', '2026-12-20T14:00', 'r1'),
      call('c2', 'amadeus_create_event', { title: 'Bad' }, 'Error: invalid start "x"', { isError: true }),
      call('c3', 'amadeus_create_event', { title: 'Plain error' }, 'Error: no calendar'),
      call('c4', 'amadeus_create_event', { title: 'Running' }),
      call('c5', 'amadeus_create_event', { title: 'No id' }, 'Created event "No id" (2026-12-20) in "Work".'),
      call('c6', 'amadeus_edit_event', { calendar: 'Work', eventId: 'zz' }, 'Error: event zz not found in "Work".'),
      call('c7', 'amadeus_delete_event', { calendar: 'Work', eventId: 'zz' }, 'Calendar is busy, try again.'),
      call('c8', 'amadeus_create_event', { title: 'Parked' }, 'Created event "Parked" (2026-12-20) in "Work". id=p1', { parked: true }),
      call('c9', 'amadeus_create_event', { title: 'Stopped' }, 'Created event "Stopped" (2026-12-20) in "Work". id=p2', { done: false }),
      call('n1', 'amadeus_write_note', { path: 'A.md', content: 'x' }, 'Error: Read this note with amadeus_read_note before overwriting it.'),
      call('n2', 'amadeus_write_note', { path: 'B.md', content: 'x' }),
      call('n3', 'amadeus_write_note', { path: 'C.md', content: 'x' }, 'Saved note is busy, try again'),
    ])
    expect([...plan.keys()]).toEqual(['c1'])
    expect(rowsOf(plan, 'c1').map((r) => r.id)).toEqual(['r1'])
  })

  it('one card per message, after the last event call; create then edit = one row in its edited shape', () => {
    const plan = planAmadeusCards([
      create('c1', 'Review', '2026-12-20T14:00', 'r1'),
      call('read', 'read_file', { path: 'x' }, 'x'),
      create('c2', 'Groceries', undefined, 'r2', 'Inbox'),
      call('c3', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r1', title: 'Design review', start: '2026-12-21T15:00', end: '2026-12-21T16:00' }, 'Updated event r1 in "Work".'),
      call('c4', 'amadeus_edit_event', { calendar: 'Inbox', eventId: 'r2', done: true }, 'Updated event r2 in "Inbox".'),
    ])
    expect([...plan.keys()]).toEqual(['c4'])
    expect(rowsOf(plan, 'c4')).toEqual([
      { key: rowKey('Work', 'r1'), id: 'r1', calendar: 'Work', calName: 'Work', title: 'Design review', start: '2026-12-21T15:00', end: '2026-12-21T16:00', startState: 'set', endState: 'set', deleted: false, partial: false, last: 'edit' },
      { key: rowKey('Inbox', 'r2'), id: 'r2', calendar: 'Inbox', calName: 'Inbox', title: 'Groceries', startState: 'empty', endState: 'empty', done: true, deleted: false, partial: false, last: 'edit' },
    ])
  })

  it('a receipt naming another row than the arguments: not merged into the row (generic record)', () => {
    const plan = planAmadeusCards([
      create('c1', 'Keep me', '2026-12-20', 'r1'),
      call('d1', 'amadeus_delete_event', { calendar: 'Work', eventId: 'r1' }, 'Deleted event r2 from "Work".'),
      call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r1', title: 'Wrong' }, 'Updated event r2 in "Work".'),
    ])
    expect([...plan.keys()]).toEqual(['c1'])
    expect(rowsOf(plan, 'c1')).toEqual([expect.objectContaining({ id: 'r1', title: 'Keep me', deleted: false })])
    expect(planAmadeusCards([call('d2', 'amadeus_delete_event', { calendar: 'Work', eventId: 'r1' }, 'Deleted event r2 from "Work".')]).size).toBe(0)
  })

  it('two tables with the same row id stay two rows (identity = calendar + id)', () => {
    const plan = planAmadeusCards([
      create('c1', 'Work legacy', '2026-12-20', 'legacy', 'Work'),
      call('d1', 'amadeus_delete_event', { calendar: 'Home', eventId: 'legacy' }, 'Deleted event legacy from "Home".'),
    ])
    expect(rowsOf(plan, 'd1').map((r) => [r.calendar, r.id, r.title, r.deleted])).toEqual([
      ['Work', 'legacy', 'Work legacy', false],
      ['Home', 'legacy', undefined, true],
    ])
  })

  it('edit without a create in the message is partial; start then end in two calls keeps both', () => {
    const plan = planAmadeusCards([
      call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '2026-12-22T10:00' }, 'Updated event r9 in "Work".'),
    ])
    expect(rowsOf(plan, 'e1')[0]).toMatchObject({ id: 'r9', partial: true, start: '2026-12-22T10:00', startState: 'set', endState: 'unknown' })
    expect(rowsOf(plan, 'e1')[0].title).toBeUndefined()
    const both = planAmadeusCards([
      call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '2026-12-22T10:00' }, 'Updated event r9 in "Work".'),
      call('e2', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', end: '2026-12-22T11:30' }, 'Updated event r9 in "Work".'),
    ])
    expect(rowsOf(both, 'e2')[0]).toMatchObject({ start: '2026-12-22T10:00', end: '2026-12-22T11:30', startState: 'set', endState: 'set' })
  })

  it('normalises arguments like the tool: blank start clears, "true" ticks, allDay drops the time first', () => {
    const blank = planAmadeusCards([call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '  ', done: 'true' }, 'Updated event r9 in "Work".')])
    expect(rowsOf(blank, 'e1')[0]).toMatchObject({ startState: 'empty', endState: 'empty', done: true })
    const off = planAmadeusCards([call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', done: 'false' }, 'Updated event r9 in "Work".')])
    expect(rowsOf(off, 'e1')[0].done).toBe(false)
    const allDay = planAmadeusCards([call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '2026-12-22T10:00', end: '2026-12-23T09:00', allDay: true }, 'Updated event r9 in "Work".')])
    expect(rowsOf(allDay, 'e1')[0]).toMatchObject({ start: '2026-12-22', end: '2026-12-23', startState: 'set', endState: 'set' })
  })

  it('delete keeps the title seen earlier in the message and marks it deleted; delete alone has no title', () => {
    const plan = planAmadeusCards([
      create('c1', 'Old sync', '2026-12-19', 'r1'),
      call('d1', 'amadeus_delete_event', { calendar: 'Work', eventId: 'r1' }, 'Deleted event r1 from "Work".'),
      call('d2', 'amadeus_delete_event', { calendar: 'Home', eventId: 'r7' }, 'Deleted event r7 from "Home".'),
    ])
    expect(rowsOf(plan, 'd2').map((r) => [r.id, r.title, r.deleted, r.calendar, r.last])).toEqual([
      ['r1', 'Old sync', true, 'Work', 'delete'],
      ['r7', undefined, true, 'Home', 'delete'],
    ])
  })

  it('many creates stay as rows of one card (the card folds past 5)', () => {
    const evs = Array.from({ length: 8 }, (_, i) => create(`c${i}`, `Item ${i}`, `2026-12-${String(20 + i)}`, `r${i}`))
    const plan = planAmadeusCards(evs)
    expect([...plan.keys()]).toEqual(['c7'])
    expect(rowsOf(plan, 'c7')).toHaveLength(8)
  })

  it('notes: path from the receipt, one card per path after its last write, preview from the content', () => {
    const plan = planAmadeusCards([
      call('n1', 'amadeus_write_note', { path: 'Projects/plan', content: 'v1' }, 'Saved note Projects/plan.md.'),
      call('n2', 'amadeus_write_note', { path: 'Inbox/idea.md', content: 'idea' }, 'Saved note Inbox/idea.md.'),
      call('n3', 'amadeus_write_note', { path: 'Projects/plan.md', content: 'v2' }, 'Saved note Projects/plan.md.'),
    ])
    expect([...plan.entries()].map(([k, v]) => [k, v.ident, v.kind === 'note' ? v.spec : null])).toEqual([
      ['n2', 'note:Inbox/idea.md', { path: 'Inbox/idea.md', content: 'idea' }],
      ['n3', 'note:Projects/plan.md', { path: 'Projects/plan.md', content: 'v2' }],
    ])
  })

  it('a create without a calendar argument and an edit naming the table by file name are the same row', () => {
    const plan = planAmadeusCards([
      call('c1', 'amadeus_create_event', { title: 'Sync', start: '2026-12-20' }, 'Created event "Sync" (2026-12-20) in "Work". id=r1'),
      call('e1', 'amadeus_edit_event', { calendar: 'Calendars/Work.db', eventId: 'r1', title: 'Sync 2' }, 'Updated event r1 in "Work".'),
    ])
    expect(rowsOf(plan, 'e1').map((r) => [r.title, r.calendar, r.calName])).toEqual([['Sync 2', 'Calendars/Work.db', 'Work']])
  })

  it('a call id listed three times in one segment still yields one card (consumed once per message render)', () => {
    const c1 = create('c1', 'Review', '2026-12-20T14:00', 'r1')
    const plan = planAmadeusCards([c1])
    const once = onceEach((ev: ToolEvent) => plan.get(ev.id))
    const parts = partitionToolSegment([c1, c1, c1], [], true, undefined, undefined, undefined, once)
    expect(parts.filter((p) => p.t === 'amadeus')).toHaveLength(1)
    // a later segment holding the same id again gets nothing
    expect(partitionToolSegment([c1], [], true, undefined, undefined, undefined, once).filter((p) => p.t === 'amadeus')).toHaveLength(0)
  })

  it('the cards follow the tool segment that holds the anchor call, like board cards', () => {
    const c1 = create('c1', 'Review', '2026-12-20T14:00', 'r1')
    const read: ToolEvent = { id: 'r', name: 'read_file', done: true, result: 'x' }
    const plan = planAmadeusCards([c1, read])
    const parts = partitionToolSegment([c1, read], [], false, undefined, undefined, undefined, (ev) => plan.get(ev.id))
    expect(parts.map((p) => p.t)).toEqual(['tools', 'amadeus'])
  })
})

describe('filled (calendar fill)', () => {
  const live = (info: Partial<ReturnType<NonNullable<Parameters<typeof filled>[1]>['row']>>) => ({
    row: (cal: string | undefined, id: string) => (cal === 'Work' && id === 'r9' ? { title: 'From calendar', calendar: 'Work', dateState: 'set' as const, start: '2026-12-22T09:00', end: '2026-12-22T09:30', ...info } : undefined),
  })
  const edited = (args: Record<string, unknown>) => rowsOf(planAmadeusCards([call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', ...args }, 'Updated event r9 in "Work".')]), 'e1')[0]

  it('a start this call set is not put back by a stale calendar read; only unknown fields are filled', () => {
    const row = filled(edited({ start: '2026-12-22T10:00' }), live({}))
    expect(row).toMatchObject({ title: 'From calendar', start: '2026-12-22T10:00', end: '2026-12-22T09:30', startState: 'set' })
  })

  it('an unreadable date stays unknown (not undated); only a confirmed blank date cell reads as undated', () => {
    expect(filled(edited({ done: true }), live({ dateState: 'unknown', start: undefined, end: undefined }))).toMatchObject({ startState: 'unknown' })
    expect(filled(edited({ done: true }), live({ dateState: 'empty', start: undefined, end: undefined }))).toMatchObject({ startState: 'empty' })
  })

  it('another calendar\'s row of the same id is not borrowed; deleted rows are never filled', () => {
    const home = rowsOf(planAmadeusCards([call('e1', 'amadeus_edit_event', { calendar: 'Home', eventId: 'r9', done: true }, 'Updated event r9 in "Home".')]), 'e1')[0]
    expect(filled(home, live({})).title).toBeUndefined()
    const del = rowsOf(planAmadeusCards([call('d1', 'amadeus_delete_event', { calendar: 'Work', eventId: 'r9' }, 'Deleted event r9 from "Work".')]), 'd1')[0]
    expect(filled(del, live({})).title).toBeUndefined()
  })
})

describe('eventWhen', () => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars)
  const fmt = { date: (d: string) => d.slice(5), weekday: () => 'W' }
  const set = (start: string, end?: string) => ({ start, end, startState: 'set' as const, endState: end ? 'set' as const : 'empty' as const })
  it('all-day, timed, across days, to-do without a date, unknown', () => {
    expect(eventWhen(set('2026-12-20'), t, fmt)).toBe('12-20 W · 全天')
    expect(eventWhen(set('2026-12-20', '2026-12-22'), t, fmt)).toBe('12-20 – 12-22 · 全天')
    expect(eventWhen(set('2026-12-20T14:00', '2026-12-20T15:30'), t, fmt)).toBe('12-20 W 14:00–15:30')
    expect(eventWhen(set('2026-12-20T22:00', '2026-12-21T01:00'), t, fmt)).toBe('12-20 22:00 – 12-21 01:00')
    expect(eventWhen({ start: '2026-12-20T09:00', startState: 'set', endState: 'unknown' }, t, fmt)).toBe('12-20 W 09:00')
    expect(eventWhen({ startState: 'empty', endState: 'empty' }, t, fmt)).toBe('待办 · 未排期')
    expect(eventWhen({ startState: 'unknown', endState: 'unknown' }, t, fmt)).toBe('')
  })
  it('impossible dates are shown as written; a same-day date-only start reads from midnight, not `–15:00`', () => {
    expect(eventWhen(set('2026-02-31'), t, fmt)).toBe('2026-02-31')
    expect(eventWhen(set('2026-12-20T25:00'), t, fmt)).toBe('2026-12-20T25:00')
    expect(eventWhen(set('2026-12-20', '2026-12-20T15:00'), t, fmt)).toBe('12-20 W 00:00–15:00')
    expect(rowDay({ start: '2026-02-31' })).toBeNull()
  })
})

describe('helpers', () => {
  it('day, note name, folder and plain preview', () => {
    expect(rowDay({ start: '2026-12-20T14:00' })).toBe('2026-12-20')
    expect(rowDay({})).toBeNull()
    expect(noteName('Projects/Q1 plan.md')).toBe('Q1 plan')
    expect(noteFolder('Projects/Sub/Q1 plan.md')).toBe('Projects/Sub')
    expect(noteFolder('Top.md')).toBe('')
    const content = '---\ntags: [a]\n---\n<!-- a 3 -->\n# Plan\n\n- [ ] **Ship** the [[Draft|draft]] ^blk-1\n> quoted [link](http://x)\n\nmore\n'
    expect(notePreview(content)).toEqual(['Plan', 'Ship the draft', 'quoted link'])
    expect(notePreview('```js\ncode\n```\nafter')).toEqual(['after'])
    expect(notePreview(undefined)).toEqual([])
  })

  it('preview work is bounded: a long unclosed `[` line and many open comments stay cheap', () => {
    const t0 = performance.now()
    for (let i = 0; i < 20; i++) {
      notePreview('['.repeat(64 * 1024))
      notePreview('<!--x'.repeat(20000))
      notePreview(`${'[a'.repeat(30000)}\n`.repeat(4))
    }
    expect(performance.now() - t0).toBeLessThan(500)
    expect(notePreview(`${'x'.repeat(1000)}`)[0].length).toBeLessThanOrEqual(240)
    expect(noteName(`${'n'.repeat(500)}.md`).length).toBeLessThanOrEqual(160)
  })
})

describe('pushToolSeg', () => {
  it('a call id is placed once: later stream deltas / the closing event do not add it again', () => {
    let segs = pushToolSeg(undefined, 'c1')
    segs = pushToolSeg(segs, 'c1')
    segs = pushToolSeg(segs, 'c1')
    expect(segs).toEqual([{ t: 'tools', ids: ['c1'] }])
    expect(pushToolSeg([{ t: 'tools', ids: ['c1'] }, { t: 'text', text: 'x' }], 'c1')).toEqual([{ t: 'tools', ids: ['c1'] }, { t: 'text', text: 'x' }])
  })
})
