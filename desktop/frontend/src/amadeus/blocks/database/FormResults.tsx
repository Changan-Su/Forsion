/**
 * 问卷的「结果」页:每道题一块,数字从这张表现在的行直接算(shared/amadeus/db/formResults.ts)。
 * 点一条横条或竖条 = 在原处换成一张表格,只列算进它的那几行(按行编号,打开时定下)。
 * 表格由 DatabaseEmbed 渲染(renderTable,避免互相 import)。在那里改格子、删行会写回原来的表;
 * 视图配置(排序、列宽、列的先后)只在这次打开里有效(draftViews.ts)。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useSegDir } from '@lcl/engine'
import { useSegFlow } from '@lcl/engine/segFlow'
import { formResults, type FormResults as Results, type QuestionResult, type ResultBar, type ResultOption, type ResultSource, type ResultText } from '@amadeus-shared/db/formResults'
import { withKeep, type FormKeep } from '@amadeus-shared/db/formView'
import { formatNumber } from '@amadeus-shared/db/numberFormat'
import type { DbColumn, DbRow, DbView } from '@amadeus-shared/db/schema'
import { localDayKey } from '@amadeus-shared/db/viewQuery'
import { DRAFT_VIEW_ID } from './draftViews'
import { registerMessages, useI18n } from '../../../i18n'
import './formResults.css'

registerMessages({
  'dbres.source': { zh: '算哪些行', en: 'Rows to count' },
  'dbres.source.forms': { zh: '公开问卷提交的', en: 'Public form' },
  'dbres.source.all': { zh: '表里所有行', en: 'All rows' },
  'dbres.received': { zh: '收到 {n} 份', en: 'Responses: {n}' },
  'dbres.rows': { zh: '表里 {n} 行', en: 'Rows in table: {n}' },
  'dbres.split': { zh: '公开问卷提交的 {n} 份，其他行 {m}', en: 'Public form: {n}, other rows: {m}' },
  'dbres.manyForms': { zh: '这张表有几份问卷，回答合在一起算', en: 'This database has more than one form. Their responses are counted together' },
  'dbres.latest': { zh: '最近一份 {at}', en: 'Latest: {at}' },
  'dbres.today': { zh: '今天 {time}', en: 'Today {time}' },
  'dbres.none': { zh: '还没有收到回答', en: 'No responses yet' },
  'dbres.noQuestions': { zh: '问卷里还没有题目', en: 'This form has no questions yet' },
  'dbres.empty': { zh: '还没有人填', en: 'No answers yet' },
  'dbres.answers': { zh: '{n} 份回答', en: 'Answers: {n}' },
  'dbres.multi': { zh: '可多选', en: 'Select all that apply' },
  'dbres.when': { zh: '在「{q}」选了「{o}」才显示', en: 'Shown after choosing “{o}” in “{q}”' },
  'dbres.or': { zh: '」或「', en: '” or “' },
  'dbres.seen': { zh: '按现在的条件，{n} 份会显示这道题', en: 'Responses that show it under the current condition: {n}' },
  'dbres.base.seen': { zh: '占比按会显示的份数算', en: 'Percentages are of the responses that show it' },
  'dbres.base.answered': { zh: '占比按答了的份数算', en: 'Percentages are of the responses that answered' },
  'dbres.bad.number': { zh: '有 {n} 格不是数字，没有算进去', en: 'Cells left out because they are not numbers: {n}' },
  'dbres.bad.date': { zh: '有 {n} 格不是日期，没有算进去', en: 'Cells left out because they are not dates: {n}' },
  'dbres.bad.other': { zh: '有 {n} 格和现在的题型对不上，没有算进去', en: 'Cells left out because they do not fit this question type: {n}' },
  'dbres.unknown': { zh: '不在选项里', en: 'Not an option' },
  'dbres.count': { zh: '{n} 份', en: '{n}' },
  'dbres.words': { zh: '看填的字', en: 'Read answers' },
  'dbres.showAll': { zh: '看全部 {n} 条', en: 'Show all {n}' },
  'dbres.showOptions': { zh: '还有 {n} 项，共 {m} 份', en: 'More options: {n}, chosen in {m}' },
  'dbres.showLess': { zh: '收起', en: 'Show less' },
  'dbres.yes': { zh: '勾了', en: 'Checked' },
  'dbres.no': { zh: '没勾', en: 'Not checked' },
  'dbres.mean': { zh: '平均', en: 'Average' },
  'dbres.median': { zh: '中位', en: 'Median' },
  'dbres.min': { zh: '最低', en: 'Lowest' },
  'dbres.max': { zh: '最高', en: 'Highest' },
  'dbres.first': { zh: '最早', en: 'Earliest' },
  'dbres.last': { zh: '最晚', en: 'Latest' },
  'dbres.other': { zh: '这种题到表格里看', en: 'See the table for these answers' },
  'dbres.openRows': { zh: '在表格里看这几份', en: 'Show these responses in the table' },
  'dbres.only.chose': { zh: '选了「{o}」的 {n} 份', en: 'Responses that chose “{o}”: {n}' },
  'dbres.only.wrote': { zh: '填了「{o}」的 {n} 份', en: 'Responses with “{o}”: {n}' },
  'dbres.only.checked': { zh: '勾了的 {n} 份', en: 'Responses with this checked: {n}' },
  'dbres.only.unchecked': { zh: '没勾的 {n} 份', en: 'Responses with this not checked: {n}' },
  'dbres.clear': { zh: '清除', en: 'Clear' },
})

const LIST_FIRST = 5, OPTIONS_FIRST = 20
/** 竖条只在标签短、条数少时用,不然标签会叠在一起。 */
const COLUMNS_MAX = 31, COLUMN_LABEL = 4

