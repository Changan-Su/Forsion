/**
 * 日程 / 待办卡与笔记卡的排布(宿主核心工具卡,同白板卡那条路:工具行照旧留着,卡排在那段工具末尾)。
 * 只从 toolEvents 的参数和结果里读(历史重载后照样还原);不引宿主模块,单测在 node 里直接跑。
 *  - 日程:一条消息一张卡,挂在最后一次成功的 amadeus_create_event / edit_event / delete_event 之后;
 *    同一个 id 建了又改 / 删的合成一行(改 = 改后的样子,删 = 删除线);多行超过 5 条在卡里折叠。
 *  - 笔记:每个路径一张,挂在这条消息里对它最后一次成功的 amadeus_write_note 之后;路径以回执 `Saved note <rel>.` 为准。
 * 成功的判据按回执:create 要有 `id=`,edit / delete 要是 `Updated event` / `Deleted event`;没跑完、出错的保持通用记录。
 */
import type { ToolEvent } from '../../types'
import { isInflightTool } from '../../tangu/inflightTool'

export interface EventRowSpec {
  /** Row id (create: from the receipt's `id=`; edit / delete: the eventId argument). */
  id: string
  /** Calendar display name, from the receipt (args as a fallback). */
  calendar?: string
  title?: string
  /** start / end are both known (a create in this message, or an edit that set the date fully); otherwise `start` may be
   *  known alone and the rest is only what the host can read. */
  dateKnown: boolean
  start?: string
  end?: string
  done?: boolean
  deleted: boolean
  /** No create for this row in this message: the card may fill missing fields from the calendar (never marks it deleted). */
  partial: boolean
  /** The last tool that touched the row: create / edit / delete. */
  last: 'create' | 'edit' | 'delete'
}

export interface EventCardSpec { rows: EventRowSpec[] }

export interface NoteCardSpec {
  path: string
  /** Body the model wrote (the last successful write's `content`), if it passed one. */
  content?: string
}

export type AmadeusCardSpec = { kind: 'events'; spec: EventCardSpec } | { kind: 'note'; spec: NoteCardSpec }

