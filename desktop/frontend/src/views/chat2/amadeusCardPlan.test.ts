/** 日程 / 笔记卡的排布:只认成功的调用;同 id 合成一行(改后的样子 / 删除线);一条消息一张日程卡;笔记每个路径一张。 */
import { describe, expect, it } from 'vitest'
import type { ToolEvent } from '../../types'
import { eventWhen, notePreview, noteFolder, noteName, parseCreateReceipt, planAmadeusCards, rowDay } from './amadeusCardPlan'
import { translate } from '../../i18n'
import './AmadeusCards'
import { partitionToolSegment } from './EditorialMessage'

const call = (id: string, name: string, args: Record<string, unknown>, result?: string, extra: Partial<ToolEvent> = {}): ToolEvent => ({
  id, name, done: result !== undefined, arguments: JSON.stringify(args), ...(result !== undefined ? { result } : {}), ...extra,
})
const create = (id: string, title: string, start: string | undefined, rowId: string, cal = 'Work', extra = '') =>
  call(id, 'amadeus_create_event', { title, ...(start ? { start } : {}) }, start
    ? `Created event "${title}" (${start}) in "${cal}". id=${rowId}${extra}`
    : `Created to-do "${title}" (no date) in "${cal}"; it shows in the user's to-do list. id=${rowId}`)

describe('parseCreateReceipt', () => {
  it('reads id, calendar, date and done; titles with quotes or id= do not confuse it', () => {
    expect(parseCreateReceipt('Created event "Standup" (2026-12-20T09:30/2026-12-20T10:00, done) in "Work". id=r1', 'Standup'))
      .toEqual({ id: 'r1', calendar: 'Work', date: { start: '2026-12-20T09:30', end: '2026-12-20T10:00' }, done: true })
    expect(parseCreateReceipt('Created event "Say "hi" id=x" (2026-12-20) in "Home". id=r2 Note: that start is already in the past.', 'Say "hi" id=x'))
      .toEqual({ id: 'r2', calendar: 'Home', date: { start: '2026-12-20' }, done: undefined })
    expect(parseCreateReceipt('Created to-do "Buy milk" (no date) in "Inbox"; it shows in the user\'s to-do list. id=r3', 'Buy milk'))
      .toEqual({ id: 'r3', calendar: 'Inbox', date: null, done: undefined })
    // argument title missing / different: still finds the id and the rest
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work". id=r4')).toMatchObject({ id: 'r4', calendar: 'Work' })
  })

  it('no id → null; other text → null', () => {
    expect(parseCreateReceipt('Created event "A" (2026-12-20) in "Work".', 'A')).toBeNull()
    expect(parseCreateReceipt('No calendars found.', 'A')).toBeNull()
  })
})

