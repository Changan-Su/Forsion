// @vitest-environment happy-dom
import React, { act } from 'react'
import { Composer2 } from './Composer2'
import { NewChatComposer, sendFromNewChat, sendGate } from '../newChatComposer'
import { ChatView } from '../ChatView'
import { useSpaceStore, useWorkspace } from '@lcl/engine'
import * as backend from '../../services/backendService'
import * as runs from '../../services/agentRunService'
import { installAccountTransition } from '../../services/accountTransition'
import { useCodeStudio } from '../../stores/codeStudioStore'
import { usePageStore } from '../../amadeus/store/pageStore'
import { openNewChatTab } from '../../sessionNav'
import { addDraftFile, removeDraftFile } from './composerUploads'
import { quoteAdded, quoteNoted, NO_QUOTE_DRAFT } from './quotes'
import * as aside from './btwStore'
import '../../tangu/store/standalone'
import { currentStartup, useApp } from '../../stores/appStore'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useComposerReady } from '../../components/TargetHealthNotice'
import { bindSession, forgetSession, resetFocusForTests, useEngineFocus } from '../../services/engine/targets'
import { noteHealth, resetHealth } from '../../services/engine/health'
import { appendCanvasReferences, appendCreationPick, NEW_CHAT_DRAFT, appendReviewDraft, bindDraftRecall, clearDraft, moveDraft, moveDraftSend, sendReplyOnce, setDraftField, useComposerDrafts, useDraftField, watchInboxDraftAccounts } from './composerDrafts'

// 用户报的:在一个会话里打了没发的字,切到别的会话被带了过去。草稿按会话存,输入框只是它的视图。
let host: HTMLDivElement
let root: Root
let setText: (v: string | ((d: string) => string)) => void
const Box = ({ sessionId }: { sessionId: string | null }): React.ReactElement => {
  const [text, set] = useDraftField(sessionId ?? NEW_CHAT_DRAFT, 'text')
  setText = set
  return React.createElement('textarea', { value: text, readOnly: true })
}
const show = (sessionId: string | null) => act(async () => { root.render(React.createElement(Box, { sessionId })) })
const shown = (): string => host.querySelector('textarea')!.value

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useComposerDrafts.setState({}, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); vi.unstubAllGlobals() })

