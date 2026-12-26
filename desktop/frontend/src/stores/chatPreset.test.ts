/**
 * chat / work 模式(客户端侧,方案 D5 / D7 / D8 / D36,D9 已替换为「空白会话锁」):
 * ① newSessionPreset 是新会话模式的唯一判定源(项目会话恒 work / 无根恒 chat / 侧栏模式 / 全端默认 work);
 * ② 新建 chat 会话恒 projectless + sandbox、不带 workspaceProject、不带自选 Agent/外部引擎/计划/群聊残值(applyPreset 唯一物化点),
 *    初始配置随 POST 原子落库(老引擎回空 → 补 PUT);
 * ③ 思考档按 preset 分槽(chat 缺省 off,chat 里调高不污染 work);④ 端判定每次现算;
 * ⑤ 三条建会话路(空态 send / createInWorkspace / newSession)同一条默认规则;⑥ 列表 agent_config 预填。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLOUD_PROJECT, ROOTLESS_WORKSPACE_KEY, type WorkspaceDescriptor } from '../types'
import { useApp, type AppState } from './appStore'
import { stickyDefaults, applyPreset } from '../../../../tangu-agent/src/contracts/sessionDefaults'
import { newSessionPreset, resolveNewSessionWorkspace, newChatProjectPath } from '../tangu/store/tanguSlice'
import { effectiveSessionMode, sessionsInMode, workspacesInMode } from '../views/sessionMode'
import { currentPlatform } from '../services/agentRunService'
import { usePageStore } from '../amadeus/store/pageStore'
import { useSpaceStore } from '@lcl/engine/spaceRegistry'
import { selectableChatModels } from '../views/chatModelCatalog'
import '../tangu/store/standalone' // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)

const createSessionMock = vi.hoisted(() => vi.fn())
const putSessionConfigMock = vi.hoisted(() => vi.fn())
const listSessionsMock = vi.hoisted(() => vi.fn())
const startRunMock = vi.hoisted(() => vi.fn())
vi.mock('../services/backendService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSession: (...a: unknown[]) => createSessionMock(...a),
  putSessionConfig: (...a: unknown[]) => putSessionConfigMock(...a),
  listSessions: (...a: unknown[]) => listSessionsMock(...a),
  updateSession: () => Promise.resolve({}),
}))
vi.mock('../services/agentRunService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  startRun: (...a: unknown[]) => startRunMock(...a),
}))

const rootless: WorkspaceDescriptor = { key: ROOTLESS_WORKSPACE_KEY, name: '不在项目中工作', kind: 'rootless', path: null, system: true }
const cloudWs: WorkspaceDescriptor = { key: 'cloud:Tangu', name: 'Tangu', kind: 'cloud', path: null, project: 'Tangu' }
const localWs: WorkspaceDescriptor = { key: '/proj', name: 'proj', kind: 'local', path: '/proj' }

describe('newSessionPreset(唯一判定源)', () => {
  it('项目会话恒 work,显式选择也压不过(chat 按定义不带 Project)', () => {
    expect(newSessionPreset('chat', cloudWs, 'web')).toBeUndefined()
    expect(newSessionPreset('chat', localWs, 'desktop')).toBeUndefined()
  })
  it('无根工作区恒 chat(它就是 Chat 的项目,Work 模式里它的 + 建的也是 chat);未选工作区听侧栏模式', () => {
    expect(newSessionPreset('chat', null, 'desktop')).toBe('chat')
    expect(newSessionPreset('work', rootless, 'web')).toBe('chat')
    expect(newSessionPreset('work', null, 'mobile')).toBeUndefined()
  })
  it('未选工作区且没手选模式 → 全端默认 Work', () => {
    expect(newSessionPreset(null, rootless, 'desktop')).toBe('chat')
    expect(newSessionPreset(null, null, 'desktop')).toBeUndefined()
    expect(newSessionPreset(null, null, 'web')).toBeUndefined()
    expect(newSessionPreset(null, null, 'mobile')).toBeUndefined()
  })
})

describe('resolveNewSessionWorkspace(Homepage / send / newSession 共用落点)', () => {
  const tr = ((k: string) => k) as AppState['tr']
  it('显式项目原样保留；Chat 未选项目时明示无根落点', () => {
    expect(resolveNewSessionWorkspace({ sessionMode: 'chat', newChatWs: localWs, desktopMode: 'managed', defaultWsDir: '/default', homeDir: '/home', tr }, 'desktop')).toBe(localWs)
    expect(resolveNewSessionWorkspace({ sessionMode: 'chat', newChatWs: null, desktopMode: 'managed', defaultWsDir: '/default', homeDir: '/home', tr }, 'desktop')).toMatchObject({ key: ROOTLESS_WORKSPACE_KEY, kind: 'rootless' })
  })
  it('Work 未选项目时按端能力落本地默认工作区或默认云 Project', () => {
    expect(resolveNewSessionWorkspace({ sessionMode: 'work', newChatWs: null, desktopMode: 'managed', defaultWsDir: '/default', homeDir: '/home', tr }, 'desktop')).toMatchObject({ key: '/default', kind: 'local', path: '/default' })
    expect(resolveNewSessionWorkspace({ sessionMode: 'work', newChatWs: null, desktopMode: 'external', defaultWsDir: '/default', homeDir: '/home', tr }, 'web')).toMatchObject({ kind: 'cloud', project: DEFAULT_CLOUD_PROJECT })
  })
})

// 用户 2026-10-13 定:在 Amadeus 里呼出的 Tangu(右栏对话面板),工作目录应是 Amadeus 工作区,不是默认工作区。
describe('在 Amadeus Space 里呼出的新对话落在笔记库', () => {
  const tr = ((k: string) => k) as AppState['tr']
  const base = { desktopMode: 'managed' as const, defaultWsDir: '/default', homeDir: '/home', tr }
  beforeEach(() => { useSpaceStore.setState({ activeSpaceId: 'amadeus' }); usePageStore.setState({ vaultRoot: '/vault' }) })
  afterEach(() => { useSpaceStore.setState({ activeSpaceId: 'tangu' }); usePageStore.setState({ vaultRoot: null }) })

  it('Work 且没显式选项目 → 笔记库;套的是库自己的项目默认项,不是默认工作区的', () => {
    expect(resolveNewSessionWorkspace({ ...base, sessionMode: 'work', newChatWs: null }, 'desktop')).toMatchObject({ key: '/vault', kind: 'local', path: '/vault', system: true })
    // 10-14 起笔记库也算项目(isProjectWorkspace:本地且有路径),库里开的新会话套库自己的项目默认项
    expect(newChatProjectPath({ ...base, sessionMode: 'work', newChatWs: null }, 'desktop')).toBe('/vault')
  })
  it('显式选的项目、Chat 模式都压过它(Chat 会话照旧不带项目)', () => {
    expect(resolveNewSessionWorkspace({ ...base, sessionMode: 'work', newChatWs: localWs }, 'desktop')).toBe(localWs)
    expect(resolveNewSessionWorkspace({ ...base, sessionMode: 'chat', newChatWs: null }, 'desktop')).toMatchObject({ kind: 'rootless' })
  })
  it('⚠️ 别的 Space、没有 host FS 的端、库根就是默认工作区 → 照旧', () => {
    expect(resolveNewSessionWorkspace({ ...base, desktopMode: 'external', sessionMode: 'work', newChatWs: null }, 'web')).toMatchObject({ kind: 'cloud', project: DEFAULT_CLOUD_PROJECT })
    expect(resolveNewSessionWorkspace({ ...base, defaultWsDir: '/vault', sessionMode: 'work', newChatWs: null }, 'desktop')).toMatchObject({ key: '/vault', isDefault: true })
    useSpaceStore.setState({ activeSpaceId: 'tangu' })
    expect(resolveNewSessionWorkspace({ ...base, sessionMode: 'work', newChatWs: null }, 'desktop')).toMatchObject({ key: '/default', isDefault: true })
  })
  it.each(['work', 'chat', 'explicit', 'changed', 'failed'])('keeps the intended project for the first %s message during restore', async mode => {
    const initial = useApp.getState()
    let finish!: () => void
    usePageStore.setState({ vaultRoot: null, onlineVaultOpening: new Promise(resolve => { finish = resolve }) })
    useApp.setState({ ...base, sessionMode: mode === 'chat' ? 'chat' : 'work', newChatWs: mode === 'explicit' ? localWs : null,
      activeId: null, newChatCfg: {}, cfg: { ...initial.cfg, modelId: 'm1' } })
    createSessionMock.mockReset().mockResolvedValue(null)
    try {
      const send = useApp.getState().send('Notes', [])
      if (mode === 'chat' || mode === 'explicit') {
        await vi.waitFor(() => expect(createSessionMock).toHaveBeenCalledOnce())
        expect(createSessionMock.mock.calls[0][1]).toMatchObject(mode === 'chat' ? { projectless: true } : { project_path: localWs.path })
      } else {
        await Promise.resolve()
        expect(createSessionMock).not.toHaveBeenCalled()
      }
      if (mode === 'changed') useSpaceStore.setState({ activeSpaceId: 'tangu' })
      usePageStore.setState({ vaultRoot: mode === 'failed' ? null : 'cloud://work', vaultRestoreFailed: mode === 'failed', onlineVaultOpening: undefined })
      finish()
      await send
      if (mode === 'work') expect(createSessionMock.mock.calls[0][1]).toMatchObject({ project_path: 'cloud://work', agent_config: { cwd: 'cloud://work' } })
      if (mode === 'changed' || mode === 'failed') expect(createSessionMock).not.toHaveBeenCalled()
    } finally {
      finish()
      usePageStore.setState({ onlineVaultOpening: undefined, vaultRestoreFailed: false })
      useApp.setState(initial, true)
    }
  })

  it('defers implicit new sessions and mode sessions in the notes sidebar', async () => {
    const initial = useApp.getState()
    let finish!: () => void
    const createInWorkspace = vi.fn(async (_workspace: WorkspaceDescriptor) => {})
    usePageStore.setState({ vaultRoot: null, onlineVaultOpening: new Promise(resolve => { finish = resolve }) })
    useApp.setState({ ...base, sessionMode: 'work', newChatWs: null, activeId: null, createInWorkspace })
    try {
      const sessions = [useApp.getState().newSession(), useApp.getState().newModeSession('work')]
      expect(createInWorkspace).not.toHaveBeenCalled()
      usePageStore.setState({ vaultRoot: 'cloud://work', onlineVaultOpening: undefined })
      finish()
      await Promise.all(sessions)
      expect(createInWorkspace).toHaveBeenCalledTimes(2)
      for (const [workspace] of createInWorkspace.mock.calls) expect(workspace.path).toBe('cloud://work')
    } finally {
      usePageStore.setState({ onlineVaultOpening: undefined })
      useApp.setState(initial, true)
    }
  })

  it('send() 建出来的会话 cwd 就是库根(不再把库另列进 extraRoots)', async () => {
    const initial = useApp.getState()
    useApp.setState({ ...base, sessionMode: 'work', newChatWs: null, activeId: null, newChatCfg: {}, cfg: { ...initial.cfg, modelId: 'm1' } })
    createSessionMock.mockReset(); startRunMock.mockReset()
    createSessionMock.mockImplementation((_t: unknown, init: { project_path?: string; agent_config?: unknown }) =>
      Promise.resolve({ id: 's-vault', title: 'New Chat', model_id: 'm1', created_at: '', updated_at: '', project_path: init.project_path, agent_config: init.agent_config }))
    startRunMock.mockRejectedValue(new Error('stop here'))

    await useApp.getState().send('这篇讲了什么', [])

    expect(createSessionMock.mock.calls[0][1]).toMatchObject({ project_path: '/vault', agent_config: { execMode: 'host', cwd: '/vault' } })
    expect(createSessionMock.mock.calls[0][1].agent_config).not.toHaveProperty('extraRoots')
    useApp.setState(initial, true)
  })
})

describe('newChatProjectPath(send 与选择条状态句共用的「套哪个项目的默认项」)', () => {
  const tr = ((k: string) => k) as AppState['tr']
  const base = { desktopMode: 'managed' as const, defaultWsDir: '/default', homeDir: '/home', tr }
  it('⚠️ 没显式选项目:落到本地默认工作区项目,仍要套它的默认项(Codex 第一轮 B2-1)', () => {
    expect(newChatProjectPath({ ...base, sessionMode: 'work', newChatWs: null }, 'desktop')).toBe('/default')
  })
  it('显式项目按它;chat 预设 / 云端 / 家目录都不套', () => {
    expect(newChatProjectPath({ ...base, sessionMode: 'work', newChatWs: localWs }, 'desktop')).toBe(localWs.path)
    expect(newChatProjectPath({ ...base, sessionMode: 'chat', newChatWs: null }, 'desktop')).toBeNull()
    expect(newChatProjectPath({ ...base, desktopMode: 'external', sessionMode: 'work', newChatWs: null }, 'web')).toBeNull()
    expect(newChatProjectPath({ ...base, defaultWsDir: '/home', sessionMode: 'work', newChatWs: null }, 'desktop')).toBeNull()
  })
})

describe('Chat 模型目录', () => {
  it('本地 sandbox Chat 保留当前后端返回的直连 Provider，只剔除非 LLM 模型', () => {
    const models = [
      { id: 'forsion/gpt', name: 'GPT', provider: 'forsion', source: 'forsion' as const, modelType: 'llm' as const },
      { id: 'local/qwen', name: 'Qwen', provider: 'local', source: 'direct' as const, modelType: 'llm' as const },
      { id: 'local/image', name: 'Image', provider: 'local', source: 'direct' as const, modelType: 'image_gen' as const },
    ]
    expect(selectableChatModels(models).map((m) => m.id)).toEqual(['forsion/gpt', 'local/qwen'])
  })

  it('云 worker 没返回 direct 模型时，目录自然仍只有 Forsion 托管模型', () => {
    const models = [{ id: 'forsion/gpt', name: 'GPT', provider: 'forsion', source: 'forsion' as const }]
    expect(selectableChatModels(models).map((m) => m.id)).toEqual(['forsion/gpt'])
  })
})

describe('侧栏 Chat/Work 模式:端默认解析 + 列表过滤(views/sessionMode.ts)', () => {
  it('effectiveSessionMode:手选优先;没选全端默认 Work', () => {
    expect(effectiveSessionMode(null, 'desktop')).toBe('work')
    expect(effectiveSessionMode(null, 'web')).toBe('work')
    expect(effectiveSessionMode(null, 'mobile')).toBe('work')
    expect(effectiveSessionMode('chat', 'desktop')).toBe('chat')
    expect(effectiveSessionMode('work', 'mobile')).toBe('work')
  })
  it('chat 模式只看无根会话与无根组(不分侧);work 模式全部(含无根);叠加桌面左栏的本地/云端侧过滤时无根恒在', () => {
    const list = [{ id: 'a', projectless: true, project_path: null }, { id: 'b', projectless: false, project_path: '/p' }, { id: 'c', project_path: null }]
    const localSide = (x: { project_path?: string | null }) => !!x.project_path
    expect(sessionsInMode(list, 'chat').map((x) => x.id)).toEqual(['a'])
    expect(sessionsInMode(list, 'chat', localSide).map((x) => x.id)).toEqual(['a']) // chat 不分侧
    expect(sessionsInMode(list, 'work')).toBe(list)
    expect(sessionsInMode(list, 'work', localSide).map((x) => x.id)).toEqual(['a', 'b']) // 本地侧 + 无根恒在
    expect(workspacesInMode([cloudWs, localWs, rootless], 'chat')).toEqual([rootless])
    expect(workspacesInMode([cloudWs, localWs, rootless], 'work')).toHaveLength(3)
    expect(workspacesInMode([cloudWs, localWs, rootless], 'work', (w) => w.kind === 'local')).toEqual([localWs, rootless])
  })
})

describe('applyPreset(唯一物化点,creview F1/F6)', () => {
  it('chat:强制 sandbox/无 cwd,剥掉自选 Agent/外部引擎/计划/群聊残值;work 原样', () => {
    const draft = { execMode: 'host', cwd: '/x', agentSlug: 'qinche', engineId: 'codex', engineModelId: 'm', planMode: true, groupChat: true, thinkingLevel: 'high' } as never
    expect(applyPreset(draft, 'chat')).toMatchObject({ preset: 'chat', execMode: 'sandbox', thinkingLevel: 'high' })
    for (const k of ['cwd', 'agentSlug', 'engineId', 'engineModelId', 'planMode', 'groupChat']) expect((applyPreset(draft, 'chat') as Record<string, unknown>)[k]).toBeUndefined()
    expect(applyPreset(draft, undefined)).toBe(draft)
  })
})

describe('stickyDefaults 思考档分槽(D36)', () => {
  it('chat 缺省「中」(09-19 全端统一;此前是 off),dc 为 null(web/mobile)时同;work 槽的值不串进来', () => {
    expect(stickyDefaults(null, false, 'chat').thinkingLevel).toBe('medium')
    expect(stickyDefaults({ lastThinkingLevel: 'high' } as never, false, 'chat').thinkingLevel).toBe('medium')
    // 用户在 chat 里特意关掉思考,记住的就是 off —— 缺省值不许盖掉它。
    expect(stickyDefaults({ lastChatThinkingLevel: 'off' } as never, false, 'chat').thinkingLevel).toBe('off')
    // work 没记过就不指定:交给 Agent 档位 → 引擎会话缺省。
    expect(stickyDefaults(null, true).thinkingLevel).toBeUndefined()
  })
  it('chat 槽与 work 槽互不污染', () => {
    const dc = { lastThinkingLevel: 'high', lastChatThinkingLevel: 'low' } as never
    expect(stickyDefaults(dc, false, 'chat').thinkingLevel).toBe('low')
    expect(stickyDefaults(dc, false).thinkingLevel).toBe('high')
    expect(stickyDefaults({ lastChatThinkingLevel: 'high' } as never, false).thinkingLevel).toBeUndefined() // work 不读 chat 槽
  })
})

describe('currentPlatform 每次现算', () => {
  const g = globalThis as { window?: unknown }
  afterEach(() => { delete g.window })
  it('node 无 window → desktop;cloudWeb → web;mobile → mobile', () => {
    expect(currentPlatform()).toBe('desktop')
    g.window = { tangu: { cloudWeb: true } }
    expect(currentPlatform()).toBe('web')
    g.window = { tangu: { mobile: true } }
    expect(currentPlatform()).toBe('mobile')
  })
})

const initial = useApp.getState()
let oldServer = false // 老引擎:POST 忽略 agent_config,回来的行里是 null
const created = (id: string, init: { model_id?: string; projectless?: boolean; agent_config?: unknown }) =>
  ({ id, title: 'New Chat', model_id: init?.model_id ?? null, created_at: '', updated_at: '', projectless: !!init?.projectless, agent_config: oldServer ? null : (init?.agent_config ?? null) })
const createdInit = (): Record<string, unknown> => createSessionMock.mock.calls[0][1]
const createdCfg = (): Record<string, unknown> => createdInit().agent_config as Record<string, unknown>

describe('新建 chat 会话:恒 projectless + sandbox,初始配置随 POST 原子落库', () => {
  const g = globalThis as { window?: unknown }
  beforeEach(() => {
    useApp.setState(initial, true)
    useApp.setState({
      tr: ((k: string) => k) as AppState['tr'],
      activeId: null,
      desktopMode: 'external', // web 云壳:引擎在云端,无 host FS
      modelsResp: { models: [], defaultModelId: 'backend-default' } as unknown as AppState['modelsResp'],
    })
    oldServer = false
    createSessionMock.mockReset()
    putSessionConfigMock.mockReset()
    listSessionsMock.mockReset()
    startRunMock.mockReset()
    usePageStore.setState({ vaultRoot: null })
    createSessionMock.mockImplementation((_cfg: unknown, init: { model_id?: string; projectless?: boolean; agent_config?: unknown }) => Promise.resolve(created('s-new', init)))
    putSessionConfigMock.mockResolvedValue({})
    startRunMock.mockRejectedValue(new Error('stop here')) // 建会话之后就够断言了
  })
  afterEach(() => { delete g.window })

  it('send():web 端未选工作区 → 默认 Work → 默认云项目、sandbox、无 preset', async () => {
    g.window = { tangu: { cloudWeb: true } }
    await useApp.getState().send('你好', [])
    expect(createSessionMock).toHaveBeenCalledTimes(1)
    const init = createdInit()
    expect(init).toMatchObject({ project_name: DEFAULT_CLOUD_PROJECT })
    expect(init).not.toHaveProperty('project_path')
    expect(createdCfg()).toMatchObject({ execMode: 'sandbox', workspaceProject: DEFAULT_CLOUD_PROJECT })
    expect(createdCfg()).not.toHaveProperty('preset')
    const cfg = startRunMock.mock.calls[0]?.[1].agentConfig
    expect(cfg).toMatchObject({ execMode: 'sandbox', workspaceProject: DEFAULT_CLOUD_PROJECT })
    expect(cfg).not.toHaveProperty('preset')
    expect(useApp.getState().sessionMode).toBeNull() // 模式是持久状态,建会话不消费它(null = 默认 Work)
    expect(putSessionConfigMock).not.toHaveBeenCalled()
  })

  it('老引擎(POST 忽略 agent_config)→ 回来的 agent_config 为空 → 补一次 PUT,内容同 init', async () => {
    oldServer = true
    g.window = { tangu: { cloudWeb: true } }
    useApp.setState({ sessionMode: 'chat' })
    await useApp.getState().send('你好', [])
    expect(putSessionConfigMock).toHaveBeenCalledTimes(1)
    expect(putSessionConfigMock.mock.calls[0][2]).toEqual(createdCfg())
    expect(putSessionConfigMock.mock.calls[0][2]).toMatchObject({ preset: 'chat', execMode: 'sandbox' })
  })

  it('send():桌面端未选工作区默认 work(落默认 Tangu Project);空态显式选 chat 则强制无根 sandbox', async () => {
    useApp.setState({ desktopMode: 'managed', defaultWsDir: '/default' })
    await useApp.getState().send('你好', [])
    expect(createdInit()).toMatchObject({ project_path: '/default' })
    expect(createdCfg()).not.toHaveProperty('preset')
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).not.toHaveProperty('preset')

    createSessionMock.mockClear(); startRunMock.mockClear()
    useApp.setState({ activeId: null, sessionMode: 'chat' })
    await useApp.getState().send('随便聊聊', [])
    expect(createdInit()).toMatchObject({ projectless: true })
    expect(createdInit()).not.toHaveProperty('project_path')
    expect(startRunMock.mock.calls[0]?.[1].agentConfig).toMatchObject({ execMode: 'sandbox', preset: 'chat' })
    expect(startRunMock.mock.calls[0]?.[1].agentConfig.cwd).toBeUndefined()
  })

  it('creview F1:草稿残留的外部引擎/计划/host 审批在 chat 下被剥掉(否则 chat 走 ACP 直打真实磁盘)', async () => {
    useApp.setState({
      desktopMode: 'managed', defaultWsDir: '/default', sessionMode: 'chat', defaultAgentSlug: 'xyra',
      newChatCfg: { agentSlug: 'qinche', engineId: 'codex', engineModelId: 'gpt', planMode: true, groupChat: true, execMode: 'host', approvalMode: 'full-auto' } as never,
    })
    await useApp.getState().send('你好', [])
    const cfg = createdCfg()
    expect(cfg).toMatchObject({ preset: 'chat', execMode: 'sandbox', agentSlug: 'xyra' })
    for (const k of ['engineId', 'engineModelId', 'planMode', 'groupChat', 'cwd']) expect(cfg[k]).toBeUndefined()
    expect(startRunMock.mock.calls[0]?.[1].agentConfig.engineId).toBeUndefined()
  })

  it('send():项目工作区里选了 chat 也不生效(项目会话恒 work)', async () => {
    useApp.setState({ newChatWs: cloudWs, sessionMode: 'chat' })
    await useApp.getState().send('你好', [])
    expect(createdInit()).toMatchObject({ project_name: 'Tangu' })
    expect(createdCfg()).toMatchObject({ workspaceProject: 'Tangu' })
    expect(createdCfg()).not.toHaveProperty('preset')
  })

  it('createInWorkspace(无根)→ chat 会话:projectless + sandbox + preset 随 POST;云项目 → work', async () => {
    useApp.setState({ defaultAgentSlug: 'xyra' })
    await useApp.getState().createInWorkspace(rootless)
    expect(createdInit()).toMatchObject({ projectless: true })
    expect(createdCfg()).toMatchObject({ execMode: 'sandbox', preset: 'chat', thinkingLevel: 'medium', agentSlug: 'xyra' })
    expect(createdCfg()).not.toHaveProperty('workspaceProject')
    expect(putSessionConfigMock).not.toHaveBeenCalled()

    createSessionMock.mockClear()
    await useApp.getState().createInWorkspace(cloudWs)
    expect(createdInit()).toMatchObject({ project_name: 'Tangu' })
    expect(createdCfg()).toMatchObject({ workspaceProject: 'Tangu' })
    expect(createdCfg()).not.toHaveProperty('preset')
  })

  it('newSession()(/new、侧栏按钮)三种落点:web 默认 → 默认云项目;web 显式 chat → 无根;桌面 → 默认工作区', async () => {
    g.window = { tangu: { cloudWeb: true } }
    await useApp.getState().newSession()
    expect(createdInit()).toMatchObject({ project_name: DEFAULT_CLOUD_PROJECT })
    expect(createdCfg()).toMatchObject({ execMode: 'sandbox', workspaceProject: DEFAULT_CLOUD_PROJECT })
    expect(createdCfg()).not.toHaveProperty('preset')

    createSessionMock.mockClear()
    useApp.setState({ activeId: null, sessionMode: 'chat' })
    await useApp.getState().newSession()
    expect(createdInit()).toMatchObject({ projectless: true })
    expect(createdCfg()).toMatchObject({ execMode: 'sandbox', preset: 'chat' })

    delete g.window; createSessionMock.mockClear()
    useApp.setState({ desktopMode: 'managed', defaultWsDir: '/default', activeId: null, sessionMode: null })
    await useApp.getState().newSession()
    expect(createdInit()).toMatchObject({ project_path: '/default' })
    expect(createdCfg()).not.toHaveProperty('preset')
  })

  it('setSessionMode:持久(localStorage);选 chat 清空工作区选择(chat 无项目);选 work 从无根退回端默认;切模式丢草稿思考档', () => {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage ??= {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) },
    }
    useApp.setState({ newChatWs: cloudWs, newChatCfg: { thinkingLevel: 'high', approvalMode: 'auto-edit' } as never })
    useApp.getState().setSessionMode('chat')
    expect(useApp.getState().sessionMode).toBe('chat')
    expect(useApp.getState().newChatWs).toBeNull()
    expect(useApp.getState().newChatCfg).not.toHaveProperty('thinkingLevel')
    expect(useApp.getState().newChatCfg).toMatchObject({ approvalMode: 'auto-edit' })
    expect(newSessionPreset(useApp.getState().sessionMode, useApp.getState().newChatWs, 'desktop')).toBe('chat')
    expect(localStorage.getItem('forsion_tangu_session_mode')).toBe('chat')
    useApp.setState({ newChatWs: rootless })
    useApp.getState().setSessionMode('work')
    expect(useApp.getState().newChatWs).toBeNull()
    expect(localStorage.getItem('forsion_tangu_session_mode')).toBe('work')
  })

  it('setSessionEngine:chat 会话不委托外部引擎(空操作,不 PUT);work 会话照旧', () => {
    useApp.setState({ configBySession: { c1: { preset: 'chat' }, w1: {} } })
    useApp.getState().setSessionEngine('codex', 'c1')
    expect(useApp.getState().configBySession.c1).toEqual({ preset: 'chat' })
    expect(putSessionConfigMock).not.toHaveBeenCalled()
    useApp.getState().setSessionEngine('codex', 'w1')
    expect(useApp.getState().configBySession.w1).toMatchObject({ engineId: 'codex' })
  })

  it('refreshSessions:列表自带的 agent_config 预填本地缺席的会话(重载后 chat 立刻按 chat 渲染),本地已有的不覆盖', async () => {
    listSessionsMock.mockImplementation((_c: unknown, archived: boolean) => Promise.resolve(archived ? [] : [
      { id: 'p1', title: 't', model_id: null, archived: false, emoji: null, agent_config: { preset: 'chat', execMode: 'sandbox' }, created_at: '', updated_at: '' },
      { id: 'p2', title: 't', model_id: null, archived: false, emoji: null, agent_config: { preset: 'chat' }, created_at: '', updated_at: '' },
    ]))
    useApp.setState({ configBySession: { p2: { thinkingLevel: 'high' } } })
    await useApp.getState().refreshSessions(useApp.getState().cfg)
    expect(useApp.getState().configBySession.p1).toEqual({ preset: 'chat', execMode: 'sandbox' })
    expect(useApp.getState().configBySession.p2).toEqual({ thinkingLevel: 'high' }) // local-wins
  })

  it('chat 会话里调思考档只写 chat 槽;work 会话只写 work 槽', () => {
    g.window = { tangu: {} } // rememberDefaults 会经 window.tangu?.setConfig 落盘(可选链,桌面壳缺席即跳过)
    useApp.setState({ desktopConfig: {} as never, configBySession: { c1: { preset: 'chat' }, w1: {} }, activeId: 'c1' })
    useApp.getState().setSessionThinking('high', 'c1')
    expect(useApp.getState().desktopConfig).toMatchObject({ lastChatThinkingLevel: 'high' })
    expect(useApp.getState().desktopConfig).not.toHaveProperty('lastThinkingLevel')
    useApp.getState().setSessionThinking('low', 'w1')
    expect(useApp.getState().desktopConfig).toMatchObject({ lastChatThinkingLevel: 'high', lastThinkingLevel: 'low' })
  })
})
