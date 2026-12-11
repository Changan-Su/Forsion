// @vitest-environment happy-dom
/**
 * 卡三 §9:设置 › 同步「我的资料」那一行(Extend get().kinds.human)。
 * 钉:没有 kinds 就不画;有就排在智库卡第一行;在等时开关灰着、写原因;开关 / 「打开同步」/ 间隔都按单元 id kind-human 发;
 * 在等时才读旧同步上一轮跳过的槽、只写「我的资料」那几个;只是文件在退避(errorScope 'files')不算出错;认不得的码写通用句、原码放悬停。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { BindingView, HumanKindView, VaultSyncGet } from '../sync/v2/types'
import { getSyncStatus, type SyncStatusResult } from '../services/backendService'
import { HumanRow, SyncSettings, humanReasonText, humanUnknownCode, humanWords } from './SyncSettings'

vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})
vi.mock('../services/backendService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/backendService')>()
  return { ...actual, getSyncStatus: vi.fn() }
})

const ROOT = '/Users/test/Vaults/Work'
const HUMAN_ROOT = '/Users/test/.tangu/human'
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0)
const binding = (over: Partial<BindingView> = {}): BindingView => ({
  id: 'b-1', generation: 1, root: ROOT, name: 'Work',
  target: { kind: 'penzor', vaultId: 'v-1', vaultName: 'Work', placement: 'own', prefix: 'Amadeus/' },
  scope: { mode: 'all' }, enabled: true, paused: false, state: 'active', role: 'primary',
  status: { phase: 'idle', lastSyncAt: null, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0 },
  lastRound: null, cadence: { setting: null, effective: { kind: 'interval', seconds: 300 } }, ...over,
} as BindingView)
const human = (over: Partial<HumanKindView> = {}, status: Partial<HumanKindView['status']> = {}): HumanKindView => ({
  id: 'kind-human', state: 'running', root: HUMAN_ROOT,
  status: { phase: 'idle', lastSyncAt: null, pendingChanges: 0, failures: 0, held: 0, ...status },
  lastRound: null, cadence: { setting: null, effective: { kind: 'interval', seconds: 60 } }, skippedOther: 0, renamedByOld: 0, ...over,
})
const snap = (h?: HumanKindView): VaultSyncGet => ({
  version: 2, mode: 'full', cadence: { kind: 'interval', minutes: 5 }, device: { id: 'dev', name: 'Test device' },
  cadenceV2: { default: { kind: 'interval', seconds: 300 }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 },
  bindings: [binding()], localVaults: [{ root: ROOT, name: 'Work', bindingId: 'b-1' }], cloudVaults: [],
  serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0,
  ...(h ? { kinds: { human: h } } : {}),
})
const legacyStatus = (unreadable?: unknown): SyncStatusResult => ({
  available: true, running: false, lastAt: NOW - 60_000,
  lastResult: { ok: true, memory: 'in-sync', logs: [], ...(unreadable === undefined ? {} : { unreadable: unreadable as string[] }) },
})

let data: VaultSyncGet
let host: HTMLDivElement
let root: Root
const calls: Array<[string, unknown]> = []
const invoke = vi.fn(async (channel: string, arg?: unknown): Promise<unknown> => {
  calls.push([channel, arg])
  if (channel === 'vaultsync:get') return { ok: true, value: data }
  if (channel === 'vaultsync:setEnabled' || channel === 'vaultsync:setBindingCadence' || channel === 'vaultsync:run') return { ok: true, value: {} }
  if (channel === 'vaultsync:recovery:list') return { ok: true, value: [] }
  if (channel === 'vaultsync:resolveName') return { ok: true, value: { candidates: [] } }
  throw new Error('Fixture channel not available')
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  calls.length = 0
  invoke.mockClear()
  vi.mocked(getSyncStatus).mockReset().mockResolvedValue(legacyStatus())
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

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const renderPage = async () => {
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(SyncSettings, { legacy: null }) })))
  await settle(); await settle()
}
const renderRow = async (h: HumanKindView, legacy: SyncStatusResult['lastResult']) => {
  await act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(HumanRow, { human: h, data: snap(h), legacy, busy: false, reload: async () => {} }),
  })))
  await settle()
}
const row = () => host.querySelector<HTMLElement>('[data-ssync-human]')
const sw = () => row()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
const sent = (channel: string) => calls.filter(([c]) => c === channel).map(([, a]) => a)
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }

describe('humanReasonText / humanWords', () => {
  it('在等:认得的原因写原因;认不得 / 没给写「暂时没在同步」(不把码塞进句子)', () => {
    expect(humanReasonText({ state: 'waiting', reason: 'legacy_active' }, translate)).toBe(translate('ssync.human.reason.legacy_active'))
    expect(humanReasonText({ state: 'waiting', reason: 'server_unreachable' }, translate)).toBe('没连上服务器，稍后再试')
    // 认不得 / 没给:不另起一行(状态那段已经写「暂时没在同步」),原码给悬停
    expect(humanReasonText({ state: 'waiting', reason: 'weird_code' }, translate)).toBeNull()
    expect(humanReasonText({ state: 'waiting' }, translate)).toBeNull()
    expect(humanUnknownCode({ state: 'waiting', reason: 'weird_code' })).toBe('weird_code')
    expect(humanUnknownCode({ state: 'waiting', reason: 'legacy_active' })).toBeNull()
  })
  it('暂停:认得的码写原因;认不得 / 没给写「已暂停」;在跑 / 关着没有原因', () => {
    expect(humanReasonText({ state: 'paused', paused: 'root-changed' }, translate)).toBe('我的资料文件夹被换掉了，已暂停')
    expect(humanReasonText({ state: 'paused', paused: 'mystery' }, translate)).toBeNull()
    expect(humanReasonText({ state: 'paused' }, translate)).toBeNull()
    expect(humanUnknownCode({ state: 'paused', paused: 'mystery' })).toBe('mystery')
    expect(humanUnknownCode({ state: 'paused', paused: 'root-changed' })).toBeNull()
    expect(humanReasonText({ state: 'running', reason: 'legacy_active' }, translate)).toBeNull()
    expect(humanReasonText({ state: 'off' }, translate)).toBeNull()
  })
  it('状态小段:暂停 / 在等 / 正在同步 / 已同步 / 等第一次同步', () => {
    expect(humanWords(human({ state: 'paused' }), NOW, translate)).toMatchObject({ text: '已暂停', tone: 'muted' })
    expect(humanWords(human({ state: 'waiting', reason: 'legacy_active' }), NOW, translate)).toMatchObject({ text: '暂时没在同步', tone: 'warning' })
    expect(humanWords(human({}, { phase: 'checking' }), NOW, translate)).toMatchObject({ text: '正在同步', tone: 'accent', short: { kind: 'ring', pct: null } })
    expect(humanWords(human({}, { phase: 'transferring', lastSyncAt: NOW - 60_000 }), NOW, translate)).toMatchObject({ text: '正在同步', tone: 'accent' })
    expect(humanWords(human({}, { lastSyncAt: NOW - 120_000 }), NOW, translate)).toMatchObject({ text: '已同步 · 2 分钟前', tone: 'muted', short: { kind: 'check' } })
    expect(humanWords(human(), NOW, translate)).toMatchObject({ text: '等第一次同步', tone: 'muted' })
  })
  it('出错:整路级(round)/ 老 Extend 不给 errorScope 算出错;只是文件在退避(files)不算', () => {
    expect(humanWords(human({}, { phase: 'error' }), NOW, translate)).toMatchObject({ text: '同步出错', tone: 'danger' })
    expect(humanWords(human({}, { error: 'boom', errorScope: 'round', lastSyncAt: NOW - 60_000 }), NOW, translate)).toMatchObject({ text: '同步出错', tone: 'danger' })
    expect(humanWords(human({}, { error: 'boom', lastSyncAt: NOW - 60_000 }), NOW, translate)).toMatchObject({ text: '同步出错' })
    const files = humanWords(human({}, { error: 'boom', errorScope: 'files', lastSyncAt: NOW - 60_000 }), NOW, translate)
    expect(files.text).not.toBe(translate('vsync.error'))
    expect(files).toMatchObject({ text: '已同步 · 1 分钟前', tone: 'muted' })
  })
})

describe('设置 › 同步的「我的资料」行', () => {
  it('get() 没有 kinds(Extend 还不认这个种类):不画这一行,也不读旧同步', async () => {
    data = snap()
    await renderPage()
    expect(host.querySelector('[data-setting-anchor="ssync-vaults"]')).not.toBeNull()
    expect(host.querySelector('.ssync-vault')).not.toBeNull()
    expect(row()).toBeNull()
    expect(host.querySelector('[data-setting-anchor="ssync-human"]')).toBeNull()
    expect(getSyncStatus).not.toHaveBeenCalled()
  })

  it('有 kinds:排在智库卡第一行,智库行在它后面', async () => {
    data = snap(human({}, { lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    const card = host.querySelector('[data-setting-anchor="ssync-vaults"]')!
    const rows = [...card.querySelectorAll('.ssync-vault')]
    expect(rows.length).toBe(2)
    expect(rows[0]!.hasAttribute('data-ssync-human')).toBe(true)
    expect(rows[1]!.hasAttribute('data-ssync-human')).toBe(false)
    expect(rows[0]!.closest('[data-setting-anchor="ssync-human"]')).not.toBeNull()
    expect(row()!.textContent).toContain('我的资料')
    expect(row()!.textContent).toContain('蓬洲云')
    expect(sw()!.getAttribute('aria-checked')).toBe('true')
    expect(sw()!.disabled).toBe(false)
  })

  it('在等(旧同步还管着):开关灰着,行下写原因', async () => {
    data = snap(human({ state: 'waiting', reason: 'legacy_active' }))
    await renderPage()
    expect(row()!.getAttribute('data-ssync-human')).toBe('waiting')
    expect(sw()!.disabled).toBe(true)
    const note = row()!.querySelector('[data-ssync-human-reason]')!
    expect(note.getAttribute('data-ssync-human-reason')).toBe('legacy_active')
    expect(note.textContent).toBe('跟着旧同步，稍后一起迁过来')
  })

  it('关着 + 问一句(原来只同步了一部分):「打开同步」按单元 id kind-human 发 setEnabled(true)', async () => {
    data = snap(human({ state: 'off', ask: 'partial' }))
    await renderPage()
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    expect(row()!.textContent).toContain('只留在这台，不同步')
    const ask = row()!.querySelector('[data-ssync-human-ask="partial"]')
    expect(ask?.textContent).toContain('原来只同步了一部分，要整份同步吗？')
    await click([...(ask?.querySelectorAll('button') ?? [])].find((b) => b.textContent === '打开同步'))
    expect(sent('vaultsync:setEnabled')).toEqual([{ bindingId: 'kind-human', enabled: true }])
  })

  it('间隔菜单:「默认」写它自己的 1 分钟;选「每 30 分钟」按 kind-human 发 setBindingCadence', async () => {
    data = snap(human({}, { lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    const chip = host.querySelector<HTMLButtonElement>('[data-ssync-cadence="kind-human"]')
    expect(chip!.textContent).toContain('默认（每 1 分钟）')
    await click(chip)
    const opts = [...document.querySelectorAll('[data-ssync-cadence-opt]')]
    expect(opts.map((o) => o.getAttribute('data-ssync-cadence-opt'))).toEqual(['follow', '300', '600', '1800', 'manual', 'custom'])
    expect(opts[0]!.textContent).toContain('默认（每 1 分钟）')
    await click(document.querySelector('[data-ssync-cadence-opt="1800"]'))
    expect(sent('vaultsync:setBindingCadence')).toEqual([{ bindingId: 'kind-human', cadence: { kind: 'interval', seconds: 1800 } }])
    expect(sent('vaultsync:setCadence')).toEqual([])
  })

  it('在等 + 旧同步上一轮跳过了 human/:行下写跳过了「我的资料」;agents/x/ 不算这一行的', async () => {
    vi.mocked(getSyncStatus).mockResolvedValue(legacyStatus(['agents/x/', 'human/']))
    data = snap(human({ state: 'waiting', reason: 'legacy_active' }))
    await renderPage()
    expect(getSyncStatus).toHaveBeenCalled()
    const note = row()!.querySelector('[data-ssync-human-unreadable]')
    expect(note?.textContent).toBe(translate('sync.unreadable.skipped', { what: '我的资料' }))
    expect(note!.textContent).not.toContain('Agent')
  })

  it('在等 + 旧同步只跳过了 Agent 的槽:不写跳过那句', async () => {
    vi.mocked(getSyncStatus).mockResolvedValue(legacyStatus(['agents/x/']))
    data = snap(human({ state: 'waiting', reason: 'legacy_active' }))
    await renderPage()
    expect(getSyncStatus).toHaveBeenCalled()
    expect(row()!.querySelector('[data-ssync-human-unreadable]')).toBeNull()
  })

  it('在跑:不去读旧同步,也没有跳过那句', async () => {
    vi.mocked(getSyncStatus).mockResolvedValue(legacyStatus(['human/']))
    data = snap(human({}, { lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    expect(getSyncStatus).not.toHaveBeenCalled()
    expect(row()!.querySelector('[data-ssync-human-unreadable]')).toBeNull()
  })

  it('在跑时即便手里还有旧同步的结果(刚从在等切过来),这一行也不写跳过那句', async () => {
    await renderRow(human({}, { lastSyncAt: Date.now() - 60_000 }), { ok: true, memory: 'in-sync', logs: [], unreadable: ['human/'] })
    expect(row()).not.toBeNull()
    expect(row()!.querySelector('[data-ssync-human-unreadable]')).toBeNull()
  })

  it('errorScope files(只是有文件在退避):没有出错那句,状态也不写「同步出错」;round 才写', async () => {
    data = snap(human({}, { error: 'remote_timeout', errorScope: 'files', failures: 2, lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    expect(row()!.querySelector('[data-ssync-human-error]')).toBeNull()
    expect(row()!.querySelector('.ssync-vault-status')!.textContent).not.toContain('同步出错')
    await act(async () => root.unmount())
    root = createRoot(host)
    data = snap(human({}, { error: 'remote_timeout', errorScope: 'round', lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    expect(row()!.querySelector('[data-ssync-human-error]')).not.toBeNull()
  })

  it('认不得的原因码:状态写通用句,原码放在它的悬停提示里,不另起一行重复', async () => {
    data = snap(human({ state: 'waiting', reason: 'weird_code' }))
    await renderPage()
    expect(row()!.querySelector('[data-ssync-human-reason]')).toBeNull()
    const chip = row()!.querySelector('.ssync-vault-status')!
    expect(chip.textContent).toBe(translate('ssync.human.notSyncing'))
    expect(chip.textContent).not.toContain('weird_code')
    expect(chip.getAttribute('title')).toBe('weird_code')
  })

  it('认不得的暂停码:写「已暂停」,原码放在悬停提示里', async () => {
    data = snap(human({ state: 'paused', paused: 'mystery' }))
    await renderPage()
    expect(row()!.querySelector('[data-ssync-human-reason]')).toBeNull()
    const chip = row()!.querySelector('.ssync-vault-status')!
    expect(chip.textContent).toBe(translate('vsync.paused'))
    expect(chip.getAttribute('title')).toBe('mystery')
  })
})

describe('Codex 评审返修(12-11)', () => {
  it('phase error 但 errorScope 是 files(只是有文件在退避):不画成整库出错', () => {
    const w = humanWords(human({}, { phase: 'error', error: 'RATE_LIMITED', errorScope: 'files', lastSyncAt: Date.now() - 60_000 }), Date.now(), translate)
    expect(w.text).not.toBe(translate('vsync.error'))
    expect(humanWords(human({}, { phase: 'error', errorScope: 'round' }), Date.now(), translate).text).toBe(translate('vsync.error'))
  })
  it('状态推送里的 kinds.human 优先于 get() 那份:同步完一轮不用等下一次 get();get() 没带 kinds 就不画', async () => {
    data = snap(human({}, { lastSyncAt: null }))
    useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], kinds: { human: human({}, { lastSyncAt: Date.now() - 60_000 }) } } as never })
    await renderPage()
    expect(row()!.querySelector('.ssync-vault-status')!.textContent).toContain('已同步')
    await act(async () => root.unmount()); root = createRoot(host)
    data = snap()
    await renderPage()
    expect(row()).toBeNull()
  })
  it('写了一半的自定义间隔,行转进「在等」就收起、不再能存', async () => {
    data = snap(human({}, { lastSyncAt: Date.now() - 60_000 }))
    await renderPage()
    await click(host.querySelector('[data-ssync-cadence="kind-human"]'))
    await click(document.querySelector('[data-ssync-cadence-opt="custom"]'))
    expect(host.querySelector('[data-ssync-cadence-edit="kind-human"]')).toBeTruthy()
    useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], kinds: { human: human({ state: 'waiting', reason: 'root_missing' }) } } as never })
    await settle()
    expect(host.querySelector('[data-ssync-cadence-edit="kind-human"]')).toBeNull()
    expect(sent('vaultsync:setBindingCadence')).toEqual([])
  })
})
