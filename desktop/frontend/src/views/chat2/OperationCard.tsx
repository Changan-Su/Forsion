import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Globe, Minimize2, Monitor, MousePointer2, PanelRight, PictureInPicture2, Square } from 'lucide-react'
import { useWorkspace } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { pluginRequestPath } from '../../amadeus/plugins/engineRequest'
import { taskTabFor, useTaskTabs } from '../../builtins/taskTabs'
import { useDeskGrip } from './AgentDesk'
import { request } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import { activityKind, lastActivity, previewFrame, type LiveFrame } from '../../tangu/operation'
import type { ToolEvent, UiMessage } from '../../types'
import { engineHere } from './BackgroundProcs'
import './operationCard.css'

registerMessages({
  'operation.computer': { zh: '电脑操作', en: 'Computer use' },
  'operation.browser': { zh: '内置浏览器', en: 'Built-in browser' },
  'operation.active': { zh: '操作中', en: 'Working' },
  'operation.observe': { zh: '正在查看窗口', en: 'Viewing the window' },
  'operation.click': { zh: '正在点击', en: 'Clicking' },
  'operation.type': { zh: '正在输入', en: 'Typing' },
  'operation.scroll': { zh: '正在滚动', en: 'Scrolling' },
  'operation.open': { zh: '正在打开网页', en: 'Opening the page' },
  'operation.read': { zh: '正在查看网页', en: 'Reading the page' },
  'operation.wait': { zh: '等待预览', en: 'Waiting for preview' },
  'operation.unavailable': { zh: '预览暂不可用', en: 'Preview unavailable' },
  'operation.done': { zh: '操作已结束', en: 'Activity ended' },
  'operation.failed': { zh: '操作未完成，查看上方操作记录', en: 'Action failed. See activity above.' },
  'operation.stop': { zh: '停止', en: 'Stop' },
  'operation.more': { zh: '展开', en: 'Expand' },
  'operation.expanded': { zh: '正在侧栏显示实况', en: 'Showing live view in sidebar' },
  'operation.pip': { zh: '移到悬浮窗', en: 'Move to floating window' },
  'operation.pipFailed': { zh: '无法打开悬浮窗', en: 'Could not open floating window' },
  'operation.hide': { zh: '收起本轮预览', en: 'Collapse preview for this turn' },
  'operation.show': { zh: '显示预览', en: 'Show preview' },
  'operation.handoff': { zh: '等待你接手，预览已暂停', en: 'Waiting for you. Preview paused.' },
  'operation.take': { zh: '接手', en: 'Take over' },
  'operation.tab': { zh: '查看标签页', en: 'View tab' },
  'operation.closed': { zh: '原标签页不可用', en: 'Original tab unavailable' },
})

const pluginId = 'tangu-computer-use'
type Preview = ReturnType<typeof previewFrame>
async function readFrame(sid: string, signal: AbortSignal, large = false): Promise<LiveFrame | undefined> {
  const host = window.tangu
  const opts = { maxDimension: large ? 1200 : 420, quality: large ? 0.75 : 0.55 }
  if (host?.platform !== 'win32') return host?.computerUseLiveView?.(opts)
  const plugins = usePluginStore.getState()
  const bundle = plugins.plugins.find(p => p.id === pluginId)?.bundle
  if (!bundle || !plugins.activeIds.includes(pluginId)) return
  const route = pluginRequestPath(bundle.dir ?? pluginId, 'computer-use', '/live-window', bundle.enginePlugins ?? [])
  return request<LiveFrame>(targetForSession(sid), route, { method: 'POST', body: JSON.stringify(opts), signal })
}

// Temporary, scoped to this chat pane. Never write a view into either Desk.
export const OperationContext = createContext<{ run: string; expanded: boolean; toggle: () => void } | null>(null)

export function OperationPanel({ sid }: { sid: string }) {
  const { t } = useI18n()
  const panel = useContext(OperationContext)
  const root = useRef<HTMLDivElement>(null)
  const [fraction, resize] = useState(0.46)
  const grip = useDeskGrip(sid, root, resize)
  if (!panel) return null
  return <div ref={root} className="agent-desk open op-panel" style={{ '--desk-w': fraction * 100 + '%' } as React.CSSProperties}>
    <div className="agent-desk-grip" onPointerDown={grip} />
    <div className="agent-desk-inner">
      <div className="agent-desk-head">
        <Monitor size={16} /><strong className="agent-desk-note">{t('operation.computer')}</strong>
        <button className="icon-btn" title={t('desk.collapse')} onClick={panel.toggle}><Minimize2 size={15} /></button>
      </div>
      <PreviewBody sid={sid} run={panel.run} large />
    </div>
  </div>
}

export function PreviewBody({ sid, run, large = false, pip = false }: { sid: string; run: string; large?: boolean; pip?: boolean }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<Preview | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ac = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let pending = false
    let visible = false
    const current = () => !ac.signal.aborted && visible && !document.hidden &&
      (pip || useApp.getState().runningBySession[sid] === run) && engineHere(sid)
    const tick = async () => {
      if (pending || !current()) return
      pending = true
      let next: Preview
      try {
        next = previewFrame(await readFrame(sid, ac.signal, large), run)
      } catch { /* no stale image on a failed read */ }
      pending = false
      if (!current()) return
      setFrame(next)
      timer = setTimeout(tick, 600)
    }
    const sync = () => {
      clearTimeout(timer)
      if (current()) void tick()
      else setFrame(null)
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() })
    observer.observe(el)
    document.addEventListener('visibilitychange', sync)
    return () => {
      ac.abort()
      observer.disconnect()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [sid, run, large, pip])
  const { cursor, src, action } = frame ?? {}
  const detail = action === 'scroll' ? 'scroll' : action === 'type' || action === 'setText' ? 'type'
    : action === 'click' || action === 'press' ? 'click' : 'observe'
  return <>
    <div className="op-preview" ref={ref}>
      {src ? <div className="op-shot">
        <img src={src} alt="" draggable={false} />
        {cursor && <MousePointer2 size={14} style={{ left: cursor.x * 100 + '%', top: cursor.y * 100 + '%' }} />}
      </div> : <Monitor size={22} />}
    </div>
    <div className="op-detail">{frame?.app && <strong>{frame.app} · </strong>}
      {t(`operation.${!src ? frame === null ? 'wait' : 'unavailable' : detail}`)}
    </div>
  </>
}

