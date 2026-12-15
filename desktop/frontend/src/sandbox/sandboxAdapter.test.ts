// @vitest-environment happy-dom
/**
 * 沙箱窗口(子进程渲染层)对适配拓展(manifest `extends` 写两项;插件拓展第 2 期第 5 步,12-09)的认法:
 * 两个原插件的命令都能跑、开视图在两个里找有这个视图的那个、任一个没拷进来 setupError 点名缺的那个。
 * 负对照:单原插件的报错原句一字不差。插件仓直接摆状态(装载器第 1 期还拒两个原插件的包,这里只验沙箱这层的认法)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../amadeus/api', () => ({
  amadeus: {
    listPlugins: async () => [], listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async () => null, peekPluginData: async () => null, writePluginData: async () => {},
  },
}))

;(window as unknown as { tangu: unknown }).tangu = { sandbox: { self: { pluginId: 'pair', name: 'pair', version: '0.1.0', dir: '/sandbox/pair' }, changed: () => {} } }
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const { installSandboxHook, sandboxPluginsLoaded } = await import('./sandboxWindow')
const { addonBaseMissingText } = await import('./sandboxInstall')

type Hook = {
  command: (id: string, args: unknown) => Promise<{ ok: boolean; error?: string; result?: unknown }>
  openView: (view?: string) => boolean
  status: () => { setupError: string | null }
}
const hook = (): Hook => (window as unknown as { __forsionSandbox: Hook }).__forsionSandbox
const plugin = (id: string, ext?: string[]) => ({ id, name: id, version: '1.0.0', ...(ext ? { extends: ext.map((x) => ({ id: x })) } : {}) })
const cmd = (pluginId: string, id: string, value: unknown) => ({ pluginId, item: { id, title: id, run: () => value } })
const view = (pluginId: string, id: string) => ({ pluginId, item: { id } })
let opener: ReturnType<typeof vi.fn>

beforeEach(() => {
  opener = vi.fn()
  usePluginStore.setState({
    plugins: [plugin('pair', ['flashcards', 'reading-log']), plugin('flashcards'), plugin('reading-log')] as never,
    commands: [cmd('flashcards', 'review', 1), cmd('reading-log', 'shelve', 2)] as never,
    views: [view('reading-log', 'shelf')] as never,
    activeIds: [], lastSetupError: {}, viewOpener: opener as never,
  })
  installSandboxHook()
})
afterEach(() => { usePluginStore.setState({ plugins: [], commands: [], views: [], viewOpener: null }) })

describe('沙箱窗口:适配拓展', () => {
  it('两个原插件的命令都能跑;找不到时逐个原插件列它们注册的', async () => {
    expect(await hook().command('review', {})).toMatchObject({ ok: true, result: { kind: 'value', value: 1 } })
    expect(await hook().command('shelve', {})).toMatchObject({ ok: true, result: { kind: 'value', value: 2 } })
    expect(await hook().command('nope', {})).toEqual({ ok: false, error: 'no command "nope"; this plugin registered: none; its base plugin flashcards registered: review; its base plugin reading-log registered: shelve' })
  })

  it('负对照:单原插件的报错和以前一字不差', async () => {
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards']), plugin('flashcards')] as never })
    expect(await hook().command('nope', {})).toEqual({ ok: false, error: 'no command "nope"; this plugin registered: none; its base plugin registered: review' })
    expect(await hook().command('shelve', {})).toMatchObject({ ok: false })
  })

  it('开视图:在两个原插件里找有这个视图的那个(拓展自己没有视图);点名的哪个都没有 → 不开', () => {
    expect(hook().openView('shelf')).toBe(true)
    expect(opener).toHaveBeenLastCalledWith('plugin:reading-log:shelf', undefined, {})
    opener.mockClear()
    expect(hook().openView()).toBe(true) // 没点名:第一个有视图的原插件
    expect(opener).toHaveBeenLastCalledWith('plugin:reading-log:shelf', undefined, {})
    opener.mockClear()
    expect(hook().openView('missing')).toBe(false)
    expect(opener).not.toHaveBeenCalled()
    // 只认一层:原插件自己又是拓展的不算
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards', 'reading-log']), plugin('flashcards'), plugin('reading-log', ['flashcards'])] as never })
    expect(hook().openView('shelf')).toBe(false)
  })

  it('任一个原插件没拷进来:setupError 点名缺的那个(按 extends 的顺序第一个缺的);都在 = 不报;第二个自己是拓展也算不在', () => {
    sandboxPluginsLoaded()
    expect(hook().status().setupError).toBeNull()
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards', 'reading-log']), plugin('flashcards')] as never })
    expect(hook().status().setupError).toBe(addonBaseMissingText('reading-log'))
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards', 'reading-log']), plugin('reading-log')] as never })
    expect(hook().status().setupError).toBe(addonBaseMissingText('flashcards'))
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards', 'reading-log']), plugin('flashcards'), plugin('reading-log', ['flashcards'])] as never })
    expect(hook().status().setupError).toBe(addonBaseMissingText('reading-log'))
    // 单原插件:原句不变
    usePluginStore.setState({ plugins: [plugin('pair', ['flashcards'])] as never })
    expect(hook().status().setupError).toBe('this add-on extends "flashcards", but no plugin with that id is installed in the sandbox (the user\'s own Forsion has none to copy), so it has nothing to sit on and does not start')
  })
})
