import { feedActions } from './combinedInputs'
import type { DatabaseSourceRecord, PluginCalendarSnapshot, PluginContext, PluginDatabase, PluginNoteTask } from '../../plugins/types'
import type { CombinedSpec } from '@amadeus-shared/db/schema'

export type Layout = CombinedSpec['left']
export const basePair: CombinedSpec = { sources: ['self'], left: 'chart', right: 'list', linked: true }
export type Mapping = NonNullable<CombinedSpec['mappings']>[number]
export function fieldChoices(db: PluginDatabase, key: 'title' | 'date' | 'done') {
  return db.columns.filter(c => key === 'title' ? c.base === 'text' || c.base === 'page'
    : key === 'date' ? c.type === 'calendarDate' || c.base === 'date' : c.base === 'checkbox')
}
export interface Item {
  key: string
  title: string
  source: string
  via: string[]
  day: string
  time: string
  done?: boolean
  toggle?: () => boolean | Promise<boolean>
  move?: (date: string) => boolean | Promise<boolean>
  open?: () => void
}
export interface Inputs {
  databases: PluginDatabase[]
  notes: PluginNoteTask[]
  calendar?: PluginCalendarSnapshot
  feeds: Map<string, readonly DatabaseSourceRecord[]>
  ready: boolean
  notesReady: boolean
}

function dateFields(raw: unknown) {
  const match = typeof raw === 'string' && /^(\d{4}-\d{2}-\d{2})(?:T(\d\d:\d\d))?/.exec(raw)
  return { day: match ? match[1] : '', time: match && match[2] || '' }
}

export function collectRows(
  spec: CombinedSpec, inputs: Inputs, ctx: PluginContext, path: string, self: PluginDatabase,
  open: (id: string) => void,
  currentNote: (note: PluginNoteTask) => boolean,
) {
  const selected = new Set(spec.sources)
  const result = new Map<string, Item>()
  const unavailable = new Set<string>()
  const { calendar, databases, notes, feeds } = inputs
  let duplicates = 0
  const add = (item: Item, copies = 1) => {
    if (copies < 1) return
    duplicates += copies - (result.has(item.key) ? 0 : 1)
    const previous = result.get(item.key)
    if (previous) {
      previous.via = [...new Set([...previous.via, ...item.via])]
      if (item.open) previous.open = item.open
    } else result.set(item.key, item)
  }
  const tasks = selected.has('tasks')
  const events = selected.has('calendar')
  const hidden = new Set(calendar?.hidden)
  if ((tasks || events) && (!calendar?.ready || !inputs.notesReady || !inputs.ready)) {
    if (tasks) unavailable.add('tasks')
    if (events) unavailable.add('calendar')
  }
  if (tasks && calendar?.myCalendar === 'unknown') unavailable.add('tasks')
  if (events && (calendar?.myCalendar === 'unknown' || calendar?.icsSubscriptions.some(s => s.error))) unavailable.add('calendar')
  for (const note of inputs.notesReady ? notes : []) {
    const via = [...(tasks && note.isTask ? ['tasks'] : []), ...(events && note.due ? ['calendar'] : [])]
    const copies = via.length
    if (!copies) continue
    add({
      key: JSON.stringify(['note', note.id, note.text, note.due]), source: via[0], via,
      title: note.text, ...dateFields(note.due), done: note.isTask ? note.checked : undefined,
      toggle: note.isTask ? () => currentNote(note) && !!ctx.noteTasks?.update(note.id, { checked: !note.checked }) : undefined,
      move: note.due && !note.due.includes('/') ? date => currentNote(note) && !!ctx.calendar?.events?.rescheduleNote(note.id, note.due, date + note.due.slice(10)) : undefined,
    }, copies)
  }
  const members = new Map(calendar?.members.map(m => [m.path, m]))
  const tables = new Map(databases.map(db => [db.path, db]))
  tables.set(path, self)
  const overlays = (calendar?.overlays ?? []).filter(o => o.origin === 'ics')
  for (const db of [...tables.values(), ...overlays]) {
    const readonly = 'origin' in db
    const member = members.get(db.path)
    const source = db.path === path ? 'self' : 'db:' + db.path
    const direct = selected.has(source) && !readonly
    if (!direct && !(tasks && member?.checkboxCol) && !(events && (member || readonly))) continue
    const fields = direct ? spec.mappings?.find(m => m.source === source) : undefined
    const column = (role: 'title' | 'date' | 'done', fallback?: string) => {
      const id = fields?.[role]
      if (!id) return fallback
      if (fieldChoices(db, role).some(c => c.id === id)) return id
      // Never redirect writes to a different column when a mapping goes stale.
      unavailable.add(source)
      return undefined
    }
    const title = column('title')
    const check = tasks && member?.checkboxCol || column('done', member?.checkboxCol ?? fieldChoices(db, 'done')[0]?.id)
    const date = events && member?.dateCol || column('date', member?.dateCol ?? fieldChoices(db, 'date')[0]?.id)
    for (const row of db.rows) {
      const raw = date ? row.cells[date] : null
      const done = check ? row.cells[check] : undefined
      const task = !readonly && !!member?.checkboxCol
      const event = events && !!(member || readonly) && !hidden.has(db.path) && !!dateFields(member?.dateCol ? row.cells[member.dateCol] : raw).day
      const via = [
        ...(tasks && task ? ['tasks'] : []), ...(events && event ? ['calendar'] : []),
        ...(direct ? [source] : []),
      ]
      const copies = via.length
      if (!copies) continue
      // Folder views use the note path as the row ID, including across different .db files.
      const key = !readonly && db.kind === 'notes' ? JSON.stringify(['page', row.id])
        : JSON.stringify([readonly ? 'ics' : 'row', db.path, row.id])
      add({
        key, title: title && typeof row.cells[title] === 'string' ? String(row.cells[title]) : row.name, ...dateFields(raw),
        source: via[0], via,
        done: check ? done === true : undefined,
        toggle: !readonly && db.kind === 'table' && check ? () => !!ctx.databases?.setCell(db.path, row.id, check, done === true ? undefined : true, { value: done }) : undefined,
        move: !readonly && db.kind === 'table' && date && (member?.dateCol === date || !!fields?.date) && typeof raw === 'string' && dateFields(raw).day && !raw.includes('/')
          ? next => !!ctx.databases?.setCell(db.path, row.id, date, next + raw.slice(10), { value: raw }) : undefined,
        open: db === self ? () => open(row.id) : undefined,
      }, copies)
    }
  }
  for (const source of selected) {
    if (source === 'self' || source === 'tasks' || source === 'calendar') continue
    if (source.startsWith('db:')) {
      if (!inputs.ready || !tables.has(source.slice(3)) || source.slice(3) === path) unavailable.add(source)
      continue
    }
    const rows = feeds.get(source)
    if (!rows) { unavailable.add(source); continue }
    for (const row of rows) add({
      key: JSON.stringify([source, row.id]), title: row.title,
      ...dateFields(row.date), done: row.done, source, via: [source], ...feedActions(row),
    })
  }
  return { items: [...result.values()].filter(r => !spec.unfinished || !r.done), duplicates, unavailable }
}
