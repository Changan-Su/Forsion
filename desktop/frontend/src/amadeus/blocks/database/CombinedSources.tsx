import { useFocusTrap } from '../../../hooks/useFocusTrap'
import { useRef, useState } from 'react'
import { BookOpen, Bot, CalendarDays, Check, CircleHelp, Database, Inbox, ListChecks, MessageCircle, Puzzle, Search, Table2 } from 'lucide-react'
import { registerMessages, useI18n } from '../../../i18n'

registerMessages({
  'combined.searchSources': {zh:'搜索数据源', en:'Search sources'},
  'combined.activity': {zh:'我的动态', en:'My activity'},
  'combined.agents': {zh:'Agent 信箱', en:'Agent inboxes'},
  'combined.workspace': {zh:'工作区', en:'Workspace'},
  'combined.plugins': {zh:'插件', en:'Plugins'},
  'combined.readOnly': {zh:'只读', en:'Read-only'},
  'combined.selected': {zh:'已选 {n} 项', en:'{n} selected'},
  'combined.noResults': {zh:'没有匹配的数据源', en:'No matching sources'},
  'combined.sources': {zh:'数据源', en:'Sources'},
  'combined.settings': {zh:'视图设置', en:'View settings'},
  'combined.search': {zh:'搜索记录', en:'Search records'},
  'combined.unread': {zh:'未读', en:'Unread'},
  'combined.cancel': {zh:'取消', en:'Cancel'},
  'combined.shared': {zh:'更新共享视图', en:'Update shared view'},
  'combined.local': {zh:'仅应用到此处', en:'Apply locally'},
})

const activity = 'plugin:core-activity:'
function section(id: string) {
  if (id.startsWith(activity + 'agent-')) return 'agents'
  if (id.startsWith(activity)) return 'activity'
  return id.startsWith('plugin:') ? 'plugins' : 'workspace'
}
const icons = new Map([
  [activity + 'mail', Inbox], [activity + 'chats', MessageCircle], [activity + 'requests', CircleHelp],
  [activity + 'social', BookOpen], ['calendar', CalendarDays], ['tasks', ListChecks], ['self', Table2],
])
export function SourceIcon({ id }: { id: string }) {
  const Icon = icons.get(id) ?? (section(id) === 'agents' ? Bot : id.startsWith('plugin:') ? Puzzle : Database)
  return <Icon aria-hidden="true"/>
}

export function CombinedSources({ labels, draft, edit, apply, shared, details, warning }: {
  labels: Map<string, string>
  draft: string[]
  edit: (ids: string[] | null) => void
  apply: () => void
  shared: boolean
  details: (id: string) => React.ReactNode
  warning: React.ReactNode
}) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  useFocusTrap(root, { initial: field })
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const counts = new Map<string, number>()
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1)
  const entries = [...labels].filter(([id, label]) =>
    label.toLowerCase().includes(query) || (id.startsWith('db:') && id.slice(3).toLowerCase().includes(query)))
  return <div ref={root} role="dialog" aria-modal="true" aria-label={t('combined.sources')} className="cv-picker">
    <label className="cv-source-search">
      <Search aria-hidden="true"/>
      <input ref={field} type="search" value={search} aria-label={t('combined.searchSources')}
        placeholder={t('combined.searchSources')} onChange={event => setSearch(event.target.value)}/>
    </label>
    <div className="cv-source-list">
      {['activity','agents','workspace','plugins'].map(group => {
        const rows = entries.filter(([id]) => section(id) === group)
        if (!rows.length) return null
        const heading = t(`combined.${group}`)
        return <div key={group} role="group" aria-label={heading}>
          <div className="amx-db-pop-sec">{heading}
            {group !== 'workspace' && <span>{t('combined.readOnly')}</span>}
          </div>
          <div className="amx-db-pop-list">{rows.map(([id, label]) => {
            const checked = draft.includes(id)
            const path = id.startsWith('db:') ? id.slice(3) : ''
            return <div key={id} className="cv-source"><button type="button" role="checkbox" aria-checked={checked}
              className="amx-db-opt" title={path || label}
              onClick={() => edit(checked ? draft.filter(key => key !== id) : [...draft, id])}>
              <SourceIcon id={id}/>
              <span>{label}{path && counts.get(label)! > 1 && <small>{path}</small>}</span>
              {checked && <span className="amx-db-opt-check" aria-hidden="true"><Check/></span>}
            </button>{checked && details(id)}</div>
          })}</div>
        </div>
      })}
      {warning}
      {!entries.length && <div className="amx-db-pop-sec" role="status">{t('combined.noResults')}</div>}
    </div>
    <div className="cv-source-actions">
      <span>{t('combined.selected',{n:draft.length})}</span>
      <button className="btn" onClick={() => edit(null)}>{t('combined.cancel')}</button>
      <button className="btn primary" disabled={!draft.length} onClick={apply}>{t(shared ? 'combined.shared' : 'combined.local')}</button>
    </div>
  </div>
}
