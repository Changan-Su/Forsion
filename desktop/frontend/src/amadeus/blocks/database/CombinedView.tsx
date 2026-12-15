import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { CombinedSources, SourceIcon } from './CombinedSources'
import { ArrowLeftRight, ArrowUpRight, Check, ChevronDown, Layers, Search, ChevronLeft, ChevronRight, Circle, CircleCheck, Link2, Link2Off, LockKeyhole, Settings2, X } from 'lucide-react'
import type { CombinedSpec } from '@amadeus-shared/db/schema'
import { localDayKey } from '@amadeus-shared/db/viewQuery'
import { useI18n } from '../../../i18n'
import { findMdMark } from '../../store/mdMarkStore'
import { getNativeRecord, isNativeSource, type NativeRecord } from '../../plugins/nativeRecords'
import { useDatabaseCore } from '../../plugins/databaseCore'
import type { DatabaseSourceRecord, PluginContext, PluginDatabase } from '../../plugins/types'
import { collectRows, type Inputs, type Item, type Layout } from './combinedRows'
import './combined.css'

const layouts: Record<Layout, [string, string]> = {
  chart: ['图表', 'Chart'], list: ['清单', 'List'], week: ['周历', 'Week'],
  board: ['看板', 'Board'], timeline: ['时间线', 'Timeline'], table: ['表格', 'Table'], gallery: ['画廊', 'Gallery'],
}
const empty: Inputs = { databases: [], notes: [], feeds: new Map(), ready: false, notesReady: false }

function configNeedsDirectory(ids: string[]) {
  return ids.some(id => id === 'self' || id === 'tasks' || id === 'calendar' || id.startsWith('db:'))
}

function useInputs(context: PluginContext, sources: string, managing: boolean) {
  const [input, set] = useState(empty)
  // Looking up source names must not tear down record subscriptions or reset scroll.
  const [directory, setDirectory] = useState<PluginDatabase[]>([])
  const ids: string[] = useMemo(() => JSON.parse(sources), [sources])
  // Directory discovery can register unrelated agents while this menu is open.
  const feeds = useDatabaseCore(useShallow(state => new Map(ids.map(id => [id, state.feeds.get(id)] as const))))
  const lookup = managing && !configNeedsDirectory(ids)
  useEffect(() => {
    if (!lookup || !context.databases) return
    let alive = true
    const stop = context.databases.subscribe(({ databases }) => { if (alive) setDirectory(databases) })
    return () => { alive = false; stop(); setDirectory([]) }
  }, [lookup, context])
  useEffect(() => {
    const calendar = ids.includes('tasks') || ids.includes('calendar')
    let alive = true
    const off: (() => void)[] = []
    set(empty)
    if (configNeedsDirectory(ids)) {
      if (context.databases) off.push(context.databases.subscribe(({ databases, ready }) => {
        if (alive) set(prev => ({ ...prev, databases, ready }))
      }))
    }
    if (calendar) {
      if (context.calendar?.subscribe) off.push(context.calendar.subscribe(snapshot => {
        if (alive) set(prev => ({ ...prev, calendar: snapshot }))
      }))
      if (context.noteTasks) off.push(context.noteTasks.subscribe(({ tasks, ready }) => {
        if (alive) set(prev => ({ ...prev, notes: ready ? tasks : [], notesReady: ready }))
      }))
    }
    for (const id of new Set(ids)) {
      const feed = feeds.get(id)
      if (!feed) continue
      const publish = (rows: readonly DatabaseSourceRecord[] | null) => {
        if (!alive) return
        let snapshot: DatabaseSourceRecord[] | undefined
        try {
          if (Array.isArray(rows)) {
            const keys = new Set<string>()
            snapshot = rows.map(r => {
              const { id, title, date, done } = r
              if (typeof id !== 'string' || !id || keys.has(id) || typeof title !== 'string') throw Error()
              keys.add(id)
              return { id, title, date: typeof date === 'string' ? date : undefined, done: typeof done === 'boolean' ? done : undefined }
            })
          }
        } catch { snapshot = undefined }
        set(prev => {
          const feeds = new Map(prev.feeds)
          if (snapshot) feeds.set(id, snapshot)
          else feeds.delete(id)
          return { ...prev, feeds }
        })
      }
      try { off.push(feed.subscribe(publish)) } catch { publish(null) }
    }
    return () => {
      alive = false
      for (const stop of off) { try { stop() } catch { /* isolate plugin teardown */ } }
    }
  }, [context, feeds, ids])
  return { input, directory: lookup ? directory : input.databases }
}

