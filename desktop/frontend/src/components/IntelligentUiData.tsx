// Native data views of Intelligent UI (#1088 IUI-04): charts, timelines and slider number inputs. The host draws them from
// validated data (no model CSS/JS). A chart always carries a table of the same rows and a line saying where the values
// come from; a figure that cannot be computed is never drawn as zero. Bar and line geometry follows the HTML card's
// fs-chart (sketchFigures.js): zero baseline for mixed signs, padded line range.
import { useEffect, useId, useRef, useState } from 'react'
import { snapUIValue, type UIBlock, type UIChartRow, type UIInput, type UIResource } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { formatUINumber, uiChartRows, type DocumentEnv } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { registerMessages, useI18n } from '../i18n'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { uiWebSource } from '../../../../tangu-agent/src/contracts/citeSources'
import { formatDateTime } from '../format/time'
import { ExternalLink } from 'lucide-react'
import { ChatWebLink } from './ChatWikiLink'

registerMessages({
  'iui.chart.data': { zh: '查看数据', en: 'Show data' },
  'iui.chart.empty': { zh: '暂无数据', en: 'No data yet' },
  'iui.chart.failed': { zh: '这组数值算不出来，已保留你的输入。', en: 'These figures could not be computed. Your inputs are kept.' },
  'iui.chart.item': { zh: '项目', en: 'Item' },
  'iui.chart.value': { zh: '数值', en: 'Value' },
  'iui.basis.computed': { zh: '按你的输入计算', en: 'Computed from your inputs' },
  'iui.basis.input': { zh: '来自你填写的数值', en: 'From the values you entered' },
  'iui.basis.retrieved': { zh: '数据来源', en: 'Data from' },
  'iui.source.link': { zh: '链接', en: 'Link' },
  'iui.source.time': { zh: '取回于 {time}', en: 'Retrieved {time}' },
  'iui.source.result': { zh: '网页来源', en: 'Web source' },
  'iui.basis.example': { zh: '示例数值，不是真实数据', en: 'Illustrative values, not real data' },
  'iui.number.range': { zh: '请填 {min} 到 {max} 之间的数', en: 'Enter a number from {min} to {max}' },
})

type Chart = Extract<UIBlock, { kind: 'chart' }>
type NumberInput = Extract<UIInput, { kind: 'number' }>

/** Rows of a chart at the current values, or why there are none. */
export function chartRows(block: Chart, env: DocumentEnv): { rows: UIChartRow[] } | { failed: true } {
  if (typeof block.data !== 'string') return { rows: block.data }
  const c = env.cell(block.data)
  try { if (c.ok) return { rows: uiChartRows(c.value) } } catch { /* below */ }
  return { failed: true }
}

