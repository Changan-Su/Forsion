import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useI18n } from '../i18n'
import { usePageStore } from '@amadeus/store/pageStore'
import { rememberWidgetProject, invalidateWidgets, listWidgets, type WidgetListItem } from '../services/widgetClient'
import { widgetRefSource } from '@amadeus-shared/widgetBoard'

export function HomeWidgetPicker({ choose, close }: { choose:(text:string)=>void; close:()=>void }) {
  const zh = useI18n().locale === 'zh'
  const project = usePageStore(s=>s.vaultRoot)
  const ref = useRef<HTMLDialogElement>(null)
  const [rows, show] = useState<WidgetListItem[]>()
  const [error, fail] = useState(false)
  useEffect(() => {
    let active = true
    const dialog = ref.current!
    dialog.showModal()
    void listWidgets(project).then(list => {
      if (!active) return
      const filtered = list.filter(r => r.entry === 'widget.json' && /^w_[a-z0-9_-]+$/.test(r.id))
      show(filtered.filter(r => list.filter(other => other.id === r.id).length === 1))
    }).catch(() => { if (active) fail(true) })
    return () => { active = false; dialog.close() }
  },[project])
  return createPortal(<dialog ref={ref} className="cv-directory" onCancel={close}>
    <header><strong>{zh?'关联原生小组件':'Link native widget'}</strong><button onClick={close} aria-label={zh?'关闭':'Close'}><X size={16}/></button></header>
    <div>{rows?.map(w => <section key={w.id}><button onClick={() => {
      const owner = w.agentSlug || w.scope
      if (!/^[a-zA-Z0-9_-]+$/.test(owner) || !Number.isSafeInteger(w.rev)) return
      if (w.scope === 'project') { rememberWidgetProject(w.id,project); invalidateWidgets() }
      choose(widgetRefSource({id:w.id}).replace('\n```','\nhomeOwner: '+w.scope+'/'+owner+'\nhomeRev: '+w.rev+'\n```'))
      close()
    }}>{w.title} <small> · {w.agentSlug || w.scope} · v{w.rev}</small></button></section>)}
    {error ? <p role="alert">{zh?'无法读取组件目录':'Widget catalog unavailable'}</p> :
      !rows?.length && <p>{rows ? (zh?'暂无可关联的原生小组件':'No native widgets available') : '…'}</p>}</div>
  </dialog>,document.body)
}
