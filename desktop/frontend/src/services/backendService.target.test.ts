// P1-K6 · 服务层按会话路由 + 远端能力预判(§3.3 / §3.7):会话类请求打会话所在的那台(S4:绑定 ?? home,永不回落焦点);
// deny-remote 的五个不发请求直接给本地化 LOCAL_ONLY;缩略图不给直链;上传按 9MB 分批;hub 的失败给人话。
// 夹具:焦点在「我的电脑」U,会话 s1 绑在 U 上(在那台上建的),h1 没绑(= 本端的会话)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translateFor } from '../i18n'
import { homeTarget, targetForSession } from './engine/targets'

type Reply = { status: number; body?: unknown }
let router: (url: string, method: string) => Reply = () => ({ status: 200, body: {} })
const calls: Array<{ url: string; method: string; body?: string; opts?: unknown }> = []
vi.mock('./http', () => ({
  authFetch: async (url: string, init?: RequestInit, opts?: unknown) => {
    const method = (init?.method || 'GET').toUpperCase()
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined, opts })
    const r = router(url, method)
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status })
  },
}))

const api = await import('./backendService')
const T = await import('./engine/targets')
const H = await import('./engine/health')

const U = '7f0e8a52-0000-4000-8000-00000000000a'
const API = 'https://api.forsion.test/api'
const UNIT = `${API}/units/${U}/proxy/engine`
const home = { backendUrl: API, token: 'forsion-token', modelId: '' }

beforeEach(async () => {
  calls.length = 0
  router = () => ({ status: 200, body: {} })
  H.resetHealth()
  T.resetFocusForTests()
  vi.stubGlobal('window', { tangu: { mobile: true } })
  T.installEngineHost({ cfg: () => home, desktopConfig: () => ({ cloudApiBase: API }) })
  await T.setFocusTarget({ kind: 'unit', unitId: U }, { name: 'Mac mini' })
  T.clearSessionBindings()
  T.bindSession('s1', { kind: 'unit', unitId: U })
})
afterEach(() => { vi.unstubAllGlobals() })

it('asks for channel pairing on connect and renews only on the home engine', async () => {
  const pairing = { code: '012345', expiresAt: 600000 }
  router = url => ({ status: 200, body: url.endsWith('/connect') ? { ok: true, pairing } : pairing })
  expect((await api.connectChannel(homeTarget(), 'telegram')).pairing).toEqual(pairing)
  expect(await api.newChannelPairing(homeTarget(), 'telegram')).toEqual(pairing)
  expect(calls.map(c => [c.method, c.url, JSON.parse(c.body!)])).toEqual([
    ['POST', `${API}/agent/channels/telegram/connect`, { showsPairingCode: true }],
    ['POST', `${API}/agent/channels/telegram/pairing`, {}],
  ])
})

it('reuses the same paid request after lost acknowledgements, then starts fresh on success', async () => {
  vi.stubGlobal('window', { tangu: { automationActions: ['notify', 'agent_run'] } })
  const create = () => api.saveMuseTrigger(homeTarget(), {
    desc: 'Clock', cond_type: 'manual', actions: [{ type: 'agent_run', agentSlug: 'orbit', prompt: 'Hello' }],
  })
  for (const send of [create, () => api.fireAutomationTrigger(homeTarget(), 'tr-1')]) {
    const start = calls.length
    router = () => ({ status: 503 })
    await expect(send()).rejects.toThrow()
    router = () => ({ status: 200, body: { ok: true, status: 'queued', trigger: {} } })
    await send()
    await send()
    const ids = calls.slice(start).map(call => JSON.parse(call.body!).requestId)
    expect(ids[0]).toMatch(/^[a-f0-9-]{36}$/)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
  }
})

