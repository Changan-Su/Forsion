// @vitest-environment happy-dom
/**
 * 插件宿主的时间维 + 空间维(2026-10-02,对标 Cordis)。钉:
 *  ① 副作用账:后进先出撤、一条坏了不连累别的、关账后再登记当场撤;
 *  ② setup 同步抛错 / async setup reject → 抛错前登记的主题 <style>、订阅全撤,切片清空,记下错因;
 *  ③ 前置依赖:没齐装着但开不了(偏好不动);前置装上 / 打开 → 自动激活;前置停用 → 依赖方**先**停,前置回来自动恢复;
 *  ④ 差量重载:代码没变的插件不拆不装;只换掉变了的那个,它的依赖方跟着重起(攥着的是前置旧那一代);
 *  ⑤ 前置离场的每条路(停用 / 消失 / 换代 / 异步失败)都是依赖方先停:它收尾时还能经前置的 ctx 落盘。
 * 负对照(实跑过):reconcile 的停止那一轮改成正序 → ③ 的「先停依赖方」红;applySources 去掉 sameRuntime 快路 → ④ 红;
 * effectScope.close 里去掉 try/catch → ① 第二条红。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../api', () => ({
  amadeus: { listPlugins: vi.fn(async () => env.sources), listPages: async () => [], listFiles: async () => [] },
}))
const { usePluginStore, pluginFootprint, unmetPluginDeps, windowPluginStatus, writePluginSetting, verifiedPluginSwitch, pluginSetupSettled, onPluginSetupSettled } = await import('./pluginStore')
const { createEffectScope } = await import('./effectScope')

type Log = string[]
const g = globalThis as unknown as { __log: Log }
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({
  name: id, version: '1.0.0', apiVersion: 1, code, ...over, id,
})
/** 插件体:setup 记一笔,disposer 再记一笔 —— 顺序就是证据。 */
const LOGGED = (id: string, extra = ''): string =>
  `globalThis.__log.push('up:${id}');${extra} return () => globalThis.__log.push('down:${id}')`
const st = () => usePluginStore.getState()

beforeEach(() => {
  localStorage.clear()
  document.head.innerHTML = ''
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, themes: [], commands: [] })
  env.sources = []
  g.__log = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('副作用账', () => {
  it('停用后旧 ctx 的 openView / closeView / replaceView 作废(视图类型名新旧两代共用)', async () => {
    const calls: string[] = []
    st().setViewOpener((type) => void calls.push(`open:${type}`))
    st().setViewControls({ close: (t) => void calls.push(`close:${t}`), replace: (f, t) => { calls.push(`replace:${f}->${t}`); return 1 } })
    try {
      env.sources = [src('vw', 'globalThis.__ctx = ctx')]
      await st().loadExternal()
      const ctx = (globalThis as unknown as { __ctx: { openView(v: string): void; closeView(v: string): void; replaceView(a: string, b: string): number } }).__ctx
      st().disable('vw')
      ctx.openView('a')
      ctx.closeView('a')
      expect(ctx.replaceView('a', 'b')).toBe(0)
      expect(calls).toEqual([])
    } finally {
      st().setViewOpener(null)
      st().setViewControls(null)
    }
  })

  it('后进先出撤;关账后再登记的当场撤并拿到空操作', () => {
    const log: string[] = []
    const scope = createEffectScope('p')
    scope.own('a', () => log.push('a'))
    const h = scope.own('b', () => log.push('b'))
    scope.own('c', () => log.push('c'))
    h() // 提前撤掉一条:关账时不再撤第二遍
    scope.close()
    expect(log).toEqual(['b', 'c', 'a'])
    scope.own('late', () => log.push('late'))()
    expect(log).toEqual(['b', 'c', 'a', 'late'])
  })

  it('一条撤销抛错不连累其余', () => {
    const log: string[] = []
    const scope = createEffectScope('p')
    scope.own('ok1', () => log.push('ok1'))
    scope.own('bad', () => { throw new Error('boom') })
    scope.own('ok2', () => log.push('ok2'))
    scope.close()
    expect(log).toEqual(['ok2', 'ok1'])
  })
})