type Pick = { side: number; key: 'source' | 'day'; value: string }
type Props = {
  Menu: React.ComponentType<{ x: number; y: number; anchorTop?: number; alignEnd?: boolean; onClose: () => void; children: React.ReactNode }>
  embedded: boolean
  context: PluginContext
  self: PluginDatabase
  spec: CombinedSpec
  save?: (patch: Partial<CombinedSpec>) => void
  open: (id: string) => void
  reference: string
}
// Keep collection memoized independently of the local activity controls.
// Expose plain searchable text to the normal view filter, but render the
// original title and metadata separately. No metadata is written to a DbRow.
function useActivityRows(filter: string, lookup: (r:Item) => NativeRecord | undefined,
  build: () => ReturnType<typeof collectRows>, dependencies: React.DependencyList) {
  const result = useMemo(build, dependencies)
  if (!filter && !result.items.some(item => item.source.startsWith('plugin:core-activity:'))) return result
  const items: Item[] = []
  for (const item of result.items) {
    if (!item.source.startsWith('plugin:core-activity:')) {
      if (!filter) items.push(item)
      continue
    }
    const row = lookup(item)
    if (!row || (filter === 'unread' && !row.unread) || (filter === 'reports' && !row.report)) continue
    items.push({ ...item, title: [row.title,row.from,row.to,row.category].join(' · ') })
  }
  return { ...result, items }
}

function week(offset: number) {
  const date = new Date(Date.now())
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() - (date.getDay() + 6) % 7 + offset * 7)
  return Array.from({ length: 7 }, () => {
    const value = localDayKey(date)
    date.setDate(date.getDate() + 1)
    return value
  })
}