/** The same host citation route and provenance for both a chart and a sources block. */
export function SourceLink({ resource, events, list }: { resource: Extract<UIResource, { kind: 'source' }>; events: readonly ToolEvent[]; list?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const source = uiWebSource(resource, events)
  const site = source?.site || new URL(resource.url).hostname
  const status = !source ? t('iui.source.link') : source.retrievedAt
    ? t('iui.source.time', { time: formatDateTime(source.retrievedAt, { year: 'always' }) }) : t('iui.source.result')
  return <ChatWebLink href={resource.url} quote=""><span>{source ? source.title || site : resource.title}</span>
    <small>{site} · {status}</small>{list && <ExternalLink size={14} />}</ChatWebLink>
}

export function NativeChart({ block, env, resources, events = [] }: { events?: readonly ToolEvent[]; block: Chart; env: DocumentEnv; resources: ReadonlyMap<string, UIResource> }): React.JSX.Element {
  const { t, locale } = useI18n()
  const got = chartRows(block, env)
  const fmt = (n: number): string => formatUINumber(n, 'number', undefined, locale)
  const withUnit = (n: number): string => block.unit ? `${fmt(n)} ${block.unit}` : fmt(n)
  const allMatched = block.sourceIds?.every(id => {
    const r = resources.get(id)
    return r?.kind === 'source' && !!uiWebSource(r, events)
  })
  const basis = <p className="iui-chart-basis">{(block.basis !== 'retrieved' || allMatched) && t(`iui.basis.${block.basis}`)}{block.sourceIds?.map(id => {
    const source = resources.get(id)
    return source?.kind === 'source' ? <SourceLink key={id} resource={source} events={events} /> : null
  })}</p>
  if ('failed' in got) return <div className="iui-chart"><div className="iui-status" role="status">{t('iui.chart.failed')}</div>{basis}</div>
  const rows = got.rows
  if (!rows.length) return <div className="iui-chart"><div className="iui-status" role="status">{t('iui.chart.empty')}</div>{basis}</div>
  const summary = rows.map(r => `${r.label}: ${withUnit(r.value)}`).join('; ')
  return <figure className="iui-chart">
    {block.chart === 'line' ? <LineChart rows={rows} label={block.title || summary} summary={summary} fmt={fmt} unit={block.unit} /> : <BarChart rows={rows} label={block.title || summary} withUnit={withUnit} />}
    <figcaption>{basis}</figcaption>
    <details className="iui-chart-data">
      <summary>{t('iui.chart.data')}</summary>
      <div className="iui-table-wrap"><table className="iui-table">
        <thead><tr><th>{t('iui.chart.item')}</th><th data-num="true">{block.unit ? `${t('iui.chart.value')} (${block.unit})` : t('iui.chart.value')}</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}><td>{r.label}</td><td data-num="true">{fmt(r.value)}</td></tr>)}</tbody>
      </table></div>
    </details>
  </figure>
}

function BarChart({ rows, label, withUnit }: { rows: UIChartRow[]; label: string; withUnit: (n: number) => string }): React.JSX.Element {
  // A zero baseline also handles negative-only and mixed-sign rows honestly (a shortfall reads as a bar to the left).
  const magnitude = Math.max(1e-12, ...rows.map(r => Math.abs(r.value)))
  const low = Math.min(0, ...rows.map(r => r.value / magnitude)), high = Math.max(0, ...rows.map(r => r.value / magnitude))
  const span = high - low || 1, zero = -low / span * 100
  return <div className="iui-chart-bars" role="list" aria-label={label}>
    {rows.map((r, i) => <div key={i} className="iui-chart-row" role="listitem">
      <span className="iui-chart-label">{r.label}</span>
      <span className="iui-chart-track" aria-hidden="true" style={{ '--iui-zero': `${zero}%` } as React.CSSProperties}>
        <span className="iui-chart-bar" data-negative={r.value < 0 || undefined} style={{ left: `${Math.min(zero, (r.value / magnitude - low) / span * 100)}%`, width: `${Math.abs(r.value / magnitude) / span * 100}%` }} />
      </span>
      <span className="iui-chart-value">{withUnit(r.value)}</span>
    </div>)}
  </div>
}

