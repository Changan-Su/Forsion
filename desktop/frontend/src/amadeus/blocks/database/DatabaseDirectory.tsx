import { observeViewport } from '../../components/useAvailableViewport'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BindingOptions } from './linkedCards'
import { Copy, X } from 'lucide-react'
import { selectorForView, viewsOf, type DbView } from '@amadeus-shared/db/schema'
import { useI18n } from '../../../i18n'
import { useAllDatabases } from '../../store/dbAggregateStore'
import { pinnedWritesSupported, writePinnedDb, useDbStore } from '../../store/dbStore'
import './combined.css'

export function DatabaseDirectory({ close, choose, current, note, binding }: {
  binding?: Record<string,string>
  note?: boolean
  close: () => void
  choose: (path: string, view: DbView, selector: string, options?: Record<string,string>) => void
  current?: string
}) {
  const { locale } = useI18n()
  const t = (zh: string, en: string) => locale === 'zh' ? zh : en
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current ? observeViewport(ref.current) : undefined, [])
  const [query, search] = useState('')
  const [status, report] = useState('')
  const [saving, busy] = useState(false)
  const [picked, pick] = useState(binding?.dbPath && binding.dashViewId ? [binding.dbPath,binding.dashViewId] : null)
  const [options, set] = useState<Record<string,string>>(binding || {})
  const files = useAllDatabases()
  const entries = useDbStore(s => s.entries)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const needle = query.trim().toLowerCase()
  const groups = files.flatMap(db => {
    const file = entries[db.path]?.data
    if (!file) return []
    const views = viewsOf(file)
    const matches = views.filter(v => [db.path, db.name, v.name].some(s => s.toLowerCase().includes(needle)))
    return matches.length ? [{ db, views, matches }] : []
  }).sort((a,b) => Number(b.db.path === current) - Number(a.db.path === current))
  const label = note ? t('嵌入多维表视图','Embed database view') : current ? t('切换多维表与视图','Open database view') : t('添加多维表视图','Add database view')
  return createPortal(<dialog ref={ref} className="cv-directory" aria-label={label} onCancel={close}
    onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header><strong>{label}</strong><button aria-label={t('关闭','Close')} onClick={close}><X size={16}/></button></header>
    <input type="search" autoFocus placeholder={t('搜索文件或视图名','Search files or views')} value={query} onChange={e => search(e.target.value)}/>
    <div>
      {groups.map(({ db, matches, views }) => <section key={db.path}>
        <small>{db.isNoteView ? t('笔记文件夹','Notes folder') : t('多维表','Database')} · {db.path} · {db.rows.length}</small>
        {matches.map(v => {
          const selector = selectorForView(views, v)
          const link = '![[' + db.path + '|' + selector + ']]'
          const file = entries[db.path]!.data!
          const selected = binding && picked?.[0] === db.path && picked[1] === v.id
          return <article key={v.id}><div>
            <button aria-pressed={!!selected} onClick={() => {
              if (!binding) { choose(db.path, v, selector); close(); return }
              if (!selected) {
                pick([db.path,v.id])
                set({dashFace: options.dashFace || 'native',dashLinked: options.dashLinked || ''})
              }
            }}>{db.name} / {v.name}</button>
            <button title={t('复制笔记引用','Copy note link')} onClick={async () => {
              try { await navigator.clipboard.writeText(link); report(t('已复制','Copied') + ' · ' + link) }
              catch { report(link) }
            }}><Copy size={15}/></button>
          </div>
          {selected && <><BindingOptions db={file} combined={v.type === 'combined'} value={options} set={set}/>
            {!file.tableId && <small>{pinnedWritesSupported() ? t('关联时将为此表保存唯一标识。','Linking will save a unique ID in this database.') :
              t('此设备仅能绑定当前版本，文件变化后需重新关联。','This device can link only this revision. Reconnect after changes.')}</small>}
            <button className="cv-apply" disabled={saving} onClick={async () => {
              const config = { dashFace: options.dashFace || 'native', dashField: options.dashField ||
                (v.type === 'combined' ? 'source' : file.columns[0]?.id || ''), dashEquals: options.dashEquals || '', dashCheck: options.dashCheck || '',
                dashViewId: v.id, dashRevision:'', dashTableId: file.tableId || '', dashLinked: options.dashLinked || '', dashRange: options.dashRange || '' }
              if ([selector,db.path,...Object.values(config)].some(s => /[\r\n]/.test(s) || s.trim() !== s)) {
                report(t('名称或筛选值无法保存','Unsupported name or filter value')); return
              }
              const initial = useDbStore.getState()
              const valid = () => !!ref.current?.open && useDbStore.getState().gen === initial.gen
              busy(true)
              try {
                if (!file.tableId && pinnedWritesSupported()) {
                  const table = crypto.randomUUID()
                  const result = await writePinnedDb(db.path, d => JSON.stringify(d) === JSON.stringify(file)
                    ? { table,claim:true,next:{...d,tableId:table} } : null, Date.now()+8000,valid)
                  if (result.status !== 'ok') throw Error()
                  config.dashTableId = result.table
                } else if (!file.tableId) {
                  const rev = initial.entries[db.path]?.version
                  if (!rev || /[\r\n]/.test(rev)) throw Error()
                  config.dashRevision = rev
                }
                if (valid()) { choose(db.path,v,selector,config); close() }
              } catch { report(t('无法确认此表的身份，请刷新后重试。','Could not verify this database. Refresh and try again.')) }
              finally { busy(false) }
            }}>{binding.dbPath ? t('应用到此卡','Apply to this card') : t('添加到仪表盘','Add to dashboard')}</button></>}
          </article>
        })}
      </section>)}
      {!groups.length && <p>{t('已加载的多维表中没有匹配项','No matches in loaded databases')}</p>}
    </div>
    {status && <small role="status">{status}</small>}
  </dialog>, document.body)
}
