// @vitest-environment happy-dom
/**
 * 设置 › 同步的间隔(2026-12-08):默认间隔可自定义、每个智库能单独设,被后台下限抬高时照实写实际值和原因。
 * 钉版本错位:新界面配老 Extend(get() 没有 cadenceV2)= 只画原来四档、只发旧形状、不出按库设;新版 Extend 才出下拉 / 自定义 / 按库菜单。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { BindingView, VaultSyncGet } from '../sync/v2/types'
import { durationText, everyText, legacyOfPreset, minutesText, presetValue, settingOfMinutes } from '../sync/v2/cadence'
import { SyncSettings } from './SyncSettings'

vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})

const ROOT = '/Users/test/Vaults/Work'
const binding = (over: Partial<BindingView> = {}): BindingView => ({
  id: 'b-1', generation: 1, root: ROOT, name: 'Work',
  target: { kind: 'penzor', vaultId: 'v-1', vaultName: 'Work', placement: 'own', prefix: 'Amadeus/' },
  scope: { mode: 'all' }, enabled: true, paused: false, state: 'active', role: 'primary',
  status: { phase: 'idle', lastSyncAt: null, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0 },
  lastRound: null, ...over,
} as BindingView)
const base = (over: Partial<VaultSyncGet> = {}): VaultSyncGet => ({
  version: 2, mode: 'full', cadence: { kind: 'interval', minutes: 5 }, device: { id: 'dev', name: 'Test device' },
  bindings: [binding()], localVaults: [{ root: ROOT, name: 'Work', bindingId: 'b-1' }], cloudVaults: [],
  serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0, ...over,
})
const v2 = (over: Partial<VaultSyncGet> = {}, cadence: BindingView['cadence'] = { setting: null, effective: { kind: 'interval', seconds: 300 } }): VaultSyncGet => base({
  cadenceV2: { default: { kind: 'interval', seconds: 300 }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 },
  bindings: [binding({ cadence })], ...over,
})

let data: VaultSyncGet
let failSet: string | null = null
let host: HTMLDivElement
let root: Root
const calls: Array<[string, unknown]> = []
const invoke = vi.fn(async (channel: string, arg?: unknown): Promise<unknown> => {
  calls.push([channel, arg])
  if (channel === 'vaultsync:get') return { ok: true, value: data }
  if (failSet && channel === 'vaultsync:setCadence') return { ok: false, error: failSet }
  if (channel === 'vaultsync:setCadence' || channel === 'vaultsync:setBindingCadence' || channel === 'vaultsync:run') return { ok: true }
  if (channel === 'vaultsync:recovery:list') return { ok: true, value: [] }
  if (channel === 'vaultsync:resolveName') return { ok: true, value: { candidates: [] } }
  throw new Error('Fixture channel not available')
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  calls.length = 0
  failSet = null
  invoke.mockClear()
  useVaultSyncRaw.setState({ v2: null, legacy: {} })
  setLocaleGlobal('zh')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.tangu = { cloudInvoke: invoke, getConfig: vi.fn().mockResolvedValue({}), onAuthChanged: () => () => {} } as unknown as Window['tangu']
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
  vi.unstubAllGlobals()
})

const render = () => act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(SyncSettings, { legacy: null }) })))
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const cadenceRow = () => host.querySelector('[data-setting-anchor="ssync-cadence-row"]')
const select = () => cadenceRow()?.querySelector('select') ?? null
const chip = () => host.querySelector<HTMLButtonElement>('[data-ssync-cadence="b-1"]')
const pickSelect = async (value: string) => {
  const el = select()!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    setter.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}
const sent = (channel: string) => calls.filter(([c]) => c === channel).map(([, a]) => a)
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
const typeInto = async (el: HTMLInputElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('新界面配老 Extend(没有 cadenceV2)', () => {
  it('只画原来四档分段、发旧形状;没有自定义,也没有按库的间隔菜单', async () => {
    data = base()
    await render(); await settle()
    const seg = cadenceRow()?.querySelector('[role="radiogroup"]')
    expect([...seg!.querySelectorAll('button')].map((b) => b.textContent)).toEqual([translate('ssync.cadence.5'), translate('ssync.cadence.10'), translate('ssync.cadence.30'), translate('ssync.cadence.manual')])
    expect(select()).toBeNull()
    expect(host.textContent).not.toContain(translate('ssync.cadence.custom'))
    expect(chip()).toBeNull()
    await click([...seg!.querySelectorAll('button')].find((b) => b.textContent === translate('ssync.cadence.10')))
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'interval', minutes: 10 }])
    expect(sent('vaultsync:setBindingCadence')).toEqual([])
  })
})

describe('新版 Extend(有 cadenceV2)', () => {
  it('默认间隔是下拉:三档 + 只手动 + 自定义;选一档发秒数', async () => {
    data = v2()
    await render(); await settle()
    expect([...select()!.options].map((o) => o.value)).toEqual(['300', '600', '1800', 'manual', 'custom'])
    expect(select()!.value).toBe('300')
    await pickSelect('600')
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'interval', seconds: 600 }])
  })
  it('选「自定义」出分钟输入,填 7 点保存 = 420 秒;填 0 不发', async () => {
    data = v2()
    await render(); await settle()
    await pickSelect('custom')
    const row = host.querySelector('[data-setting-anchor="ssync-cadence-custom"]')
    const input = row!.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('5')
    await typeInto(input, '0')
    await click(row!.querySelector('button'))
    expect(sent('vaultsync:setCadence')).toEqual([])
    await typeInto(input, '7')
    await click(row!.querySelector('button'))
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'interval', seconds: 420 }])
  })
  it('存着的默认值不是预设档(90 秒)= 下拉停在「自定义」,输入框给 1.5;原样点保存仍是 90 秒(Codex 评审 P2-9)', async () => {
    data = v2({ cadence: { kind: 'interval', minutes: 5 }, cadenceV2: { default: { kind: 'interval', seconds: 90 }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 } })
    await render(); await settle()
    expect(select()!.value).toBe('custom')
    const row = host.querySelector('[data-setting-anchor="ssync-cadence-custom"]')!
    expect((row.querySelector('input') as HTMLInputElement).value).toBe('1.5')
    await click(row.querySelector('button'))
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'interval', seconds: 90 }])
  })
  it('存着的是只手动,选「自定义」照样出分钟那一行(初值 5),填 2 保存 = 120 秒(Codex 评审 P2-8)', async () => {
    data = v2({ cadence: { kind: 'manual' }, cadenceV2: { default: { kind: 'manual' }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 } })
    await render(); await settle()
    expect(select()!.value).toBe('manual')
    await pickSelect('custom')
    const row = host.querySelector('[data-setting-anchor="ssync-cadence-custom"]')!
    const input = row.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('5')
    await typeInto(input, '2')
    await click(row.querySelector('button'))
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'interval', seconds: 120 }])
  })
  it('存失败(比如设备文件看不懂、cadence_unreadable):下拉退回存着的那档,不停在没存上的那档(Codex 复核)', async () => {
    data = v2()
    failSet = 'cadence_unreadable'
    await render(); await settle()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await pickSelect('manual')
    expect(sent('vaultsync:setCadence')).toEqual([{ kind: 'manual' }])
    expect(select()!.value).toBe('300')
  })
  it('跟默认的库,默认存的是 30 秒:自定义预填 0.5,原样保存 = 30 秒(Codex 复核)', async () => {
    data = v2({ cadenceV2: { default: { kind: 'interval', seconds: 30 }, penzorFloor: { seconds: 10, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 } },
      { setting: null, effective: { kind: 'interval', seconds: 30 } })
    await render(); await settle()
    await click(chip())
    await click(document.querySelector('[data-ssync-cadence-opt="custom"]'))
    const edit = host.querySelector('[data-ssync-cadence-edit="b-1"]')!
    expect((edit.querySelector('input') as HTMLInputElement).value).toBe('0.5')
    await click([...edit.querySelectorAll('button')].find((b) => b.textContent === translate('ssync.cadence.save')))
    expect(sent('vaultsync:setBindingCadence')).toEqual([{ bindingId: 'b-1', cadence: { kind: 'interval', seconds: 30 } }])
  })
  it('每个智库一行有间隔菜单:跟默认 / 三档 / 只手动 / 自定义;选「每 30 分钟」只发这个库的', async () => {
    data = v2()
    await render(); await settle()
    expect(chip()!.textContent).toContain('跟随默认（每 5 分钟）')
    await click(chip())
    const opts = [...document.querySelectorAll('[data-ssync-cadence-opt]')]
    expect(opts.map((o) => o.getAttribute('data-ssync-cadence-opt'))).toEqual(['follow', '300', '600', '1800', 'manual', 'custom'])
    expect(opts[0]!.getAttribute('aria-checked')).toBe('true')
    expect(opts[0]!.textContent).toContain('跟随默认（每 5 分钟）')
    await click(opts[3])
    expect(sent('vaultsync:setBindingCadence')).toEqual([{ bindingId: 'b-1', cadence: { kind: 'interval', seconds: 1800 } }])
    expect(sent('vaultsync:setCadence')).toEqual([])
  })
  it('按库:改回跟默认 = 发 null;自定义在行下填分钟', async () => {
    data = v2({}, { setting: { kind: 'interval', seconds: 1800 }, effective: { kind: 'interval', seconds: 1800 } })
    await render(); await settle()
    await click(chip())
    await click(document.querySelector('[data-ssync-cadence-opt="follow"]'))
    await click(chip())
    await click(document.querySelector('[data-ssync-cadence-opt="custom"]'))
    const edit = host.querySelector('[data-ssync-cadence-edit="b-1"]')!
    await typeInto(edit.querySelector('input')!, '2')
    await click([...edit.querySelectorAll('button')].find((b) => b.textContent === translate('ssync.cadence.save')))
    expect(sent('vaultsync:setBindingCadence')).toEqual([{ bindingId: 'b-1', cadence: null }, { bindingId: 'b-1', cadence: { kind: 'interval', seconds: 120 } }])
  })
  it('被后台下限抬高:按钮写存的值(每 1 分钟),行下写「实际每 5 分钟同步一次」和原因;菜单里勾的也是存的值', async () => {
    data = v2({ cadenceV2: { default: { kind: 'interval', seconds: 300 }, penzorFloor: { seconds: 300, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 } },
      { setting: { kind: 'interval', seconds: 60 }, effective: { kind: 'interval', seconds: 300 }, raisedBy: 'server_floor' })
    await render(); await settle()
    expect(chip()!.textContent).toContain('每 1 分钟')
    const note = host.querySelector('[data-ssync-cadence-raised="server_floor"]')
    expect(note!.textContent).toBe('实际每 5 分钟同步一次：蓬洲云规定两轮之间至少隔 5 分钟。')
    await click(chip())
    const custom = document.querySelector('[data-ssync-cadence-opt="custom"]')!
    expect(custom.getAttribute('aria-checked')).toBe('true')
    expect(custom.textContent).toContain('每 1 分钟') // 存的是 1 分钟,没被改写
  })
  it('网盘的库被 60 秒技术下限抬高:原因写网盘;英文界面没有中文', async () => {
    setLocaleGlobal('en')
    data = v2({ bindings: [binding({ target: { kind: 'remote', targetId: 't1', backend: 'webdav', label: 'NAS', dir: 'Work', direction: 'both', conditionalWrites: true },
      cadence: { setting: { kind: 'interval', seconds: 30 }, effective: { kind: 'interval', seconds: 60 }, raisedBy: 'technical_floor' } })] })
    await render(); await settle()
    const note = host.querySelector('[data-ssync-cadence-raised="technical_floor"]')
    expect(note!.textContent).toBe('Syncs every 1 min: drives and folders need at least 1 min between rounds.')
    expect(chip()!.textContent).toContain('Every 30 s')
    expect(cadenceRow()!.textContent).not.toMatch(/[一-鿿]/)
  })
})

describe('间隔文案与换算(sync/v2/cadence.ts)', () => {
  it('时长:整小时 / 整分钟 / 秒;预设档与自定义;分钟输入的值域', () => {
    setLocaleGlobal('zh')
    expect([30, 60, 90, 300, 3600, 5400].map((s) => durationText(s, translate))).toEqual(['30 秒', '1 分钟', '90 秒', '5 分钟', '1 小时', '90 分钟'])
    expect(everyText({ kind: 'manual' }, translate)).toBe(translate('ssync.cadence.manual'))
    expect(presetValue({ kind: 'interval', seconds: 600 })).toBe('600')
    expect(presetValue({ kind: 'interval', seconds: 420 })).toBe('custom')
    expect(settingOfMinutes('1440')).toEqual({ kind: 'interval', seconds: 86400 })
    expect(settingOfMinutes('1.5')).toEqual({ kind: 'interval', seconds: 90 })
    expect([settingOfMinutes('0'), settingOfMinutes('1441'), settingOfMinutes('0.5'), settingOfMinutes(''), settingOfMinutes('abc')]).toEqual([null, null, null, null, null])
    // 没改的值原样还:30 秒显示成 0.5(低于 1 分钟,自己填是不收的),原样保存仍是 30 秒
    expect(minutesText({ kind: 'interval', seconds: 30 })).toBe('0.5')
    expect(settingOfMinutes('0.5', { kind: 'interval', seconds: 30 })).toEqual({ kind: 'interval', seconds: 30 })
    expect(minutesText({ kind: 'interval', seconds: 100 })).toBe('1.67')
    expect(settingOfMinutes('1.67', { kind: 'interval', seconds: 100 })).toEqual({ kind: 'interval', seconds: 100 })
    expect(legacyOfPreset({ kind: 'interval', seconds: 600 })).toEqual({ kind: 'interval', minutes: 10 })
    expect(legacyOfPreset({ kind: 'interval', seconds: 420 })).toBeNull()
  })
})
