import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ChevronRight, FileText, LayoutGrid, ListTodo, Plus, SquarePen, Search, X, type LucideIcon } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { OverlayAt, type DashboardCardSize, type TextAnchor } from '@lcl/engine'
import './widgetLibrary.css'

registerMessages({
  'widgets.library': { zh: '组件库', en: 'Widget library' },
  'widgets.browse': { zh: '浏览全部组件', en: 'Browse all widgets' },
  'widgets.add': { zh: '添加组件', en: 'Add widget' },
  'widgets.search': { zh: '搜索组件或视图', en: 'Search widgets or views' },
  'widgets.none': { zh: '没有匹配的组件', en: 'No matching widgets' },
  'widgets.all': { zh: '全部', en: 'All' },
  'widgets.daily': { zh: '日常', en: 'Daily' },
  'widgets.data': { zh: '数据', en: 'Data' },
  'widgets.content': { zh: '内容', en: 'Content' },
  'widgets.views': { zh: '应用视图', en: 'App views' },
  'widgets.agent': { zh: 'Agent', en: 'Agent' },
  'widgets.close': { zh: '关闭组件库', en: 'Close widget library' },
  'widgets.choose': { zh: '选择数据源', en: 'Choose source' },
  'widgets.configure': { zh: '配置组件', en: 'Configure widget' },
  'widgets.save': { zh: '应用', en: 'Apply' },
  'widgets.mode': { zh: '显示方式', en: 'Display' },
  'widgets.full': { zh: '完整视图', en: 'Full view' },
  'widgets.summary': { zh: '摘要', en: 'Summary' },
  'widgets.source': { zh: '来源', en: 'Source' },
  'widgets.quick': { zh: '常用组件', en: 'Quick add' },
  'widgets.detail': { zh: '展开查看并操作完整内容', en: 'View and interact with full content' },
  'widgets.compact': { zh: '只显示重点，适合并排摆放', en: 'Keep highlights side by side' },
  'widgets.bind': { zh: '下一步选择文件或已有视图', en: 'Choose a file or saved view next' },
  'widgets.setup': { zh: '继续设置', en: 'Continue setup' },
})

const groups = ['all', 'daily', 'data', 'content', 'agent', 'views'] as const
type Group = typeof groups[number]
export type LibraryItem = {
  id: string
  title: string
  Icon: LucideIcon
  group: Exclude<Group, 'all'>
  sizes?: readonly DashboardCardSize[]
  initial?: DashboardCardSize
  summarySize?: DashboardCardSize
  canExpand?: boolean
  full?: boolean
  source?: string
  next?: 'choose' | 'setup'
  apply: (size?: DashboardCardSize, full?: boolean) => void
}
const match = (item: LibraryItem, query: string) => (item.title + ' ' + item.id).toLowerCase().includes(query.trim().toLowerCase())

// Never mount a second live view for a thumbnail. Editors and plugin views can
// own file handles, polling timers and keyboard scopes.
function Preview({ item, full }: { item: LibraryItem; full?: boolean }) {
  const id = item.id
  const shape = /week|calendar/.test(id) ? 'week' : /todo|tasks/.test(id) ? 'tasks'
    : id === 'stat' ? 'metric' : id === 'chart' ? 'chart' : /clock/.test(id) ? 'clock'
    : id === 'home-resume' ? 'book' : item.group === 'agent' ? 'agent'
    : /db|directory/.test(id) ? 'table' : /welcome|recent/.test(id) ? 'row' : 'page'
  return <div aria-hidden="true" className="wl-preview" data-shape={shape} data-full={full || undefined}>
    {shape === 'clock' ? <strong>09:41</strong>
      : shape === 'metric' ? <><strong>24</strong><i> / 36</i></>
      : shape === 'tasks' ? [53, 36, 60, 43, 50].slice(0, full ? 5 : 3).map(n =>
        <div className="wl-check" key={n}><i/><i style={{ width: n + '%' }}/><i/></div>)
      : shape === 'row' ? [0, 1, 2].map((n) => {
        const Icon = id === 'home-recent' ? FileText : [SquarePen, ListTodo, Plus][n]
        return <i key={n}><Icon size={15}/></i>
      })
      : shape === 'week' ? <>
        <div className="wl-days">{Array.from({ length: full ? 28 : 7 }, (_, i) => <i key={i}>{i + 1}</i>)}</div>
        {!full && <div className="wl-check"><i/><i style={{ width: '54%' }}/><i/></div>}
      </>
      : shape === 'chart' ? <div className="wl-bars">{[34, 60, 46, 79, 58, 95].map((n,i) => <i key={i} style={{ height: n + '%' }}/>)}</div>
      : shape === 'table' ? <div className="wl-table">{Array.from({length:12}, (_,i) => <i key={i}/>)}</div>
      : <><item.Icon size={20}/><div className="wl-lines"><i/><i/><i/>{full && <><i/><i/></>}</div></>}
  </div>
}

