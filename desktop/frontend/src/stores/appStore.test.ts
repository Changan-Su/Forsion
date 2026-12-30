import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRunEvent, AuthStatusInfo, SessionRecord, UiMessage } from '../types'
import { DEFAULT_LOCAL_WORKSPACE_KEY, ROOTLESS_WORKSPACE_KEY, sessionWorkspaceKey } from '../types'
import { useApp, newChatModelId, type AppState } from './appStore'
import { withAmadeusWorkspace } from '../../../../tangu-agent/src/contracts/sessionDefaults'
import { recordToUi, lockSessionMove, unlockSessionMove } from '../tangu/store/tanguSlice'
import { agentEditing, resetAgentWriteLedger } from './agentWriteLedger'
import { usePageStore } from '../amadeus/store/pageStore'
import '../i18n.generated'
import { translationValues } from '../i18n'
import '../tangu/store/standalone' // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)

// 助手消息身份还原:历史/重载的助手消息按「每条存的 agent_slug」显示真实作者,
// 否则只能回退到「会话默认 agent」(就是 Christina 被显示成默认 Tangu Arioso 的 bug)。
describe('recordToUi 挂起的工具调用', () => {
  it('落库的占位结果带 parked → 重载后工具卡仍认得出是「当时挂起」', () => {
    const m = recordToUi({
      id: 'x', role: 'model', content: '', timestamp: 1,
      tool_calls: [{ id: 'pk1', function: { name: 'run_bash', arguments: '{}' } }, { id: 'ok1', function: { name: 'read_file', arguments: '{}' } }],
      tool_results: [{ tool_call_id: 'pk1', content: 'Waiting…', parked: true }, { tool_call_id: 'ok1', content: 'text' }],
    })
    expect(m.toolEvents?.map((e) => e.parked)).toEqual([true, undefined])
  })
})

describe('recordToUi agent 身份', () => {
  const resolveGroup = (name: string) => (name === 'Host' ? { slug: '__host__', color: '#000' } : { color: '#111' })
  const resolveSlug = (slug: string) => ({ christina: 'Christina', xyra: 'Tangu Arioso' }[slug])

  it('Historian 摘要重载后仍是附件,不变成普通发言', () => {
    const m = recordToUi({ id: 'sum', role: 'model', content: '**📋 Historian**\n\nTeam completed.' }, resolveGroup, resolveSlug)
    expect(m).toMatchObject({ content: 'Team completed.', teamSummary: true, status: 'done' })
    expect(m.revealAt).toBeUndefined()
  })

  it('用 agent_slug 还原 agentId + agentName(单聊,不染色)', () => {
    const m = recordToUi({ id: 'm1', role: 'model', content: '早上好', agent_slug: 'christina' }, resolveGroup, resolveSlug)
    expect(m.agentId).toBe('christina')
    expect(m.agentName).toBe('Christina')
    expect(m.agentColor).toBeUndefined() // 单聊不用群聊彩色名
  })

  it('群聊 🗣 前缀优先于 agent_slug', () => {
    const m = recordToUi({ id: 'm2', role: 'model', content: '**🗣 Host**\n大家好', agent_slug: 'christina' }, resolveGroup, resolveSlug)
    expect(m.agentId).toBe('__host__')
    expect(m.agentName).toBe('Host')
    expect(m.content).toBe('大家好')
  })

  it('旧消息无 agent_slug → 不盖身份(留给会话回退)', () => {
    const m = recordToUi({ id: 'm3', role: 'model', content: 'hi' }, resolveGroup, resolveSlug)
    expect(m.agentId).toBeUndefined()
    expect(m.agentName).toBeUndefined()
  })

  it('agent_slug 不在册 → 设 agentId 但 name 留空(回退会话名,不退默认头像)', () => {
    const m = recordToUi({ id: 'm4', role: 'model', content: 'hi', agent_slug: 'ghost' }, resolveGroup, resolveSlug)
    expect(m.agentId).toBe('ghost')
    expect(m.agentName).toBeUndefined()
  })
})

const initial = useApp.getState()
const assistant = (): UiMessage => ({
  id: 'a1', role: 'assistant', content: '', status: 'streaming', timestamp: 1,
})

describe('默认本地工作区分组', () => {
  const legacyDefaultSession: SessionRecord = {
    id: 'legacy-default', title: '旧默认会话', summary: null, model_id: null, archived: false, emoji: null, agent_config: null,
    project_path: '/old-default', project_name: 'app.defaultWorkspace', projectless: false, created_at: '', updated_at: '',
  }

  beforeEach(() => {
    useApp.setState(initial, true)
    usePageStore.setState({ vaultRoot: null })
    useApp.setState({
      tr: ((key: string) => key) as AppState['tr'],
      defaultWsDir: '', homeDir: undefined,
      sessions: [legacyDefaultSession], archivedSessions: [], cloudProjects: [], channelWorkspaces: [],
    })
  })

  it('配置未到时用占位 key 承接旧会话，配置到达后换真实 key 仍只有一个同名组', () => {
    const early = useApp.getState().workspaces()
    const earlyDefault = early.filter((w) => w.name === 'app.defaultWorkspace')
    expect(earlyDefault).toHaveLength(1)
    expect(earlyDefault[0].key).toBe(DEFAULT_LOCAL_WORKSPACE_KEY)
    expect(sessionWorkspaceKey(legacyDefaultSession, early)).toBe(DEFAULT_LOCAL_WORKSPACE_KEY)

    useApp.setState({ defaultWsDir: '/new-default' })
    const loaded = useApp.getState().workspaces()
    const loadedDefault = loaded.filter((w) => w.name === 'app.defaultWorkspace')
    expect(loadedDefault).toHaveLength(1)
    expect(loadedDefault[0]).toMatchObject({ key: '/new-default', path: '/new-default' })
    expect(loadedDefault[0].sessionKeys).toEqual(['/new-default', '/old-default'])
    expect(sessionWorkspaceKey(legacyDefaultSession, loaded)).toBe('/new-default')
    expect(loaded.some((w) => w.key === '/old-default')).toBe(false)
  })

  it('U-36:en 改成句首大写后,旧 en 落盘名「Tangu Default Workspace」仍归入默认组', () => {
    const legacyEn: SessionRecord = { ...legacyDefaultSession, id: 'legacy-en', project_path: '/old-en', project_name: 'Tangu Default Workspace' }
    useApp.setState({ defaultWsDir: '/new-default', sessions: [legacyDefaultSession, legacyEn] })
    const ws = useApp.getState().workspaces()
    const def = ws.filter((w) => w.name === 'app.defaultWorkspace')
    expect(def).toHaveLength(1)
    expect(def[0].sessionKeys).toEqual(expect.arrayContaining(['/new-default', '/old-default', '/old-en']))
    expect(sessionWorkspaceKey(legacyEn, ws)).toBe('/new-default')
    expect(ws.some((w) => w.key === '/old-en')).toBe(false)
    // 旧值登记在 translationValues 里,而不是散落在调用点
    expect(translationValues('app.defaultWorkspace')).toEqual(expect.arrayContaining(['Tangu 默认工作区', 'Tangu default workspace', 'Tangu Default Workspace']))
    expect(translationValues('app.cloudWorkspace')).toContain('Cloud Workspace')
  })
})

