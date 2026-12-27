import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { setActiveSpace, useSpaceStore, useWorkspace } from '@lcl/engine'
import { registerMessages, translate, useI18n } from '@/i18n'
import { useApp, useWorkspaceList } from '@/stores/appStore'
import { condText, fmtTime } from '@/views/automation/lib'
import { ExecutionDetails, ExecutionReply } from '@/views/automation/ExecutionReply'
import { executionPhase } from '@/views/automation/executionPhase'
import { usePageStore, navigateToNote } from '@/amadeus/store/pageStore'
import { isIndependentOrbitConfig, isHomeSession, sessionWorkspaceKey } from '../../tangu-agent/src/contracts/clientTypes'
import { useInbox, senderOf } from '@/stores/inboxStore'
import { useAttention, useSessionAttention } from '@/stores/attentionStore'
import { phoneTaskRows, taskNoteDetail } from '@/views/activity/taskNotes'
import { openNewChat, openSession } from '@/sessionNav'
import { openPhoneAgentsRoster } from '@/views/agentProfileNav'
import { useImageStudio } from '@/stores/imageStudioStore'
import { openPhoneSession, openRemoteSession, statusOfUnit, useDeviceSessions, usePhoneDevice } from '@/stores/deviceSessionsStore'
import { PHONE_ENGINE_ID } from '@/services/engine/phoneEngine'
import { nameOfRef, type TargetRef, knownTargets, targetForRef, locationOf, useEngineFocus } from '@/services/engine/targets'
import { getMuseTriggers, getAutomationExecutions } from '@/services/backendService'
import type { SessionRecord, AutomationExecutionInfo, MuseTriggerInfo } from '@/types'
import { leaveQuick, type QuickPage } from './quickAccess'
import { Row, Section } from './phonePages'