function LineChart({ rows, label, summary, fmt, unit }: { rows: UIChartRow[]; label: string; summary: string; fmt: (n: number) => string; unit?: string }): React.JSX.Element {
  const values = rows.map(r => r.value)
  const min = Math.min(...values), max = Math.max(...values)
  const pad = (max - min || Math.abs(max) || 1) * 0.12
  // Axis ends on two significant figures (306,196.8 → 310,000): the padded bound itself is not a figure worth reading.
  const nice = (v: number, up: boolean): number => {
    if (!v) return 0
    const unit = Math.pow(10, Math.floor(Math.log10(Math.abs(v))) - 1)
    return Number(((up ? Math.ceil : Math.floor)(v / unit) * unit).toPrecision(12))
  }
  const lo = nice(min >= 0 ? Math.max(0, min - pad) : min - pad, false), hi = nice(max <= 0 ? Math.min(0, max + pad) : max + pad, true)
  // The plot stretches to the card's width; text stays in HTML so it never scales with it.
  const x = (i: number): number => rows.length === 1 ? 50 : i / (rows.length - 1) * 100
  const y = (v: number): number => 100 - (v - lo) / (hi - lo || 1) * 100
  return <div className="iui-chart-line" role="img" aria-label={`${label}. ${summary}`}>
    <div className="iui-chart-axis" aria-hidden="true"><span>{fmt(hi)}{unit ? ` ${unit}` : ''}</span><span>{fmt(lo)}</span></div>
    <div className="iui-chart-plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {lo < 0 && hi > 0 && <line className="iui-chart-zero" x1="0" x2="100" y1={y(0)} y2={y(0)} vectorEffect="non-scaling-stroke" />}
        {rows.length === 1
          ? <line className="iui-chart-dot" x1="50" x2="50" y1={y(rows[0].value)} y2={y(rows[0].value)} vectorEffect="non-scaling-stroke" />
          : <polyline points={rows.map((r, i) => `${x(i)},${y(r.value)}`).join(' ')} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="iui-chart-ends" aria-hidden="true"><span>{rows[0].label}</span>{rows.length > 1 && <span>{rows[rows.length - 1].label}</span>}</div>
    </div>
  </div>
}

export function NativeTimeline({ block }: { block: Extract<UIBlock, { kind: 'timeline' }> }): React.JSX.Element {
  return <ol className="iui-timeline">{block.items.map(item => <li key={item.id}>
    <span className="iui-timeline-at">{item.at}</span>
    <div><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</div>
  </li>)}</ol>
}

/** A number input with control:"slider": a slider for quick moves plus an exact field. Typing is validated on Enter or
 *  blur; an out-of-range or non-numeric entry keeps what was typed and says the range, the card keeps the last valid value. */
export function SliderNumber({ input, value, onChange }: { input: NumberInput; value: number; onChange: (value: number) => void }): React.JSX.Element {
  const { t, locale } = useI18n()
  const id = useId()
  const plain = (n: number): string => String(Number(n.toPrecision(12)))
  const [text, setText] = useState(plain(value))
  const [invalid, setInvalid] = useState(false)
  const editing = useRef(false)
  useEffect(() => { if (!editing.current) { setText(plain(value)); setInvalid(false) } }, [value])
  const commit = (): void => {
    editing.current = false
    const raw = text.trim().replace(/[,，\s]/g, '').replace(/[−–]/g, '-'), n = Number(raw)
    if (!raw || !Number.isFinite(n) || n < input.min || n > input.max) { setInvalid(true); return }
    const next = snapUIValue(n, input)
    setInvalid(false); setText(plain(next))
    if (next !== value) onChange(next)
  }
  const range = { min: formatUINumber(input.min, 'number', undefined, locale), max: formatUINumber(input.max, 'number', undefined, locale) }
  return <div className="iui-number iui-slider" role="group" aria-labelledby={`${id}-l`}>
    <span id={`${id}-l`}>{input.label}</span>
    <div className="iui-slider-row">
      <input type="range" min={input.min} max={input.max} step={input.step} value={value} aria-labelledby={`${id}-l`}
        aria-valuetext={input.unit ? `${plain(value)} ${input.unit}` : undefined}
        onChange={e => { editing.current = false; onChange(snapUIValue(Number(e.target.value), input)) }} />
      <span className="iui-slider-field" data-invalid={invalid || undefined}>
        <input type="text" inputMode="decimal" value={text} aria-labelledby={`${id}-l`} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-e` : undefined}
          onFocus={() => { editing.current = true }} onChange={e => { editing.current = true; setText(e.target.value) }} onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }} />
        {input.unit && <span className="iui-slider-unit">{input.unit}</span>}
      </span>
    </div>
    {invalid && <small id={`${id}-e`} className="iui-slider-error" role="alert">{t('iui.number.range', range)}</small>}
  </div>
}
