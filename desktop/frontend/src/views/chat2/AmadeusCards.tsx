/**
 * 聊天里的日程 / 待办卡与笔记卡(宿主核心工具卡,排布见 ./amadeusCardPlan;外框同白板卡、插件卡:.sketch-card)。
 *  - 日程卡:一行 = 日历里一条的缩小版(勾选框或日历色点、标题、时间、所在日历);改 = 改后的样子,删 = 删除线 +「已删除」、
 *    不能打开。超过 5 行折叠成「还有 N 条」。点一行 /「在日历中查看」= 打开日历 Space 停在那天、高亮那条(没装 / 没启用日历的端不画)。
 *  - 笔记卡:笔记名、文件夹、正文开头几行纯文字;点了在笔记里打开(没有笔记库的端不画打开)。
 * 只改了一部分字段的行(这条消息里没建过)去日历里按 id 补全;读不到就只显示参数里有的,不显示成「已删除」或空卡。
 */
import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Check, FileText } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { formatDate, formatDateName, toDate } from '../../format/time'
import { eventWhen, noteFolder, noteName, notePreview, rowDay, type AmadeusCardSpec, type EventCardSpec, type EventRowSpec, type NoteCardSpec } from './amadeusCardPlan'
import type { CalLookup } from '../../amadeus/chatCardHost'
import '../../components/PluginToolCard.css'
import './AmadeusCards.css'

registerMessages({
  'eventcard.title': { zh: '日程', en: 'Calendar' },
  'eventcard.untitled': { zh: '一条日程', en: 'An event' },
  'eventcard.undated': { zh: '待办 · 未排期', en: 'To-do · No date' },
  'eventcard.allDay': { zh: '全天', en: 'All day' },
  'eventcard.dayWeek': { zh: '{day} {week}', en: '{week}, {day}' },
  'eventcard.deleted': { zh: '已删除', en: 'Deleted' },
  'eventcard.done': { zh: '已完成', en: 'Done' },
  'eventcard.more': { zh: '还有 {n} 条', en: '{n} more' },
  'eventcard.less': { zh: '收起', en: 'Show less' },
  'eventcard.open': { zh: '在日历中查看', en: 'View in calendar' },
  'notecard.title': { zh: '笔记', en: 'Note' },
  'notecard.open': { zh: '打开', en: 'Open' },
  'notecard.root': { zh: '笔记库根目录', en: 'Vault root' },
})

const FOLD_AT = 5

type Host = typeof import('../../amadeus/chatCardHost')
let hostP: Promise<Host> | null = null
const loadHost = (): Promise<Host> => (hostP ??= import('../../amadeus/chatCardHost'))

function useHost(): Host | null {
  const [host, setHost] = useState<Host | null>(null)
  useEffect(() => {
    let live = true
    loadHost().then((h) => { if (live) setHost(h) }, () => {})
    return () => { live = false }
  }, [])
  return host
}

const fmt = {
  date: (d: string): string => formatDate(d),
  weekday: (d: string): string => { const at = toDate(d); return at ? formatDateName(at, 'weekdayShort') : '' },
}

/** A row merged with what the calendar has for it (only fields the message did not set; never `deleted`). */
function filled(row: EventRowSpec, lookup: CalLookup | null): EventRowSpec {
  const live = !row.deleted && row.partial ? lookup?.rows.get(row.id) : undefined
  if (!live) return row
  return {
    ...row,
    title: row.title ?? live.title,
    calendar: row.calendar ?? live.calendar,
    // The calendar's own date wins for a partial row: the message only knew part of it.
    ...(row.dateKnown ? {} : { start: live.start, end: live.end, dateKnown: true }),
    done: row.done ?? live.done,
  }
}

function EventRowView({ row, color, canOpen, onOpen }: { row: EventRowSpec; color?: string; canOpen: boolean; onOpen: () => void }) {
  const { t } = useI18n()
  const when = eventWhen(row, t, fmt)
  const todo = !row.start && row.dateKnown
  const title = row.title || t('eventcard.untitled')
  const body = (
    <>
      {todo || row.done !== undefined
        ? <span className={`amc-check${row.done ? ' on' : ''}`} aria-label={row.done ? t('eventcard.done') : undefined} role={row.done ? 'img' : undefined}>{row.done ? <Check size={10} strokeWidth={3} /> : null}</span>
        : <span className="amc-dot" style={color ? { background: color } : undefined} />}
      <span className="amc-main">
        <span className={`amc-name${row.deleted ? ' struck' : ''}${row.done ? ' done' : ''}`}>{title}</span>
        {(when || row.calendar) && (
          <span className="amc-meta">
            {when && <span className="amc-when">{when}</span>}
            {when && row.calendar && <span className="amc-sep">·</span>}
            {row.calendar && <span className="amc-cal">{(todo || row.done !== undefined) && color ? <i className="amc-dot sm" style={{ background: color }} /> : null}{row.calendar}</span>}
          </span>
        )}
      </span>
      {row.deleted && <span className="amc-badge">{t('eventcard.deleted')}</span>}
    </>
  )
  return canOpen && !row.deleted
    ? <button type="button" className="amc-row" data-event-row={row.id} data-event-last={row.last} onClick={onOpen}>{body}</button>
    : <div className="amc-row" data-event-row={row.id} data-event-last={row.last} data-event-deleted={row.deleted || undefined}>{body}</div>
}

