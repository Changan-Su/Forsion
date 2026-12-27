/**
 * 问卷的「结果」页:每道题一块,数字从这张表现在的行直接算(shared/amadeus/db/formResults.ts)。
 * 点一条横条 = 在原处换成一张按它筛过的表格。那张表由 DatabaseEmbed 渲染(renderTable,避免互相 import),
 * 走 draftViews 那一档:筛选、列宽只在本地,格子照常写回文件。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useSegDir } from '@lcl/engine'
import { useSegFlow } from '@lcl/engine/segFlow'
import { filterFor, formResults, hasResponses, type QuestionResult, type ResultBar, type ResultOption, type ResultSource, type ResultText } from '@amadeus-shared/db/formResults'
import { formatNumber } from '@amadeus-shared/db/numberFormat'
import type { ColumnType, DbColumn, DbRow, DbView } from '@amadeus-shared/db/schema'
import { applyFilters, localDayKey } from '@amadeus-shared/db/viewQuery'
import { DRAFT_VIEW_ID } from './draftViews'
import { registerMessages, useI18n } from '../../../i18n'
import './formResults.css'

registerMessages({
  'dbres.source': { zh: '算哪些行', en: 'Rows to count' },
  'dbres.source.forms': { zh: '问卷收来的', en: 'From the form' },
  'dbres.source.all': { zh: '表里所有行', en: 'All rows' },
  'dbres.received': { zh: '收到 {n} 份', en: 'Responses: {n}' },
  'dbres.rows': { zh: '表里 {n} 行', en: 'Rows in table: {n}' },
  'dbres.split': { zh: '问卷 {n} 份，自己加的 {m} 行', en: '{n} from the form, {m} added by hand' },
  'dbres.latest': { zh: '最近一份 {at}', en: 'Latest: {at}' },
  'dbres.today': { zh: '今天 {time}', en: 'Today {time}' },
  'dbres.none': { zh: '还没有收到回答', en: 'No responses yet' },
  'dbres.noQuestions': { zh: '问卷里还没有题目', en: 'This form has no questions yet' },
  'dbres.empty': { zh: '还没有人填', en: 'No answers yet' },
  'dbres.answers': { zh: '{n} 份回答', en: 'Answers: {n}' },
  'dbres.multi': { zh: '可多选', en: 'Multiple choice' },
  'dbres.when': { zh: '选了「{o}」才问', en: 'Asked after choosing “{o}”' },
  'dbres.or': { zh: '」或「', en: '” or “' },
  'dbres.seen': { zh: '{total} 人里 {n} 人看到了这道题', en: '{n} of {total} people saw this question' },
  'dbres.bad.number': { zh: '有 {n} 格不是数字，没有算进去', en: 'Cells left out because they are not numbers: {n}' },
  'dbres.bad.date': { zh: '有 {n} 格不是日期，没有算进去', en: 'Cells left out because they are not dates: {n}' },
  'dbres.bad.other': { zh: '有 {n} 格和现在的题型对不上，没有算进去', en: 'Cells left out because they do not fit this question type: {n}' },
  'dbres.unknown': { zh: '不在选项里', en: 'Not an option' },
  'dbres.count': { zh: '{n} 份', en: '{n}' },
  'dbres.words': { zh: '看填的字', en: 'Read answers' },
  'dbres.showAll': { zh: '看全部 {n} 条', en: 'Show all {n}' },
  'dbres.showLess': { zh: '收起', en: 'Show less' },
  'dbres.yes': { zh: '是', en: 'Yes' },
  'dbres.no': { zh: '否', en: 'No' },
  'dbres.mean': { zh: '平均', en: 'Average' },
  'dbres.median': { zh: '中位', en: 'Median' },
  'dbres.min': { zh: '最低', en: 'Lowest' },
  'dbres.max': { zh: '最高', en: 'Highest' },
  'dbres.first': { zh: '最早', en: 'Earliest' },
  'dbres.last': { zh: '最晚', en: 'Latest' },
  'dbres.other': { zh: '这种题到表格里看', en: 'See the table for these answers' },
  'dbres.openRows': { zh: '在表格里只看这一项', en: 'Show only these rows in the table' },
  'dbres.only': { zh: '只看「{q}」是「{o}」的行', en: 'Only rows where “{q}” is “{o}”' },
  'dbres.withManual': { zh: '其中 {n} 行是自己加的，不在刚才的份数里', en: 'Includes rows added by hand, not counted in the results: {n}' },
  'dbres.clear': { zh: '清除', en: 'Clear' },
})

const LIST_FIRST = 5, OPTIONS_FIRST = 20
/** 竖条只在标签短、条数少时用,不然标签会叠在一起。 */
const COLUMNS_MAX = 31, COLUMN_LABEL = 4

