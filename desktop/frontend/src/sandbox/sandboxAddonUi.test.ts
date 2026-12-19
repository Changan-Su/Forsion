// @vitest-environment happy-dom
/**
 * 插件沙箱的三处界面(对话里的沙箱卡、右栏的沙箱卡、沙箱窗口顶条)对「被测的是拓展」说对话(插件二次拓展,12-06)。
 *
 * 负对照:被测的是普通插件(状态 addon = null)时,三处的渲染和改动前逐字相同 —— 快照是在改动前的代码上生成的
 * (__snapshots__/sandboxAddonUi.test.ts.snap),之后只许读不许改;普通插件的卡片也一次都不问造物(productsIsCreation 等)。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { ADDON_INSTALL_DATA_COST } from '../../../../tangu-agent/src/contracts/addonInstallCopy'
import { embedSandboxStatus, type SandboxInstalled, type SandboxStatus } from '../../../../tangu-agent/src/contracts/pluginSandbox'
import type { PluginSandboxState } from '../types'

const mocks = vi.hoisted(() => ({ mobile: false, accessory: null as unknown, reload: null as unknown as ReturnType<typeof import('vitest').vi.fn> }))
vi.mock('@lcl/engine', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  get UI_MODE() { return mocks.mobile ? 'mobile' : 'desktop' },
  setEdgeAccessory: (node: unknown) => { mocks.accessory = node },
}))
// 「在 Forsion 中加载」的第二步(强制重载开发副本):只看调没调、调给谁
vi.mock('../amadeus/plugins/devSandbox', async (orig) => {
  const { vi: v } = await import('vitest')
  mocks.reload = v.fn(async () => {})
  return { ...(await orig<Record<string, unknown>>()), reloadDevPlugin: (id: string) => mocks.reload(id) }
})

const { PluginSandboxCard } = await import('../views/chat2/PluginSandboxCard')
const { SandboxRailCard } = await import('../views/chat2/SandboxRailCard')
const { SandboxChrome } = await import('./SandboxChrome')
const { addonBaseMissingText } = await import('./sandboxInstall')
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const { setAddonsEnabledForTest } = await import('../amadeus/plugins/addons/flag')
const { LocaleProvider, setLocaleGlobal } = await import('../i18n')

const DIR = '/w/projects/demo-plug'
const status = (over: Partial<SandboxStatus> = {}): SandboxStatus => ({
  v: 1, state: 'running', pluginId: 'demo-plug', name: 'Demo plug', version: '1.0.0', dir: DIR,
  views: ['main'], spaces: [], hiddenSpaces: [], setupError: null, blocked: null, mountErrors: [], logs: [], warnCount: 0, errorCount: 0,
  loads: 1, windowVisible: false, vault: '/w/sandbox/demo-plug/vault', activeSpace: null, notices: [], dialog: null, filesArmed: null,
  installed: null, addon: null, addons: [], addonInstall: false, ...over,
})
const liveOf = (st: SandboxStatus | null, installed: SandboxInstalled | null = null): PluginSandboxState => st
  ? { running: true, pluginId: st.pluginId, name: st.name, version: st.version, dir: st.dir, sessionId: 's1', status: st, installed }
  : { running: false, last: { pluginId: 'demo-plug', name: 'Demo plug', version: '1.0.0', dir: DIR, sessionId: 's1', reason: 'stopped', at: Date.now() } }
const NONE: SandboxInstalled = { state: 'none', version: '', changed: 0, folder: '' }
const OLDER: SandboxInstalled = { state: 'older', version: '0.9.0', changed: 2, folder: '' }
const SAME: SandboxInstalled = { state: 'same', version: '1.0.0', changed: 0, folder: '' }

let host: HTMLDivElement
let root: Root
let products: { productsIsCreation: ReturnType<typeof vi.fn>; productsEnsure: ReturnType<typeof vi.fn>; productsUpdate: ReturnType<typeof vi.fn> }

/** 用户那份 Forsion 的桥:沙箱控制面 + 造物(普通插件的卡片一次都不该问造物)。creation / devLoad = 被测文件夹在用户那份里的样子。 */
let hostOpts: { creation: boolean; devLoad: boolean; creationOf?: (dir: string) => Promise<boolean> } = { creation: true, devLoad: false }
/** 用户那份的授权(products:update 写、products:ensure 读);测试里能从外面改它,模拟造物面板那边卸载。 */
let devLoadNow = false
/** 主进程向每个窗口广播开发副本变了(plugins:devChanged)的那一路。 */
let pushDev: ((c: { pluginIds: string[] }) => void) | null = null
/** 主进程推实时状态(pluginSandbox:changed)的那一路:测试里拿它换掉在跑的沙箱。 */
let pushLive: ((s: PluginSandboxState) => void) | null = null
function stubHost(live: PluginSandboxState, installedOf: SandboxInstalled | null = NONE): void {
  devLoadNow = hostOpts.devLoad
  products = {
    productsIsCreation: vi.fn(async (dir: string) => (hostOpts.creationOf ? hostOpts.creationOf(dir) : hostOpts.creation)),
    productsEnsure: vi.fn(async () => (hostOpts.creation ? { id: 'p1', kind: 'plugin', pluginId: 'demo-plug', devLoad: devLoadNow } : null)),
    productsUpdate: vi.fn(async (_id: string, patch: { devLoad?: boolean }) => { devLoadNow = patch.devLoad === true; return { id: 'p1', kind: 'plugin', pluginId: 'demo-plug', devLoad: devLoadNow } }),
  }
  ;(window as unknown as { tangu: unknown }).tangu = {
    pluginSandbox: {
      state: async () => live, onChanged: (cb: (s: PluginSandboxState) => void) => { pushLive = cb; return () => { pushLive = null } }, installedOf: async () => installedOf, lastShot: async () => null,
      show: vi.fn(async () => true), stop: vi.fn(async () => {}), reset: vi.fn(async () => ({ ok: true })), install: vi.fn(async () => ({ ok: true })),
      exec: vi.fn(async () => ({ ok: true })), openInstalled: vi.fn(async () => {}), onReport: () => () => {},
    },
    ...products,
    onDevPluginsChanged: (cb: (c: { pluginIds: string[] }) => void) => { pushDev = cb; return () => { if (pushDev === cb) pushDev = null } },
  }
}
/** 沙箱子进程自己的桥(顶条用):self + 父进程推来的「装没装」。 */
function stubChild(installed: SandboxInstalled | null): void {
  ;(window as unknown as { tangu: unknown }).tangu = {
    sandbox: {
      self: { pluginId: 'demo-plug', name: 'Demo plug', version: '1.0.0', dir: DIR, appVersion: '2.14.4' },
      action: vi.fn(async () => true), changed: () => {},
      installed: async () => installed, onInstalled: () => () => {}, onInstallResult: () => () => {},
      idleWarn: async () => null, onIdleWarn: () => () => {},
    },
  }
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const ev = (st: SandboxStatus) => ({ id: 'ev1', name: 'plugin_sandbox', done: true, isError: false, arguments: '{}', result: `Sandbox started.\n${embedSandboxStatus(st)}` })
async function card(st: SandboxStatus, live: PluginSandboxState, installedOf: SandboxInstalled | null = NONE): Promise<string> {
  stubHost(live, installedOf)
  await act(async () => root.render(React.createElement(PluginSandboxCard, { event: ev(st) as never })))
  await flush()
  return host.innerHTML
}
async function rail(live: PluginSandboxState): Promise<string> {
  stubHost(live)
  await act(async () => root.render(React.createElement(SandboxRailCard, { live, sessionId: 's1', open: true, onToggle: () => {} })))
  await flush()
  return host.innerHTML
}
/** 顶条画进引擎的浮钮组(setEdgeAccessory):把交过去的那一行画出来。 */
async function chrome(installed: SandboxInstalled | null): Promise<string> {
  stubChild(installed)
  mocks.accessory = null
  await act(async () => root.render(React.createElement(SandboxChrome)))
  await flush()
  await act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(SandboxChrome), mocks.accessory as React.ReactNode)))
  await flush()
  return host.innerHTML
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  hostOpts = { creation: true, devLoad: false }
  setAddonsEnabledForTest(false) // 普通插件的沙箱:启动开关是关的
  mocks.reload.mockReset(); mocks.reload.mockImplementation(async () => {})
  localStorage.setItem('forsion_sandbox_note_seen', '1') // 首次说明卡要量胶囊位置,happy-dom 量不出,先当看过
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  mocks.mobile = false
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals()
  usePluginStore.setState({ plugins: [] })
  setAddonsEnabledForTest(undefined)
  setLocaleGlobal('zh')
  delete (window as unknown as { tangu?: unknown }).tangu
})