function browserAction(event?: ToolEvent) {
  let action
  try { action = JSON.parse(event?.arguments ?? '{}').action } catch { return 'read' }
  return action === 'open' ? 'open' : action === 'click' ? 'click' : action === 'fill' ? 'type' : 'read'
}

function Elapsed({ start }: { start: number }) {
  const [now, update] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => update(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  return <span>{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</span>
}

export function OperationCard({ msg, sessionId }: { msg: UiMessage; sessionId: string }) {
  const event = lastActivity(msg.toolEvents)
  const browser = event ? activityKind(event) === 'browser' : !!msg.operation?.previousBrowser
  if (!browser && !msg.operation?.computer) return null
  return <Activity msg={msg} sid={sessionId} event={event} browser={browser} />
}

function Activity({ msg, sid, event, browser }: { msg: UiMessage; sid: string; event?: ToolEvent; browser: boolean }) {
  const { t } = useI18n()
  const panel = useContext(OperationContext)
  const run = msg.operation?.runId
  const current = useApp(s => s.runningBySession[sid])
  const stopping = useApp(s => s.stoppingBySession[sid])
  const enabled = useApp(s => s.desktopConfig?.agentDeskEnabled)
  const tab = useTaskTabs(s => browser ? taskTabFor(s.tabs, sid, run) : undefined)
  const local = engineHere(sid) && !window.tangu?.mobile
  const own = local && tab?.owner === sid ? tab : undefined
  const live = run && run === current && msg.status === 'streaming' ? run : undefined
  const handoff = !!own?.handoff
  const expanded = !!live && panel?.run === live && panel.expanded
  useEffect(() => {
    if (expanded && (browser || msg.operation?.hidden)) panel.toggle()
  }, [expanded, browser, msg.operation?.hidden, panel])
  const started = useRef(msg.operation?.startedAt ?? event?.startedAt ?? msg.timestamp)
  const title = t(browser ? 'operation.browser' : 'operation.computer')
  const Icon = browser ? Globe : Monitor
  if (!live && !handoff) {
    // HaltRow already shows the stop reason and the option to continue.
    if (msg.status === 'streaming' || msg.status === 'stopped') return null
    const status = msg.status === 'error' || event?.isError ? 'failed' : 'done'
    return <div className="op-receipt"><Icon size={14} />{title} · {t(`operation.${status}`)}</div>
  }
  const app = useApp.getState
  const toggle = () => app().patchMessage(sid, msg.id, m => m.operation?.runId === live && m.operation
    ? { ...m, operation: { ...m.operation, hidden: !m.operation.hidden } } : m)
  const hidden = !!msg.operation?.hidden && !handoff
  const preview = !hidden && !browser && !expanded && local && !!enabled
  const pip = !browser && enabled && local && window.tangu?.computerUsePip
  const expand = !browser && local && panel && panel.run === live && !expanded
  const showTab = () => {
    if (!own) return
    const ws = useWorkspace.getState()
    if (ws.leafById(own.leafId)?.params.browserControlId === own.id) ws.activateLeaf(own.leafId)
    else app().toast(t('operation.closed'), true)
  }
  return <div className="op-card" data-preview={preview || undefined} data-hidden={hidden || undefined}>
    <div className="op-heading">
      <span className="op-dot" /><strong>{own ? new URL(own.origin).host : title}</strong>
      {live && !handoff && <span className="op-age">{t('operation.active')} · <Elapsed start={started.current} /></span>}
      {!handoff && <button onClick={toggle} title={t(hidden ? 'operation.show' : 'operation.hide')}>
        {hidden ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      </button>}
    </div>
    {preview && live ? <PreviewBody key={live} sid={sid} run={live} />
      : !hidden && <div className="op-detail" role="status">
        {t(handoff ? 'operation.handoff' : expanded ? 'operation.expanded' :
          browser && (own || !event?.done) ? `operation.${event?.done ? 'read' : browserAction(event)}` : 'operation.unavailable')}
        {own && !handoff && own.title && <> · <bdi>{own.title}</bdi></>}
      </div>}
    <div className="op-actions">
      {own && <button onClick={showTab}><Globe size={15} />{t(handoff ? 'operation.take' : 'operation.tab')}</button>}
      {expand && <button onClick={panel.toggle}>
        <PanelRight size={15} />{t('operation.more')}</button>}
      {pip && <button title={t('operation.pip')} onClick={async () => {
        if (!live || app().runningBySession[sid] !== live) return
        const frame = await readFrame(sid, new AbortController().signal).catch(() => undefined)
        if (app().runningBySession[sid] !== live) return
        if (!previewFrame(frame, live) || !await pip.open(live).catch(() => false)) app().toast(t('operation.pipFailed'), true)
      }}><PictureInPicture2 size={16} /></button>}
      {live && <button className="op-stop" disabled={stopping === live} onClick={() => {
        if (app().runningBySession[sid] === live) void app().stop(sid)
      }}><Square size={9} fill="currentColor" />{t('operation.stop')}</button>}
    </div>
  </div>
}