describe('setup 失败回滚', () => {
  const PARTIAL = `ctx.registerTheme({ id: 't1', label: 't', swatch: '#000', css: '.x{}' });
    ctx.registerCommand({ id: 'c', title: 'c', run() {} });
    ctx.subscribeLocale(() => globalThis.__log.push('locale-cb'));`

  it('同步抛错:主题 <style>、命令、订阅全撤,记下错因', async () => {
    env.sources = [src('bad', `${PARTIAL} throw new Error('nope')`)]
    await st().loadExternal()
    expect(st().activeIds).not.toContain('bad')
    expect(document.getElementById('amadeus-plugin-theme-t1')).toBeNull()
    expect(st().commands.filter((c) => c.pluginId === 'bad')).toEqual([])
    expect(pluginFootprint('bad')).toEqual({ registrations: 0, effects: [] })
    expect(st().lastSetupError.bad).toBe('nope')
  })

  it('async setup reject:同样回滚;依赖它的跟着停', async () => {
    env.sources = [
      src('slow', `${PARTIAL} return new Promise((_, reject) => { globalThis.__reject = reject })`),
      src('user', LOGGED('user'), { requiresPlugins: [{ id: 'slow' }] }),
    ]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['slow', 'user']) // 同步那段返回即算激活
    expect(pluginFootprint('slow').effects.map((e) => e.kind)).toEqual(['theme', 'subscription'])
    ;(globalThis as unknown as { __reject: (e: Error) => void }).__reject(new Error('later'))
    await vi.waitFor(() => expect(st().lastSetupError.slow).toBe('later'))
    expect(st().activeIds).toEqual([])
    expect(document.getElementById('amadeus-plugin-theme-t1')).toBeNull()
    expect(g.__log).toEqual(['up:user', 'down:user'])
  })

  it('setup 落定信号:同步立即落定;async 要等 resolve;reject / 停用都不算落定(宿主清理伴随标签页靠它)', async () => {
    env.sources = [
      src('quick', LOGGED('quick')),
      src('later', `return new Promise((resolve) => { globalThis.__resolve = resolve })`),
      src('broken', `return new Promise((_, reject) => { globalThis.__rejectB = reject })`),
    ]
    const heard: string[] = []
    const off = onPluginSetupSettled((id) => heard.push(id))
    await st().loadExternal()
    expect(pluginSetupSettled('quick')).toBe(true)
    expect(pluginSetupSettled('later')).toBe(false) // 已算激活,但还在 await:声明不完整
    ;(globalThis as unknown as { __resolve: () => void }).__resolve()
    await vi.waitFor(() => expect(pluginSetupSettled('later')).toBe(true))
    ;(globalThis as unknown as { __rejectB: (e: Error) => void }).__rejectB(new Error('boom'))
    await vi.waitFor(() => expect(st().lastSetupError.broken).toBe('boom'))
    expect(pluginSetupSettled('broken')).toBe(false)
    st().disable('quick')
    expect(pluginSetupSettled('quick')).toBe(false)
    off()
    expect(heard).toEqual(['quick', 'later'])
  })

  it('前置 async setup reject → 依赖方先停,收尾经前置 ctx 的调用不被拦(Codex 10-02)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    env.sources = [
      src('slow', `globalThis.__libSave = (x) => ctx.registerCommand({ id: 'save-' + x, title: x, run() {} });
        return new Promise((_, reject) => { globalThis.__reject = reject })`),
      src('user', `return () => globalThis.__libSave('draft')`, { requiresPlugins: [{ id: 'slow' }] }),
    ]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['slow', 'user'])
    ;(globalThis as unknown as { __reject: (e: Error) => void }).__reject(new Error('later'))
    await vi.waitFor(() => expect(st().lastSetupError.slow).toBe('later'))
    expect(st().activeIds).toEqual([])
    expect(warn.mock.calls.flat().join(' ')).not.toContain('被忽略') // 依赖方收尾时前置的 ctx 还活着
  })
})

