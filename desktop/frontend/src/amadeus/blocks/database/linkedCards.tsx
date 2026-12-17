import { createContext, useContext, useEffect, useState } from 'react'
import type { DbFile, DbRow } from '@amadeus-shared/db/schema'
import { localDayKey } from '@amadeus-shared/db/viewQuery'
import { useI18n } from '../../../i18n'
import type { Item } from './combinedRows'

export type Drill = { owner: string; scope: string; field: string; value: string }
export const LinkedCards = createContext<{ point?: Drill; pick: React.Dispatch<React.SetStateAction<Drill | undefined>> } | null>(null)
export const Binding = createContext<{ id: string; opts: Record<string,string>; open: () => void } | null>(null)
export function useBinding() {
  const card = useContext(Binding)
  const link = useContext(LinkedCards)
  const id = card?.id
  const scope = card && JSON.stringify([card.opts.dbPath, card.opts.dashViewId])
  const linked = card?.opts.dashLinked === 'yes'
  const point = linked && link?.point?.scope === scope ? link?.point : undefined
  const pick = link?.pick
  const mine = !!point && point.owner === id
  useEffect(() => {
    if (mine) return () => pick?.(current => current?.owner === id && current.scope === scope ? undefined : current)
  }, [mine, pick, scope, id])
  return { card, point, mine, scope, pick, linked }
}

export function useBoundDay(enabled: boolean) {
  const [key, update] = useState(localDayKey)
  useEffect(() => {
    if (!enabled) return
    update(localDayKey())
    const timer = setInterval(() => update(localDayKey()), 60000)
    return () => clearInterval(timer)
  }, [enabled])
  return key
}

export function inRange(day: string, range: string | undefined, today: string) {
  if (!range || range === 'all') return true
  if (range === 'today') return day === today
  if (!day || range !== 'week') return false
  const d = new Date(today + 'T12:00:00')
  d.setDate(d.getDate() - (d.getDay() + 6) % 7)
  const start = localDayKey(d)
  d.setDate(d.getDate() + 7)
  return day >= start && day < localDayKey(d)
}

export function cellText(value: unknown) {
  return Array.isArray(value) ? value.map(String).join(', ') : String(value ?? '')
}

export function scopedRows(rows: DbRow[], db: DbFile, opts: Record<string,string>, point?: Drill) {
  const prop = opts.dashField
  const wanted = opts.dashEquals
  if (prop && !db.columns.some(c => c.id === prop)) return []
  return rows.filter(row => (!prop || !wanted || cellText(row.cells[prop]) === wanted) &&
    (!point || cellText(row.cells[point.field]) === point.value))
}

export function Projection({ rows, field, name, unavailable, toggle, labels }: {
  rows: { key: string; title: string; group: string; item?: Item }[]
  field: string
  name: string
  unavailable?: boolean
  toggle?: (item: Item) => void
  labels?: (group: string) => string
}) {
  const { card, point, mine, scope, pick, linked } = useBinding()
  const { locale } = useI18n()
  const zh = locale === 'zh'
  const [limit, more] = useState(60)
  if (!card || !scope) return null
  const display = card.opts.dashFace
  const counts = new Map<string,number>()
  for (const r of rows) counts.set(r.group, (counts.get(r.group) ?? 0) + 1)
  const groups = [...counts].sort((a,b) => b[1] - a[1])
  const label = (value: string) => labels?.(value) || value || (zh ? '未设置' : 'Not set')
  const missing = unavailable && !rows.length
  return <section className="cv-projection" data-face={display}>
    <header><button onClick={card.open}>{name} ↗</button>
      {point && <button onClick={() => pick?.(undefined)}>{zh ? '清除联动' : 'Clear selection'} ×</button>}</header>
    {unavailable && <small role="status">{missing ? (zh ? '来源未连接' : 'Source unavailable') : (zh ? '仅统计已连接来源' : 'Connected sources only')}</small>}
    {!missing && (display === 'number' ? <strong>{new Intl.NumberFormat(locale).format(rows.length)}</strong> :
      !rows.length ? <p>{zh ? '没有匹配的记录' : 'No matching records'}</p> :
      display === 'chart' ? groups.slice(0,limit).map(([value,n]) =>
        <button className="cv-segment" key={value} disabled={!linked}
          aria-pressed={mine && point?.value === value && point.field === field}
          onClick={() => pick?.(mine && point?.value === value && point.field === field ? undefined : { owner: card.id, scope, field, value })}>
          <span>{label(value)}</span><i><i style={{ width: 100 * n / groups[0][1] + '%' }}/></i><b>{n}</b>
        </button>) : rows.slice(0,limit).map(({key,title,group,item}) =>
          <div key={key} className="cv-prow">
            {item?.toggle && toggle && <input type="checkbox" aria-label={title} checked={!!item.done} onChange={() => toggle(item)}/>}
            <span>{title}</span><small>{label(group)}</small>
          </div>))}
    {display !== 'number' && (display === 'chart' ? groups.length : rows.length) > limit &&
      <button onClick={() => more(limit + 60)}>{zh ? '显示更多' : 'Show more'}</button>}
  </section>
}

