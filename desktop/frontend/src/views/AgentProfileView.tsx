import { canChoosePortrait, displayAccountOf, portraitKey, portraitPreference } from '../services/backendService'
import { useAgentVisibility } from '../tangu/agentVisibility'
import { MuseManagedModel, MusePreferences, type MuseGroup } from '../tangu/musePreferences'
import { setDefaultAgent } from './chat2/agentMenu'
import { SuperOverview, SuperSwitch, useSuperRoster, useSuperAccount } from '../tangu/SuperOverview'
import { PersonaMigration } from '../tangu/PersonaMigration'
import { protectedPersona } from '../../../../tangu-agent/src/contracts/personaMigration'
import { suggestAgentName } from '../../../../tangu-agent/src/contracts/agentNames'
import { agentDescription, isStockAgent } from '../components/builtinAgentDescriptions'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Activity, BookOpen, Bot, Cpu, Dices, Download, CalendarClock, Check, ChevronDown, ChevronRight, ExternalLink, ArrowUp, ArrowDown, Eye, EyeOff, ImageUp, LayoutGrid, Loader2, Lock, MessageSquare, MoreHorizontal, Plus, Plug, ScrollText, Search, Settings2, ShieldCheck, Sparkles, Sprout, Star, Trash2, Users, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { activeMainPanel, inSingleColumnShell, startOpenDrag, useListFirst, useWorkspace, ViewErrorBoundary } from '@lcl/engine'
import { ListFab } from '../components/phoneList'
import type { ViewProps } from '@lcl/engine/types'
import { currentAuthGeneration, defaultModelOf, useApp } from '../stores/appStore'
import { useI18n } from '../i18n'
import type { MuseControlView } from '../types'
import { deleteAgentAvatar, fetchAgentAvatar, fetchToolCatalog, getAgentHarness, getBuiltinUpdate, listAgents, readAgents, resolveBuiltinUpdate, listSkills, listTools, putAgentsMeta, renameAgentDef, saveAgentDef, setSkillCatalogEntryDisabled, uploadAgentAvatar } from '../services/backendService'
import { MODE_KEY } from '../approvalReason'
import { delegatedApprovalField, tanguDelegatedAdmin as isDelegatedAdmin, tanguDelegatedAdminName as delegatedAdminName } from '../tangu/delegatedRole'
import { DRAFT_HANDOFF_EVENT, clearSavedProfileDraft, handoffInlineProfileDraft, inlineProfileDraftKey, isNativeAgentProfilePanel, openAgentCreation, openAgentProfile, openHumanProfile, openSuperCenter, PanelNavProvider, profileDrafts, stashDraftHandoff, useNavOut } from './agentProfileNav'
import { openSolo } from '../sessionNav'
import { nextOccurrence } from '../components/agentScheduleLib'
import { HumanProfile, useMeIdentity } from './HumanProfile'
import { AgentMemoryPanel } from '../components/AgentMemoryPanel'
import { AgentLogPanel } from '../components/AgentLogPanel'
import { AgentMemoryModal } from '../components/AgentMemoryModal'
import { HumanCollaborationPanel } from '../components/HumanCollaborationPanel'
import { humanRewritable, type HumanJump } from '../services/humanCollaboration'
import { AgentHarnessPanel } from '../components/AgentHarnessPanel'
import { EngineHarnessRows } from './EngineHarnessRows'
import { AgentSchedulePanel } from '../components/AgentSchedulePanel'
import type { AgentConfig, BuiltinUpdate, NormalAgentDef, SessionRecord, SkillInfo, ToolsResponse } from '../../../../tangu-agent/src/contracts/clientTypes'
import { BuiltinUpdateNotice } from './BuiltinUpdateNotice'
import { ProfileGroup, ProfileModelField, ProfileSelectField, ProfileTextEditor, approvalOptions, thinkingOptions, useSectionNavSlide } from './profileControls'
import { TeamProfile } from './TeamProfile'
import { ProjectProfile, useProjectSubject, useProjectWorkspace } from './ProjectProfile'
import { AgentSkillsPanel, moveAgentSkillsDraft } from './AgentSkillsPanel'
import { CapabilityMenu, type CapabilityMenuItem } from '../components/CapabilityMenu'
import { AgentUninstallDialog } from '../components/UninstallDialog'
import { ConfirmDialog } from '@amadeus/components/Dialogs'
import { AGENT_SYNC_SEALED } from '../../../../tangu-agent/src/contracts/agentSyncSeal'
import { useDetailsSubject } from '../stores/detailsSubject'
import type { RecordJump } from '../services/recordJump'
import './agentProfileMessages'
import './agentProfile.css'
import { AgentAvatar } from '../components/AgentAvatar'
import { QuotaModelNote, pauseLine, pauseSummary, sameQuotaTag } from '../components/museQuotaPause'
import { AgentStandInGroup, StandInRosterRows, useStandInsByBody } from './AgentStandIns'
import type { ModelInfo } from '../../../../tangu-agent/src/contracts/clientTypes'
import type { EngineTarget } from '../services/engine/targets'
import { getAgentSchedules, onSuperChange, superSettings, type SuperSettings } from '../services/backendService'
import { applyImport, getImportPlan, holdImport, releaseImport, scanImport, type ImportLedger } from '../services/backendService'
import { AgentImportDone, ExternalImportSheet, importedSkillIds, noteAgentImport, useToolLabel, type AgentImportFill } from '../components/ExternalImport'
import { formatDateTime } from '../format/time'
import { connectionKey, focusRef, homeKind, homeTarget } from '../services/engine/targets'
import { track } from '../achievements/store'
import { agentName, hasHan } from '../agentName'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { tanguCount } from '../tangu/telemetry'
import { agentEngineLabel, agentEngineOf, agentEngineState, AGENT_ENGINE_IDS } from '../tangu/agentEngine'

type Section = 'overview' | 'config' | 'skills' | 'mcp' | 'growth' | 'schedule' | 'human' | 'super'
// 成长 = Agent 随时间积累的两层:记忆(它知道什么)+ 进化(HARNESS 工作笔记:它怎么做事)。09-19 从两个一级标签并成一个,
// 协作单独呈现 HUMAN.md;窄栏保持紧凑导航，正文在独立滚动体中阅读。
type Growth = 'memory' | 'log' | 'evolution'
const GROWTH_ICON = { memory: BookOpen, log: ScrollText, evolution: Sprout } as const
const SECTIONS: Array<{ id: Section; icon: typeof Bot }> = [
  // 12-18 资料页整理:「概览」是第一个页签、打开资料默认落这里
  { id: 'overview', icon: LayoutGrid }, { id: 'config', icon: Settings2 }, { id: 'skills', icon: Sparkles }, { id: 'mcp', icon: Plug }, { id: 'human', icon: BookOpen }, { id: 'growth', icon: Sprout }, { id: 'schedule', icon: CalendarClock },
  // 12-18 方案 A:Super Agent 的个人设置单独一个页签(全局的在总览);不显示的场合见 AgentProfile 里的 superHere
  { id: 'super', icon: Activity },
]
/** 委托管理员只看得到这三页:MCP / 协作(human/)/ 成长(记忆、日志、工作笔记)的数据面都在那台设备的白名单外。 */
const DELEGATED_SECTIONS = new Set<Section>(['overview', 'config', 'skills', 'schedule'])
const sectionsFor = (): typeof SECTIONS => (isDelegatedAdmin() ? SECTIONS.filter((x) => DELEGATED_SECTIONS.has(x.id)) : SECTIONS)
const EMPTY_CONFIG: AgentConfig = {}
/** 创建页 = 资料页的草稿态(12-18 方案 A):起点是一个还没有 slug、什么都没落盘的空 Agent。 */
const BLANK_AGENT: NormalAgentDef = { slug: '', name: '', nameZh: '', nameEn: '', description: '', model: '', tools: [], thinkingLevel: '', maxIterations: null, approvalMode: '', createdBy: 'user', createdAt: '', systemPrompt: '', soul: '' }
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/ // 与引擎 agentRegistry 同
const slugOf = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
type NameKey = 'nameZh' | 'nameEn'
const NAME_LABEL: Record<NameKey, string> = { nameZh: 'agentProfile.nameZh', nameEn: 'agentProfile.nameEn' }
const NAME_PREFS = [['auto', 'agentProfile.namePrefAuto'], ['zh', 'agentProfile.namePrefZh'], ['en', 'agentProfile.namePrefEn']] as const

export { openAgentProfile }

/** Follow the focused MAIN chat. A child conversation or a right-panel tab must not replace the subject. */
export function useMainSessionId(): string | null {
  const active = useApp((s) => s.activeId)
  const params = useWorkspace(useShallow((s) => {
    const panels = s.api?.panels || []
    const main = s.api ? activeMainPanel(s.api) : panels.find((p) => p.id === s.focusedChatLeafId && p.params?.__loc === 'main')
    return { follow: main?.params?.followActive, id: main?.params?.sessionId }
  }))
  return params.follow === false && typeof params.id === 'string' ? params.id : active
}

export function TanguDetailsView({ extendView }: Pick<ViewProps, 'extendView'>) {
  const { t } = useI18n()
  const sessionId = useMainSessionId()
  const s = useApp(useShallow((a) => ({
    session: a.sessions.find((x) => x.id === sessionId), config: sessionId ? a.configBySession[sessionId] : a.newChatCfg,
    agents: a.agentDefs, defaultSlug: a.defaultAgentSlug, engines: a.engines,
  })))
  const config = s.config || s.session?.agent_config || EMPTY_CONFIG
  const slug = config.agentSlug || config.soloAgentSlug || s.defaultSlug
  const agent = s.agents.find((a) => a.slug === slug)
  // 项目会话(用户自己添加的本地目录,侧栏分组口径)→ PROJECT 详情;它的 Agent / 配队从「Agents」页点进去看。
  // 团队实体 / 私聊 / 外部引擎会话都是 projectless,不受影响。按 project_path 取 key:同一项目内切会话,标签与草稿都留着。
  const project = useProjectWorkspace(s.session)
  const renderMember = (member: NormalAgentDef, childId?: string | null) => <AgentProfile agent={member} compact sessionId={childId} extendView={extendView} />
  const renderTeam = (teamSession: SessionRecord, teamConfig: AgentConfig) => <TeamProfile key={`${teamSession.id}:${teamConfig.teamSlug || ''}`} session={teamSession} config={teamConfig} renderMember={renderMember} />
  // 侧栏「查看详情」:临时显示指定的项目 / Agent,不切会话;右栏跟随的主会话变了就作废(store 订阅也会清)
  const subject = useDetailsSubject((d) => (d.subject && d.subject.from === sessionId ? d.subject : null))
  const subjectProject = useProjectSubject(subject?.kind === 'project' ? subject.path : null)
  // 从 Git 卡跳来的:用卡片所在的会话读(它的额外文件夹决定清单里有哪些仓);找不到再用项目缺省的那个
  const carrierWant = subject?.kind === 'project' && subject.gitSession ? subject.gitSession : subjectProject?.carrierId
  const carrier = useApp((a) => {
    if (!subjectProject) return undefined
    const find = (id?: string) => (id ? a.sessions.find((x) => x.id === id) || a.archivedSessions.find((x) => x.id === id) : undefined)
    return find(carrierWant) || find(subjectProject.carrierId)
  })
  const carrierConfig = useApp((a) => (carrier ? a.configBySession[carrier.id] : undefined))
  const subjectAgent = subject?.kind === 'agent' ? s.agents.find((a) => a.slug === subject.slug) : undefined
  const viewing = subjectProject && carrier ? 'project' : subjectAgent ? 'agent' : null
  return <div className="agent-profile-panel" data-tangu-details data-details-subject={viewing || undefined}>
    <div className="agent-profile-panel-title">{t('agentProfile.title')}
      {viewing && <button type="button" className="profile-text-action" data-act="details-back" onClick={() => useDetailsSubject.setState({ subject: null })}>{t('agentProfile.backToCurrent')}</button>}</div>
    {viewing === 'project' && subjectProject && carrier ? <ProjectProfile key={`subject:${subjectProject.workspace.path}`} session={carrier} config={carrierConfig || carrier.agent_config || EMPTY_CONFIG}
        workspace={subjectProject.workspace} humanJump={subject?.human} recordJump={subject?.records} gitJump={subject?.git} gitRepo={subject?.gitRepo} currentSessionId={sessionId} renderAgent={renderMember} renderTeam={renderTeam} />
      : viewing === 'agent' && subjectAgent ? <AgentProfile key={`subject:${subjectAgent.slug}`} agent={subjectAgent} compact extendView={extendView} humanJump={subject?.human} evolutionJumpAt={subject?.evolution || 0} recordJump={subject?.records} rewriteSessionId={sessionId} />
      : project && s.session ? <ProjectProfile key={project.path} session={s.session} config={config} workspace={project} renderAgent={renderMember} renderTeam={renderTeam} />
      : config.groupChat || config.teamSlug ? <TeamProfile key={`${sessionId}:${config.teamSlug || ''}`} session={s.session} config={config} renderMember={renderMember} /> : config.engineId || config.soloEngineId ? <section className="agent-profile-team"><h3>{s.engines.find((e) => e.id === (config.engineId || config.soloEngineId))?.name || config.engineId || config.soloEngineId}</h3><div className="agent-current-session"><strong>{s.session?.title}</strong><span>{s.session?.project_name || config.cwd}</span></div></section> : agent ? <AgentProfile key={agent.slug} agent={agent} compact sessionId={sessionId} extendView={extendView} /> : <p className="agent-profile-muted">{t('agentProfile.noAgent')}</p>}
  </div>
}

function profileConnectionScope(cfg: ReturnType<typeof useApp.getState>['cfg']): string {
  return `${currentAuthGeneration()}|${cfg ? connectionKey(cfg) : ''}`
}

/** The card uses the shared preview in the workbench and a floating leaf in satellite windows.
 * Resolve only the requested agent, and discard stale results after connection changes. */
export function AgentPeekView({ leaf, params }: ViewProps) {
  const { t } = useI18n()
  const floating = !!leaf.preview || leaf.id.startsWith('floating:')
  useEffect(() => { if (!floating) leaf.close() }, [floating, leaf])
  const slug = floating && typeof params?.agentSlug === 'string' ? params.agentSlug : ''
  const stored = useApp((a) => a.agentDefs.find((x) => x.slug === slug))
  const bind = useApp((a) => profileConnectionScope(a.cfg))
  const [fetched, setFetched] = useState<{ slug: string; bind: string; status: 'ok' | 'error'; agent?: NormalAgentDef } | null>(null)
  const seq = useRef(0)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!slug) return
    let active = true
    const load = (): void => {
      const mine = ++seq.current
      const done = (next: { status: 'ok' | 'error'; agent?: NormalAgentDef }): void => { if (active && mine === seq.current) setFetched({ slug, bind, ...next }) }
      void readAgents(homeTarget()).then((defs) => done({ status: 'ok', agent: defs.find((x) => x.slug === slug) }), () => done({ status: 'error' }))
    }
    load()
    window.addEventListener('forsion:agents-changed', load)
    return () => { active = false; window.removeEventListener('forsion:agents-changed', load) }
  }, [slug, bind, retry])
  const settled = fetched?.slug === slug && fetched.bind === bind ? fetched : null
  const agent = stored || settled?.agent
  useEffect(() => { if (agent) leaf.setTitle(agentName(agent) || agent.slug) }, [agent, leaf])
  const nav = useMemo(() => ({ close: () => leaf.close(), retarget: (next: string) => leaf.setParams({ ...leaf.params, agentSlug: next }) }), [leaf])
  if (!floating) return null
  // 套 Agents 页主区的同一层容器(agents-space › agents-character),窄了走完整页现有的响应式规则
  return <div className="agents-space agent-peek" data-agent-peek={slug}><main className="agents-character">
    {agent ? <PanelNavProvider value={nav}><AgentProfile key={`${bind}:${agent.slug}`} agent={agent} inlineDraftScope={isNativeAgentProfilePanel() ? undefined : bind} /></PanelNavProvider>
      : !settled ? <p className="agent-profile-muted" role="status"><Loader2 size={14} className="spin" /> {t('agentProfile.peek.loading')}</p>
      : settled.status === 'error' ? <p className="agent-profile-muted" role="alert">{t('agentProfile.peek.loadFailed')} <button type="button" className="agent-profile-link" data-act="peek-retry" onClick={() => setRetry((n) => n + 1)}>{t('agentProfile.retry')}</button></p>
      : <p className="agent-profile-muted" role="alert">{t('agentProfile.peek.notFound')}</p>}
  </main></div>
}

