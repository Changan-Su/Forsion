/**
 * 账号编排(accountCore.ts)—— 抽出 main.ts 前那两份「按字符串切源码进 vm 跑」的用例(authMainLifecycle / externalAuthLifecycle)改写成
 * 对真模块的断言:五条入口的宿主侧顺序(握手 → 停同步 → 写凭据 → 引擎 → 设备互联 → 起同步 → 广播)、外部变化先 flush 再挪根、
 * 握手失败不重启不改凭据、IPC 路径先更新去重快照 → watcher 跳过、没有 Extend 时 refresh 立即完成。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createAccountCore, credKey, type AccountCoreDeps, type ExternalCredsChange } from './accountCore'
import type { TanguCreds } from './forsionAuth'

const a: TanguCreds = { cloudUrl: 'https://accounts.test', token: 'tok-a', model: 'm' }
const b: TanguCreds = { cloudUrl: 'https://accounts.test', token: 'tok-b' }

/** 假渲染层:收到 auth:will-change 立刻回 auth:ready(events 与生产一样是 ipcMain 形状)。 */
function harness(opts: { prepareFails?: boolean; managed?: boolean; credsUnreadable?: boolean } = {}) {
  let creds: TanguCreds = { ...a }
  const events = new EventEmitter()
  const order: string[] = []
  const renderer = {
    id: 7,
    send: (channel: string, payload: unknown) => {
      order.push('flush')
      if (opts.prepareFails) { events.emit('auth:ready', { sender: { id: 7 } }, (payload as { requestId: string }).requestId, 'ENOSPC'); return }
      events.emit('auth:ready', { sender: { id: 7 } }, (payload as { requestId: string }).requestId)
    },
    once: () => {}, removeListener: () => {},
  }
  const deps: AccountCoreDeps = {
    loadCreds: () => ({ ...creds }),
    saveCreds: vi.fn((c: TanguCreds) => { creds = { ...c }; order.push('write') }),
    assertCredsWritable: () => { if (opts.credsUnreadable) throw new Error('auth.json is unreadable') },
    saveConfig: vi.fn(async () => { order.push('config') }),
    loadConfig: async () => ({ mode: opts.managed === false ? 'external' : 'managed' }),
    ensureBackend: vi.fn(async () => { order.push('backend') }),
    refreshUnitHost: vi.fn(() => { order.push('unit') }),
    renderers: () => [renderer],
    events: events as unknown as AccountCoreDeps['events'],
    broadcast: vi.fn((channel: string) => { order.push(channel) }),
    stopSync: vi.fn(async () => { order.push('stop') }),
    restartSync: vi.fn(async () => { order.push('restart') }),
    log: vi.fn(),
  }
  const core = createAccountCore(deps)
  return { core, deps, order, creds: () => creds, setFile: (c: TanguCreds) => { creds = { ...c } } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('startBackendWithRefresh', () => {
  const day = 24 * 3600
  const now = 1_800_000_000
  const jwt = (exp: unknown, userId = 'work', jti = 'session', iat: unknown = now - day) =>
    `fixture.${Buffer.from(JSON.stringify({ userId, jti, iat, exp })).toString('base64url')}.unsigned`
  beforeEach(() => { vi.setSystemTime(now * 1000) })

  it('超过两天的凭据可立即拉起引擎，续期完成和文件通知都不会再拉一次', async () => {
    const h = harness()
    h.setFile({ ...a, token: jwt(now + 2 * day + 1) })
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const refresh = vi.fn(async () => {
      await pending
      h.core.writeCreds({ token: jwt(now + 14 * day, 'work', 'session', now) })
    })
    h.core.setRefresher(refresh)
    const check = vi.fn()
    const done = h.core.startBackendWithRefresh(h.deps.loadCreds, h.deps.ensureBackend).then(check)
    await vi.advanceTimersByTimeAsync(0)
    expect(check).not.toHaveBeenCalled()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith(4000)
    expect(h.deps.ensureBackend).toHaveBeenCalledTimes(1)
    expect(h.deps.saveCreds).not.toHaveBeenCalled()
    finish()
    await done
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    expect(check).toHaveBeenCalledTimes(1)
    expect(h.order).toEqual(['backend', 'write'])
    expect(h.deps.ensureBackend).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['刚好两天', jwt(now + 2 * day)],
    ['临近过期', jwt(now + 1)],
    ['已过期', jwt(now - 1)],
    ['缺有效期', jwt(undefined)],
    ['字符串有效期', jwt(String(now + 7 * day))],
    ['毫秒有效期', jwt((now + 7 * day) * 1000)],
    ['缺少会话标识', jwt(now + 7 * day, 'work', '')],
    ['签发时间不明', jwt(now + 7 * day, 'work', 'session', null)],
    ['签发时间在未来', jwt(now + 7 * day, 'work', 'session', now + 1)],
    ['账号不明', jwt(now + 7 * day, '')],
    ['格式不明', 'invalid'],
  ])('%s时等续期写完，启动只取新凭据', async (_label, token) => {
    const h = harness()
    h.setFile({ ...a, token })
    const fresh = jwt(now + 14 * day)
    let finish!: () => void
    h.core.setRefresher(() => new Promise<void>((resolve) => {
      finish = () => { h.core.writeCreds({ token: fresh }); resolve() }
    }))
    const start = vi.fn(() => h.creds().token === fresh)
    const done = h.core.startBackendWithRefresh(h.deps.loadCreds, start)
    expect(start).not.toHaveBeenCalled()
    finish()
    await done
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveReturnedWith(true)
  })

  it.each(['有效', '已过期', '地址不明', '读失败'])('%s时续期失败也只启动一次，不清凭据', async (state) => {
    const h = harness()
    const token = jwt(state === '已过期' ? now - 1 : now + 7 * day)
    h.setFile(state === '地址不明' ? { token } : { ...a, token })
    h.core.setRefresher(async () => { throw new Error('offline') })
    const read = state === '读失败' ? () => { throw new Error('unreadable') } : h.deps.loadCreds
    const done = h.core.startBackendWithRefresh(read, h.deps.ensureBackend)
    expect(h.deps.ensureBackend).toHaveBeenCalledTimes(state === '有效' ? 1 : 0)
    await done
    expect(h.order).toEqual(['backend'])
    expect(h.creds().token === token).toBe(true)
    expect(h.deps.saveCreds).not.toHaveBeenCalled()
  })

  it.each(['登出', '换号', '换服务器', '同账号重新登录'])('并行续期期间%s，迟到的回包不能写入或要求重启', async (change) => {
    const h = harness()
    const boot = jwt(now + 7 * day)
    h.setFile({ ...a, token: boot })
    h.deps.onLegacyRenewal = vi.fn()
    let finish!: () => void
    h.core.setRefresher(() => new Promise<void>((resolve) => {
      finish = () => {
        h.core.writeCreds({ cloudUrl: a.cloudUrl, token: jwt(now + 14 * day, 'work', 'session', now) })
        resolve()
      }
    }))
    const done = h.core.startBackendWithRefresh(h.deps.loadCreds, h.deps.ensureBackend)
    expect(h.order).toEqual(['backend'])
    h.setFile(change === '登出' ? { cloudUrl: a.cloudUrl }
      : change === '换服务器' ? { cloudUrl: 'https://other.test', token: boot }
        : { ...a, token: jwt(now + 7 * day, change === '换号' ? 'other' : 'work', 'another') })
    const next = h.core.currentAuthKey()
    finish()
    await done
    expect(h.core.currentAuthKey() === next).toBe(true)
    expect(h.deps.saveCreds).not.toHaveBeenCalled()
    expect(h.deps.onLegacyRenewal).not.toHaveBeenCalled()
    expect(h.deps.ensureBackend).toHaveBeenCalledTimes(1)
  })

  it('缺少登录标识时，离线不重启，续期写入成功后只通知一次，后续同会话续期不重启', async () => {
    const h = harness()
    const old = `fixture.${Buffer.from(JSON.stringify({ userId: 'work', iat: now - day, exp: now + 7 * day })).toString('base64url')}.unsigned`
    const renewed = jwt(now + 15 * day, 'work', 'session', now + day)
    h.setFile({ ...a, token: old })
    h.deps.onLegacyRenewal = vi.fn((url: string, token: string) => {
      expect(url === a.cloudUrl && token === old && h.creds().token === renewed).toBe(true)
      h.order.push('defer')
    })
    h.core.setRefresher(async () => { throw new Error('offline') })
    await h.core.startBackendWithRefresh(h.deps.loadCreds, h.deps.ensureBackend)
    expect(h.order).toEqual(['backend'])
    expect(h.creds().token === old).toBe(true)
    await vi.advanceTimersByTimeAsync(day * 1000)
    h.core.setRefresher(async () => h.core.writeCreds({ token: renewed }))
    await h.core.refresh()
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(day * 1000)
    h.core.setRefresher(async () => h.core.writeCreds({ token: jwt(now + 16 * day, 'work', 'session', now + 2 * day) }))
    await h.core.refresh()
    expect(h.order).toEqual(['backend', 'write', 'defer', 'write'])
  })

  it('续期写入失败不通知重启，原登录和模型偏好不变', async () => {
    const h = harness()
    const old = `fixture.${Buffer.from(JSON.stringify({ userId: 'work' })).toString('base64url')}.unsigned`
    h.setFile({ ...a, token: old })
    h.deps.onLegacyRenewal = vi.fn()
    vi.mocked(h.deps.saveCreds).mockImplementation(() => { throw new Error('unreadable') })
    h.core.setRefresher(async () => h.core.writeCreds({ token: jwt(now + 14 * day, 'work', 'session', now) }))
    await expect(h.core.refresh()).rejects.toThrow('unreadable')
    expect(h.creds().token === old && h.creds().model === a.model).toBe(true)
    expect(h.deps.onLegacyRenewal).not.toHaveBeenCalled()
    expect(h.deps.ensureBackend).not.toHaveBeenCalled()
  })

  it('有登录标识但签发时间不明时，不按缺少标识的旧登录重启', async () => {
    const h = harness()
    h.setFile({ ...a, token: jwt(now + 7 * day, 'work', 'session', null) })
    h.deps.onLegacyRenewal = vi.fn()
    h.core.setRefresher(async () => h.core.writeCreds({ token: jwt(now + 14 * day, 'work', 'session', now) }))
    await h.core.startBackendWithRefresh(h.deps.loadCreds, h.deps.ensureBackend)
    expect(h.order).toEqual(['write', 'backend'])
    expect(h.deps.onLegacyRenewal).not.toHaveBeenCalled()
  })

  it('未登记续期实现时直接启动，不额外读凭据', async () => {
    const h = harness()
    const read = vi.fn(h.deps.loadCreds)
    await h.core.startBackendWithRefresh(read, h.deps.ensureBackend)
    expect(read).not.toHaveBeenCalled()
    expect(h.order).toEqual(['backend'])
  })

  it('只为横跨续期的状态查询重查一次，不触发换号或重启', async () => {
    const h = harness()
    const read = vi.fn()
      .mockImplementationOnce(async () => {
        h.core.writeCreds({ token: 'renewed' })
        return { loggedIn: true, tokenValid: null, nickname: null }
      })
      .mockResolvedValue({ loggedIn: true, tokenValid: true, nickname: 'Work' })
    expect(await h.core.readStatus(read)).toMatchObject({ nickname: 'Work' })
    expect(read).toHaveBeenCalledTimes(2)
    await h.core.readStatus(read)
    expect(read).toHaveBeenCalledTimes(3)
    expect(h.order).toEqual(['write'])
  })

  it('登出仍由账号变更通知刷新状态', async () => {
    const h = harness()
    const read = vi.fn(async () => {
      await h.core.clear()
      return { loggedIn: false, tokenValid: null }
    })
    expect(await h.core.readStatus(read)).toEqual({ loggedIn: false, tokenValid: null })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('主进程从并行入口启动，只有账号状态通道会重查', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
    expect(main).toMatch(/void accountCore\.startBackendWithRefresh\(readTanguCredsStrict, \(\) => \{\s*void ensureBackend\('engine_restart'\)\s*\}\)\.then\(\(\) => \{ void orgUnitWatch\?\.check\(\) \}\)/)
    expect(main).not.toMatch(/accountCore\.refresh\(4000\)/)
    expect(main.includes("channel === 'auth:status'") && main.includes('accountCore.readStatus(')).toBe(true)
    expect(main.includes("if (backend.startedWithCloudCredential(cloudUrl, token)) void ensureBackend('engine_restart', { defer: true })")).toBe(true)
  })
})

describe('accountCore', () => {
  it('commit:握手 → 停同步 → 写 cloudUrl → 写 auth.json(合并 model)→ 引擎 → 设备互联 → 起同步 → 广播;assertCurrent 三处关口', async () => {
    const h = harness()
    const asserts: number[] = []
    await h.core.transition(() => h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }, () => { asserts.push(h.order.length) }))
    expect(h.order).toEqual(['flush', 'stop', 'config', 'write', 'backend', 'unit', 'restart', 'auth:changed'])
    expect(h.creds()).toEqual({ cloudUrl: b.cloudUrl, token: b.token, model: 'm' })
    expect(asserts).toHaveLength(3)
    expect(h.deps.broadcast).toHaveBeenLastCalledWith('auth:changed', { loggedIn: true, committed: true })
  })

  it('auth.json 读不出来:clear 在任何副作用之前就拒(握手、停同步、提交点都不发生,Extend 不会忘账号 / 发吊销)', async () => {
    const h = harness({ credsUnreadable: true })
    const onCommitPoint = vi.fn()
    await expect(h.core.clear(undefined, onCommitPoint)).rejects.toThrow('unreadable')
    expect(onCommitPoint).not.toHaveBeenCalled()
    expect(h.order).toEqual([])
  })

  it('auth.json 读不出来:commit 是明确登录,照常走完并带 signIn 写;writeCreds(续期)不带', async () => {
    const h = harness({ credsUnreadable: true })
    await h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! })
    expect(h.deps.saveCreds).toHaveBeenLastCalledWith({ cloudUrl: b.cloudUrl, token: b.token, model: 'm' }, { signIn: true })
    h.core.writeCreds({ token: 'tok-b-fresh' })
    expect(h.deps.saveCreds).toHaveBeenLastCalledWith({ cloudUrl: b.cloudUrl, token: 'tok-b-fresh', model: 'm' })
  })

  it('auth.json 在握手等待期间坏掉:提交点同样不跑,同步照常恢复', async () => {
    const opts = { credsUnreadable: false }
    const h = harness(opts)
    vi.mocked(h.deps.stopSync).mockImplementation(async () => { opts.credsUnreadable = true })
    const onCommitPoint = vi.fn()
    await expect(h.core.clear(undefined, onCommitPoint)).rejects.toThrow('unreadable')
    expect(onCommitPoint).not.toHaveBeenCalled()
    expect(h.deps.restartSync).toHaveBeenCalled()
    expect(h.deps.saveCreds).not.toHaveBeenCalled()
  })

  it('onCommitPoint:握手 + 停同步之后、写 auth.json 之前调一次;握手失败 / assertCurrent 抛错都不调(Extend 的记账 / 忘账号 / 吊销挂在这里)', async () => {
    const h = harness()
    await h.core.transition(() => h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }, undefined, () => h.order.push('commit-point')))
    expect(h.order).toEqual(['flush', 'stop', 'config', 'commit-point', 'write', 'backend', 'unit', 'restart', 'auth:changed'])
    const h2 = harness()
    await h2.core.transition(() => h2.core.clear(undefined, () => h2.order.push('commit-point')))
    expect(h2.order).toEqual(['flush', 'stop', 'commit-point', 'write', 'backend', 'unit', 'restart', 'auth:changed'])
    const h3 = harness({ prepareFails: true })
    const hook = vi.fn()
    await expect(h3.core.transition(() => h3.core.clear(undefined, hook))).rejects.toThrow()
    expect(hook).not.toHaveBeenCalled()
    const h4 = harness()
    await expect(h4.core.transition(() => h4.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }, () => { if (h4.order.includes('config')) throw new Error('cancelled') }, hook))).rejects.toThrow('cancelled')
    expect(hook).not.toHaveBeenCalled()
    expect(h4.creds()).toEqual(a)
  })

  it('onWillChange:握手一开始(渲染层收到 auth:will-change 之前)同步调一次;commit / clear / 外部变化三条都走;它抛错不挡切换', async () => {
    for (const run of ['commit', 'clear'] as const) {
      const h = harness()
      h.deps.onWillChange = vi.fn(() => { h.order.push('will') })
      await h.core.transition(() => (run === 'commit' ? h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }) : h.core.clear()))
      expect(h.order[0]).toBe('will')
      expect(h.order[1]).toBe('flush')
      expect(h.deps.onWillChange).toHaveBeenCalledTimes(1)
    }
    const h = harness()
    h.deps.onWillChange = vi.fn(() => { h.order.push('will') })
    h.setFile(b)
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(400)
    expect(h.order.slice(0, 2)).toEqual(['will', 'flush'])
    const h2 = harness()
    h2.deps.onWillChange = () => { throw new Error('boom') }
    await h2.core.transition(() => h2.core.clear())
    expect(h2.creds().token).toBeUndefined()
  })

  it('clear:只删 token(留 cloudUrl / model),链同 commit(没有 config 写)', async () => {
    const h = harness()
    await h.core.transition(() => h.core.clear())
    expect(h.order).toEqual(['flush', 'stop', 'write', 'backend', 'unit', 'restart', 'auth:changed'])
    expect(h.creds()).toEqual({ cloudUrl: a.cloudUrl, model: 'm' })
    expect(h.deps.broadcast).toHaveBeenLastCalledWith('auth:changed', { loggedIn: false, committed: true })
  })

  it('external 模式不重启引擎;assertCurrent 抛错 = 中止且不写凭据,但 finally 里仍起同步 + 广播', async () => {
    const h = harness({ managed: false })
    await expect(h.core.transition(() => h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }, () => {
      if (h.order.includes('stop')) throw new Error('Account switch cancelled.')
    }))).rejects.toThrow('cancelled')
    expect(h.order).toEqual(['flush', 'stop', 'restart', 'auth:changed'])
    expect(h.creds()).toEqual(a)
    expect(h.deps.ensureBackend).not.toHaveBeenCalled()
    expect(h.deps.broadcast).toHaveBeenLastCalledWith('auth:changed', { loggedIn: true, committed: false })
  })

  it('握手失败(编辑器没存下):广播 auth:changed 后抛错,不停同步、不写凭据、不重启', async () => {
    const h = harness({ prepareFails: true })
    await expect(h.core.transition(() => h.core.clear())).rejects.toThrow(/Unable to save an open editor/)
    expect(h.order).toEqual(['flush', 'auth:changed'])
    expect(h.creds()).toEqual(a)
    expect(h.deps.stopSync).not.toHaveBeenCalled()
    expect(h.deps.restartSync).not.toHaveBeenCalled()
    expect(h.deps.broadcast).toHaveBeenLastCalledWith('auth:changed', { loggedIn: true, committed: false })
  })

  it('transition 串行:第二条等第一条跑完', async () => {
    const h = harness()
    const first = h.core.transition(() => h.core.clear())
    const second = h.core.transition(async () => h.order.push('second'))
    await Promise.all([first, second])
    expect(h.order.indexOf('second')).toBeGreaterThan(h.order.indexOf('auth:changed'))
  })

  it('外部变化(watcher):300ms 防抖;先调 Extend 钩子(previous/current),再 flush → 停同步 → 更新快照 → 引擎 → 设备互联 → 起同步 → 广播;不写凭据', async () => {
    const h = harness()
    const seen: ExternalCredsChange[] = []
    h.core.onExternalChange((c) => { seen.push(c); h.order.push('hook') })
    h.setFile(b) // 别的进程改了 auth.json
    h.core.onAuthFileMaybeChanged(); h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([{ previous: a, current: b }])
    expect(h.order).toEqual(['hook', 'flush', 'stop', 'backend', 'unit', 'restart', 'auth:changed'])
    expect(h.deps.saveCreds).not.toHaveBeenCalled()
    // 快照已更新:再触发一次 watcher 是空操作
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    expect(h.order.filter((x) => x === 'hook')).toHaveLength(1)
  })

  it('外部变化时握手失败:不挪根不重启,凭据保持文件里的新值,钩子已经跑过(Extend 那边的忘记账号不回滚)', async () => {
    const h = harness({ prepareFails: true })
    const hook = vi.fn()
    h.core.onExternalChange(hook)
    h.setFile({ cloudUrl: a.cloudUrl })
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    await vi.advanceTimersByTimeAsync(0)
    expect(hook).toHaveBeenCalledWith({ previous: a, current: { cloudUrl: a.cloudUrl } })
    expect(h.order).toEqual(['flush', 'auth:changed'])
    expect(h.deps.restartSync).not.toHaveBeenCalled()
    expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('external account change failed'))
  })

  it('IPC 路径先更新去重快照 → watcher 随后触发识别为已处理;writeCreds(续期)同样', async () => {
    const h = harness()
    await h.core.transition(() => h.core.commit({ cloudUrl: b.cloudUrl!, token: b.token! }))
    const n = h.order.length
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    expect(h.order).toHaveLength(n)
    h.core.writeCreds({ token: 'tok-b-fresh' })
    expect(h.creds()).toEqual({ cloudUrl: b.cloudUrl, token: 'tok-b-fresh', model: 'm' })
    expect(h.core.currentAuthKey()).toBe(credKey(b.cloudUrl!, 'tok-b-fresh'))
    h.core.onAuthFileMaybeChanged()
    await vi.advanceTimersByTimeAsync(301)
    expect(h.order).toHaveLength(n + 1) // 只多了 writeCreds 那次 write
  })

  it('refresh:没登记续期实现 = 立即完成;登记了就透传 timeoutMs', async () => {
    const h = harness()
    await expect(h.core.refresh(4000)).resolves.toBeUndefined()
    const fn = vi.fn(async () => {})
    h.core.setRefresher(fn)
    await h.core.refresh(4000)
    expect(fn).toHaveBeenCalledWith(4000)
  })
})