const EVENT_TOOLS = new Set(['amadeus_create_event', 'amadeus_edit_event', 'amadeus_delete_event'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/

const succeeded = (ev: ToolEvent): boolean => ev.done && !ev.isError && !ev.parked && !isInflightTool(ev) && !/^Error[:\s]/i.test(ev.result || '')

function argsOf(ev: ToolEvent): Record<string, unknown> {
  try {
    const v = JSON.parse(ev.arguments || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch {
    return {}
  }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

/** `start[/end]` → parts; anything else → null (receipt text we do not recognise). */
function splitDate(value: string): { start: string; end?: string } | null {
  const [start, end] = value.split('/')
  if (!DATE_RE.test(start)) return null
  return { start, end: end && DATE_RE.test(end) ? end : undefined }
}
const dayOnly = (d: string | undefined): string | undefined => d?.split('T')[0]

/** Parse a create receipt: `Created event "<title>" (<start[/end]>[, done]) in "<cal>". id=<id>…` or
 *  `Created to-do "<title>" (no date[, done]) in "<cal>"; … id=<id>`. Loose: the id is required, the rest is best effort. */
export function parseCreateReceipt(result: string, title?: string): { id: string; calendar?: string; date?: { start: string; end?: string } | null; done?: boolean } | null {
  const text = result.trim()
  if (!/^Created (event|to-do) "/.test(text)) return null
  // The title may hold quotes or `id=`: cut the exact title off first, then read the rest.
  const head = /^Created (?:event|to-do) "/.exec(text)![0]
  let rest = title !== undefined && text.startsWith(`${head}${title}" `) ? text.slice(head.length + title.length + 2) : null
  if (rest === null) {
    const m = /" (\((?:no date|\d{4}-)[^)]*\) in ")/.exec(text)
    rest = m ? text.slice(m.index + 2) : text
  }
  const ids = [...rest.matchAll(/\bid=([^\s,;]+?)(?=[.,;]?(?:\s|$))/g)]
  const id = ids.length ? ids[ids.length - 1][1] : undefined
  if (!id) return null
  const m = /^\(([^)]*)\) in "([\s\S]*?)"[.;]/.exec(rest)
  if (!m) return { id }
  const [when, ...flags] = m[1].split(', ')
  return { id, calendar: m[2] || undefined, date: when === 'no date' ? null : splitDate(when) ?? undefined, done: flags.includes('done') ? true : undefined }
}

const calendarOf = (result: string, word: 'in' | 'from'): string | undefined => {
  const m = new RegExp(`\\s${word} "([\\s\\S]*?)"\\.(?:\\s|$)`).exec(result)
  return m ? m[1] || undefined : undefined
}

/** Which tool call is followed by which card (call id → card). See the file head for the rules. */
export function planAmadeusCards(events: ToolEvent[] | undefined): Map<string, AmadeusCardSpec> {
  const rows = new Map<string, EventRowSpec>()
  let lastEvent: string | null = null
  const notes = new Map<string, { last: string; spec: NoteCardSpec }>()
  for (const ev of events ?? []) {
    if (ev.name === 'amadeus_write_note') {
      if (!succeeded(ev)) continue
      const m = /^Saved note (.+?)\.?\s*$/.exec((ev.result || '').trim().split('\n')[0])
      if (!m) continue
      const path = m[1].trim()
      const content = str(argsOf(ev).content)
      notes.delete(path) // re-insert: the card order follows the last write
      notes.set(path, { last: ev.id, spec: { path, ...(content !== undefined ? { content } : {}) } })
      continue
    }
    if (!EVENT_TOOLS.has(ev.name) || !succeeded(ev)) continue
    const a = argsOf(ev)
    const result = (ev.result || '').trim()
    if (ev.name === 'amadeus_create_event') {
      const title = str(a.title)
      const r = parseCreateReceipt(result, title)
      if (!r) continue
      // The receipt's date is what was written (allDay already applied); the arguments are only a fallback.
      const argStart = str(a.start)
      const date = r.date !== undefined ? r.date : argStart ? splitDate(str(a.end) ? `${argStart}/${str(a.end)}` : argStart) ?? undefined : undefined
      rows.delete(r.id)
      rows.set(r.id, {
        id: r.id, calendar: r.calendar ?? str(a.calendar), title, dateKnown: date !== undefined,
        start: date ? date.start : undefined, end: date ? date.end : undefined,
        done: r.done ?? (bool(a.done) === true ? true : undefined), deleted: false, partial: false, last: 'create',
      })
      lastEvent = ev.id
      continue
    }
    const id = str(a.eventId)
    if (!id) continue
    if (ev.name === 'amadeus_delete_event') {
      if (!/^Deleted event /.test(result)) continue
      const prev = rows.get(id)
      rows.delete(id)
      rows.set(id, { ...(prev ?? { id, dateKnown: false, partial: true }), calendar: calendarOf(result, 'from') ?? prev?.calendar ?? str(a.calendar), deleted: true, last: 'delete' })
      lastEvent = ev.id
      continue
    }
    if (!/^Updated event /.test(result)) continue
    const prev = rows.get(id)
    const row: EventRowSpec = { ...(prev ?? { id, dateKnown: false, partial: true }), deleted: false, last: 'edit' }
    row.calendar = calendarOf(result, 'in') ?? row.calendar ?? str(a.calendar)
    if (str(a.title) !== undefined) row.title = str(a.title)
    const start = str(a.start)
    const end = str(a.end)
    const allDay = bool(a.allDay) === true
    if (start === '') {
      Object.assign(row, { dateKnown: true, start: undefined, end: undefined })
    } else if (start !== undefined && DATE_RE.test(start)) {
      // Same rule as the tool: no end argument keeps the row's end. The end of a row we never saw is unknown,
      // so the range is only known after a create in this message or an explicit end.
      const nextEnd = end !== undefined ? (end || undefined) : row.dateKnown ? row.end : undefined
      row.start = allDay ? dayOnly(start) : start
      row.end = nextEnd && DATE_RE.test(nextEnd) ? (allDay ? dayOnly(nextEnd) : nextEnd) : undefined
      row.dateKnown = row.dateKnown || end !== undefined
    } else if (end !== undefined && row.dateKnown && row.start) {
      row.end = end && DATE_RE.test(end) ? end : undefined
    }
    const done = bool(a.done)
    if (done !== undefined) row.done = done
    rows.delete(id)
    rows.set(id, row)
    lastEvent = ev.id
  }
  const plan = new Map<string, AmadeusCardSpec>()
  if (lastEvent && rows.size) plan.set(lastEvent, { kind: 'events', spec: { rows: [...rows.values()] } })
  for (const { last, spec } of notes.values()) plan.set(last, { kind: 'note', spec })
  return plan
}

/** Day key (`YYYY-MM-DD`) to open the calendar at, or null for a to-do without a date / an unknown date. */
export const rowDay = (row: Pick<EventRowSpec, 'start'>): string | null => dayOnly(row.start) ?? null

export const noteName = (path: string): string => (path.split('/').pop() || path).replace(/\.md$/i, '')
export const noteFolder = (path: string): string => path.split('/').slice(0, -1).join('/')

/** First few lines of plain text: no frontmatter, no `<!-- … -->` marks, light markdown syntax stripped. */
export function notePreview(content: string | undefined, maxLines = 3): string[] {
  if (!content) return []
  let body = content.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  body = body.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
  body = body.replace(/<!--[\s\S]*?-->/g, '')
  body = body.replace(/^```[^\n]*\n[\s\S]*?(?:\n```|$)/gm, '')
  const out: string[] = []
  for (const raw of body.split('\n')) {
    const line = raw
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/\s+\^[A-Za-z0-9-]+\s*$/, '')
      .trim()
    if (!line || /^([-*_])\1{2,}$/.test(line)) continue
    out.push(line)
    if (out.length >= maxLines) break
  }
  return out
}

type T = (key: string, vars?: Record<string, string | number>) => string
const hhmm = (d: string): string => d.split('T')[1] ?? ''
const sameDay = (a: string, b: string): boolean => a.split('T')[0] === b.split('T')[0]

/** The row's time line in the interface language: `12月20日 周六 14:00–15:00` / `Sat, Dec 20 · All day` / across days
 *  `12月20日 22:00 – 12月21日 01:00`; to-do without a date → `待办 · 未排期`; unknown → ''. */
export function eventWhen(row: Pick<EventRowSpec, 'start' | 'end' | 'dateKnown'>, t: T, fmt: { date: (d: string) => string; weekday: (d: string) => string }): string {
  if (!row.start) return row.dateKnown ? t('eventcard.undated') : ''
  const { start, end } = row
  const day = (d: string): string => fmt.date(d.split('T')[0])
  const dayW = (d: string): string => t('eventcard.dayWeek', { day: day(d), week: fmt.weekday(d.split('T')[0]) })
  const allDay = !start.includes('T') && !(end ?? '').includes('T')
  if (allDay) {
    const span = end && !sameDay(start, end) ? `${day(start)} – ${day(end)}` : dayW(start)
    return `${span} · ${t('eventcard.allDay')}`
  }
  if (!end) return `${dayW(start)} ${hhmm(start) || t('eventcard.allDay')}`
  if (sameDay(start, end)) return `${dayW(start)} ${hhmm(start)}–${hhmm(end) || ''}`.replace(/–$/, '')
  const side = (d: string): string => (d.includes('T') ? `${day(d)} ${hhmm(d)}` : day(d))
  return `${side(start)} – ${side(end)}`
}