export function AgentsSpaceView({ leaf, params, extendView }: ViewProps) {
  const { t } = useI18n()
  const agents = useApp((s) => s.agentDefs)
  const creating = params.creating === true
  const account = useSuperAccount()
  const center = params.superCenter === true && !isDelegatedAdmin() && homeKind() !== 'cloud'
  const me = params.me === true
  // 共识那份更新卡的深链(openHumanProfile 带进来的 human):收进 state 再清掉参数,免得布局存盘后每次启动都再跳一次
  const [humanJump, setHumanJump] = useState<HumanJump | undefined>()
  useEffect(() => { if (params.human) { setHumanJump(params.human as HumanJump); leaf.setParams({ human: undefined }) } }, [params.human, leaf])
  const copyFrom = creating && typeof params.copyFrom === 'string' ? agents.find(a => a.slug === params.copyFrom) : undefined
  // 草稿态的起点:空白,或「复制已有 Agent」带上它的指令和人格。按 slug 记住,名册刷新换了对象也不重置输入
  const createSeed = useMemo<NormalAgentDef>(() => ({ ...BLANK_AGENT, description: copyFrom?.description || '', systemPrompt: copyFrom?.systemPrompt || '', soul: copyFrom?.soul || '' }), [copyFrom?.slug]) // eslint-disable-line react-hooks/exhaustive-deps
  const slug = typeof params.agentSlug === 'string' ? params.agentSlug : agents[0]?.slug
  const agent = agents.find((a) => a.slug === slug) || (params.fromAgentCard ? undefined : agents[0])
  const previewScope = useApp((a) => params.fromAgentCard ? profileConnectionScope(a.cfg) : undefined)
  // 资料浮动面板「在 Agents 中打开」带过来的草稿(agentProfileNav 的 profileDrafts):已开着同一个 Agent 时重挂一次才读得到,草稿都在 profileDrafts 里,重挂不丢
  const [handoff, setHandoff] = useState(0)
  useEffect(() => { const on = () => setHandoff((n) => n + 1); window.addEventListener(DRAFT_HANDOFF_EVENT, on); return () => window.removeEventListener(DRAFT_HANDOFF_EVENT, on) }, [])
  useEffect(() => {
    useApp.getState().refreshAgents()
    // 普通用户的名册由 Tangu 工作区随前台标签显示,只有委托管理员的独立 Space 用左栏标签。
    if (!isDelegatedAdmin()) return
    const ws = useWorkspace.getState()
    // 单列壳(手机 / Web 窄屏)的 store 没有 dockview api,也没有 stash —— 左栏是 leftLeaves。少了这一支,
    // 这里读 ws.stash.left 直接抛错,整个 Agents 主区在手机上塌成「此视图加载失败」(2026-10-02 真机录屏发现,09-23 起就在)。
    const single = (ws as unknown as { leftLeaves?: Array<{ type: string }> }).leftLeaves
    const hasRoster = single
      ? single.some((leaf) => leaf.type === 'agents-roster')
      : ws.api?.panels.some((panel) => panel.params?.__type === 'agents-roster') || ws.stash.left.some((panel) => panel.type === 'agents-roster')
    if (!hasRoster) ws.openView('agents-roster', {}, 'left')
  }, [])
  // 带 section 打开(提醒点「复盘」→ 进化)是一次性的跳转:leaf.setParams 是合并语义,不清掉的话之后换 Agent 也会一直落在「进化」。
  // 用 sectionAt 当令牌:子组件按令牌导航(不靠重挂),父组件随即把两个键清掉;清掉后令牌归 0,不会再触发。
  const jumpAt = params.section === 'evolution' ? Number(params.sectionAt) || 1 : 0
  // 设置 › 记忆「各 Agent 的记忆 · 管理」:落在「成长 › 记忆」(同一个令牌机制)
  const memoryJumpAt = params.section === 'memory' ? Number(params.sectionAt) || 1 : 0
  // 总览点成员:落它的「Super Agent」页签(同一个令牌机制)
  const superJumpAt = params.section === 'super' ? Number(params.sectionAt) || 1 : 0
  // 停摆提醒里的「换后台模型」:落在概览并展开那个菜单(同一个令牌机制)
  const modelJumpAt = params.section === 'model' ? Number(params.sectionAt) || 1 : 0
  useEffect(() => { if (jumpAt || memoryJumpAt || superJumpAt || modelJumpAt) leaf.setParams({ section: undefined, sectionAt: undefined }) }, [jumpAt, memoryJumpAt, superJumpAt, modelJumpAt, leaf])
  return <div className="agents-space" data-agents-space>
    <main className="agents-character">{creating ? <AgentProfile key={`create:${copyFrom?.slug || ''}`} agent={createSeed} extendView={extendView}
      create={{ draftKey: `create:${copyFrom?.slug || ''}`, copiedFrom: copyFrom, onDone: (created) => leaf.setParams({ creating: false, copyFrom: undefined, agentSlug: created }), onCancel: () => leaf.setParams({ creating: false, copyFrom: undefined }) }} />
      : me ? <HumanProfile jump={humanJump} /> : center ? <SuperOverview key={account} target={homeTarget()} agents={agents} /> : agent ? <AgentProfile key={`${agent.slug}:${handoff}:${previewScope ?? ''}`} agent={agent} inlineDraftScope={previewScope} draftLeaf={previewScope ? leaf.id : undefined} evolutionJumpAt={jumpAt} memoryJumpAt={memoryJumpAt} superJumpAt={superJumpAt} modelJumpAt={modelJumpAt} extendView={extendView} /> : <p className="agent-profile-muted">{t('agentProfile.noAgent')}</p>}</main>
  </div>
}

export function AgentsRosterView() {
  const { t } = useI18n()
  const agents = useApp((s) => s.agentDefs)
  const engines = useApp((s) => s.engines)
  const avatars = useApp((s) => s.agentAvatars)
  const defaultSlug = useApp((s) => s.defaultAgentSlug)
  const selected = useWorkspace(useShallow((s) => {
    const profile = s.api?.panels.find((panel) => panel.params?.__type === 'agent-profile')
    return { center: profile?.params?.superCenter === true, slug: profile?.params?.agentSlug, creating: profile?.params?.creating === true, me: profile?.params?.me === true }
  }))
  const meIdentity = useMeIdentity()
  const [query, setQuery] = useState('')
  const [rosterBusy, setRosterBusy] = useState(false)
  const [rosterError, setRosterError] = useState('')
  const [dragSlug, setDragSlug] = useState<string | null>(null)
  const phone = useListFirst() // 手机的整屏列表:创建入口是右下角的主按钮(布局「二」)
  const agent = agents.find((a) => a.slug === selected.slug) || agents[0]
  const creating = selected.creating
  const canManage = !isDelegatedAdmin() && homeKind() !== 'cloud'
  const inCenter = canManage && !creating && !selected.me && selected.center
  const superMembers = useSuperRoster(canManage, agents)
  const viewing = (slug: string) => !creating && !selected.me && !inCenter && agent?.slug === slug
  const setCreating = openAgentCreation
  const selectAgent = (slug: string) => { setRosterError(''); openAgentProfile(slug) }
  const { hidden, toggle } = useAgentVisibility(agents)
  const [reveal, setReveal] = useState(false)
  const filtered = useMemo(() => agents.filter((a) => (reveal || !hidden.has(a.slug)) && `${a.name} ${agentDescription(a, t)} ${a.slug}`.toLowerCase().includes(query.toLowerCase())), [agents, query, t, reveal, hidden])
  const rosterNames = useMemo(() => agents.map((a) => agentName(a)), [agents])
  const setDefault = async (next: string) => {
    setRosterBusy(true); setRosterError('')
    try {
      await setDefaultAgent(next)
    } catch (error: any) { setRosterError(String(error?.message || error)) } finally { setRosterBusy(false) }
  }
  const reorder = async (from: string, to: string, after = false) => {
    if (from === to || rosterBusy) return
    const order = agents.map((a) => a.slug).filter((s) => s !== from)
    const index = order.indexOf(to)
    if (index < 0) return
    order.splice(index + (after ? 1 : 0), 0, from)
    setRosterBusy(true); setRosterError('')
    try {
      await putAgentsMeta(homeTarget(), { order })
      useApp.setState((s) => ({ agentDefs: order.map((id) => s.agentDefs.find((a) => a.slug === id)).filter((a): a is NormalAgentDef => !!a) }))
      emitAgentsChange()
    } catch (error: any) { setRosterError(String(error?.message || error)) } finally { setRosterBusy(false); setDragSlug(null) }
  }
  // 停用 / 启用:从侧栏、@、选择器里收起或放回,文件与私聊都留着。默认 Agent、Muse 不给停(引擎同样拒)。
  const toggleDisabled = async (a: NormalAgentDef) => {
    setRosterBusy(true); setRosterError('')
    try {
      const saved = await saveAgentDef(homeTarget(), { disabled: !a.disabled }, a.slug)
      useApp.setState((s) => ({ agentDefs: s.agentDefs.map((x) => (x.slug === a.slug ? { ...x, disabled: !!saved.disabled } : x)) }))
      emitAgentsChange()
    } catch (error: any) { setRosterError(String(error?.message || error)) } finally { setRosterBusy(false) }
  }
  // 删除走与侧栏同一个卸载确认框(逐项写去向、进回收站);删掉的是正在看的那个 → 换到名册第一个
  const [removing, setRemoving] = useState<NormalAgentDef | null>(null)
  const standIns = useStandInsByBody() // 分身挂在本体下(不进名册、不能拖排序)
  // 委托管理员:名册顺序与默认 Agent 存在 agents-meta 的写里(白名单外),「我」(human/)也不归它看 —— 这几样不出。
  const delegated = isDelegatedAdmin()
  return <aside className="agents-roster">
      {/* 创建入口只留底部那一个(评审 U-25:标题行的 ＋ 与底部链接重复)。 */}
      {!delegated && <PersonaMigration manual />}
      <div className="agents-roster-heading"><span>{t('agentProfile.roster')} <small>{agents.length}</small></span></div>
      {delegated && <p className="agent-profile-muted" data-delegated-admin>{delegatedAdminName() ? t('delegatedAdmin.signedInAs', { name: delegatedAdminName() }) : t('delegatedAdmin.role')}</p>}
      {/* 「我」置顶(human/ 文件夹),不进搜索、不能拖排序 */}
      {!delegated && <div className="agents-roster-row" data-roster-me><button type="button" className={`agents-roster-item${!creating && selected.me ? ' selected' : ''}`} aria-pressed={!creating && selected.me} onClick={() => { setRosterError(''); openHumanProfile() }}>
        <span className="agent-portrait small"><AgentAvatar name={meIdentity.name} url={meIdentity.avatar} fill /></span><span><strong>{meIdentity.name}</strong><small>{t('human.me.rowHint')}</small></span>
      </button></div>}
      {canManage && <button type="button" className="super-roster-entry" aria-pressed={inCenter}
        onClick={() => { setRosterError(''); openSuperCenter() }}>
        <Activity size={18} /><strong>Super Agent</strong><small>{superMembers?.size ?? '—'}</small>
      </button>}
      {hidden.size > 0 && <label className="agents-reveal"><input type="checkbox" checked={reveal} onChange={e => setReveal(e.target.checked)}/>{t('agentVisibility.reveal')} ({hidden.size})</label>}
      <label className="agents-search"><Search size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('agentProfile.search')} aria-label={t('agentProfile.search')} /></label>
      <div className={`agents-roster-list${phone ? ' pl-fab-room' : ''}`}>{filtered.map((a) => <Fragment key={a.slug}><div className={`agents-roster-row${dragSlug === a.slug ? ' dragging' : ''}`} draggable={!rosterBusy && !query && !delegated}
        onDragStart={(e) => { setDragSlug(a.slug); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.slug); startOpenDrag(e.dataTransfer, { open: () => selectAgent(a.slug) }) }} onDragEnd={() => setDragSlug(null)}
        onDragOver={(e) => { if (dragSlug && dragSlug !== a.slug) e.preventDefault() }} onDrop={(e) => { e.preventDefault(); if (dragSlug) void reorder(dragSlug, a.slug) }}>
        <button type="button" className={`agents-roster-item${viewing(a.slug) ? ' selected' : ''}`} onClick={() => selectAgent(a.slug)} aria-pressed={viewing(a.slug)}>
          <span className="agent-portrait small"><AgentAvatar name={agentName(a)} url={avatars[a.slug]} siblings={rosterNames} fill /></span><span>{(() => {
            const name = <strong>{agentName(a)}{hidden.has(a.slug) && <em className="agents-roster-off">{t('agentVisibility.hidden')}</em>}{superMembers?.has(a.slug) && <span className="super-roster-tag">{t('orbits.badge.super')}</span>}{a.slug === defaultSlug && <Star size={12} aria-label={t('agentProfile.isDefault')} fill="currentColor" />}{a.disabled && <em className="agents-roster-off">{t('agentProfile.disabledTag')}</em>}</strong>
            const engine = agentEngineOf(a)
            // 跑在别的 harness 上的行尾小标(Tangu 上的不标);这台电脑上没装的再标「未安装」
            return engine ? <span className="agents-roster-name">{name}{agentEngineState(engine, engines) === 'not-installed' && <em className="agents-roster-off" data-engine-missing>{t('agentEngine.notInstalled')}</em>}<em className="agents-roster-off agents-roster-engine" data-agent-engine={engine}>{agentEngineLabel(engine)}</em></span> : name
          })()}<small>{agentDescription(a, t) || a.slug}</small></span>
        </button>
        <CapabilityMenu label={t('agentProfile.actionsFor', { name: agentName(a) })} className="agents-roster-more" items={[
          ...(delegated ? [] : [
          { id: 'up', label: t('agentProfile.moveUp'), icon: <ArrowUp size={14} />, disabled: rosterBusy || agents[0]?.slug === a.slug, onSelect: () => void reorder(a.slug, agents[agents.indexOf(a) - 1]?.slug || a.slug) },
          { id: 'down', label: t('agentProfile.moveDown'), icon: <ArrowDown size={14} />, disabled: rosterBusy || agents.at(-1)?.slug === a.slug, onSelect: () => void reorder(a.slug, agents[agents.indexOf(a) + 1]?.slug || a.slug, true) },
          { id: 'default', label: t('agentProfile.makeDefault'), icon: <Star size={14} />, disabled: rosterBusy || a.slug === defaultSlug || !!a.disabled, onSelect: () => void setDefault(a.slug) },
          ]),
          { id: 'visibility', label: t(hidden.has(a.slug) ? 'agentVisibility.show' : 'agentVisibility.hide'), icon: hidden.has(a.slug) ? <Eye size={14} /> : <EyeOff size={14} />, onSelect: () => setRosterError(toggle(a.slug) ? '' : t('agentVisibility.failed')) },
          { id: 'disable', label: t(a.disabled ? 'agentProfile.enable' : 'agentProfile.disable'), icon: a.disabled ? <Eye size={14} /> : <EyeOff size={14} />, disabled: rosterBusy || (!a.disabled && (a.slug === defaultSlug || a.slug === 'muse')), onSelect: () => void toggleDisabled(a) },
          { id: 'delete', label: t('agentProfile.delete'), icon: <Trash2 size={14} />, danger: true, disabled: rosterBusy || a.slug === 'xyra' || a.slug === defaultSlug, onSelect: () => { setRosterError(''); setRemoving(a) } },
        ]}><MoreHorizontal size={15} /></CapabilityMenu>
      </div><StandInRosterRows rows={standIns.get(a.slug)} onOpen={() => selectAgent(a.slug)} /></Fragment>)}{!filtered.length && <p className="agent-profile-muted">{t('agentProfile.noResults')}</p>}</div>
      {rosterError && <p className="agent-profile-error" role="alert">{rosterError}</p>}
      {phone
        ? <ListFab label={t('agentProfile.create')} icon={<Plus />} onClick={() => { setCreating(); setRosterError('') }} />
        : <button className="agent-profile-link agents-roster-create" data-guide-anchor="agent-new" onClick={() => { setCreating(); setRosterError('') }}><Plus size={14} />{t('agentProfile.create')}</button>}
      {removing && <AgentUninstallDialog slug={removing.slug} name={agentName(removing)} onClose={() => setRemoving(null)}
        onDone={() => { if (agent?.slug === removing.slug) selectAgent(useApp.getState().agentDefs[0]?.slug || '') }} />}
    </aside>
}

/** 装备 / 工具清单的一行:勾选框 + 名称(可带芯片)+ 一行描述。描述默认截成一行,点一下展开全文 ——
 *  内置技能与工具的描述动辄两三百字,全摊开的话窄栏一屏只看得到三四项。tinted = 勾上的行带底色(装备清单用;工具清单的语义随允许 / 禁止模式而变,不上色)。 */
function EquipmentRow({ name, description, checked, onChange, chip, tinted }: { name: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; chip?: string; tinted?: boolean }) {
  const [open, setOpen] = useState(false)
  return <div className={`agent-equipment-item${tinted && checked ? ' enabled' : ''}`}>
    <label><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><strong>{chip && <span className="harness-kind recipe">{chip}</span>}{name}</strong></label>
    {description && <button type="button" className="equipment-desc" aria-expanded={open} title={open ? undefined : description} onClick={() => setOpen(!open)}>{description}</button>}
  </div>
}

/** evolutionJumpAt:一次性跳到「成长 › 进化」的令牌(提名提醒点开要落在工作笔记上)。令牌变了才跳;首挂时也按它初始化,免得先闪一下「配置」。 */
/** rewriteSessionId:这一页不属于某个会话(从更新卡 / 侧栏「查看详情」进来)时,协作说明的「重写」发给哪个会话。只管这一件事,别的照旧按没有会话处理。 */
/** 创建页里「从其他 AI 导入…」填进来、还没落盘的那一份(12-18 I2):整份单在引擎里持有着;inserted = 上次接到两个文本框末尾的那一块(改勾选再填时原样还在就换掉)。
 *  跟草稿一样按 draftKey 存在模块里:切走再回来,文字还在,待导入的技能和记忆也还在。 */
type PendingImport = { fill: AgentImportFill; inserted: { systemPrompt: string; soul: string } }
const importDrafts = new Map<string, PendingImport>()
const normLine = (line: string): string => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/[\s。.，,；;！!]+$/u, '').trim().toLowerCase()
/** 表单第一次露出来时把光标放进 target。手机上没建完的草稿会挂在盖着它的列表后面,那时聚焦只会在列表上弹出键盘。 */
function FocusOnceShown({ target }: { target: React.RefObject<HTMLInputElement | null> }): null {
  const covered = useWorkspace((s) => s.leftVisible && inSingleColumnShell() && !(s as { wideMode?: boolean }).wideMode)
  const done = useRef(false)
  useEffect(() => {
    if (covered || done.current) return
    done.current = true
    target.current?.focus({ preventScroll: true })
  }, [covered, target])
  return null
}

/** create:草稿态(创建页 = 资料页的草稿态,12-18 方案 A)。agent 是还没有 slug 的起点;什么都不落盘,点「创建 Agent」才一次提交。 */
type CreateDraft = { draftKey: string; copiedFrom?: NormalAgentDef; onDone: (slug: string) => void; onCancel: () => void }
/** 草稿态里还不能用的页签:灰着、不可点,行尾一句「创建后可配」。 */
const CREATE_LOCKED: Section[] = ['mcp', 'human', 'growth', 'schedule']
const emitAgentsChange = () => { window.dispatchEvent(new Event('forsion:agents-changed')); window.tangu?.requestMainAction?.('agents-changed') }