describe('appStore.reduceEvent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useApp.setState(initial, true)
    useApp.setState({
      tr: (key) => key,
      messagesBySession: { s1: [assistant()] },
      configBySession: { s1: { planMode: true } },
      runningBySession: { s1: 'r1' },
      usageBySession: { s1: { ctx: 0, base: 10, live: 0 } },
      subChatsBySession: {},
      groupVoting: {},
    })
  })

  afterEach(() => vi.useRealTimers())

  it('team outputs render immediately, survive DONE-only activation and match history without replay duplicates', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: any) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload })
    emit('team_member', { phase: 'start', slug: 'bo', name: 'Bo', messageId: 'work', runId: 'child' })
    const message = { id: 'output', role: 'model', content: '**🗣 Bo**\n\n', agent_slug: 'bo', timestamp: 5,
      tool_calls: [{ id: 'sketch', function: { name: 'sketch', arguments: JSON.stringify({ html: '<h1>Complete sketch</h1>' }) }, ui_content_offset: 0 }],
      tool_results: [{ tool_call_id: 'sketch', content: 'Rendered.' }],
      display_files: [{ name: 'report.pdf', path: '/tmp/report.pdf', sourceSessionId: 'child-session' }],
    }
    emit('team_output', { message })
    emit('team_output', { message })
    expect(ref.current).toBe('work') // public outputs do not hijack concurrent member routing
    emit('team_member', { phase: 'end', reason: 'done', slug: 'bo', messageId: 'work' })
    const list = useApp.getState().messagesBySession.s1
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'output', content: '', agentId: 'bo', sketches: [{ html: '<h1>Complete sketch</h1>' }], displayFiles: message.display_files })
    expect(list[0]).toEqual(recordToUi(message, () => ({ slug: 'bo', color: list[0].agentColor! })))
  })

  it('并行团队:team_member start 收养占位气泡 / 转发审批按 messageId + 子 runId 落点 / team_activity 动态 / group_speaker end 带 text 剥 DONE / group_ended 复位', () => {
    const ref = { current: 'a1' } as { current: string; group?: boolean; groupSeen?: boolean; reuseNext?: boolean; groupEnded?: boolean }
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    }
    emit('team_member', { slug: 'xyra', name: 'Xyra', phase: 'start', messageId: 'a1', cycle: 1, sessionId: 'ws-x', runId: 'child-x-1', task: '先做接口' })
    emit('team_member', { slug: 'bo', name: 'Bo', phase: 'start', messageId: 'mid-b', cycle: 1, sessionId: 'ws-b', runId: 'child-b-1', task: '写测试' })
    emit('team_activity', { slug: 'xyra', messageId: 'a1', tool: 'edit_file', argsPreview: '{"path":"api.ts"}' })
    emit('approval_request', { approvalId: 'ap1', name: 'run_bash', preview: 'npm test', runId: 'child-x-1', agentSlug: 'xyra', messageId: 'a1' })
    let st = useApp.getState()
    let list = st.messagesBySession.s1
    expect(list.map((m) => m.id)).toEqual(['a1', 'mid-b']) // 首位成员收养 run 占位 a1,第二位追加;没有多余气泡
    expect(list[0]).toMatchObject({ agentId: 'xyra', status: 'streaming', work: { activity: 'edit_file {"path":"api.ts"}', waiting: true } })
    expect(list[0].approvals?.[0]).toMatchObject({ approvalId: 'ap1', runId: 'child-x-1' }) // 兑现到子 run
    expect(list[1]).toMatchObject({ agentId: 'bo', status: 'streaming', work: { activity: '写测试' } })
    expect(st.teamWorkBySession.s1.xyra).toMatchObject({ status: 'waiting', runId: 'child-x-1', sessionId: 'ws-x' })
    expect(st.teamWorkBySession.s1.bo).toMatchObject({ status: 'working', activity: undefined })
    // 首批成员还没 settle 时用户插话:turn_boundary 不带 finalizedAssistantId → 只插用户消息,承载审批卡的占位气泡不能被标完成 / 删掉(Codex r4 #3)
    emit('turn_boundary', { finalizedAssistantId: undefined, userMessages: [{ id: 'u9', content: '别忘了 v1' }] })
    st = useApp.getState()
    list = st.messagesBySession.s1
    expect(list.map((m) => m.id)).toEqual(['a1', 'mid-b', 'u9'])
    expect(list[0]).toMatchObject({ status: 'streaming', work: { waiting: true } })
    expect(list[0].approvals?.[0].status).toBe('pending')
    emit('approval_result', { approvalId: 'ap1', action: 'approve', runId: 'child-x-1', agentSlug: 'xyra', messageId: 'a1' })
    emit('group_speaker', { phase: 'start', slug: 'bo', name: 'Bo', round: 1, messageId: 'mid-b' })
    emit('group_speaker', { phase: 'end', slug: 'bo', name: 'Bo', round: 1, messageId: 'mid-b', text: '测试写好了\n@Xyra 接口给你\nDONE' })
    emit('team_member', { slug: 'bo', name: 'Bo', phase: 'end', reason: 'done', messageId: 'mid-b', runId: 'child-b-1' })
    emit('group_speaker', { phase: 'start', slug: 'xyra', name: 'Xyra', round: 1, messageId: 'a1' })
    emit('group_speaker', { phase: 'end', slug: 'xyra', name: 'Xyra', round: 1, messageId: 'a1', text: '接口完成 DONE' })
    emit('team_member', { slug: 'xyra', name: 'Xyra', phase: 'end', reason: 'done', messageId: 'a1', runId: 'child-x-1' })
    emit('group_ended', { rounds: 1, reason: 'done', steps: 2 })
    st = useApp.getState()
    list = st.messagesBySession.s1
    expect(list.map((m) => m.id)).toEqual(['u9', 'mid-b', 'a1', expect.stringMatching(/^ended-/)]) // group_speaker start 不重复建气泡
    expect(list[1]).toMatchObject({ content: '测试写好了\n@Xyra 接口给你', status: 'done', teamDone: true, work: undefined })
    expect(list[2]).toMatchObject({ content: '接口完成', status: 'done', teamDone: true })
    expect(list[2].approvals?.[0].status).toBe('approved')
    expect(st.teamWorkBySession.s1.xyra.status).toBe('idle')
    expect(st.teamWorkBySession.s1.bo).toMatchObject({ status: 'idle', runId: 'child-b-1' }) // 保留 runId:Team Desk 展开态回放最近一次激活
  })

  it('主动发言不占用运行占位;纯完成标记清掉占位,摘要独立保存且可重放', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    emit('team_member', { phase: 'start', slug: 'xyra', name: 'Xyra', messageId: 'a1', runId: 'child' })
    emit('group_speaker', { phase: 'start', slug: 'xyra', name: 'Xyra', messageId: 'remark' })
    emit('group_speaker', { phase: 'end', slug: 'xyra', messageId: 'remark', text: 'Work in progress' })
    expect(useApp.getState().messagesBySession.s1.find((m) => m.id === 'remark')?.revealAt).toBe(Date.now())
    expect(useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')?.work).toBeDefined()
    emit('team_member', { phase: 'end', slug: 'xyra', messageId: 'a1', reason: 'done' })
    emit('group_summary', { messageId: 'summary', text: 'Summary text' })
    emit('group_summary', { messageId: 'summary', text: 'Summary text' })
    expect(useApp.getState().messagesBySession.s1.map((m) => m.id)).toEqual(['remark', 'summary'])
    expect(useApp.getState().messagesBySession.s1[1]).toMatchObject({ teamSummary: true, content: 'Summary text' })
  })

  it('旧引擎的 group_speaker 不带 messageId:start / end 按当前发言人指针落,气泡不会永远 streaming(Codex r4 #9)', () => {
    const ref = { current: 'a1' } as { current: string; group?: boolean; groupSeen?: boolean; reuseNext?: boolean; groupEnded?: boolean }
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    }
    emit('group_speaker', { phase: 'start', slug: 'xyra', name: 'Xyra', round: 1 })
    emit('token', { delta: '老引擎的正文', agentId: 'xyra' })
    emit('group_speaker', { phase: 'end', slug: 'xyra', round: 1 })
    const list = useApp.getState().messagesBySession.s1
    expect(list.length).toBe(1)
    expect(list[0]).toMatchObject({ content: '老引擎的正文', status: 'done', agentId: 'xyra' })
  })

  it('写类工具的目标路径流出来就登记「Tangu 正在改这篇」,结果回来即撤(评审 G3-05)', () => {
    resetAgentWriteLedger()
    const ref = { current: 'a1' } as { current: string }
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref as never, { seq: 1, type, payload } as AgentRunEvent)
    }
    emit('tool_stream', { id: 'w1', name: 'write_file', delta: '{"path":"/vault/No' })
    expect(agentEditing('/vault/Note.md')).toBe(false) // 路径还没流完:不登记半截路径
    emit('tool_stream', { id: 'w1', name: 'write_file', delta: 'te.md","content":"# T' })
    expect(agentEditing('/vault/Note.md')).toBe(true)
    emit('tool_call', { id: 'w1', name: 'write_file', arguments: '{"path":"/vault/Note.md","content":"# T\\n"}' })
    expect(agentEditing('/vault/Note.md')).toBe(true)
    emit('tool_result', { id: 'w1', result: 'ok' })
    expect(agentEditing('/vault/Note.md')).toBe(false)
  })

  // P1-K3
  it('审批 / 询问:localOnly 落卡;approval_result.by / inquiry_result.by 白名单清洗后成 answeredBy(旧引擎不带 → 不写)', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: Record<string, unknown> = {}) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    const unit = '6c1d7a4e-2b3f-4a5c-8d9e-0f1a2b3c4d5e'
    emit('approval_request', { approvalId: 'lo', name: 'write_file', preview: 'write ~/.forsion/config.json', localOnly: true, reason: { kind: 'protected' } })
    emit('approval_request', { approvalId: 'plain', name: 'run_bash', preview: '$ ls', localOnly: 'yes' })
    emit('approval_request', { approvalId: 'old', name: 'run_bash', preview: '$ pwd' })
    emit('approval_result', { approvalId: 'lo', action: 'reject', by: { via: 'tunnel', callerUnit: unit.toUpperCase(), callerName: '‮Pixel 9', extra: 'x' } })
    emit('approval_result', { approvalId: 'plain', action: 'approve', by: { via: 'root', callerName: 'Evil' } })
    emit('approval_result', { approvalId: 'old', action: 'approve' })
    emit('inquiry_request', { inquiryId: 'q1', question: '?', options: [] })
    emit('inquiry_result', { inquiryId: 'q1', answer: 'A', by: { via: 'channel' } })
    const m = useApp.getState().messagesBySession.s1.find((x) => x.id === 'a1')!
    const byId = Object.fromEntries((m.approvals || []).map((a) => [a.approvalId, a]))
    expect(byId.lo).toMatchObject({ localOnly: true, status: 'rejected', answeredBy: { via: 'tunnel', callerUnit: unit, callerName: 'Pixel 9' } })
    expect(Object.keys(byId.lo.answeredBy!)).toEqual(['via', 'callerUnit', 'callerName'])
    expect(byId.plain.localOnly).toBeUndefined() // 只认 true
    expect(byId.plain.answeredBy).toBeUndefined() // via 不在白名单 → 整个丢
    expect(byId.old.answeredBy).toBeUndefined()
    expect(m.inquiries?.[0]).toMatchObject({ status: 'answered', answeredBy: { via: 'channel' } })
  })

  it('覆盖消息、工具、审批、询问、计划、群聊、用量、转向及子聊天事件', () => {
    const ref = { current: 'a1' } as { current: string; group?: boolean; groupSeen?: boolean; reuseNext?: boolean; groupEnded?: boolean }
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    }

    emit('token', { delta: 'hello' })
    emit('reasoning', { delta: 'think' })
    emit('system_prompt', { content: 'system' })
    emit('tool_stream', { id: 't1', name: 'run_shell', delta: 'npm ' })
    emit('tool_call', { id: 't1', name: 'run_shell', arguments: 'npm test' })
    emit('tool_result', { id: 't1', result: 'ok', elapsedMs: 12 })
    emit('display_file', { name: 'out.png', mime: 'image/png', path: '/out.png' })
    emit('approval_request', { approvalId: 'p1', name: 'run_shell', preview: 'npm test' })
    emit('approval_result', { approvalId: 'p1', action: 'approve' })
    emit('inquiry_request', { inquiryId: 'q1', question: 'Continue?', options: ['Yes'] })
    emit('inquiry_result', { inquiryId: 'q1', answer: 'Yes' })
    emit('plan', { plan: '1. test' })
    emit('todo', { todos: [{ status: 'pending', content: 'test' }] })
    emit('plan_approved', { file: 'plan.md' })
    // 群聊首位发言人:就地把占位气泡(a1)改成后端下发的持久 messageId(此处仍为 a1)并盖发言人身份。
    emit('group_speaker', { phase: 'start', slug: 'xyra', name: 'Xyra', round: 1, messageId: 'a1' })
    emit('group_speaker', { phase: 'end', slug: 'xyra', round: 1, messageId: 'a1' })
    emit('group_voting')
    emit('group_vote', { round: 1, endCount: 1, total: 2, votes: [] })
    emit('group_ended', { rounds: 1, reason: 'vote' })
    emit('usage', { prompt: 100, total: 25 })
    emit('turn_boundary', { finalizedAssistantId: ref.current, finalizedContent: 'final', userMessages: [{ id: 'u2', content: 'steer' }], newAssistantId: 'a2' })
    emit('subchat', { id: 'sub1', kind: 'subagent', title: 'Worker' })
    emit('subagent', { subId: 'sub1', phase: 'start', label: 'Worker' })
    emit('subagent', { subId: 'sub1', phase: 'token', delta: 'work' })
    emit('subagent', { subId: 'sub1', phase: 'tool', name: 'read_file', preview: 'a.ts' })
    emit('subagent', { subId: 'sub1', phase: 'done' })

    const state = useApp.getState()
    const first = state.messagesBySession.s1.find((m) => m.id === 'a1')!
    expect(first).toMatchObject({ content: 'final', reasoning: 'think', systemPrompt: 'system', planProposal: '1. test' })
    expect(first.toolEvents?.[0]).toMatchObject({ id: 't1', done: true, result: 'ok' })
    expect(first.approvals?.[0].status).toBe('approved')
    expect(first.inquiries?.[0]).toMatchObject({ status: 'answered', answer: 'Yes' })
    expect(state.configBySession.s1.planMode).toBe(false)
    expect(state.groupVoting.s1).toBe(false)
    expect(state.usageBySession.s1).toMatchObject({ ctx: 100, live: 25 })
    expect(ref.current).toBe('a2')
    expect(state.subChatsBySession.s1[0]).toMatchObject({ id: 'sub1', streaming: false })
    expect(state.subChatsBySession.s1[0].segs).toHaveLength(2)
  })

  it('子代理续用:同一 subId 的第二轮写进新气泡,追问也画出来,第一轮原样不动', () => {
    const emit = (type: string, payload: any) => useApp.getState().reduceEvent('s1', 'r1', { current: 'a1' }, { seq: 1, type, payload } as AgentRunEvent)
    const first = 'delegate:c1'
    const second = 'delegate:c1:t2'
    emit('subchat', { id: 'c1', kind: 'subagent', sessionId: 'c1', title: 'Worker' })
    emit('subagent', { subId: 'c1', sessionId: 'c1', phase: 'start', label: 'Worker', messageId: first, task: 'task one' })
    emit('subagent', { subId: 'c1', phase: 'token', delta: 'first answer' })
    emit('subagent', { subId: 'c1', phase: 'done' })
    emit('subagent', { subId: 'c1', sessionId: 'c1', phase: 'start', label: 'Worker', messageId: second, task: 'follow up', userMessageId: 'u2' })
    expect(useApp.getState().subChatsBySession.s1.find((x) => x.id === 'c1')).toMatchObject({ streaming: true })
    emit('subagent', { subId: 'c1', phase: 'token', delta: 'second answer' })
    emit('subagent', { subId: 'c1', phase: 'done' })
    const messages = useApp.getState().messagesBySession.c1
    expect(messages.map((m) => [m.id, m.role, m.content])).toEqual([
      [first, 'assistant', 'first answer'],
      ['u2', 'user', 'follow up'],
      [second, 'assistant', 'second answer'],
    ])
    expect(messages.find((m) => m.id === second)?.status).toBe('done')
    expect(useApp.getState().subChatsBySession.s1.find((x) => x.id === 'c1')?.segs.map((seg) => (seg as any).text)).toEqual(['first answer', 'second answer'])
  })

  it('run 收尾(done / error)把本 run 挂在**更早段**上的待批审批与询问一并置过期,别的 run 的不碰', () => {
    const pend = (id: string, runId: string) => ({ approvalId: id, runId, name: 'run_bash', preview: `$ ${id}`, status: 'pending' as const })
    for (const terminal of ['done', 'error'] as const) {
      useApp.setState({
        runningBySession: { s1: 'r1' },
        messagesBySession: { s1: [
          { ...assistant(), id: 'seg1', status: 'done', approvals: [pend('early', 'r1'), pend('child', 'r-other')],
            inquiries: [{ inquiryId: 'q-early', runId: 'r1', question: '?', options: [], status: 'pending' }] },
          { ...assistant(), id: 'a1' },
        ] },
      })
      useApp.getState().reduceEvent('s1', 'r1', { current: 'a1' }, { seq: 1, type: terminal, payload: terminal === 'done' ? { content: 'ok' } : { error: 'boom' } } as AgentRunEvent)
      const seg1 = useApp.getState().messagesBySession.s1.find((m) => m.id === 'seg1')!
      expect(seg1.approvals?.map((a) => [a.approvalId, a.status]), terminal).toEqual([['early', 'expired'], ['child', 'pending']])
      expect(seg1.inquiries?.[0].status, terminal).toBe('expired')
    }
  })

  it('挂起的调用:占位结果标 parked,切段之后迟到的真结果回填**原来那段**的工具卡', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    emit('tool_call', { id: 'pk1', name: 'run_bash', arguments: '{"command":"npm publish"}' })
    emit('tool_result', { id: 'pk1', name: 'run_bash', result: 'Waiting…', parked: true })
    emit('approval_request', { approvalId: 'pa1', name: 'run_bash', preview: '$ npm publish', toolCallId: 'pk1' })
    let a1 = useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')!
    expect(a1.toolEvents?.[0]).toMatchObject({ id: 'pk1', parked: true, done: true })
    expect(a1.approvals?.[0]).toMatchObject({ toolCallId: 'pk1', status: 'pending' })
    emit('turn_boundary', { finalizedAssistantId: 'a1', finalizedContent: '', userMessages: [{ id: 'u9', content: '<approval_update>\n[approved] run_bash (call pk1) — $ npm publish\n</approval_update>' }], newAssistantId: 'a2' })
    expect(ref.current).toBe('a2')
    // 拍板时 run 已切到 a2:结果事件也得找回挂在 a1 上的那张卡,不然它会一直留在托盘里
    emit('approval_result', { approvalId: 'pa1', action: 'approve' })
    expect(useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')?.approvals?.[0].status).toBe('approved')
    emit('tool_result', { id: 'pk1', name: 'run_bash', result: 'published' })
    a1 = useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')!
    expect(a1.toolEvents?.[0]).toMatchObject({ id: 'pk1', result: 'published', parked: undefined })
    expect(useApp.getState().messagesBySession.s1.find((m) => m.id === 'a2')?.toolEvents ?? []).toHaveLength(0)
  })

  it('挂起的提问(10-23):切段之后才答,答案记回**原来那段**的提问上(不然它一直挂在卡片堆里,收尾时被判过期)', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    emit('tool_call', { id: 'qk1', name: 'ask_user', arguments: '{"question":"Q?"}' })
    emit('tool_result', { id: 'qk1', name: 'ask_user', result: 'Waiting…', parked: true })
    emit('inquiry_request', { inquiryId: 'qa1', question: 'Q?', options: ['a', 'b'], allowFreeText: true })
    emit('turn_boundary', { finalizedAssistantId: 'a1', finalizedContent: '', userMessages: [], newAssistantId: 'a2' })
    expect(ref.current).toBe('a2')
    emit('inquiry_result', { inquiryId: 'qa1', answer: 'b' })
    expect(useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')?.inquiries?.[0]).toMatchObject({ status: 'answered', answer: 'b' })
  })

  it('P1-K1 approval_request.remote:reducer 存清洗后的值(畸形调用方丢掉);本机审批没有 remote', () => {
    const ref = { current: 'a1' }
    const emit = (type: string, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type, payload } as AgentRunEvent)
    const UNIT = '0f8e8c1e-9b7a-4c55-9d3e-3a1b2c4d5e6f'
    emit('approval_request', { approvalId: 'rm1', name: 'run_bash', preview: '$ a', remote: { via: 'tunnel', callerUnit: UNIT, callerKind: 'phone', callerName: 'Pixel', marked: true, html: '<b>' } })
    emit('approval_request', { approvalId: 'rm2', name: 'run_bash', preview: '$ b', remote: { via: 'lan', callerUnit: UNIT, callerKind: 'phone', callerName: 'Spoof' } })
    emit('approval_request', { approvalId: 'rm3', name: 'run_bash', preview: '$ c', remote: 'tunnel' })
    emit('approval_request', { approvalId: 'rm4', name: 'run_bash', preview: '$ d' })
    const byId = Object.fromEntries((useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')!.approvals || []).map((a) => [a.approvalId, a]))
    expect(byId.rm1.remote).toEqual({ via: 'tunnel', callerUnit: UNIT, callerKind: 'phone', callerName: 'Pixel' })
    expect(byId.rm2.remote).toEqual({ via: 'lan' })
    expect('remote' in byId.rm3).toBe(false)
    expect('remote' in byId.rm4).toBe(false)
  })

  it('status llm_call 落 live(sending→accepted 续用 since);首帧/工具/收尾即清', () => {
    const ref = { current: 'a1' }
    let seq = 0
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: ++seq, type, payload } as AgentRunEvent)
    }
    const msg = () => useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')!
    emit('status', { phase: 'llm_call', stage: 'sending', iteration: 0, bytes: 300_000 })
    expect(msg().live).toMatchObject({ phase: 'sending', bytes: 300_000 })
    const since = msg().live!.since
    emit('status', { phase: 'llm_call', stage: 'accepted', iteration: 0, bytes: 300_000, uploadMs: 1200 })
    expect(msg().live).toMatchObject({ phase: 'accepted', uploadMs: 1200, since }) // 已送达仍算同一次等待
    emit('reasoning', { delta: '…' })
    expect(msg().live).toBeUndefined() // 首帧到 → 清
    emit('status', { phase: 'llm_call', stage: 'sending', iteration: 1, bytes: 10 })
    expect(msg().live?.phase).toBe('sending')
    emit('tool_call', { id: 't9', name: 'run_bash', arguments: '{}' })
    expect(msg().live).toBeUndefined() // 工具开跑 → 清
    emit('status', { phase: 'llm_call', stage: 'sending', iteration: 2, bytes: 10 })
    emit('done', { content: 'ok' })
    expect(msg().live).toBeUndefined() // 收尾 → 清
    expect(msg().status).toBe('done')
  })

  // 10-07 反馈 dbb04870:主模型没有图像输入,observe_ui 的截图在转成文字,36s 没有事件、界面不动。
  it('status describing_images 落 live(start)→ done 清掉;随后的 llm_call 重新计时;转写途中中止也清', () => {
    const ref = { current: 'a1' }
    let seq = 0
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: ++seq, type, payload } as AgentRunEvent)
    }
    const msg = () => useApp.getState().messagesBySession.s1.find((m) => m.id === 'a1')!
    emit('tool_call', { id: 't1', name: 'observe_ui', arguments: '{}' })
    emit('tool_result', { id: 't1', name: 'observe_ui', result: 'ok' })
    emit('status', { phase: 'describing_images', stage: 'start', count: 2, iteration: 3 })
    expect(msg().live).toMatchObject({ phase: 'describing', images: 2 })
    emit('status', { phase: 'describing_images', stage: 'done', count: 2, iteration: 3, ok: true, elapsedMs: 36_000 })
    expect(msg().live).toBeUndefined()
    emit('status', { phase: 'llm_call', stage: 'sending', iteration: 4, bytes: 10 })
    expect(msg().live?.phase).toBe('sending') // 转写那段不算进「等模型」的已等待
    // done 不许误清别的阶段(乱序 / 重放)
    emit('status', { phase: 'describing_images', stage: 'done', count: 2, iteration: 3, ok: true })
    expect(msg().live?.phase).toBe('sending')
    emit('status', { phase: 'describing_images', stage: 'start', count: 0, iteration: 4 })
    expect(msg().live).toMatchObject({ phase: 'describing', images: 1 }) // 张数缺失 / 0 按 1 张画
    emit('error', { error: 'aborted', aborted: true })
    expect(msg().live).toBeUndefined()
  })

  it('shows compaction before completion and replaces the same operation on replay', () => {
    const ref = { current: 'a1' }
    const emit = (seq: number, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq, type: 'status', payload } as AgentRunEvent)
    const before = useApp.getState().messagesBySession.s1.length
    emit(1, { phase: 'compacting', operationId: 'compact-1', reason: 'idle', skippable: true, idleMinutes: 60 })
    expect(useApp.getState().messagesBySession.s1).toHaveLength(before + 1)
    expect(useApp.getState().messagesBySession.s1.at(-1)?.compaction).toMatchObject({ operationId: 'compact-1', status: 'running', skippable: true })
    const id = useApp.getState().messagesBySession.s1.at(-1)!.id
    emit(2, { phase: 'compaction_skipped', operationId: 'compact-1', reason: 'idle', byUser: true })
    emit(3, { phase: 'compacting', operationId: 'compact-1', reason: 'idle', skippable: true })
    expect(useApp.getState().messagesBySession.s1).toHaveLength(before + 1)
    expect(useApp.getState().messagesBySession.s1.at(-1)).toMatchObject({ id, compaction: { status: 'skipped', skippable: false } })
  })

  it.each(['compacted', 'compaction_failed'] as const)('keeps required compaction non-skippable and settles %s in place', (phase) => {
    const ref = { current: 'a1' }
    const emit = (seq: number, payload: Record<string, unknown>) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq, type: 'status', payload } as AgentRunEvent)
    emit(1, { phase: 'compacting', operationId: 'required', reason: 'overflow', skippable: true })
    const notice = useApp.getState().messagesBySession.s1.at(-1)!
    expect(notice.compaction).toMatchObject({ status: 'running', skippable: false })
    emit(2, { phase, operationId: 'required', reason: 'overflow' })
    expect(useApp.getState().messagesBySession.s1.at(-1)).toMatchObject({ id: notice.id, timestamp: notice.timestamp,
      compaction: { status: phase === 'compacted' ? 'completed' : 'failed', skippable: false } })
  })

  it('settles an unfinished compaction action when the run is stopped', () => {
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'status', payload: { phase: 'compacting', operationId: 'pending', reason: 'idle', skippable: true } })
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 2, type: 'error', payload: { aborted: true, message: 'Stopped' } })
    expect(useApp.getState().messagesBySession.s1.find(m => m.compaction)?.compaction).toMatchObject({ status: 'aborted', skippable: false })
  })

  it('usage 事件存 runCost/costLimit,越 80% 提示一次;status compacted 落一条系统提示', () => {
    const ref = { current: 'a1' }
    let seq = 0 // per-run 单调:compacted/costwarn 的消息 id 掺 seq 防撞
    const emit = (type: string, payload: Record<string, unknown> = {}) => {
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: ++seq, type, payload } as AgentRunEvent)
    }
    // activeId 指向别的会话:警告必须落进产生事件的 s1,不是用户正看的会话
    useApp.setState({ activeId: 'other' })

    emit('usage', { prompt: 100, total: 25, costTotal: 500, costLimit: 20000 })
    expect(useApp.getState().usageBySession.s1).toMatchObject({ runCost: 500, costLimit: 20000 })
    const before = useApp.getState().messagesBySession.s1.length

    // 越过 80% 阈值 → s1 流里落系统提示一次;再涨不重复提示
    emit('usage', { prompt: 100, total: 25, costTotal: 16_500, costLimit: 20000 })
    const afterWarn = useApp.getState().messagesBySession.s1
    expect(afterWarn.length).toBe(before + 1)
    expect(afterWarn[afterWarn.length - 1]).toMatchObject({ role: 'system' })
    expect(afterWarn[afterWarn.length - 1].content).toContain('cost.nearCap')
    expect(useApp.getState().messagesBySession.other).toBeUndefined()
    emit('usage', { prompt: 100, total: 25, costTotal: 17_000, costLimit: 20000 })
    expect(useApp.getState().messagesBySession.s1.length).toBe(before + 1)

    // context_info 整包落存(H5/H8/B2)
    emit('status', { phase: 'context_info', ctxWindow: 272000, ctxWindowSource: 'family', sections: [{ k: 'skills', tokens: 1200 }], files: ['/p/AGENTS.md'], filesTruncated: true, historyCount: 8, historyTokens: 4200, thinkingRequested: 'high', thinkingEffective: 'medium' })
    expect(useApp.getState().ctxInfoBySession.s1).toMatchObject({
      ctxWindow: 272000, ctxWindowSource: 'family', filesTruncated: true, historyCount: 8, historyTokens: 4200,
      thinkingRequested: 'high', thinkingEffective: 'medium',
    })
    expect(useApp.getState().ctxInfoBySession.s1.sections[0]).toEqual({ k: 'skills', tokens: 1200 })
    // 触发线(设置里的自动压缩百分比算进去之后的值)跟着存;关了 LLM 压缩 / 老引擎不发 → 不存,弹层那行不显示
    expect(useApp.getState().ctxInfoBySession.s1.compactAt).toBeUndefined()
    emit('status', { phase: 'context_info', ctxWindow: 1_000_000, ctxWindowSource: 'family', compactAt: 300_000, compactionEnabled: true })
    expect(useApp.getState().ctxInfoBySession.s1.compactAt).toBe(300_000)
    emit('status', { phase: 'context_info', ctxWindow: 1_000_000, ctxWindowSource: 'family', compactAt: 300_000, compactionEnabled: false })
    expect(useApp.getState().ctxInfoBySession.s1.compactAt).toBeUndefined()

    // 自动压缩提示:机械档带 savedChars;compacting 阶段不落消息;forced+fallback 用机械措辞不谎称摘要
    emit('status', { phase: 'compacting', forced: true, iteration: 2 })
    expect(useApp.getState().messagesBySession.s1.length).toBe(before + 1)
    emit('status', { phase: 'compacted', savedChars: 1234, iteration: 2 })
    let msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1]).toMatchObject({ role: 'system', content: 'ctx.compacted.auto' })
    emit('status', { phase: 'compacted', forced: true, iteration: 3 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.compacted.forced')
    emit('status', { phase: 'compacted', forced: true, fallback: true, savedChars: 99, iteration: 4 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.compacted.auto')
    // 上游拒收超长输入后的压缩重试(reason=overflow)用自己的措辞;别的 reason 仍是 forced 文案
    emit('status', { phase: 'compacted', forced: true, reason: 'overflow', persisted: true, iteration: 5 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.compacted.overflow')
    emit('status', { phase: 'compacted', forced: true, reason: 'threshold', persisted: false, iteration: 6 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.compacted.forced')
    // 10-26:摘要失败后兜底丢了最早的几条 → 照实说丢了几条;压缩后仍超成本封顶、按真实窗口照发 → 说费用会更高
    emit('status', { phase: 'compacted', forced: true, fallback: true, savedChars: 0, trimmed: 7, iteration: 7 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.compacted.trimmed')
    emit('status', { phase: 'context_over_budget', warning: 'context_over_budget', estTokens: 290_000, budgetTokens: 272_000, windowTokens: 1_000_000, iteration: 8 })
    msgs = useApp.getState().messagesBySession.s1
    expect(msgs[msgs.length - 1].content).toBe('ctx.overBudget')

    // 压缩后的占用当场落到进度环(09-20:此前要等压缩后那次模型调用跑完才来 usage,环停在压缩前);没变小 → 不动;下一条 usage 用实测值校正
    emit('usage', { prompt: 36_956, total: 100 })
    emit('status', { phase: 'compaction_budget', iteration: 6, beforeTokens: 36_956, afterTokens: 36_990, changed: false })
    expect(useApp.getState().usageBySession.s1.ctx).toBe(36_956)
    emit('status', { phase: 'compaction_budget', iteration: 6, beforeTokens: 36_956, afterTokens: 13_379, changed: true })
    expect(useApp.getState().usageBySession.s1).toMatchObject({ ctx: 13_379, live: 100 })
    emit('usage', { prompt: 12_722, total: 200 })
    expect(useApp.getState().usageBySession.s1.ctx).toBe(12_722)
  })

  it('done 与 error 正确收尾并过期未决操作', () => {
    useApp.setState({
      messagesBySession: { s1: [{ ...assistant(), approvals: [{ approvalId: 'p', runId: 'r1', name: 'x', arguments: '', preview: '', status: 'pending' }], inquiries: [{ inquiryId: 'q', runId: 'r1', question: '?', options: [], status: 'pending' }] }] },
    })
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'done', payload: { content: 'done' } })
    expect(useApp.getState().messagesBySession.s1[0]).toMatchObject({ content: 'done', status: 'done' })
    expect(useApp.getState().messagesBySession.s1[0].approvals?.[0].status).toBe('expired')
    expect(useApp.getState().runningBySession.s1).toBeUndefined()

    useApp.setState({ messagesBySession: { s1: [assistant()] }, runningBySession: { s1: 'r2' } })
    useApp.getState().reduceEvent('s1', 'r2', ref, { seq: 2, type: 'error', payload: { error: 'boom' } })
    expect(useApp.getState().messagesBySession.s1[0]).toMatchObject({ status: 'error', error: 'boom' })
    expect(useApp.getState().runningBySession.s1).toBeUndefined()
  })

  it('额度拦截发生在旧读取在途时，读完后再刷新一次预支状态', async () => {
    const quota = (weeklyUsed: number) => ({ status: 200, json: { dailyLimit: -1, weeklyLimit: 2000, weeklyRemaining: 0, weeklyUsed } })
    let finishFirst!: (value: ReturnType<typeof quota>) => void
    const first = new Promise<ReturnType<typeof quota>>((resolve) => { finishFirst = resolve })
    const accountQuota = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(quota(2400))
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { tangu: { accountQuota }, dispatchEvent })
    try {
      const ref = { current: 'a1' }
      useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'done', payload: { content: 'done' } })
      useApp.setState({ messagesBySession: { s1: [assistant()] }, runningBySession: { s1: 'r2' } })
      useApp.getState().reduceEvent('s1', 'r2', ref, { seq: 2, type: 'error', payload: { error: 'token_quota_exceeded' } })
      expect(accountQuota).toHaveBeenCalledTimes(1)
      finishFirst(quota(2399))
      await vi.advanceTimersByTimeAsync(0)
      expect(accountQuota).toHaveBeenCalledTimes(2)
      expect(dispatchEvent).toHaveBeenLastCalledWith(expect.objectContaining({ detail: quota(2400).json }))
    } finally { vi.unstubAllGlobals() }
  })

  it('done 带 toolOffsets:引擎丢掉的流式正文撤下、收尾提示补上;旧引擎不带锚点则直播段不动', () => {
    // 复现 09-15 截图:两轮工具后末轮不带 tools,DeepSeek 把 read_session 手写成 DSML 流上屏,引擎丢弃后只落停止说明。
    const dsml = '<｜｜DSML｜｜tool_calls> <｜｜DSML｜｜invoke name="read_session"> <｜｜DSML｜｜parameter name="session_id" string="true">x</｜｜DSML｜｜parameter> </｜｜DSML｜｜invoke> </｜｜DSML｜｜tool_calls>'
    const final = '(模型把工具调用写成了正文、未被执行,该段已丢弃。) > ⚠️ 已达到最大循环轮数(3 轮)'
    const replay = (runId: string, done: Record<string, unknown>) => {
      useApp.setState({ messagesBySession: { s1: [assistant()] }, runningBySession: { s1: runId } })
      const ref = { current: 'a1' }
      const emit = (seq: number, type: string, payload: unknown) => useApp.getState().reduceEvent('s1', runId, ref, { seq, type, payload } as AgentRunEvent)
      emit(1, 'tool_call', { id: 't1', name: 'read_file', arguments: '{}' })
      emit(2, 'tool_result', { id: 't1', name: 'read_file', result: 'ok' })
      emit(3, 'tool_call', { id: 't2', name: 'view_image', arguments: '{}' })
      emit(4, 'tool_result', { id: 't2', name: 'view_image', result: 'ok' })
      emit(5, 'token', { delta: dsml.slice(0, 30) })
      emit(6, 'token', { delta: dsml.slice(30) })
      emit(7, 'done', done)
      return useApp.getState().messagesBySession.s1[0]
    }
    const settled = replay('r1', { content: final, toolOffsets: [{ id: 't1', offset: 0 }, { id: 't2', offset: 0 }] })
    expect(settled.segments).toEqual([{ t: 'tools', ids: ['t1', 't2'] }, { t: 'text', text: final }])
    expect(settled.content).toBe(final)
    const legacy = replay('r2', { content: final })
    expect(legacy.segments).toEqual([{ t: 'tools', ids: ['t1', 't2'] }, { t: 'text', text: dsml }])
  })

  it('status/llm_retry 设置重试横幅,流恢复(token 等)即自清', () => {
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'status', payload: { phase: 'llm_retry', attempt: 2, max: 3, waitMs: 3000, error: 'fetch failed' } } as AgentRunEvent)
    expect(useApp.getState().llmRetryBySession.s1).toMatchObject({ attempt: 2, max: 3, waitMs: 3000, error: 'fetch failed' })
    // 其他 status(如 generating)不清横幅——重试等待期引擎不会发别的事件,防御性保持。
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 2, type: 'status', payload: { phase: 'generating' } } as AgentRunEvent)
    expect(useApp.getState().llmRetryBySession.s1).toBeTruthy()
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 3, type: 'token', payload: { delta: 'hi' } } as AgentRunEvent)
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
  })

  it('status/llm_retry 带 overload → 横幅记下「服务繁忙」', () => {
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'status', payload: { phase: 'llm_retry', attempt: 1, max: 6, waitMs: 1000, overload: true } } as AgentRunEvent)
    expect(useApp.getState().llmRetryBySession.s1).toMatchObject({ phase: 'retry', attempt: 1, max: 6, overload: true })
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 2, type: 'status', payload: { phase: 'llm_retry', attempt: 1, max: 3, waitMs: 1000 } } as AgentRunEvent)
    expect(useApp.getState().llmRetryBySession.s1?.overload).toBeUndefined()
  })

  it('status/llm_wait_network 进「网络已断开」,llm_network_back 撤掉;漏了 back 时下一次 llm_call 也撤掉', () => {
    const ref = { current: 'a1' }
    const ev = (seq: number, payload: any) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq, type: 'status', payload } as AgentRunEvent)
    ev(1, { phase: 'llm_wait_network', since: 1234, stage: 'request', error: 'fetch failed' })
    expect(useApp.getState().llmRetryBySession.s1).toMatchObject({ phase: 'wait_network', since: 1234, error: 'fetch failed' })
    ev(2, { phase: 'generating' }) // 别的 status 不撤
    expect(useApp.getState().llmRetryBySession.s1?.phase).toBe('wait_network')
    ev(3, { phase: 'llm_network_back', since: 1234, waitedMs: 5000 })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
    ev(4, { phase: 'llm_wait_network', since: 2000 })
    ev(5, { phase: 'llm_call', stage: 'sending', bytes: 100 })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
    // 「几秒后重试」的倒计时也是:重发的 llm_call 一到就撤,不挂到首帧
    ev(6, { phase: 'llm_retry', attempt: 1, max: 3, waitMs: 1000 })
    expect(useApp.getState().llmRetryBySession.s1?.phase).toBe('retry')
    ev(7, { phase: 'llm_call', stage: 'sending', bytes: 100 })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
  })

  it('重试 / 等网横幅不被等待期间的无关事件撤掉(如回答了挂起的提问),流恢复或 run 终态才撤', () => {
    const ref = { current: 'a1' }
    const re = (seq: number, type: string, payload: any) => useApp.getState().reduceEvent('s1', 'r1', ref, { seq, type, payload } as AgentRunEvent)
    // 普通重试横幅:无关事件不撤,流恢复(推理 / 工具调用 / 正文)才撤
    re(1, 'status', { phase: 'llm_retry', attempt: 1, max: 3, waitMs: 1000 })
    re(2, 'inquiry_result', { inquiryId: 'q2', answer: 'ok' })
    expect(useApp.getState().llmRetryBySession.s1?.phase).toBe('retry')
    re(3, 'reasoning', { delta: 'thinking' })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
    re(4, 'status', { phase: 'llm_retry', attempt: 2, max: 3, waitMs: 2000 })
    re(5, 'tool_call', { id: 't1', name: 'read_file', args: {} })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
    // 「网络已断开」同样:回答提问不撤,run 终态撤
    re(6, 'status', { phase: 'llm_wait_network', since: 1 })
    re(7, 'inquiry_result', { inquiryId: 'q1', answer: 'ok' })
    expect(useApp.getState().llmRetryBySession.s1?.phase).toBe('wait_network')
    re(8, 'error', { error: 'aborted', aborted: true, content: '' })
    expect(useApp.getState().llmRetryBySession.s1).toBeUndefined()
  })

  it('turn_boundary 的 finalizedId 不匹配时回退到 assistantRef,不孤立气泡也不丢身份', () => {
    // 乐观气泡 a1 带 agent 身份;后端给了一个列表里没有的 finalizedAssistantId(模拟 id 不一致)。
    useApp.setState({ messagesBySession: { s1: [{ ...assistant(), agentId: 'qinche', agentName: '秦彻' }] } })
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, {
      seq: 1, type: 'turn_boundary',
      payload: { finalizedAssistantId: 'server-mismatch', finalizedContent: 'reply', newAssistantId: 'a2' },
    } as AgentRunEvent)
    const list = useApp.getState().messagesBySession.s1
    // a1 被收尾(非孤立的「思考中」),新段 a2 继承 秦彻 身份(非退回 TANGU)。
    expect(list.find((m) => m.id === 'a1')).toMatchObject({ content: 'reply', status: 'done' })
    expect(list.find((m) => m.id === 'a2')).toMatchObject({ agentId: 'qinche', agentName: '秦彻', status: 'streaming' })
    expect(ref.current).toBe('a2')
  })

  it('会话配置 action 显式作用于目标 session，而非全局 activeId', () => {
    useApp.setState({ activeId: 's1', configBySession: { s1: { planMode: false }, s2: { planMode: false } } })
    useApp.getState().setSessionPlanMode(true, 's2')
    expect(useApp.getState().configBySession.s1.planMode).toBe(false)
    expect(useApp.getState().configBySession.s2.planMode).toBe(true)
  })

  // steer 等待区:入队不上屏,turn_boundary 注入才进对话;run 终结余量回填输入框。
  it('turn_boundary 注入把等待区消息移入对话,附件随注入迁移(事件只带 id/content)', () => {
    const att = [{ name: 'p.png', mimeType: 'image/png', data: 'x', size: 1 }]
    useApp.setState({ steerPendingBySession: { s1: [{ id: 'u2', text: 'steer', attachments: att }] } })
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, {
      seq: 1, type: 'turn_boundary',
      payload: { finalizedAssistantId: 'a1', finalizedContent: 'seg A', userMessages: [{ id: 'u2', content: 'steer' }], newAssistantId: 'a2' },
    } as AgentRunEvent)
    const st = useApp.getState()
    expect(st.steerPendingBySession.s1).toHaveLength(0)
    expect(st.messagesBySession.s1.find((m) => m.id === 'u2')).toMatchObject({ role: 'user', content: 'steer', attachments: att })
  })

  // Codex 评审 #1:turn_boundary(SSE)可能抢在 steer POST 响应前到达。
  it('steerAcceptPatch:消息已上屏或 run 已易主 → 不进等待区;↑ 历史始终记', async () => {
    const { steerAcceptPatch } = await import('../tangu/store/tanguSlice')
    const base = { runningBySession: { s1: 'r1' }, steerPendingBySession: {}, steerSentBySession: {} }
    // 正常:进等待区 + 记历史
    const ok = steerAcceptPatch({ ...base, messagesBySession: {} } as any, 's1', 'r1', { id: 'u9', text: 'hi' })
    expect((ok.steerPendingBySession as any).s1).toHaveLength(1)
    expect((ok.steerSentBySession as any).s1).toEqual(['hi'])
    // 已上屏(注入抢先):只记历史
    const raced = steerAcceptPatch({ ...base, messagesBySession: { s1: [{ id: 'u9', role: 'user', content: 'hi', status: 'done', timestamp: 1 } as any] } } as any, 's1', 'r1', { id: 'u9', text: 'hi' })
    expect(raced.steerPendingBySession).toBeUndefined()
    expect((raced.steerSentBySession as any).s1).toEqual(['hi'])
    // run 已易主/终结:只记历史
    const ended = steerAcceptPatch({ ...base, runningBySession: {}, messagesBySession: {} } as any, 's1', 'r1', { id: 'u9', text: 'hi' })
    expect(ended.steerPendingBySession).toBeUndefined()
  })

  it('returns unconsumed panel steers and attachments to their own draft on stop', async () => {
    const { useComposerDrafts, panelDraftKey } = await import('../views/chat2/composerDrafts')
    const key = panelDraftKey('doc', 's1')
    const attachments = [{ name: 'p.png', mimeType: 'image/png', data: 'x', size: 1 }]
    useApp.setState({ steerPendingBySession: { s1: [
      { id: 'u1', text: 'panel', attachments, panelDraftKey: key }, { id: 'u2', text: 'main' },
    ] }, runControlBySession: { s1: { paused: true } } })
    try {
      useApp.getState().reduceEvent('s1', 'r1', { current: 'a1' }, { seq: 1, type: 'error', payload: { error: 'aborted', aborted: true } } as AgentRunEvent)
      expect(useComposerDrafts.getState()[key]).toMatchObject({ text: 'panel', attachments })
      expect(useComposerDrafts.getState().s1).toMatchObject({ text: 'main', attachments: [] })
      expect(useApp.getState().steerRestoreBySession.s1).toBeUndefined()
    } finally { useComposerDrafts.setState({}, true) }
  })

  it('run 终结时未注入的插话回填输入框;迟到的旧 run 终结不碰新 run 的等待区', () => {
    useApp.setState({ steerPendingBySession: { s1: [{ id: 'u9', text: '还没送达' }] } })
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'error', payload: { error: 'aborted', aborted: true } } as AgentRunEvent)
    let st = useApp.getState()
    expect(st.steerPendingBySession.s1).toHaveLength(0)
    expect(st.steerRestoreBySession.s1).toBe('还没送达')
    // 新 run r2 活跃、等待区有 r2 的插话;旧 run r1 的终结事件迟到 → 守卫拦下,不许清 r2 的队列。
    useApp.setState({ runningBySession: { s1: 'r2' }, steerPendingBySession: { s1: [{ id: 'u10', text: '新 run 的' }] }, steerRestoreBySession: {} })
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 2, type: 'error', payload: { error: 'aborted', aborted: true } } as AgentRunEvent)
    st = useApp.getState()
    expect(st.steerPendingBySession.s1).toHaveLength(1)
    expect(st.steerRestoreBySession.s1).toBeUndefined()
  })

  it('plan_approved auto=true → 该 run done 后自动发起执行(合成用户消息)', () => {
    const sendMock = vi.fn<AppState['send']>(async () => true)
    useApp.setState({ send: sendMock })
    const ref = { current: 'a1' }
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 1, type: 'plan_approved', payload: { auto: true } } as AgentRunEvent)
    useApp.getState().reduceEvent('s1', 'r1', ref, { seq: 2, type: 'done', payload: { content: '计划稿' } } as AgentRunEvent)
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0][0]).toBe('plan.autoKickoff') // tr 桩原样回 key
    expect(sendMock.mock.calls[0][5]).toBe('s1')
    // 不带 auto 的批准绝不自动开工
    useApp.setState({ runningBySession: { s1: 'r3' }, messagesBySession: { s1: [assistant()] } })
    useApp.getState().reduceEvent('s1', 'r3', ref, { seq: 3, type: 'plan_approved', payload: {} } as AgentRunEvent)
    useApp.getState().reduceEvent('s1', 'r3', ref, { seq: 4, type: 'done', payload: { content: 'x' } } as AgentRunEvent)
    expect(sendMock).toHaveBeenCalledTimes(1)
    // Codex 评审 #4:auto 标记按 runId 记——计划 run 被打断(error→endRun)后标记必须作废,
    // 该会话后续无关 run 的 done 不许莫名「自动开始执行」。
    useApp.setState({ runningBySession: { s1: 'r5' }, messagesBySession: { s1: [assistant()] } })
    useApp.getState().reduceEvent('s1', 'r5', ref, { seq: 5, type: 'plan_approved', payload: { auto: true } } as AgentRunEvent)
    useApp.getState().reduceEvent('s1', 'r5', ref, { seq: 6, type: 'error', payload: { error: 'aborted', aborted: true } } as AgentRunEvent)
    useApp.setState({ runningBySession: { s1: 'r6' }, messagesBySession: { s1: [assistant()] } })
    useApp.getState().reduceEvent('s1', 'r6', ref, { seq: 7, type: 'done', payload: { content: 'y' } } as AgentRunEvent)
    expect(sendMock).toHaveBeenCalledTimes(1) // 仍是最初那一次,泄漏=会变 2
  })
})