it('普通消息等待确认时重复点击和回车只提交一次，失败可重试，成功后可再发相同内容', async () => {
  const sent: string[] = []
  let finish!: (ok: boolean) => void
  setDraftField('A', 'text', 'hello')
  await act(async () => {
    root.render(React.createElement(Composer2, {
      sessionId: 'A', disabled: false, running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend(text) {
        sent.push(text)
        return new Promise<boolean>(resolve => { finish = resolve })
      },
    }))
  })
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  await act(async () => { button().click() })
  await act(async () => {
    button().click()
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(sent).toEqual(['hello'])
  expect(button().disabled).toBe(true)
  await act(async () => { finish(false) })
  expect(shown()).toBe('hello')
  await act(async () => { button().click() })
  await act(async () => { finish(true) })
  expect(shown()).toBe('')
  await act(async () => { setDraftField('A', 'text', 'hello') })
  await act(async () => { button().click() })
  await act(async () => { finish(true) })
  expect(sent).toEqual(['hello', 'hello', 'hello'])
})

describe('本机引擎启动时的输入', () => {
  const original = useApp.getState()
  const remote = { kind: 'unit', unitId: '7f0e8a52-0000-4000-8000-00000000000b' } as const
  const sent = vi.fn(async (_session: string | null, _text: string) => true)
  const toast = vi.fn()
  const originalSpaces = useSpaceStore.getState()
  const originalWorkspace = useWorkspace.getState()
  const originalStudio = useCodeStudio.getState()
  const originalRoot = usePageStore.getState().vaultRoot
  const bridge = window.tangu
  const boot = async () => {
    type Host = NonNullable<typeof window.tangu>
    type Status = Parameters<NonNullable<Host['onBackendStatus']>>[0]
    type Changed = Parameters<NonNullable<Host['onAuthChanged']>>[0]
    let status!: Status
    let configChanged!: (mode?: 'external' | 'managed') => void
    let prepare!: () => Promise<void>
    const changed = new Set<Changed>()
    const snapshot = { state: 'starting' as const, url: null, pid: null, lastError: null }
    const ready = { ...snapshot, state: 'ready' as const, url: 'http://127.0.0.1:1', pid: 1 }
    const stored = { ...original.cfg, mode: 'managed' as const, cloudUrl: '', sandbox: 'auto' as const, backendState: snapshot }
    const local = { ...stored, backendUrl: ready.url, token: 'local', backendState: ready }
    const external = { ...stored, mode: 'external' as const, backendUrl: 'https://example.test', token: 'external' }
    let config: typeof stored | typeof local | typeof external = stored
    window.tangu = {
      getConfig: async () => config,
      onConfigChanged: cb => { configChanged = cb; return () => {} },
      onBackendStatus: cb => { status = cb; return () => {} },
      onAuthWillChange: cb => { prepare = cb; return () => {} },
      onAuthChanged: cb => { changed.add(cb); return () => { changed.delete(cb) } },
    } as Host
    const dispose = installAccountTransition()
    await useApp.getState().boot()
    status(snapshot)
    return {
      starting: () => status(snapshot),
      ready: (token = local.token) => { config = { ...local, token }; status(ready) },
      crash: () => status({ ...snapshot, state: 'crashed' }),
      external: () => { config = external; configChanged('external'); return external },
      prepare, change: () => changed.forEach(cb => cb({ loggedIn: true, committed: false })),
      stop: () => { status({ ...snapshot, state: 'stopped' }); dispose() },
    }
  }
  const row = (id: string, path?: string) => ({ id, title: 'Notes', project_path: path, agent_config: {}, updated_at: '', created_at: '' } as (typeof original.sessions)[number])
  const chatView = (studio = false) => act(async () => {
    const params = { studio }
    root.render(React.createElement(ChatView, {
      leaf: { type: 'chat', id: 'chat', loc: 'main', params, setTitle() {}, setParams() {}, close() {} },
      params,
    }))
  })
  const engine = () => {
    const create = vi.spyOn(backend, 'createSession').mockResolvedValue(row('fresh'))
    const start = vi.spyOn(runs, 'startRun').mockImplementation(async (_target, { sessionId }) => ({
      userMessageId: 'user-' + sessionId, assistantMessageId: 'reply-' + sessionId, runId: 'run-' + sessionId,
    } as Awaited<ReturnType<typeof runs.startRun>>))
    vi.spyOn(runs, 'subscribeRunEvents').mockImplementation(() => new Promise(() => {}))
    return { create, start }
  }
  const home = (dispatch = sendFromNewChat) => act(async () => {
    useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [{ id: 'tangu' } as (typeof originalSpaces.spaces)[number]] })
    useWorkspace.setState({ openView: vi.fn() })
    root.render(React.createElement(NewChatComposer, { onDispatch: dispatch, onInputModeChange() {} }))
  })
  function Chat({ id, locked }: { id: string | null; locked: boolean }) {
    return React.createElement(Composer2, {
      sessionId: id, disabled: locked, targetReady: useComposerReady(id),
      running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend: text => sent(id, text),
    })
  }
  const listed = new Set<string>()
  const renderChat = (id: string | null, locked = false) => act(async () => {
    if (id) listed.add(id)
    root.render(React.createElement(Chat, { id, locked }))
  })
  const field = () => host.querySelector('textarea')!
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  const enter = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  const type = (text: string, start = 0) => act(async () => {
    field().setSelectionRange(start, field().value.length)
    field().dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: text.slice(start) }))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
    field().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text.slice(start) }))
  })
  let startup: Awaited<ReturnType<typeof boot>>
  const connect = () => act(async () => { startup.ready() })
  beforeEach(async () => {
    sent.mockClear()
    toast.mockClear()
    vi.spyOn(runs, 'testConnection').mockResolvedValue({ ok: true, message: 'ok' })
    listed.clear()
    vi.spyOn(backend, 'listSessions').mockImplementation(async (_, archived) => archived ? [] :
      listed.size ? [...listed].map(id => row(id)) : useApp.getState().sessions)
    vi.spyOn(backend, 'listModels').mockResolvedValue({ defaultModelId: 'model', models: [], directProviders: [] })
    vi.spyOn(backend, 'readAgents').mockResolvedValue([])
    vi.spyOn(backend, 'getAgentsMeta').mockResolvedValue({ order: [], defaultSlug: 'helper' })
    vi.spyOn(backend, 'listTeams').mockResolvedValue([])
    vi.spyOn(backend, 'getProjectSettings').mockResolvedValue(null)
    useApp.setState({ desktopMode: 'managed', cfgLoaded: true, canDraftWhileStarting: true, connState: 'idle', toast, tr: key => key })
    startup = await boot()
  })
  afterEach(async () => {
    await act(async () => {
      root.render(null)
      startup.stop()
      vi.useRealTimers()
      vi.restoreAllMocks()
      window.tangu = bridge
      usePageStore.setState({ vaultRoot: originalRoot })
      useWorkspace.setState(originalWorkspace, true)
      useSpaceStore.setState(originalSpaces, true)
      useCodeStudio.setState(originalStudio, true)
      useApp.setState(original, true)
      forgetSession('A')
      resetFocusForTests()
      resetHealth()
    })
  })

  const project = (path: string) => ({ path, key: path, name: 'Work', kind: 'local' as const })
  const file = { name: 'report.txt', data: 'YQ==', mimeType: 'text/plain', size: 1 }

  it.each(['gone', 'engine-auth'] as const)('本机终局状态 %s 取消待发并保留输入', async state => {
    await renderChat('A')
    await type('keep')
    await act(async () => { enter() })
    await act(async () => { noteHealth('home', state === 'gone' ? { state } : { state, since: 1 }) })
    expect(field().disabled).toBe(true)
    expect(currentStartup().waiting).toBe(0)
    await connect()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('keep')
  })

  it('就绪广播和返回的地址不一致时不探测或派发待发消息', async () => {
    await renderChat('A')
    await type('keep')
    await act(async () => { enter() })
    const config = await window.tangu!.getConfig()
    vi.spyOn(window.tangu!, 'getConfig').mockResolvedValue({
      ...config, backendUrl: 'https://example.test', token: 'external',
      backendState: { state: 'ready', url: 'http://127.0.0.1:1', pid: 1, lastError: null },
    })
    await connect()
    expect(runs.testConnection).not.toHaveBeenCalled()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('keep')
  })

  it('探测未完成时换了托管凭据，取消原待发', async () => {
    let finish!: () => void
    vi.mocked(runs.testConnection).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ok: true, message: 'ok' })
    }))
    await renderChat('A')
    await type('keep')
    await act(async () => { enter() })
    await connect()
    await act(async () => { startup.ready('changed') })
    await act(async () => { finish() })
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('keep')
    expect(currentStartup().waiting).toBe(0)
  })

  it('就绪配置超时后释放待发，迟到的配置不能重启发送', async () => {
    vi.useFakeTimers()
    await renderChat('A')
    await type('keep')
    await act(async () => { enter() })
    let finish!: () => void
    const get = window.tangu!.getConfig
    vi.spyOn(window.tangu!, 'getConfig').mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(get())
    }))
    await connect()
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(currentStartup().waiting).toBe(0)
    expect(shown()).toBe('keep')
    await act(async () => { finish() })
    expect(sent).not.toHaveBeenCalled()
  })

  it('列表返回后才删除的会话不自动重建，拒绝时草稿仍在', async () => {
    const { start } = engine()
    start.mockRejectedValueOnce(Object.assign(new Error('missing'), { status: 404 }))
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    await chatView()
    await type('keep')
    await act(async () => { enter() })
    await connect()
    expect(start.mock.calls[0][1]).toMatchObject({ requireExistingSession: true, sessionId: 'A' })
    expect(shown()).toBe('keep')
  })

  it('刷新后才删除原会话，工作区拒绝待发上传时保留文件和正文', async () => {
    const { start } = engine()
    const uploads: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/agent/workspace/upload')) throw new Error('offline')
      uploads.push(JSON.parse(String(init?.body)))
      return new Response('{}', { status: 404 })
    }))
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    setDraftField('A', 'wsFiles', [file])
    await chatView()
    await type('keep')
    await act(async () => { enter() })
    await connect()
    expect(uploads).toEqual([expect.objectContaining({ sessionId: 'A', requireExistingSession: true })])
    expect(start).not.toHaveBeenCalled()
    expect(useComposerDrafts.getState().A).toMatchObject({ text: 'keep', wsFiles: [file] })
  })

  it('项目设置只有成功返回的空值才可套用默认项', async () => {
    vi.mocked(backend.getProjectSettings).mockRestore()
    const { start, create } = engine()
    useApp.setState({ newChatWs: project('/Work'), projectSettingsByPath: { '/Work': null } })
    await home()
    await type('keep')
    await act(async () => { enter() })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    await connect()
    expect(shown()).toBe('keep')
    expect(create).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it('已经连接时仍按普通消息发送未注册的命令', async () => {
    await connect()
    await renderChat('A')
    await type('/unknown Notes')
    await act(async () => { enter() })
    expect(sent.mock.calls).toEqual([['A', '/unknown Notes']])
  })

  it('未收到本轮就绪配置，手动探测成功也不能认领待发', async () => {
    await renderChat('A')
    await type('keep')
    await renderChat('B')
    await renderChat('A')
    expect(shown()).toBe('keep')
    await act(async () => { enter(); button().click() })
    await act(async () => { await useApp.getState().connect(useApp.getState().cfg) })
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('keep')
  })

  it.each(['settings', 'main', 'broadcast'])('切外部时撤销待发，旧引擎停止不影响 %s 窗口的重连', async entry => {
    await renderChat('A')
    await type('local')
    await act(async () => { enter() })
    await act(async () => {
      const external = startup.external()
      if (entry === 'broadcast') return
      const cfg = { backendUrl: external.backendUrl, token: external.token, modelId: '' }
      if (entry === 'settings') useApp.getState().patchConfig(cfg)
      else useApp.setState({ cfg })
      await useApp.getState().connect(cfg)
    })
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('local')
    expect(currentStartup().waiting).toBe(0)
    await act(async () => startup.stop())
    expect(useApp.getState()).toMatchObject({ desktopMode: 'external', connState: 'ok' })
    expect(useApp.getState().cfg.backendUrl).toBe('https://example.test')
    expect(field().disabled).toBe(false)
  })

  it('连接模式有分歧时不放开本机输入', async () => {
    await renderChat(null)
    expect(field().disabled).toBe(false)
    await act(async () => { useApp.setState({ desktopMode: 'external' }) })
    expect(field().disabled).toBe(true)
  })

  it('刷新后原会话已删除，不补写权限、上传或重建会话', async () => {
    const { start, create } = engine()
    const upload = vi.spyOn(backend, 'uploadWorkspaceFiles')
    useApp.setState({ activeId: 'A', sessions: [row('A'), row('B')] })
    vi.mocked(backend.listSessions).mockImplementation(async (_, archived) => archived ? [] : [row('B')])
    setDraftField('A', 'wsFiles', [file])
    await chatView()
    await type('keep')
    await act(async () => { enter() })
    await connect()
    expect(upload).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(useComposerDrafts.getState().A).toMatchObject({ text: 'keep', wsFiles: [file] })
  })

  it.each(['A', null])('切库后取消本机工作的待发 [%s]', async id => {
    const { start, create } = engine()
    const upload = vi.spyOn(backend, 'uploadWorkspaceFiles')
    usePageStore.setState({ vaultRoot: '/Notes' })
    useApp.setState({
      activeId: id, sessions: [row('A', '/Work')], newChatWs: project('/Work'), sessionMode: 'work',
      configBySession: { A: { execMode: 'host', cwd: '/Work' } },
    })
    setDraftField(id ?? 'new', 'wsFiles', [file])
    await chatView()
    await type('keep')
    await act(async () => { enter() })
    await act(async () => { usePageStore.setState({ vaultRoot: '/Library' }) })
    await connect()
    expect(create).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(useApp.getState().configBySession.A.extraRoots).toBeUndefined()
    expect(useComposerDrafts.getState()[id ?? 'new']).toMatchObject({ text: 'keep', wsFiles: [file] })
  })

  it.each(['first', 'second'])('握手前发出的身份查询迟到，不能把未确认的草稿交给新账号 [%s]', async result => {
    const stop = watchInboxDraftAccounts(useApp)
    const auth = (accountId: string) => ({ accountId, loggedIn: true, username: null, cloudUrl: '', tokenSource: null })
    let reply!: (id: string) => void
    window.tangu!.authStatus = vi.fn(async () => auth('second'))
      .mockImplementationOnce(() => new Promise(resolve => { reply = id => resolve(auth(id)) }))
    try {
      setDraftField('A', 'wsFiles', [file])
      await renderChat('A')
      await type('keep')
      await act(async () => { enter() })
      await act(async () => { await startup.prepare() })
      expect(shown()).toBe('')
      await act(async () => { startup.change() })
      await act(async () => { reply(result) })
      expect(shown()).toBe('')
      await act(async () => { enter(); startup.ready() })
      expect(sent).not.toHaveBeenCalled()
      await type('other')
      await act(async () => { useApp.setState({ authInfo: auth('first') }) })
      if (result === 'first') expect(useComposerDrafts.getState().A).toMatchObject({ text: 'keep', wsFiles: [file] })
      else expect(shown()).not.toBe('keep')
      await act(async () => { useApp.setState({ authInfo: auth('second') }) })
      expect(shown()).toBe('other')
    } finally { stop() }
  })

  it.each(['草稿', '/work Notes'])('区分全选重写和末尾追加 [%s]', async originalText => {
    vi.spyOn(backend, 'getCustomCommands').mockResolvedValue([{ name: 'work', description: 'Work' }])
    vi.spyOn(backend, 'expandCustomCommand').mockResolvedValue('expanded')
    for (const id of ['A', 'B']) {
      await renderChat(id)
      await type(originalText)
      await act(async () => { enter(); button().click(); enter() })
      await type(originalText + '二版', id === 'A' ? 0 : originalText.length)
    }
    await act(async () => { startup.ready(); startup.ready() })
    const message = originalText === '草稿' ? originalText : 'expanded'
    expect(sent.mock.calls).toEqual([['A', message], ['B', message]])
    expect(useComposerDrafts.getState().A.text).toBe(originalText + '二版')
    expect(useComposerDrafts.getState().B.text).toBe('二版')
    expect(runs.testConnection).toHaveBeenCalledTimes(1)
  })

  it('同名文件在失败后都可取回，重发时目标路径互不覆盖', async () => {
    const { start } = engine()
    const upload = vi.spyOn(backend, 'uploadWorkspaceFiles').mockResolvedValue({ success: true, saved: 2, total: 2, errors: [] })
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    addDraftFile('A', 'wsFiles', file, null)
    await chatView()
    await type('keep')
    await act(async () => { enter() })
    await act(async () => {
      removeDraftFile('A', 'wsFiles', file)
      addDraftFile('A', 'wsFiles', { ...file, data: 'Yg==' }, null)
      startup.crash()
    })
    expect(toast).toHaveBeenCalledWith('engine.home.failed', true)
    expect(useComposerDrafts.getState().A.wsFiles.map(f => f.data).sort()).toEqual(['YQ==', 'Yg=='])
    await connect()
    expect(start).not.toHaveBeenCalled()
    await act(async () => { enter() })
    expect(upload).toHaveBeenCalledTimes(1)
    const paths = upload.mock.calls[0][2]
    expect(paths.map(f => f.content).sort()).toEqual(['YQ==', 'Yg=='])
    expect(new Set(paths.map(f => f.path)).size).toBe(2)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('建会话回执迟到，项目 B 的草稿和授权仍留在 B', async () => {
    const { start, create } = engine()
    let finish!: () => void
    create.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(row('fresh', '/Work')) }))
    useApp.setState({ newChatWs: project('/Work'), newChatCfg: { extraRoots: ['/Notes'] } })
    await home()
    await type('first')
    await act(async () => { enter() })
    await connect()
    expect(create.mock.calls[0][1]?.project_path).toBe('/Work')
    await act(async () => { useApp.setState({ newChatWs: project('/Other'), newChatCfg: { extraRoots: ['/Notes'] } }) })
    await type('second')
    await act(async () => { finish() })
    expect(start.mock.calls.map(([, p]) => [p.sessionId, p.message])).toEqual([['fresh', 'first']])
    expect(shown()).toBe('second')
    expect(useComposerDrafts.getState().fresh).toBeUndefined()
    expect(useApp.getState().newChatCfg.extraRoots).toEqual(['/Notes'])
  })

  it('显式另开空白对话后，原对话的验证命令不写进新配置', async () => {
    useWorkspace.setState({ openView: vi.fn() })
    useApp.setState({ newChatWs: project('/Work'), newChatCfg: { verifyCommand: 'check' }, sessionMode: 'work' })
    await chatView()
    await type('/verify npm test')
    await act(async () => { enter() })
    await act(async () => { openNewChatTab() })
    await connect()
    expect(useApp.getState().newChatCfg.verifyCommand).toBeUndefined()
    await act(async () => { useApp.getState().setNewChatWs(project('/Work')) })
    expect(shown()).toBe('/verify npm test')
  })

  it.each(['team', 'project', 'model', 'invalid', 'empty', 'defaults'])('待发建会话只采用已确认的项目设置和目录 [%s]', async scenario => {
    const { create, start } = engine()
    const settings = { defaultTeam: 'work', approvalMode: 'readonly' as const }
    useApp.setState({ newChatWs: project('/Work'), sessionMode: 'work' })
    await home()
    await type('keep')
    await act(async () => { enter() })
    if (scenario !== 'empty') vi.mocked(backend.getProjectSettings).mockResolvedValue(settings)
    if (scenario === 'project') vi.mocked(backend.getProjectSettings).mockRejectedValue(new DOMException('timeout', 'TimeoutError'))
    if (scenario === 'model') vi.mocked(backend.listModels).mockRejectedValue(new Error('offline'))
    if (scenario === 'invalid') vi.mocked(backend.listModels).mockResolvedValue({} as Awaited<ReturnType<typeof backend.listModels>>)
    const teams = [{ slug: 'work', members: [{ slug: 'one' }, { slug: 'two' }] }] as typeof original.teams
    if (scenario === 'team') {
      vi.mocked(backend.listTeams).mockRestore()
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })))
    } else vi.mocked(backend.listTeams).mockResolvedValue(scenario === 'empty' ? [] : teams)
    await connect()
    if (scenario === 'empty' || scenario === 'defaults') {
      expect(create).toHaveBeenCalledTimes(1)
      expect(start).toHaveBeenCalledTimes(1)
      if (scenario === 'defaults') expect(create.mock.calls[0][1]?.agent_config).toMatchObject({ groupAgents: ['one', 'two'], approvalMode: 'readonly' })
    } else {
      expect(create).not.toHaveBeenCalled()
      expect(start).not.toHaveBeenCalled()
      expect(shown()).toBe('keep')
      expect(button().disabled).toBe(false)
      expect(currentStartup().waiting).toBe(0)
    }
  })

  it('团队头像的响应体未返回也可发送', async () => {
    vi.mocked(backend.listTeams).mockResolvedValue([{ slug: 'work', members: [], avatar: 'avatar.png' }] as typeof original.teams)
    let finish!: () => void
    const avatar = vi.spyOn(backend, 'fetchTeamAvatar').mockImplementation(() => new Promise(resolve => { finish = () => resolve('') }))
    await renderChat('A')
    await type('send')
    await act(async () => { enter() })
    await connect()
    try {
      expect(avatar).toHaveBeenCalledTimes(1)
      expect(sent.mock.calls).toEqual([['A', 'send']])
    } finally { await act(async () => { finish() }) }
  })

  it('模型响应体超时释放锁和订阅，迟到的结果不补发', async () => {
    vi.useFakeTimers()
    vi.mocked(backend.listModels).mockRestore()
    let finish!: () => void
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!String(url).includes('/agent/models?')) throw new Error('offline')
      const reply = new Response('{}')
      reply.json = () => new Promise(resolve => { finish = () => resolve({ models: [], defaultModelId: 'model' }) })
      return reply
    }))
    await renderChat('A')
    await type('keep')
    const released = vi.fn()
    const subscribe = useEngineFocus.subscribe
    vi.spyOn(useEngineFocus, 'subscribe').mockImplementation(listener => {
      const off = subscribe(listener)
      return () => { released(); off() }
    })
    await act(async () => { enter() })
    await connect()
    expect(currentStartup().waiting).toBe(1)
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
      expect(currentStartup().waiting).toBe(0)
      expect(released).toHaveBeenCalled()
      expect(button().disabled).toBe(false)
      expect(shown()).toBe('keep')
    } finally { await act(async () => { finish() }) }
    expect(sent).not.toHaveBeenCalled()
  })

  it.each(['empty', 'partial', 'expand', 'invalid', 'success'])('自定义命令无法确认时保留原文 [%s]', async scenario => {
    const command = { name: 'work', description: 'Work' }
    const list = vi.spyOn(backend, 'getCustomCommands').mockResolvedValue([command])
    const expand = vi.spyOn(backend, 'expandCustomCommand').mockResolvedValue('expanded')
    await renderChat('A')
    await type('/work Notes')
    await act(async () => { enter() })
    if (scenario === 'empty') list.mockResolvedValue([])
    if (scenario === 'partial') list.mockResolvedValue([{ name: 'other', description: 'Notes' }])
    if (scenario === 'expand') expand.mockRejectedValue(new Error('offline'))
    if (scenario === 'invalid') expand.mockResolvedValue('')
    await act(async () => { startup.ready(); startup.ready() })
    if (scenario === 'success') {
      expect(expand).toHaveBeenCalledTimes(1)
      expect(sent.mock.calls).toEqual([['A', 'expanded']])
    } else {
      expect(sent).not.toHaveBeenCalled()
      expect(shown()).toBe('/work Notes')
    }
  })

  it.each([undefined, 'chosen'])('探测成功后等默认 Agent 和模型到齐，只采用提交时的显式选择 [%s]', async chosen => {
    const { start, create } = engine()
    const host = startup
    const test = vi.spyOn(runs, 'testConnection').mockResolvedValue({ ok: true, message: 'ok' })
    vi.spyOn(backend, 'listSessions').mockResolvedValue([])
    vi.spyOn(backend, 'readAgents').mockResolvedValue([])
    let resolveAgent!: (info: { order: string[]; defaultSlug: string }) => void
    const meta = vi.spyOn(backend, 'getAgentsMeta').mockImplementation(() => new Promise(resolve => { resolveAgent = resolve }))
    let resolveModel!: () => void
    const models = vi.spyOn(backend, 'listModels').mockImplementation(() => new Promise(resolve => {
      resolveModel = () => resolve({ defaultModelId: 'model', models: [] } as Awaited<ReturnType<typeof backend.listModels>>)
    }))
    try {
      useApp.setState({ newChatCfg: { agentSlug: chosen }, sessionMode: 'work' })
      await home()
      await type('Work')
      await act(async () => { enter(); enter() })
      await act(async () => { useApp.setState({ newChatCfg: { agentSlug: 'later' } }); host.starting(); host.ready() })
      expect(useApp.getState().connState).toBe('ok')
      expect(create).not.toHaveBeenCalled()
      await act(async () => { resolveAgent({ order: [], defaultSlug: 'preferred' }) })
      expect(create).not.toHaveBeenCalled()
      await act(async () => { resolveModel() })
      expect(test).toHaveBeenCalledTimes(1)
      expect(meta).toHaveBeenCalledTimes(1)
      expect(models).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.calls[0][1]).toMatchObject({ agent_config: { agentSlug: chosen || 'preferred' }, model_id: 'model' })
      expect(start.mock.calls[0][1].agentConfig?.agentSlug).toBe(chosen || 'preferred')
    } finally { await act(async () => host.stop()) }
  })

  it('默认 Agent 读取失败不把初始值写进会话', async () => {
    const { create } = engine()
    const host = startup
    vi.mocked(backend.getAgentsMeta).mockRejectedValue(new Error('offline'))
    vi.spyOn(runs, 'testConnection').mockResolvedValue({ ok: true, message: 'ok' })
    vi.spyOn(backend, 'listSessions').mockResolvedValue([])
    vi.spyOn(backend, 'readAgents').mockResolvedValue([])
    try {
      await home()
      await type('Work')
      await act(async () => { enter() })
      await act(async () => { host.ready() })
      expect(useApp.getState().connState).toBe('ok')
      expect(create).not.toHaveBeenCalled()
      expect(shown()).toBe('Work')
      expect(toast).toHaveBeenCalledWith('input.startupUnsent', true)
    } finally { await act(async () => host.stop()) }
  })

  it('换号握手立即撤销待发，提前就绪也不能补发，换回原账号找回完整草稿', async () => {
    const { create, start } = engine()
    const host = startup
    const stopWatching = watchInboxDraftAccounts(useApp)
    const auth = (accountId: string) => ({ accountId, loggedIn: true, username: null, cloudUrl: '', tokenSource: null })
    try {
      useApp.setState({ authInfo: auth('first') })
      setDraftField('new', 'pastes', ['notes'])
      await home()
      await type('first')
      await act(async () => { enter() })
      await type('edited')
      await act(async () => { setDraftField('new', 'pastes', []); await host.prepare() })
      expect(useApp.getState().canDraftWhileStarting).toBe(false)
      expect(useComposerDrafts.getState().new).toBeUndefined()
      await act(async () => { host.ready() })
      await connect()
      expect(create).not.toHaveBeenCalled()
      expect(start).not.toHaveBeenCalled()
      await act(async () => { host.change(); useApp.setState({ authInfo: auth('second') }) })
      expect(shown()).toBe('')
      await act(async () => { setDraftField('new', 'text', 'other'); useApp.setState({ authInfo: auth('first') }) })
      expect(useComposerDrafts.getState().new).toMatchObject({ text: 'first\n\nedited', pastes: ['notes'] })
      await act(async () => { useApp.setState({ authInfo: auth('second') }) })
      expect(shown()).toBe('other')
    } finally {
      stopWatching()
      await act(async () => host.stop())
    }
  })

  it.each([true, false])('启动时从账号桥确定草稿归属，取回后再换号仍隔离 [%s]', async loggedIn => {
    const host = startup
    const stopWatching = watchInboxDraftAccounts(useApp)
    const first = { accountId: loggedIn ? 'first' : null, loggedIn, username: null, cloudUrl: '', tokenSource: null }
    const second = { ...first, loggedIn: true, accountId: 'second' }
    window.tangu!.authStatus = async () => first
    try {
      await renderChat('A')
      await type('draft')
      await act(async () => { enter() })
      await act(async () => { await host.prepare() })
      await act(async () => { host.change() })
      await act(async () => { useApp.setState({ authInfo: second }) })
      expect(shown()).toBe('')
      await act(async () => { useApp.setState({ authInfo: first }) })
      expect(shown()).toBe('draft')
      await act(async () => { useApp.setState({ authInfo: second }) })
      expect(shown()).toBe('')
      expect(sent).not.toHaveBeenCalled()
    } finally {
      stopWatching()
      await act(async () => host.stop())
    }
  })

  it('普通新会话和空白编码项目首句相同，建会话回执只移动各自的锁和草稿', async () => {
    const { start, create } = engine()
    const finish = new Map<string, () => void>()
    create.mockImplementation((_target, config) => new Promise(resolve => {
      const id = config?.project_path === '/Work' ? 'coding' : 'regular'
      finish.set(id, () => resolve(row(id, config?.project_path)))
    }))
    await home()
    await type('same')
    await act(async () => { enter() })
    await type('later')
    await act(async () => {
      useCodeStudio.setState({ activeProject: '/Work' })
      useCodeStudio.getState().bindChatToProject('/Work', 'Work')
    })
    expect(useApp.getState().newChatCfg.agentSlug).toBeUndefined()
    await chatView(true)
    await type('same')
    await act(async () => { enter() })
    await type('code')
    await connect()
    expect(create).toHaveBeenCalledTimes(2)
    await act(async () => { finish.get('regular')!() })
    expect(useComposerDrafts.getState().regular?.text).toBe('later')
    expect(useComposerDrafts.getState()['studio:/Work']?.text).toBe('code')
    expect(await sendReplyOnce('studio:/Work', async () => true)).toBe(false)
    await act(async () => { finish.get('coding')!() })
    expect(start.mock.calls.map(([, p]) => [p.sessionId, p.message])).toEqual([['regular', 'same'], ['coding', 'same']])
    expect(useComposerDrafts.getState().coding?.text).toBe('code')
    expect(useComposerDrafts.getState().new).toBeUndefined()
    expect(useComposerDrafts.getState()['studio:/Work']).toBeUndefined()
  })

  it('建会话后上传失败，原文、文件和新输入归刚建成的会话', async () => {
    const { start } = engine()
    vi.spyOn(backend, 'uploadWorkspaceFiles').mockRejectedValue(new Error('offline'))
    const file = { name: 'Notes', mimeType: 'text/plain', data: 'YQ==', size: 1 }
    setDraftField('new', 'wsFiles', [file])
    await home()
    await type('first')
    await act(async () => { enter() })
    await type('second')
    await act(async () => { setDraftField('new', 'wsFiles', []) })
    await connect()
    expect(start).not.toHaveBeenCalled()
    expect(useComposerDrafts.getState().new).toBeUndefined()
    expect(useComposerDrafts.getState().fresh).toMatchObject({ text: 'first\n\nsecond', wsFiles: [file] })
  })

  it('等项目设置期间切换设备再切回，不能按后来恢复的焦点建会话', async () => {
    const { start, create } = engine()
    let finish!: () => void
    useApp.setState({
      newChatWs: { path: '/Work', kind: 'local', name: 'Work', key: '/Work' },
      ensureProjectSettings: () => new Promise(resolve => { finish = () => resolve(null) }),
    })
    await home()
    await type('first')
    await act(async () => { enter() })
    await connect()
    await act(async () => { useEngineFocus.setState({ ref: remote }); resetFocusForTests(); finish() })
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(shown()).toBe('first')
  })

  it('聊天页切到另一会话后，实际运行请求只向原会话提交一次', async () => {
    const { start, create } = engine()
    useApp.setState({ activeId: 'A', sessions: [row('A'), row('B')] })
    await chatView()
    await type('first')
    await act(async () => { enter(); enter() })
    await act(async () => { useApp.setState({ activeId: 'B' }) })
    await type('second')
    expect(start).not.toHaveBeenCalled()
    await connect()
    await connect()
    expect(start.mock.calls.map(([, p]) => [p.sessionId, p.message])).toEqual([['A', 'first']])
    expect(create).not.toHaveBeenCalled()
    expect(shown()).toBe('second')
    expect(useComposerDrafts.getState().A).toBeUndefined()
  })

  it('主页只创建一次新会话，期间选中的会话及草稿不受影响', async () => {
    const { start, create } = engine()
    await home()
    await type('first')
    await act(async () => { enter(); enter() })
    await act(async () => { useApp.setState({ sessions: [row('B')], activeId: 'B' }); setDraftField('B', 'text', 'other') })
    await connect()
    expect(create).toHaveBeenCalledTimes(1)
    expect(start.mock.calls.map(([, p]) => [p.sessionId, p.message])).toEqual([['fresh', 'first']])
    expect(useApp.getState().activeId).toBe('B')
    expect(useComposerDrafts.getState()).toMatchObject({ B: { text: 'other' } })
    expect(useComposerDrafts.getState().new).toBeUndefined()
    expect(useComposerDrafts.getState().fresh).toBeUndefined()
  })

  it('插件等待结束前切换设备，不能按新焦点创建会话', async () => {
    const { start, create } = engine()
    let release!: (ok: boolean) => void
    const before = vi.fn(() => new Promise<boolean>(resolve => { release = resolve }))
    await home(sendGate(before, new Promise(() => {}))(sendFromNewChat, false))
    await type('home')
    await act(async () => { enter() })
    await connect()
    expect(before).toHaveBeenCalledTimes(1)
    await act(async () => { useEngineFocus.setState({ ref: remote }); release(true) })
    expect(create).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(shown()).toBe('home')
  })

  it('编码会话切换项目后只向原项目的会话发送，不调用会切换会话的准备操作', async () => {
    const { start } = engine()
    const prepareRun = vi.fn(() => ({ sessionId: 'B' }))
    useCodeStudio.setState({ activeProject: '/Work', prepareRun })
    useApp.setState({ activeId: 'A', sessions: [row('A', '/Work'), row('B', '/Notes')] })
    await chatView(true)
    await type('work')
    await act(async () => { enter() })
    await act(async () => { useCodeStudio.setState({ activeProject: '/Notes' }); useApp.setState({ activeId: 'B' }) })
    await connect()
    expect(prepareRun).not.toHaveBeenCalled()
    expect(start.mock.calls.map(([, p]) => [p.sessionId, p.agentConfig?.cwd])).toEqual([['A', '/Work']])
    expect(useApp.getState().activeId).toBe('B')
  })

  it('实际建会话失败时恢复提交的原文和被移除的附件，保留下一段', async () => {
    const { create, start } = engine()
    create.mockRejectedValueOnce(new Error('offline'))
    const file = { name: 'Notes', mimeType: 'text/plain', data: 'YQ==', size: 1 }
    setDraftField('new', 'attachments', [file])
    await home()
    await type('first')
    await act(async () => { enter() })
    await type('second')
    await act(async () => { setDraftField('new', 'attachments', []) })
    await connect()
    expect(create).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(useComposerDrafts.getState().new).toMatchObject({ text: 'first\n\nsecond', attachments: [file] })
  })

  it('编码会话的项目不再匹配时，不改执行目录，提示并保留原草稿', async () => {
    const { start } = engine()
    const prepareRun = vi.fn(() => ({ sessionId: 'B' }))
    const setExecConfig = vi.fn()
    useCodeStudio.setState({ activeProject: '/Work', prepareRun })
    useApp.setState({ activeId: 'A', sessions: [row('A', '/Work')], setExecConfig })
    await chatView(true)
    await type('work')
    await act(async () => { enter() })
    await act(async () => { useApp.setState({ sessions: [row('A', '/Notes')] }) })
    await connect()
    expect(prepareRun).not.toHaveBeenCalled()
    expect(setExecConfig).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('input.startupUnsent', true)
    expect(shown()).toBe('work')
  })

  it.each(['paste', 'quote'])('仅含 %s 的消息在排队后被移除，启动失败时仍能找回', async kind => {
    const { start } = engine()
    const quote = quoteAdded(NO_QUOTE_DRAFT, 'A', 'Notes', 'answer')
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    if (kind === 'paste') setDraftField('A', 'pastes', ['Work'])
    else setDraftField('A', 'quoteDraft', quote)
    await chatView()
    await act(async () => { enter() })
    await act(async () => {
      setDraftField('A', 'pastes', [])
      setDraftField('A', 'quoteDraft', NO_QUOTE_DRAFT)
      useApp.setState({ canDraftWhileStarting: false, connState: 'err' })
    })
    await connect()
    expect(start).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('engine.home.failed', true)
    expect(useComposerDrafts.getState().A).toMatchObject(kind === 'paste' ? { pastes: ['Work'] } : { quoteDraft: quote })
  })

  it.each(['crash', 'rebind', 'reject'])('%s 后收回整条待发，保留同文长粘贴份数和后续内容', async reason => {
    const ref = { kind: 'note' as const, name: 'Notes', token: '[[Notes]]' }
    const file = { name: 'Work', mimeType: 'text/plain', data: 'YQ==', size: 1 }
    setDraftField('A', 'pastes', ['one', 'one'])
    setDraftField('A', 'wsFiles', [file])
    setDraftField('A', 'refChips', [ref])
    setDraftField('A', 'mentionAgents', ['helper'])
    await renderChat('A')
    await act(async () => { enter() })
    await act(async () => {
      setDraftField('A', 'pastes', ['one', 'later'])
      setDraftField('A', 'refChips', [])
      setDraftField('A', 'wsFiles', [])
      setDraftField('A', 'mentionAgents', ['other'])
    })
    if (reason === 'crash') await act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'err' }) })
    if (reason === 'rebind') await act(async () => { bindSession('A', remote) })
    if (reason === 'reject') sent.mockResolvedValueOnce(false)
    await connect()
    expect(sent).toHaveBeenCalledTimes(reason === 'reject' ? 1 : 0)
    expect(useComposerDrafts.getState().A).toMatchObject({
      pastes: ['one', 'one', 'later'], wsFiles: [file], refChips: [ref], mentionAgents: ['helper', 'other'],
    })
  })

  it('发送成功只扣掉已提交的引用和绑定，留下改写的回应和新增内容', async () => {
    const { start } = engine()
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    setDraftField('A', 'text', 'first')
    setDraftField('A', 'mentionAgents', ['helper'])
    setDraftField('A', 'quoteDraft', quoteAdded(quoteAdded(NO_QUOTE_DRAFT, 'A', 'old', 'yes'), 'A', 'keep', 'first'))
    await chatView()
    await act(async () => { enter() })
    await act(async () => {
      setDraftField('A', 'mentionAgents', ['helper', 'other'])
      setDraftField('A', 'mentionedSlug', 'other')
      setDraftField('A', 'mentionedProjects', [{ name: 'Work', path: '/Work' }])
      setDraftField('A', 'quoteDraft', d => quoteAdded(quoteNoted(d, 'A', 'keep', 'edited'), 'A', 'new', 'next'))
    })
    await connect()
    expect(start.mock.calls[0][1].message).toContain('↳ yes')
    expect(start.mock.calls[0][1].message).not.toContain('edited')
    expect(useComposerDrafts.getState().A).toMatchObject({
      mentionAgents: ['other'], mentionedSlug: 'other', mentionedProjects: [{ name: 'Work', path: '/Work' }],
      quoteDraft: { sid: 'A', list: ['keep', 'new'], notes: { keep: 'edited', new: 'next' } },
    })
  })

  it('启动后打开旁聊只带提交时的引用，后来添加的回应和长粘贴留在原会话', async () => {
    const open = vi.spyOn(aside, 'openBtw').mockImplementation(() => {})
    useApp.setState({ activeId: 'A', sessions: [row('A')] })
    setDraftField('A', 'text', '/btw Work')
    setDraftField('A', 'quoteDraft', quoteAdded(NO_QUOTE_DRAFT, 'A', 'first', 'answer'))
    setDraftField('A', 'pastes', ['Notes'])
    await chatView()
    await act(async () => { enter() })
    await act(async () => { setDraftField('A', 'quoteDraft', d => quoteAdded(d, 'A', 'second', 'later')) })
    await connect()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0][0]).toMatchObject({ sessionId: 'A', question: 'Work', quote: '> first\n\n↳ answer' })
    expect(useComposerDrafts.getState().A).toMatchObject({ text: '', pastes: ['Notes'], quoteDraft: { list: ['second'], notes: { second: 'later' } } })
  })

  it.each(['available', 'unavailable', 'invalid'])('自定义命令等启动后重新查目录 [%s]', async status => {
    const list = vi.spyOn(backend, 'getCustomCommands').mockResolvedValueOnce([])
    const expand = vi.spyOn(backend, 'expandCustomCommand').mockResolvedValue('expanded')
    await renderChat('A')
    if (status !== 'unavailable') {
      const custom = status === 'available' ? [{ name: 'work', description: 'Work' }] : [{}]
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ custom }))))
    }
    await type('/work Notes')
    await act(async () => { enter() })
    if (status === 'available') await type('/work Notes\n\nnext', shown().length)
    await connect()
    expect(list).toHaveBeenCalledTimes(2)
    if (status === 'available') {
      expect(expand).toHaveBeenCalledTimes(1)
      expect(sent.mock.calls).toEqual([['A', 'expanded']])
      expect(shown()).toBe('next')
    } else {
      expect(sent).not.toHaveBeenCalled()
      expect(shown()).toBe('/work Notes')
      expect(toast).toHaveBeenCalled()
    }
  })

  it('启动时能打字，按回车和点击只排一次，连接后发送按下时的内容，保留后来写的字', async () => {
    await renderChat('A')
    expect(field().disabled).toBe(false)
    await type('first')
    expect(useComposerDrafts.getState().A.text).toBe('first')
    expect(button().disabled).toBe(false)
    await act(async () => { enter(); button().click(); enter() })
    expect(button().getAttribute('aria-busy')).toBe('true')
    expect(sent).not.toHaveBeenCalled()
    await type('first next', shown().length)
    await connect()
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'first']])
    expect(shown()).toBe(' next')
  })

  it.each(['A', null])('切走再连上仍只发给原会话 %s，不清当前会话的草稿', async id => {
    setDraftField(id ?? NEW_CHAT_DRAFT, 'text', 'first')
    await renderChat(id)
    await act(async () => { button().click() })
    expect(sent).not.toHaveBeenCalled()
    await renderChat('B')
    await type('second')
    await connect()
    expect(sent.mock.calls).toEqual([[id, 'first']])
    expect(shown()).toBe('second')
    expect(useComposerDrafts.getState()[id ?? NEW_CHAT_DRAFT]).toBeUndefined()
  })

  it('主页排队后切到聊天页，两个入口仍只发一条新消息', async () => {
    await act(async () => {
      root.render(React.createElement(NewChatComposer, {
        onDispatch: text => sent(null, text), onInputModeChange() {},
      }))
    })
    expect(field().disabled).toBe(false)
    await type('from home')
    await act(async () => { enter() })
    await renderChat(null)
    expect(shown()).toBe('from home')
    await act(async () => { enter() })
    expect(sent).not.toHaveBeenCalled()
    await connect()
    expect(sent.mock.calls).toEqual([[null, 'from home']])
  })

  it('两个会话可以各等一条，某一条被拒不影响另一条', async () => {
    sent.mockImplementationOnce(async () => false)
    for (const id of ['A', 'B']) {
      await renderChat(id)
      await type(id)
      await act(async () => { enter(); enter() })
    }
    expect(sent).not.toHaveBeenCalled()
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'A'], ['B', 'B']])
    expect(shown()).toBe('')
    await renderChat('A')
    expect(shown()).toBe('A')
  })

  it('等待时追加的长粘贴和引用留给下一条', async () => {
    await renderChat('A')
    await type('first')
    await act(async () => { enter() })
    await act(async () => {
      setDraftField('A', 'pastes', ['next'])
      setDraftField('A', 'refChips', [{ kind: 'note', name: 'Notes', token: '[[Notes]]' }])
    })
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'first']])
    expect(useComposerDrafts.getState().A?.pastes).toEqual(['next'])
    expect(useComposerDrafts.getState().A?.refChips.map(chip => chip.name)).toEqual(['Notes'])
  })

  it('新会话没建成，草稿也不会移进等待期间打开的会话', async () => {
    sent.mockResolvedValueOnce(false)
    await renderChat(null)
    await type('first')
    await act(async () => { button().click() })
    await renderChat('B')
    await connect()
    expect(sent.mock.calls).toEqual([[null, 'first']])
    expect(shown()).toBe('')
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]?.text).toBe('first')
  })

  it('关掉输入框再打开也共用一次发送，等待回执时继续防重', async () => {
    let finish!: (accepted: boolean) => void
    sent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    setDraftField('A', 'text', 'pending')
    await renderChat('A')
    await act(async () => { button().click() })
    await act(async () => root.render(null))
    await renderChat('A')
    await act(async () => { enter() })
    await connect()
    await act(async () => { enter() })
    expect(sent).toHaveBeenCalledTimes(1)
    await act(async () => { finish(false) })
    expect(shown()).toBe('pending')
    expect(button().disabled).toBe(false)
  })

  it('启动失败后保留原草稿并提示，后续重连不补发，手动发送仍可用', async () => {
    await renderChat(null)
    await type('keep')
    await act(async () => { button().click() })
    await act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'err' }) })
    expect(shown()).toBe('keep')
    expect(field().disabled).toBe(true)
    expect(toast).toHaveBeenCalledWith('engine.home.failed', true)
    await connect()
    expect(sent).not.toHaveBeenCalled()
    await act(async () => { button().click() })
    expect(sent.mock.calls).toEqual([[null, 'keep']])
  })

  it('排队后重写了输入框，启动失败仍保留待发原文和新输入', async () => {
    await renderChat('A')
    await type('first')
    await act(async () => { enter() })
    await type('second')
    await renderChat('B')
    await type('other')
    await act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'err' }) })
    expect(shown()).toBe('other')
    await renderChat('A')
    expect(shown()).toBe('first\n\nsecond')
    await connect()
    expect(sent).not.toHaveBeenCalled()
  })

  it('切换到另一台设备后即使连接成功也不发送本机草稿', async () => {
    await renderChat(null)
    await type('local')
    await act(async () => { enter() })
    await act(async () => { useEngineFocus.setState({ ref: remote }) })
    await connect()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('local')
    expect(button().getAttribute('aria-busy')).toBeNull()
  })

  it('等待时会话改绑到另一台设备，保留原文且不补发', async () => {
    await renderChat('A')
    await type('local')
    await act(async () => { enter() })
    await act(async () => { bindSession('A', remote) })
    await connect()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('local')
  })

  it.each(['gone', 'engine-auth'] as const)('设备状态为 %s 时仍锁住输入和发送', async state => {
    bindSession('A', remote)
    noteHealth(`unit:${remote.unitId}`, state === 'gone' ? { state } : { state, since: 1 })
    setDraftField('A', 'text', 'locked')
    await renderChat('A')
    expect(field().disabled).toBe(true)
    expect(button().disabled).toBe(true)
  })

  it('只读、外部引擎和非启动的空闲状态都不放行', async () => {
    await renderChat('A', true)
    expect(field().disabled).toBe(true)
    await act(async () => { useApp.setState({ desktopMode: 'external' }) })
    await renderChat(null)
    expect(field().disabled).toBe(true)
    await act(async () => { useApp.setState({ desktopMode: 'managed', canDraftWhileStarting: false }) })
    expect(field().disabled).toBe(true)
    await connect()
    expect(field().disabled).toBe(false)
  })
})

