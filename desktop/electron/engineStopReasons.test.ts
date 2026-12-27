/**
 * 每条停引擎的路记哪个原因(中断任务续跑方案 B,D1 / D5)。main.ts 的接线没法单测,这里按源码钉住:
 * 写进 shutdown-intent.json 的原因决定引擎下次启动续不续 —— 记错一条(比如更新记成 engine_stop)就静默不续了。
 * 意图文件本身「发信号前写好」由 backendManager.test.ts 的假引擎钉住;延后重启的规则由 engineRestart.test.ts 钉住。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { createSerialQueue } from './configWrite'
import { applyProviderChange } from './engineRestart'
import { mt } from './mainI18n'
import './mainMessages'

const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 一个 IPC 处理器的函数体(到下一个 ipcMain.handle 为止)。 */
const handler = (channel: string): string => {
  const at = main.indexOf(`ipcMain.handle('${channel}'`)
  expect(at, channel).toBeGreaterThan(0)
  const next = main.indexOf('ipcMain.handle(', at + 10)
  return main.slice(at, next > 0 ? next : undefined)
}
const between = (from: string, to: string): string => {
  const a = main.indexOf(from)
  expect(a, from).toBeGreaterThan(0)
  const b = main.indexOf(to, a + from.length)
  expect(b, to).toBeGreaterThan(a)
  return main.slice(a, b)
}