// /compact 进度条:百分比是客户端估算(接口一次性返回),所以真正会坏的是生命周期——
// 起步不为 0、自己走到 100 骗人、完成后不撤(条子永远挂在流末尾)、失败路径漏掉收尾。
const compactMock = vi.hoisted(() => vi.fn())
const createSessionMock = vi.hoisted(() => vi.fn())
const startRunMock = vi.hoisted(() => vi.fn())
const restoreCpMock = vi.hoisted(() => vi.fn())
const deleteMsgsMock = vi.hoisted(() => vi.fn())
const branchMock = vi.hoisted(() => vi.fn())
const listMsgsMock = vi.hoisted(() => vi.fn())
const updateSessionMock = vi.hoisted(() => vi.fn((..._a: unknown[]) => Promise.resolve({})))
const patchConfigMock = vi.hoisted(() => vi.fn((..._a: unknown[]) => Promise.resolve({})))
vi.mock('../services/backendService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  compactSession: (...a: unknown[]) => compactMock(...a),
  createSession: (...a: unknown[]) => createSessionMock(...a),
  putSessionConfig: () => Promise.resolve({}),
  updateSession: (...a: unknown[]) => updateSessionMock(...a),
  patchSessionConfig: (...a: unknown[]) => patchConfigMock(...a),
  restoreCheckpoint: (...a: unknown[]) => restoreCpMock(...a),
  deleteMessages: (...a: unknown[]) => deleteMsgsMock(...a),
  branchSession: (...a: unknown[]) => branchMock(...a),
  listMessages: (...a: unknown[]) => listMsgsMock(...a),
}))
const resolveApprovalMock = vi.hoisted(() => vi.fn())
const resolveInquiryMock = vi.hoisted(() => vi.fn())
vi.mock('../services/agentRunService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  startRun: (...a: unknown[]) => startRunMock(...a),
  resolveApproval: (...a: unknown[]) => resolveApprovalMock(...a),
  resolveInquiry: (...a: unknown[]) => resolveInquiryMock(...a),
}))