describe('前置依赖', () => {
  it('前置没装:装着但开不了,偏好不动;前置装上自动激活', async () => {
    env.sources = [src('app', LOGGED('app'), { requiresPlugins: [{ id: 'lib' }] })]
    await st().loadExternal()
    st().enable('app')
    expect(st().activeIds).toEqual([])
    expect(unmetPluginDeps(st().plugins[0]).map((u) => u.reason)).toEqual(['missing'])
    env.sources = [...env.sources, src('lib', LOGGED('lib'))]
    await st().reloadExternal()
    expect(st().activeIds).toEqual(['lib', 'app'])
    expect(g.__log).toEqual(['up:lib', 'up:app'])
  })

  it('用户关着的插件前置没齐时 enable 不生效;关前置 → 依赖方先停,开回来自动恢复', async () => {
    env.sources = [src('lib', LOGGED('lib')), src('app', LOGGED('app'), { requiresPlugins: [{ id: 'lib', minVersion: '1.0' }] })]
    await st().loadExternal()
    st().disable('lib')
    expect(g.__log).toEqual(['up:lib', 'up:app', 'down:app', 'down:lib']) // 依赖方先停,它收尾时前置还在
    expect(st().disabledIds).toEqual(['lib']) // app 的偏好没动:它是「在等前置」,不是被关了
    st().disable('app')
    st().enable('app')
    expect(st().disabledIds).toContain('app') // 前置没齐 → 开不了
    st().enable('lib')
    expect(st().activeIds).toEqual(['lib'])
    st().enable('app')
    expect(st().activeIds).toEqual(['lib', 'app'])
  })

  it('版本不够 / 互相依赖:永远不激活', async () => {
    env.sources = [
      src('lib', LOGGED('lib'), { version: '0.9.0' }),
      src('app', LOGGED('app'), { requiresPlugins: [{ id: 'lib', minVersion: '1.0' }] }),
      src('c1', LOGGED('c1'), { requiresPlugins: [{ id: 'c2' }] }),
      src('c2', LOGGED('c2'), { requiresPlugins: [{ id: 'c1' }] }),
    ]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['lib'])
  })
})

describe('差量重载', () => {
  it('没变的不拆不装;只换掉变了的那个,它的依赖方跟着重起', async () => {
    env.sources = [src('lib', LOGGED('lib')), src('app', LOGGED('app'), { requiresPlugins: [{ id: 'lib' }] }), src('solo', LOGGED('solo'))]
    await st().loadExternal()
    g.__log = []
    await st().reloadExternal()
    expect(g.__log).toEqual([])
    env.sources = [src('lib', LOGGED('lib', '/* v2 */')), env.sources[1], { ...env.sources[2], name: 'Solo renamed' }]
    await st().reloadExternal()
    expect(g.__log).toEqual(['down:app', 'down:lib', 'up:lib', 'up:app']) // solo 不动;app 先停后起
    expect(st().plugins.find((p) => p.id === 'solo')?.name).toBe('Solo renamed') // 元数据照刷
    expect(st().activeIds).toEqual(expect.arrayContaining(['lib', 'app', 'solo']))
  })

  it('来源没了 → 拆掉丢弃,依赖方随之暂停', async () => {
    env.sources = [src('lib', LOGGED('lib')), src('app', LOGGED('app'), { requiresPlugins: [{ id: 'lib' }] })]
    await st().loadExternal()
    g.__log = []
    env.sources = [env.sources[1]]
    await st().reloadOne('lib')
    expect(g.__log).toEqual(['down:app', 'down:lib']) // 依赖方先停
    expect(st().plugins.map((p) => p.id)).toEqual(['app'])
    expect(st().activeIds).toEqual([])
  })
})

