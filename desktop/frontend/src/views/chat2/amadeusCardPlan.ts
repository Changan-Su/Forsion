/**
 * 日程 / 待办卡与笔记卡的排布(宿主核心工具卡,同白板卡那条路:工具行照旧留着,卡排在那段工具末尾)。
 * 只从 toolEvents 的参数和结果里读(历史重载后照样还原);不引宿主模块,单测在 node 里直接跑。
 *  - 日程:一条消息一张卡,挂在最后一次成功的 amadeus_create_event / edit_event / delete_event 之后;
 *    同一行(日历 + 行 id)建了又改 / 删的合成一行(改 = 改后的样子,删 = 删除线);多行超过 5 条在卡里折叠。
 *  - 笔记:每个路径一张,挂在这条消息里对它最后一次成功的 amadeus_write_note 之后;路径以回执 `Saved note <rel>.` 为准。
 * 成功的判据按回执整段解析:create 要有回执末尾的 `id=`,edit / delete 要是 `Updated event <id> in "…".` /
 * `Deleted event <id> from "…".` 且 id 和参数一致;没跑完、出错、对不上的保持通用记录。
 * 每个字段分「已知 / 确认为空 / 未知」:宿主补全只填未知的,只有确认日期格为空才显示「待办 · 未排期」。
 */
import type { ToolEvent } from '../../types'
import { isInflightTool } from '../../tangu/inflightTool'

/** set = the value is known; empty = confirmed blank (no date / no end); unknown = only the host can tell. */
export type FieldState = 'set' | 'empty' | 'unknown'