// 托盘里同一项被点了两下:第二下必然 410(引擎第一次兑现就先发回执再回 200)。回执可能先到,那张早已是
// 「已批准 / 已回答」—— 从前 410 分支无条件置「已过期」,把已送达的决定改判成没送达(评审 09-27)。
describe('兑现请求回 410 只动仍在等的项', () => {
  const msg = (apv: string, inq: string): UiMessage => ({
    id: 'm1', role: 'assistant', content: '', status: 'streaming', timestamp: 1,
    approvals: [{ approvalId: 'a1', runId: 'r1', name: 'run_bash', preview: '$ x', status: apv as 'pending' }],
    inquiries: [{ inquiryId: 'q1', runId: 'r1', question: '?', options: [], status: inq as 'pending', ...(inq === 'answered' ? { answer: 'yes' } : {}) }],
  })
  const state = () => useApp.getState().messagesBySession.s1[0]
  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({ tr: ((k: string) => k) as AppState['tr'], toast: () => {}, activeId: 's1' })
    resolveApprovalMock.mockReset()
    resolveInquiryMock.mockReset()
  })

  it('已批准 / 已回答的遇到 410 保持原状,且算送达(托盘不解锁重发)', async () => {
    useApp.setState({ messagesBySession: { s1: [msg('approved', 'answered')] } })
    resolveApprovalMock.mockResolvedValue({ ok: false, gone: true })
    resolveInquiryMock.mockResolvedValue({ ok: false, gone: true })
    // 12-19 起 410 回 'gone':仍是真值(托盘不解锁重发),但不算本端被接受,托盘不写「已批准」回执
    expect(await useApp.getState().decideApproval('m1', 'a1', 'approve')).toBe('gone')
    expect(await useApp.getState().answerInquiry('m1', 'q1', 'yes')).toBe('gone')
    expect(state().approvals?.[0].status).toBe('approved')
    expect(state().inquiries?.[0].status).toBe('answered')
  })

  it('还在等的遇到 410 → 置过期(原语义不变)', async () => {
    useApp.setState({ messagesBySession: { s1: [msg('pending', 'pending')] } })
    resolveApprovalMock.mockResolvedValue({ ok: false, gone: true })
    resolveInquiryMock.mockResolvedValue({ ok: false, gone: true })
    await useApp.getState().decideApproval('m1', 'a1', 'approve')
    await useApp.getState().answerInquiry('m1', 'q1', 'yes')
    expect(state().approvals?.[0].status).toBe('expired')
    expect(state().inquiries?.[0].status).toBe('expired')
  })

  it('审批没送达(网络错 / 超时 / 非 2xx)→ 返回 false,托盘据此解锁重试', async () => {
    useApp.setState({ messagesBySession: { s1: [msg('pending', 'pending')] } })
    resolveApprovalMock.mockRejectedValueOnce(new Error('Request timed out'))
    expect(await useApp.getState().decideApproval('m1', 'a1', 'approve')).toBe(false)
    resolveApprovalMock.mockResolvedValueOnce({ ok: false, gone: false })
    expect(await useApp.getState().decideApproval('m1', 'a1', 'approve')).toBe(false)
    resolveApprovalMock.mockResolvedValueOnce({ ok: true, gone: false })
    expect(await useApp.getState().decideApproval('m1', 'a1', 'approve')).toBe(true)
    expect(state().approvals?.[0].status).toBe('pending') // 状态只等引擎的 approval_result 改
  })
})