function AgentProfile({ agent, compact = false, sessionId, rewriteSessionId, evolutionJumpAt = 0, memoryJumpAt = 0, superJumpAt = 0, modelJumpAt = 0, recordJump, humanJump, extendView, create, inlineDraftScope, draftLeaf }: { inlineDraftScope?: string; draftLeaf?: string; agent: NormalAgentDef; compact?: boolean; sessionId?: string | null; rewriteSessionId?: string | null; evolutionJumpAt?: number; memoryJumpAt?: number; superJumpAt?: number; modelJumpAt?: number; recordJump?: RecordJump; humanJump?: HumanJump; extendView?: ViewProps['extendView']; create?: CreateDraft }) {
  const { t, locale } = useI18n()
  const nav = useNavOut() // 在资料浮动面板里时,跳去别处都经它(views/agentProfileNav.ts 的 useNavOut)
  const id = useId()
  const creating = !!create
  const nameInput = useRef<HTMLInputElement>(null)
  const draftSurface = draftLeaf ? `tab:${draftLeaf}` : 'peek'
  const draftKey = inlineDraftScope !== undefined
    ? `${draftSurface}:${inlineDraftScope}:${agent.slug}`
    : create?.draftKey ?? `${compact ? 'details' : 'space'}:${agent.slug}`
  const inlineScopeCurrent = () => inlineDraftScope === undefined || inlineDraftScope === profileConnectionScope(useApp.getState().cfg)
  const fixed = protectedPersona(agent.slug)
  const portraitAccount = useApp(a => displayAccountOf(a.authInfo))
  const portrait = !creating && portraitAccount != null && focusRef().kind === 'home' && canChoosePortrait(agent)
    ? portraitPreference(portraitAccount) : undefined
  const [storedDraft] = useState(() => profileDrafts.get(draftKey) ?? (draftLeaf && inlineDraftScope
    ? profileDrafts.get(inlineProfileDraftKey(inlineDraftScope, agent.slug)) : undefined))
  useEffect(() => {
    if (draftLeaf && inlineDraftScope && storedDraft && profileDrafts.get(inlineProfileDraftKey(inlineDraftScope, agent.slug)) === storedDraft) {
      handoffInlineProfileDraft(inlineDraftScope, agent.slug, draftKey)
    }
  }, [agent.slug, draftKey, draftLeaf, inlineDraftScope, storedDraft])
  const s = useApp(useShallow((a) => ({ cfg: a.cfg, avatar: a.agentAvatars[agent.slug], models: a.modelsResp?.models,
    config: sessionId ? a.configBySession[sessionId] : undefined, session: a.sessions.find((x) => x.id === sessionId),
    running: sessionId ? !!a.runningBySession[sessionId] : Object.entries(a.runningBySession).some(([id, run]) => !!run && a.configBySession[id]?.agentSlug === agent.slug),
    connected: a.connState === 'ok', usage: sessionId ? a.usageBySession[sessionId] : undefined,
    rewriteConfig: (sessionId || rewriteSessionId) ? a.configBySession[(sessionId || rewriteSessionId)!] : undefined, rewriteRunning: !!(rewriteSessionId && a.runningBySession[rewriteSessionId]), defaultSlug: a.defaultAgentSlug,
    engines: a.engines, engineCaps: a.engineCaps,
  })))
  // 「重写」和 /refine 同一道门(manage_human 只在本机直连、非计划模式的会话里有),另加一条:那个会话的 Agent 就是这一页的 Agent,否则它改的是别人的那份
  const rewriteSid = sessionId || rewriteSessionId
  const rewriteHuman = rewriteSid && humanRewritable(s.rewriteConfig) && (s.rewriteConfig!.agentSlug || s.rewriteConfig!.soloAgentSlug || s.defaultSlug) === agent.slug
    ? () => { void useApp.getState().send(t('human.rewrite.agentPrompt'), [], undefined, undefined, undefined, rewriteSid) } : null
  const delegated = isDelegatedAdmin()
  // 模型留空 = 开对话时用新会话的默认模型(全局记忆 → 目录默认,同 tanguSlice 建会话的回退链)。
  // 只在焦点就是本机时写名字:Agent 定义在本机,焦点在别的设备时顶层目录 / 记忆属于那台;委托管理的是别人的 Agent。说不准就只写「跟随默认设置」
  const followModel = useApp((a) => focusRef().kind === 'home' ? defaultModelOf(a) || a.modelsResp?.defaultModelId || undefined : undefined)
  // 不显示 Super 的场合照旧(12-18):委托管理员、跑在外部引擎上的、分身、云端主页
  const superHere = !creating && !delegated && !agentEngineOf(agent) && !agent.standInOf && homeKind() !== 'cloud'
  // 卜算子有两个模型:和它聊天用的(Agent 定义里的 model)、后台自动运行用的(muse.modelId)。概览只放后台那个,和 Super 页签是同一份
  const museHere = superHere && agent.slug === 'muse'
  const museBg = useMuseBackground(museHere)
  const allowedSections = sectionsFor()
  // 草稿态只有「配置」「技能」能点;概览 / Super 不出,其余灰着排在后面
  const sections = creating ? allowedSections.filter((x) => x.id === 'config' || x.id === 'skills') : allowedSections.filter((x) => x.id !== 'super' || superHere)
  const lockedSections = creating ? allowedSections.filter((x) => CREATE_LOCKED.includes(x.id)) : []
  const approvalCap = useApp((x) => x.delegatedApprovalCap ?? null)
  const [section, setSection] = useState<Section>(!delegated && humanJump ? 'human' : !delegated && (evolutionJumpAt || memoryJumpAt) ? 'growth' : superJumpAt && superHere ? 'super' : creating ? 'config' : 'overview')
  const navRef = useSectionNavSlide(section)
  const [growth, setGrowth] = useState<Growth>(evolutionJumpAt ? 'evolution' : 'memory')
  const [visitedMemory, setVisitedMemory] = useState(false)
  const [visitedLog, setVisitedLog] = useState(false)
  const [draft, setDraft] = useState(storedDraft?.draft || agent)
  // 由谁来跑(11-14):以存下的为准判「这是不是跑在外部引擎上的 Agent」(草稿里换了还没保存时,下面的运行设置先照草稿显示)
  const savedEngine = agentEngineOf(agent)
  const draftEngine = agentEngineOf(draft)
  const engineHere = agentEngineState(draftEngine, s.engines)
  // 能换到哪些:Tangu + 这台电脑上检测得到(或已在用)的那几个。都没有、又不是已经跑在别处 → 不出 Harness 卡(第二轮页:Tangu 上不显示)。
  const engineChoices = AGENT_ENGINE_IDS.filter((id) => id === savedEngine || s.engines.some((e) => e.id === id && e.status !== 'not-installed'))
  const showHarness = !creating && agent.slug !== 'muse' && !agent.standInOf && (!!savedEngine || (engineChoices.length > 0 && !delegated))
  useEffect(() => { if (draftEngine && engineHere === 'ready') useApp.getState().ensureEngineCaps(draftEngine) }, [draftEngine, engineHere])
  const [slugDraft, setSlugDraft] = useState(agent.slug) // 两处挂载点都 key={agent.slug},改名后随重挂归零
  const [dirty, setDirty] = useState(!!storedDraft)
  const dirtyFields = useRef(new Set<keyof NormalAgentDef>(storedDraft?.fields || []))
  const baseDraft = useRef(storedDraft?.base || agent)
  const [busy, setBusy] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // 草稿态:随机名(两个名字都空时用,骰子换一组)、ID 是否手改过、暂存的头像和技能停用(都等创建成功后才写)、选了哪个起点
  const roster = useApp((a) => (creating ? a.agentDefs : null))
  const [suggestion, setSuggestion] = useState(() => suggestAgentName(roster || []))
  const shuffleNames = () => setSuggestion(suggestAgentName([...(roster || []), suggestion]))
  useEffect(() => {
    if (roster?.some((a) => a.slug === suggestion.slug || a.nameZh === suggestion.nameZh || a.nameEn === suggestion.nameEn)) setSuggestion(suggestAgentName(roster))
  }, [roster, suggestion])
  const [slugTouched, setSlugTouched] = useState(false) // 没动过 ID 栏才跟着英文名推
  const [pendingAvatar, setPendingAvatar] = useState<{ dataUrl: string; type: string } | null>(null)
  const [pendingSkillsOff, setPendingSkillsOff] = useState<string[]>([])
  const [startFrom, setStartFrom] = useState(create?.copiedFrom?.slug || '')
  const [pickCopy, setPickCopy] = useState(false)
  const [copyAsk, setCopyAsk] = useState<Pick<NormalAgentDef, 'slug' | 'systemPrompt' | 'soul'> | null>(null)
  const pickerRef = useRef<HTMLSpanElement>(null)
  useEffect(() => { if (pickCopy) { pickerRef.current?.querySelector('button')?.click(); setPickCopy(false) } }, [pickCopy])
  // 从其他 AI 导入(12-18 I2):只在桌面本地引擎出现 —— 门 = 桌面壳 + 非云端主页 + 引擎认这组接口(云端 / 远端 / 旧引擎回 404 / 403)
  const [importOk, setImportOk] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [pendingImport, setPendingImportState] = useState<PendingImport | null>(() => (create ? importDrafts.get(create.draftKey) ?? null : null))
  const setPendingImport = (next: PendingImport | null): void => { if (next) importDrafts.set(draftKey, next); else importDrafts.delete(draftKey); setPendingImportState(next) }
  useEffect(() => {
    if (!creating || delegated || homeKind() === 'cloud' || !window.tangu?.backendStatus) return
    let live = true
    void getImportPlan(homeTarget()).then(() => { if (live) setImportOk(true) }).catch(() => {})
    return () => { live = false }
  }, [creating, delegated])
  const createdSlug = useRef<string | null>(null) // POST 成功后记下:之后哪一步失败都不再建第二个
  const submitting = useRef(false)
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [mcp, setMcp] = useState<NonNullable<ToolsResponse['mcp']>>([])
  const [library, setLibrary] = useState(false)
  const [builtins, setBuiltins] = useState<ToolsResponse['builtins']>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [enabledOnly, setEnabledOnly] = useState(false)
  const [candidates, setCandidates] = useState(0) // 待复盘候选数,只为「进化」标签角标;面板打开后自己再读完整数据
  const scrollRef = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // 内置指令有新版本、而用户改过(引擎 builtinBaseline):只在本机的配置页提示;保存 / 换新之后文本变了就重读
  const [builtinUpdate, setBuiltinUpdate] = useState<BuiltinUpdate | null>(null)
  const [builtinBusy, setBuiltinBusy] = useState(false)
  useEffect(() => {
    if (delegated || fixed || creating) { setBuiltinUpdate(null); return }
    let live = true
    void getBuiltinUpdate(homeTarget(), agent.slug).then((u) => { if (live) setBuiltinUpdate(u) })
    return () => { live = false }
  }, [agent.slug, agent.systemPrompt, agent.soul, agent.version, delegated])
  const resolveBuiltin = async (action: 'keep' | 'adopt') => {
    if (!builtinUpdate || builtinBusy) return
    setBuiltinBusy(true); setError(''); setNotice('')
    try {
      const updated = await resolveBuiltinUpdate(homeTarget(), agent.slug, action, builtinUpdate.token)
      if (updated) {
        useApp.setState((a) => ({ agentDefs: a.agentDefs.map((v) => v.slug === agent.slug ? updated : v) }))
        window.dispatchEvent(new Event('forsion:agents-changed'))
        window.tangu?.requestMainAction?.('agents-changed')
      }
      if (alive.current) { setBuiltinUpdate(null); setNotice(t(action === 'keep' ? 'agentProfile.builtinUpdate.kept' : 'agentProfile.builtinUpdate.adopted')) }
    } catch (e: any) {
      // 409 = 用户看的那份过时了(另一个窗口刚改过 / app 又升了版):换上现在的提示再看一遍;别的错原样报
      const fresh = await getBuiltinUpdate(homeTarget(), agent.slug)
      if (alive.current) { setBuiltinUpdate(fresh); setError(e?.status === 409 ? t('agentProfile.builtinUpdate.stale') : String(e?.message || e)) }
    } finally { if (alive.current) setBuiltinBusy(false) }
  }
  useEffect(() => {
    if (!dirty) { setDraft(agent); baseDraft.current = agent }
    else setDraft((current) => {
      const changed = Object.fromEntries([...dirtyFields.current].map((key) => [key, current[key]]))
      const next = { ...agent, ...changed } as NormalAgentDef
      profileDrafts.set(draftKey, { draft: next, base: baseDraft.current, fields: [...dirtyFields.current] })
      return next
    })
  }, [agent, dirty, draftKey])
  useEffect(() => {
    if (creating) { setLoading(false); return } // 草稿态不出 MCP / 权限与工具,不读
    let active = true
    setLoading(true); setLoadError('')
    // 委托管理员:工具名单只读 tool-catalog(/agent/tools 带 MCP 服务器明细,在白名单外);MCP 那页本来就不出。
    const tools = delegated ? fetchToolCatalog(homeTarget()).then((tools) => ({ builtins: tools.map((x) => ({ ...x, mode: 'both' as const })), mcp: [] })) : listTools(homeTarget())
    void Promise.allSettled([listSkills(homeTarget(), agent.slug), tools]).then(([skillResult, toolResult]) => {
      if (!active) return
      if (skillResult.status === 'fulfilled') setSkills(skillResult.value)
      if (toolResult.status === 'fulfilled') { setMcp(toolResult.value.mcp || []); setBuiltins(toolResult.value.builtins || []) }
      const failures = [skillResult, toolResult].filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
      setLoadError(failures.map((r) => String(r.reason?.message || r.reason)).join(' · ')); setLoading(false)
    })
    return () => { active = false }
  }, [s.cfg, agent.slug, retry])
  // run 起止时重读:Historian 在 run 结束后才提名,角标下一次挂载 / 下个 run 跟上;实时那一下由聊天区的通知负责。云端引擎 404 → 0。
  // 工作笔记面板挂着时(成长 › 进化)不读:面板自己在读同一个接口并经 onCandidates 报数,两边都读 = 每个沿两次同样的请求。
  const harnessOpen = section === 'growth' && growth === 'evolution'
  useEffect(() => {
    if (harnessOpen || delegated || creating) return // 工作笔记(成长 › 进化)在委托管理员的白名单外,角标也不读
    let active = true
    getAgentHarness(homeTarget(), agent.slug).then((r) => { if (active) setCandidates(r.candidates?.length ?? 0) }).catch(() => { if (active) setCandidates(0) })
    return () => { active = false }
  }, [s.cfg, agent.slug, s.running, retry, harnessOpen])
  useEffect(() => { if (savedEngine && growth === 'evolution') setGrowth('memory') }, [savedEngine, growth]) // 进化不显示时别停在空页上
  const navigate = (next: Section) => {
    setSection(next); setQuery(''); setEnabledOnly(false)
    scrollRef.current?.scrollTo({ top: 0 })
  }
  // 记忆面板和日志面板各有自己的草稿:第一次看到它才挂,之后一直留着(切标签 / 切分段都不卸)。
  useEffect(() => { if (section === 'growth' && growth === 'memory') setVisitedMemory(true); if (section === 'growth' && growth === 'log') setVisitedLog(true) }, [section, growth])
  useEffect(() => { if (evolutionJumpAt && !delegated) { navigate('growth'); setGrowth('evolution') } }, [evolutionJumpAt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (memoryJumpAt && !delegated) { navigate('growth'); setGrowth('memory') } }, [memoryJumpAt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (humanJump?.at && !delegated) navigate('human') }, [humanJump?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (superJumpAt && superHere) navigate('super') }, [superJumpAt]) // eslint-disable-line react-hooks/exhaustive-deps
  // 令牌很快被父组件清掉,而后台设置要等读回来才有菜单:先记下来,菜单展开时收回
  const [openModel, setOpenModel] = useState(false)
  useEffect(() => { if (modelJumpAt && museHere) { navigate('overview'); setOpenModel(true) } }, [modelJumpAt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (section === 'super' && !superHere) navigate('overview') }, [section, superHere]) // eslint-disable-line react-hooks/exhaustive-deps -- 存成外部引擎后别停在空页
  const patch = (p: Partial<NormalAgentDef>) => {
    Object.keys(p).forEach((key) => dirtyFields.current.add(key as keyof NormalAgentDef))
    setDraft((d) => {
      const next = { ...d, ...p }
      profileDrafts.set(draftKey, { draft: next, base: baseDraft.current, fields: [...dirtyFields.current] })
      return next
    })
    setDirty(true); setNotice(''); setError('')
  }
  const replaceAvatarUrl = (url: string | null, avatar?: string): void => {
    useApp.setState((a) => {
      const previous = a.agentAvatars[agent.slug]
      if (previous && previous !== url) { try { URL.revokeObjectURL(previous) } catch { /* ignore */ } }
      const agentAvatars = { ...a.agentAvatars }
      if (url) agentAvatars[agent.slug] = url
      else delete agentAvatars[agent.slug]
      return {
        agentAvatars,
        agentDefs: a.agentDefs.map((v) => v.slug === agent.slug ? { ...v, avatar } : v),
      }
    })
    setDraft((d) => ({ ...d, avatar }))
  }
  const pickAvatar = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > 1_048_576) { setError(t('agentProfile.avatarTooLarge')); return }
    setAvatarBusy(true); setError(''); setNotice('')
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error(t('agentProfile.avatarReadFailed')))
        reader.readAsDataURL(file)
      })
      if (creating) { setPendingAvatar({ dataUrl, type: file.type }); return } // 草稿态只暂存预览,创建成功后再上传
      const uploaded = await uploadAgentAvatar(homeTarget(), agent.slug, dataUrl, file.type)
      replaceAvatarUrl(await fetchAgentAvatar(homeTarget(), agent.slug), uploaded.avatar)
      window.dispatchEvent(new Event('forsion:agents-changed')); window.tangu?.requestMainAction?.('agents-changed') // 同 save():别的窗口(主窗资料卡)重拉头像
      setNotice(t('agentProfile.avatarSaved'))
    } catch (e: any) { setError(String(e.message || e)) } finally { setAvatarBusy(false) }
  }
  const removeAvatar = async (): Promise<void> => {
    if (avatarBusy || !s.avatar) return
    setAvatarBusy(true); setError(''); setNotice('')
    try {
      await deleteAgentAvatar(homeTarget(), agent.slug)
      replaceAvatarUrl(null, undefined)
      window.dispatchEvent(new Event('forsion:agents-changed')); window.tangu?.requestMainAction?.('agents-changed')
      setNotice(t('agentProfile.avatarRemoved'))
    } catch (e: any) { setError(String(e.message || e)) } finally { setAvatarBusy(false) }
  }
  // 文件夹名 = slug = 主键。改名走引擎的 renameAgent(搬目录 + 改会话 / 消息 / 团队 / 自动化 / 通道里的引用);
  // 这里只把本地 store 里已加载的会话配置一并改掉,免得头像 / 昵称在重拉会话前按「已删 agent」渲染。
  // 详情栏(compact)不开放:那里连「在 Agents 中打开」都要一跳,改主键这种事放在全页。
  // 发消息 = 打开和它的私聊(私聊统一入口 openSolo);停用的、委托管理员看的不出
  const canMessage = !creating && !agent.disabled && !delegated && !agent.standInOf
  const canRename = !compact && !nav.inPanel && !dirty && !!agent.libraryDir && !isStockAgent(agent.slug) && !delegated // 改名路由在委托管理员的白名单外;资料浮动面板里不开:改名要连带改主窗 store 里的会话配置,卫星窗改不到
  const rename = async () => {
    const old = agent.slug
    const next = slugDraft.trim()
    if (busy || next === old) return
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(next)) { setError(t('agentProfile.renameInvalid')); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const { agent: renamed, warnings } = await renameAgentDef(homeTarget(), old, next)
      const fix = <C extends AgentConfig | null | undefined>(c: C): C => {
        if (!c) return c
        const out = { ...c }
        if (out.agentSlug === old) out.agentSlug = next
        if (out.soloAgentSlug === old) out.soloAgentSlug = next
        if (out.groupAgents?.includes(old)) out.groupAgents = out.groupAgents.map((x) => (x === old ? next : x))
        return out
      }
      useApp.setState((a) => {
        const agentAvatars = { ...a.agentAvatars }
        if (agentAvatars[old]) { agentAvatars[next] = agentAvatars[old]; delete agentAvatars[old] }
        return {
          agentAvatars,
          agentDefs: a.agentDefs.map((v) => (v.slug === old ? renamed : v)),
          defaultAgentSlug: a.defaultAgentSlug === old ? next : a.defaultAgentSlug,
          newChatCfg: fix(a.newChatCfg),
          configBySession: Object.fromEntries(Object.entries(a.configBySession).map(([k, v]) => [k, fix(v)])),
          sessions: a.sessions.map((x) => ({ ...x, agent_config: fix(x.agent_config) })),
          archivedSessions: a.archivedSessions.map((x) => ({ ...x, agent_config: fix(x.agent_config) })),
        }
      })
      for (const surface of ['space', 'details', `peek:${profileConnectionScope(useApp.getState().cfg)}`, ...(draftLeaf ? [`tab:${draftLeaf}:${inlineDraftScope}`] : [])]) {
        const oldKey = `${surface}:${old}`, nextKey = `${surface}:${next}`
        const otherDraft = profileDrafts.get(oldKey)
        if (otherDraft) {
          profileDrafts.set(nextKey, { ...otherDraft, draft: { ...otherDraft.draft, slug: next }, base: { ...otherDraft.base, slug: next } })
          profileDrafts.delete(oldKey)
        }
      }
      moveAgentSkillsDraft(old, next)
      window.dispatchEvent(new Event('forsion:agents-changed'))
      window.tangu?.requestMainAction?.('agents-changed')
      useApp.getState().toast(warnings.length ? t('agentProfile.renameWarnings', { slug: next, detail: warnings.join('; ') }) : t('agentProfile.renamed', { slug: next }), warnings.length > 0)
      if (nav.retarget) nav.retarget(next) // 资料浮动面板:面板换成新名字,不动主窗
      else openAgentProfile(next) // 视图按 agentSlug 参数选人,不换参数会退回名册第一个
    } catch (e: any) {
      if (!alive.current) return
      const known: Record<string, string> = { builtin: 'agentProfile.folderFixed', exists: 'agentProfile.renameExists', cloud_synced: 'agentProfile.renameCloudSynced', plugin_seeded: 'agentProfile.renamePluginSeeded', busy: 'agentProfile.renameBusy', invalid_slug: 'agentProfile.renameInvalid', has_stand_ins: 'agentProfile.renameHasStandIns', stand_in: 'agentProfile.renameStandIn' }
      setError(known[e?.code] ? t(known[e.code]) : String(e?.message || e))
      setSlugDraft(old)
    } finally { if (alive.current) setBusy(false) }
  }
  // 头部 C:大字是现在显示的名字,下面一行小字是另一种语言的。哪一格是大字按存着的定:边打字边换格会把光标打断
  const enFirst = draft.namePref === 'en' || (draft.namePref !== 'zh' && locale === 'en')
  const mainKey: NameKey = enFirst ? (agent.nameEn || !agent.nameZh ? 'nameEn' : 'nameZh') : (agent.nameZh || !agent.nameEn ? 'nameZh' : 'nameEn')
  const altKey: NameKey = mainKey === 'nameEn' ? 'nameZh' : 'nameEn'
  const nameOk = [draft.nameZh ?? draft.name, draft.nameEn].some((n) => n?.trim())
  const enHan = hasHan(draft.nameEn || '')
  const automatic = creating && !draft.nameZh?.trim() && !draft.nameEn?.trim()
  // 有效 ID:手填 / 跟英文名推的;两个名字都空才用随机名的。只填了中文名、ID 又空着 → 不能建(引擎同样要显式 ID,不拿随机 ID 顶)
  const effectiveSlug = slugDraft || (automatic ? suggestion.slug : '')
  const slugError = !creating || !slugDraft ? '' : !SLUG_RE.test(slugDraft) ? 'agentProfile.folderInvalid' : (roster || []).some((a) => a.slug === slugDraft) ? 'agentProfile.renameExists' : ''
  const canCreate = creating && !busy && !avatarBusy && !enHan && !slugError && !!effectiveSlug && !!draft.systemPrompt?.trim()
  const patchName = (key: NameKey, value: string): void => {
    patch({ [key]: value })
    if (creating && key === 'nameEn' && !slugTouched) setSlugDraft(slugOf(value))
  }
  const save = async () => {
    if (busy || builtinBusy || !nameOk || enHan) return // 「换成新默认」在途时不保存:两边各写一份指令,后到的会悄悄盖掉先到的
    if (!inlineScopeCurrent()) return
    const savingDraft = profileDrafts.get(draftKey)
    setBusy(true); setError('')
    try {
      const latest = (await listAgents(homeTarget())).find((item) => item.slug === agent.slug)
      if (!latest || !inlineScopeCurrent()) throw new Error(t('agentProfile.saveConflict'))
      const conflicts = [...dirtyFields.current].filter((key) => JSON.stringify(latest[key]) !== JSON.stringify(baseDraft.current[key]) && JSON.stringify(latest[key]) !== JSON.stringify(draft[key]))
      if (conflicts.length) throw new Error(t('agentProfile.saveConflict'))
      const changes: Record<string, unknown> = {}
      for (const key of dirtyFields.current) changes[key] = draft[key]
      if (!fixed && ('nameZh' in changes || 'nameEn' in changes || 'namePref' in changes)) changes.name = agentName(draft) // 留给老版本读的显示名
      if ('enabledSkillIds' in changes && changes.enabledSkillIds === undefined) changes.enabledSkillIds = null
      if ('enabledMcpServers' in changes && changes.enabledMcpServers === undefined) changes.enabledMcpServers = null
      if ('toolsMode' in changes && changes.toolsMode === undefined) changes.toolsMode = null
      if ('toolsList' in changes && !draft.toolsMode) changes.toolsList = null
      const updated = await saveAgentDef(homeTarget(), changes, agent.slug)
      const cleared = inlineDraftScope === undefined || clearSavedProfileDraft(draftKey, savingDraft)
      if (inlineDraftScope === undefined) profileDrafts.delete(draftKey)
      if (!inlineScopeCurrent()) return
      useApp.setState((a) => ({ agentDefs: a.agentDefs.map((v) => v.slug === agent.slug ? updated : v) }))
      window.dispatchEvent(new Event('forsion:agents-changed'))
      window.tangu?.requestMainAction?.('agents-changed')
      if (cleared) {
        dirtyFields.current.clear(); baseDraft.current = updated
        if (alive.current) { setDraft(updated); setDirty(false); setNotice(t('agentProfile.saved')) }
      }
    } catch (e: any) { if (alive.current) setError(String(e.message || e)) } finally { if (alive.current) setBusy(false) }
  }
  // 创建:一次 POST 带上名字 / ID / 简介 / 指令 / 人格 / 运行设置 / 技能名单;之后补写按 Agent 停用的技能、上传暂存的头像。
  // 建成之后哪一步失败都照样跳到它的资料页,toast 说哪一项没存上(这一页随即卸载,本地错误会丢);POST 本身失败(409 撞名 / 400)留在页内。
  const createNew = async () => {
    if (!create || !canCreate || submitting.current) return
    if (createdSlug.current) { create.onDone(createdSlug.current); return }
    submitting.current = true // 同步上锁:连点 / Cmd+S 连按在 busy 生效前也只发一次
    const nameZh = automatic ? suggestion.nameZh : (draft.nameZh || '').trim()
    const nameEn = automatic ? suggestion.nameEn : (draft.nameEn || '').trim()
    setBusy(true); setError(''); setNotice('')
    // 带着导入的:先确认那份单还在引擎里(重启过就没了),没了就留在页内,别先建出一个缺技能的 Agent
    const imported = pendingImport
    if (imported) {
      try { await holdImport(homeTarget(), imported.fill.plan.id) }
      catch (e: any) { submitting.current = false; if (alive.current) { setError(e?.code === 'IMPORT_PLAN_GONE' ? t('aiImport.agent.gone') : String(e?.message || e)); setBusy(false) } return }
    }
    let created: NormalAgentDef
    try {
      created = await saveAgentDef(homeTarget(), {
        slug: effectiveSlug, name: agentName({ name: '', nameZh, nameEn }), nameZh, nameEn, description: (draft.description || '').trim(),
        systemPrompt: (draft.systemPrompt || '').trim(), soul: draft.soul || '',
        ...(draft.model ? { model: draft.model } : {}), ...(draft.thinkingLevel ? { thinkingLevel: draft.thinkingLevel } : {}),
        ...(draft.approvalMode ? { approvalMode: draft.approvalMode } : {}), ...(draft.enabledSkillIds ? { enabledSkillIds: draft.enabledSkillIds } : {}),
      })
    } catch (e: any) { submitting.current = false; if (alive.current) { setError(String(e?.message || e)); setBusy(false) } return }
    if (!created?.slug) { submitting.current = false; if (alive.current) { setError(t('agentProfile.saveConflict')); setBusy(false) } return } // 没有 slug 不补写:空 agentSlug 的停用会落成全局停用
    createdSlug.current = created.slug
    track('agent.create') // 成就 / 使用指南「创建你的 Agent」
    useApp.setState((a) => ({ agentDefs: a.agentDefs.some((v) => v.slug === created.slug) ? a.agentDefs : [...a.agentDefs, created] }))
    const missed: string[] = []
    let skillsMissed = false
    for (const key of pendingSkillsOff) { // 逐项试,一项失败不跳过其余
      try { await setSkillCatalogEntryDisabled(homeTarget(), key, true, created.slug) } catch { skillsMissed = true }
    }
    if (skillsMissed) missed.push(t('agentProfile.createMissed.skills'))
    if (pendingSkillsOff.length) { window.dispatchEvent(new Event('forsion:skills-changed')); window.tangu?.requestMainAction?.('skills-changed') }
    // 导入:建好 Agent 之后才写 —— 技能(同名存成 <名>-<来源>)→(勾了的话)关于你的记忆;都记在导入的账上,能整次撤销
    if (imported) {
      const f = imported.fill
      let ledger: ImportLedger | null = null
      try {
        const items = f.plan.items.filter((i) => f.picked.includes(i.id) && !i.locked).map((i) => (f.edits[i.id]?.trim() && f.edits[i.id] !== i.text ? { id: i.id, text: f.edits[i.id] } : { id: i.id }))
        ledger = (await applyImport(homeTarget(), { planId: f.plan.id, items, skills: f.skills.map((x) => x.key), agent: created.slug, memory: f.memory })).ledger
      } catch (e: any) {
        missed.push(t('aiImport.agent.missed'))
        // 中途断了:引擎把已经写了几笔的那份账号带回来(info),完成条照样给「撤销这次导入」
        if (typeof e?.info === 'string') { try { const last = (await scanImport(homeTarget())).last; if (last?.id === e.info) ledger = last } catch { /* 读不到就只报没写全 */ } }
      }
      if (ledger) {
        noteAgentImport(created.slug, ledger)
        const ids = importedSkillIds(ledger)
        // 自选名单里勾上实际落地的技能(「自动」本来就带新技能);名单按刚建好的那份为准
        if (ids.length && Array.isArray(created.enabledSkillIds)) {
          try {
            const updated = await saveAgentDef(homeTarget(), { enabledSkillIds: [...new Set([...created.enabledSkillIds, ...ids])] }, created.slug)
            useApp.setState((a) => ({ agentDefs: a.agentDefs.map((v) => v.slug === created.slug ? updated : v) }))
          } catch { missed.push(t('aiImport.agent.missedTick')) }
        }
      }
      importDrafts.delete(draftKey)
    }
    if (pendingAvatar) {
      try {
        const uploaded = await uploadAgentAvatar(homeTarget(), created.slug, pendingAvatar.dataUrl, pendingAvatar.type)
        const url = await fetchAgentAvatar(homeTarget(), created.slug)
        useApp.setState((a) => ({ agentAvatars: url ? { ...a.agentAvatars, [created.slug]: url } : a.agentAvatars, agentDefs: a.agentDefs.map((v) => v.slug === created.slug ? { ...v, avatar: uploaded.avatar } : v) }))
      } catch { missed.push(t('agentProfile.createMissed.avatar')) }
    }
    useApp.getState().refreshAgents()
    window.dispatchEvent(new Event('forsion:agents-changed'))
    window.tangu?.requestMainAction?.('agents-changed')
    profileDrafts.delete(draftKey); dirtyFields.current.clear()
    if (missed.length) useApp.getState().toast(t('agentProfile.createMissed', { items: missed.join(' · ') }), true)
    create.onDone(created.slug)
  }
  // 放弃草稿 = 什么都没写;填进来的那份单在引擎里释放
  const discardCreate = () => {
    if (pendingImport) void releaseImport(homeTarget(), pendingImport.fill.plan.id).catch(() => {})
    importDrafts.delete(draftKey)
    profileDrafts.delete(draftKey); dirtyFields.current.clear(); create?.onCancel()
  }
  // 「填进这一页」:勾上的指令 / 人格接在两个框末尾(框里有字就空一行,不覆盖;已有的同一句不重复);再填一次时上次接的那块原样还在就换掉
  const fillImport = (fill: AgentImportFill) => {
    const prev = pendingImport
    if (prev && prev.fill.plan.id !== fill.plan.id) void releaseImport(homeTarget(), prev.fill.plan.id).catch(() => {})
    const append = (field: 'systemPrompt' | 'soul', lines: string[]): { text: string; block: string } => {
      let base = draft[field] || ''
      const old = prev?.inserted[field] || ''
      if (old && base.endsWith(old)) base = base.slice(0, -old.length)
      const have = new Set(base.split('\n').map(normLine).filter(Boolean))
      const add = lines.filter((line) => { const k = normLine(line); if (!k || have.has(k)) return false; have.add(k); return true })
      if (!add.length) return { text: base, block: '' }
      if (base.trim()) base = base.replace(/\s+$/, '')
      const block = `${base ? '\n\n' : ''}${add.join('\n')}`
      return { text: base + block, block }
    }
    const ins = append('systemPrompt', fill.instructions), soul = append('soul', fill.persona)
    const changes: Partial<NormalAgentDef> = {}
    if (ins.text !== (draft.systemPrompt || '')) changes.systemPrompt = ins.text
    if (soul.text !== (draft.soul || '')) changes.soul = soul.text
    if (Object.keys(changes).length) patch(changes)
    const any = fill.instructions.length + fill.persona.length + fill.skills.length + fill.memoryItems > 0
    if (!any) { void releaseImport(homeTarget(), fill.plan.id).catch(() => {}); setPendingImport(null); return }
    setPendingImport({ fill, inserted: { systemPrompt: ins.block, soul: soul.block } })
  }
  // 撤销导入后:撤掉的技能(之后改过、留下的不算)从这个 Agent 的自选名单里拿掉;「自动」不用动
  const dropUndoneSkills = async (l: ImportLedger) => {
    const gone = new Set(importedSkillIds(l))
    const latest = useApp.getState().agentDefs.find((v) => v.slug === agent.slug)
    if (!gone.size || !Array.isArray(latest?.enabledSkillIds) || !latest.enabledSkillIds.some((x) => gone.has(x))) return
    try {
      const updated = await saveAgentDef(homeTarget(), { enabledSkillIds: latest.enabledSkillIds.filter((x) => !gone.has(x)) }, agent.slug)
      useApp.setState((a) => ({ agentDefs: a.agentDefs.map((v) => v.slug === agent.slug ? updated : v) }))
    } catch (e: any) { if (alive.current) setError(String(e?.message || e)) }
  }
  const toolLabel = useToolLabel()
  const importCount = pendingImport ? (pendingImport.fill.instructions.length + pendingImport.fill.persona.length + pendingImport.fill.skills.length || pendingImport.fill.memoryItems) : 0
  // 技能页签里的「待导入并勾选」:勾掉 = 这一项不导了
  const dropImportSkill = (key: string) => {
    if (!pendingImport) return
    const fill = { ...pendingImport.fill, skills: pendingImport.fill.skills.filter((x) => x.key !== key), picked: pendingImport.fill.picked.filter((x) => x !== key) }
    if (fill.instructions.length + fill.persona.length + fill.skills.length + fill.memoryItems === 0) { void releaseImport(homeTarget(), fill.plan.id).catch(() => {}); setPendingImport(null) }
    else setPendingImport({ ...pendingImport, fill })
  }
  // 「从…开始」:从零开始 / 复制已有 Agent…(带上它的指令和人格)。第 2 包的「从其他 AI 导入…」加在这个数组末尾(只在桌面本地引擎出现)
  const copiedName = startFrom ? agentName((roster || []).find((a) => a.slug === startFrom) || { name: startFrom }) : ''
  const startItems: CapabilityMenuItem[] = [
    { id: 'scratch', label: t('agentProfile.startBlank'), selected: !startFrom, onSelect: () => { if (startFrom) { patch({ systemPrompt: '', soul: '' }); setStartFrom('') } } },
    { id: 'copy', label: t('agentProfile.startCopy'), hint: startFrom ? t('agentProfile.startCopiedFrom', { name: copiedName }) : undefined, selected: !!startFrom, onSelect: () => setPickCopy(true) },
    ...(importOk ? [{ id: 'import', label: t('aiImport.agent.start'), hint: t('aiImport.agent.startHint'), selected: false, onSelect: () => setImportOpen(true) }] : []),
  ]
  // 已填了指令或人格再选「复制」:先问一句再覆盖;两个框都空就直接填
  const applyCopy = (a: Pick<NormalAgentDef, 'slug' | 'systemPrompt' | 'soul'>) => { patch({ systemPrompt: a.systemPrompt || '', soul: a.soul || '' }); setStartFrom(a.slug) }
  const copyItems: CapabilityMenuItem[] =(roster || []).filter((a) => !a.standInOf).map((a) => ({ id: a.slug, label: agentName(a), hint: agentDescription(a, t) || undefined, selected: startFrom === a.slug,
    onSelect: () => { if (draft.systemPrompt?.trim() || draft.soul?.trim()) setCopyAsk(a); else applyCopy(a) } }))
  const equipment = (kind: 'skills' | 'mcp') => {
    const key = kind === 'skills' ? 'enabledSkillIds' : 'enabledMcpServers'
    const selected = draft[key]
    type Entry = { id: string; name: string; description: string; origin: 'agent' | null; builtin: boolean; shared: boolean }
    const entries: Entry[] = kind === 'skills' ? skills.map((x) => ({ id: x.id, name: x.name, description: x.description, origin: x.origin ?? null, builtin: !!x.builtin, shared: !!x.shared }))
      : mcp.map((x) => ({ id: x.server, name: x.server, description: `${x.status} · ${x.tools.length}`, origin: null, builtin: false, shared: false }))
    for (const item of selected || []) if (!entries.some((e) => e.id === item)) entries.push({ id: item, name: item, description: t('agentProfile.unavailable'), origin: null, builtin: false, shared: false })
    const q = query.trim().toLowerCase()
    const on = (e: Entry): boolean => !selected || selected.includes(e.id)
    const filtered = entries.filter((e) => (!enabledOnly || on(e)) && `${e.name} ${e.description}`.toLowerCase().includes(q))
    // 内置技能占了列表的大头(随包十来个,描述又长):收进一个默认合上的组,自建 / 自己装的排在上面。
    // 搜索或「仅看已启用」时自动展开 —— 过滤后的命中不许藏在合着的组里。只有内置技能的 Agent 也保持合上:一行「内置技能 · 已启用 14 / 14」就是整洁态。
    const own = filtered.filter((e) => !e.builtin)
    const stock = filtered.filter((e) => e.builtin)
    const row = (entry: Entry) => <EquipmentRow key={entry.id} name={entry.name} description={entry.description} checked={on(entry)} tinted
      chip={entry.origin === 'agent' ? t('settings.agents.selfAuthored') : entry.shared ? t('settings.agents.sharedSkill') : undefined}
      onChange={(checked) => { const ids = selected || entries.map((x) => x.id); patch({ [key]: checked ? [...new Set([...ids, entry.id])] : ids.filter((x) => x !== entry.id) }) }} />
    // 与技能标签同一颗「自动 ⌄」+ 同一行说明(5.16);空列表不给批量按钮。关闭 = 空名单。
    const mode = !selected ? 'auto' : selected.length ? 'selected' : 'off'
    return <>
      <div className="profile-list-toolbar">
        <div className="profile-list-controls">
          <label className="profile-search"><Search size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('agentProfile.searchEquipment')} aria-label={t('agentProfile.searchEquipment')} /></label>
          {/* 没加载完 / 加载失败时 entries 是空的:这时选「自选」会把名单落成空 = 关闭,所以和原来的下拉一样先禁用。 */}
          <CapabilityMenu label={t('agentProfile.mcpPolicy')} selection disabled={loading || !!loadError} items={([
            ['auto', 'agentProfile.skillAuto'], ['selected', 'agentProfile.skillSelected'], ['off', 'agentProfile.skillOff'],
          ] as const).map(([id, k]) => ({ id, label: t(k), selected: mode === id, onSelect: () => patch({ [key]: id === 'auto' ? undefined : id === 'off' ? [] : entries.map((x) => x.id) }) }))}>
            <span>{t(mode === 'auto' ? 'agentProfile.skillAuto' : mode === 'selected' ? 'agentProfile.skillSelected' : 'agentProfile.skillOff')}</span><ChevronDown size={13} />
          </CapabilityMenu>
        </div>
        <p className="agent-skills-policy-hint">{t(`agentProfile.mcpPolicy.${mode}`)}</p>
        {entries.length > 0 && <div className="profile-list-summary">
          <span>{selected ? t('agentProfile.selectedCount', { count: selected.length, total: entries.length }) : null}</span>
          <span className="profile-list-actions">
            {selected && <button className="profile-text-action" aria-pressed={enabledOnly} onClick={() => setEnabledOnly(!enabledOnly)}>{t('agentProfile.enabledOnly')}</button>}
            <button className="profile-text-action" disabled={loading || !!loadError} onClick={() => patch({ [key]: entries.map((x) => x.id) })}>{t('agentProfile.selectAll')}</button>
            <button className="profile-text-action" disabled={loading || !!loadError} onClick={() => patch({ [key]: [] })}>{t('agentProfile.clearAll')}</button>
          </span>
        </div>}
      </div>
      {loading && <p className="agent-profile-muted" role="status"><Loader2 size={14} className="spin" /> {t('agentProfile.loading')}</p>}
      {loadError && <div className="agent-profile-error" role="alert">{loadError}<button onClick={() => setRetry((v) => v + 1)}>{t('agentProfile.retry')}</button></div>}
      {own.length > 0 && <div className="agent-equipment-list">{own.map(row)}</div>}
      {stock.length > 0 && <details className="equipment-group" data-equipment-group="builtin" open={!!q || enabledOnly || undefined}>
        <summary><span>{t('agentProfile.builtinSkills')}</span><small>{t('agentProfile.selectedCount', { count: stock.filter(on).length, total: stock.length })}</small></summary>
        <div className="agent-equipment-list">{stock.map(row)}</div>
      </details>}
      {!loading && !loadError && !filtered.length && <p className="agent-profile-muted">{t(entries.length ? 'agentProfile.noResults' : 'agentProfile.noMcp')}</p>}
      <button className="agent-profile-link" onClick={() => useApp.getState().openSettings(kind === 'skills' ? 'skills' : 'mcp')}>{t(kind === 'skills' ? 'agentProfile.manageSkills' : 'agentProfile.manageMcp')}<ExternalLink size={13} /></button>
    </>
  }
  // Harness 卡(11-14,第二轮 C2-1):底层只有「运行在」一行;运行时 / 更新通道 / DSH 插件三行归融合插件(11-15 起经
  // ctx.registerEngineHarness 由插件给数据、EngineHarnessRows 画),插件没装就没有。
  const engineName = (id: string): string => s.engines.find((e) => e.id === id)?.name || agentEngineLabel(id)
  const engineOptions = [{ value: '', label: 'Tangu' }, ...[...new Set([...engineChoices, ...(draftEngine ? [draftEngine] : [])])].map((id) => ({ value: id, label: engineName(id) }))]
  const harnessGroup = showHarness ? <ProfileGroup title={t('agentEngine.harness')} hint={t('agentEngine.harnessHint', { name: agentEngineLabel(draftEngine || savedEngine || engineChoices[0] || 'dsh') })}>
    {/* 手机 / 网页 / 委托管理员:引擎不收远端改这一项(它决定之后每一轮交给哪个本机程序),这里只读 */}
    <ProfileSelectField field="engine" label={t('agentEngine.runsOn')} value={draftEngine} options={engineOptions} disabled={delegated || (!!savedEngine && engineHere === 'elsewhere')} onChange={(engine) => patch({ engine })} />
    {/* 运行时 / 更新通道 / DSH 插件 / 打开工作台:跑这个引擎的插件给(ctx.registerEngineHarness),没装就没有。只在存下的引擎上画 */}
    {savedEngine && savedEngine === draftEngine && engineHere === 'ready' && !delegated && <EngineHarnessRows engineId={savedEngine} agentSlug={agent.slug} />}
    {draftEngine && engineHere === 'not-installed' && <p className="agent-profile-muted" data-engine-missing>{t('agentEngine.notInstalledHint', { name: agentEngineLabel(draftEngine) })}</p>}
    {draftEngine && engineHere === 'not-installed' && !delegated && <button type="button" className="agent-profile-link" data-act="engine-install" onClick={() => useApp.getState().openSettings('agents/ag-clis')}>{t('agentEngine.howToInstall')}<ExternalLink size={13} /></button>}
    {draftEngine && engineHere === 'elsewhere' && <p className="agent-profile-muted" data-engine-elsewhere>{t('agentEngine.elsewhereHint', { name: agentEngineLabel(draftEngine) })}</p>}
    {draftEngine && engineHere === 'unsupported' && <p className="agent-profile-muted">{t('agentEngine.unsupportedHint', { name: draftEngine })}</p>}
    {draftEngine && <p className="agent-profile-muted" data-engine-handoff>{t('agentEngine.handoff', { name: agentEngineLabel(draftEngine) })}</p>}
    {draftEngine && <p className="agent-profile-muted" data-engine-handoff-limits>{t('agentEngine.handoffLimits', { name: agentEngineLabel(draftEngine) })}</p>}
  </ProfileGroup> : null
  // 跑在外部引擎上时:模型一格列引擎自己的模型(存进 engineModel,不动 Tangu 的 model,换回来还在);思考档引擎这边只读不改,先不出。
  const engineModels = draftEngine ? (s.engineCaps[draftEngine]?.models ?? []) : []
  const engineModelOptions = [{ value: '', label: t('agentEngine.engineDefault', { name: agentEngineLabel(draftEngine) }) },
    ...engineModels.map((m) => ({ value: m.id, label: m.name })),
    ...(draft.engineModel && !engineModels.some((m) => m.id === draft.engineModel) ? [{ value: draft.engineModel, label: draft.engineModel }] : [])]
  const modelField = draftEngine
    ? <><ProfileSelectField field="engineModel" label={t('agentProfile.model')} value={draft.engineModel || ''} options={engineModelOptions} disabled={delegated} onChange={(engineModel) => patch({ engineModel })} />
      <p className="agent-profile-muted">{t('agentEngine.modelHint', { name: agentEngineLabel(draftEngine) })}</p></>
    : <ProfileModelField field="model" models={s.models || []} value={draft.model || ''} label={t(museHere ? 'agentProfile.chatModel' : 'agentProfile.model')} followModelId={delegated ? undefined : followModel} onChange={(model) => patch({ model })} />
  /* 委托管理员:只列不超过那台设备远程上限的三档,不给「跟随会话」(远端写空值会被钳成上限本身);存值为空时显示成上限那档(不写回);存着「自定义」时只读。 */
  const approvalField = delegated ? (() => { const f = delegatedApprovalField(draft.approvalMode, approvalCap, approvalOptions(t)); return <ProfileSelectField field="approval" label={t('agentProfile.approval')} value={f.value} disabled={f.disabled} options={f.options} onChange={(v) => patch({ approvalMode: v as NormalAgentDef['approvalMode'] })} /> })()
    : <ProfileSelectField field="approval" label={t('agentProfile.approval')} value={draft.approvalMode || ''} options={approvalOptions(t)} onChange={(v) => patch({ approvalMode: v as NormalAgentDef['approvalMode'] })} />
  const runSettings = <>
    {modelField}
    {museHere && <p className="agent-profile-muted">{t('agentProfile.chatModelHint')}</p>}
    {/* 三个同级下拉一种控件(10-25 第四轮 4.3):模型那颗触发器 + 就地展开;审批档的名字与输入框模式菜单同一套。 */}
    {!draftEngine && <ProfileSelectField field="thinking" label={t('agentProfile.thinking')} value={draft.thinkingLevel || ''} options={thinkingOptions(t)} onChange={(v) => patch({ thinkingLevel: v as NormalAgentDef['thinkingLevel'] })} />}
    {approvalField}
    {delegated && <p className="agent-profile-muted" data-approval-cap={approvalCap || ''}>{t('delegatedAdmin.approvalCapHint', { mode: t(MODE_KEY[approvalCap || 'readonly']) })}</p>}
    {/* Muse 有两个档:这里的只管和它聊天时;后台周期按「权限档」(设置 › Agent › 后台 Agent)。两处互相指路(10-13 用户反馈「放权了还要批」)。 */}
    {agent.slug === 'muse' && !delegated && <button type="button" className="agent-profile-link" data-act="muse-tier-link" onClick={() => useApp.getState().openSettings('agents/ag-special/muse')}>{t('agentProfile.museApprovalScope')}<ExternalLink size={13} /></button>}
  </>
  const instructionsGroup = <ProfileGroup title={t('agentProfile.instructions')} hint={t('agentProfile.instructionsHint')}>
      {/* key = token:换了一份提示(409 之后重读、别的窗口改过)就重挂,上一份的「替换」确认态不带过去 */}
      {builtinUpdate && <BuiltinUpdateNotice key={builtinUpdate.token} update={builtinUpdate} busy={builtinBusy || busy}
        adoptBlocked={dirty && (dirtyFields.current.has('systemPrompt') || dirtyFields.current.has('soul'))}
        onKeep={() => void resolveBuiltin('keep')} onAdopt={() => void resolveBuiltin('adopt')} />}
      {fixed && <p className="agent-profile-muted">{t('agentProfile.stock')} {nav.can() && <button type="button" className="agent-profile-link" onClick={() => nav.go(() => openAgentCreation(agent.slug))}>{t('agentProfile.copyIdentity')}</button>}</p>}
      <ProfileTextEditor readOnly={fixed} label={t('agentProfile.prompt')} required={creating} placeholder={creating ? t('agentProfile.createInstructionsPlaceholder') : undefined} value={draft.systemPrompt || ''} onChange={(systemPrompt) => patch({ systemPrompt })} />
      <ProfileTextEditor readOnly={fixed} label={t('agentProfile.soul')} placeholder={creating ? t('agentProfile.soulPlaceholder') : undefined} value={draft.soul || ''} onChange={(soul) => patch({ soul })} />
    </ProfileGroup>
  const permissionsGroup = <details className="profile-disclosure"><summary>{t('agentProfile.permissions')}</summary><div className="agent-config-fields">
      <label className="agent-field">{t('agentProfile.tools')}<select aria-label={t('agentProfile.tools')} value={draft.toolsMode || ''} onChange={(e) => patch({ toolsMode: e.target.value as NormalAgentDef['toolsMode'] || undefined, toolsList: [] })}><option value="">{t('agentProfile.all')}</option><option value="deny">{t('agentProfile.denyTools')}</option><option value="allow">{t('agentProfile.allowTools')}</option></select></label>
      {loadError && <p className="agent-profile-error">{loadError}<button onClick={() => setRetry((v) => v + 1)}>{t('agentProfile.retry')}</button></p>}
      {draft.toolsMode && <div className="agent-equipment-list">{builtins.map((tool) => <EquipmentRow key={tool.name} name={tool.name} description={tool.description} checked={(draft.toolsList || []).includes(tool.name)}
        onChange={(checked) => patch({ toolsList: checked ? [...(draft.toolsList || []), tool.name] : (draft.toolsList || []).filter((n) => n !== tool.name) })} />)}</div>}
      {/* 电脑历史 / 云同步:引擎不收远端写这两样(委托管理员),开关不出 */}
      {!delegated && <label className="agent-equipment-item" data-field="activityAccess"><input type="checkbox" checked={!!draft.activityAccess} onChange={(e) => patch({ activityAccess: e.target.checked })} />{t('agentProfile.activityAccess')}</label>}
    </div></details>
  const advancedGroup = <details className="profile-disclosure"><summary>{t('agentProfile.advanced')}</summary><div className="agent-config-fields">
      {/* 跑在外部引擎上:轮数由引擎自己管(第二轮 C2-1 方案图:置灰 + 一句说明) */}
      <label className="agent-field" data-engine-managed={draftEngine || undefined}>{t('agentProfile.maxIterations')}<span className="agent-field-inline"><input type="number" min="1" placeholder={t('agentProfile.default')} disabled={!!draftEngine} value={draftEngine ? '' : draft.maxIterations ?? ''} onChange={(e) => patch({ maxIterations: e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : null })} />{draftEngine && <small className="agent-profile-muted">{t('agentEngine.selfManaged', { name: agentEngineLabel(draftEngine) })}</small>}</span></label>
      {/* Agents 同步先封住(2026-11-27):锁住写「暂不同步」,不进脏字段、保存不带 cloudSync */}
      {!!window.tangu?.authStatus && !delegated && (AGENT_SYNC_SEALED
        ? <div className="agent-equipment-item is-sealed" data-field="cloudSync" data-sealed="">{t('agentProfile.cloudSync')}<small className="agent-profile-muted">{t('sync.sealed')}</small></div>
        : <label className="agent-equipment-item" data-field="cloudSync"><input type="checkbox" checked={!!draft.cloudSync} onChange={(e) => patch({ cloudSync: e.target.checked })} />{t('agentProfile.cloudSync')}</label>)}
    </div></details>
  // 分身在聊天通道里替它回话,通道消息算远程发起、不交给外部引擎:跑在别处的 Agent 先不显示(第二轮表)
  const standInHere = !!agent.libraryDir && !agent.standInOf && agent.slug !== 'muse' && !delegated && !savedEngine
  const has = (tab: Section): boolean => sections.some((x) => x.id === tab)
  const policyValue = (ids: string[] | undefined | null, count: 'agentProfile.overview.enabledCount' | 'agentProfile.overview.count'): string =>
    !ids ? t('agentProfile.skillAuto') : ids.length ? t(count, { count: ids.length }) : t('agentProfile.skillOff')
  // 点行跳页签:焦点跟到目标页签上(行按钮随正文换掉);分身那行等配置页挂好再滚到分组
  const jump = (tab: Section, anchor?: string) => {
    navigate(tab)
    let tries = 0
    const settle = () => {
      const target = anchor ? scrollRef.current?.querySelector(anchor) : null
      if (anchor && !target && ++tries < 20) { window.requestAnimationFrame(settle); return }
      target?.scrollIntoView({ block: 'start' })
      document.getElementById(`${id}-${tab}`)?.focus({ preventScroll: true })
    }
    window.requestAnimationFrame(settle)
  }
  const row = (tab: Section, Icon: typeof Bot, label: string, value: React.ReactNode, anchor?: string) => <button type="button" className="profile-overview-row" data-overview-row={tab} onClick={() => jump(tab, anchor)}>
    <Icon size={15} /><span>{label}</span><small>{value}</small><ChevronRight size={14} /></button>
  // 概览(12-18):一屏行式清单。模型 / 审批模式原位改(走下面同一个草稿保存栏),其余每行带当前值、点行跳到对应页签
  const overview = <div className="profile-overview" data-profile-overview>
    <ProfileGroup title={t('agentProfile.quickSettings')}>
      <div className="profile-overview-field"><Cpu size={15} aria-hidden="true" />{museHere ? <MuseModelField bg={museBg} models={s.models || []} autoOpen={openModel} onOpen={() => setOpenModel(false)} /> : modelField}</div>
        {museHere && museBg.data?.quotaPause && <QuotaModelNote pause={museBg.data.quotaPause} models={s.models} reload={museBg.reload} />}
      <div className="profile-overview-field"><ShieldCheck size={15} aria-hidden="true" />{approvalField}</div>
    </ProfileGroup>
    {(has('skills') || has('mcp') || has('schedule')) && <ProfileGroup title={t('agentProfile.overview.capabilities')}>
      {has('skills') && row('skills', Sparkles, t('agentProfile.skills'), policyValue(draft.enabledSkillIds, 'agentProfile.overview.enabledCount'))}
      {has('mcp') && row('mcp', Plug, t('agentProfile.mcp'), policyValue(draft.enabledMcpServers, 'agentProfile.overview.count'))}
      {has('schedule') && row('schedule', CalendarClock, t('agentProfile.schedule'), <NextSchedule slug={agent.slug} cfg={s.cfg} />)}
    </ProfileGroup>}
    {(superHere || standInHere || has('growth')) && <ProfileGroup title={t('agentProfile.overview.background')}>
      {superHere && <SuperOverviewRow slug={agent.slug} onOpen={() => jump('super')} />}
      {standInHere && row('config', Users, t('agentProfile.standIn.title'), t((draft.standInOff || []).length >= 2 ? 'agentProfile.overview.off' : 'agentProfile.overview.on'), '[data-standin-section]')}
      {has('growth') && row('growth', Sprout, t('agentProfile.growth'), candidates > 0 && !savedEngine ? t('settings.agents.harnessCandidates', { count: candidates }) : t('agentProfile.overview.growthNone'))}
    </ProfileGroup>}
  </div>
  const shownName = automatic ? agentName({ name: '', nameZh: suggestion.nameZh, nameEn: suggestion.nameEn }) : agentName(draft) || agentName(agent)
  return <div className={`agent-profile${compact ? ' compact' : ''}${creating ? ' is-draft' : ''}`} data-agent-profile={creating ? undefined : agent.slug} data-agent-create={creating ? '' : undefined}
    onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); e.stopPropagation(); if (importOpen) return; if (creating) void createNew(); else if (dirty) void save() } }}>
    <header className="agent-character-hero">
      {/* 头部即「基本信息」:头像点开即换(立即保存),名称 / 简介原地编辑、走下方同一保存栏。 */}
      <div className="agent-portrait-slot">
        {fixed ? <span className="agent-portrait" title={t('agentProfile.stock')}><AgentAvatar name={agentName(agent)} url={s.avatar} fill /></span> : <label className="agent-portrait agent-portrait-edit" title={t(creating ? 'agentProfile.avatarDraftHint' : 'agentProfile.avatarHint')} aria-busy={avatarBusy || undefined}>
          <AgentAvatar name={shownName} url={creating ? pendingAvatar?.dataUrl : s.avatar} fill />
          <span className="agent-portrait-badge" aria-hidden="true">{avatarBusy ? <Loader2 size={12} className="spin" /> : <ImageUp size={12} />}</span>
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label={t('agentProfile.avatarChange')} disabled={avatarBusy || busy} onChange={(e) => void pickAvatar(e)} />
        </label>}
        {!fixed && !creating && s.avatar && <button type="button" className="agent-portrait-remove" title={t('agentProfile.avatarRemove')} aria-label={t('agentProfile.avatarRemove')} disabled={avatarBusy} onClick={() => void removeAvatar()}><X size={11} /></button>}
        {/* 草稿态:暂存的头像只在本地,清除即丢掉暂存,不发请求 */}
        {creating && pendingAvatar && <button type="button" className="agent-portrait-remove" title={t('agentProfile.avatarRemove')} aria-label={t('agentProfile.avatarRemove')} disabled={avatarBusy || busy} onClick={() => setPendingAvatar(null)}><X size={11} /></button>}
      </div>
      {/* 12-18 收紧成三行:名称 + 状态 / 文件夹名 · 另一种语言的名字 · 显示方式 / 简介。字段一个不删,仍原地编辑 */}
      <div className="agent-character-identity">
        <div className="agent-character-title">
          {creating && <FocusOnceShown target={nameInput} />}
          <input ref={nameInput} readOnly={fixed} className="agent-character-name" aria-label={t(NAME_LABEL[mainKey])} placeholder={automatic ? suggestion[mainKey] : t(NAME_LABEL[mainKey])} title={draft[mainKey] ?? agentName(agent)} value={draft[mainKey] ?? agentName(agent)} maxLength={120} disabled={busy} onChange={(e) => patchName(mainKey, e.target.value)} />
          {creating ? <button type="button" className="profile-text-action agent-name-shuffle" disabled={!automatic || busy} onClick={shuffleNames} title={t('agentProfile.shuffle')} aria-label={t('agentProfile.shuffle')}><Dices size={15} /></button>
            : s.connected && !s.running && museBg.data?.enabled && museBg.data.quotaPause ? <span className="agent-state failing" data-quota-pause="" title={museBg.data.failure?.error}><i />{pauseLine(museBg.data.quotaPause, t)}</span>
            : s.connected && !s.running && museBg.data?.enabled && museBg.data.failure ? <span className="agent-state failing" title={museBg.data.failure.error}><i />{failureText(t, museBg.data.failure)}</span>
            : <span className={`agent-state${s.running ? ' working' : ''}`}><i />{t(!s.connected ? 'agentProfile.offline' : s.running ? 'agentProfile.working' : 'agentProfile.standby')}</span>}
        </div>
        <div className="agent-character-alt">
          {/* 草稿态:ID 留空自动生成、跟着英文名推;手改过就不再跟。不走 rename(还没有文件夹) */}
          {creating ? <input className="agent-character-id" aria-label={t('agentProfile.folderField')} title={t('agentProfile.folderFieldHint')} placeholder={automatic ? suggestion.slug : t('agentProfile.folderField')} value={slugDraft} maxLength={64} spellCheck={false} disabled={busy} aria-invalid={!!slugError || undefined}
            onChange={(e) => { setSlugDraft(e.target.value); setSlugTouched(!!e.target.value) }} />
          : <input className="agent-character-id" aria-label={t('agentProfile.folder')} title={t(canRename ? 'agentProfile.folderHint' : 'agentProfile.folderFixed')} value={slugDraft} maxLength={64} spellCheck={false} readOnly={!canRename} tabIndex={canRename ? undefined : -1} disabled={busy}
          onChange={(e) => setSlugDraft(e.target.value)} onBlur={() => void rename()}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } else if (e.key === 'Escape') { e.preventDefault(); setSlugDraft(agent.slug) } }} />}
          <span aria-hidden="true">·</span>
          <input readOnly={fixed} className="agent-character-altname" aria-label={t(NAME_LABEL[altKey])} placeholder={automatic ? suggestion[altKey] : t(NAME_LABEL[altKey])} title={t(NAME_LABEL[altKey])} value={draft[altKey] ?? ''} maxLength={120} disabled={busy} onChange={(e) => patchName(altKey, e.target.value)} />
          {!creating && <><span aria-hidden="true">·</span>
          <CapabilityMenu label={t('agentProfile.nameDisplay')} className="agent-character-pref" selection disabled={busy} items={NAME_PREFS.map(([id, key]) => ({ id, label: t(key), selected: (draft.namePref || 'auto') === id, onSelect: () => patch({ namePref: id }) }))}>
            <span>{t('agentProfile.nameDisplayValue', { value: t(NAME_PREFS.find(([id]) => id === (draft.namePref || 'auto'))![1]) })}</span><ChevronDown size={11} />
          </CapabilityMenu></>}
        </div>
        {enHan && <p className="agent-profile-error" role="alert">{t('agentProfile.nameEnHan')}</p>}
        {slugError && <p className="agent-profile-error" role="alert">{t(slugError)}</p>}
        {(portrait === null || portrait === 'builtin') && <div className="agent-profile-muted">
          {portrait === null && t('agentProfile.legacyPortrait')}{' '}
          <button type="button" className="profile-text-action" onClick={() => {
            const state = useApp.getState()
            if (portraitAccount == null || displayAccountOf(state.authInfo) !== portraitAccount || focusRef().kind !== 'home' ||
              !state.agentDefs.some(canChoosePortrait) || portraitPreference(portraitAccount) !== portrait) return
            try {
              if (portrait === null) localStorage.setItem(portraitKey(portraitAccount), 'builtin')
              else localStorage.removeItem(portraitKey(portraitAccount))
              state.refreshAgents()
              emitAgentsChange()
            } catch { state.toast(t('agentVisibility.failed'), true) }
          }}>{t(portrait === null ? 'agentProfile.usePortrait' : 'agentProfile.undoPortrait')}</button>
        </div>}
        <textarea readOnly={fixed} className="agent-character-desc" aria-label={t('agentProfile.description')} maxLength={creating ? 300 : undefined} placeholder={t('agentProfile.descriptionPlaceholder')} rows={1} value={agentDescription({ slug: agent.slug, description: draft.description }, t)} disabled={busy} onChange={(e) => patch({ description: e.target.value })} />
      </div>
      {canMessage && nav.can({ action: 'open-agent-solo', payload: agent.slug }) && <button type="button" className={compact ? 'profile-expand' : 'btn agent-message'} data-act="message" title={t('agentProfile.messageHint', { name: agentName(agent) })} aria-label={compact ? t('agentProfile.messageHint', { name: agentName(agent) }) : undefined}
        disabled={busy || slugDraft !== agent.slug} onClick={() => { if (!busy && slugDraft === agent.slug) nav.go(() => openSolo('agent', agent.slug), { action: 'open-agent-solo', payload: agent.slug }) }}><MessageSquare size={15} />{!compact && t('agentProfile.message')}</button>}
      {nav.inPanel && <button type="button" className="btn agent-peek-full" data-act="peek-open-full" disabled={busy} onClick={() => {
        if (!inlineScopeCurrent()) return
        if (isNativeAgentProfilePanel()) stashDraftHandoff(agent.slug)
        else if (inlineDraftScope !== undefined) handoffInlineProfileDraft(inlineDraftScope, agent.slug)
        nav.go(() => openAgentProfile(agent.slug), { action: 'open-agent', payload: agent.slug })
      }}><ExternalLink size={14} />{t('agentProfile.peek.openFull')}</button>}
      {creating && <span className="agent-start-menu" data-act="start-from">
        <CapabilityMenu label={t('agentProfile.startFrom')} className="btn agent-start-trigger" selection disabled={busy} items={startItems}><span>{t('agentProfile.startFrom')}</span><ChevronDown size={13} /></CapabilityMenu>
        {/* 「复制已有 Agent…」选中后在同一位置弹出选人菜单(带搜索);这颗触发器只作锚点 */}
        <span ref={pickerRef} className="agent-start-picker" aria-hidden="true"><CapabilityMenu label={t('agentProfile.startCopy')} className="btn" selection searchLabel={t('agentProfile.search')} items={copyItems}><span /></CapabilityMenu></span>
        {copyAsk && <ConfirmDialog title={t('agentProfile.copyReplaceAsk')} confirmLabel={t('agentProfile.copyReplace')} danger={false} onConfirm={() => { applyCopy(copyAsk); setCopyAsk(null) }} onClose={() => setCopyAsk(null)} />}
      </span>}
      {compact && !nav.inPanel && (<button className="profile-expand" title={t('agentProfile.full')} aria-label={t('agentProfile.full')} onClick={() => openAgentProfile(agent.slug)}><ExternalLink size={15} /></button>)}
    </header>
    <nav ref={navRef} className="agent-section-nav" aria-label={t('agentProfile.currentSection')} role="tablist" onKeyDown={(e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const index = sections.findIndex((x) => x.id === section)
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? sections.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + sections.length) % sections.length
      navigate(sections[next].id); (e.currentTarget.children[next] as HTMLElement).focus()
    }}>{sections.map(({ id: tab, icon: Icon }) => {
      // 待复盘候选角标:aria-hidden 不改标签的可访问名(台架与读屏都按「进化」找),数字进 title。
      const badge = tab === 'growth' && candidates > 0 && !savedEngine ? t('settings.agents.harnessCandidates', { count: candidates }) : ''
      return <button key={tab} data-profile-tab={tab} id={`${id}-${tab}`} type="button" role="tab" title={badge ? `${t(`agentProfile.${tab}`)} · ${badge}` : t(`agentProfile.${tab}`)} aria-selected={section === tab} aria-controls={`${id}-content`} tabIndex={section === tab ? 0 : -1} onClick={() => navigate(tab)} className={section === tab ? 'selected' : ''}><Icon size={15} /><span>{t(`agentProfile.${tab}`)}</span>{badge && <i className="profile-tab-badge" aria-hidden="true">{candidates}</i>}</button>
    })}{lockedSections.map(({ id: tab, icon: Icon }) => <button key={tab} type="button" role="tab" className="is-locked" aria-disabled="true" aria-selected={false} tabIndex={-1} title={t('agentProfile.afterCreate')}><Icon size={15} /><span>{t(`agentProfile.${tab}`)}</span></button>)}
    {lockedSections.length > 0 && <span className="agent-section-nav-note"><Lock size={12} aria-hidden="true" />{t('agentProfile.afterCreate')}</span>}</nav>
    <div ref={scrollRef} className="agent-profile-content" id={`${id}-content`} role="tabpanel" aria-labelledby={`${id}-${section}`} tabIndex={0}>
      <fieldset className="profile-edit-fields" disabled={busy}>
      {/* 只塌这一格:头部和标签条在边界外,换个标签就换回来(key = 标签,走查 5.10) */}
      <ViewErrorBoundary key={section} name={t(`agentProfile.${section}`)}>
      <div className="profile-section-enter">
      {/* 刚从创建页带着导入建好的:完成条 +「撤销这次导入」(撤销只撤技能和记忆,撤掉的技能从自选名单里拿掉) */}
      {!creating && <AgentImportDone engine={homeTarget()} slug={agent.slug} onUndone={(l) => void dropUndoneSkills(l)} />}
      {section === 'overview' && overview}
      {/* 草稿态的配置:指令与人格(工作指令必填)→ 运行设置;权限与工具、分身、高级、本会话、运行引擎都等创建后 */}
      {section === 'config' && creating && <>{instructionsGroup}<ProfileGroup title={t('agentProfile.quickSettings')}>{runSettings}</ProfileGroup></>}
      {section === 'config' && !creating && <>
        {s.session && <section className="agent-current-session"><small>{t('agentProfile.session')}</small><strong>{s.session.title}</strong>{(s.session.project_name || s.config?.cwd) && <span>{s.session.project_name || s.config?.cwd}</span>}
          {/* 跑在外部引擎上的:这场对话的模型在输入框的模型药丸里换(引擎的模型),这里的 Tangu 会话模型不起作用,不出 */}
          {!savedEngine && <><ProfileModelField models={s.models || []} value={s.session.model_id || ''} label={t('agentProfile.sessionModel')} onChange={(model) => { tanguCount('modelSwitchUser'); useApp.getState().setSessionModel(model, sessionId, false) }} />
          <small>{t('agentProfile.sessionModelHint')}</small></>}
        </section>}
        {harnessGroup}
        {/* 12-18 重排:运行设置 → 指令与人格 → 权限与工具 → 分身 → 高级 */}
        <ProfileGroup title={t('agentProfile.quickSettings')} hint={t('agentProfile.defaultsHint')}>{runSettings}</ProfileGroup>
        {instructionsGroup}
        {permissionsGroup}
        {standInHere && <AgentStandInGroup agent={agent} draft={draft} patch={patch} cfg={s.cfg} />}
        {advancedGroup}
        {s.usage && <p className="agent-profile-muted">{t('agentProfile.context')} · {s.usage.ctx.toLocaleString()} tokens</p>}
      </>}
      {section === 'skills' && <AgentSkillsPanel cfg={s.cfg} agentSlug={agent.slug} draft={creating ? { disabledKeys: pendingSkillsOff, onDisabledKeys: setPendingSkillsOff,
        imports: pendingImport?.fill.skills.map((x) => ({ key: x.key, name: x.target, description: x.description, note: t('aiImport.agent.justImported', { source: toolLabel(x.tool) }) })), onDropImport: dropImportSkill } : undefined} surface={compact ? 'details' : 'space'} selectedIds={draft.enabledSkillIds} onSelectedIds={(enabledSkillIds) => patch({ enabledSkillIds })} extendView={extendView} />}
      {section === 'mcp' && equipment('mcp')}
      {section === 'human' && <><HumanCollaborationPanel engine={homeTarget()} cfg={s.cfg} target={{ kind: 'agent', slug: agent.slug }} name={agentName(agent)} running={s.running || s.rewriteRunning} jump={humanJump} onRewrite={rewriteHuman} />
        <button type="button" className="agent-profile-link" data-act="open-me" onClick={() => nav.go(() => openHumanProfile(), { action: 'open-me' })}>{t('human.me.openFromAgent')}<ChevronRight size={13} /></button></>}
      {section === 'growth' && <>
        {/* 三层各一张分段卡:标题 + 一句话说清它是什么(记忆 = 现在成立的事,日志 = 发生过的事,进化 = 做法)。待复盘候选的角标跟着「进化」走。 */}
        {/* 进化(HARNESS 工作笔记)是 Tangu 循环里的东西:跑在外部引擎上的先不显示(第二轮表) */}
        <div className="profile-segment" role="group" aria-label={t('agentProfile.growth')}>{(savedEngine ? ['memory', 'log'] as const : ['memory', 'log', 'evolution'] as const).map((g) => { const Icon = GROWTH_ICON[g]; return (
          <button key={g} type="button" aria-pressed={growth === g} onClick={() => { setGrowth(g); scrollRef.current?.scrollTo({ top: 0 }) }}>
            <strong><Icon size={13} />{t(`agentProfile.${g}`)}{g === 'evolution' && candidates > 0 && <i className="profile-tab-badge" aria-hidden="true">{candidates}</i>}</strong>
            <small>{t(`agentProfile.${g}Caption`)}</small>
          </button>) })}</div>
        {/* /refine 只有 host 且非 plan 模式的会话引擎才注入指令(agentLoop 注入门);其余会话不给按钮,发出去只是一条裸 /refine */}
        {growth === 'evolution' && !savedEngine && <AgentHarnessPanel cfg={s.cfg} slug={agent.slug} running={s.running} jump={recordJump} onCandidates={setCandidates} onRefine={sessionId && s.config?.execMode === 'host' && !s.config?.planMode ? () => useApp.getState().send('/refine', [], undefined, undefined, undefined, sessionId) : undefined} />}
      </>}
      {section === 'schedule' && <AgentSchedulePanel cfg={s.cfg} slug={agent.slug} running={s.running} />}
      {section === 'super' && superHere && <SuperAgentPanel key={agent.slug} target={homeTarget()} slug={agent.slug} models={s.models || []} />}
      </div>
      </ViewErrorBoundary>
      {/* Memory owns independent drafts. Keep it mounted when switching the parent tabs. */}
      {visitedMemory && <div className="profile-growth-memory" hidden={section !== 'growth' || growth !== 'memory'}>
        <ViewErrorBoundary name={t('agentProfile.memory')} resetKey={section === 'growth' && growth === 'memory'}><AgentMemoryPanel cfg={s.cfg} slug={agent.slug} shareDefaultMemory={agent.shareDefaultMemory} organized /></ViewErrorBoundary>
        <details className="profile-disclosure"><summary>{t('agentProfile.memoryScope')}</summary><label className="agent-equipment-item"><input type="checkbox" checked={!!draft.shareDefaultMemory} onChange={(e) => patch({ shareDefaultMemory: e.target.checked })} />{t('agentProfile.sharedMemory')}</label><p className="agent-profile-muted">{t('agentProfile.memoryScopeHint')}</p></details>
        <button className="agent-profile-link" onClick={() => setLibrary(true)}>{t('agentProfile.library')}<ExternalLink size={13} /></button>
      </div>}
      {visitedLog && <div className="profile-growth-log" hidden={section !== 'growth' || growth !== 'log'}>
        <ViewErrorBoundary name={t('agentProfile.log')} resetKey={section === 'growth' && growth === 'log'}><AgentLogPanel cfg={s.cfg} slug={agent.slug} active={section === 'growth' && growth === 'log'} /></ViewErrorBoundary>
      </div>}
      </fieldset>
    </div>
    {creating ? <footer className="agent-profile-save is-dirty" data-create-bar>
      {error && <p className="agent-profile-error" role="alert">{error}</p>}
      <small>{t('agentProfile.draftState')}</small>
      {pendingImport && <button type="button" className="profile-text-action agent-import-from" data-act="import-from" title={t('aiImport.agent.fromHint')} disabled={busy} onClick={() => setImportOpen(true)}><Download size={13} />{t('aiImport.agent.from', { n: importCount })}</button>}
      <div><button type="button" className="btn" disabled={busy} onClick={discardCreate}>{t('agentProfile.cancel')}</button><button type="button" className="btn primary" disabled={!canCreate} onClick={() => void createNew()}>{busy && <Loader2 size={13} className="spin" />}{t('agentProfile.create')}</button></div>
    </footer> : <footer className={`agent-profile-save${dirty ? ' is-dirty' : ''}`}>
      {error && <p className="agent-profile-error" role="alert">{error}</p>}
      {dirty && !nameOk && <p className="agent-profile-error" role="alert">{t('agentProfile.nameRequired')}</p>}
      {dirty ? <><small>{t('agentProfile.unsaved')} · {t('agentProfile.agentDefaults')}</small><div><button className="btn" disabled={busy} onClick={() => { profileDrafts.delete(draftKey); dirtyFields.current.clear(); baseDraft.current = agent; setDraft(agent); setDirty(false); setError('') }}>{t('agentProfile.cancel')}</button><button className="btn primary" disabled={busy || !nameOk || enHan} onClick={() => void save()}>{busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}{t(busy ? 'agentProfile.saving' : 'agentProfile.save')}</button></div></> : section === 'growth' || section === 'schedule' || section === 'human' || section === 'super' ? null : notice ? <p className="profile-save-notice" role="status"><Check size={14} />{notice}</p> : section === 'config' || section === 'overview' ? null /* 配置页组内已有同义的 defaultsHint(U-25) */ : <small>{t('agentProfile.scopeHint')}</small>}
    </footer>}
    {importOpen && <ExternalImportSheet engine={homeTarget()} onClose={() => setImportOpen(false)} target={{ kind: 'agent', initial: pendingImport?.fill, onFill: fillImport }} />}
    {library && <AgentMemoryModal cfg={s.cfg} slug={agent.slug} name={agentName(agent)} shareDefaultMemory={agent.shareDefaultMemory} onClose={() => setLibrary(false)} />}
  </div>
}