describe('会话类跟着会话走(S4:绑定 ?? home)', () => {
  it('listMessages / getSessionConfig / readWorkspaceFile / updateSession 打那台电脑,带目标键', async () => {
    await api.listMessages(targetForSession('s1'), 's1')
    await api.getSessionConfig(targetForSession('s1'), 's1')
    await api.readWorkspaceFile(targetForSession('s1'), 's1', 'out/a.png')
    await api.updateSession(targetForSession('s1'), 's1', { title: 'x' }).catch(() => {})
    expect(calls.map((c) => c.url.startsWith(`${UNIT}/agent/`))).toEqual([true, true, true, true])
    expect(calls.every((c) => (c.opts as { target?: string })?.target === `unit:${U}`)).toBe(true)
  })

  it('R-19:没绑过的会话即便焦点在那台电脑,也打本端(永不回落焦点);焦点换走了,绑在那台上的会话照样打那台', async () => {
    await api.listMessages(targetForSession('h1'), 'h1')
    expect(calls.map((c) => c.url)).toEqual([`${API}/agent/sessions/h1/messages?limit=200`])
    calls.length = 0
    await T.setFocusTarget({ kind: 'home' })
    await api.listMessages(targetForSession('s1'), 's1')
    expect(calls.map((c) => [c.url, (c.opts as { target?: string })?.target])).toEqual([[`${UNIT}/agent/sessions/s1/messages?limit=200`, `unit:${U}`]])
  })

  it('目录类(listAgents)与 home 类(收件箱 / 设置)仍打 home —— 管理面板自己传 cfg 调它们', async () => {
    await api.listAgents(homeTarget())
    await api.getApprovalRules(homeTarget()).catch(() => {})
    expect(calls.map((c) => c.url.startsWith(`${API}/agent/`))).toEqual([true, true])
  })
})

describe('deny-remote 的五个:服务层预判,不发请求', () => {
  it.each([
    ['deleteSession', () => api.deleteSession(targetForSession('s1'), 's1')],
    ['deleteMessages', () => api.deleteMessages(targetForSession('s1'), 's1', ['m1'])],
    ['restoreCheckpoint', () => api.restoreCheckpoint(targetForSession('s1'), 's1', 1)],
    ['restoreCheckpointById', () => api.restoreCheckpointById(targetForSession('s1'), 's1', 'restore-fixture')],
    ['putSessionConfig', () => api.putSessionConfig(targetForSession('s1'), 's1', { execMode: 'host' })],
    ['deleteWorkspaceFile', () => api.deleteWorkspaceFile(targetForSession('s1'), 's1', 'a.txt')],
  ])('%s → 异步拒(调用方 .catch 接得住)、LOCAL_ONLY、零请求', async (_name, call) => {
    let p!: Promise<unknown>
    expect(() => { p = call() }).not.toThrow()
    await expect(p).rejects.toMatchObject({ code: 'LOCAL_ONLY', status: 403, message: translateFor('zh', 'unitpage.localOnly') })
    expect(calls).toEqual([])
  })

  it('本端的会话照常发(本端没有这条限制);焦点换回 home 也不改变 s1 在那台上的事实', async () => {
    await api.deleteSession(targetForSession('h1'), 'h1')
    expect(calls.map((c) => [c.method, c.url])).toEqual([['DELETE', `${API}/agent/sessions/h1`]])
    await T.setFocusTarget({ kind: 'home' })
    await expect(api.deleteSession(targetForSession('s1'), 's1')).rejects.toMatchObject({ code: 'LOCAL_ONLY' })
  })

  it('patchSessionConfig 遇老引擎 404:远端不回落整对象 PUT(那条 deny-remote),原错交出去', async () => {
    router = (_url, method) => (method === 'PATCH' ? { status: 404, body: { detail: 'Not found' } } : { status: 200, body: {} })
    await expect(api.patchSessionConfig(targetForSession('s1'), 's1', { approvalMode: 'readonly' }, () => ({}))).rejects.toMatchObject({ status: 404 })
    expect(calls.map((c) => c.method)).toEqual(['PATCH'])
  })
})

describe('检查点时间与身份选择互不混用', () => {
  it('本端入口分别发送 at 与 checkpointId,保留路径和编辑保护,会话 ID 编码', async () => {
    const opts = { paths: ['/project/a.txt'], keepEdited: true }
    await api.restoreCheckpoint(targetForSession('h1'), 'h/1', 1100, opts)
    await api.restoreCheckpointById(targetForSession('h1'), 'h/1', 'restore-fixture', opts)
    expect(calls.map((c) => [c.method, c.url, JSON.parse(c.body!), (c.opts as { target?: string })?.target])).toEqual([
      ['POST', `${API}/agent/sessions/h%2F1/checkpoints/restore`, { at: 1100, ...opts }, undefined],
      ['POST', `${API}/agent/sessions/h%2F1/checkpoints/restore`, { checkpointId: 'restore-fixture', ...opts }, undefined],
    ])
  })

  it('未知身份的 404 原样交给调用方,不回落到墙钟或扩大恢复范围', async () => {
    router = () => ({ status: 404, body: { detail: 'Checkpoint not found' } })
    await expect(api.restoreCheckpointById(targetForSession('h1'), 'h1', 'missing')).rejects.toMatchObject({ status: 404 })
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].body!)).toEqual({ checkpointId: 'missing' })
  })
})