// 新会话必须**当场把模型写进会话**,而不是等用户显式选了才写:用户靠的是「上次用哪个下次还用哪个」
// (cfg.modelId),此时 newChatModel 是空的。不写进去 → 引擎按 profile.defaultModelId 建库 →
// 发送后药丸跳回默认模型,且第二轮真的换成默认模型跑(第二轮读会话自己的 model_id)。
describe('appStore.send 新会话固化模型', () => {
  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({
      tr: ((k: string) => k) as AppState['tr'],
      activeId: null,
      newChatModel: null, // 本次没有显式选 —— 全靠记忆
      cfg: { ...useApp.getState().cfg, modelId: 'remembered-model' },
      modelsResp: { models: [], defaultModelId: 'backend-default' } as unknown as AppState['modelsResp'],
    })
    createSessionMock.mockReset()
    startRunMock.mockReset()
    usePageStore.setState({ vaultRoot: null })
    // 建会话之后就够断言了;让 startRun 抛错在此收尾,免得拖进 SSE 订阅。
    startRunMock.mockRejectedValue(new Error('stop here'))
  })

  const created = (id: string, modelId: string | null) =>
    ({ id, title: 'New Chat', model_id: modelId, created_at: '', updated_at: '' })

  it('creates a plugin mode in the panel project without activating it in the main view', async () => {
    const onCreated = vi.fn()
    useApp.setState({ activeId: 'main', sessions: [
      { ...created('main', null), project_path: '/main' }, { ...created('side', null), project_path: '/side' },
    ] as AppState['sessions'] })
    createSessionMock.mockResolvedValue(created('mode', null))
    await useApp.getState().newModeSession('plugin:test', { activeId: 'side', created: onCreated })
    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ project_path: '/side', agent_config: { mode: 'plugin:test' } })
    expect(onCreated).toHaveBeenCalledWith('mode')
    expect(useApp.getState().activeId).toBe('main')
  })

  it('keeps explicit rejections editable and checks missing panel receipts by request id', async () => {
    const send = () => useApp.getState().send('question', [], undefined, undefined, undefined, 'side', false, true, { panelDraftKey: 'panel-key' })
    startRunMock.mockRejectedValueOnce(Object.assign(new Error('invalid'), { status: 400 }))
    expect(await send()).toBe(false)
    expect(useApp.getState().failedBySession.side).toBeUndefined()
    expect(await send()).toBe(true)
    expect(useApp.getState().failedBySession.side).toMatchObject([{
      uncertain: true, requestId: startRunMock.mock.calls[1][1].requestId, text: 'question',
    }])
  })

  it('does not send into a changed vault after panel creation returns', async () => {
    const onPanelCreated = vi.fn()
    usePageStore.setState({ vaultRoot: '/first' })
    createSessionMock.mockImplementationOnce(async () => {
      usePageStore.setState({ vaultRoot: '/second' })
      return created('other', null)
    })
    expect(await useApp.getState().send('check', [], undefined, undefined, undefined, null, false, false, { onPanelCreated })).toBe(false)
    expect(onPanelCreated).not.toHaveBeenCalled()
    expect(startRunMock).not.toHaveBeenCalled()
  })

  it('the panel creates its own session, even when the main view already has one', async () => {
    useApp.setState({ activeId: 'main', activeWorkspaceKey: 'folder' })
    const onPanelCreated = vi.fn()
    createSessionMock.mockResolvedValue(created('panel', 'model'))
    const send = () => useApp.getState().send('check', [], undefined, undefined, undefined, null, false, false, { onPanelCreated })

    // The run fails after creation. Keep the new id for a retry, and leave the main view untouched.
    expect(await send()).toBe(false)
    expect(onPanelCreated).toHaveBeenCalledWith('panel')
    expect(startRunMock.mock.calls[0][1]).toMatchObject({ sessionId: 'panel' })
    expect(useApp.getState()).toMatchObject({ activeId: 'main', activeWorkspaceKey: 'folder' })
    await useApp.getState().send('check', [], undefined, undefined, undefined, 'panel')
    expect(startRunMock.mock.calls[1][1]).toMatchObject({ sessionId: 'panel' })
    expect(createSessionMock).toHaveBeenCalledTimes(1)
    createSessionMock.mockRejectedValueOnce(new Error('offline'))
    expect(await send()).toBe(false)
    expect(onPanelCreated).toHaveBeenCalledTimes(1)
    expect(startRunMock).toHaveBeenCalledTimes(2)
    expect(useApp.getState().activeId).toBe('main')
  })

  it('没显式选模型时,建会话带上记忆的 cfg.modelId(而非留给引擎默认)', async () => {
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) =>
      Promise.resolve(created('s-new', init?.model_id ?? 'backend-default')))

    await useApp.getState().send('你好', [])

    expect(createSessionMock).toHaveBeenCalledTimes(1)
    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ model_id: 'remembered-model' })
    // 会话记录随之带上它 → 输入栏药丸(读 activeSession.model_id)不会跳回默认
    expect(useApp.getState().sessions.find((s) => s.id === 's-new')?.model_id).toBe('remembered-model')
    // 本轮真正发出去的也是同一个,三处同源
    expect(startRunMock.mock.calls[0]?.[1]).toMatchObject({ modelId: 'remembered-model' })
  })

  it('空态显式选过模型时以它为准(优先于记忆)', async () => {
    useApp.setState({ newChatModel: 'picked-model' })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) =>
      Promise.resolve(created('s-new', init?.model_id ?? 'backend-default')))

    await useApp.getState().send('你好', [])

    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ model_id: 'picked-model' })
    expect(startRunMock.mock.calls[0]?.[1]).toMatchObject({ modelId: 'picked-model' })
  })

  // 「+」/ /new / 输入栏的新会话按钮走 createInWorkspace:当场建会话。不带 model_id 的话引擎按它**启动时**读到的缺省模型落库,
  // 用户之后在会话里换过的模型要到重启才生效 —— 表现就是「新会话一直卡在同一个模型上」(用户 2026-10-13 实报)。
  it('newSession 当场建的会话也带上记忆的模型;空白新对话草稿里的 newChatModel 不算', async () => {
    useApp.setState({ desktopMode: 'managed', defaultWsDir: '/default', sessionMode: 'work', newChatModel: 'draft-pick' })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) =>
      Promise.resolve(created('s-plus', init?.model_id ?? 'engine-boot-default')))

    await useApp.getState().newSession()

    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ model_id: 'remembered-model', project_path: '/default' })
    expect(useApp.getState().sessions.find((x) => x.id === 's-plus')?.model_id).toBe('remembered-model')
  })

  // 等项目默认项的空当里焦点换到别的电脑(模型记忆随之换成那台的):回退模型要在等之前和 loc 一起定下(Codex 评审 10-14)
  it('newSession 等项目默认项期间模型记忆变了 → 仍用按下时的那个', async () => {
    useApp.setState({
      desktopMode: 'managed', defaultWsDir: '/default', sessionMode: 'work', newChatModel: null,
      ensureProjectSettings: async () => { useApp.setState((s) => ({ cfg: { ...s.cfg, modelId: 'other-computer-model' } })); return null },
    } as Partial<AppState>)
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) =>
      Promise.resolve(created('s-race', init?.model_id ?? 'engine-boot-default')))

    await useApp.getState().newSession()

    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ model_id: 'remembered-model', project_path: '/default' })
  })

  // newChatModel 排在记忆前面,发出去之后也不清:在会话里又换了模型(= 新的记忆)之后,它不能再压着新选的那个。
  it('在会话里换模型 → 清掉空白新对话草稿里更早选的模型;Agent 预设带来的模型(remember=false)不动它', () => {
    const setConfig = vi.fn(() => Promise.resolve())
    vi.stubGlobal('window', { tangu: { setConfig } }) // 本文件跑 node 环境,没有真 window
    useApp.setState({
      activeId: 's1', newChatModel: 'old-draft-pick',
      sessions: [created('s1', 'old-draft-pick')] as unknown as AppState['sessions'],
    })

    useApp.getState().setSessionModel('agent-preset-model', 's1', false)
    expect(useApp.getState().newChatModel).toBe('old-draft-pick')

    useApp.getState().setSessionModel('new-pick', 's1')
    expect(useApp.getState().newChatModel).toBeNull()
    expect(useApp.getState().cfg.modelId).toBe('new-pick')
    expect(newChatModelId(useApp.getState())).toBe('new-pick') // 空白新对话的药丸、建会话、startRun 同读这一条
    expect(setConfig).toHaveBeenCalledWith({ modelId: 'new-pick' })
    vi.unstubAllGlobals()
  })

  // 10-28:后台把云端默认从 Auto 换成 Auto-Flash,点过一次药丸的老账号新对话仍是 Auto。点选的正好是云端默认 → 记成跟随。
  it('在会话里点选的正好是云端默认 → cfg.modelId 记成跟随(\'\');没登录时引擎回显的本机默认(直连模型)照旧记具体 id', () => {
    const setConfig = vi.fn(() => Promise.resolve())
    vi.stubGlobal('window', { tangu: { setConfig } })
    useApp.setState({
      activeId: 's1', sessions: [created('s1', 'other')] as unknown as AppState['sessions'],
      modelsResp: { models: [{ id: 'cloud-default', source: 'forsion' }, { id: 'codex/luna', source: 'direct' }], defaultModelId: 'cloud-default' } as unknown as AppState['modelsResp'],
    })

    useApp.getState().setSessionModel('cloud-default', 's1')
    expect(useApp.getState().cfg.modelId).toBe('')
    expect(setConfig).toHaveBeenLastCalledWith({ modelId: '' })
    expect(useApp.getState().sessions.find((s) => s.id === 's1')?.model_id).toBe('cloud-default') // 会话本身照旧换成它
    expect(newChatModelId(useApp.getState())).toBe('cloud-default')
    // 后台换了默认 → 新对话跟着走
    useApp.setState((s) => ({ modelsResp: { ...s.modelsResp!, defaultModelId: 'new-cloud-default' } }))
    expect(newChatModelId(useApp.getState())).toBe('new-cloud-default')

    useApp.setState({ modelsResp: { models: [{ id: 'codex/luna', source: 'direct' }], defaultModelId: 'codex/luna' } as unknown as AppState['modelsResp'] })
    useApp.getState().setSessionModel('codex/luna', 's1')
    expect(useApp.getState().cfg.modelId).toBe('codex/luna')
    vi.unstubAllGlobals()
  })

  it('「不在项目中工作」建立显式无根会话,使用 session 隔离沙箱而非默认 Project', async () => {
    useApp.setState({
      desktopMode: 'managed',
      defaultWsDir: '/default',
      newChatWs: { key: ROOTLESS_WORKSPACE_KEY, name: '不在项目中工作', kind: 'rootless', path: null, system: true },
    })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string; projectless?: boolean }) =>
      Promise.resolve({ ...created('s-rootless', init?.model_id ?? null), projectless: init.projectless }))

    await useApp.getState().send('随便聊聊', [])

    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ projectless: true })
    expect(createSessionMock.mock.calls[0][1]).not.toHaveProperty('project_path')
    expect(createSessionMock.mock.calls[0][1]).not.toHaveProperty('project_name')
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).toMatchObject({ execMode: 'sandbox' })
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).not.toHaveProperty('workspaceProject')
  })

  it('草稿里的额外文件夹只给本机会话:带走的从草稿清掉、建会话途中新加的留下;无根会话不带也不清', async () => {
    useApp.setState({ desktopMode: 'managed', defaultWsDir: '/default', newChatCfg: { extraRoots: ['/a'] } })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) => {
      useApp.getState().setExecConfig({ extraRoots: ['/a', '/b'] }, null) // 建会话请求在途时又加了一个
      return Promise.resolve(created('s-host', init?.model_id ?? null))
    })

    await useApp.getState().send('看一下参考资料', [])

    // 项目还是默认项目;额外文件夹随初始配置落库,也随这一轮发给引擎(读写放行与环境说明都认它)
    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ project_path: '/default', agent_config: { execMode: 'host', cwd: '/default', extraRoots: ['/a'] } })
    expect(startRunMock.mock.calls[0]?.[1].agentConfig.extraRoots).toEqual(['/a'])
    expect(useApp.getState().newChatCfg.extraRoots).toEqual(['/b'])

    createSessionMock.mockReset()
    startRunMock.mockClear()
    useApp.setState({ activeId: null, newChatWs: { key: ROOTLESS_WORKSPACE_KEY, name: '不在项目中工作', kind: 'rootless', path: null, system: true } })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string }) => Promise.resolve(created('s-rootless', init?.model_id ?? null)))

    await useApp.getState().send('随便聊聊', [])

    // 那里看不到那几枚胶囊:带进去就是没人看见的授权。草稿留着,回到本机项目时还在。
    expect(createSessionMock.mock.calls[0][1].agent_config.extraRoots).toBeUndefined()
    expect(startRunMock.mock.calls[0]?.[1].agentConfig.extraRoots).toBeUndefined()
    expect(useApp.getState().newChatCfg.extraRoots).toEqual(['/b'])
  })

  it('本地项目会话默认把活动 Amadeus Vault 并入可写根', async () => {
    usePageStore.setState({ vaultRoot: '/vault/amadeus' })
    useApp.setState({
      desktopMode: 'managed',
      newChatWs: { key: '/project', name: 'Project', kind: 'local', path: '/project' },
    })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string; project_path?: string }) =>
      Promise.resolve({ ...created('s-local', init?.model_id ?? null), project_path: init.project_path }))

    await useApp.getState().send('编辑笔记', [])

    expect(startRunMock.mock.calls[0]?.[1].agentConfig).toMatchObject({
      execMode: 'host', cwd: '/project', extraRoots: ['/vault/amadeus'],
    })
    const keys = useApp.getState().workspaces().map((w) => w.key)
    expect(keys).toContain('/vault/amadeus')
    expect(keys).toContain(ROOTLESS_WORKSPACE_KEY)
  })

  // 10-05 用户定「团队模式不能开计划模式」。草稿经 setNewChatCfg 时已结算;这里钉的是建会话与发 run 那两处兜底
  // (草稿之外还会并进项目默认的团队 / 上次用的档位,两个都开的组合可能在这一步才出现)。
  it('团队模式下建会话、发 run 都不带计划模式', async () => {
    useApp.setState({
      desktopMode: 'managed',
      newChatWs: { key: '/project', name: 'Project', kind: 'local', path: '/project' },
      newChatCfg: { groupChat: true, groupAgents: ['a', 'b'], planMode: true }, // 直接塞进去,绕过 setNewChatCfg 的结算
    })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string; project_path?: string; agent_config?: unknown }) =>
      Promise.resolve({ ...created('s-team', init?.model_id ?? null), project_path: init.project_path, agent_config: init.agent_config }))

    await useApp.getState().send('开工', [])

    expect(createSessionMock.mock.calls[0][1].agent_config).toMatchObject({ groupChat: true, planMode: false })
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).toMatchObject({ groupChat: true, planMode: false })
  })

  it('老会话本地存着两个都开:发 run 时不带计划模式', async () => {
    useApp.setState({
      desktopMode: 'managed', activeId: 's-old',
      sessions: [{ ...created('s-old', 'm1'), project_path: '/project' }] as unknown as AppState['sessions'],
      configBySession: { 's-old': { execMode: 'host', cwd: '/project', groupChat: true, groupAgents: ['a', 'b'], planMode: true } },
    })

    await useApp.getState().send('继续', [])

    expect(createSessionMock).not.toHaveBeenCalled()
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).toMatchObject({ groupChat: true, planMode: false })
  })
})