describe('草稿按会话存', () => {
  it('切到别的会话不带过去,切回来还在;新对话同理', async () => {
    await show('A')
    await act(async () => { setText('写给 A 的半句') })
    await show('B')
    expect(shown()).toBe('')
    await act(async () => { setText('B 的') })
    await show(null)
    expect(shown()).toBe('')
    await act(async () => { setText('新对话的') })
    await show('A')
    expect(shown()).toBe('写给 A 的半句')
    await show('B')
    expect(shown()).toBe('B 的')
    await show(null)
    expect(shown()).toBe('新对话的')
  })

  it('输入框卸载再挂回来(关标签 / 换 Space)草稿还在', async () => {
    await show('A')
    await act(async () => { setText('没发的') })
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await show('A')
    expect(shown()).toBe('没发的')
  })

  it('setter 写的是此刻对着的会话(函数式更新读的也是它)', async () => {
    await show('A')
    const first = setText
    await show('B')
    expect(setText).toBe(first) // 身份稳定:带缓存的命令项闭包里捏着的还是它
    await act(async () => { first((d) => d + 'x') })
    expect(useComposerDrafts.getState().A).toBeUndefined()
    expect(shown()).toBe('x')
  })
})

describe('发送后的收尾', () => {
  it('新对话的第一句:发出时是「新对话」,回来时输入框已在新会话上 —— 清的是新对话那份', () => {
    setDraftField(NEW_CHAT_DRAFT, 'text', '第一句')
    setDraftField('created', 'text', '') // 输入框换到刚建的会话上
    clearDraft(NEW_CHAT_DRAFT)
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]).toBeUndefined()
  })

  it('发送途中切到别的会话:那边的草稿不受影响', () => {
    setDraftField('A', 'text', '发出去的')
    setDraftField('B', 'text', 'B 没发的')
    clearDraft('A')
    expect(useComposerDrafts.getState().B.text).toBe('B 没发的')
  })

  it('keepText:发的不是输入框里的字(实时转写)→ 字留着,附件 / 引用 / @ 绑定清掉', () => {
    setDraftField('A', 'text', '还在写')
    setDraftField('A', 'mentionAgents', ['alice'])
    setDraftField('A', 'refChips', [{ token: '[[x]]', name: 'x', kind: 'file' }])
    clearDraft('A', true)
    expect(useComposerDrafts.getState().A).toMatchObject({ text: '还在写', mentionAgents: [], refChips: [] })
  })

  it('没发出去:新对话那份跟到刚建的会话;那边已有草稿就不动', () => {
    setDraftField(NEW_CHAT_DRAFT, 'text', '第一句')
    setDraftField(NEW_CHAT_DRAFT, 'mentionAgents', ['alice'])
    moveDraft(NEW_CHAT_DRAFT, 'created')
    expect(useComposerDrafts.getState().created).toMatchObject({ text: '第一句', mentionAgents: ['alice'] })
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]).toBeUndefined()

    setDraftField(NEW_CHAT_DRAFT, 'text', '又一句')
    moveDraft(NEW_CHAT_DRAFT, 'created')
    expect(useComposerDrafts.getState().created.text).toBe('第一句')
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT].text).toBe('又一句')
    moveDraft(NEW_CHAT_DRAFT, NEW_CHAT_DRAFT) // 主页:输入框一直对着新对话
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT].text).toBe('又一句')
  })
})