describe('负对照:普通插件(addon = null)的三处界面和改动前逐字相同', () => {
  it('对话卡:在跑、没装 → 打开窗口 / 重置 / 安装到我的 Forsion', async () => {
    const st = status()
    expect(await card(st, liveOf(st, NONE))).toMatchSnapshot()
    expect(host.textContent).toContain('安装到我的 Forsion')
    expect(products.productsIsCreation).not.toHaveBeenCalled()
    expect(products.productsEnsure).not.toHaveBeenCalled()
  })
  it('对话卡:在跑、装过旧的 → 更新到我的 Forsion', async () => {
    const st = status({ installed: OLDER })
    expect(await card(st, liveOf(st, OLDER))).toMatchSnapshot()
  })
  it('对话卡:在跑、一个视图也没注册 → 警告那一行照旧', async () => {
    const st = status({ views: [] })
    expect(await card(st, liveOf(st, NONE))).toMatchSnapshot()
    expect(host.textContent).toContain('一个视图也没注册')
  })
  it('对话卡:在跑、装的就是这一份 → 已安装', async () => {
    const st = status({ installed: SAME })
    expect(await card(st, liveOf(st, SAME))).toMatchSnapshot()
  })
  it('对话卡:停了(历史卡) → 重新启动', async () => {
    const st = status()
    expect(await card(st, liveOf(null), NONE)).toMatchSnapshot()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
  it('对话卡:setup 抛错', async () => {
    const st = status({ state: 'failed', views: [], setupError: 'TypeError: boom' })
    expect(await card(st, liveOf(st, NONE))).toMatchSnapshot()
  })
  it('右栏卡:在跑、有视图 → 安装那一行', async () => {
    expect(await rail(liveOf(status()))).toMatchSnapshot()
    expect(host.textContent).toContain('安装到我的 Forsion')
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
  it('右栏卡:在跑、0 个视图 → ⚠ 那一行照旧', async () => {
    expect(await rail(liveOf(status({ views: [] })))).toMatchSnapshot()
    expect(host.querySelector('.sbx-fact.warn')?.textContent).toContain('0 个视图')
  })
  it('右栏卡:装载失败', async () => {
    expect(await rail(liveOf(status({ state: 'failed', views: [], setupError: 'TypeError: boom' })))).toMatchSnapshot()
  })
  it('右栏卡:停了', async () => {
    expect(await rail(liveOf(null))).toMatchSnapshot()
  })
  it('顶条:没装 → 安装', async () => {
    expect(await chrome(NONE)).toMatchSnapshot()
    expect(host.querySelector('[data-testid="sandbox-chrome"]')?.textContent).toContain('安装')
  })
  it('顶条:装的就是这一份 → 已安装', async () => {
    expect(await chrome(SAME)).toMatchSnapshot()
  })
})

// ── 被测的是拓展(状态 addon 不为空)──
const FOUND = { base: 'sbx-base', found: true, folder: 'market-0f0e', version: '1.2.0', hostSwitch: true }
const addonSt = (over: Partial<SandboxStatus> = {}) => status({ views: [], addon: FOUND, ...over })
const MISSING = () => addonSt({ state: 'failed', setupError: addonBaseMissingText('sbx-base'), addon: { ...FOUND, found: false, folder: '', version: '' } })
const text = () => host.textContent || ''
const btn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(label))

describe('对话卡:被测的是拓展', () => {
  it('拓展:不报「一个视图也没注册」,说叠在谁上面;不给安装;造物项目给「在 Forsion 中加载」,点了走 devLoad 那条路', async () => {
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    expect(text()).toContain('拓展，叠在 sbx-base 1.2.0 上')
    expect(text()).not.toContain('一个视图也没注册')
    expect(text()).not.toContain('安装到我的 Forsion')
    expect(text()).not.toContain('更新到我的 Forsion')
    expect(text()).not.toContain('插件拓展」，加载了也不会跑') // 开关开着不提
    expect(host.querySelector('[data-sandbox-addon="trust"]')?.textContent).toContain('真智库')
    expect(products.productsIsCreation).toHaveBeenCalledWith(DIR)
    await act(async () => btn('在 Forsion 中加载')!.click())
    await flush()
    expect(products.productsUpdate).toHaveBeenCalledWith('p1', { devLoad: true })
    expect(mocks.reload).toHaveBeenCalledWith('demo-plug')
    expect(text()).toContain('已在你的 Forsion 中加载这份开发副本')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })
  it('拓展装过一份进 plugins/(installed older):照样不给「更新」,也不报装没装', async () => {
    const st = addonSt({ installed: OLDER })
    await card(st, liveOf(st, OLDER))
    expect(text()).not.toMatch(/更新到我的 Forsion|旧的一份|安装到我的 Forsion/)
  })
  it('不是造物项目:不给按钮,写一行「要从造物项目里加载」;不取产物', async () => {
    hostOpts.creation = false
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(host.querySelector('[data-sandbox-addon="not-creation"]')?.textContent).toContain('要从造物项目里加载')
    expect(products.productsEnsure).not.toHaveBeenCalled()
  })
  it('已经加载过(造物的 devLoad 在):说已加载,不再摆按钮', async () => {
    hostOpts.devLoad = true
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    expect(text()).toContain('已在你的 Forsion 中加载这份开发副本')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })
  it('沙箱换成了别的插件(这张卡停了):不再说「已加载」,也不摆加载按钮', async () => {
    hostOpts.devLoad = true
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    expect(text()).toContain('已在你的 Forsion 中加载这份开发副本')
    await act(async () => pushLive!({ running: true, pluginId: 'other-plug', name: 'Other', version: '1.0.0', dir: '/w/projects/other-plug', status: status({ pluginId: 'other-plug', dir: '/w/projects/other-plug' }) }))
    await flush()
    expect(btn('重新启动')).toBeDefined()
    expect(text()).not.toContain('已在你的 Forsion 中加载')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })
  it('标志写上了、重载没成功:说只加载了一半,按钮留着当重试', async () => {
    mocks.reload.mockImplementation(async () => { throw new Error('setup threw') })
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    await act(async () => btn('在 Forsion 中加载')!.click())
    await flush()
    expect(host.querySelector('[data-sandbox-addon="error"]')?.textContent).toContain('setup threw')
    expect(btn('在 Forsion 中加载')).toBeDefined()
  })
  it('找不到原插件:只说一句人话「没找到原插件 <id>」,不摆子进程给模型的英文;不给安装', async () => {
    const st = MISSING()
    await card(st, liveOf(st, NONE))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toContain('没找到原插件 sbx-base')
    expect(text()).not.toContain('this add-on extends')
    expect(text()).not.toContain('拓展，叠在')
    expect(text()).not.toContain('安装到我的 Forsion')
  })
  it('用户那份没开「插件拓展」:多一行警告,说去哪打开、要重启', async () => {
    const st = addonSt({ addon: { ...FOUND, hostSwitch: false } })
    await card(st, liveOf(st, NONE))
    expect(host.querySelector('.sbx-fact.warn')?.textContent).toBe('你的 Forsion 没开「插件拓展」，加载了也不会跑。在「设置 › 插件 › 已安装插件」里打开，再重启 Forsion')
  })
  it('开关不知道(hostSwitch null):不乱报', async () => {
    const st = addonSt({ addon: { ...FOUND, hostSwitch: null } })
    await card(st, liveOf(st, NONE))
    expect(host.querySelector('.sbx-fact.warn')).toBeNull()
  })
  it('停了(历史卡):只给重新启动,说叠在谁上面,不问造物', async () => {
    const st = addonSt()
    await card(st, liveOf(null), NONE)
    expect(btn('重新启动')).toBeDefined()
    expect(text()).toContain('拓展，叠在 sbx-base 1.2.0 上')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
})

describe('右栏卡:被测的是拓展', () => {
  it('拓展:「N 个视图」换成叠在谁上面(不是 ⚠);不给安装;造物给「在 Forsion 中加载」', async () => {
    await rail(liveOf(addonSt()))
    expect(text()).not.toContain('个视图')
    expect(host.querySelector('[data-sandbox-addon="base"]')?.textContent).toBe('叠在 sbx-base 1.2.0 上 · 控制台 0 错')
    expect(host.querySelector('.sbx-fact.warn')).toBeNull()
    expect(text()).not.toContain('安装到我的 Forsion')
    await act(async () => btn('在 Forsion 中加载')!.click())
    await flush()
    expect(products.productsUpdate).toHaveBeenCalledWith('p1', { devLoad: true })
    expect(host.querySelector('.sbx-rail-fact[data-sandbox-addon="loaded"]')?.textContent).toBe('已在你的 Forsion 中加载这份开发副本')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })
  it('不是造物项目:没有按钮,一行说明', async () => {
    hostOpts.creation = false
    await rail(liveOf(addonSt()))
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(host.querySelector('[data-sandbox-addon="not-creation"]')?.textContent).toContain('要从造物项目里加载')
  })
  it('找不到原插件:坏的那一行说人话,不摆英文', async () => {
    await rail(liveOf(MISSING()))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toBe('没找到原插件 sbx-base：你的 Forsion 里没装它，拓展没有东西可叠，不会启动')
    expect(text()).not.toContain('this add-on extends')
    expect(text()).not.toContain('安装到我的 Forsion')
  })
  it('用户那份没开「插件拓展」:多一行警告', async () => {
    await rail(liveOf(addonSt({ addon: { ...FOUND, hostSwitch: false } })))
    expect(host.querySelector('[data-sandbox-addon="switch"]')?.textContent).toBe('没开「插件拓展」：设置 › 插件 › 已安装插件，打开后重启')
    // 右栏卡身有高度上限:拓展的动作排在开关提示前面,别被压到折线以下
    const order = [...host.querySelectorAll('[data-sandbox-addon]')].map((n) => n.getAttribute('data-sandbox-addon'))
    expect(order.slice(0, 2)).toEqual(['base', 'trust'])
    expect(order.indexOf('switch')).toBeGreaterThan(order.indexOf('trust'))
  })
})

describe('顶条(沙箱窗口里):被测的是拓展', () => {
  /** 沙箱自己装载的那份清单:拓展写了 extends(原插件拷没拷进来、用户那份开关开没开,子进程都不知道,顶条一律只说怎么加载)。 */
  const asAddon = () => usePluginStore.setState({ plugins: [{ id: 'demo-plug', name: 'Demo plug', version: '1.0.0', extends: [{ id: 'sbx-base' }] }] as never })
  const bar = () => host.querySelector('[data-testid="sandbox-chrome"]')!
  it.each([true, false])('手机预览:有设备框 %s,说明和报告避开会再次偏移的 fixed 包含块', async (framed) => {
    mocks.mobile = true
    if (framed) host.className = 'sc-device'
    asAddon()
    stubChild(NONE)
    await act(async () => root.render(React.createElement(SandboxChrome)))
    const how = bar().querySelector<HTMLButtonElement>('[data-sandbox-addon="how"]')!
    // happy-dom 不排版。模拟居中的手机框，按钮右下角相对框为 (372, 28)。
    let left = 300
    host.getBoundingClientRect = () => new DOMRect(left, 40, 390, 640)
    host.getClientRects = () => [host.getBoundingClientRect()] as unknown as DOMRectList
    how.getBoundingClientRect = () => new DOMRect(left + 282, 44, 90, 24)
    await act(async () => how.click())
    const receipt = document.querySelector<HTMLElement>('[data-testid="sandbox-install-receipt"]')!
    expect(receipt.parentElement).toBe(host)
    expect(receipt.style.top).toBe(framed ? '34px' : '74px')
    if (framed) {
      Object.defineProperty(receipt, 'offsetWidth', { value: 320 })
      left = 220
      await act(async () => { window.dispatchEvent(new Event('resize')) })
      expect(receipt.style.left).toBe('52px')
    }
    expect(receipt.textContent).toContain('在 Forsion 中加载')
    await act(async () => receipt.querySelector('button')!.click())
    expect(receipt.isConnected).toBe(false)
    const report = bar().querySelector<HTMLButtonElement>('[aria-label="报告问题"]')!
    report.getBoundingClientRect = () => new DOMRect(left + 250, 44, 24, 24)
    let initialLeft = ''
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(function (this: HTMLTextAreaElement) {
      initialLeft = this.parentElement!.style.left
    })
    try { await act(async () => report.click()) } finally { focus.mockRestore() }
    // 自动聚焦时不可先落在设备框外，否则整个预览会横滚，按钮也跟着移出框。
    expect(initialLeft).toBe(framed ? '0px' : '574px')
    expect(document.querySelector('.sbx-pop textarea')?.parentElement?.parentElement).toBe(host)
  })
  for (const [name, installed] of [['没装', NONE], ['装过旧的(older)', OLDER], ['装的就是这一份(same)', SAME]] as const) {
    it(`拓展 · ${name}:不给「安装 / 更新 / 已安装」,换成「怎么加载」;点开说去造物里「在 Forsion 中加载」`, async () => {
      asAddon()
      await chrome(installed)
      expect(bar().textContent).not.toMatch(/安装|更新/)
      expect(bar().querySelector('[title="安装到我的 Forsion"]')).toBeNull()
      const how = bar().querySelector<HTMLButtonElement>('[data-sandbox-addon="how"]')!
      expect(how.textContent).toBe('怎么加载')
      await act(async () => how.click())
      await flush()
      await act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(SandboxChrome), mocks.accessory as React.ReactNode)))
      expect(document.body.textContent).toContain('它叠在 sbx-base 上')
      expect(document.body.textContent).toContain('在 Forsion 中加载')
      expect((window as unknown as { tangu: { sandbox: { action: ReturnType<typeof vi.fn> } } }).tangu.sandbox.action).not.toHaveBeenCalled()
    })
  }
  it('普通插件(清单没写 extends)照旧给「安装」(负对照的快照见上)', async () => {
    usePluginStore.setState({ plugins: [{ id: 'demo-plug', name: 'Demo plug', version: '1.0.0' }] as never })
    await chrome(NONE)
    expect(bar().querySelector('[data-sandbox-addon]')).toBeNull()
    expect(bar().textContent).toContain('安装')
  })
})

describe('评审返修(Codex 12-06)', () => {
  /** 右栏卡的实时状态是父组件传进来的 props:换沙箱 = 带新的 live 重渲染。 */
  const railLive = (live: PluginSandboxState) => act(async () => root.render(React.createElement(SandboxRailCard, { live, sessionId: 's1', open: true, onToggle: () => {} })))
  it('右栏卡从一个加载失败的拓展换成普通插件:拓展的报错、那几行一概不跟过去', async () => {
    mocks.reload.mockImplementation(async () => { throw new Error('setup threw') })
    await rail(liveOf(addonSt()))
    await act(async () => btn('在 Forsion 中加载')!.click())
    await flush()
    expect(host.querySelector('[data-sandbox-addon="error"]')).not.toBeNull()
    await railLive(liveOf(status()))
    await flush()
    expect(text()).not.toMatch(/没加载上|加载了一半|叠在|造物项目/)
    expect(text()).toContain('安装到我的 Forsion')
  })
  it('从造物里的拓展换成另一个拓展:新的那个问清是不是造物之前,不摆「在 Forsion 中加载」', async () => {
    let answerB: (v: boolean) => void = () => {}
    hostOpts.creationOf = (dir) => (dir === DIR ? Promise.resolve(true) : new Promise<boolean>((r) => { answerB = r }))
    await rail(liveOf(addonSt()))
    expect(btn('在 Forsion 中加载')).toBeDefined()
    await railLive(liveOf(addonSt({ pluginId: 'other-badge', dir: '/w/loose/other-badge' })))
    await flush()
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    await act(async () => answerB(false))
    await flush()
    expect(host.querySelector('[data-sandbox-addon="not-creation"]')).not.toBeNull()
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })
  it('加载做到一半(还在重载)时造物面板那边卸载了:做完以那时的授权为准,不把「已加载」盖回去', async () => {
    let finish: () => void = () => {}
    mocks.reload.mockImplementation(() => new Promise<void>((r) => { finish = r }))
    const st = addonSt()
    await card(st, liveOf(st, NONE))
    await act(async () => { void btn('在 Forsion 中加载')!.click() })
    await flush()
    devLoadNow = false // 造物面板点了卸载
    await act(async () => pushDev!({ pluginIds: ['demo-plug'] }))
    await flush()
    await act(async () => finish())
    await flush()
    expect(text()).not.toContain('已在你的 Forsion 中加载')
    expect(btn('在 Forsion 中加载')).toBeDefined()
  })
  it('没加载上的话跟着界面语言走(存的是词条键 + 原文)', async () => {
    mocks.reload.mockImplementation(async () => { throw new Error('setup threw') })
    const st = addonSt()
    stubHost(liveOf(st, NONE))
    await act(async () => root.render(React.createElement(LocaleProvider, null, React.createElement(PluginSandboxCard, { event: ev(st) as never }))))
    await flush()
    await act(async () => btn('在 Forsion 中加载')!.click())
    await flush()
    expect(host.querySelector('[data-sandbox-addon="error"]')?.textContent).toContain('重载没成功')
    try {
      await act(async () => setLocaleGlobal('en'))
      await flush()
      expect(host.querySelector('[data-sandbox-addon="error"]')?.textContent).toContain('the reload did not finish')
    } finally { await act(async () => setLocaleGlobal('zh')) }
  })
  it('右栏卡:拓展自己的 setup 抛错(原插件在)→ 报错照旧,也说叠在谁上面', async () => {
    await rail(liveOf(addonSt({ state: 'failed', setupError: 'TypeError: boom' })))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toBe('TypeError: boom')
    expect(host.querySelector('[data-sandbox-addon="base"]')?.textContent).toContain('叠在 sbx-base 1.2.0 上')
    expect(text()).not.toContain('安装到我的 Forsion')
  })
  it('顶条:插件仓里还没有它(刚启动 / 热重载那一下),按沙箱的启动开关判 —— 开着 = 拓展,不露「安装」', async () => {
    setAddonsEnabledForTest(true)
    await chrome(NONE)
    const bar = host.querySelector('[data-testid="sandbox-chrome"]')!
    expect(bar.textContent).not.toMatch(/安装|更新/)
    const how = bar.querySelector<HTMLButtonElement>('[data-sandbox-addon="how"]')!
    await act(async () => how.click())
    await flush()
    await act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(SandboxChrome), mocks.accessory as React.ReactNode)))
    expect(document.body.textContent).toContain('装进插件文件夹的拓展不算本机做的')
    expect(document.body.textContent).not.toContain('它叠在') // 原插件名还不知道,不硬拼
  })
  it('顶条:插件仓里有它、清单没写 extends → 照清单当普通插件(启动开关开着也一样)', async () => {
    setAddonsEnabledForTest(true)
    usePluginStore.setState({ plugins: [{ id: 'demo-plug', name: 'Demo plug', version: '1.0.0' }] as never })
    await chrome(NONE)
    expect(host.querySelector('[data-testid="sandbox-chrome"]')!.textContent).toContain('安装')
  })
})