const thisYear = (at: string): boolean => Number(at.slice(0, 4)) === new Date().getFullYear()
/** 一组日期里有一个不是今年的,这一组就都写上年份。 */
const dayText = (at: string, year = !thisYear(at)): string => {
  const [y, m, d] = at.slice(0, 10).split('-').map(Number)
  return year ? `${y}/${m}/${d}` : `${m}/${d}`
}
const percent = (x: number): string => (x > 0 && x < 0.01 ? '<1%' : x > 0.99 && x < 1 ? '>99%' : `${Math.round(x * 100)}%`)
const round = (n: number): number => Number(n.toFixed(2))

/** 按列的格式写。写出来有两段一样、或一段的两头一样时,小数位全写出来。 */
function numberNames(bars: ResultBar[], col: DbColumn): string[] {
  const write = (spec: DbColumn): Array<[string, string]> => bars.map((b) => [formatNumber(Number(b.from), spec), formatNumber(Number(b.to), spec)])
  const join = (all: Array<[string, string]>): string[] => all.map(([a, b], i) => (bars[i].from === bars[i].to ? a : `${a}–${b}`))
  const short = write(col), names = join(short)
  const clear = new Set(names).size === names.length && short.every(([a, b], i) => bars[i].from === bars[i].to || a !== b)
  return clear ? names : join(write({ ...col, precision: undefined }))
}

type How = 'chose' | 'wrote' | 'checked' | 'unchecked'
/** ids 打开时定下:在表格里改了格子,这一行还留在原处;后来收到的不进来。 */
interface Drill { ids: ReadonlySet<string>; colId: string; question: string; label: string; how: How }
type Open = (el: HTMLElement, rows: string[], label: string, how?: How) => void