it('preserves a PR request added after the sent snapshot', () => {
  setDraftField('A', 'text', 'sent\n\nreview #128')
  clearDraft('A', false, 'sent')
  expect(useComposerDrafts.getState().A.text).toBe('review #128')
  setDraftField('A','text','replacement')
  clearDraft('A', false, 'earlier')
  expect(useComposerDrafts.getState().A.text).toBe('replacement')
  clearDraft('A', false, 'replacement')
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('leaves history recall before appending a private review', () => {
  setDraftField('A', 'text', 'old message')
  const stop = bindDraftRecall('A', () => setDraftField('A','text','pending'))
  appendReviewDraft('A', 'review')
  stop()
  appendReviewDraft('A', 'review')
  expect(useComposerDrafts.getState().A.text).toBe('pending\n\nreview')
})

it('keeps the quote and note with their session across composer remounts', async () => {
  const quote = { sid: 'A', list: ['128'], notes: { '128': 'appendix' } }
  setDraftField('A', 'quoteDraft', quote)
  await show('A')
  await show('B')
  expect(useComposerDrafts.getState().B).toBeUndefined()
  await show('A')
  expect(useComposerDrafts.getState().A.quoteDraft).toEqual(quote)
  await act(async () => clearDraft('A'))
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('serializes Activity submits by session through rejection and retry', async () => {
  let resolve!: (v: boolean) => void
  const first = sendReplyOnce('A', () => new Promise<boolean>(done => { resolve = done }))
  expect(await sendReplyOnce('A', async () => true)).toBe(false)
  expect(await sendReplyOnce('B', async () => true)).toBe(true)
  resolve(false)
  expect(await first).toBe(false)
  expect(await sendReplyOnce('A', async () => true)).toBe(true)
})

it('a first message keeps its text and its lock when the new session replaces the new-chat draft', async () => {
  let finish!: (ok: boolean) => void
  let created!: (id: string) => void
  const sent: string[] = []
  const before = { sessions: useApp.getState().sessions, activeId: useApp.getState().activeId }
  const composer = (sessionId: string | null) => act(async () => {
    root.render(React.createElement(Composer2, {
      sessionId, disabled: false, running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend(text, _attachments, _files, _skills, _mentions, options) {
        created = options!.onSessionCreated!
        sent.push(text)
        return new Promise<boolean>(resolve => { finish = resolve })
      },
    }))
  })
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  try {
    setDraftField(NEW_CHAT_DRAFT, 'text', 'first words')
    await composer(null)
    await act(async () => { button().click() })
    // another session created and opened meanwhile is not the one this message is creating
    await act(async () => { useApp.setState((s) => ({ sessions: [{ id: 'other' } as (typeof s.sessions)[number], ...s.sessions], activeId: 'other' })) })
    await composer('other')
    expect(shown()).toBe('')
    expect(button().getAttribute('aria-busy')).toBeNull()
    // what sendNow does once the engine has created the session
    await act(async () => { created('fresh'); created('wrong') })
    await composer('fresh')
    expect(shown()).toBe('first words')
    expect(button().getAttribute('aria-busy')).toBe('true')
    await act(async () => { button().click() })
    expect(sent).toEqual(['first words'])

    // the new-chat slot is free again: another chat can be started meanwhile
    await act(async () => { expect(await sendReplyOnce(NEW_CHAT_DRAFT, async () => true)).toBe(true) })

    await act(async () => { setDraftField('fresh', 'text', 'typed while waiting') })
    await act(async () => { finish(true) })
    expect(shown()).toBe('typed while waiting')
    expect(button().getAttribute('aria-busy')).toBeNull()
  } finally { await act(async () => { useApp.setState(before) }) }
})

it('a failed first message stays in the new session, ready to send again', async () => {
  let finish!: (ok: boolean) => void
  setDraftField(NEW_CHAT_DRAFT, 'text', 'keep me')
  setDraftField(NEW_CHAT_DRAFT, 'quoteDraft', quoteAdded(NO_QUOTE_DRAFT, null, 'Notes', 'answer'))
  const sending = sendReplyOnce(NEW_CHAT_DRAFT, () => new Promise<boolean>(resolve => { finish = resolve }))
  moveDraftSend(NEW_CHAT_DRAFT, 'fresh')
  expect(await sendReplyOnce('fresh', async () => true)).toBe(false)
  finish(false)
  await sending
  expect(useComposerDrafts.getState().fresh.text).toBe('keep me')
  expect(useComposerDrafts.getState().fresh.quoteDraft).toMatchObject({ sid: 'fresh', notes: { Notes: 'answer' } })
  expect(await sendReplyOnce('fresh', async () => true)).toBe(true)
})

it('keeps only new or re-edited picks when an older send settles, scoped to its draft', async () => {
  const pick = { id: 'one', url: '/site/index.html', host: 'index.html', title: 'Site', tag: 'a', text: 'Home', selector: '#home', image: null, note: '' }
  const restore = () => setDraftField('A', 'text', 'stashed')
  const off = bindDraftRecall('A', restore)
  appendCreationPick('A', pick)
  off()
  expect(useComposerDrafts.getState().A.text).toBe('stashed')
  const sent = useComposerDrafts.getState().A.elements
  const updated = { ...pick, note: 'new note' }
  setDraftField('A', 'elements', [updated])
  appendCreationPick('A', { ...pick, id: 'two' })
  appendCreationPick('B', pick)
  clearDraft('A', false, 'stashed', sent)
  expect(useComposerDrafts.getState().A.elements.map(e => e.note)).toEqual(['new note', ''])
  expect(useComposerDrafts.getState().B.elements).toEqual([pick])
  clearDraft('A', false, '', useComposerDrafts.getState().A.elements)
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('restores the draft before appending a canvas reference during recall', () => {
  setDraftField('A', 'text', 'history')
  const off = bindDraftRecall('A', () => setDraftField('A', 'text', 'unfinished'))
  const file = { name: 'poster.png', data: 'AA==', size: 1, mimeType: 'image/png' }
  appendCanvasReferences('A', [file])
  off()
  expect(useComposerDrafts.getState().A).toMatchObject({ text: 'unfinished', attachments: [file] })
})