// ── 编码工作室 Sandbox 面板「隔离沙箱」那一档(12-06 第二轮)──
const { SandboxPanel } = await import('../views/coding/SandboxPanel')
const { useCodeStudio } = await import('../stores/codeStudioStore')
const studioChanged = vi.fn()
const prod = (over: Record<string, unknown> = {}) => ({ id: 'p1', kind: 'plugin', name: 'Demo plug', root: DIR, entry: null, createdAt: 1, updatedAt: 2, published: false, pluginId: 'demo-plug', devLoad: false, ...over })
async function studio(live: PluginSandboxState, installedOf: SandboxInstalled | null = NONE): Promise<string> {
  stubHost(live, installedOf)
  useCodeStudio.setState({ activeProject: DIR })
  studioChanged.mockReset()
  await act(async () => root.render(React.createElement(SandboxPanel, { root: DIR, product: prod() as never, onPrompt: () => {}, onProductChanged: studioChanged })))
  await flush()
  return host.innerHTML
}

describe('负对照:编码工作室隔离沙箱那一档,普通插件和改动前逐字相同', () => {
  it('隔离档:在跑、没装 → 安装到我的 Forsion', async () => {
    const st = status()
    expect(await studio(liveOf(st, NONE))).toMatchSnapshot()
    expect(host.querySelector('[data-action="sandbox-iso-install"]')).not.toBeNull()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
  it('隔离档:在跑、装了旧版 → 更新', async () => {
    const st = status()
    expect(await studio(liveOf(st, OLDER))).toMatchSnapshot()
  })
  it('隔离档:在跑、装了同一版 → 打开我的 Forsion 里的', async () => {
    const st = status()
    expect(await studio(liveOf(st, SAME))).toMatchSnapshot()
  })
  it('隔离档:没在跑 → 启动', async () => {
    expect(await studio(liveOf(null))).toMatchSnapshot()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
})

describe('找不到原插件时不给「在 Forsion 中加载」(12-06 第二轮)', () => {
  it('对话卡:造物项目里的拓展找不到原插件 → 只有「没找到原插件」那一行,不给加载按钮、不摆加载说明,也不去问造物', async () => {
    const st = MISSING()
    await card(st, liveOf(st, NONE))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toContain('没找到原插件 sbx-base')
    expect(host.querySelector('[data-action="sandbox-addon-load"]')).toBeNull()
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(host.querySelector('[data-sandbox-addon="trust"]')).toBeNull()
    expect(host.querySelector('[data-sandbox-addon="not-creation"]')).toBeNull()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
  it('对话卡:不在造物里的拓展找不到原插件 → 也不说「要从造物项目里加载」', async () => {
    hostOpts.creation = false
    const st = MISSING()
    await card(st, liveOf(st, NONE))
    expect(host.querySelector('[data-sandbox-addon="not-creation"]')).toBeNull()
    expect(text()).not.toContain('要从造物项目里加载')
  })
  it('右栏卡:造物项目里的拓展找不到原插件 → 不给加载按钮,也不去问造物', async () => {
    await rail(liveOf(MISSING()))
    expect(host.querySelector('[data-action="sandbox-addon-load"]')).toBeNull()
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(host.querySelector('[data-sandbox-addon="trust"]')).toBeNull()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
})

describe('编码工作室隔离沙箱那一档:被测的是拓展', () => {
  it('拓展:说叠在谁上面,不报「没有注册任何视图」;不给安装 / 更新 / 打开我的 Forsion 里的;给「在 Forsion 中加载」和加载说明', async () => {
    const st = addonSt()
    await studio(liveOf(st, OLDER))
    expect(host.querySelector('[data-sandbox-addon="base"]')?.textContent).toBe('拓展，叠在 sbx-base 1.2.0 上')
    expect(text()).not.toContain('没有注册任何视图')
    for (const a of ['sandbox-iso-install', 'sandbox-iso-open-mine', 'sandbox-iso-plugin-settings']) expect(host.querySelector(`[data-action="${a}"]`)).toBeNull()
    expect(text()).not.toContain('安装到我的 Forsion')
    expect(text()).not.toContain('更新到我的 Forsion')
    expect(host.querySelector('[data-sandbox-installed]')).toBeNull()
    expect(host.querySelector('[data-sandbox-trust]')?.textContent).toContain('跑在你的真智库上')
    expect(host.querySelector('[data-action="sandbox-iso-addon-load"]')?.textContent).toBe('在 Forsion 中加载')
  })
  it('点「在 Forsion 中加载」:走 devLoad 那条路(先写授权、再重载开发副本),再让工作室重读作品;之后说已加载、不再给按钮', async () => {
    await studio(liveOf(addonSt()))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="sandbox-iso-addon-load"]')!.click())
    await flush()
    expect(products.productsUpdate).toHaveBeenCalledWith('p1', { devLoad: true })
    expect(mocks.reload).toHaveBeenCalledWith('demo-plug')
    expect(studioChanged).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-sandbox-addon="loaded"]')?.textContent).toBe('已在你的 Forsion 中加载这份开发副本')
    expect(host.querySelector('[data-action="sandbox-iso-addon-load"]')).toBeNull()
    expect(host.querySelector('[data-sandbox-trust]')).toBeNull()
  })
  it('加载做完时用户已经切到别的项目:不让工作室重读(和「我的 Forsion」那一档同一条规矩)', async () => {
    await studio(liveOf(addonSt()))
    useCodeStudio.setState({ activeProject: '/w/projects/other' })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="sandbox-iso-addon-load"]')!.click())
    await flush()
    expect(products.productsUpdate).toHaveBeenCalledWith('p1', { devLoad: true })
    expect(studioChanged).not.toHaveBeenCalled()
  })
  it('找不到原插件:坏的那一行说人话;不给加载按钮、不摆加载说明,也不去问造物', async () => {
    await studio(liveOf(MISSING()))
    expect(host.querySelector('[data-sandbox-addon="no-base"]')?.textContent).toBe('没找到原插件 sbx-base：你的 Forsion 里没装它，拓展没有东西可叠，不会启动')
    expect(host.querySelector('[data-action="sandbox-iso-addon-load"]')).toBeNull()
    expect(host.querySelector('[data-action="sandbox-iso-install"]')).toBeNull()
    expect(host.querySelector('[data-sandbox-trust]')).toBeNull()
    expect(products.productsIsCreation).not.toHaveBeenCalled()
  })
  it('用户那份没开「插件拓展」:多一行,说去哪打开、要重启', async () => {
    await studio(liveOf(addonSt({ addon: { ...FOUND, hostSwitch: false } })))
    expect(host.querySelector('[data-sandbox-addon="switch"]')?.textContent).toBe('你的 Forsion 没开「插件拓展」，加载了也不会跑。在「设置 › 插件 › 已安装插件」里打开，再重启 Forsion')
  })
  it('拓展自己注册了视图:照旧列出来', async () => {
    await studio(liveOf(addonSt({ views: ['extra'] })))
    expect(host.querySelector('[data-sandbox-views]')?.textContent).toContain('extra')
  })
})

// ── 适配拓展:叠在两个原插件上(插件拓展第 2 期第 5 步,12-09;状态多一个 addons)──
const { addonFacts, isAddonBaseMissingError, statusAddons } = await import('./sandboxInstall')
describe('适配拓展(状态 addons 两项)', () => {
  const SECOND = { base: 'pair-base', found: true, folder: 'pair-base', version: '2.0.0', hostSwitch: true }
  const pairSt = (over: Partial<SandboxStatus> = {}) => status({ views: [], addon: FOUND, addons: [FOUND, SECOND], ...over })
  const GONE = { ...SECOND, found: false, folder: '', version: '' }
  const HALF = () => pairSt({ state: 'failed', setupError: addonBaseMissingText('pair-base'), addons: [FOUND, GONE] })
  const tt = (k: string, v?: Record<string, string | number>) => `${k}${v ? JSON.stringify(v) : ''}`

  it('statusAddons / addonFacts / isAddonBaseMissingError:单原插件(给单个、或老状态只有 addon)和以前同样几行;列表逐个原插件一行,开关警告只一次', () => {
    expect(statusAddons(null)).toEqual([])
    expect(statusAddons(status())).toEqual([])
    expect(statusAddons(addonSt())).toEqual([FOUND]) // 老状态:没有 addons → 回落 addon
    expect(statusAddons(pairSt())).toEqual([FOUND, SECOND])
    const off = { ...FOUND, hostSwitch: false }
    expect(addonFacts(off, tt)).toEqual([{ kind: 'ok', text: 'sandbox.addon.on{"base":"sbx-base","version":" 1.2.0"}' }, { kind: 'warn', text: 'sandbox.addon.switchOff' }])
    expect(addonFacts([off], tt)).toEqual(addonFacts(off, tt))
    expect(addonFacts([off, { ...GONE, hostSwitch: false }], tt)).toEqual([
      { kind: 'ok', text: 'sandbox.addon.on{"base":"sbx-base","version":" 1.2.0"}' },
      { kind: 'bad', text: 'sandbox.addon.noBase{"base":"pair-base"}' },
      { kind: 'warn', text: 'sandbox.addon.switchOff' },
    ])
    expect(isAddonBaseMissingError(MISSING())).toBe(true)
    expect(isAddonBaseMissingError(HALF())).toBe(true)
    expect(isAddonBaseMissingError(pairSt({ setupError: 'TypeError: boom', addons: [FOUND, GONE] }))).toBe(false)
    expect(isAddonBaseMissingError(addonSt({ setupError: addonBaseMissingText('sbx-base') }))).toBe(false) // 原插件在:那句不是它
  })

  it('对话卡:逐个原插件一行;缺第二个 → 只说人话「没找到原插件 pair-base」,不摆英文,不给「在 Forsion 中加载」', async () => {
    const st = pairSt()
    await card(st, liveOf(st, NONE))
    expect(text()).toContain('拓展，叠在 sbx-base 1.2.0 上')
    expect(text()).toContain('拓展，叠在 pair-base 2.0.0 上')
    expect(btn('在 Forsion 中加载')).toBeDefined()
    await act(async () => root.unmount()); root = createRoot(host)
    const half = HALF()
    await card(half, liveOf(half, NONE))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toContain('没找到原插件 pair-base')
    expect(text()).not.toContain('this add-on extends')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
    expect(host.querySelector('[data-sandbox-addon="trust"]')).toBeNull()
  })

  it('右栏卡:都在 → 一行说叠在两个上面;缺第二个 → 坏行点名它,不摆英文、不给加载', async () => {
    await rail(liveOf(pairSt()))
    expect(host.querySelector('[data-sandbox-addon="base"]')?.textContent).toBe('叠在 sbx-base 1.2.0、pair-base 2.0.0 上 · 控制台 0 错')
    expect(btn('在 Forsion 中加载')).toBeDefined()
    await act(async () => root.unmount()); root = createRoot(host)
    await rail(liveOf(HALF()))
    expect(host.querySelector('.sbx-fact.bad')?.textContent).toBe('没找到原插件 pair-base：你的 Forsion 里没装它，拓展没有东西可叠，不会启动')
    expect(text()).not.toContain('this add-on extends')
    expect(btn('在 Forsion 中加载')).toBeUndefined()
  })

  it('编码工作室隔离档:逐个原插件一行(React key 不撞);缺一个 → 不给加载', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await studio(liveOf(pairSt()))
      expect([...host.querySelectorAll('[data-sandbox-addon="base"]')].map((n) => n.textContent)).toEqual(['拓展，叠在 sbx-base 1.2.0 上', '拓展，叠在 pair-base 2.0.0 上'])
      expect(err.mock.calls.some((c) => /same key/.test(String(c[0])))).toBe(false)
      await act(async () => root.unmount()); root = createRoot(host)
      await studio(liveOf(HALF()))
      expect(host.querySelector('[data-sandbox-addon="no-base"]')?.textContent).toContain('没找到原插件 pair-base')
      expect(host.querySelector('[data-action="sandbox-iso-addon-load"]')).toBeNull()
    } finally { err.mockRestore() }
  })

  it('顶条「怎么加载」:两个包名用界面语言的列表分隔连起来(中文「、」,英文「, 」)', async () => {
    usePluginStore.setState({ plugins: [{ id: 'demo-plug', name: 'Demo plug', version: '1.0.0', extends: [{ id: 'sbx-base' }, { id: 'pair-base' }] }] as never })
    const open = async (wrap: (n: React.ReactNode) => React.ReactNode): Promise<string> => {
      stubChild(NONE); mocks.accessory = null
      await act(async () => root.render(wrap(React.createElement(SandboxChrome))))
      await flush()
      await act(async () => root.render(wrap(React.createElement(React.Fragment, null, React.createElement(SandboxChrome), mocks.accessory as React.ReactNode))))
      await flush()
      await act(async () => host.querySelector<HTMLButtonElement>('[data-sandbox-addon="how"]')!.click())
      await flush()
      await act(async () => root.render(wrap(React.createElement(React.Fragment, null, React.createElement(SandboxChrome), mocks.accessory as React.ReactNode))))
      return document.body.textContent || ''
    }
    expect(await open((n) => n)).toContain('它叠在 sbx-base、pair-base 上。')
    await act(async () => root.unmount()); root = createRoot(host)
    setLocaleGlobal('en')
    try {
      expect(await open((n) => React.createElement(LocaleProvider, null, n))).toContain('It sits on top of sbx-base, pair-base. ')
    } finally { await act(async () => setLocaleGlobal('zh')) }
  })
})

describe('拓展带工具 / 技能(插件拓展第 5 期第 5 步,12-18):状态的 addonInstall 决定给不给「安装到我的 Forsion」', () => {
  it('addonInstall = true:对话卡给「安装到我的 Forsion」和那行说明,加载按钮照旧在;点安装走主进程 install', async () => {
    const st = addonSt({ addonInstall: true })
    await card(st, liveOf(st, NONE))
    expect(btn('安装到我的 Forsion')).toBeDefined()
    expect(host.querySelector('[data-sandbox-addon="engine"]')).not.toBeNull()
    expect(btn('在 Forsion 中加载')).toBeDefined()
    await act(async () => btn('安装到我的 Forsion')!.click())
    await flush()
    expect((window as unknown as { tangu: { pluginSandbox: { install: ReturnType<typeof vi.fn> } } }).tangu.pluginSandbox.install).toHaveBeenCalledTimes(1)
  })
  it('addonInstall = true、装过旧的:给「更新到我的 Forsion」', async () => {
    const st = addonSt({ addonInstall: true, installed: OLDER })
    await card(st, liveOf(st, OLDER))
    expect(text()).toContain('更新到我的 Forsion')
  })
  it('负对照 addonInstall = false(开关关着 / 不带工具技能):对话卡、右栏卡都不给安装,也没有那行说明', async () => {
    const st = addonSt({ addonInstall: false })
    await card(st, liveOf(st, NONE))
    expect(text()).not.toMatch(/安装到我的 Forsion|更新到我的 Forsion/)
    expect(host.querySelector('[data-sandbox-addon="engine"]')).toBeNull()
    await rail(liveOf(st, NONE))
    expect(text()).not.toMatch(/安装到我的 Forsion|更新到我的 Forsion/)
    expect(host.querySelector('[data-sandbox-addon="engine"]')).toBeNull()
  })
  it('装上的代价那句(读数据口径):卡片说明、回执卡照抄的和正本 addonInstallCopy.ts 逐字一致', async () => {
    const { translate } = await import('../i18n')
    for (const l of ['zh', 'en'] as const) {
      setLocaleGlobal(l)
      expect(translate('sandbox.rcpt.addonCost')).toBe(ADDON_INSTALL_DATA_COST[l])
      expect(translate('sandbox.addon.engineHint').endsWith(ADDON_INSTALL_DATA_COST[l])).toBe(true)
    }
  })
  it('右栏卡 addonInstall = true:给安装那一行和说明', async () => {
    const st = addonSt({ addonInstall: true })
    await rail(liveOf(st, NONE))
    expect(text()).toContain('安装到我的 Forsion')
    expect(host.querySelector('[data-sandbox-addon="engine"]')).not.toBeNull()
  })
})
