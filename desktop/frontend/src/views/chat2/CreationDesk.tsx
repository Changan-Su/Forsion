import { useEffect, useLayoutEffect, useRef, useState, Suspense } from 'react'
import { Code2, Eye, Globe, Images, Maximize2, Minimize2, Monitor, MousePointer2, RefreshCw, Smartphone, SquareArrowOutUpRight, Tablet, X } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { creationTools, type Creation } from '../../components/InlineFiles'
import { useApp } from '../../stores/appStore'
import { useDeskGrip } from './AgentDesk'
import { projectName, projectRelative, type SelectedElement } from '../coding/studioModel'
import { openCodeProject } from '../tanguPageNav'
import { pickedPage } from './elementPick'
import { appendCanvasReferences, appendCreationPick, setDraftField, useComposerDrafts } from './composerDrafts'
import type { useCreationDesk } from './useCreationDesk'
import './creationDesk.css'

const { Images: CreationImages, Source: CodeView, Preview: StudioPreview, read: readStudioSource } = creationTools
registerMessages({
  'creation.switch': { zh: '切换作品', en: 'Switch work' },
  'creation.expand': { zh: '展开作品', en: 'Expand work' },
  'creation.split': { zh: '并排查看', en: 'View side by side' },
  'creation.close': { zh: '收起作品', en: 'Close work' },
  'creation.code': { zh: '在编码工作台打开', en: 'Open in Coding Studio' },
  'creation.note': { zh: '希望怎么改这个元素？', en: 'What should change here?' },
  'creation.done': { zh: '完成', en: 'Done' },
  'creation.old': { zh: '文件已更新，发送前请核对旧版批注', en: 'File updated. Check earlier notes before sending.' },
  'creation.read': { zh: '无法读取代码', en: 'Could not read source' },
})

type Web = Extract<Creation, { kind: 'web' }>
type Props = { desk: ReturnType<typeof useCreationDesk>; work: Creation; full: boolean; canSplit: boolean }

export default function CreationDesk({ desk, work, full, canSplit }: Props) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)
  const [fraction, resize] = useState(.57)
  const grip = useDeskGrip(work.sid, root, resize)
  const [inspecting, inspect] = useState(false)
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (!window.tangu?.mobile) return
    const back = (event: Event) => {
      if (event.defaultPrevented || !root.current?.getClientRects().length || document.querySelector('dialog[open], .mb-phonepage, .mb-drawer.open')) return
      event.preventDefault()
      if ((event as CustomEvent).detail?.probe) return
      desk.open(null) // Keep draft marks with this work when returning to the chat.
    }
    window.addEventListener('forsion:mobile-back', back)
    return () => window.removeEventListener('forsion:mobile-back', back)
  }, [desk, work])
  return <div className="creation-desk" data-kind={work.kind} ref={root} tabIndex={-1}
    style={{ flexBasis: fraction * 100 + '%' }}
    onKeyDown={e => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.defaultPrevented) return
      e.stopPropagation()
      if (inspecting) inspect(false)
      else desk.open(null)
    }}>
    {!full && <div className="agent-desk-grip" onPointerDown={grip} />}
    <div className="agent-desk-inner">
      <header className="agent-desk-head">
        {work.kind === 'web' ? <Globe size={15} /> : <Images size={15} />}
        {desk.items.length > 1 ? <select aria-label={t('creation.switch')} value={work.key}
          onChange={e => desk.open(desk.items.find(item => item.key === e.target.value) || null)}>
          {desk.items.map(item => {
            const versions = desk.items.filter(x => x.name === item.name).reverse()
            return <option key={item.key} value={item.key}>{item.name}{versions.length > 1 ? ' · ' + (versions.indexOf(item) + 1) : ''}</option>
          })}
        </select> : <strong className="agent-desk-note" title={work.name}>{work.name}</strong>}
        {canSplit && <button className="icon-btn" title={t(full ? 'creation.split' : 'creation.expand')} onClick={() => desk.expand(!full)}>
          {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>}
        <button className="icon-btn" title={t('creation.close')} onClick={() => desk.open(null)}><X size={16} /></button>
      </header>
      {work.kind === 'web' ? <WebPreview work={work} inspecting={inspecting} inspect={inspect} /> : <CreationImages work={work}
        onPick={pick => appendCreationPick(work.sid, pick)}
        onReference={files => {
          const all = [...(useComposerDrafts.getState()[work.sid]?.attachments ?? []), ...files]
          if (all.length > creationTools.MAX_ATTACHMENTS || all.reduce((n, a) => n + a.data.length, 0) > creationTools.TOTAL_B64_BUDGET)
            return useApp.getState().toast(t('input.creationLimit'), true)
          appendCanvasReferences(work.sid, files)
        }} />}
    </div>
  </div>
}