export interface EventRowSpec {
  /** Row identity inside the message: calendar + row id (two tables can both have a row `legacy`). */
  key: string
  /** Row id (create: from the receipt's trailing `id=`; edit / delete: the eventId the receipt confirms). */
  id: string
  /** Calendar as the call named it (`calendar` argument), else the receipt's display name. */
  calendar?: string
  /** The receipt's display name (`cal.db.name`): the same table gives the same name whatever the call passed. */
  calName?: string
  title?: string
  start?: string
  end?: string
  startState: FieldState
  endState: FieldState
  done?: boolean
  deleted: boolean
  /** No create for this row in this message: the card may fill unknown fields from the calendar (never marks it deleted). */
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

/** `ident` = the card's identity inside its message (stable while later calls move the anchor): fold state keys on it. */
export type AmadeusCardSpec = { kind: 'events'; ident: string; spec: EventCardSpec } | { kind: 'note'; ident: string; spec: NoteCardSpec }

const EVENT_TOOLS = new Set(['amadeus_create_event', 'amadeus_edit_event', 'amadeus_delete_event'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/
/** Row ids the tools write (`dbId()` = base36, host rows `row_<nano>`); anything else in an `id=` slot is not trusted. */
const ID_SRC = '[A-Za-z0-9_-]{1,64}'
const ID_RE = new RegExp(`^${ID_SRC}$`)
const VALUE_SRC = '\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2})?(?:/\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2})?)?'
/** The only text a create receipt may carry after its id: the past-start note (one line). */
const PAST_NOTE_SRC = `(?:\\nNote: this (?:start|date) \\(${VALUE_SRC}\\) is already in the past: [^\\n]*)?`
const CREATE_TAIL = new RegExp(`(?:\\. |; it shows in the user's to-do list\\. )id=(${ID_SRC})${PAST_NOTE_SRC}$`)
const UPDATE_RE = new RegExp(`^Updated event (${ID_SRC}) in "([^\\n]*)"\\.${PAST_NOTE_SRC}$`)
const DELETE_RE = new RegExp(`^Deleted event (${ID_SRC}) from "([^\\n]*)"\\.$`)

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
/** Same as the tool's optStr: missing / null = undefined, else trimmed (blank = explicit clear). */
const optStr = (v: unknown): string | undefined => (v == null ? undefined : String(v).trim())
/** Same as the tool's optBool: the model sometimes writes true / false as strings. */
const optBool = (v: unknown): boolean | undefined => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined)
const dayOnly = (d: string): string => d.split('T')[0]
/** The day exists in that month (`2026-02-31` does not; `new Date` would roll it into March). Same check as the host's
 *  calDate isRealDate, kept here so the plan stays free of host modules. */
const isRealDate = (d: string): boolean => {
  const [y, m, day] = dayOnly(d).split('-').map(Number)
  const at = new Date(y, m - 1, day)
  return at.getFullYear() === y && at.getMonth() === m - 1 && at.getDate() === day
}

/** `start[/end]` → parts; anything else → null (receipt text we do not recognise). */
function splitDate(value: string): { start: string; end?: string } | null {
  const [start, end, extra] = value.split('/')
  if (extra !== undefined || !DATE_RE.test(start)) return null
  if (end !== undefined && !DATE_RE.test(end)) return null
  return { start, end }
}

export const rowKey = (calendar: string | undefined, id: string): string => `${calendar ?? ''}\u0000${id}`

export interface CreateReceipt {
  id: string
  /** Fields below are only present when the receipt splits one way only. */
  title?: string
  calendar?: string
  /** null = `(no date)`. */
  date?: { start: string; end?: string } | null
  done?: boolean
}

/** Parse a create receipt: `Created event "<title>" (<start[/end]>[, done]) in "<cal>". id=<id>[\nNote: …]` or
 *  `Created to-do "<title>" (no date[, done]) in "<cal>"; it shows in the user's to-do list. id=<id>`.
 *  The id comes from the receipt's own tail; title / calendar / date only when the text splits one way. */
export function parseCreateReceipt(result: string, title?: string): CreateReceipt | null {
  const text = result.trim()
  const kind = /^Created (event|to-do) "/.exec(text)
  if (!kind) return null
  const tail = CREATE_TAIL.exec(text)
  if (!tail) return null
  const todo = kind[1] === 'to-do'
  if (todo !== tail[0].startsWith(';')) return null
  const id = tail[1]
  const head = text.slice(kind[0].length, tail.index) // `<title>" (<when>) in "<cal>"`
  if (!head.endsWith('"')) return { id }
  const whenSrc = todo ? 'no date(?:, done)?' : `${VALUE_SRC}(?:, done)?`
  const sep = new RegExp(`" \\((${whenSrc})\\) in "`, 'g')
  const pick = (m: RegExpExecArray): CreateReceipt => {
    const [when, flag] = m[1].split(', ')
    return {
      id, title: head.slice(0, m.index), calendar: head.slice(m.index + m[0].length, -1) || undefined,
      date: when === 'no date' ? null : splitDate(when) ?? undefined, done: flag === 'done' ? true : undefined,
    }
  }
  // The title the call passed decides the split when the receipt starts with it.
  if (title !== undefined && head.startsWith(`${title}"`)) {
    sep.lastIndex = title.length
    const m = sep.exec(head)
    if (m && m.index === title.length) return pick(m)
  }
  sep.lastIndex = 0
  const all = [...head.matchAll(sep)]
  if (all.length === 1) return pick(all[0] as RegExpExecArray)
  return { id } // several ways to read it (or none): only the id is certain
}

/** `Saved note <path>.` (the whole result); the path must be one the host reads the same way the tool wrote it. */
export function parseNoteReceipt(result: string): string | null {
  const m = /^Saved note ([^\n]+)\.$/.exec(result.trim())
  return m && validNotePath(m[1]) ? m[1] : null
}

/** Relative, `/`-separated, no empty / `.` / `..` segment, no backslash (the host's pageFileName splits on both). */
export function validNotePath(path: string): boolean {
  if (!path || path !== path.trim() || /[\\\n\r\0]/.test(path) || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/** Which tool call is followed by which card (call id → card). See the file head for the rules. */
export function planAmadeusCards(events: ToolEvent[] | undefined): Map<string, AmadeusCardSpec> {
  const rows = new Map<string, EventRowSpec>()
  let lastEvent: string | null = null
  const notes = new Map<string, { last: string; spec: NoteCardSpec }>()
  for (const ev of events ?? []) {
    if (ev.name === 'amadeus_write_note') {
      if (!succeeded(ev)) continue
      const path = parseNoteReceipt(ev.result || '')
      if (!path) continue
      const content = str(argsOf(ev).content)
      notes.delete(path) // re-insert: the card order follows the last write
      notes.set(path, { last: ev.id, spec: { path, ...(content !== undefined ? { content } : {}) } })
      continue
    }
    if (!EVENT_TOOLS.has(ev.name) || !succeeded(ev)) continue
    const a = argsOf(ev)
    const result = (ev.result || '').trim()
    const argCal = optStr(a.calendar) || undefined
    const allDay = optBool(a.allDay) === true
    const norm = (d: string): string => (allDay ? dayOnly(d) : d)
    if (ev.name === 'amadeus_create_event') {
      const title = a.title === undefined ? undefined : String(a.title)
      const r = parseCreateReceipt(result, title)
      if (!r) continue
      const calendar = argCal ?? r.calendar
      const key = rowKey(r.calendar ?? argCal, r.id)
      const row: EventRowSpec = {
        key, id: r.id, calendar, ...(r.calendar ? { calName: r.calendar } : {}), title: r.title ?? (r.date !== undefined ? title : undefined),
        startState: 'unknown', endState: 'unknown', deleted: false, partial: false, last: 'create',
      }
      if (r.date === null) Object.assign(row, { startState: 'empty', endState: 'empty' })
      else if (r.date) Object.assign(row, { start: r.date.start, end: r.date.end, startState: 'set', endState: r.date.end ? 'set' : 'empty' })
      if (r.done) row.done = true
      if (r.date === undefined) row.partial = true // the receipt did not split: the rest is the host's to tell
      rows.delete(key)
      rows.set(key, row)
      lastEvent = ev.id
      continue
    }
    const argId = optStr(a.eventId)
    if (!argId || !ID_RE.test(argId)) continue
    if (ev.name === 'amadeus_delete_event') {
      const m = DELETE_RE.exec(result)
      if (!m || m[1] !== argId) continue // the receipt names another row: not this call's card
      const calName = m[2] || undefined
      const key = rowKey(calName ?? argCal, argId)
      const prev = rows.get(key)
      rows.delete(key)
      rows.set(key, { ...(prev ?? { key, id: argId, startState: 'unknown', endState: 'unknown', partial: true }), calendar: argCal ?? prev?.calendar ?? calName, ...(calName ? { calName } : {}), deleted: true, last: 'delete' })
      lastEvent = ev.id
      continue
    }
    const m = UPDATE_RE.exec(result)
    if (!m || m[1] !== argId) continue
    const calName = m[2] || undefined
    const key = rowKey(calName ?? argCal, argId)
    const prev = rows.get(key)
    const row: EventRowSpec = { ...(prev ?? { key, id: argId, startState: 'unknown', endState: 'unknown', partial: true }), calendar: argCal ?? prev?.calendar ?? calName, ...(calName ? { calName } : {}), deleted: false, last: 'edit' }
    if (a.title !== undefined) row.title = String(a.title)
    const start = optStr(a.start)
    const end = optStr(a.end)
    if (start === '') {
      Object.assign(row, { start: undefined, end: undefined, startState: 'empty', endState: 'empty' })
    } else if (start !== undefined) {
      // Same rule as the tool: allDay drops the time first; no end argument keeps the row's end (time dropped too).
      const s = norm(start)
      if (DATE_RE.test(s)) {
        row.start = s
        row.startState = 'set'
        if (end !== undefined) {
          const e = end ? norm(end) : ''
          Object.assign(row, e && DATE_RE.test(e) ? { end: e, endState: 'set' } : e ? { end: undefined, endState: 'unknown' } : { end: undefined, endState: 'empty' })
        } else if (row.endState === 'set' && row.end) {
          row.end = norm(row.end)
        }
      } else {
        Object.assign(row, { start: undefined, end: undefined, startState: 'unknown', endState: 'unknown' })
      }
    } else if (end !== undefined && row.startState !== 'empty') {
      // The tool keeps the start and only replaces the end (no allDay on this path).
      Object.assign(row, !end ? { end: undefined, endState: 'empty' } : DATE_RE.test(end) ? { end, endState: 'set' } : { end: undefined, endState: 'unknown' })
    }
    const done = optBool(a.done)
    if (done !== undefined) row.done = done
    rows.delete(key)
    rows.set(key, row)
    lastEvent = ev.id
  }
  const plan = new Map<string, AmadeusCardSpec>()
  if (lastEvent && rows.size) plan.set(lastEvent, { kind: 'events', ident: 'events', spec: { rows: [...rows.values()] } })
  for (const { last, spec } of notes.values()) plan.set(last, { kind: 'note', ident: `note:${spec.path}`, spec })
  return plan
}

/** Each call id yields its card once per message render, however often the id sits in the segments
 *  (an old child-session stream could list it three times in one segment). Make one per render. */
export function onceEach<T>(of: (ev: ToolEvent) => T | undefined): (ev: ToolEvent) => T | undefined {
  const used = new Set<string>()
  return (ev) => {
    const v = of(ev)
    if (v === undefined || used.has(ev.id)) return undefined
    used.add(ev.id)
    return v
  }
}

/** Day key (`YYYY-MM-DD`) to open the calendar at, or null for a to-do without a date / an unknown or impossible date. */
export const rowDay = (row: Pick<EventRowSpec, 'start'>): string | null => (row.start && isRealDate(row.start) ? dayOnly(row.start) : null)

const TEXT_CAP = 160
/** Display text cap (titles, names): the full value still drives navigation. */
export const clip = (s: string, n = TEXT_CAP): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
export const noteName = (path: string): string => clip((path.split('/').pop() || path).replace(/\.md$/i, ''))
export const noteFolder = (path: string): string => clip(path.split('/').slice(0, -1).join('/'))

const PREVIEW_SCAN = 4096
const PREVIEW_LINE = 240

/** Remove `<!-- … -->` marks in one pass (an unclosed one drops the rest). */
function stripComments(s: string): string {
  let out = ''
  let i = 0
  for (;;) {
    const open = s.indexOf('<!--', i)
    if (open < 0) return out + s.slice(i)
    out += s.slice(i, open)
    const close = s.indexOf('-->', open + 4)
    if (close < 0) return out
    i = close + 3
  }
}

/** First few lines of plain text: no frontmatter, no `<!-- … -->` marks, no code fences, light markdown syntax stripped.
 *  Bounded: only the first 4 KB are scanned and each line is cut to 240 characters before any pattern runs. */
export function notePreview(content: string | undefined, maxLines = 3): string[] {
  if (!content) return []
  let body = content.slice(0, PREVIEW_SCAN).replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  if (body.startsWith('---\n')) {
    const close = body.indexOf('\n---', 3)
    body = close < 0 ? '' : body.slice(close + 4).replace(/^[^\n]*\n?/, '')
  }
  body = stripComments(body)
  const out: string[] = []
  let fenced = false
  for (const full of body.split('\n')) {
    const raw = full.slice(0, PREVIEW_LINE)
    if (/^\s{0,3}```/.test(raw)) { fenced = !fenced; continue }
    if (fenced) continue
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
const sameDay = (a: string, b: string): boolean => dayOnly(a) === dayOnly(b)
const realTime = (d: string): boolean => { const t = hhmm(d); if (!t) return true; const [h, m] = t.split(':').map(Number); return h < 24 && m < 60 }
const real = (d: string): boolean => DATE_RE.test(d) && isRealDate(d) && realTime(d)

/** The row's time line in the interface language: `12月20日 周六 14:00–15:00` / `Sat, Dec 20 · All day` / across days
 *  `12月20日 22:00 – 12月21日 01:00`; confirmed no date → `待办 · 未排期`; unknown → ''; a date that does not exist
 *  (`2026-02-31`) is shown as written, not rolled into the next month. */
export function eventWhen(row: Pick<EventRowSpec, 'start' | 'end' | 'startState' | 'endState'>, t: T, fmt: { date: (d: string) => string; weekday: (d: string) => string }): string {
  if (row.startState === 'empty') return t('eventcard.undated')
  if (row.startState !== 'set' || !row.start) return ''
  const start = row.start
  const end = row.endState === 'set' ? row.end : undefined
  if (!real(start) || (end && !real(end))) return end ? `${start}/${end}` : start
  const day = (d: string): string => fmt.date(dayOnly(d))
  const dayW = (d: string): string => t('eventcard.dayWeek', { day: day(d), week: fmt.weekday(dayOnly(d)) })
  const allDay = !start.includes('T') && !(end ?? '').includes('T')
  if (allDay) {
    const span = end && !sameDay(start, end) ? `${day(start)} – ${day(end)}` : dayW(start)
    return `${span} · ${t('eventcard.allDay')}`
  }
  // A timed range with a date-only side: the calendar places a date-only side at midnight.
  const clock = (d: string): string => hhmm(d) || '00:00'
  if (!end) return `${dayW(start)} ${clock(start)}`
  if (sameDay(start, end)) return end.includes('T') ? `${dayW(start)} ${clock(start)}–${hhmm(end)}` : `${dayW(start)} ${clock(start)}`
  const side = (d: string): string => (d.includes('T') ? `${day(d)} ${hhmm(d)}` : day(d))
  return `${side(start)} – ${side(end)}`
}