export function CombinedView({ Menu, embedded, context, self, spec, save, open, reference }: Props) {
  const { locale, t: tr } = useI18n()
  const t = (zh: string, en: string) => locale === 'zh' ? zh : en
  const [draft, edit] = useState<string[] | null>(null)
  const [anchor, setAnchor] = useState<DOMRect>()
  const [settings, showSettings] = useState(false)
  const [copied, markCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => markCopied(''), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])
  const [search, searchFor] = useState('')
  const [pick, select] = useState<Pick>()
  const [activityFilter, filterActivity] = useState('')
  const [detail, inspect] = useState('')
  const [offset, shift] = useState(0)
  const [message, notify] = useState('')
  const [summary, compact] = useState(false)
  const [local, setLocal] = useState<Partial<CombinedSpec>>({})
  const [shared, setShared] = useState(!embedded && !!save)
  const [pageSize, more] = useState(100)
  const [source, limit] = useState('')
  const providers = useDatabaseCore(s => s.feeds)
  const config = shared ? spec : { ...spec, ...local }
  const { input, directory } = useInputs(context, JSON.stringify(config.sources), !!draft)
  const labels = new Map<string, string>([
    ['self', self.name || self.path], ['tasks', t('待办', 'Tasks')], ['calendar', t('日历', 'Calendar')],
  ])
  for (const db of directory) if (db.path !== self.path) labels.set('db:' + db.path, db.name || db.path)
  for (const [id, feed] of providers) labels.set(id, feed.title)
  const discover = !!draft || config.sources.some(id => id.startsWith('plugin:core-activity:agent-'))
  useEffect(() => {
    if (!discover || !providers.has('plugin:core-activity:mail')) return
    const refresh = () => { if (!document.hidden) window.dispatchEvent(new Event('activity-discover')) }
    refresh()
    const timer = window.setInterval(refresh, 30000)
    return () => window.clearInterval(timer)
  }, [discover, providers.has('plugin:core-activity:mail')])
  for (const id of config.sources) if (!labels.has(id)) labels.set(id,
    id.startsWith('plugin:core-activity:') ? t('动态来源不可用','Activity source unavailable') : id)
  const name = (id: string) => labels.get(id) || id
  const meta = (r: Item) => getNativeRecord(providers.get(r.source),r.key)
  const mailbox = providers.get('plugin:core-activity:mail')
  const desktop = isNativeSource(mailbox)
  useEffect(() => { edit(null); inspect(''); markCopied('') }, [mailbox])
  const hasActivity = config.sources.some(id => isNativeSource(providers.get(id)))
  const activity = desktop && hasActivity
  const { items, duplicates, unavailable } = useActivityRows(hasActivity ? activityFilter : '', meta, () =>
    collectRows(config, input, context, self.path, self, open, note => {
      const current = findMdMark(note.id)
      return !!current && current.text === note.text && current.due === note.due &&
        current.checked === note.checked && current.isTask === note.isTask
    }), [spec, local, shared, input, context, self, open])
  const dates = week(offset)
  const visible = items.filter(r => (!source || r.via.includes(source)) && r.title.toLowerCase().includes(search.trim().toLowerCase()))
  const selected = items.find(r => r.key === detail)
  const failed = () => notify(t('原消息不可用，请检查来源和账号','Original message unavailable. Check the source and account.'))
  const update = (patch: Partial<CombinedSpec>) => {
    if (save && shared) save(patch)
    else setLocal(prev => ({ ...prev, ...patch }))
    select(undefined)
  }
  const run = (action: () => boolean) => {
    notify(action() ? '' : t('记录已变化或不可写，请重新打开。', 'Record changed or is read-only. Reopen it.'))
    inspect('')
  }
  const day = (key: string) => key ? key.slice(5) : t('未排期', 'Unscheduled')
  const layout = (side: 'left' | 'right') =>
    <select aria-label={side === 'left' ? t('左侧视图', 'Left view') : t('右侧视图', 'Right view')} value={config[side] ?? ''}
      onChange={e => update({ [side]: e.target.value || undefined })}>
      {side === 'right' && <option value="">{t('单视图', 'Single view')}</option>}
      {Object.entries(layouts).map(([id, text]) => <option key={id} value={id}>{t(...text)}</option>)}
    </select>
  const actions = (original: NativeRecord) => {
    const openLabel = t('打开原消息','Open original')
    const copyLabel = copied === original.link ? t('已复制消息链接','Message link copied') : t('复制消息链接','Copy message link')
    return <span className="cv-original-actions">
      <button data-open-original="" title={openLabel} aria-label={openLabel} onClick={() => {
        void original.open().then(ok => { if (!ok) failed() },failed)
      }}><ArrowUpRight/></button>
      <button data-copy-original="" title={copyLabel} aria-label={copyLabel} onClick={() => {
        void navigator.clipboard.writeText(original.link).then(
          () => markCopied(original.link), () => notify(t('未能复制链接','Could not copy link')))
      }}>{copied === original.link ? <Check/> : <Link2/>}</button>
    </span>
  }
  const title = (r: Item) => {
    const row = meta(r)
    if (!row) return <button className="cv-title" onClick={() => inspect(r.key)}>{r.title || t('无标题','Untitled')}</button>
    const conversation = r.source === 'plugin:core-activity:chats' || r.source === 'plugin:core-activity:requests'
    const description = conversation && row.title === row.from ? row.category : row.from + ' → ' + row.to + ' · ' + row.category
    return <div className="cv-message" data-selected={detail === r.key} data-unread={row.unread}>
      <button className="cv-title" aria-pressed={detail === r.key} onClick={() => inspect(detail === r.key ? '' : r.key)}>
        <span className="cv-activity" data-unread={row.unread}>
          <span title={row.title}>{row.title || t('无标题','Untitled')}</span>
          <small title={description}>{row.unread && <i aria-label={tr('combined.unread')} role="img"/>}{description}</small>
        </span>
      </button>
      {actions(row)}
    </div>
  }
  const check = (r: Item) => meta(r) ? <SourceIcon id={r.source}/> : r.toggle && save ? <button aria-label={t('切换完成状态', 'Toggle completion')} onClick={() => run(r.toggle!)}>{r.done ? <CircleCheck/> : <Circle/>}</button> : r.done ? <CircleCheck/> : <LockKeyhole/>
  const pane = (style: Layout, side: number) => {
    const linked = config.right && config.linked
    const drill = pick && !linked && pick.side === side
    const matches = pick && (drill || linked && pick.side !== side) ? visible.filter(r => r[pick.key] === pick.value) : visible
    if (drill) style = 'list'
    const data = style === 'chart' || style === 'week' || style === 'timeline'
      ? matches.filter(r => !r.day || dates.includes(r.day)) : matches
    const group = (key: Pick['key'], value: string, text: string) =>
      <button aria-pressed={pick?.key === key && pick.value === value && side === pick.side}
        onClick={() => select(pick?.key === key && pick.value === value && side === pick.side ? undefined : { side, key, value })}>{text}</button>
    const buckets = new Map<string, Item[]>()
    const kinds = Array.from(new Set(data.map(r => r.source)))
    const counts = new Map<string, Map<string, number>>()
    const schedule = style === 'week' || style === 'timeline' || style === 'chart'
    if (schedule) dates.forEach(d => buckets.set(d, []))
    for (const r of style === 'chart' ? data : data.slice(0, pageSize)) {
      const key = style === 'board' ? r.source : r.day
      if (schedule && key && !dates.includes(key)) continue
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key)!.push(r)
      if (style === 'chart') {
        const segment = counts.get(key) ?? new Map<string, number>()
        segment.set(r.source, (segment.get(r.source) ?? 0) + 1)
        counts.set(key, segment)
      }
    }
    const groups = [...buckets]
    const peak = groups.reduce((n, [, rows]) => Math.max(n, rows.length), 1)
    const row = (r: Item) => <div className="cv-row" key={r.key} data-done={r.done}>
      {check(r)}{title(r)}{style === 'table' && group('source', r.source, name(r.source))}
      {group('day', r.day, day(r.day) + ' ' + r.time)}
    </div>
    return <section className="cv-pane">
      <div className="cv-bar"><b>{t(...layouts[style])}</b> {data.length}</div>
      {!data.length ? <p>{t('没有匹配的记录', 'No matching records')}</p> :
      style === 'chart' ? <>
        <div className="cv-chart">{groups.map(([key, rows]) =>
          <div key={key} onClick={() => select(pick?.side === side && pick.key === 'day' && pick.value === key ? undefined : { side, key: 'day', value: key })}>
            <span>{rows.length}</span>
            {kinds.map((id, index) => <i key={id} data-color={index % 4} style={{ height: 120 * (counts.get(key)?.get(id) ?? 0) / peak }}/>)}
            <div onClick={e => e.stopPropagation()}>{group('day', key, day(key))}</div>
          </div>)}</div>
        <div className="cv-bar">{kinds.map((k,i) => <span key={k}><i data-color={i % 4}/>{group('source', k, name(k))}</span>)}</div>
      </> : style === 'board' || style === 'week' ?
        <div className="cv-lanes">{groups.map(([key, rows]) => <div key={key}>
          {style === 'week' ? group('day', key, day(key)) : group('source', key, name(key))}
          {rows.map(r => <div key={r.key} data-done={r.done}>{title(r)}<small>{style === 'board' ? day(r.day) : name(r.source)} {r.time}</small></div>)}
        </div>)}</div> :
      style === 'timeline' ? groups.filter(([, rows]) => rows.length).map(([key, rows]) =>
        <div className="cv-time" key={key}>{group('day', key, day(key))}
          {rows.slice().sort((a,b) => a.time.localeCompare(b.time)).map(row)}</div>) :
      <div className={'cv-' + style}>{data.slice(0, pageSize).map(row)}</div>}
      {style !== 'chart' && data.length > pageSize && <button onClick={() => more(n => n + 100)}>{t('加载更多','Show more')}</button>}
    </section>
  }
  const manage = <button className="cv-manage" title={t('管理数据源','Sources')} aria-expanded={!!draft} onClick={e => {
    setAnchor(e.currentTarget.getBoundingClientRect())
    edit(draft ? null : config.sources)
  }}>{activity ? <Layers/> : <Settings2/>}{activity ? tr('combined.sources') : t('管理数据源', 'Sources')} · {config.sources.length}{activity && <ChevronDown/>}</button>
  const showOptions = !activity || settings
  const applySources = () => {
    if (!draft?.length) return
    update({ sources: draft })
    edit(null)
    limit('')
    inspect('')
  }
  // The menu must sit outside the inline-size container, like the other database menus.
  return <>
    {draft && desktop && anchor && <Menu alignEnd={activity} x={activity ? anchor.right : anchor.left} y={anchor.bottom + 4} anchorTop={anchor.top - 4} onClose={() => edit(null)}>
      <CombinedSources labels={labels} draft={draft} edit={edit} shared={shared}
        apply={applySources}/>
    </Menu>}
    <div className="cv" data-activity-view={activity || undefined} onKeyDown={e => { if (e.key === 'Escape') { inspect(''); edit(null); showSettings(false); select(undefined) } }}>
    <div className="cv-bar cv-toolbar">
      {!activity && manage}
      <select value={source} aria-label={t('仅此处', 'Local filter')} onChange={e => { limit(e.target.value); select(undefined) }}>
        <option value="">{t('全部来源', 'All sources')}</option>
        {Array.from(new Set([...config.sources, ...items.map(r => r.source), ...(source ? [source] : [])])).map(id => <option key={id} value={id}>{name(id)}</option>)}
      </select>
      {hasActivity && <select aria-label={t('动态筛选','Activity filter')} value={activityFilter}
        onChange={e => { filterActivity(e.target.value); select(undefined); inspect('') }}>
        <option value="">{t('全部记录','All records')}</option>
        <option value="unread">{t('未读消息','Unread messages')}</option>
        <option value="reports">{t('Agent 来信','Agent letters')}</option>
      </select>}
      {activity ? <label className="cv-search"><Search/>
        <input type="search" placeholder={tr('combined.search')} aria-label={tr('combined.search')} value={search} onChange={e => searchFor(e.target.value)}/>
      </label> : <input type="search" placeholder={t('仅此处搜索', 'Local search')} value={search} onChange={e => searchFor(e.target.value)}/>}
      {activity && <button className="cv-options" aria-expanded={settings} title={tr('combined.settings')}
        aria-label={tr('combined.settings')} onClick={() => showSettings(!settings)}><Settings2/></button>}
      {(!activity || settings || summary) && <button onClick={() => compact(!summary)}>{summary ? t('完整视图','Full view') : t('摘要','Summary')}</button>}
      <button title={t('复制引用','Copy link')} aria-label={t('复制引用','Copy link')} onClick={async () => {
        try { await navigator.clipboard.writeText(reference); if (activity) markCopied(reference); else notify(t('已复制笔记引用','Note link copied')) }
        catch { notify(reference) }
      }}>{activity ? (copied === reference ? <Check/> : <Link2/>) : t('复制引用','Copy link')}</button>
      {activity && manage}
    </div>
    {draft && !desktop && <div className="cv-settings">
      <b>{t('选择要合并的来源', 'Choose sources to combine')}</b>
      {[...labels].map(([id, label]) => <label key={id}><input type="checkbox" checked={draft.includes(id)}
        onChange={e => edit(e.target.checked ? [...draft,id] : draft.filter(x => x !== id))}/>{label} <small>{id.startsWith('plugin:') ? t('插件 · 只读','Plugin · read-only') : id.startsWith('db:') ? id.slice(3) : ''}</small></label>)}
      <div className="cv-bar">
        <button onClick={() => edit(null)}>{t('取消','Cancel')}</button>
        <button disabled={!draft.length} onClick={applySources}>{shared ? t('更新共享视图','Update shared view') : t('仅应用到此处','Apply locally')}</button>
      </div>
    </div>}
    {unavailable.size > 0 && <p role="status">{t('部分来源未就绪，当前只显示已加载的记录','Partial data, some sources are unavailable')} · {[...unavailable].map(name).join(', ')}</p>}
    {(showOptions || summary) && <div className="cv-bar">
      <b>{visible.length} {t('项', 'items')}</b>
      {visible.filter(r => r.done === false).length} {t('项待办未完成', 'open tasks')}
      {duplicates > 0 && <span>{t('已合并重复项','Duplicates merged')} · {duplicates}</span>}
      <button aria-pressed={!!config.unfinished} onClick={() => update({ unfinished: !config.unfinished })}>{t('隐藏已完成','Hide completed')}</button>
    </div>}
    {!summary && <div className="cv-bar cv-layout">
      {showOptions && <>
      {layout('left')}{layout('right')}
      {config.right && <>
        <button title={t('交换左右','Swap sides')} onClick={() => update({ left: config.right, right: config.left })}><ArrowLeftRight/></button>
        <button aria-pressed={config.linked} onClick={() => update({ linked: !config.linked })}>{config.linked ? <Link2/> : <Link2Off/>}{t('联动','Link')}</button>
      </>}
      <button disabled={!save || !!draft} aria-pressed={shared} onClick={() => {
        setShared(!shared); limit(''); select(undefined); inspect('')
      }}>{shared ? t('编辑共享布局','Editing shared layout') : t('仅此处 · 临时','Local · temporary')}</button>
      </>}
      {[config.left,config.right].some(k => k === 'chart' || k === 'week' || k === 'timeline') && <>
        <button onClick={() => { shift(offset-1); select(undefined) }}><ChevronLeft/></button>
        <button onClick={() => { shift(0); select(undefined) }}>{dates[0]} – {day(dates[6])}</button>
        <button onClick={() => { shift(offset+1); select(undefined) }}><ChevronRight/></button>
      </>}
      {pick && <button onClick={() => select(undefined)}><X/>{pick.key === 'day' ? day(pick.value) : name(pick.value)}</button>}
    </div>}
    {message && <button role="status" onClick={() => notify('')}>{message}<X/></button>}
    {selected && !meta(selected) && <div className="cv-bar cv-settings">
      <b>{selected.title}</b> {selected.via.map(name).join(' · ')} {selected.time}
      {check(selected)}
      {selected.move && save ? <form key={selected.key + selected.day} onSubmit={e => {
        e.preventDefault()
        const date = new FormData(e.currentTarget).get('day')
        if (typeof date === 'string' && date) run(() => selected.move!(date))
      }}>
        <input name="day" type="date" required defaultValue={selected.day}/>
        <button type="submit">{t('改期','Reschedule')}</button>
      </form> : selected.day}
      {selected.open && <button onClick={() => { inspect(''); selected.open!() }}>{t('打开记录','Open record')}</button>}
      <button onClick={() => inspect('')}><X/></button>
    </div>}
    {!summary && <div className="cv-panes">{pane(config.left, 0)}{config.right && pane(config.right, 1)}</div>}
    </div>
  </>
}