function WebPreview({ work, inspecting, inspect }: { work: Web; inspecting: boolean; inspect(v: boolean): void }) {
  const { t } = useI18n()
  const [device, setDevice] = useState(work.device)
  const [source, setSource] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [nonce, reload] = useState(0)
  const [editing, edit] = useState('')
  const picks = useComposerDrafts(all => all[work.sid]?.elements)
  const active = picks?.find(el => el.id === editing)
  const old = picks?.some(el => el.url === work.path && el.revision && el.revision !== work.mtime)
  const project = work.project && (!work.path || projectRelative(work.project, work.path)) ? work.project : null
  useEffect(() => {
    const path = work.path
    if (!path || !window.tangu?.statPath) return
    // The Studio directory watcher is window-wide. Do not replace its subscription.
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      const stat = !document.hidden && await window.tangu?.statPath?.(path).catch(() => null)
      if (!live) return
      if (stat && stat.mtimeMs !== work.mtime) {
        work.mtime = stat.mtimeMs
        setReady(false)
        inspect(false)
        reload(n => n + 1)
      }
      timer = setTimeout(check, 1800)
    }
    void check()
    return () => { live = false; clearTimeout(timer) }
  }, [work, inspect])
  useEffect(() => {
    if (!source || !work.path) return
    let live = true
    setCode(null)
    void readStudioSource(work.path).then(file => { if (live) setCode(file.content) }, () => { if (live) setCode(t('creation.read')) })
    return () => { live = false }
  }, [source, work.path, nonce, t])
  function select(el: SelectedElement) {
    if (!inspecting || !ready || source) return
    const id = crypto.randomUUID()
    // Never send the local preview server's capability URL or guest HTML to chat.
    const url = pickedPage(work, el.url)
    if (!url) return
    appendCreationPick(work.sid, { id, url, host: work.path ? projectName(work.path) : new URL(url).host,
      title: work.name, tag: el.tag, text: el.text, selector: el.selector, image: null, note: '', revision: work.mtime })
    edit(id)
  }
  return <div className="csx csu">
    <div className="csu-tools">
      {work.path && <>
        <button aria-pressed={!source} onClick={() => setSource(false)}><Eye size={15} />{t('coding.preview')}</button>
        <button aria-pressed={source} onClick={() => { inspect(false); setSource(true) }}><Code2 size={15} />{t('coding.code')}</button>
      </>}
      <div className="creation-space" />
      {!source && <>
        {([['desktop', Monitor], ['tablet', Tablet], ['phone', Smartphone]] as const).map(([key, Icon]) =>
          <button key={key} title={t(`studio.${key}`)} aria-pressed={device === key} onClick={() => { work.device = key; setDevice(key) }}><Icon size={15} /></button>)}
        <button disabled={!ready} aria-pressed={inspecting} title={t('studio.inspect')} onClick={() => inspect(!inspecting)}><MousePointer2 size={15} />{t('studio.inspectShort')}</button>
      </>}
      <button title={t('coding.reload')} onClick={() => { inspect(false); reload(n => n + 1) }}><RefreshCw size={15} /></button>
      {project && <button title={t('creation.code')} onClick={() => openCodeProject(project, projectName(project))}><SquareArrowOutUpRight size={15} /></button>}
    </div>
    {old && <div className="csu-error" role="status">{t('creation.old')}</div>}
    {active && <div className="csu-tools creation-note">
      <span title={active.selector}>{active.text || active.tag}</span>
      <input key={active.id} autoFocus placeholder={t('creation.note')} value={active.note}
        onChange={e => setDraftField(work.sid, 'elements', prev => prev.map(x => x.id === active.id ? { ...x, note: e.target.value } : x))}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) edit('') }} />
      <button onClick={() => edit('')}>{t('creation.done')}</button>
    </div>}
    {source && <div className="creation-source"><Suspense fallback={null}>{code !== null && <CodeView value={code} fileName={work.path!} />}</Suspense></div>}
    <div className="creation-preview" hidden={source}>
      <StudioPreview url={work.url} nonce={nonce} device={device} inspecting={inspecting} visible={!source}
        onInspectEnd={() => inspect(false)} onStatus={s => setReady(s === 'ready')} onSelect={select} onIssue={() => {}} />
    </div>
  </div>
}