export function WidgetLibrary({ items, editing, anchor, dismiss }: {
  items: LibraryItem[]; editing?: LibraryItem; anchor?: TextAnchor; dismiss: () => void
}) {
  const { t } = useI18n()
  const [gallery, show] = useState(!!editing)
  const [query, search] = useState('')
  const [group, filter] = useState<Group>('all')
  const [picked, pick] = useState<string>()
  const [size, resize] = useState<DashboardCardSize | undefined>(editing?.initial)
  const [full, expand] = useState(!!editing?.full)
  const dialog = useRef<HTMLDialogElement>(null)
  const visible = items.filter(item => (group === 'all' || item.group === group) && match(item, query))
  const selected = editing ?? visible.find(item => item.id === picked) ?? visible[0]
  const displayedSize = size ?? (editing && editing.full === full ? editing.initial
    : full ? 'workspace' : selected?.summarySize ?? selected?.initial)
  const select = (item?: LibraryItem) => { pick(item?.id); resize(undefined); expand(false) }
  const apply = (item: LibraryItem) => {
    dismiss()
    item.apply(editing && full === editing.full && size === editing.initial ? undefined : size, full)
  }
  useEffect(() => {
    const el = dialog.current
    if (gallery && el && !el.open) el.showModal()
    return () => { if (el?.open) el.close() }
  }, [gallery])
  const input = <label className="wl-search"><Search size={16}/><input autoFocus type="search" value={query}
    placeholder={t('widgets.search')} aria-label={t('widgets.search')}
    onChange={e => { search(e.target.value); select() }}
    onKeyDown={e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && selected) { e.preventDefault(); apply(selected) }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss() }
    }}/></label>
  if (!gallery) return <>
    <div className="ui-popover-backdrop" onClick={dismiss}/>
    <OverlayAt x={0} y={0} anchor={anchor} gap={6} alignEnd className="wl-quick ui-popover" onKeyDown={e => { if (e.key === 'Escape') dismiss() }}>
      {input}
      {!query && <small>{t('widgets.quick')}</small>}
      <div className="wl-results">
        {visible.slice(0, query ? undefined : 6).map(item =>
          <button key={item.id} data-widget={item.id} onClick={() => apply(item)}>
            <item.Icon size={16}/><span>{item.title}</span>{item.next ? <ChevronRight size={14}/> : <Plus size={14}/>}
          </button>)}
        {!visible.length && <small>{t('widgets.none')}</small>}
      </div>
      <button className="wl-browse" onClick={() => show(true)}><LayoutGrid size={16}/><span>{t('widgets.browse')}</span><ArrowRight size={15}/></button>
    </OverlayAt>
  </>
  return <dialog className="wl-gallery" ref={dialog} data-edit={!!editing || undefined}
    aria-label={t('widgets.library')} onCancel={dismiss} onClick={e => { if (e.target === e.currentTarget) dismiss() }}>
    <div className="wl-window">
      <header><strong>{t(editing ? 'widgets.configure' : 'widgets.library')}</strong>{!editing && input}
        <button aria-label={t('widgets.close')} onClick={dismiss}><X size={18}/></button></header>
      {!editing && <div className="wl-tabs">{groups.filter(g => g === 'all' || items.some(i => i.group === g)).map(g =>
        <button key={g} aria-pressed={group === g} onClick={() => { filter(g); select() }}>{t(`widgets.${g}`)}</button>)}</div>}
      <div className="wl-body">
        {!editing && <div className="wl-tiles">
          {visible.map(item => <button key={item.id} data-widget={item.id} aria-pressed={selected === item}
            onClick={() => select(item)}>
            <Preview item={item}/><span><item.Icon size={15}/>{item.title}</span>
          </button>)}
          {!visible.length && <p>{t('widgets.none')}</p>}
        </div>}
        {selected && <section>
          <div className="wl-config">
            <Preview item={selected} full={full}/>
            <strong>{selected.title}</strong>
            {selected.source && <small>{t('widgets.source')} · {selected.source}</small>}
            {selected.canExpand && <>
              <label>{t('widgets.mode')}</label>
              <div className="wl-pills">{[false, true].map(mode => <button key={String(mode)} aria-pressed={full === mode}
                onClick={() => { expand(mode); resize(undefined) }}>{t(mode ? 'widgets.full' : 'widgets.summary')}</button>)}</div>
              <small>{t(full ? 'widgets.detail' : 'widgets.compact')}</small>
            </>}
            {selected.sizes && <><label>{t('dashgrid.menuSize')}</label>
              <div className="wl-pills">{(full ? ['lg','full','workspace'] as const : selected.sizes).map(key =>
                <button key={key} aria-pressed={displayedSize === key} onClick={() => resize(key)}>
                  {t(`dashgrid.size.${key}`)}
                </button>)}</div>
            </>}
            {selected.next === 'choose' && <small>{t('widgets.bind')}</small>}
          </div>
          <button className="wl-confirm" onClick={() => apply(selected)}>
            {editing ? <Check size={16}/> : selected.next ? <ArrowRight size={16}/> : <Plus size={16}/>}
            {t(editing ? 'widgets.save' : selected.next ? 'widgets.' + selected.next : 'widgets.add')}
          </button>
        </section>}
      </div>
    </div>
  </dialog>
}