describe('一批重载共用一份清单', () => {
  const listPlugins = async () => vi.mocked((await import('../api')).amadeus.listPlugins)
  const holdPrepare = async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const prepare = vi.spyOn(await import('./addons/deepRuntime'), 'prepareDeepLoads').mockImplementationOnce(async () => { await gate; return undefined })
    return { prepare, release }
  }

  it.each(['一批', '各自'])('%s重载:换代、启动失败、来源没了的结果相同,没点名的不动', async (mode) => {
    const ids = ['first', 'broken', 'gone', 'last']
    env.sources = ['last', 'broken', 'gone', 'first', 'other'].map((id) => src(id, LOGGED(id)))
    await st().loadExternal()
    const other = st().plugins.find((p) => p.id === 'other')
    g.__log = []
    env.sources = [
      src('last', LOGGED('last-v2')),
      src('broken', "throw new Error('nope')"),
      src('first', LOGGED('first-v2')),
      src('other', LOGGED('other-v2')),
    ]
    const list = await listPlugins()
    list.mockClear()
    await Promise.all(mode === '一批' ? st().reloadMany(ids) : ids.map((id) => st().reloadOne(id)))
    expect(list).toHaveBeenCalledTimes(mode === '一批' ? 1 : ids.length)
    expect(g.__log).toEqual(['down:first', 'up:first-v2', 'down:broken', 'down:gone', 'down:last', 'up:last-v2'])
    expect(st().activeIds).toEqual(['other', 'first', 'last'])
    expect(st().lastSetupError).toEqual({ broken: 'nope' })
    expect(st().plugins.find((p) => p.id === 'other')).toBe(other)
  })

  it('清单读不到:点名的都保持原样;没有点名就不读', async () => {
    env.sources = [src('a', LOGGED('a')), src('b', LOGGED('b'))]
    await st().loadExternal()
    const before = st().plugins
    const list = await listPlugins()
    list.mockClear()
    list.mockRejectedValueOnce(new Error('unreadable'))
    await Promise.all(st().reloadMany(['a', 'b']))
    expect(list).toHaveBeenCalledTimes(1)
    expect(st().plugins).toBe(before)
    expect(g.__log).toEqual(['up:a', 'up:b'])
    expect(st().reloadMany([])).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('点名的插件还有没结束的重载:等它结束再读,不用更早的清单拆掉或换回它', async () => {
    const a = src('a', LOGGED('a'))
    env.sources = [a, src('b', LOGGED('b'))]
    await st().loadExternal()
    g.__log = []
    const list = await listPlugins()
    list.mockClear()
    env.sources = [a, src('b', LOGGED('b-v2'))]
    const { prepare, release } = await holdPrepare()
    try {
      const earlier = st().reloadOne('b')
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))
      env.sources = [a] // 这一刻读会漏掉 b
      const batch = st().reloadMany(['a', 'b'])
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(list).toHaveBeenCalledTimes(1)
      env.sources = [a, src('b', LOGGED('b-v3'))]
      release()
      await earlier
      await Promise.all(batch)
      expect(list).toHaveBeenCalledTimes(2)
      expect(g.__log).toEqual(['down:b', 'up:b-v2', 'down:b-v2', 'up:b-v3'])
    } finally {
      release()
      prepare.mockRestore()
    }
  })

  it('一个插件在准备时别的照常换代;之后单独发起的重载排在这批后面', async () => {
    const a = src('a', LOGGED('a'))
    env.sources = [a, src('b', LOGGED('b'))]
    await st().loadExternal()
    g.__log = []
    env.sources = [a, src('b', LOGGED('b-v2'))]
    const { prepare, release } = await holdPrepare() // 卡住的是 a
    try {
      const batch = st().reloadMany(['a', 'b'])
      await vi.waitFor(() => expect(st().isActive('b') && g.__log).toEqual(['down:b', 'up:b-v2']))
      env.sources = [a, src('b', LOGGED('b-v3'))]
      await st().reloadOne('b', { strict: true })
      release()
      await Promise.all(batch)
      expect(g.__log).toEqual(['down:b', 'up:b-v2', 'down:b-v2', 'up:b-v3'])
    } finally {
      release()
      prepare.mockRestore()
    }
  })

  it('显式强制重载在准备时又来了严格重载:强制的那次照样拆装一遍才返回', async () => {
    env.sources = [src('b', LOGGED('b'))]
    await st().loadExternal()
    g.__log = []
    const { prepare, release } = await holdPrepare()
    try {
      const forced = st().reloadOne('b', { force: true, strict: true })
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))
      const later = st().reloadOne('b', { strict: true })
      release()
      await forced
      expect(g.__log).toEqual(['down:b', 'up:b'])
      await later
      expect(g.__log).toEqual(['down:b', 'up:b'])
    } finally {
      release()
      prepare.mockRestore()
    }
  })
})