export const HomeVault = createContext<string | null>(null)

export function BindingOptions({ db, combined, value, set }: {
  db: DbFile; combined: boolean; value: Record<string,string>; set: (v: Record<string,string>) => void
}) {
  const zh = useI18n().locale === 'zh'
  const fields = combined ? [['source',zh?'来源':'Source'],['day',zh?'日期':'Date'],['status',zh?'完成状态':'Status']] :
    db.columns.map(c => [c.id,c.name])
  const field = value.dashField || fields[0]?.[0]
  const checks = db.columns.filter(c => c.type === 'checkbox')
  const values = combined ? field === 'status' ? ['open','done','other'] : [] :
    [...new Set(db.rows.map(r => cellText(r.cells[field])).filter(Boolean))].slice(0,300)
  return <aside className="cv-binding">
    <label>{zh?'显示方式':'Display'}<select value={value.dashFace || 'native'} onChange={e => set({...value,dashFace:e.target.value})}>
      {['native','list','number','chart'].map((k,i) => <option key={k} value={k}>{(zh?['已存视图','清单','数字','图表']:['Saved view','List','Number','Chart'])[i]}</option>)}
    </select></label>
    {!combined && checks.length > 0 && value.dashFace === 'list' && <label>{zh?'勾选写回':'Update checkbox'}<select value={value.dashCheck || ''} onChange={e => set({...value,dashCheck:e.target.value})}>
      <option value="">{zh?'只读':'Read only'}</option>{checks.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select></label>}
    {combined && <label>{zh?'时间范围':'Dates'}<select value={value.dashRange || 'all'} onChange={e => set({...value,dashRange:e.target.value})}>
      <option value="all">{zh?'全部':'All'}</option><option value="today">{zh?'今天':'Today'}</option><option value="week">{zh?'本周':'This week'}</option>
    </select></label>}
    <label>{zh?'分组字段':'Group by'}<select value={field} onChange={e => set({...value,dashField:e.target.value,dashEquals:''})}>
      {fields.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    {!!(values.length || value.dashEquals) && <label>{zh?'仅此卡筛选':'Card filter'}<select value={value.dashEquals || ''} onChange={e => set({...value,dashEquals:e.target.value})}>
      <option value="">{zh?'全部':'All'}</option>
      {Array.from(new Set([...values,value.dashEquals])).filter(Boolean).map(v => <option key={v} value={v}>{combined && zh ? ({ open:'未完成',done:'已完成',other:'其他' } as Record<string,string>)[v] || v : v}</option>)}
    </select></label>}
    <label><input type="checkbox" checked={value.dashLinked === 'yes'} onChange={e => set({...value,dashLinked:e.target.checked?'yes':''})}/>{zh?'联动此页的同视图卡片':'Link cards using this view on this page'}</label>
  </aside>
}
