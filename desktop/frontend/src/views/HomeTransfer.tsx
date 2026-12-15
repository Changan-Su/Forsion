import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileOutput, X } from 'lucide-react'
import { getView } from '@lcl/engine'
import { useI18n } from '../i18n'
import { homeTarget } from '../services/engine/targets'
import { readHomeDashboard, importHomeWidget } from '../services/backendService'
import { useWidget } from '../services/widgetClient'
import { describeTemplate, digest, inspectTemplate, instantiate, packageOf, type TemplateCard } from './homePortable'
import { portableWidget } from '../../../../tangu-agent/src/contracts/portableWidget'

type Row = { card: TemplateCard; widgetId?: string }
function Candidate({ row, select }: { row: Row; select: (content?: string) => void }) {
  const state = useWidget(row.widgetId)
  const zh = useI18n().locale === 'zh'
  let content = ''
  if (state.status === 'ok' && state.widget.entry === 'widget.json' && !state.widget.deletedAt) {
    try { content = portableWidget(state.widget.content) } catch { /* keep only a slot */ }
  }
  if (!content && !row.card.definition) return <small>{zh ? '仅保留位置，需重新关联' : 'Position only. Reconnect after import.'}</small>
  return <label><input type="checkbox" checked={!!row.card.definition} onChange={e => select(e.target.checked ? content : undefined)}/>
    {zh ? '附带以下静态文本' : 'Include the following static text'}<pre>{row.card.definition?.content || content}</pre></label>
}

export function HomeTransfer({ file, name, close, create, available }: {
  file?: File; name?: string; close: () => void
  available: (title: string) => boolean
  create: (name: string, text: string) => Promise<void>
}) {
  const zh = useI18n().locale === 'zh'
  const [rows, show] = useState<Row[]>()
  const [title, rename] = useState('')
  const [error, fail] = useState(false)
  const [busy, mark] = useState(false)
  const [raw, remember] = useState('')
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const el = ref.current!
    el.showModal()
    let active = true
    void (async () => {
      if (file) {
        if (file.size > 1024*1024) throw Error()
        const pack = await inspectTemplate(await file.text())
        for (const c of pack.cards) if (c.definition && portableWidget(c.definition.content) !== c.definition.content) throw Error()
        if (active) show(pack.cards.map(card => ({ card })))
      } else if (name) {
        const page = await readHomeDashboard(homeTarget(),'human',name)
        if (!page) throw Error()
        if (active) { remember(page.text); show(describeTemplate(page.text)) }
      }
    })().catch(() => { if (active) fail(true) })
    return () => { active = false; el.close() }
  }, [file,name])
  const save = async () => {
    if (!file || busy || !rows || !title.trim()) return
    mark(true); fail(false)
    try {
      if (!available(title.trim())) throw Error()
      const pack = packageOf(rows.map(r => r.card))
      instantiate(pack)
      const copies = new Map<number,string>()
      const keys:string[] = []
      for (const [i,c] of pack.cards.entries()) {
        if (!c.definition) continue
        const key = 'home.import.' + await digest(c.definition.sha256 + '/' + i)
        const token = sessionStorage.getItem(key) || crypto.randomUUID()
        sessionStorage.setItem(key,token)
        keys.push(key)
        if (!available(title.trim())) throw Error()
        const r = await importHomeWidget(homeTarget(),c.definition.content,token)
        copies.set(i,r.id)
      }
      await create(title.trim(),instantiate(pack,copies))
      keys.forEach(key=>sessionStorage.removeItem(key))
      close()
    } catch { fail(true) } finally { mark(false) }
  }
  const href = (text: string) => 'data:application/octet-stream;charset=utf-8,' + encodeURIComponent(text)
  let download = ''
  if (!file && rows) {
    try {
      const json = JSON.stringify(packageOf(rows.map(r=>r.card)))
      if (new Blob([json]).size <= 1024*1024) download = href(json)
    } catch { /* raw backup remains available */ }
  }
  return createPortal(<dialog ref={ref} className="cv-directory home-transfer" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <header><strong><FileOutput size={15}/> {file ? (zh?'从模板新建':'Create from template') : (zh?'导出主页':'Export home')}</strong>
      <button disabled={busy} aria-label={zh?'关闭':'Close'} onClick={close}><X size={16}/></button></header>
    {error && <p role="alert">{zh?'无法继续。请检查版本、组件内容或重名。原主页未替换。':'Check the version, definitions and name. Existing pages have not been replaced.'}</p>}
    {!rows && raw && <a download={name} href={href(raw)}>{zh?'下载个人备份':'Download private backup'}</a>}
    {rows && <>
      <small>{zh?'模板仅保留布局和显示方式。数据源需重新关联，不含路径、个人记录或授权。':'Templates keep layout and presentation. Reconnect sources after import. Paths, records and grants are excluded.'}</small>
      <div>{rows.map(({card,widgetId},i) => {
        const view = getView(card.kind)
        const title = view && (typeof view.displayName === 'function' ? view.displayName() : view.displayName)
        return <section key={i}><b>{i+1}. {title || (card.kind === 'widget' ? (zh?'原生小组件':'Native widget') : (zh?'预留位置':'Placeholder'))}</b>
          <small> · {card.w} × {card.h} {card.needsSource || card.kind === 'amadeus-db' ? (zh?' · 待关联':' · Reconnect') : ''}{!view && !['widget','slot'].includes(card.kind) ? (zh?' · 缺少插件':' · Plugin required') : ''}</small>
          {widgetId && <Candidate row={{card,widgetId}} select={async content => {
            const definition = content ? { content,sha256:await digest(content) } : undefined
            show(prev => prev?.map((r,j) => i===j ? {...r,card:{...r.card,definition}} : r))
          }}/>}
          {file && card.definition && <pre>{card.definition.content}</pre>}
        </section>
      })}</div>
      {file ? <><input placeholder={zh?'新主页名称':'New home name'} value={title} maxLength={64} onChange={e => rename(e.target.value)}/>
        <button className="cv-apply" disabled={!title.trim() || busy} onClick={() => void save()}>{zh?'创建独立副本':'Create a copy'}</button></> :
        <footer>{download ? <a download="Home.forsion-home.json" href={download}>{zh?'下载分享模板':'Download template'}</a> : <small>{zh?'模板超过大小或数量限制':'Template exceeds limits'}</small>}
          <a download={name} href={href(raw)}>{zh?'个人备份（含原始配置）':'Private backup (includes original settings)'}</a></footer>}
    </>}
  </dialog>,document.body)
}