/** 概览「日程」一行的当前值:下一次什么时候。读不到(云端引擎 404 等)就写「—」,不当成「没有日程」。 */
function NextSchedule({ slug, cfg }: { slug: string; cfg: unknown }) {
  const { t } = useI18n()
  const [entries, setEntries] = useState<Parameters<typeof nextOccurrence>[0][] | null | undefined>()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let live = true
    const load = () => void getAgentSchedules(homeTarget()).then((all) => {
      if (live) { setEntries((Array.isArray(all) ? all : []).find((x) => x.slug === slug)?.entries || []); setNow(Date.now()) }
    }).catch(() => { if (live) setEntries(undefined) })
    load()
    window.addEventListener('focus', load)
    return () => { live = false; window.removeEventListener('focus', load) }
  }, [slug, cfg])
  const next = entries?.map((e) => nextOccurrence(e, now)).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0]
  // 显示的那次过了就重算,不留着一个过去的时间
  useEffect(() => {
    if (!next) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1000, next.getTime() - Date.now() + 1000)))
    return () => window.clearTimeout(timer)
  }, [next?.getTime()]) // eslint-disable-line react-hooks/exhaustive-deps
  return <>{entries === undefined ? '—' : next ? t('automation.nextRun', { time: formatDateTime(next.getTime()) }) : t('agentProfile.overview.noSchedule')}</>
}