describe('withAmadeusWorkspace', () => {
  it('只给 host 添加且去重;Vault 本身是 cwd 时不重复', () => {
    expect(withAmadeusWorkspace({ execMode: 'sandbox' }, '/vault')).toEqual({ execMode: 'sandbox' })
    expect(withAmadeusWorkspace({ execMode: 'host', cwd: '/vault' }, '/vault')).toEqual({ execMode: 'host', cwd: '/vault' })
    expect(withAmadeusWorkspace({ execMode: 'host', cwd: '/p', extraRoots: ['/x'] }, '/vault').extraRoots).toEqual(['/x', '/vault'])
    expect(withAmadeusWorkspace({ execMode: 'host', cwd: '/p', extraRoots: ['/vault'] }, '/vault').extraRoots).toEqual(['/vault'])
  })
})

describe('appStore.compact 进度', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useApp.setState(initial, true)
    useApp.setState({ tr: ((k: string) => k) as AppState['tr'], activeId: 's1' })
    compactMock.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  const pct = () => useApp.getState().compactingBySession.s1

  it('压缩成功 → 进度环就地换成引擎报的压缩后占用(手动压缩不产生 usage 事件,不改就一直停在压缩前的值);跳过 / 没报数 → 不动', async () => {
    useApp.setState({ usageBySession: { s1: { ctx: 387_668, base: 1000, live: 0 } } })
    compactMock.mockResolvedValue({ ok: false, reason: 'nothing to compact' })
    await useApp.getState().compact('s1')
    expect(useApp.getState().usageBySession.s1.ctx).toBe(387_668)
    await vi.advanceTimersByTimeAsync(1000)
    compactMock.mockResolvedValue({ ok: true, summarizedCount: 12, contextTokens: 18_500 })
    await useApp.getState().compact('s1')
    expect(useApp.getState().usageBySession.s1).toMatchObject({ ctx: 18_500, base: 1000 })
  })

  it('0 起步 → 缓动但永不自行到 100 → 完成冲 100 → 停一拍后撤', async () => {
    let finish: (v: unknown) => void = () => {}
    compactMock.mockReturnValue(new Promise((r) => { finish = r }))

    const p = useApp.getState().compact('s1')
    expect(pct()).toBe(0)

    await vi.advanceTimersByTimeAsync(10_000)
    const mid = pct()!
    expect(mid).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(50_000)
    expect(pct()!).toBeGreaterThan(mid) // 单调推进
    expect(pct()!).toBeLessThanOrEqual(90) // 上界:没拿到响应就绝不满格

    finish({ ok: true, summarizedCount: 3 })
    await p
    expect(pct()).toBe(100)
    await vi.advanceTimersByTimeAsync(800)
    expect(pct()).toBeUndefined() // 撤干净,否则条子永久挂在流末尾
  })

  it('压缩中重复触发不叠第二次', async () => {
    let finish: (v: unknown) => void = () => {}
    compactMock.mockReturnValue(new Promise((r) => { finish = r }))
    const p = useApp.getState().compact('s1')
    await useApp.getState().compact('s1')
    expect(compactMock).toHaveBeenCalledTimes(1)
    finish({ ok: true })
    await p
  })

  it('接口抛错也把进度收干净', async () => {
    compactMock.mockRejectedValue(new Error('boom'))
    await useApp.getState().compact('s1')
    expect(pct()).toBe(100)
    await vi.advanceTimersByTimeAsync(800)
    expect(pct()).toBeUndefined()
  })
})

// 工作区展开态:手风琴(展开一个收起其余)已按用户要求去掉 —— 每个工作区各自开合,互不影响。
describe('toggleOpenWorkspace', () => {
  beforeEach(() => { useApp.setState({ openWorkspaceKeys: [] }) })
  const keys = (): string[] => useApp.getState().openWorkspaceKeys

  it('多个工作区可以同时展开', () => {
    useApp.getState().toggleOpenWorkspace('a')
    useApp.getState().toggleOpenWorkspace('b')
    expect(keys()).toEqual(['a', 'b'])
  })

  it('再点一次只收自己', () => {
    useApp.getState().toggleOpenWorkspace('a')
    useApp.getState().toggleOpenWorkspace('b')
    useApp.getState().toggleOpenWorkspace('a')
    expect(keys()).toEqual(['b'])
  })

  it('显式 open=true 幂等(联动 effect 会反复调)', () => {
    useApp.getState().toggleOpenWorkspace('a', true)
    const before = keys()
    useApp.getState().toggleOpenWorkspace('a', true)
    expect(keys()).toBe(before) // 同一个引用 = 没有多余的 set,不会把订阅者刷醒
  })

  // Codex 评审:收起后再进入同一个工作区,activeWorkspaceKey 值没变 —— 展开这件事不能挂在
  // 「监听 activeWorkspaceKey 变化」的 effect 上,必须由 setActiveWorkspaceKey 自己保证。
  it('「进入」永远保证它是展开的(哪怕 activeWorkspaceKey 没变)', () => {
    useApp.setState({ activeWorkspaceKey: null })
    useApp.getState().setActiveWorkspaceKey('a')
    expect(keys()).toEqual(['a'])
    useApp.getState().toggleOpenWorkspace('a', false) // 用户手动收起,active 仍是 a
    expect(keys()).toEqual([])
    useApp.getState().setActiveWorkspaceKey('a') // 再点进去 —— 值没变,但必须重新展开
    expect(keys()).toEqual(['a'])
  })
})

describe('独立轨道会话与项目活动隔离', () => {
  const session = (id: string, patch: Partial<SessionRecord> = {}): SessionRecord => ({
    id, title: id, summary: null, model_id: null, archived: false, emoji: null, agent_config: null,
    project_path: null, project_name: null, projectless: true,
    created_at: '2026-09-16T09:00:00.000Z', updated_at: '2026-09-16T09:00:00.000Z',
    ...patch,
  })
  const solo = session('solo', { agent_config: { soloAgentSlug: 'xyra' } })
  const team = session('team', { agent_config: { teamSlug: 'ui-team', groupChat: true } })
  const rootless = session('rootless')

  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({
      connState: 'idle', sessions: [rootless, solo, team], archivedSessions: [], configBySession: {},
      activeWorkspaceKey: 'kept-project', openWorkspaceKeys: ['kept-project'],
    })
  })

  it('同组回切只通知一次，手动收起后再进入仍展开', () => {
    useApp.setState({ sessions: [rootless, session('other')], loadSessionHistory: async () => {} })
    const { setActiveId, toggleOpenWorkspace } = useApp.getState()
    setActiveId('rootless')
    setActiveId('other')
    const changed = vi.fn()
    const stop = useApp.subscribe(changed)
    try {
      setActiveId('rootless')
      expect(changed).toHaveBeenCalledTimes(1)
      toggleOpenWorkspace(ROOTLESS_WORKSPACE_KEY, false)
      expect(useApp.getState().openWorkspaceKeys).toEqual(['kept-project'])
      setActiveId('other')
      expect(useApp.getState().openWorkspaceKeys).toEqual(['kept-project', ROOTLESS_WORKSPACE_KEY])
    } finally { stop() }
  })

  it('定位私聊任务时只查它的父会话，父会话归档后回到普通分组', () => {
    const child = session('child', { parent_session_id: 'solo' })
    const unrelated = session('other')
    const lookup = vi.fn(() => null)
    Object.defineProperty(unrelated, 'parent_session_id', { get: lookup })
    useApp.setState({ sessions: [solo, child, unrelated], loadSessionHistory: async () => {} })
    useApp.getState().setActiveId(child.id)
    expect(useApp.getState().activeWorkspaceKey).toBe('kept-project')
    expect(lookup).not.toHaveBeenCalled()
    useApp.setState({ sessions: [child], archivedSessions: [{ ...solo, archived: true }] })
    useApp.getState().setActiveId(child.id)
    expect(useApp.getState().activeWorkspaceKey).toBe(ROOTLESS_WORKSPACE_KEY)
  })

  it('点独立 Agent / TEAM 不映射成「不在项目中」,普通无根会话仍会', () => {
    useApp.getState().setActiveId('solo') // 刻意只靠列表行 agent_config,覆盖冷启动 config map 尚未预填
    expect(useApp.getState().activeWorkspaceKey).toBe('kept-project')
    expect(useApp.getState().openWorkspaceKeys).toEqual(['kept-project'])

    useApp.getState().setActiveId('team')
    expect(useApp.getState().activeWorkspaceKey).toBe('kept-project')
    expect(useApp.getState().openWorkspaceKeys).toEqual(['kept-project'])

    useApp.getState().setActiveId('rootless')
    expect(useApp.getState().activeWorkspaceKey).toBe(ROOTLESS_WORKSPACE_KEY)
    expect(useApp.getState().openWorkspaceKeys).toEqual(['kept-project', ROOTLESS_WORKSPACE_KEY])
  })

  it('open 返回既有会话时原位刷新,纯点击不会把它 unshift 到首位', () => {
    useApp.getState().adoptSession({ ...team, title: '更新后的团队名' })
    expect(useApp.getState().sessions.map((x) => x.id)).toEqual(['rootless', 'solo', 'team'])
    expect(useApp.getState().sessions[2].title).toBe('更新后的团队名')
  })

  it('纯点击不改活动时间,新消息完成才推进', () => {
    const before = useApp.getState().sessions[0].updated_at
    useApp.getState().setActiveId('rootless')
    expect(useApp.getState().sessions[0].updated_at).toBe(before)

    useApp.setState({
      activeId: null, // 避开当前会话 done 的 TTS 浏览器桥;本测试只钉活动时间
      messagesBySession: { rootless: [{ ...assistant(), id: 'reply' }] },
      runningBySession: { rootless: 'run' },
    })
    useApp.getState().reduceEvent('rootless', 'run', { current: 'reply' }, {
      seq: 1, type: 'done', payload: { content: '新消息' },
    } as AgentRunEvent)
    expect(Date.parse(useApp.getState().sessions[0].updated_at)).toBeGreaterThan(Date.parse(before))
  })

  it('Space 被动恢复会话时不激活或展开它所属的 Project', () => {
    useApp.setState({ activeWorkspaceKey: 'kept-project', openWorkspaceKeys: [] })
    useApp.getState().setActiveId('rootless', { revealWorkspace: false })
    expect(useApp.getState().activeId).toBe('rootless')
    expect(useApp.getState().activeWorkspaceKey).toBeNull()
    expect(useApp.getState().openWorkspaceKeys).toEqual([])
  })
})