describe('缩略图 / 下载 / 上传', () => {
  it('workspaceDownloadUrl:unit → null(缩略图改走读字节做 blob,凭据永不进 URL);home → 直链', async () => {
    expect(api.workspaceDownloadUrl(targetForSession('s1'), 's1', 'a.png')).toBeNull()
    expect(api.workspaceDownloadUrl(targetForSession('h1'), 'h1', 'a.png')).toBe(`${API}/agent/workspace/download?sessionId=h1&appId=tangu&path=a.png`)
  })

  it('uploadWorkspaceFiles:unit 按单次 ≤ 9MB 分批,结果合并;单个文件超限前端就拒(不白传一趟)', async () => {
    router = (url, method) => (method === 'POST' && url.endsWith('/agent/workspace/upload') ? { status: 200, body: { success: true, saved: 2, total: 2, errors: [] } } : { status: 200, body: {} })
    const four = 'A'.repeat(4 * 1024 * 1024)
    const r = await api.uploadWorkspaceFiles(targetForSession('s1'), 's1', [
      { path: 'a.bin', content: four, encoding: 'base64' },
      { path: 'b.bin', content: four, encoding: 'base64' },
      { path: 'c.bin', content: four, encoding: 'base64' },
    ])
    const posts = calls.filter((c) => c.url.endsWith('/agent/workspace/upload'))
    expect(posts.length).toBe(2)
    expect(posts.every((c) => c.body!.length <= api.UNIT_UPLOAD_BATCH_BYTES)).toBe(true)
    expect(posts.map((c) => JSON.parse(c.body!).files.map((f: { path: string }) => f.path))).toEqual([['a.bin', 'b.bin'], ['c.bin']])
    expect(r).toEqual({ success: true, saved: 4, total: 4, errors: [] })
    calls.length = 0
    await expect(api.uploadWorkspaceFiles(targetForSession('s1'), 's1', [{ path: 'big.bin', content: 'A'.repeat(10 * 1024 * 1024) }]))
      .rejects.toMatchObject({ code: 'UNIT_BODY_TOO_LARGE', message: translateFor('zh', 'engine.target.tooLarge') })
    expect(calls).toEqual([])
  })
})

describe('hub 的失败给人话 + 记健康', () => {
  it.each([
    [503, 'UNIT_OFFLINE', 'offline', 'engine.target.offline'],
    [503, 'ENGINE_NOT_READY', 'engine-unavailable', 'engine.target.engineUnavailable'],
    [413, 'UNIT_BODY_TOO_LARGE', null, 'engine.target.tooLarge'],
    [404, 'UNIT_NOT_FOUND', 'gone', 'engine.target.gone'],
    [503, 'CALLER_UNAVAILABLE', 'caller-unavailable', 'engine.refusal.callerUnavailable'],
    [403, 'BAD_CALLER_ASSERTION', 'caller-unavailable', 'engine.refusal.badCallerAssertion'],
  ])('%i %s → %s', async (status, code, health, key) => {
    router = () => ({ status, body: { code, detail: 'english detail' } })
    await expect(api.listMessages(targetForSession('s1'), 's1')).rejects.toMatchObject({ status, message: translateFor('zh', key, { name: 'Mac mini' }) })
    if (health) expect(H.healthOf(`unit:${U}`).state).toBe(health)
  })
})

