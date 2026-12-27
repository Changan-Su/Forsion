import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { ArrowLeft, Cloud, FileText, FolderOpen, RefreshCw, Search, Rocket, Share2 } from 'lucide-react'
import { getView, setActiveSpace, useSpaceStore, useWorkspace, WINDOW_SPACE_ID, type Leaf } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { useActiveMainType } from './activeMainType'
import { SidebarRow } from '../components/SidebarRow'
import './library.css'

registerMessages({
  'library.ribbon': { zh: '在导航栏显示「{name}」', en: 'Show {name} in the navigation bar' },
  'library.work': { zh: '工作文件', en: 'Work files' },
  'library.share': { zh: '共享与发布', en: 'Sharing & publishing' },
  'library.cloud': { zh: '蓬洲云', en: 'Penzor Cloud' },
  'library.back': { zh: '返回笔记', en: 'Back to notes' },
  'library.search': { zh: '搜索名称或来源', en: 'Search name or source' },
  'library.empty': { zh: '没有匹配的内容', en: 'No matching items' },
  'library.more': { zh: '加载更多会话', en: 'Load more sessions' },
  'library.open': { zh: '打开', en: 'Open' },
  'library.related': { zh: '打开关联会话', en: 'Open related chat' },
  'library.source': { zh: '回到会话', en: 'Go to chat' },
  'library.save': { zh: '存入当前智库', en: 'Save to current vault' },
  'library.error': { zh: '部分文件加载失败，点击刷新重试', en: 'Some files failed to load. Refresh to retry.' },
  'library.all': { zh: '最近文件', en: 'Recent files' },
  'library.project': { zh: '项目', en: 'Projects' },
  'library.session': { zh: '会话', en: 'Sessions' },
  'library.preview': { zh: '打开原文件查看内容', en: 'Open the original to view its contents' },
  'library.filter': { zh: '筛选', en: 'Filter' },
  'library.pick': { zh: '选择左侧条目预览', en: 'Select an item to preview' },
})

export function LibraryLinks() {
  const { t } = useI18n()
  const spaces = useSpaceStore(s => s.spaces)
  const here = useSpaceStore(s => s.activeSpaceId)
  if (here !== 'amadeus') return null
  const links = [
    { id: 'forsion-penzor', title: t('library.cloud'), Icon: Cloud, show: !WINDOW_SPACE_ID && spaces.some(s => s.id === 'forsion-penzor') },
    { id: 'library-shared', title: t('library.share'), Icon: Share2, show: window.amadeusCollab?.listAllShares && getView('library-shared') },
    { id: 'public-view', title: t('public.sites'), Icon: Rocket, show: window.tangu?.connectList && getView('public-view') },
    { id: 'library-work', title: t('library.work'), Icon: FolderOpen, show: getView('library-work') },
  ]
  return <>{links.map(({ id, title, Icon, show }) => show ? <button key={id} className="t2s-special" onClick={() => {
    if (id === 'forsion-penzor') return setActiveSpace(id)
    const ws = useWorkspace.getState()
    ws.openView(id, {}, 'main', { newTab: !ws.mainTabs.some(tab => tab.type === id) })
  }}><span className="t2s-special-ic"><Icon /></span><span className="t2s-special-title">{title}</span></button> : null)}</>
}

export function LibraryBack({ back }: { back: () => void }) {
  const { t } = useI18n()
  return <button className="t2s-special" onClick={back}><span className="t2s-special-ic"><ArrowLeft /></span><span className="t2s-special-title">{t('library.back')}</span></button>
}

// Only the active page projects its list into the notes column. Keep data and selection local to that page.
const useColumn = create<{ node: HTMLDivElement | null }>(() => ({ node: null }))
export function LibraryColumn() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!node) return
    useColumn.setState({ node })
    return () => { if (useColumn.getState().node === node) useColumn.setState({ node: null }) }
  }, [node])
  return <div ref={setNode} className="lib-column" />
}

interface Item { key: string; title: string; sub: string; warn?: string; time?: string }
export function Library<T extends Item>({ leaf, rows, filters, filter, change, refresh, loading, footer, empty, children }: {
  leaf: Leaf; rows: T[]; filters: readonly (readonly [string, string])[]; filter: string; change(value: string): void
  refresh(): void; loading: boolean; footer?: ReactNode; empty?: string; children(row: T): ReactNode
}) {
  const { t } = useI18n()
  const node = useColumn(s => s.node)
  // These pages are singletons. The global active panel becomes the sidebar on pointer down.
  const active = useActiveMainType(true) === leaf.type
  const [query, search] = useState('')
  const [key, select] = useState('')
  const visible = rows.filter(r => (r.title + ' ' + r.sub).toLowerCase().includes(query.trim().toLowerCase()))
  const selected = visible.find(r => r.key === key) ?? visible[0]
  const pos = selected ? visible.indexOf(selected) : -1
  const side = <aside className="t2s-side lib-side" onKeyDown={e => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.t2s-srow'))
    const i = e.target instanceof HTMLInputElement ? pos : e.target instanceof HTMLButtonElement ? buttons.indexOf(e.target) : -1
    if (i < 0) return
    e.preventDefault()
    const next = buttons[i + (e.key === 'ArrowDown' ? 1 : -1)]
    next?.focus()
    next?.click()
  }}>
    <LibraryBack back={() => useWorkspace.getState().closeLeaf(leaf.id)} />
    <div className="t2s-search"><Search size={13}/><input type="search" value={query} placeholder={t('library.search')} onChange={e => search(e.target.value)}/></div>
    <div className="lib-tools"><select value={filter} aria-label={t('library.filter')} onChange={e => change(e.target.value)}>{filters.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      <button className="icon-btn" title={t('public.refresh')} onClick={refresh}><RefreshCw size={14} className={loading ? 'pv-spin' : ''}/></button></div>
    <div className="lib-scroll">
      {visible.map(r => <SidebarRow key={r.key} as="button" className={r === selected ? 'active' : ''} title={r.title + '\n' + r.sub} lead={<FileText size={15}/>} onClick={() => select(r.key)}>
        <span className="lib-label"><span>{r.title}</span><small>{[r.warn, r.sub].filter(Boolean).join(' · ')}</small></span>{r.time && <small>{r.time}</small>}
      </SidebarRow>)}
      {!loading && !selected && !empty && <div className="t2s-hint">{t('library.empty')}</div>}
      {footer}
    </div>
  </aside>
  return <div className="lib-frame">
    {node && active ? createPortal(side, node) : <div className="lib-inline">{side}</div>}
    <div className="lib-main" key={selected?.key}>{selected ? children(selected) : <div className="lib-empty">{loading ? '…' : empty ?? t('library.empty')}</div>}</div>
  </div>
}