// 401 ≠ 云端登录过期:引擎的端点鉴权是逐字比对 spawn 时的 env token 快照,凭据一漂本地接口整片 401,
// 而云端登录完好 —— 那时弹「登录已过期」既是假话,又把「本地会话列表加载失败」推给用户自己去重登。
// 这两条挂了 = 那个 bug 回来了(2026-08-13)。
describe('handleAuthExpired:401 先复检真实登录态', () => {
  const auth = (patch: Partial<AuthStatusInfo>): AuthStatusInfo =>
    ({ loggedIn: true, cloudUrl: 'https://forsion.net', username: 'u', tokenSource: 'tangu-login', ...patch })
  let restarts = 0
  const arm = (status: AuthStatusInfo | null): void => {
    restarts = 0
    ;(globalThis as any).window = {
      tangu: {
        authStatus: () => Promise.resolve(status),
        backendRestart: () => { restarts += 1; return Promise.resolve({}) },
      },
    }
    useApp.setState({ ...initial, tr: (k) => k, toast: () => {}, authInfo: auth({}) }, true)
  }

  afterEach(() => { delete (globalThis as any).window; vi.restoreAllMocks() })

  it('云端仍认账 → 重启引擎自愈,不进过期态', async () => {
    arm(auth({ tokenValid: null }))
    useApp.getState().handleAuthExpired()
    await vi.waitFor(() => expect(restarts).toBe(1))
    expect(useApp.getState().connState).not.toBe('err')
    expect(useApp.getState().settingsOpen).toBe(false) // 没有把用户弹去登录页
    expect(useApp.getState().authInfo?.loggedIn).toBe(true)
  })

  it('服务端已登出 → 照旧走过期 UX', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000) // 越过 handleAuthExpired 的 10s 去抖
    arm(auth({ loggedIn: false }))
    useApp.getState().handleAuthExpired()
    await vi.waitFor(() => expect(useApp.getState().connState).toBe('err'))
    expect(useApp.getState().settingsOpen).toBe(true)
    expect(restarts).toBe(0) // 真过期不重启引擎
  })
})

// 回退(B1):三档各自只做该做的事。最要紧的两条不变量——① 代码回滚失败绝不接着删对话
// (对话删了没法重来,而代码没回滚的「回退」是假的);② 仅回退对话时不自动重发(类 Claude Code:
// 原文回输入框,改不改由用户定)。
describe('appStore.rewindTo', () => {
  const msgs = (): UiMessage[] => ([
    { id: 'u1', role: 'user', content: '第一问', status: 'done', timestamp: 100 },
    { id: 'a1', role: 'assistant', content: '答一', status: 'done', timestamp: 110 },
    { id: 'u2', role: 'user', content: '第二问', status: 'done', timestamp: 200 },
    { id: 'a2', role: 'assistant', content: '答二', status: 'done', timestamp: 210 },
  ])

  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({
      tr: ((k: string) => k) as AppState['tr'],
      toast: () => {},
      activeId: 's1',
      messagesBySession: { s1: msgs() },
      runningBySession: {},
    })
    restoreCpMock.mockReset()
    deleteMsgsMock.mockReset()
    startRunMock.mockReset()
    restoreCpMock.mockResolvedValue({ restored: ['/w/a.ts'], deleted: [], skipped: [], failed: [] })
    deleteMsgsMock.mockResolvedValue({ ok: true, deleted: 2 })
  })

  it("mode='code':按该消息时间戳回滚,不动对话", async () => {
    await useApp.getState().rewindTo('u2', 'code', 's1')
    expect(restoreCpMock.mock.calls[0]?.[2]).toBe(200)
    expect(deleteMsgsMock).not.toHaveBeenCalled()
    expect(useApp.getState().messagesBySession.s1).toHaveLength(4)
  })

  it("mode='conversation':截断该条及之后 + 原文回输入框,且不重发", async () => {
    await useApp.getState().rewindTo('u2', 'conversation', 's1')
    expect(restoreCpMock).not.toHaveBeenCalled()
    expect(deleteMsgsMock.mock.calls[0]?.[2]).toEqual(['u2', 'a2'])
    expect(useApp.getState().messagesBySession.s1.map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(useApp.getState().steerRestoreBySession.s1).toBe('第二问')
    expect(startRunMock).not.toHaveBeenCalled()
  })

  it("mode='both':两边都做", async () => {
    await useApp.getState().rewindTo('u2', 'both', 's1')
    expect(restoreCpMock).toHaveBeenCalledTimes(1)
    expect(useApp.getState().messagesBySession.s1).toHaveLength(2)
  })

  it('代码回滚失败 → 对话保持原样(不做一半)', async () => {
    restoreCpMock.mockRejectedValue(new Error('disk on fire'))
    await useApp.getState().rewindTo('u2', 'both', 's1')
    expect(deleteMsgsMock).not.toHaveBeenCalled()
    expect(useApp.getState().messagesBySession.s1).toHaveLength(4)
  })

  it('运行中拒绝回退', async () => {
    useApp.setState({ runningBySession: { s1: 'r1' } })
    await useApp.getState().rewindTo('u2', 'both', 's1')
    expect(restoreCpMock).not.toHaveBeenCalled()
    expect(deleteMsgsMock).not.toHaveBeenCalled()
  })
})