type Failure = NonNullable<SuperSettings['failure']>
/** 这几种状态说的都是「没事,在等」,真相是上一轮失败了,换成失败原因;暂停、额度限制、休息时段等照旧。 */
const FAILURE_OVER = new Set(['idle', 'waiting', 'hold'])
/** 「ChatGPT 额度用完 · 12 月 26 日 22:03 恢复 · 连续失败 29 次」;页头位置窄,不带次数。 */
function failureText(t: (key: string, vars?: Record<string, string | number>) => string, f: Failure, withCount = false): string {
  return [
    t(f.kind !== 'quota' ? 'super.fail.other' : f.chatgpt ? 'super.fail.chatgpt' : 'super.fail.quota'),
    f.resetAt && t('super.fail.reset', { at: formatDateTime(f.resetAt) }),
    withCount && f.count > 1 && t('super.fail.count', { count: `${f.count}${f.capped ? '+' : ''}` }),
  ].filter(Boolean).join(' · ')
}

/** 后台轮次收尾没有事件通知界面:每分钟、窗口回到前台、Super 设置变化时各重读一次。页头、概览行、Super 页签用同一个时机,三处不会各说各的。 */
function watchSuper(load: () => void): () => void {
  const timer = window.setInterval(load, 60_000)
  window.addEventListener('focus', load)
  const off = onSuperChange(load)
  return () => { window.clearInterval(timer); window.removeEventListener('focus', load); off() }
}