const dayText = (at: string): string => {
  const [y, m, d] = at.slice(0, 10).split('-').map(Number)
  return y === new Date().getFullYear() ? `${m}/${d}` : `${y}/${m}/${d}`
}
const percent = (x: number): string => `${Math.round(x * 100)}%`
const round = (n: number): number => Number(n.toFixed(2))

interface Drill { col: DbColumn; value: string | boolean; question: string; label: string }

export function FormResults({ columns, view, rows, kindOf, renderTable }: {
  columns: DbColumn[]
  view: DbView
  rows: DbRow[]
  kindOf: (colId: string) => ColumnType | null
  renderTable: (draft: DbView) => ReactNode
}) {
  const { t } = useI18n()
  const [want, setWant] = useState<ResultSource>('forms')
  const [drill, setDrill] = useState<Drill | null>(null)
  const from = useRef<HTMLElement | null>(null)
  const r = useMemo(() => formResults(columns, view, rows, want), [columns, view, rows, want])
  const canSwitch = useMemo(() => hasResponses(rows), [rows])
  // 结果页一直挂着只是藏起来:回来时展开的还展开着,焦点回到刚才那一条
  useEffect(() => { if (!drill) { from.current?.focus(); from.current = null } }, [drill])
  const open = (el: HTMLElement, d: Drill): void => { from.current = el; setDrill(d) }

  const latest = r.latest && (r.latest.slice(0, 10) === localDayKey() ? t('dbres.today', { time: r.latest.slice(11, 16) }) : `${dayText(r.latest)} ${r.latest.slice(11, 16)}`)
  return (
    <>
      {drill && <Drilled drill={drill} rows={rows} counted={r.source} kindOf={kindOf} renderTable={renderTable} onClear={() => setDrill(null)} />}
      <div className="amx-fr" hidden={!!drill}>
        <div className="amx-fr-page">
          <div className="amx-fr-bar">
            <span className="amx-fr-bar-text">
              <b>{r.source === 'forms' ? t('dbres.received', { n: r.total }) : t('dbres.rows', { n: r.total })}</b>
              <span>{!r.total ? t('dbres.none') : r.source === 'all' && r.received ? t('dbres.split', { n: r.received, m: r.manual }) : r.source === 'forms' && latest ? t('dbres.latest', { at: latest }) : ''}</span>
            </span>
            {canSwitch && <SourceSwitch source={r.source} onChange={setWant} />}
          </div>
          {!r.questions.length && <div className="amx-fr-note">{t('dbres.noQuestions')}</div>}
          {r.questions.map((q) => <Question key={q.id} q={q} col={columns.find((c) => c.id === q.id)!} total={r.total} onOpen={open} />)}
        </div>
      </div>
    </>
  )
}

function SourceSwitch({ source, onChange }: { source: ResultSource; onChange: (s: ResultSource) => void }) {
  const { t } = useI18n()
  const at = source === 'all' ? 1 : 0, thumb = useRef<HTMLDivElement>(null), dir = useSegDir(at)
  useSegFlow(at, thumb)
  return (
    <div className="t2s-vaultseg amx-fr-source" role="tablist" aria-label={t('dbres.source')}>
      <div className="t2s-vaultseg-thumb" ref={thumb} data-dir={dir} style={{ '--seg-i': at } as CSSProperties} />
      {(['forms', 'all'] as const).map((s) => <button key={s} role="tab" aria-selected={source === s} className={source === s ? 'on' : ''} data-source={s} onClick={() => onChange(s)}>{t(`dbres.source.${s}`)}</button>)}
    </div>
  )
}