function EventCard({ spec }: { spec: EventCardSpec }) {
  const { t } = useI18n()
  const host = useHost()
  const [lookup, setLookup] = useState<CalLookup | null>(null)
  const [unfold, setUnfold] = useState(false)
  const partialKey = spec.rows.filter((r) => r.partial && !r.deleted).map((r) => r.id).join(',')
  useEffect(() => {
    if (!host) return
    return host.watchCalendarRows(partialKey ? partialKey.split(',') : [], setLookup)
  }, [host, partialKey])
  const rows = useMemo(() => spec.rows.map((r) => filled(r, lookup)), [spec.rows, lookup])
  const canOpen = !!host?.calendarOpenable()
  const shown = unfold || rows.length <= FOLD_AT ? rows : rows.slice(0, FOLD_AT)
  const first = rows.find((r) => !r.deleted)
  const open = (r: EventRowSpec): void => { host?.openCalendarAt(rowDay(r), r.id) }
  return (
    <div className="sketch-card plugin-tool-card amc-card" data-event-card={rows.length}>
      <div className="sketch-card-head">
        <span className="sketch-card-title"><CalendarDays size={12} className="amc-head-ic" />{t('eventcard.title')}</span>
      </div>
      <div className="plugin-tool-card-body inline amc-body">
        <div className="amc-rows">
          {shown.map((r) => <EventRowView key={r.id} row={r} color={r.calendar ? lookup?.colors.get(r.calendar) : undefined} canOpen={canOpen} onOpen={() => open(r)} />)}
        </div>
        {(rows.length > FOLD_AT || (canOpen && first)) && (
          <div className="amc-foot">
            {rows.length > FOLD_AT && (
              <button type="button" className="amc-link" data-event-fold onClick={() => setUnfold((v) => !v)}>
                {unfold ? t('eventcard.less') : t('eventcard.more', { n: rows.length - FOLD_AT })}
              </button>
            )}
            {canOpen && first && <button type="button" className="amc-link amc-open" data-event-open onClick={() => open(first)}>{t('eventcard.open')}</button>}
          </div>
        )}
      </div>
    </div>
  )
}

function NoteCard({ spec }: { spec: NoteCardSpec }) {
  const { t } = useI18n()
  const host = useHost()
  // A leading heading that only repeats the note name is not preview text.
  const lines = useMemo(() => { const l = notePreview(spec.content, 4); return (l[0] === noteName(spec.path) ? l.slice(1) : l).slice(0, 3) }, [spec.content, spec.path])
  const canOpen = !!host?.notesOpenable()
  const folder = noteFolder(spec.path)
  const open = (): void => { host?.openNoteFromChat(spec.path) }
  const body = (
    <>
      <span className="amc-note-head">
        <FileText size={14} className="amc-note-ic" />
        <span className="amc-name">{noteName(spec.path)}</span>
      </span>
      <span className="amc-meta amc-note-folder">{folder || t('notecard.root')}</span>
      {lines.length > 0 && <span className="amc-preview">{lines.map((l, i) => <span key={i} className="amc-preview-line">{l}</span>)}</span>}
    </>
  )
  return (
    <div className="sketch-card plugin-tool-card amc-card" data-note-card={spec.path}>
      <div className="sketch-card-head">
        <span className="sketch-card-title">{t('notecard.title')}</span>
      </div>
      <div className="plugin-tool-card-body inline amc-body">
        {canOpen ? <button type="button" className="amc-note" data-note-open onClick={open}>{body}</button> : <div className="amc-note">{body}</div>}
      </div>
    </div>
  )
}

export function AmadeusCard({ spec }: { spec: AmadeusCardSpec }) {
  return spec.kind === 'events' ? <EventCard spec={spec.spec} /> : <NoteCard spec={spec.spec} />
}