// 编辑重发 / 重新生成 / retry 删之前先把整份对话留成一支「旧版本」分支(方案 编辑重发分支与编辑框方案_2026-10-28 ①):
// 从前直接删,旧回答和后面几轮从库里没了,画布画不出分支。分叉点在被改那条之前;复制失败就不改。
describe('编辑重发 / 重新生成留旧版本', () => {
  const msgs = (): UiMessage[] => ([
    { id: 'u1', role: 'user', content: '第一问', status: 'done', timestamp: 100 },
    { id: 'a1', role: 'assistant', content: '答一', status: 'done', timestamp: 110 },
    { id: 'u2', role: 'user', content: '第二问', status: 'done', timestamp: 200 },
    { id: 'a2', role: 'assistant', content: '答二', status: 'done', timestamp: 210 },
  ])
  // 引擎那边落了库的 = 本地这几条(角色是 model)
  const rec = (ms: UiMessage[]) => ms.map((m) => ({ id: m.id, role: m.role === 'assistant' ? 'model' : m.role, content: m.content, timestamp: m.timestamp }))
  const sendSpy = vi.fn(async () => true)
  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({
      tr: ((k: string, v?: Record<string, string>) => (v?.title ? `${k}:${v.title}` : k)) as AppState['tr'],
      toast: () => {}, activeId: 's1', runningBySession: {},
      messagesBySession: { s1: msgs() },
      sessions: [{ id: 's1', title: '离线同步', created_at: '', updated_at: '' } as SessionRecord],
      send: sendSpy as unknown as AppState['send'],
    })
    deleteMsgsMock.mockReset(); branchMock.mockReset(); listMsgsMock.mockReset(); sendSpy.mockClear()
    listMsgsMock.mockResolvedValue(rec(msgs()))
    deleteMsgsMock.mockResolvedValue({ ok: true, deleted: 2 })
    branchMock.mockResolvedValue({ id: 'v1', title: 'chat.oldVersion:离线同步', parent_session_id: 's1', fork_message_id: 'a1', created_at: '', updated_at: '' })
  })
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it('重新生成:先复制到最后一条、分叉点在上一条回答,再删、再重发;旧那支进会话列表、不切过去', async () => {
    useApp.getState().regenerate('a2', 's1')
    await flush(); await flush()
    expect(branchMock.mock.calls[0]?.slice(1)).toEqual(['s1', 'a2', 'chat.oldVersion:离线同步', 'a1'])
    expect(branchMock.mock.invocationCallOrder[0]).toBeLessThan(deleteMsgsMock.mock.invocationCallOrder[0])
    expect(deleteMsgsMock.mock.calls[0]?.[2]).toEqual(['u2', 'a2'])
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(useApp.getState().sessions.map((x) => x.id)).toEqual(['v1', 's1'])
    expect(useApp.getState().activeId).toBe('s1')
  })

  it('改第一句:分叉点就是它自己(旧那支在画布上成并排的第二棵)', async () => {
    useApp.getState().editUserMessage('u1', '改过的第一问', 's1')
    await flush(); await flush()
    expect(branchMock.mock.calls[0]?.slice(1)).toEqual(['s1', 'a2', 'chat.oldVersion:离线同步', 'u1'])
    expect(deleteMsgsMock.mock.calls[0]?.[2]).toEqual(['u1', 'a1', 'u2', 'a2'])
  })

  it('复制失败:不删、不重发,对话原样', async () => {
    branchMock.mockRejectedValue(new Error('engine down'))
    useApp.getState().regenerate('a2', 's1')
    await flush(); await flush()
    expect(deleteMsgsMock).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(useApp.getState().messagesBySession.s1).toHaveLength(4)
  })

  it('被删的里面没有成形的回答(失败后重试):不留分支,照旧删了重发', async () => {
    useApp.setState({ messagesBySession: { s1: [...msgs().slice(0, 3), { id: 'e1', role: 'assistant', content: '', status: 'error', error: 'boom', timestamp: 220 }] } })
    listMsgsMock.mockResolvedValue(rec(msgs().slice(0, 3)))
    useApp.getState().editUserMessage('u2', '再问一次', 's1')
    await flush(); await flush()
    expect(branchMock).not.toHaveBeenCalled()
    expect(deleteMsgsMock).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('停掉的空占位没落库:复制到引擎上最后一条(u3),不拿占位的 id', async () => {
    useApp.setState({ messagesBySession: { s1: [...msgs(), { id: 'u3', role: 'user', content: '三', status: 'done', timestamp: 300 }, { id: 'p3', role: 'assistant', content: '', status: 'stopped', timestamp: 310 }] } })
    listMsgsMock.mockResolvedValue(rec([...msgs(), { id: 'u3', role: 'user', content: '三', status: 'done', timestamp: 300 } as UiMessage]))
    useApp.getState().editUserMessage('u1', '改第一问', 's1')
    await flush(); await flush()
    expect(branchMock.mock.calls[0]?.[2]).toBe('u3')
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('失败但落了半截的回答:算进旧版本(复制到它)', async () => {
    const e1 = { id: 'e1', role: 'assistant', content: '写了一半', status: 'error', error: 'boom', timestamp: 220 } as UiMessage
    useApp.setState({ messagesBySession: { s1: [...msgs().slice(0, 3), e1] } })
    listMsgsMock.mockResolvedValue(rec([...msgs().slice(0, 3), e1]))
    useApp.getState().editUserMessage('u2', '再问一次', 's1')
    await flush(); await flush()
    expect(branchMock.mock.calls[0]?.slice(1)).toEqual(['s1', 'e1', 'chat.oldVersion:离线同步', 'a1'])
  })

  it('重发失败后本地还原回来的已删条:下一次不拿它们复制,照旧删了重发', async () => {
    listMsgsMock.mockResolvedValue(rec(msgs().slice(0, 2))) // u2 / a2 引擎上已经删了
    useApp.getState().regenerate('a2', 's1')
    await flush(); await flush()
    expect(branchMock).not.toHaveBeenCalled()
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('读引擎消息失败:不删、不重发', async () => {
    listMsgsMock.mockRejectedValue(new Error('engine down'))
    useApp.getState().regenerate('a2', 's1')
    await flush(); await flush()
    expect(deleteMsgsMock).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

// 计划卡重载后不该消失:plan 事件不落库,计划全文在 exit_plan_mode 的 tool_call 参数里。
describe('recordToUi 计划回填', () => {
  it('从 exit_plan_mode 的参数还原 planProposal', () => {
    const m = recordToUi({
      id: 'a9', role: 'model', content: '计划已提交',
      tool_calls: [{ id: 'c1', function: { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '# 计划\n1. 做事' }) } }],
      tool_results: [{ tool_call_id: 'c1', content: 'ok' }],
    })
    expect(m.planProposal).toBe('# 计划\n1. 做事')
  })

  it('参数残缺/非计划工具 → 不设 planProposal', () => {
    expect(recordToUi({ id: 'a10', role: 'model', content: '', tool_calls: [{ id: 'c1', function: { name: 'exit_plan_mode', arguments: '{bad json' } }] }).planProposal).toBeUndefined()
    expect(recordToUi({ id: 'a11', role: 'model', content: '', tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: '{"path":"a"}' } }] }).planProposal).toBeUndefined()
  })
})

// 反馈浮窗自带一套 store,它的 activeId 兜底会落到列表第一条 —— 会话记录必须随 params 递过去。
describe('openFeedback 带上当前会话', () => {
  const session = (id: string): SessionRecord => ({ id, title: id, model_id: null, archived: false, emoji: null, agent_config: null, created_at: '', updated_at: '' })
  const openFloatingPanel = vi.fn()
  beforeEach(() => {
    openFloatingPanel.mockReset()
    vi.stubGlobal('window', { tangu: { openFloatingPanel } }) // 本文件跑 node 环境,没有真 window
    useApp.setState({ authInfo: { loggedIn: true } as never, feedbackDraft: '', sessions: [session('s1'), session('s2')], archivedSessions: [session('old')], activeId: 's2' })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('递当前会话记录,而不是让浮窗自己猜', () => {
    expect(useApp.getState().openFeedback()).toBe(true)
    expect(openFloatingPanel.mock.calls[0][0].params.session.id).toBe('s2')
  })

  it('归档会话也认', () => {
    useApp.setState({ activeId: 'old' })
    useApp.getState().openFeedback()
    expect(openFloatingPanel.mock.calls[0][0].params.session.id).toBe('old')
  })

  it('空白新对话不塞 session(挂错会话比不挂更糟)', () => {
    useApp.setState({ activeId: null })
    useApp.getState().openFeedback()
    expect(openFloatingPanel.mock.calls[0][0].params.session).toBeUndefined()
  })

  // 登录状态是连上引擎后才读进来的:引擎没连上(网页 / 手机的远端引擎)时 authInfo 是 null = 不知道,不能当没登录
  it('登录状态未知:现问一次账号,登录着就开;描述先存下', async () => {
    const authStatus = vi.fn(async () => ({ loggedIn: true }))
    vi.stubGlobal('window', { tangu: { authStatus } })
    useApp.setState({ authInfo: null, feedbackOpen: false })
    expect(useApp.getState().openFeedback('引擎连不上')).toBe(true)
    expect(useApp.getState().feedbackOpen).toBe(false)
    await vi.waitFor(() => expect(useApp.getState().feedbackOpen).toBe(true))
    expect(useApp.getState().feedbackDraft).toBe('引擎连不上')
    expect(authStatus).toHaveBeenCalledTimes(1)
    useApp.setState({ feedbackOpen: false })
  })

  it('登录状态未知而账号说没登录 / 问不到:不开,去登录页,描述不丢', async () => {
    for (const authStatus of [vi.fn(async () => ({ loggedIn: false })), vi.fn(async () => { throw new Error('offline') })]) {
      vi.stubGlobal('window', { tangu: { authStatus } })
      useApp.setState({ authInfo: null, feedbackOpen: false, settingsOpen: false, feedbackDraft: '' })
      expect(useApp.getState().openFeedback('写了一半')).toBe(true)
      await vi.waitFor(() => expect(useApp.getState().settingsOpen).toBe(true))
      expect(useApp.getState().feedbackOpen).toBe(false)
      expect(useApp.getState().feedbackDraft).toBe('写了一半')
    }
    useApp.setState({ settingsOpen: false })
  })

  // Codex 评审:等账号查询的这段里,用户切了会话 / 关了反馈(含通道被撤),晚到的结果不能再动界面
  it('等账号时切了会话:这次请求作废,不拿后一条会话去开(诊断附件会挂错)', async () => {
    let answer!: (v: { loggedIn: boolean }) => void
    vi.stubGlobal('window', { tangu: { openFloatingPanel, authStatus: () => new Promise((r) => { answer = r }) } })
    useApp.setState({ authInfo: null, activeId: 's1' })
    expect(useApp.getState().openFeedback('在 s1 里写的')).toBe(true)
    useApp.setState({ activeId: 's2' })
    answer({ loggedIn: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(openFloatingPanel).not.toHaveBeenCalled()
    expect(useApp.getState().feedbackDraft).toBe('在 s1 里写的')
  })

  it('等账号时没切会话:带着调用那一刻的会话去开', async () => {
    let answer!: (v: { loggedIn: boolean }) => void
    vi.stubGlobal('window', { tangu: { openFloatingPanel, authStatus: () => new Promise((r) => { answer = r }) } })
    useApp.setState({ authInfo: null, activeId: 's1' })
    useApp.getState().openFeedback()
    answer({ loggedIn: true })
    await vi.waitFor(() => expect(openFloatingPanel).toHaveBeenCalledTimes(1))
    expect(openFloatingPanel.mock.calls[0][0].params.session.id).toBe('s1')
  })

  it('等账号时反馈被关掉(通道被撤也走这里)/ 又点了一次:晚到的结果不再开、不再踢去登录页', async () => {
    const answers: Array<(v: { loggedIn: boolean }) => void> = []
    vi.stubGlobal('window', { tangu: { authStatus: () => new Promise((r) => { answers.push(r) }) } })
    useApp.setState({ authInfo: null, feedbackOpen: false, settingsOpen: false })
    useApp.getState().openFeedback()
    useApp.getState().closeFeedback()
    answers[0]!({ loggedIn: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(useApp.getState().feedbackOpen).toBe(false)

    useApp.getState().openFeedback()
    useApp.getState().openFeedback()
    answers[1]!({ loggedIn: false }) // 前一次的「没登录」已作废
    await new Promise((r) => setTimeout(r, 0))
    expect(useApp.getState().settingsOpen).toBe(false)
    answers[2]!({ loggedIn: true })
    await vi.waitFor(() => expect(useApp.getState().feedbackOpen).toBe(true))
    useApp.setState({ feedbackOpen: false })
  })

  it('明确没登录(authInfo.loggedIn === false):照旧当场拒绝,不再问', () => {
    const authStatus = vi.fn(async () => ({ loggedIn: true }))
    vi.stubGlobal('window', { tangu: { authStatus } })
    useApp.setState({ authInfo: { loggedIn: false } as never, feedbackOpen: false, settingsOpen: false })
    expect(useApp.getState().openFeedback()).toBe(false)
    expect(authStatus).not.toHaveBeenCalled()
    expect(useApp.getState().feedbackOpen).toBe(false)
    useApp.setState({ settingsOpen: false })
  })

  // 设置浮窗同理:「高级 → 导出会话日志」导错会话是静默的,人眼看不出
  it('设置浮窗也带上当前会话', () => {
    useApp.getState().openSettings('advanced')
    expect(openFloatingPanel.mock.calls[0][0].params).toMatchObject({ tab: 'advanced' })
    expect(openFloatingPanel.mock.calls[0][0].params.session.id).toBe('s2')
  })

  // 落点只在设置页挂载时读一次,浮窗按 params 做 key:两次请求的 params 逐字相同就不重挂,
  // 用户中间翻到别的页的话窗口只被带到前台。不带落点的(齿轮)刻意不换 —— 留在原来那一页。
  it('带落点的设置请求每次换一个 nonce;不带落点的不带', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1001) // 同一毫秒里连着两次也不许撞号
    useApp.getState().openSettings('advanced')
    useApp.getState().openSettings('advanced')
    useApp.getState().openSettings()
    now.mockRestore()
    const [a, b, plain] = openFloatingPanel.mock.calls.map((call) => call[0].params)
    expect(typeof a.nonce).toBe('number')
    expect(a.nonce).not.toBe(b.nonce)
    expect({ ...a, nonce: 0 }).toEqual({ ...b, nonce: 0 })
    expect('nonce' in plain).toBe(false)
  })

  it('窗内设置页(没有浮窗的宿主)同一条规矩:带落点换 settingsNonce,不带不换', () => {
    vi.stubGlobal('window', { tangu: {} })
    useApp.setState({ settingsNonce: 0, settingsOpen: false })
    useApp.getState().openSettings('theme')
    const first = useApp.getState().settingsNonce
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, settingsTab: 'theme' })
    expect(first).not.toBe(0)
    useApp.getState().openSettings('theme')
    const second = useApp.getState().settingsNonce
    expect(second).not.toBe(first)
    useApp.getState().openSettings()
    expect(useApp.getState()).toMatchObject({ settingsTab: null, settingsNonce: second })
  })
})

// 「进造物」挪会话:会话的 project_path 与会话配置的 cwd 两处都落盘才算挪过去;跑着的不挪;配置没存上整体回滚。
describe('moveSessionToProject', () => {
  const S = { id: 'm1', title: 't', project_path: '/w', project_name: 'w', projectless: false, created_at: '', updated_at: '' } as unknown as SessionRecord
  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({ tr: ((k: string) => k) as AppState['tr'], toast: vi.fn() as unknown as AppState['toast'], sessions: [S], configBySession: { m1: { cwd: '/w', execMode: 'host' } }, runningBySession: {} })
    updateSessionMock.mockReset().mockResolvedValue({})
    patchConfigMock.mockReset().mockResolvedValue({})
  })

  it('两处都存上 → moved;会话与配置都指向新目录', async () => {
    expect(await useApp.getState().moveSessionToProject('m1', '/c/app', 'app')).toBe('moved')
    expect(updateSessionMock.mock.calls[0][2]).toEqual({ project_path: '/c/app', project_name: 'app', projectless: false })
    expect(patchConfigMock.mock.calls[0][2]).toEqual({ cwd: '/c/app', execMode: 'host' })
    expect(useApp.getState().configBySession.m1.cwd).toBe('/c/app')
  })

  it('还在跑 → running,什么都不动', async () => {
    useApp.setState({ runningBySession: { m1: 'r1' } })
    expect(await useApp.getState().moveSessionToProject('m1', '/c/app', 'app')).toBe('running')
    expect(updateSessionMock).not.toHaveBeenCalled()
    expect(useApp.getState().sessions[0].project_path).toBe('/w')
  })

  it('配置没存上 → failed:本地回滚,已改的会话也改回去', async () => {
    patchConfigMock.mockRejectedValue(new Error('boom'))
    expect(await useApp.getState().moveSessionToProject('m1', '/c/app', 'app')).toBe('failed')
    const st = useApp.getState()
    expect(st.sessions[0].project_path).toBe('/w')
    expect(st.configBySession.m1.cwd).toBe('/w')
    expect(updateSessionMock.mock.calls[1]?.[2]).toEqual({ project_path: '/w', project_name: 'w', projectless: false })
  })

  it('配置没存上、会话也改不回去 → failed + 「挪了一半」:本地留服务端的真实状态(会话在新项目、工作目录还是旧的)', async () => {
    patchConfigMock.mockRejectedValue(new Error('boom'))
    updateSessionMock.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('down'))
    expect(await useApp.getState().moveSessionToProject('m1', '/c/app', 'app')).toBe('failed')
    const st = useApp.getState()
    expect(st.sessions[0].project_path).toBe('/c/app')
    expect(st.configBySession.m1.cwd).toBe('/w')
    expect((st.toast as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('app.moveToProjectHalf')
  })

  it('挪与发送互斥:挪的过程中不许发;发送还没结束(传附件中)或另一张卡在挪 → 占不住', async () => {
    expect(lockSessionMove('m1')).toBe(true)
    expect(lockSessionMove('m1')).toBe(false) // 第二张作品卡
    try { expect(await useApp.getState().send('hi', [], undefined, undefined, undefined, 'm1')).toBe(false) } finally { unlockSessionMove('m1') }
    expect((useApp.getState().toast as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('app.sessionMoving')
    // 发送进行中(本体还没返回)→ 作品卡占不住;发送结束后才占得住
    let release!: () => void
    useApp.setState({ sendNow: () => new Promise<boolean>((r) => { release = () => r(true) }) } as never)
    const sending = useApp.getState().send('hi', [], undefined, undefined, undefined, 'm1')
    expect(lockSessionMove('m1')).toBe(false)
    release(); await sending
    expect(lockSessionMove('m1')).toBe(true)
    unlockSessionMove('m1')
  })
})

describe('新对话默认模型:记住的模型已从目录消失(10-25 admin 停用 deepseek-v4-flash)', () => {
  const st = (modelId: string, models: string[] | null, status: 'ok' | 'error' = 'ok') => ({
    newChatModel: null, cfg: { modelId } as AppState['cfg'],
    modelsResp: models && ({ models: models.map((id) => ({ id })), defaultModelId: 'auto', directProviders: [{ providerId: 'ollama', modelIds: ['bare-local'] }], forsion: { status, detail: null } } as unknown as AppState['modelsResp']),
  })
  it('不在目录里 → 落到目录默认', () => {
    expect(newChatModelId(st('deepseek-v4-flash', ['auto', 'gpt']))).toBe('auto')
  })
  it('还在 → 照用', () => {
    expect(newChatModelId(st('gpt', ['auto', 'gpt']))).toBe('gpt')
  })
  it('目录没到 / 云端不可达 → 照用,不误杀', () => {
    expect(newChatModelId(st('deepseek-v4-flash', null))).toBe('deepseek-v4-flash')
    expect(newChatModelId(st('deepseek-v4-flash', ['local-direct'], 'error'))).toBe('deepseek-v4-flash')
  })
  it('直连供应商的模型目录不枚举全(ollama/自定义、modelIds 里的裸 id)→ 照用', () => {
    expect(newChatModelId(st('ollama/custom-model', ['auto']))).toBe('ollama/custom-model')
    expect(newChatModelId(st('bare-local', ['auto']))).toBe('bare-local')
  })
})

describe('automatic title when the relay is over its per-minute limit', () => {
  const limited = () => Object.assign(new Error('请求过于频繁，请稍后再试'), { status: 429 })
  let toast: ReturnType<typeof vi.fn>
  const before = useApp.getState()
  beforeEach(() => {
    vi.useFakeTimers()
    toast = vi.fn()
    updateSessionMock.mockReset().mockResolvedValue({})
    useApp.setState({ toast: toast as any, archivedSessions: [], sessions: [{ id: 's1', title: '' } as SessionRecord] })
  })
  afterEach(() => { vi.useRealTimers(); useApp.setState({ toast: before.toast, sessions: before.sessions, archivedSessions: before.archivedSessions }) })

  it('waits and saves the title without reporting a failed rename', async () => {
    updateSessionMock.mockRejectedValueOnce(limited())
    const done = useApp.getState().renameSession('s1', 'Hello', true)
    await vi.advanceTimersByTimeAsync(30_000); await done
    expect(updateSessionMock).toHaveBeenCalledTimes(2)
    expect(toast).not.toHaveBeenCalled()
  })

  it('still saves the title when a list refresh put the empty one back while waiting', async () => {
    updateSessionMock.mockRejectedValueOnce(limited())
    const done = useApp.getState().renameSession('s1', 'Hello', true)
    await vi.advanceTimersByTimeAsync(1000)
    useApp.setState({ sessions: [{ id: 's1', title: '' } as SessionRecord] })
    await vi.advanceTimersByTimeAsync(30_000); await done
    expect(updateSessionMock).toHaveBeenCalledTimes(2)
    expect(useApp.getState().sessions[0].title).toBe('Hello')
  })

  it('drops the automatic title when the user renamed meanwhile', async () => {
    updateSessionMock.mockRejectedValueOnce(limited())
    const done = useApp.getState().renameSession('s1', 'Hello', true)
    await vi.advanceTimersByTimeAsync(1000)
    await useApp.getState().renameSession('s1', 'Mine')
    await vi.advanceTimersByTimeAsync(30_000); await done
    expect(updateSessionMock.mock.calls.map((c) => (c[2] as { title: string }).title)).toEqual(['Hello', 'Mine'])
  })

  it('drops the automatic title when the chat turned out to live on this computer meanwhile', async () => {
    const { bindSession, clearSessionBindings, yieldToHomeListing } = await import('../services/engine/targets')
    try {
      expect(bindSession('moved', { kind: 'unit', unitId: '11111111-1111-4111-8111-111111111111' })).toBe('bound')
      useApp.setState({ sessions: [{ id: 'moved', title: '' } as SessionRecord] })
      updateSessionMock.mockRejectedValueOnce(limited())
      const done = useApp.getState().renameSession('moved', 'Hello', true)
      await vi.advanceTimersByTimeAsync(1000)
      yieldToHomeListing(['moved'])
      await vi.advanceTimersByTimeAsync(30_000); await done
      expect(updateSessionMock).toHaveBeenCalledTimes(1)
      expect(toast).not.toHaveBeenCalled()
    } finally { clearSessionBindings() }
  })

  it('still reports a rename the user made', async () => {
    updateSessionMock.mockRejectedValueOnce(limited())
    await useApp.getState().renameSession('s1', 'Mine')
    expect(updateSessionMock).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledOnce()
  })
})
