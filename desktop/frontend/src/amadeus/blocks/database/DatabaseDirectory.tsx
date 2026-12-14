import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, X } from 'lucide-react'
import { selectorForView, viewsOf, type DbView } from '@amadeus-shared/db/schema'
import { useI18n } from '../../../i18n'
import { useAllDatabases } from '../../store/dbAggregateStore'
import { useDbStore } from '../../store/dbStore'
import './combined.css'

export function DatabaseDirectory({ close, choose, current, note }: {
  note?: boolean
  close: () => void
  choose: (path: string, view: DbView, selector: string) => void
  current?: string
}) {
  const { locale } = useI18n()
  const t = (zh: string, en: string) => locale === 'zh' ? zh : en
  const ref = useRef<HTMLDialogElement>(null)
  const [query, search] = useState('')
  const [status, report] = useState('')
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
          return <div key={v.id}>
            <button onClick={() => { choose(db.path, v, selector); close() }}>{db.name} / {v.name}</button>
            <button title={t('复制笔记引用','Copy note link')} onClick={async () => {
              try { await navigator.clipboard.writeText(link); report(t('已复制','Copied') + ' · ' + link) }
              catch { report(link) }
            }}><Copy size={15}/></button>
          </div>
        })}
      </section>)}
      {!groups.length && <p>{t('已加载的多维表中没有匹配项','No matches in loaded databases')}</p>}
    </div>
    {status && <small role="status">{status}</small>}
  </dialog>, document.body)
}