// 评审(K6-S2 第二轮)
describe('健康表只记「这台能不能用」:成功即 ready、会话级拒绝只拒这一条(评审 F1 / F3)', () => {
  const KEY = `unit:${U}` as const
  it('unit 请求成功 → 记 ready(一次 502 之后不必干等探针);agentRunService 的请求同口径', async () => {
    router = () => ({ status: 502, body: { code: 'UNIT_DISCONNECTED', detail: 'x' } })
    await expect(api.listMessages(targetForSession('s1'), 's1')).rejects.toBeTruthy()
    expect(H.healthOf(KEY).state).toBe('offline')
    router = () => ({ status: 200, body: { messages: [] } })
    await api.listMessages(targetForSession('s1'), 's1')
    expect(H.healthOf(KEY).state).toBe('ready')
    H.noteVerdict(KEY, 'offline')
    router = () => ({ status: 200, body: { runs: [] } })
    const { listActiveRuns } = await import('./agentRunService')
    await listActiveRuns(targetForSession('s1'), 's1')
    expect(H.healthOf(KEY).state).toBe('ready')
  })

  it('/health 的 200 不算数(不鉴权:令牌漂了照样 200)—— 带鉴权的探针 401 时健康不能被它写成 ready', async () => {
    H.noteVerdict(KEY, 'offline')
    router = (url) => (url.endsWith('/health') ? { status: 200, body: { ok: true } } : { status: 401, body: {} })
    const { testConnection } = await import('./agentRunService')
    const r = await testConnection(T.focusTarget())
    expect(r.authRejected).toBe(true)
    expect(H.healthOf(KEY).state).not.toBe('ready')
  })

  it('成功也不复活被移除的设备(gone 是永久的)', async () => {
    H.noteVerdict(KEY, 'gone')
    router = () => ({ status: 200, body: { messages: [] } })
    await api.listMessages(targetForSession('s1'), 's1')
    expect(H.healthOf(KEY).state).toBe('gone')
  })

  it.each([
    [403, 'REMOTE_CALLER_UNCONFIRMED', { state: 'pending' }],
    [403, 'REMOTE_SESSIONS_OFF', {}],
    [423, 'REMOTE_LOCKED', {}],
  ])('%i %s 按层 / 按方法拒(K4 base 层与 K2 的 GET 照常放行)→ 给人话,但不把整台判成 refused', async (status, code, extra) => {
    H.noteVerdict(KEY, 'ok')
    router = (_url, method) => (method === 'POST' ? { status, body: { code, detail: 'english detail', ...extra } } : { status: 200, body: { messages: [] } })
    const { unitFailureMessage } = await import('./agentRunService')
    const t = T.focusTarget() // 建会话是目录类:appStore 显式传焦点目标(catalogArg)
    await expect(api.createSession(t, { title: 'x' })).rejects.toMatchObject({ status, code, message: unitFailureMessage(t, 'refused', code)! })
    expect(H.healthOf(KEY).state).toBe('ready')
    await api.listMessages(targetForSession('s1'), 's1') // 读照常(K4 base 层 / K2 锁定时的 GET 都放行)
    expect(H.healthOf(KEY).state).toBe('ready')
  })
})

describe('P1-KF:手机打「我的电脑」建会话被拒 → 按 reason 先、state 后出人话(不说「正在等待确认」)', () => {
  const RCU = 'REMOTE_CALLER_UNCONFIRMED'
  it.each([
    [{ state: 'denied', reason: 'strict' }, 'unitpage.remoteCallerStrict'],
    [{ state: 'unconfirmed', reason: 'not-signed-in' }, 'unitpage.remoteCallerNotSignedIn'],
    [{ state: 'denied', reason: 'roster-miss' }, 'unitpage.remoteCallerRosterMiss'],
    [{ state: 'unconfirmed', reason: 'busy' }, 'unitpage.remoteCallerBusy'],
    [{ state: 'unconfirmed' }, 'unitpage.remoteCallerNotAsked'],
    [{ state: 'denied' }, 'unitpage.remoteCallerDenied'],
    [{ state: 'pending' }, 'unitpage.remoteCallerUnconfirmed'],
  ] as const)('%o → %s(zh / en)', async (extra, key) => {
    const { setLocaleGlobal } = await import('../i18n')
    router = (_url, method) => (method === 'POST' ? { status: 403, body: { code: RCU, detail: 'This caller has not been allowed on this device yet', ...extra } } : { status: 200, body: {} })
    const t = T.focusTarget()
    for (const lang of ['zh', 'en'] as const) {
      setLocaleGlobal(lang)
      try {
        await expect(api.createSession(t, { title: 'x' })).rejects.toMatchObject({ status: 403, code: RCU, message: translateFor(lang, key) })
      } finally { setLocaleGlobal('zh') }
    }
  })
})

describe('头像 / 项目图标的 blob 拉取也带目标键(§3.5 的 401 单一路径;评审 F5)', () => {
  it('unit → 第三参带 target;home → 与改造前一样不带', async () => {
    const t = T.focusTarget()
    await api.fetchAgentAvatar(t, 'ava')
    await api.fetchTeamAvatar(t, 'crew')
    await api.fetchProjectIcon(t, { sessionId: 's1' })
    expect(calls.map((c) => [c.url.startsWith(`${UNIT}/agent/`), (c.opts as { target?: string } | undefined)?.target])).toEqual([
      [true, `unit:${U}`], [true, `unit:${U}`], [true, `unit:${U}`],
    ])
    calls.length = 0
    await T.setFocusTarget({ kind: 'home' })
    await api.fetchAgentAvatar(homeTarget(), 'ava')
    await api.fetchTeamAvatar(homeTarget(), 'crew')
    await api.fetchProjectIcon(homeTarget(), { cwd: '/p' })
    expect(calls.map((c) => [c.url.startsWith(`${API}/agent/`), c.opts])).toEqual([[true, undefined], [true, undefined], [true, undefined]])
  })
})