export function FormResults({ columns, view, rows, ofNotes, manyForms, keep, renderTable }: {
  columns: DbColumn[]
  view: DbView
  rows: DbRow[]
  /** 行来自笔记:没有公开提交这回事,全部都算。 */
  ofNotes: boolean
  /** 这张表不止一份问卷。 */
  manyForms: boolean
  /** 发布那一份里留着的题目清单,表里的丢了时用它补(和编辑页一样)。 */
  keep: FormKeep | null | undefined
  renderTable: (draft: DbView, ids: ReadonlySet<string>) => ReactNode
}) {
  const { t } = useI18n()
  const [want, setWant] = useState<ResultSource>('forms')
  const [drill, setDrill] = useState<Drill | null>(null)
  const root = useRef<HTMLDivElement>(null), from = useRef<{ el: HTMLElement; label: string; colId: string } | null>(null)
  const form = useMemo(() => withKeep(view, keep), [view, keep])
  // 表格开着时结果藏在后面,不跟着每次改格子重算;关掉时表变过才算一次
  const on = [columns, form, rows, want, ofNotes] as const
  const last = useRef<{ on: typeof on; r: Results } | null>(null)
  if (!last.current || (!drill && on.some((x, i) => x !== last.current!.on[i]))) last.current = { on, r: formResults(...on) }
  const { r, on: [cols] } = last.current
  // 结果一直挂着只是藏起来:回来时展开的还展开着,焦点回到刚才那一条;那一条没了就到这道题的题名
  useEffect(() => {
    const was = from.current
    if (drill || !was) return
    from.current = null
    const still = was.el.isConnected && !(was.el as HTMLButtonElement).disabled && was.el.dataset.bar === was.label
    ;(still ? was.el : root.current?.querySelector<HTMLElement>(`[data-col="${CSS.escape(was.colId)}"] h3`))?.focus()
  }, [drill])

  const latest = r.latest && (r.latest.slice(0, 10) === localDayKey() ? t('dbres.today', { time: r.latest.slice(11, 16) }) : `${dayText(r.latest)} ${r.latest.slice(11, 16)}`)
  return (
    <>
      {drill && <Drilled drill={drill} rows={rows} renderTable={renderTable} onClear={() => setDrill(null)} />}
      <div className="amx-fr" ref={root} hidden={!!drill}>
        <div className="amx-fr-page">
          <div className="amx-fr-bar">
            <span className="amx-fr-bar-text">
              <b>{r.source === 'forms' ? t('dbres.received', { n: r.total }) : t('dbres.rows', { n: r.total })}</b>
              <span>{!r.total ? t('dbres.none') : r.source === 'all' && r.received ? t('dbres.split', { n: r.received, m: r.manual }) : r.source === 'forms' && latest ? t('dbres.latest', { at: latest }) : ''}</span>
              {manyForms && <span>{t('dbres.manyForms')}</span>}
            </span>
            {r.received > 0 && <SourceSwitch source={r.source} onChange={setWant} />}
          </div>
          {!r.questions.length && <div className="amx-fr-note">{t('dbres.noQuestions')}</div>}
          {r.questions.map((q) => (
            <Question key={q.id} q={q} col={cols.find((c) => c.id === q.id)!}
              onOpen={(el, ids, label, how = 'chose') => { from.current = { el, label, colId: q.id }; setDrill({ ids: new Set(ids), colId: q.id, question: q.label, label, how }) }} />
          ))}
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

function Drilled({ drill, rows, renderTable, onClear }: { drill: Drill; rows: DbRow[]; renderTable: (draft: DbView, ids: ReadonlySet<string>) => ReactNode; onClear: () => void }) {
  const { t } = useI18n()
  const { ids, label, how } = drill
  const draft = useMemo((): DbView => ({ id: DRAFT_VIEW_ID, name: label, type: 'table' }), []) // eslint-disable-line react-hooks/exhaustive-deps -- 换了对象表格会重挂,排序和列宽就丢了
  const n = useMemo(() => rows.reduce((sum, r) => sum + Number(ids.has(r.id)), 0), [rows, ids])
  const bar = useRef<HTMLDivElement>(null), clear = useRef<HTMLButtonElement>(null)
  useEffect(() => { bar.current?.scrollIntoView({ block: 'nearest' }); clear.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className="amx-fr-drill">
      <div className="amx-fr-bar" ref={bar}>
        <span className="amx-fr-bar-text"><b>{t(`dbres.only.${how}`, { o: label, n })}</b><span>{drill.question}</span></span>
        <button ref={clear} type="button" className="amx-fr-text" data-clear onClick={onClear}>{t('dbres.clear')}</button>
      </div>
      {renderTable(draft, ids)}
    </div>
  )
}

function Question({ q, col, onOpen }: { q: QuestionResult; col: DbColumn; onOpen: Open }) {
  const { t } = useI18n()
  const b = q.body
  const year = b.kind === 'date' && !(thisYear(b.first) && thisYear(b.last))
  const names = b.kind === 'number' ? numberNames(b.bars, col) : b.kind === 'date' ? b.bars.map((x) => (b.unit === 'day' ? dayText(x.from, year) : x.from.replace('-', '/'))) : []
  const lines = b.kind === 'choice' || b.kind === 'check' || (b.kind === 'number' && !asColumns(names)) || (b.kind === 'date' && names.length > COLUMNS_MAX)
  const notes = [
    ...(q.when ? [t('dbres.when', { q: q.when.label, o: q.when.options.join(t('dbres.or')) }), t('dbres.seen', { n: q.seen })] : []),
    t('dbres.answers', { n: q.answered }),
    ...(b.kind === 'choice' && b.multi ? [t('dbres.multi')] : []),
    ...(q.when && lines ? [t('dbres.base.seen')] : b.kind === 'choice' && b.multi ? [t('dbres.base.answered')] : []),
  ]
  return (
    <section className="amx-fr-q" data-col={q.id}>
      <div className="amx-fr-head"><h3 tabIndex={-1}>{q.label}</h3><span>{notes.join(' · ')}</span></div>
      {b.kind === 'other' ? q.answered > 0 && <div className="amx-fr-note">{t('dbres.other')}</div>
        : b.kind === 'choice' ? <Options options={b.options} question={q.label} onOpen={onOpen} />
          : b.kind === 'check' ? <>
            <Bar label={t('dbres.yes')} rows={b.yes.rows} share={b.yes.share} how="checked" onOpen={onOpen} />
            <Bar label={t('dbres.no')} rows={b.no.rows} share={b.no.share} how="unchecked" onOpen={onOpen} />
          </>
            : b.kind === 'number' ? <>
              <Facts items={[[t('dbres.mean'), formatNumber(round(b.mean), col)], [t('dbres.median'), formatNumber(round(b.median), col)], [t('dbres.min'), formatNumber(b.min, col)], [t('dbres.max'), formatNumber(b.max, col)]]} />
              <Spread bars={b.bars} names={names} base={q.base} columns={!lines} onOpen={onOpen} />
            </>
              : b.kind === 'date' ? <>
                <Facts items={[[t('dbres.first'), dayText(b.first, year)], [t('dbres.last'), dayText(b.last, year)]]} />
                <Spread bars={b.bars} names={names} base={q.base} columns={!lines} labels={b.unit === 'day' && !year ? 8 : 4} onOpen={onOpen} />
              </>
                : <Texts items={b.items} of={q.label} />}
      {!q.answered && !q.bad && <div className="amx-fr-note">{t('dbres.empty')}</div>}
      {q.bad > 0 && <div className="amx-fr-note" data-bad>{t(`dbres.bad.${q.badAs === 'number' || q.badAs === 'date' ? q.badAs : 'other'}`, { n: q.bad })}</div>}
    </section>
  )
}

function Options({ options, question, onOpen }: { options: ResultOption[]; question: string; onOpen: Open }) {
  const { t } = useI18n()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [all, setAll] = useState(false)
  const words = options.some((o) => o.words), shown = all ? options : options.slice(0, OPTIONS_FIRST), folded = options.slice(OPTIONS_FIRST)
  const toggle = (v: string): void => setOpen((s) => { const n = new Set(s); if (!n.delete(v)) n.add(v); return n })
  return <>
    {shown.map((o) => (
      <div key={o.value}>
        <Bar label={o.label} tag={o.unknown && t('dbres.unknown')} rows={o.rows} share={o.share} onOpen={onOpen}
          side={!words ? undefined : o.words?.length ? (
            <button type="button" className="amx-fr-text" data-words={o.value} aria-expanded={open.has(o.value)} aria-label={`${o.label} ${t('dbres.words')}`} onClick={() => toggle(o.value)}><span>{t('dbres.words')}</span><ChevronDown size={13} aria-hidden /></button>
          ) : null} />
        {open.has(o.value) && !!o.words?.length && <div className="amx-fr-fold"><div><div className="amx-fr-words"><Texts items={o.words} of={o.label} /></div></div></div>}
      </div>
    ))}
    {folded.length > 0 && <More all={all} of={question} text={t('dbres.showOptions', { n: folded.length, m: new Set(folded.flatMap((o) => o.rows)).size })} onClick={() => setAll(!all)} />}
  </>
}

/** side:undefined = 这道题没有右边那一格;null = 有这一格,这一项空着(条的长度才对得齐)。 */
function Bar({ label, tag, rows, share, how, onOpen, side }: { label: string; tag?: string | false; rows: string[]; share: number; how?: How; onOpen: Open; side?: ReactNode }) {
  const { t } = useI18n()
  return (
    <div className="amx-fr-row">
      <button type="button" className="amx-fr-item" title={t('dbres.openRows')} data-bar={label} disabled={!rows.length} onClick={(e) => onOpen(e.currentTarget, rows, label, how)}>
        <span className="amx-fr-label">{label}{tag && <em>{tag}</em>}</span>
        <span className="amx-fr-track"><span style={{ transform: `translateX(${(share - 1) * 100}%)` }} /></span>
        <span className="amx-fr-n">{t('dbres.count', { n: rows.length })}</span>
        <span className="amx-fr-pct">{percent(share)}</span>
      </button>
      {side !== undefined && <span className="amx-fr-side">{side}</span>}
    </div>
  )
}

const Facts = ({ items }: { items: Array<[string, string]> }) => (
  <dl className="amx-fr-facts">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
)

/** 数字的标签短、条数少就画竖条,放不下就一行一条。 */
const asColumns = (names: string[]): boolean => names.length <= COLUMNS_MAX && names.every((x) => x.length <= COLUMN_LABEL)

/** 分布。labels = 日期用:标签隔着写,最多写几个。
 *  一条的先后就是它的 key:数字和日期的分段跟着数据变,没有别的身份。 */
function Spread({ bars, names, base, columns, labels, onOpen }: { bars: ResultBar[]; names: string[]; base: number; columns: boolean; labels?: number; onOpen: Open }) {
  const { t } = useI18n()
  if (!columns) return <>{bars.map((b, i) => <Bar key={i} label={names[i]} rows={b.rows} share={base ? b.rows.length / base : 0} how="wrote" onOpen={onOpen} />)}</>
  const max = bars.reduce((a, b) => Math.max(a, b.rows.length), 1), step = labels ? Math.ceil(bars.length / labels) : 1
  return (
    <div className="amx-fr-cols">
      {bars.map(({ rows }, i) => (
        <button type="button" key={i} title={t('dbres.openRows')} aria-label={`${names[i]}: ${t('dbres.count', { n: rows.length })}`} data-bar={names[i]} disabled={!rows.length} onClick={(e) => onOpen(e.currentTarget, rows, names[i], 'wrote')}>
          <span className="amx-fr-col-n">{rows.length > 0 && rows.length}</span>
          <span className="amx-fr-col" data-zero={!rows.length || undefined} style={{ height: rows.length ? `${Math.max(4, (rows.length / max) * 58)}px` : undefined }} />
          <span className="amx-fr-col-k">{i % step === 0 ? names[i] : ''}</span>
        </button>
      ))}
    </div>
  )
}

/** of = 这些字属于哪道题或哪一项,给「看全部」当名字。 */
function Texts({ items, of }: { items: ResultText[]; of: string }) {
  const { t } = useI18n()
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const year = items.some((x) => x.at && !thisYear(x.at))
  return <>
    <ul className="amx-fr-list">{(all ? items : items.slice(0, LIST_FIRST)).map((x, i) => <li key={i}><span>{x.text}</span>{x.at && <time dateTime={x.at}>{dayText(x.at, year)}</time>}</li>)}</ul>
    {items.length > LIST_FIRST && <More all={all} of={of} text={t('dbres.showAll', { n: items.length })} onClick={() => setAll(!all)} />}
  </>
}
function More({ all, of, text, onClick }: { all: boolean; of: string; text: string; onClick: () => void }) {
  const { t } = useI18n()
  const shown = all ? t('dbres.showLess') : text
  return <button type="button" className="amx-fr-text amx-fr-more" aria-expanded={all} aria-label={`${of} ${shown}`} onClick={onClick}>{shown}</button>
}