/** 卜算子的后台设置(概览页的模型、页头状态共用)。 */
function useMuseBackground(on: boolean) {
  const [data, setData] = useState<SuperSettings>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'read' | 'save'>()
  const serial = useRef(0)
  const writing = useRef(false)
  const load = () => {
    if (writing.current) return
    const id = ++serial.current
    void superSettings(homeTarget(), 'muse')
      .then((v) => { if (id === serial.current) { setData(v); setError(undefined) } })
      .catch(() => { if (id === serial.current) setError('read') })
  }
  useEffect(() => {
    if (!on) return
    load()
    const off = watchSuper(load)
    return () => { serial.current++; off() }
  }, [on]) // eslint-disable-line react-hooks/exhaustive-deps -- load 只用 ref 和 setState
  const saveModel = (model: string) => {
    if (writing.current) return
    writing.current = true; setBusy(true); setError(undefined)
    serial.current++ // 在途的读作废;写期间不会有新的读,写的响应一定是最新的
    void superSettings(homeTarget(), 'muse', { model })
      .then(setData)
      .catch(() => setError('save'))
      .finally(() => { writing.current = false; setBusy(false) })
  }
  return { data: on ? data : undefined, busy, error, saveModel, reload: load } // 切到别的 Agent 后不带出卜算子的状态
}