describe('planAmadeusCards', () => {
  it('success only: failed, unfinished, parked and id-less calls keep the generic record', () => {
    const plan = planAmadeusCards([
      create('c1', 'Dentist', '2026-12-20T14:00', 'r1'),
      call('c2', 'amadeus_create_event', { title: 'Bad' }, 'Error: invalid start "x"', { isError: true }),
      call('c3', 'amadeus_create_event', { title: 'Plain error' }, 'Error: no calendar'),
      call('c4', 'amadeus_create_event', { title: 'Running' }),
      call('c5', 'amadeus_create_event', { title: 'No id' }, 'Created event "No id" (2026-12-20) in "Work".'),
      call('c6', 'amadeus_edit_event', { calendar: 'Work', eventId: 'zz' }, 'Error: event zz not found in "Work".'),
      call('c7', 'amadeus_delete_event', { calendar: 'Work', eventId: 'zz' }, 'Calendar is busy, try again.'),
      call('n1', 'amadeus_write_note', { path: 'A.md', content: 'x' }, 'Error: Read this note with amadeus_read_note before overwriting it.'),
      call('n2', 'amadeus_write_note', { path: 'B.md', content: 'x' }),
    ])
    expect([...plan.keys()]).toEqual(['c1'])
    const spec = plan.get('c1')!
    expect(spec.kind).toBe('events')
    if (spec.kind === 'events') expect(spec.spec.rows.map((r) => r.id)).toEqual(['r1'])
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
    const spec = plan.get('c4')!
    if (spec.kind !== 'events') throw new Error('kind')
    expect(spec.spec.rows).toEqual([
      { id: 'r1', calendar: 'Work', title: 'Design review', dateKnown: true, start: '2026-12-21T15:00', end: '2026-12-21T16:00', done: undefined, deleted: false, partial: false, last: 'edit' },
      { id: 'r2', calendar: 'Inbox', title: 'Groceries', dateKnown: true, start: undefined, end: undefined, done: true, deleted: false, partial: false, last: 'edit' },
    ])
  })

  it('edit without a create in the message is partial: only what the arguments say; start alone keeps the end unknown', () => {
    const plan = planAmadeusCards([
      call('e1', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '2026-12-22T10:00' }, 'Updated event r9 in "Work".'),
    ])
    const spec = plan.get('e1')!
    if (spec.kind !== 'events') throw new Error('kind')
    expect(spec.spec.rows[0]).toMatchObject({ id: 'r9', calendar: 'Work', partial: true, dateKnown: false, start: '2026-12-22T10:00', end: undefined, deleted: false })
    expect(spec.spec.rows[0].title).toBeUndefined()
    // start: "" = to-do without a date, fully known
    const cleared = planAmadeusCards([call('e2', 'amadeus_edit_event', { calendar: 'Work', eventId: 'r9', start: '' }, 'Updated event r9 in "Work".')]).get('e2')!
    if (cleared.kind === 'events') expect(cleared.spec.rows[0]).toMatchObject({ dateKnown: true, start: undefined })
  })

  it('delete keeps the title seen earlier in the message and marks it deleted; delete alone has no title', () => {
    const plan = planAmadeusCards([
      create('c1', 'Old sync', '2026-12-19', 'r1'),
      call('d1', 'amadeus_delete_event', { calendar: 'Work', eventId: 'r1' }, 'Deleted event r1 from "Work".'),
      call('d2', 'amadeus_delete_event', { calendar: 'Home', eventId: 'r7' }, 'Deleted event r7 from "Home".'),
    ])
    const spec = plan.get('d2')!
    if (spec.kind !== 'events') throw new Error('kind')
    expect(spec.spec.rows.map((r) => [r.id, r.title, r.deleted, r.calendar, r.last])).toEqual([
      ['r1', 'Old sync', true, 'Work', 'delete'],
      ['r7', undefined, true, 'Home', 'delete'],
    ])
  })

  it('many creates stay as rows of one card (the card folds past 5)', () => {
    const evs = Array.from({ length: 8 }, (_, i) => create(`c${i}`, `Item ${i}`, `2026-12-${String(20 + i)}`, `r${i}`))
    const plan = planAmadeusCards(evs)
    expect([...plan.keys()]).toEqual(['c7'])
    const spec = plan.get('c7')!
    if (spec.kind === 'events') expect(spec.spec.rows).toHaveLength(8)
  })

  it('notes: path from the receipt, one card per path after its last write, preview from the content', () => {
    const plan = planAmadeusCards([
      call('n1', 'amadeus_write_note', { path: 'Projects/plan', content: 'v1' }, 'Saved note Projects/plan.md.'),
      call('n2', 'amadeus_write_note', { path: 'Inbox/idea.md', content: 'idea' }, 'Saved note Inbox/idea.md.'),
      call('n3', 'amadeus_write_note', { path: 'Projects/plan.md', content: 'v2' }, 'Saved note Projects/plan.md.'),
    ])
    expect([...plan.entries()].map(([k, v]) => [k, v.kind === 'note' ? v.spec : null])).toEqual([
      ['n2', { path: 'Inbox/idea.md', content: 'idea' }],
      ['n3', { path: 'Projects/plan.md', content: 'v2' }],
    ])
  })

  it('the cards follow the tool segment that holds the anchor call, like board cards', () => {
    const c1 = create('c1', 'Review', '2026-12-20T14:00', 'r1')
    const read: ToolEvent = { id: 'r', name: 'read_file', done: true, result: 'x' }
    const plan = planAmadeusCards([c1, read])
    const parts = partitionToolSegment([c1, read], [], false, undefined, undefined, undefined, (ev) => plan.get(ev.id))
    expect(parts.map((p) => p.t)).toEqual(['tools', 'amadeus'])
  })
})

describe('eventWhen', () => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars)
  const fmt = { date: (d: string) => d.slice(5), weekday: () => 'W' }
  it('all-day, timed, across days, to-do without a date, unknown', () => {
    expect(eventWhen({ start: '2026-12-20', dateKnown: true }, t, fmt)).toBe('12-20 W · 全天')
    expect(eventWhen({ start: '2026-12-20', end: '2026-12-22', dateKnown: true }, t, fmt)).toBe('12-20 – 12-22 · 全天')
    expect(eventWhen({ start: '2026-12-20T14:00', end: '2026-12-20T15:30', dateKnown: true }, t, fmt)).toBe('12-20 W 14:00–15:30')
    expect(eventWhen({ start: '2026-12-20T22:00', end: '2026-12-21T01:00', dateKnown: true }, t, fmt)).toBe('12-20 22:00 – 12-21 01:00')
    expect(eventWhen({ start: '2026-12-20T09:00', dateKnown: false }, t, fmt)).toBe('12-20 W 09:00')
    expect(eventWhen({ dateKnown: true }, t, fmt)).toBe('待办 · 未排期')
    expect(eventWhen({ dateKnown: false }, t, fmt)).toBe('')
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
    expect(notePreview(undefined)).toEqual([])
  })
})