describe('windowPluginStatus', () => {
  it('keeps the activation version through metadata refresh and detects same-version replacements', async () => {
    const first = src('comparison', LOGGED('first'))
    env.sources = [first]
    await st().loadExternal()
    const read = () => windowPluginStatus(first.id, env.sources[0])
    expect(read()).toEqual({ status: 'same', loaded: '1.0.0' })
    env.sources = [{ ...first, version: '2.0.0' }]
    await st().reloadExternal()
    expect(read()).toEqual({ status: 'manifest', loaded: '1.0.0' })
    env.sources = [{ ...first, code: LOGGED('other') }]
    expect(read()).toEqual({ status: 'different', loaded: '1.0.0' })
    await st().reloadExternal()
    expect(read().status).toBe('same')
    env.sources = [first]
    await st().reloadExternal()
    expect(read().status).toBe('same')
    expect(windowPluginStatus(first.id, { ...first, inventoryIncomplete: true }).status).toBe('unknown')
    env.sources = []
    await st().reloadExternal()
    expect(read().loaded).toBeUndefined()
  })

  it('does not carry a setting receipt through same-version code replacement, old callbacks or rollback', async () => {
    const id = 'window-setting'
    const v1 = src(id, LOGGED('original'))
    const v2 = src(id, 'ctx.registerSetting({key:"flag",label:"Only here",type:"boolean",default:false})')
    env.sources = [v2]
    await st().loadExternal()
    const setting = st().settings.find(o => o.pluginId === id && o.item.key === 'flag')!.item
    expect(verifiedPluginSwitch(id)).toBeUndefined()
    expect(writePluginSetting(id, setting, 'true')).toBe(true)
    expect(verifiedPluginSwitch(id)).toBe('Only here')
    env.sources = [v1]
    await st().reloadExternal()
    expect(verifiedPluginSwitch(id)).toBeUndefined()
    env.sources = [v2]
    await st().reloadExternal()
    expect(writePluginSetting(id, setting, 'false')).toBe(false)
    expect(verifiedPluginSwitch(id)).toBeUndefined()
    expect(localStorage.getItem('plugin.window-setting.flag')).toBe('true')
  })

  it('ignores stale success after replacement and never confirms a failed setup', async () => {
    const pending = src('delayed', 'return new Promise(resolve => {globalThis.__finishSetup = resolve})')
    env.sources = [pending]
    await st().loadExternal()
    expect(windowPluginStatus(pending.id, pending).status).toBe('starting')
    env.sources = [{ ...pending, version: '2', code: LOGGED('replacement') }]
    await st().reloadExternal()
    const host = globalThis as unknown as { __finishSetup?: () => void }
    host.__finishSetup!()
    delete host.__finishSetup
    await Promise.resolve()
    expect(windowPluginStatus(pending.id, env.sources[0])).toEqual({ status: 'same', loaded: '2' })
    env.sources = [{ ...pending, code: 'return Promise.reject(new Error("failed"))' }]
    await st().reloadExternal()
    await Promise.resolve()
    expect(windowPluginStatus(pending.id, env.sources[0])).toEqual({ status: 'failed' })
  })
  it('keeps two renderer generations and their feature receipts separate across shared storage', async () => {
    const id = 'window-pair'
    env.sources = [src(id, LOGGED('old'), { dir: 'folder' })]
    await st().loadExternal()
    // Each window gets a fresh module graph; disk and preferences remain shared.
    vi.resetModules()
    const other = await import('./pluginStore')
    const second = other.usePluginStore.getState()
    await second.loadExternal()
    const latest = src(id, 'ctx.registerSetting({key:"onlyV2",label:"V2",type:"boolean",default:false})', { version: '2', dir: 'folder' })
    env.sources = [latest]
    await second.reloadOne(id)
    expect(windowPluginStatus(id, latest)).toEqual({ status: 'different', loaded: '1.0.0' })
    expect(other.windowPluginStatus(id, latest)).toEqual({ status: 'same', loaded: '2' })
    const setting = other.usePluginStore.getState().settings.find(o => o.item.key === 'onlyV2')!.item
    other.writePluginSetting(id, setting, 'true')
    expect(other.verifiedPluginSwitch(id)).toBe('V2')
    await st().reloadOne(id)
    expect(windowPluginStatus(id, latest)).toEqual({ status: 'same', loaded: '2' })
    expect(verifiedPluginSwitch(id)).toBeUndefined()
    env.sources = [{ ...latest, dir: 'moved' }]
    await second.reloadOne(id)
    expect(other.windowPluginStatus(id, env.sources[0]).status).toBe('same')
    expect(other.verifiedPluginSwitch(id)).toBeUndefined()
  })

})

it('maps a member accent in both modes and only lets its own disposer restore it', async () => {
  const { memberAccent } = await import('./memberAccent')
  const theme = { id: 'palette', label: 'Example', swatch: '#123456',
    css: "[data-theme='palette'][data-mode='light']{--primary:#123456}[data-theme='palette'][data-mode='dark']{--primary:#abcdef}" }
  const one = memberAccent(theme)!, two = memberAccent(theme)!
  expect(memberAccent({ ...theme, css: '' })).toBeUndefined()
  one.toggle()
  expect(one.active()).toBe(true)
  expect(document.head.textContent).toContain('#123456')
  expect(document.head.textContent).toContain('#abcdef')
  two.toggle()
  one.clear()
  expect(two.active()).toBe(true)
  expect(document.head.textContent).toContain('--action-fill:var(--accent-ink)')
  expect(document.head.textContent).toContain('--on-action:var(--on-accent-ink)')
  document.documentElement.style.setProperty('--accent', '#998877')
  await vi.waitFor(() => expect(two.active()).toBe(false))
  document.documentElement.style.removeProperty('--accent')
  expect(document.head.textContent).not.toContain('#abcdef')
})