/** 后台管理着卜算子的模型时,换成宿主给的只读行;没有被管理就返回 null。 */
const managedModelRow = (control: MuseControlView | undefined, label: string) =>
  MuseManagedModel && control?.fields.includes('model') ? <MuseManagedModel control={control} label={label} /> : null

/** 概览里的「后台模型」:改了立即生效,和 Super 页签那个是同一份。没读到就说没读到,不拿「跟随默认」顶。 */
function MuseModelField({ bg, models, autoOpen, onOpen }: { bg: ReturnType<typeof useMuseBackground>; models: ModelInfo[]; autoOpen: boolean; onOpen: () => void }) {
  const { t } = useI18n()
  if (!bg.data) return <div className="profile-model-field agent-field" data-profile-field="museModel"><span>{t('super.model')}</span>
    <small className={bg.error ? 'sa-warn' : 'agent-profile-muted'}>{bg.error ? t('super.modelUnread') : t('common.loading')}</small></div>
  const managed = managedModelRow(bg.data.museControl, t('super.model'))
  if (managed) return managed
  return <><ProfileModelField field="museModel" label={t('super.model')} models={models} value={bg.data.model} followModelId={bg.data.followModel} disabled={bg.busy} onChange={bg.saveModel}
    tagFor={sameQuotaTag(bg.data.quotaPause, bg.data.followModel, t)} autoOpen={autoOpen} onOpen={onOpen} />
    {bg.error === 'save' && <small className="sa-warn" role="alert">{t('super.modelSaveFail')}</small>}</>
}

/** 概览里 Super Agent 那一行:开关立即生效(和总览、Super 页签同一个 enabled),点行跳 Super 页签。 */
function SuperOverviewRow({ slug, onOpen }: { slug: string; onOpen: () => void }) {
  const { t } = useI18n()
  const [data, setData] = useState<SuperSettings>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const serial = useRef(0)
  const writing = useRef(false)
  // 写在途时不读:读回的旧值 / 读失败不许盖掉刚写成功的那份;写完以写的响应为准
  useEffect(() => {
    const load = () => { if (writing.current) return; const id = ++serial.current; void superSettings(homeTarget(), slug).then((v) => { if (id === serial.current && !writing.current) setData(v) }).catch(() => {}) }
    load()
    return watchSuper(load)
  }, [slug])
  const status = data?.enabled ? data.overview?.agents.find((r) => r.slug === slug)?.status : undefined
  const over = !!status && FAILURE_OVER.has(status)
  const pause = over ? data?.quotaPause : undefined
  const failure = over ? data?.failure : undefined
  return <div className="profile-overview-row" data-overview-row="super" role="group" aria-label={t('agentProfile.super')}>
    <button type="button" className="profile-overview-open" onClick={onOpen}><Activity size={15} /><span>{t('agentProfile.super')}</span>
      {failed ? <small className="sa-warn" role="alert">{t('center.error')}</small> : pause ? <small className="sa-state sa-warn" data-quota-pause="">{pauseSummary(pause, t)}</small>
        : failure ? <small className="sa-state sa-warn" title={failure.error}>{failureText(t, failure, true)}</small>
        : status && <small className={'sa-state' + (status === 'hold' ? ' sa-warn' : '')}>{t(`super.status.${status}`)}</small>}</button>
    <SuperSwitch checked={!!data?.enabled} label={t('super.enabled')} disabled={!data || busy} field="superEnabledOverview" onChange={(enabled) => {
      setBusy(true); setFailed(false); writing.current = true; const id = ++serial.current
      void superSettings(homeTarget(), slug, { enabled }).then((v) => { if (id === serial.current) setData(v) }).catch(() => setFailed(true)).finally(() => { writing.current = false; setBusy(false) })
    }} />
    <button type="button" className="profile-overview-chevron" aria-label={t('agentProfile.super')} onClick={onOpen}><ChevronRight size={14} /></button>
  </div>
}