describe('engine stop paths × shutdown reason', () => {
  it('every ensureBackend / backend.stop call names its reason', () => {
    expect(main).not.toMatch(/ensureBackend\(\s*\)/)
    expect(main).not.toMatch(/await backend\.stop\(\)/) // 注释里提到的 backend.stop() 不算
  })

  it('clearing data: wiping the engine database too → no reason; keeping it (desktop settings only) → engine_stop, so the run is not auto-resumed with a reset toggle', () => {
    // 评审 #3:只清桌面设置时续跑开关跟着没了、下次按缺省「开」;不写原因的话 Windows 强杀后会按 crash 自动续
    expect(handler('app:clearData')).toContain("await backend.stop(opts?.tangu ? undefined : 'engine_stop')")
  })

  it('quitting the app (⌘Q / tray / before-quit) → app_quit', () => {
    expect(between("app.on('before-quit'", "app.on('window-all-closed'")).toContain("backend.stop('app_quit')")
  })

  it('restart to install an update → app_update; a plain relaunch → app_quit', () => {
    // 停引擎的原因和真去装用的是同一个判断(installNow,停之前定好):装 ⇒ app_update;不装(普通重启 / 点的那一版没了)⇒ app_quit
    const body = between('const guardedRestart = createRestartGuard({', "ipcMain.handle('app:relaunch'")
    const at = (s: string) => { const i = body.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    const decide = at('const installNow = install && holdsUpdate(bound)')
    const stop = at("await backend.stop(installNow ? 'app_update' : 'app_quit')")
    const install = at('if (installNow && holdsUpdate(bound)) installUpdate()')
    expect(decide).toBeLessThan(stop)
    expect(stop).toBeLessThan(install)
    expect(body.split('installUpdate()')).toHaveLength(2) // 只有 installNow 那一处会装
    expect(handler('updater:install')).toContain('guardedRestart(true, held)')
  })

  it('sign-in / sign-out / 401 sign-out / auth.json rewritten (all through accountCore) → account_change, never deferred', () => {
    expect(between('const accountCore = createAccountCore({', '})')).toContain("ensureBackend: () => ensureBackend('account_change'),")
  })

  it('passes the provider requirement from the covered changes to the replacement process', () => {
    const body = between('function ensureBackend(reason: EngineStopReason', '\n}\n')
    expect(body).toMatch(/const requireSavedProviders = deferredEngineRestart.markCovered\(\)[\s\S]+await backend.start\(\{[^}]*requireSavedProviders,/)
    const manager = readFileSync(new URL('./backendManager.ts', import.meta.url), 'utf8')
    expect(manager).toContain("if (s.requireSavedProviders) env.FORSION_REQUIRE_SAVED_PROVIDERS = '1'")
  })

  it('managed-config changes still request a deferred restart', () => {
    expect(handler('config:set')).toContain("void ensureBackend('engine_restart', { defer: true })")
  })

  it('a restart stops the old engine before reading config, marks what it carries, and registers itself (review #4)', () => {
    // 读配置在停之前的话,等旧进程退出那 5s 里存下的设置 / 提供方就得再重启一回;不登记的话,期间来的请求会再排一次重启
    const body = between('function ensureBackend(reason: EngineStopReason', '\n}\n')
    const at = (s: string) => { const i = body.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('if (isQuitting) return')).toBeLessThan(at('await backend.stop(reason)')) // 退出 / 清数据自己带原因停,队里这次别抢先
    expect(at('await backend.stop(reason)')).toBeLessThan(at('deferredEngineRestart.markCovered()'))
    expect(at('deferredEngineRestart.markCovered()')).toBeLessThan(at('await loadConfig()'))
    expect(body).toContain('deferredEngineRestart.track(ensureChain)')
  })

  it('the explicit restart button and a subscription sign-in restart right away (engine_restart): the caller needs the new engine', () => {
    expect(handler('backend:restart')).toMatch(/await ensureBackend\('engine_restart'\)(?!,)/)
    expect(handler('auth:providerLogin')).toMatch(/await ensureBackend\('engine_restart'\)(?!,)/)
  })

  it('toggling auto-resume does not restart the engine (it only reads TANGU_AUTO_RESUME at start-up)', () => {
    const keys = between('const managedKeys: Array<keyof TanguStoredConfig> = [', ']')
    expect(keys).not.toContain('autoResumeInterrupted')
    expect(handler('config:set')).toContain('backend.setAutoResume(')
  })

  it('the setting persists in the desktop shell file (written only when patched, so other config:set calls leave it alone) and defaults to on', () => {
    expect(between('const SHELL_KEYS: Array<keyof TanguStoredConfig> = [', ']')).toContain("'autoResumeInterrupted',")
    expect(main).toMatch(/keepAwakeWhileRunning: false,\n\s*autoResumeInterrupted: true,/) // DEFAULT_CONFIG
    expect(main).toContain("backend.setAutoResume(stored.autoResumeInterrupted !== false)") // 每次拉起前按落盘值对齐内存镜像
  })
})

// Execute only the provider handlers and their real sender check. Importing the entire entry would start Electron.
function providerIpc() {
  const code = [
    between('function isTrustedSender(', '\n}\n') + '}',
    between('function isTrustedAppSender(', '\n}\n') + '}',
    between('async function updateProvidersFile(', '\n}\n') + '}',
    between('// ── 直连 provider 管理', '// ── 桌面级共享语音转写'),
  ].join('\n')
  const handlers = new Map<string, (...args: any[]) => unknown>()
  const sender = { isDestroyed: () => false, getType: () => 'window', mainFrame: {} }
  const event = { sender, senderFrame: sender.mainFrame }
  const send = vi.fn()
  const saved = { providerId: 'one', baseUrl: 'https://one.invalid' }
  const extra = { providerId: 'two', baseUrl: 'https://two.invalid' }
  const home = { providers: [extra] }
  const configQueue = createSerialQueue()
  const updateHomeConfig = vi.fn(async (change: (value: typeof home) => typeof home) => { Object.assign(home, change(structuredClone(home))) })
  const readProvidersFile = vi.fn(async () => structuredClone(home.providers))
  const readShellConfig = vi.fn(async () => ({ mode: 'managed' }))
  const loadConfig = vi.fn(async () => ({ mode: 'managed' }))
  const request = vi.fn()
  const replies: Array<(ok: boolean) => void> = []
  const child = {}
  const reloadProviders = vi.fn(() => new Promise<boolean>(resolve => replies.push(resolve)))
  const env = {
    ipcMain: { handle: (channel: string, fn: (...args: any[]) => unknown) => handlers.set(channel, fn) },
    BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [{ isDestroyed: () => false, webContents: { ...sender, send } }] },
    PRODUCT: { agentBackend: true }, SANDBOX: false, isQuitting: false, telemetry: { count: vi.fn() },
    appRenderers: { has: () => true }, // every sender here is an app window, so the frame and type checks decide
    isDeepStrictEqual, mt, applyProviderChange, backend: { readyProcess: () => child, reloadProviders },
    deferredEngineRestart: { request, providersApplied: vi.fn() }, ensureBackend: request,
    readShellConfig, engineMode: (shell: { mode: string }) => shell.mode, loadConfig, readProvidersFile, updateHomeConfig, configQueue,
    saveHomeSection: (key: string, fn: (list: unknown[]) => unknown[]) => configQueue(() => updateHomeConfig(h => ({ ...h, [key]: fn(h.providers) }))),
    localProvidersFor: async () => [extra], scanLocalProviders: async () => [],
  }
  new Function(...Object.keys(env), ts.transpile(code, { target: ts.ScriptTarget.ES2022 }))(...Object.values(env))
  const call = async (name: string, arg?: unknown, e = event) => handlers.get('providers:' + name)!(e, arg)
  return { call, sender, send, saved, extra, home, readProvidersFile, readShellConfig, updateHomeConfig, loadConfig, request, reloadProviders, replies }
}

describe('provider IPC', () => {
  it.each(['frame', 'webview', 'destroyed'])('refuses %s before reading, writing or reloading', async kind => {
    const h = providerIpc()
    const sender = { ...h.sender, isDestroyed: () => kind === 'destroyed', getType: () => kind === 'webview' ? 'webview' : 'window' }
    const event = { sender, senderFrame: kind === 'frame' ? {} : sender.mainFrame }
    for (const name of ['list', 'scanLocal', 'save', 'importLocal', 'delete']) {
      await expect(h.call(name, h.saved, event)).rejects.toThrow('forbidden')
    }
    expect(h.readProvidersFile).not.toHaveBeenCalled()
    expect(h.updateHomeConfig).not.toHaveBeenCalled()
    expect(h.loadConfig).not.toHaveBeenCalled()
    expect(h.reloadProviders).not.toHaveBeenCalled()
  })

  it('saves and deletes in order, returns the newest list on a late failure and notifies without credentials', async () => {
    const h = providerIpc()
    const first = h.call('save', h.saved)
    await vi.waitFor(() => expect(h.replies).toHaveLength(1))
    expect(h.home.providers).toEqual([h.extra, h.saved])
    const second = h.call('delete', h.extra.providerId)
    await vi.waitFor(() => expect(h.replies).toHaveLength(2))
    expect(h.send).not.toHaveBeenCalled()
    h.replies[1](true)
    expect(await second).toEqual([h.saved])
    h.replies[0](false)
    expect(await first).toEqual([h.saved])
    expect(h.send.mock.calls).toEqual([['providers:reloaded']])
    expect(h.request).not.toHaveBeenCalled()
    const imported = h.call('importLocal', ['two'])
    await vi.waitFor(() => expect(h.replies).toHaveLength(3))
    expect(h.home.providers).toEqual([h.saved, h.extra])
    h.replies[2](false)
    expect(await imported).toEqual([h.saved, h.extra])
    expect(h.request.mock.calls).toEqual([['providers']])
    expect(h.send).toHaveBeenCalledOnce()
  })

  it('reads the mode before committing, skips an unknown mode and never re-reads it after saving', async () => {
    const h = providerIpc()
    h.readShellConfig.mockRejectedValueOnce(new Error('unavailable'))
    h.loadConfig.mockRejectedValue(new Error('unavailable'))
    await expect(h.call('save', h.saved)).rejects.toThrow(mt('main.providers.modeUnreadable'))
    expect(h.updateHomeConfig).not.toHaveBeenCalled()
    h.readShellConfig.mockResolvedValueOnce({ mode: 'external' })
    expect(await h.call('save', h.saved)).toEqual([h.extra, h.saved])
    expect(h.loadConfig).not.toHaveBeenCalled()
    expect(h.reloadProviders).not.toHaveBeenCalled()
    expect(h.request).not.toHaveBeenCalled()
    h.updateHomeConfig.mockRejectedValueOnce(new Error('write failed'))
    await expect(h.call('delete', h.extra.providerId)).rejects.toThrow('write failed')
    expect(h.reloadProviders).not.toHaveBeenCalled()
  })

  it('does not reject a committed save when a window closes during notification', async () => {
    const h = providerIpc()
    h.send.mockImplementation(() => { throw new Error('closed') })
    const saved = h.call('save', h.saved)
    await vi.waitFor(() => expect(h.replies).toHaveLength(1))
    h.replies[0](true)
    expect(await saved).toEqual([h.extra, h.saved])
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.request).not.toHaveBeenCalled()
  })
})
