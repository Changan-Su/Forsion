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
import { embedSandboxStatus, type SandboxInstalled, type SandboxStatus } from '../../../../tangu-agent/src/contracts/pluginSandbox'
import type { PluginSandboxState } from '../types'

const mocks = vi.hoisted(() => ({ accessory: null as unknown }))
vi.mock('@lcl/engine', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  UI_MODE: 'desktop',
  setEdgeAccessory: (node: unknown) => { mocks.accessory = node },
}))

const { PluginSandboxCard } = await import('../views/chat2/PluginSandboxCard')
const { SandboxRailCard } = await import('../views/chat2/SandboxRailCard')
const { SandboxChrome } = await import('./SandboxChrome')

const DIR = '/w/projects/demo-plug'
const status = (over: Partial<SandboxStatus> = {}): SandboxStatus => ({
  v: 1, state: 'running', pluginId: 'demo-plug', name: 'Demo plug', version: '1.0.0', dir: DIR,
  views: ['main'], spaces: [], hiddenSpaces: [], setupError: null, blocked: null, mountErrors: [], logs: [], warnCount: 0, errorCount: 0,
  loads: 1, windowVisible: false, vault: '/w/sandbox/demo-plug/vault', activeSpace: null, notices: [], dialog: null, filesArmed: null,
  installed: null, addon: null, ...over,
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

/** 用户那份 Forsion 的桥:沙箱控制面 + 造物(普通插件的卡片一次都不该问造物)。 */
function stubHost(live: PluginSandboxState, installedOf: SandboxInstalled | null = NONE): void {
  products = {
    productsIsCreation: vi.fn(async () => true),
    productsEnsure: vi.fn(async () => ({ id: 'p1', kind: 'plugin', pluginId: 'demo-plug', devLoad: false })),
    productsUpdate: vi.fn(async () => ({ id: 'p1', kind: 'plugin', pluginId: 'demo-plug', devLoad: true })),
  }
  ;(window as unknown as { tangu: unknown }).tangu = {
    pluginSandbox: {
      state: async () => live, onChanged: () => () => {}, installedOf: async () => installedOf, lastShot: async () => null,
      show: vi.fn(async () => true), stop: vi.fn(async () => {}), reset: vi.fn(async () => ({ ok: true })), install: vi.fn(async () => ({ ok: true })),
      exec: vi.fn(async () => ({ ok: true })), openInstalled: vi.fn(async () => {}), onReport: () => () => {},
    },
    ...products,
    onDevPluginsChanged: () => () => {},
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
  localStorage.setItem('forsion_sandbox_note_seen', '1') // 首次说明卡要量胶囊位置,happy-dom 量不出,先当看过
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals()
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