registerMessages({
  'quick.drafts': { zh: '小洛书草稿', en: 'Luoshu drafts' },
  'quick.write': { zh: '在当前智库新建草稿', en: 'Create a draft in the current vault' },
  'quick.notes': { zh: '打开笔记', en: 'Open Notes' },
  'quick.publish': { zh: '草稿是普通 Markdown 笔记，跟随当前智库同步。请在电脑上把正文粘贴到小洛书，确认后发布。', en: 'Drafts are Markdown notes using your vault’s sync settings. Paste the text into Luoshu on your computer and confirm there to publish.' },
  'quick.choose': { zh: '选择运行设备', en: 'Select a host' },
  'quick.hostOnly': { zh: '云端不提供自动化。请选择运行中的手机本机引擎或已连接的电脑。', en: 'Automation is unavailable in the cloud. Choose a running phone engine or a connected computer.' },
  'quick.device': { zh: '查看设备', en: 'View device' },
  'quick.new': { zh: '在这个项目中开始对话', en: 'Start a chat in this project' },
  'quick.cloud': { zh: '云端项目', en: 'Cloud project' },
  'quick.local': { zh: '本地项目', en: 'Local project' },
  'quick.search': { zh: '搜索项目和会话', en: 'Search projects and chats' },
  'quick.empty': { zh: '暂无内容', en: 'Nothing here yet' },
  'quick.more': { zh: '显示更多', en: 'Show more' },
  'quick.failed': { zh: '暂时无法读取，请刷新重试', en: 'Unavailable. Refresh to retry.' },
  'quick.unavailable': { zh: '来源不可用，请检查运行位置和连接', en: 'Source unavailable. Check your connection and run location.' },
  'quick.home': { zh: '默认引擎', en: 'Default engine' },
  'quick.offline': { zh: '未连接', en: 'Disconnected' },
  'quick.chats': { zh: '所有对话', en: 'All chats' },
  'quick.waiting': { zh: '等你处理', en: 'Needs attention' },
  'quick.tasks': { zh: '任务', en: 'Tasks' },
  'quick.mail': { zh: '收件箱', en: 'Inbox' },
  'quick.unread': { zh: '只看未读', en: 'Unread only' },
  'quick.boards': { zh: '本机画板', en: 'Boards on this device' },
  'quick.files': { zh: '已加载对话中的文件', en: 'Files in loaded chats' },
  'quick.runs': { zh: '最近执行', en: 'Recent executions' },
  'quick.rules': { zh: '规则', en: 'Rules' },
  'quick.on': { zh: '运行中', en: 'Enabled' },
  'quick.observe': { zh: '观察中', en: 'Observing' },
  'quick.off': { zh: '已暂停', en: 'Paused' },
  'quick.read': { zh: '只读。请在运行设备上修改或试跑规则。', en: 'Read only. Edit or test rules on the host device.' },
  'quick.incomplete': { zh: '交付待核对', en: 'Check delivery' },
  'quick.untitled': { zh: '未命名对话', en: 'Untitled chat' },
})
const noteKeys = {
  empty: 'quick.empty', hostOnly: 'quick.hostOnly', loading: 'quick.loading', offline: 'quick.offline',
  publish: 'quick.publish', read: 'quick.read', unavailable: 'quick.unavailable', failed: 'quick.failed',
} as const
function Note({ id }: { id: keyof typeof noteKeys }) {
  const { t } = useI18n()
  return <p role="status" className="pp-note">{t(noteKeys[id])}</p>
}
function go(space: string) { leaveQuick(); setActiveSpace(space) }
function failed() { useApp.getState().toast(translate('quick.unavailable'), true) }
function resume(id: string, unit?: string, messageId?: string) {
  const ref = locationOf(id)
  if (!unit && (ref.kind !== 'home' || !useApp.getState().sessions.some(s => s.id === id))) return failed()
  if (unit && (ref.kind === 'unit' && ref.unitId !== unit)) return failed()
  go('tangu')
  const app = useApp.getState()
  if (messageId) app.setJumpTarget(id, messageId)
  const jump = useApp.getState().jumpTarget
  const unavailable = () => {
    if (messageId && useApp.getState().jumpTarget === jump) app.clearJumpTarget()
    failed()
  }
  if (unit === PHONE_ENGINE_ID) {
    const record = useDeviceSessions.getState().byUnit[unit]?.sessions.find(s => s.id === id)
      ?? app.sessions.find(s => s.id === id && ref.kind === 'unit' && ref.unitId === unit)
    if (record) openPhoneSession(record, unavailable)
    else unavailable()
    return
  }
  if (unit) void openRemoteSession(unit, id).then(ok => { if (!ok) unavailable() }, unavailable)
  else openSession(id)
}
function Sessions({ rows, unit }: { rows: SessionRecord[]; unit?: string }) {
  const { t } = useI18n()
  const [limit, setLimit] = useState(20)
  return <>{rows.slice(0, limit).map(s => <Row key={s.id} id={s.id} title={s.title || t('quick.untitled')}
    detail={s.awaiting_user ? t('quick.waiting') : s.summary?.slice(0, 100)} onClick={() => resume(s.id, unit)}/>)}
    {rows.length > limit && <Row id="more" title={t('quick.more')} onClick={() => setLimit(n => n + 20)} />}</>
}
type RefreshProps = { revision: number }
function Projects({ revision }: RefreshProps) {
  const { t } = useI18n()
  const list = useWorkspaceList(usePageStore(s => s.vaultRoot))
  const sessions = useApp(s => s.sessions)
  const configs = useApp(s => s.configBySession)
  const home = useEngineFocus(s => s.ref.kind === 'home')
  const devices = useDeviceSessions()
  const phone = usePhoneDevice()
  const [query, search] = useState('')
  const q = query.trim().toLowerCase()
  const groups = useMemo(() => {
    const result = new Map<string, SessionRecord[]>()
    for (const s of sessions) {
      if (!isHomeSession(s) || isIndependentOrbitConfig(configs[s.id] || s.agent_config) || (s.parent_session_id && !s.fork_message_id)) continue
      const k = sessionWorkspaceKey(s, list)
      if (!result.has(k)) result.set(k, [])
      result.get(k)!.push(s)
    }
    return result
  }, [sessions, list, configs])
  useEffect(() => { void devices.refresh() }, [devices.refresh, revision])
  const group = (key: string, name: string, rows: SessionRecord[], unit?: string, start?: () => void) => {
    const matches = name.toLowerCase().includes(q) ? rows : rows.filter(s => s.title?.toLowerCase().includes(q))
    if (!matches.length && (!start || (q && !name.toLowerCase().includes(q)))) return null
    return <details key={key} open={q ? true : undefined}><summary>{name} · {matches.length}</summary>
      {start && <Row id="new-chat" title={t('quick.new')} onClick={start}/>}
      <Sessions rows={matches} unit={unit}/></details>
  }
  const visible = list.filter(w => w.kind !== 'channel').map(w => {
    const start = home && w.kind === 'cloud' ? () => {
      if (useEngineFocus.getState().ref.kind !== 'home') return failed()
      go('tangu')
      openNewChat()
      useApp.getState().setNewChatWs(w)
    } : undefined
    const label = w.kind === 'cloud' ? t('quick.cloud') : w.kind === 'local' ? t('quick.local') : ''
    return group(w.key, [w.name, label].filter(Boolean).join(' · '), groups.get(w.key) ?? [], undefined, start)
  }).filter(Boolean)
  return <>
    <input type="search" aria-label={t('quick.search')} placeholder={t('quick.search')} value={query} onChange={e => search(e.target.value)} />
    <Section title={t('quick.home')}>
      {visible.length ? visible : <Note id="empty"/>}
    </Section>
    {phone.shown && group(PHONE_ENGINE_ID, phone.name, devices.byUnit[PHONE_ENGINE_ID]?.sessions ?? [], PHONE_ENGINE_ID)}
    {devices.units?.map(u => {
      const id = u.id.toLowerCase()
      const entry = devices.byUnit[id]
      return <Section key={id} title={u.name}>{statusOfUnit(u).status !== 'ready' ? <Note id="offline"/> :
        entry?.loading ? <Note id="loading"/> : group(id, u.name, entry?.sessions ?? [], id) ?? <Note id="empty"/>}</Section>
    })}
    <Row id="chats" title={t('quick.chats')} onClick={() => go('tangu')} />
    <Row id="agents" title="Agents" onClick={() => { go('tangu'); openPhoneAgentsRoster() }} />
  </>
}
function Activity({ revision }: RefreshProps) {
  const { t } = useI18n()
  const messages = useInbox(s => s.messages)
  const targets = useAttention(s => s.byTarget)
  const waits = useSessionAttention()
  const app = useApp(useShallow(({ sessions, configBySession, runningBySession, unread }) =>
    ({ sessions, configBySession, runningBySession, unread })))
  const { byUnit, units, refresh } = useDeviceSessions()
  const tasks = useMemo(() => phoneTaskRows(app, byUnit, waits, targets), [app, byUnit, waits, targets])
  const [taskLimit, moreTasks] = useState(25)
  const [only, filter] = useState(false)
  const [limit, more] = useState(25)
  const [busy, loading] = useState(true)
  const loaded = useInbox(s => s.listLoaded)
  useEffect(() => {
    let current = true
    const state = useApp.getState()
    void state.refreshSessions(state.cfg).catch(() => {})
    void refresh({ force: revision > 0 })
    loading(true)
    void useInbox.getState().refreshList().finally(() => { if (current) loading(false) })
    return () => { current = false }
  }, [refresh, revision])
  const visible = messages.filter(m => !only || !m.read_at)
  const known = knownTargets()
  const requests = Object.entries(targets).flatMap(([key, v]) => v.disabled ? [] : v.sessions.map(s => {
    const ref = known.find(x => x.key === key)?.ref
    const unit = ref?.kind === 'unit' ? ref.unitId : undefined
    const session = app.sessions.find(r => r.id === s.sessionId && (unit ? r.location?.kind === 'unit' && r.location.unitId === unit : isHomeSession(r)))
    return <Row key={key + s.sessionId} id="request" title={session?.title || t('quick.waiting')} disabled={!ref}
      detail={unit ? units?.find(u => u.id.toLowerCase() === unit)?.name : t('quick.home')}
      onClick={() => resume(s.sessionId, unit)}/>
  }))
  return <>
    {requests.length > 0 && <Section title={t('quick.waiting')}>{requests}</Section>}
    {tasks.length > 0 && <Section title={t('quick.tasks')}>
      {tasks.slice(0, taskLimit).map(({ key, session, unit, note }) =>
        <Row key={key} id="task" title={session.title || t('quick.untitled')} dot={t('inbox.filter.unread')}
          detail={taskNoteDetail(note, t)} detailTone={note.kind === 'failed' ? 'danger' : 'text'}
          onClick={() => resume(session.id, unit)}/>)}
      {tasks.length > taskLimit && <Row id="more" title={t('quick.more')} onClick={() => moreTasks(n => n + 25)} />}
    </Section>}
    <Section title={t('quick.mail')}>
      <label className="pp-row"><input type="checkbox" checked={only} onChange={e => filter(e.target.checked)} />{t('quick.unread')}</label>
      {!visible.length && <Note id={busy ? 'loading' : loaded ? 'empty' : 'failed'} />}
      {visible.slice(0, limit).map(m => <Row key={m.id} id="letter" title={m.title} detail={senderOf(m)} dot={!m.read_at ? 'unread' : undefined}
        onClick={() => { go('inbox'); useInbox.getState().select(m.id); useWorkspace.getState().openView('inbox-reader', {}, 'main') }} />)}
      {visible.length > limit && <Row id="more" title={t('quick.more')} onClick={() => more(n => n + 25)} />}
    </Section>
  </>
}
function Boards() {
  const { t } = useI18n()
  const boards = useImageStudio(s => s.boards)
  const [state, set] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => { void useImageStudio.getState().refresh().then(ok => set(ok ? 'ready' : 'failed'), () => set('failed')) }, [])
  const [limit, more] = useState(12)
  const recent = Object.values(boards).sort((a, b) => b.updatedAt - a.updatedAt)
  return <Section title={t('quick.boards')}>
    <Row id="studio" title={t('imageStudio.open')} onClick={() => go('image-studio')}/>
    {state !== 'ready' ? <Note id={state}/> : recent.slice(0, limit).map(b => <Row key={b.id} id="board" title={b.name}
      detail={new Date(b.updatedAt).toLocaleString()} onClick={() => { useImageStudio.getState().open(b.id); go('image-studio') }} />)}
    {state === 'ready' && recent.length > limit && <Row id="more" title={t('quick.more')} onClick={() => more(n => n + 12)}/>}
  </Section>
}
// Keep the actual post and the publish confirmation in the local Luoshu plugin.
// Use the normal note creation path, including its collision and vault-change checks.
function LuoshuDrafts() {
  const { t } = useI18n()
  const vault = usePageStore(s => s.vaultRoot)
  const pages = usePageStore(s => s.pages)
  const [limit, more] = useState(8)
  const drafts = pages.filter(p => /^Luoshu-\d{8}-\d{6}-[a-f0-9]{8}\.md$/.test(p)).sort().reverse()
  function create() {
    if (!vault || usePageStore.getState().vaultRoot !== vault) return failed()
    const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    go('amadeus')
    void usePageStore.getState().birthAndOpen('Luoshu-' + time + '-' + crypto.randomUUID().slice(0, 8) + '.md').catch(failed)
  }
  return <Section title={t('quick.drafts')}>
    <Note id="publish" />
    {vault ? <Row id="luoshu-draft" title={t('quick.write')} onClick={create}/> :
      <Row id="notes" title={t('quick.notes')} onClick={() => go('amadeus')}/>}
    {vault && drafts.slice(0, limit).map(path => <Row key={path} id="draft" title={path.slice(0, -3)} onClick={() => {
      if (usePageStore.getState().vaultRoot !== vault) return failed()
      go('amadeus')
      if (!navigateToNote(path)) void usePageStore.getState().loadPage(path)
    }}/>)}
    {vault && drafts.length > limit && <Row id="more" title={t('quick.more')} onClick={() => more(n => n + 8)}/>}
  </Section>
}
function Creations() {
  const { t } = useI18n()
  const studio = useSpaceStore(s => s.spaces.some(x => x.id === 'image-studio'))
  const notes = useSpaceStore(s => s.spaces.some(x => x.id === 'amadeus'))
  const messages = useApp(s => s.messagesBySession)
  const sessions = useApp(s => s.sessions)
  const [limit, more] = useState(40)
  const rows = []
  for (const s of sessions) {
    const unit = s.location?.kind === 'unit' ? s.location.unitId : undefined
    const thread = messages[s.id] ?? []
    for (let i = thread.length - 1; i >= 0 && rows.length <= limit; i--) {
      const m = thread[i]
      for (const [index, f] of (m.displayFiles ?? []).entries()) {
        if (rows.length > limit) break
        const pending = m.delivery?.items.some(item => item.state === 'pending')
        rows.push(<Row key={JSON.stringify([s.id, m.id, index])} id="file" title={f.name}
          icon={f.dataUrl && /^data:image\/(jpeg|png|webp);base64,/i.test(f.dataUrl) ? <img loading="lazy" alt="" src={f.dataUrl}/> : undefined}
          detail={[unit && nameOfRef({ kind: 'unit', unitId: unit }), s.title, pending && t('quick.incomplete')].filter(Boolean).join(' · ')} onClick={() => resume(s.id, unit, m.id)}/>)
      }
    }
    if (rows.length > limit) break
  }
  return <>{studio && <Boards/>}<Section title={t('quick.files')}>
    {rows.length ? rows.slice(0, limit) : <Note id="empty"/>}
    {rows.length > limit && <Row id="more" title={t('quick.more')} onClick={() => more(n => n + 40)}/>}
  </Section>{notes && <LuoshuDrafts/>}</>
}
function Automation({ revision }: { revision: number }) {
  const { t } = useI18n()
  const focus = useEngineFocus(s => s.ref)
  const account = useApp(s => s.authInfo?.loggedIn === false ? null : s.authInfo?.accountId ?? s.authInfo?.username)
  const [source, select] = useState(focus.kind === 'home' ? '' : focus.unitId)
  const units = useDeviceSessions(s => s.units)
  const registered = useDeviceSessions(s => s.selfRegistered)
  const phone = usePhoneDevice()
  const ref = useMemo<TargetRef>(() => source ? { kind: 'unit', unitId: source } : { kind: 'home' }, [source])
  const options = new Map([['', t('quick.choose')]])
  if (phone.shown) options.set(PHONE_ENGINE_ID, phone.name)
  if (registered !== false) for (const u of units ?? []) options.set(u.id.toLowerCase(), u.name)
  if (!options.has(source)) options.set(source, t('quick.offline'))
  return <>
    <label className="pp-row">{t('quick.device')}
      <select value={source} onChange={e => select(e.target.value)}>
        {Array.from(options, ([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {source ? <Rules key={JSON.stringify([account, source, revision])} targetRef={ref}/> : <Note id="hostOnly"/>}
  </>
}
function Rules({ targetRef: ref }: { targetRef: TargetRef }) {
  const { t } = useI18n()
  const registered = useDeviceSessions(s => s.selfRegistered)
  const units = useDeviceSessions(s => s.units)
  const phone = usePhoneDevice()
  const unit = ref.kind === 'unit' ? units?.find(u => u.id.toLowerCase() === ref.unitId) : null
  const ready = ref.kind === 'unit' && (ref.unitId === PHONE_ENGINE_ID ? phone.engine === 'running' : registered !== false && !!unit && statusOfUnit(unit).status === 'ready')
  const [data, set] = useState<{ rules: MuseTriggerInfo[]; runs: AutomationExecutionInfo[] } | null | undefined>()
  const target = useMemo(() => ready && targetForRef(ref), [ready, ref])
  useEffect(() => {
    if (!target) { set(null); return }
    let live = true
    set(undefined)
    void Promise.all([getMuseTriggers(target), getAutomationExecutions(target, undefined, 30)])
      .then(([rules, runs]) => {
        if (!live) return
        const valid = Array.isArray(rules) && Array.isArray(runs)
          && rules.every(r => r && typeof r.desc === 'string' && typeof r.cond?.type === 'string')
          && runs.every(r => r && Array.isArray(r.steps) && r.steps.every(step => step && typeof step.summary === 'string'))
        set(valid ? { rules, runs } : null)
      }, () => { if (live) set(null) })
    return () => { live = false }
  }, [target])
  function status(run: AutomationExecutionInfo) {
    const phase = executionPhase(run)
    if (phase === 'finished') return t('delivery.finished')
    switch (phase) {
      case 'done': return t('automation.ux.done')
      case 'failed': return t('automation.ux.failed')
      case 'running': return t('automation.ux.running')
      case 'queued': return t('automation.ux.queued')
      case 'observed': return t('automation.ux.observed')
      default: return t('delivery.unknown')
    }
  }
  return <><Note id="read" />
    {!ready || !data ? <Note id={!ready ? 'unavailable' : data === null ? 'failed' : 'loading'}/> : <>
      <Section title={t('quick.rules')}>{!data.rules.length && <Note id="empty"/>}
        {data.rules.map(r => <details key={r.id}><summary>{r.desc} · {t(!r.enabled ? 'quick.off' : r.observe ? 'quick.observe' : 'quick.on')}</summary>
          <p className="pp-note">{condText(t, r.cond)} {r.prompt}</p></details>)}</Section>
      <Section title={t('quick.runs')}>{!data.runs.length && <Note id="empty"/>}
        {data.runs.map(r => <ExecutionDetails key={r.id}>{open => <><summary>{data.rules.find(x => x.id === r.trigger_id)?.desc || r.created_at} · {status(r)}</summary>
          <p className="pp-note">{fmtTime(r.created_at)} {r.error}</p>
          {r.steps.map((s, i) => <div key={i} className="pp-note">
            {s.type === 'agent_run' && !s.observed && s.ok
              ? open && target && s.executionStatus === 'done' && s.executionRunId
                ? <ExecutionReply key={s.executionRunId} target={target} triggerId={r.trigger_id} executionId={r.id} runId={s.executionRunId}/>
                : status({ ...r, steps: [s] })
              : <>{s.ok ? '✓' : '×'} {s.summary}</>}
          </div>)}</>}</ExecutionDetails>)}</Section>
    </>}
  </>
}
export default function QuickContent({ page, revision }: { page: QuickPage; revision: number }) {
  const ref = useEngineFocus(s => s.ref)
  switch (page) {
    case 'projects': return <Projects revision={revision}/>
    case 'activity': return <Activity revision={revision}/>
    case 'creations': return <Creations key={revision}/>
    case 'automation': return <Automation revision={revision} key={ref.kind === 'home' ? 'home' : ref.unitId}/>
  }
}