function Drilled({ drill, rows, counted, kindOf, renderTable, onClear }: { drill: Drill; rows: DbRow[]; counted: ResultSource; kindOf: (colId: string) => ColumnType | null; renderTable: (draft: DbView) => ReactNode; onClear: () => void }) {
  const { t } = useI18n()
  const { col, value } = drill
  const draft = useMemo((): DbView => ({ id: DRAFT_VIEW_ID, name: drill.label, type: 'table', filters: [filterFor(col, value)] }), []) // eslint-disable-line react-hooks/exhaustive-deps -- 打开时定下,之后表格自己管
  // 表格的筛选认不出一行是不是问卷收来的,份数对不上时要说明
  const manual = useMemo(() => (counted === 'forms' ? applyFilters(rows, draft.filters, kindOf).filter((r) => !hasResponses([r])).length : 0), [rows, counted, draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const clear = useRef<HTMLButtonElement>(null)
  useEffect(() => { clear.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className="amx-fr-drill">
      <div className="amx-fr-bar">
        <span className="amx-fr-bar-text"><b>{t('dbres.only', { q: drill.question, o: drill.label })}</b>{manual > 0 && <span>{t('dbres.withManual', { n: manual })}</span>}</span>
        <button ref={clear} type="button" className="amx-fr-text" data-clear onClick={onClear}>{t('dbres.clear')}</button>
      </div>
      {renderTable(draft)}
    </div>
  )
}

function Question({ q, col, total, onOpen }: { q: QuestionResult; col: DbColumn; total: number; onOpen: (el: HTMLElement, d: Drill) => void }) {
  const { t } = useI18n()
  const notes = [
    ...(q.when ? [t('dbres.when', { o: q.when.options.join(t('dbres.or')) }), ...(total ? [t('dbres.seen', { total, n: q.seen })] : [])] : []),
    t('dbres.answers', { n: q.answered }),
    ...(q.body.kind === 'choice' && q.body.multi ? [t('dbres.multi')] : []),
  ]
  const drill = (value: string | boolean, label: string) => (el: HTMLElement): void => onOpen(el, { col, value, question: q.label, label })
  const b = q.body
  return (
    <section className="amx-fr-q" data-col={q.id}>
      <div className="amx-fr-head"><h3>{q.label}</h3><span>{notes.join(' · ')}</span></div>
      {b.kind === 'other' ? <div className="amx-fr-note">{t(q.answered ? 'dbres.other' : 'dbres.empty')}</div>
        : b.kind === 'choice' ? <Options options={b.options} drill={drill} />
          : b.kind === 'check' ? <>
            <Bar label={t('dbres.yes')} count={b.yes} share={b.yesShare} onOpen={drill(true, t('dbres.yes'))} />
            <Bar label={t('dbres.no')} count={b.no} share={b.noShare} onOpen={drill(false, t('dbres.no'))} />
          </>
            : b.kind === 'number' ? <>
              <Facts items={([['mean', b.mean], ['median', b.median], ['min', b.min], ['max', b.max]] as const).map(([k, n]) => [t(`dbres.${k}`), formatNumber(round(n), col)])} />
              <Spread bars={b.bars} total={q.answered} name={(x) => (x.from === x.to ? formatNumber(Number(x.from), col) : `${formatNumber(Number(x.from), col)}–${formatNumber(Number(x.to), col)}`)} />
            </>
              : b.kind === 'date' ? <>
                <Facts items={[[t('dbres.first'), dayText(b.first)], [t('dbres.last'), dayText(b.last)]]} />
                <Spread bars={b.bars} total={q.answered} name={(x) => (b.unit === 'day' ? dayText(x.from) : x.from.replace('-', '/'))} labels={b.unit === 'day' ? 8 : 4} />
              </>
                : <Texts items={b.items} />}
      {q.bad > 0 && <div className="amx-fr-note" data-bad>{t(`dbres.bad.${q.badAs === 'number' || q.badAs === 'date' ? q.badAs : 'other'}`, { n: q.bad })}</div>}
    </section>
  )
}

function Options({ options, drill }: { options: ResultOption[]; drill: (value: string, label: string) => (el: HTMLElement) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [all, setAll] = useState(false)
  const words = options.some((o) => o.words), shown = all ? options : options.slice(0, OPTIONS_FIRST)
  if (!options.length) return <div className="amx-fr-note">{t('dbres.empty')}</div>
  const toggle = (v: string): void => setOpen((s) => { const n = new Set(s); if (!n.delete(v)) n.add(v); return n })
  return <>
    {shown.map((o) => (
      <div key={o.value}>
        <Bar label={o.label} tag={o.unknown && t('dbres.unknown')} count={o.count} share={o.share} onOpen={drill(o.value, o.label)}
          side={!words ? undefined : o.words?.length ? (
            <button type="button" className="amx-fr-text" data-words={o.value} aria-expanded={open.has(o.value)} aria-label={`${o.label} ${t('dbres.words')}`} onClick={() => toggle(o.value)}><span>{t('dbres.words')}</span><ChevronDown size={13} aria-hidden /></button>
          ) : null} />
        {open.has(o.value) && !!o.words?.length && <div className="amx-fr-fold"><div><div className="amx-fr-words"><Texts items={o.words} /></div></div></div>}
      </div>
    ))}
    {options.length > OPTIONS_FIRST && <More all={all} n={options.length} onClick={() => setAll(!all)} />}
  </>
}

/** side:undefined = 这道题没有右边那一格;null = 有这一格,这一项空着(条的长度才对得齐)。 */
function Bar({ label, tag, count, share, onOpen, side }: { label: string; tag?: string | false; count: number; share: number; onOpen?: (el: HTMLElement) => void; side?: ReactNode }) {
  const { t } = useI18n()
  const body = <>
    <span className="amx-fr-label">{label}{tag && <em>{tag}</em>}</span>
    <span className="amx-fr-track"><span style={{ width: `${share * 100}%` }} /></span>
    <span className="amx-fr-n">{t('dbres.count', { n: count })}</span>
    <span className="amx-fr-pct">{percent(share)}</span>
  </>
  return (
    <div className="amx-fr-row">
      {onOpen ? <button type="button" className="amx-fr-item" title={t('dbres.openRows')} disabled={!count} onClick={(e) => onOpen(e.currentTarget)}>{body}</button> : <div className="amx-fr-item">{body}</div>}
      {side !== undefined && <span className="amx-fr-side">{side}</span>}
    </div>
  )
}

const Facts = ({ items }: { items: Array<[string, string]> }) => (
  <dl className="amx-fr-facts">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
)

/** 分布。标签短就画竖条,放不下就一行一条。labels = 日期用:标签隔着写,最多写几个。 */
function Spread({ bars, total, name, labels }: { bars: ResultBar[]; total: number; name: (b: ResultBar) => string; labels?: number }) {
  const max = bars.reduce((a, b) => Math.max(a, b.count), 1)
  if (bars.length > COLUMNS_MAX || (!labels && bars.some((b) => name(b).length > COLUMN_LABEL))) return <>{bars.map((b) => <Bar key={b.from} label={name(b)} count={b.count} share={total ? b.count / total : 0} />)}</>
  const step = labels ? Math.ceil(bars.length / labels) : 1
  return (
    <div className="amx-fr-cols">
      {bars.map((b, i) => (
        <div key={b.from} title={`${name(b)}: ${b.count}`}>
          <span className="amx-fr-col-n">{b.count > 0 && b.count}</span>
          <span className="amx-fr-col" data-zero={!b.count || undefined} style={{ height: b.count ? `${Math.max(4, (b.count / max) * 58)}px` : undefined }} />
          <span className="amx-fr-col-k">{i % step === 0 ? name(b) : ''}</span>
        </div>
      ))}
    </div>
  )
}

function Texts({ items }: { items: ResultText[] }) {
  const { t } = useI18n()
  const [all, setAll] = useState(false)
  if (!items.length) return <div className="amx-fr-note">{t('dbres.empty')}</div>
  return <>
    <ul className="amx-fr-list">{(all ? items : items.slice(0, LIST_FIRST)).map((x, i) => <li key={i}><span>{x.text}</span>{x.at && <time dateTime={x.at}>{dayText(x.at)}</time>}</li>)}</ul>
    {items.length > LIST_FIRST && <More all={all} n={items.length} onClick={() => setAll(!all)} />}
  </>
}
function More({ all, n, onClick }: { all: boolean; n: number; onClick: () => void }) {
  const { t } = useI18n()
  return <button type="button" className="amx-fr-text amx-fr-more" aria-expanded={all} onClick={onClick}>{all ? t('dbres.showLess') : t('dbres.showAll', { n })}</button>
}