function SuperAgentPanel({ slug, models, target }: { slug: string; models: ModelInfo[]; target: EngineTarget }) {
  const { t, locale } = useI18n()
  const nav = useNavOut() // 资料浮动面板(卫星窗)里没有主窗动作能开 Super 总览,链接不出
  const number = new Intl.NumberFormat(locale).format
  const cfg=useApp(s=>s.cfg)
  const muse=!!MusePreferences && slug==='muse' && homeKind()!=='cloud' && !!window.tangu?.backendStatus && !window.tangu?.mobile && !window.tangu?.unitPage
  const [group,selectGroup]=useState<MuseGroup>('heart')
  const [data, set] = useState<SuperSettings>()
  const [template, preview] = useState<SuperSettings['portable']>()
  const localDefault = useApp(s => s.desktopConfig?.backgroundModelId)
  const hostedDefault = useApp(s => s.modelsResp?.backgroundModelId)
  const [busy, lock] = useState(false)
  const generation = useRef(0)
  const [retryAt, retry] = useState<number>()
  const deadline = retryAt ?? data?.overview?.agents.reduce((first, row) =>
    row.status === 'hold' && row.wake ? Math.min(first, row.wake) : first, data.refreshAt ?? Infinity) ?? data?.refreshAt
  // Only refresh the status fields at expiry. Preserve paginated history and
  // avoid polling or overwriting a newer setting while a save is in flight.
  useEffect(() => {
    if (busy || !deadline || !Number.isFinite(deadline)) return
    const timer = window.setTimeout(() => {
      const id = generation.current
      void superSettings(target, slug).then(latest => {
        if (id !== generation.current) return
        retry(undefined)
        set(prev => prev && { ...prev, museControl: latest.museControl, overview: latest.overview, skip: latest.skip, failure: latest.failure, quotaPause: latest.quotaPause, followModel: latest.followModel,
          refreshAt: latest.refreshAt, ledger: latest.ledger, spent: latest.spent })
      }).catch(() => {
        if (id === generation.current) retry(Date.now() + (retryAt ? 30000 : 3000))
      })
    }, Math.min(2147483647, Math.max(0, deadline - Date.now()) + 100))
    return () => window.clearTimeout(timer)
  }, [busy, deadline, retryAt, slug, target])
  // 只更新状态类字段,用户正在填的设置和翻过页的记录不动
  useEffect(() => {
    if (busy) return
    return watchSuper(() => {
      const id = generation.current
      void superSettings(target, slug).then(latest => {
        if (id !== generation.current) return
        set(prev => prev && { ...prev, museControl: latest.museControl, overview: latest.overview, skip: latest.skip, failure: latest.failure, quotaPause: latest.quotaPause, followModel: latest.followModel,
          refreshAt: latest.refreshAt, ledger: latest.ledger, spent: latest.spent })
      }).catch(() => { /* 留着上次读到的,下个时机再读 */ })
    })
  }, [busy, slug, target])
  const [error, fail] = useState(false)
  useEffect(() => {
    const id = ++generation.current
    retry(undefined)
    superSettings(target, slug)
      .then((v) => {
        if (id === generation.current) { set(v); fail(false) }
      })
      .catch(() => {
        if (id === generation.current) { set(undefined); fail(true) }
      })
    return () => { generation.current++ }
  }, [slug, target, localDefault, hostedDefault])
  const save = async (patch?: Partial<SuperSettings>, approve?: string, command?:string, before?:string) => {
    if (busy) return
    lock(true)
    const id = ++generation.current
    try {
      const result = await superSettings(target, slug, patch, approve, command, before)
      if (id !== generation.current) return
      retry(undefined)
      set(before && data ? {...result, entries:[...data.entries,...result.entries]} : result)
      fail(false)
    } catch {
      fail(true)
    } finally {
      lock(false)
    }
  }
  if (!data)
    return error ? (
      <button className="btn ghost sm" type="button" onClick={() => void save()}>
        {t('super.retry')}
      </button>
    ) : null
  const current = data.overview?.agents.find(row => row.slug === slug)
  const toggle = (key: 'localOnly' | 'enabled' | 'social' | 'share' | 'autoShare' | 'shareFindings' | 'freezeGrowth' | 'feedRead' | 'visibleBrowser' | 'discover' | 'exchange') => (
    <label className="super-toggle">
      <input
        type="checkbox"
        checked={!!data[key]}
        disabled={busy}
        onChange={(e) => void save({ [key]: e.target.checked })}
      />
      {t(`super.${key}`)}
    </label>
  )
  const field = (key: 'criterion' | 'focus' | 'cap' | 'pace') => (
    <label className="super-field" key={key + data[key]}>
      {t(`super.${key}`)}
      <input
        type={(key === 'focus' || key === 'criterion') ? 'text' : 'number'}
        min={key === 'pace' ? 15 : 0}
        maxLength={key==='criterion'?160:800}
        disabled={busy}
        defaultValue={data[key]}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const v = e.target.value
          if (v !== String(data[key])) {
            e.currentTarget.value = String(data[key])
            if ((key === 'focus' || key === 'criterion') || v) void save({ [key]: (key === 'focus' || key === 'criterion') ? v : Number(v) })
          }
        }}
      />
    </label>
  )
  // 12-18 方案 A:Super 从「配置」拆成自己的页签,只放这个 Agent 自己的设置;共享预算、生活 / 社交占比、全部 Agent 用量在总览。
  const schedule = data.portable && <details className="super-study" data-portable>
    <summary>{t('super.template')}</summary>
    <a download="super-agent-schedule.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(data.portable,null,2))}>{t('super.portable')}</a>
        {!data.enabled && data.portable && <div>
          <label>{t('super.importSchedule')}
            <input type="file" accept=".json" disabled={busy} style={{maxWidth:'100%'}} onChange={async e=>{
              const file=e.currentTarget.files?.[0]
              preview(undefined)
              if(!file)return
              try{
                if(file.size>2048)throw Error()
                const v=JSON.parse(await file.text())
                if(v.version!==1||v.enabled!==false||!['work','guided','independent'].includes(v.autonomy)||
                   !Number.isInteger(v.pace)||v.pace<15||v.pace>1440||!Number.isInteger(v.cap)||v.cap<0||v.cap>100000000||
                   typeof v.freezeGrowth!=='boolean')throw Error()
                preview(v)
                fail(false)
              }catch{fail(true)}
            }}/>
          </label>
          {template && <>
            <p>{t('super.previewSchedule',{pace:template.pace,cap:template.cap||'∞',mode:t(`super.${template.autonomy}`),growth:template.freezeGrowth?t('super.frozen'):t('super.evolving')})}</p>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>{
              const {pace,cap,autonomy,freezeGrowth}=template
              void save({enabled:false,pace,cap,autonomy,freezeGrowth})
              preview(undefined)
            }}>{t('super.applySchedule')}</button>
          </>}
        </div>}
  </details>
  const managedModel = managedModelRow(data.museControl, t('super.model'))
  return (
    <div className="super-panel" data-super-panel>
      <section className="super-head">
        <div className="super-enable">
          <SuperSwitch checked={!!data.enabled} label={t('super.enabled')} disabled={busy} field="superEnabled" onChange={(enabled) => void save({ enabled })} />
          <strong>{t('super.enabled')}</strong>
          {data.enabled && current && FAILURE_OVER.has(current.status) && data.quotaPause ? <span className="sa-state sa-warn" data-status="paused" title={data.failure?.error}>{pauseLine(data.quotaPause, t)}</span>
          : data.enabled && current && FAILURE_OVER.has(current.status) && data.failure ? <span className="sa-state sa-warn" data-status="failed" title={data.failure.error}>{failureText(t, data.failure, true)}</span>
          : data.enabled && current && <span className={'sa-state' + (current.status === 'hold' ? ' sa-warn' : '')} data-status={current.status}>
            {t(`super.status.${current.status}`)}{current.wake && <> · {t('super.check', { at: formatDateTime(current.wake) })}</>}
          </span>}
        </div>
        <p className="agent-profile-muted">{t(muse?'super.museHint':'super.hint')}</p>
        {retryAt && <p role="status">{t('super.staleUsage')}</p>}
        {error && <p className="agent-profile-error" role="alert">{t('super.error')}</p>}
        {!data.enabled && (!muse||group==='activity') && schedule}
      </section>
      {muse&&MusePreferences&&<>
        <div className="muse-options muse-group-nav" data-muse-groups role="group" aria-label={t('settings.special.muse')}>
          {(['heart','activity','permissions','records'] as const).map(k=>
            <button type="button" data-group={k} key={k} aria-pressed={group===k} onClick={()=>selectGroup(k)}>{t(`musePref.${k}`)}</button>)}
        </div>
        <MusePreferences cfg={cfg} enabled={data.enabled} group={group} modelId={data.model} localHost={homeKind()==='local'} onOpenMemory={()=>useApp.getState().openSettings('memory')} />
      </>}
      {muse && !data.enabled && group==='activity' &&
        <ProfileGroup title={t('super.group.use')}>
          {managedModel ?? <ProfileModelField field="superModel" label={t('super.model')} disabled={busy} models={models} followModelId={data.followModel}
            value={data.model} onChange={model=>void save(model?{model}:{model,localOnly:false})} />}
        </ProfileGroup>}
      {data.enabled && (!muse||group==='activity') && <>
        <ProfileGroup title={t('super.group.what')}>
          {field('focus')}
          <ProfileSelectField
            field="autonomy"
            label={t('super.autonomy')}
            value={data.autonomy}
            disabled={busy}
            options={['work', 'guided', 'independent'].map((value) => ({ value, label: t(`super.${value}`) }))}
            onChange={(autonomy) => void save({ autonomy })}
          />
          {field('pace')}
          {(data.skip==='rate'||data.skip==='auth'||data.skip==='quota') && <p>{t(`super.${data.skip}`)}</p>}
          {current?.status === 'hold' && current.wake && <p className="agent-profile-muted">
            {t('super.channelResume', { at: formatDateTime(current.wake) })}
          </p>}
          {schedule}
        </ProfileGroup>
        <ProfileGroup title={t('super.group.use')}>
          {managedModel ?? <ProfileModelField
            field="superModel"
            label={t('super.model')}
            disabled={busy}
            models={models}
            followModelId={data.followModel}
            tagFor={sameQuotaTag(data.quotaPause, data.followModel, t)}
            value={data.model}
            onChange={(model) => void save(model?{model}:{model,localOnly:false})}
          />}
          {slug!=='muse' && data.model && toggle('localOnly')}
          {field('cap')}
          {nav.can() && <button type="button" className="agent-profile-link" data-act="super-center" onClick={() => nav.go(openSuperCenter)}>{t('super.sharedInCenter')}<ChevronRight size={13} /></button>}
        </ProfileGroup>
      </>}
      {data.enabled && (!muse||group==='permissions') && <>
        <ProfileGroup title={t('super.group.can')}>
          <details className="super-study">
            <summary>{t('super.project')}</summary>
            <p>{t('super.projectHint')}</p>
            <label>{t('super.method')}
              <select value={data.reviewSkill||''} disabled={busy} onChange={event=>void save({reviewSkill:event.currentTarget.value})}>
                <option value="">{t('super.basic')}</option>
                {['document-writing-cn','code-review','debugging-methodology','amadeus-note-format'].map(id=><option key={id} value={'local:'+id}>{id}</option>)}
              </select>
            </label>
            {data.skip==='skill' && <p>{t('super.needSkill')}</p>}
            <form key={data.project} onSubmit={event=>{
              event.preventDefault()
              void save({project:String(new FormData(event.currentTarget).get('project')||'').trim()})
            }}>
              <input name="project" aria-label={t('super.project')} defaultValue={data.project} maxLength={400} disabled={busy}/>
              <button className="btn ghost sm" disabled={busy}>{t('super.watch')}</button>
              {data.project && <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void save({project:''})}>{t('super.unwatch')}</button>}
            </form>
          </details>
          <details className="super-study">
            <summary>{t('super.research')}</summary>
            <p className="agent-profile-muted">{t('super.readingHint')}</p>
            {toggle('visibleBrowser')}
            {field('criterion')}
            <form key={data.reading} onSubmit={(event)=>{
              event.preventDefault()
              const reading=String(new FormData(event.currentTarget).get('reading') || '').trim()
              void save({reading})
            }}>
              <textarea rows={3} maxLength={4000} disabled={busy} name="reading" aria-label={t('super.research')} defaultValue={data.reading} placeholder="https://example.com/" />
              <button className="btn ghost sm" disabled={busy} type="submit">{t('super.grant')}</button>
              {data.reading && <button className="btn ghost sm" type="button" disabled={busy} onClick={()=>void save({reading:''})}>{t('super.clear')}</button>}
            </form>
            {data.reading && !data.shareFindings && !data.discover && !data.visibleBrowser &&
              <label className="super-field">{t('super.repeat')}
                <select disabled={busy} value={data.repeatHours||0} onChange={e=>void save({repeatHours:Number(e.target.value)})}>
                  {[0,6,24,168].map(n=><option key={n} value={n}>{n?t('super.every',{n}):t('super.once')}</option>)}
                </select>
              </label>}
            {data.goal && <>
              <p>{t(`super.phase.${data.goal.phase}`)} · {data.goal.cursor} / {data.goal.sources.length}</p>
              {data.goal.acceptedCriterion && <p>✓ {data.goal.acceptedCriterion}</p>}
              {data.goal.skill && <small>{t('super.researchMethod')}</small>}
              {data.goal.question && <p>{data.goal.question}</p>}
              {data.goal.reason && <p>{t(`super.reason.${data.goal.reason}`)}</p>}
              {(['reading','queued'].includes(data.goal.phase)?['pause','stop']:['paused','blocked'].includes(data.goal.phase)?['resume','stop']:['restart']).map(cmd=><button className="btn ghost sm" key={cmd} disabled={busy} onClick={()=>void save(undefined,undefined,cmd)}>{t(`super.${cmd}`)}</button>)}
              <button className="btn ghost sm" disabled={busy} onClick={()=>void save()}>{t('super.refresh')}</button>
              {data.goal.notes.map(({observation:o,note,quote})=><article className="super-entry" key={o.url}>
                <strong>{o.title}</strong><p>{o.url}</p>
                <small>{formatDateTime(o.at)} · {t(o.partial?'super.partial':'super.read')}</small>
                <p>{note}</p><q>{quote}</q>
              </article>)}
              {!data.visibleBrowser && toggle('discover')}
              {!data.discover && data.social && data.autonomy!=='work' && toggle('exchange')}
              {!data.discover && data.share && data.autonomy!=='work' && toggle('shareFindings')}
            </>}
          </details>
          {data.autonomy !== 'work' && (
            <>
              {toggle('social')}
              {data.social && toggle('feedRead')}
              {toggle('share')}
              {data.share && toggle('autoShare')}
            </>
          )}
        </ProfileGroup>
      </>}
      {(!muse||group==='records')&&<ProfileGroup title={t('super.group.records')}>
        {data.skip==='budget' && <p>{t('super.reason.budget')}</p>}
        <details className="super-study" data-records="activity" onToggle={(e) => { if (e.currentTarget.open) void save() }}>
          <summary>{t('super.activity', { tokens: data.spent })}</summary>
          <button className="btn ghost sm" type="button" disabled={busy} onClick={() => void save()}>
            {t('super.refresh')}
          </button>
        {!!data.milestones?.length && <details className="super-study">
          <summary>{t('super.timeline')}</summary>
          {data.milestones.map(m=><article key={m.id} className="super-entry">
            <small>{formatDateTime(m.at)} · {t(`super.moment.${m.kind}`)}</small>
            <div>{m.text}</div>{m.source&&<small>{m.source}</small>}
          </article>)}
        </details>}
        {!!data.connections?.length && <details className="super-study">
          <summary>{t('super.connections')}</summary>
          {data.connections.map(row=><article key={row.peer} className="super-entry">
            <strong>{row.peer}</strong> · {t('super.since',{at:formatDateTime(row.since),n:row.messages})}
            {row.last && <div>{t('super.lastChat',{at:formatDateTime(row.last)})}</div>}
            {row.projects.map((title,i)=><div key={i}>{title}</div>)}
          </article>)}
        </details>}
        {data.interest && <p>{data.interest}</p>}
        {data.plan && <p>{data.plan}</p>}
        {Object.entries(data.impressions).map(([peer, note]) => (
          <p key={peer}>
            {peer} · {note}
          </p>
        ))}
        {data.rooms?.map(room=><details className="super-study" key={room.id}>
          <summary>{t(`super.room.${room.kind}`)} · {room.title || room.members.join(' / ')}</summary>
          <p>{t(`super.room.${room.status}`)} · {[...room.members,...room.invited].join(' / ')}</p>
          {room.result && <p>{room.result}</p>}
          {room.receipts?.map(c=><p key={c.charge}>{c.slug} · {t(`super.room.${c.action}`)} · {c.tokens} tokens</p>)}
          {room.status==='open' && room.members.includes(slug) &&
            [...(room.kind==='direct' && room.members.length===2 && !room.muted.includes(slug)?[room.following?.includes(slug)?'unfollow':'follow']:[]),room.muted.includes(slug)?'unmute':'mute',room.owner===slug?'close':'leave',...(room.members.length===2?['block']:[])].map(op=>
              <button className="btn ghost sm" key={op} disabled={busy} onClick={()=>void save(undefined,undefined,op+'/'+room.id)}>{t(`super.room.${op}`)}</button>)}
          {data.entries.filter(e=>e.roomId===room.id).map(e=><article key={e.id} className="super-entry"><small>{formatDateTime(e.at)} · {e.from}</small><p>{e.text}</p></article>)}
        </details>)}
        {data.entries.map((e) => (
          <article key={e.id} className="super-entry">
            <small>
              {formatDateTime(e.at)} · {e.from} {e.to.length ? '→ ' + e.to.join(', ') : t(`super.${e.kind}`)}
            </small>
            <p>{e.text}</p>
            {(e.source || e.postId) && <small>{[e.source,e.postId].filter(Boolean).join(' · ')}</small>}
            {e.notify && <small>{t(`super.notify.${e.notify}`)}</small>}
            {(e.kind === 'draft' || e.kind === 'proposal') && (
              <button className="btn ghost sm" type="button" disabled={busy} onClick={() => void save(undefined, e.id)}>
                {t(e.kind === 'draft' ? 'super.publish' : 'super.dispatch')}
              </button>
            )}
          </article>
        ))}
        {data.more && <button className="btn ghost sm" disabled={busy} onClick={()=>void save(undefined,undefined,undefined,data.entries[data.entries.length-1]?.id)}>{t('super.more')}</button>}
        </details>
        <details className="super-study" data-records="ledger" onToggle={(e) => { if (e.currentTarget.open) void save() }}>
          <summary>{t('super.ledger')}</summary>
          {data.ledger?.map(c=><article key={c.id} className="super-entry">
            <small>{formatDateTime(c.at)} · {c.model} · {t(`super.lane.${c.lane}`)}</small>
            <p>{c.pending
              ? t(`super.reservation.${c.reservation ?? 'unknown'}`, {tokens:number(c.tokens)})
              : t('super.usage',{tokens:c.tokens,gross:c.gross,cached:c.cached??0})}
              {c.failure && <> · {t(`super.failure.${c.failure}`)}</>}
            </p>
            {c.pending && c.expiresAt && <small>{t('super.expires',{at:formatDateTime(c.expiresAt)})}</small>}
          </article>)}
        </details>
        <details className="super-study" data-records="growth" onToggle={(e) => { if (e.currentTarget.open) void save() }}>
          <summary>{t('super.growth')}</summary>
          {toggle('freezeGrowth')}
          {data.growth?.map(change=><article key={change.at} className="super-entry">
            <small>{formatDateTime(change.at)} {change.reverted && t('super.reverted')}</small>
            <p>{change.before} → {change.after}</p>
            {data.entries.filter(e=>change.evidence.includes(e.id)).map(e=><p key={e.id}>{e.text}</p>)}
          </article>)}
          {data.growth?.some(x=>!x.reverted) && <button className="btn ghost sm" disabled={busy} onClick={()=>void save(undefined,undefined,'undo')}>{t('super.undo')}</button>}
        </details>
      </ProfileGroup>}
    </div>
  )
}
