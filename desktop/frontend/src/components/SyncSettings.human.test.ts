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
import type { BindingView, HumanKindView, RecoveryEventView, VaultSyncGet } from '../sync/v2/types'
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

let events: RecoveryEventView[]
let data: VaultSyncGet
const pick = vi.fn<(name: string) => Promise<string | null>>()
const restore = vi.fn<(arg: unknown) => unknown>()
const list = vi.fn<() => unknown>()
const confirm = vi.fn<(message?: string) => boolean>()
let host: HTMLDivElement
let root: Root
const calls: Array<[string, unknown]> = []
const invoke = vi.fn(async (channel: string, arg?: unknown): Promise<unknown> => {
  calls.push([channel, arg])
  if (channel === 'vaultsync:get') return { ok: true, value: data }
  if (channel === 'vaultsync:setEnabled' || channel === 'vaultsync:setBindingCadence' || channel === 'vaultsync:run') return { ok: true, value: {} }
  if (channel === 'vaultsync:recovery:list') return list()
  if (channel === 'vaultsync:recovery:restore') return restore(arg)
  if (['vaultsync:resolve', 'vaultsync:deletes:confirm', 'vaultsync:deletes:abandon'].includes(channel)) return { ok: true, value: { ok: true } }
  if (channel === 'vaultsync:resolveName') return { ok: true, value: { candidates: [] } }
  throw new Error('Fixture channel not available')
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  calls.length = 0
  events = []
  pick.mockReset().mockResolvedValue(null)
  restore.mockReset().mockReturnValue({ ok: true, value: { path: 'copy.db', saved: true } })
  list.mockReset().mockImplementation(() => ({ ok: true, value: events }))
  confirm.mockReset().mockReturnValue(true)
  vi.stubGlobal('confirm', confirm)
  invoke.mockClear()
  vi.mocked(getSyncStatus).mockReset().mockResolvedValue(legacyStatus())
  useVaultSyncRaw.setState({ v2: null, legacy: {} })
  setLocaleGlobal('zh')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.tangu = { cloudInvoke: invoke, pickNewFile: pick, getConfig: vi.fn().mockResolvedValue({}), onAuthChanged: () => () => {} } as unknown as Window['tangu']
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
  vi.restoreAllMocks()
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
    await act(async () => useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], kinds: { human: human({ state: 'waiting', reason: 'root_missing' }) } } }))
    await settle()
    expect(host.querySelector('[data-ssync-cadence-edit="kind-human"]')).toBeNull()
    expect(sent('vaultsync:setBindingCadence')).toEqual([])
  })
})

const ref = (path = '') => ({ bindingId: 'kind-human', path, generation: 'opaque-' + path })
const held = [
  { path: 'human/CALENDAR.db', ref: ref('human/CALENDAR.db'), reason: 'base-dropped', actions: ['both', 'cloud'], canSaveOriginal: false },
  { path: 'human/Settings/calendar.db', ref: ref('human/Settings/calendar.db'), reason: 'unmergeable', actions: ['cloud'], canSaveOriginal: true },
] satisfies HumanKindView['held']
const event = (over: Partial<RecoveryEventView> = {}): RecoveryEventView => ({
  eventId: 'item', bindingId: 'kind-human', target: 'profile', path: 'human/CALENDAR.db', at: NOW, hash: 'fixture', size: 8,
  side: 'local', reason: 'conflict', actions: ['view', 'saveOriginal', 'recoverRows'], ...over,
})
const button = (name: string, parent: Element = host) => [...parent.querySelectorAll('button')].find(b => b.textContent === name)
const recovery = () => host.querySelector('[data-ssync-recovery]')!

describe('Human sync history recheck', () => {
  it.each([
    {
      code: 'history_changed',
      view: human({ state: 'waiting', reason: 'history_changed' }, { phase: 'error' }),
      zh: '核对时同步记录有变动，稍后再试',
      en: 'Sync history changed during the check; try again in a moment',
    },
    {
      code: 'history-diverged',
      view: human({ held: [{ ...held[0], reason: 'history-diverged' }] }, { held: 1 }),
      zh: '这份文件的同步记录对不上，选用云端那份或合并两边',
      en: 'This file’s sync history doesn’t match; use the cloud copy or merge both',
    },
    {
      code: 'legacy-review',
      view: human({ state: 'paused', paused: 'legacy-review', pauseRef: ref(), actions: ['cloud', 'both'] }, { phase: 'paused' }),
      zh: '旧同步还有待确认的改动，选一下我的资料怎么接着同步',
      en: 'Some changes from the old sync need review; choose how My profile resumes syncing',
    },
  ])('explains $code in both languages without a raw tooltip', async ({ code, view, zh, en }) => {
    await renderRow(view, null)
    const check = (text: string) => {
      const note = row()!.querySelector(view.held?.length ? '[data-ssync-human-file]' : '[data-ssync-human-reason]')
      expect(note?.textContent ?? '').toContain(text)
      expect(row()!.textContent).not.toContain(code)
      expect(row()!.querySelector(`[title="${code}"]`)).toBeNull()
    }
    check(zh)
    await act(async () => setLocaleGlobal('en'))
    check(en)
  })
})

describe('Human review actions', () => {
  it('drops cached actions when the account changes even if the folder is the same', async () => {
    let change!: () => void
    window.tangu!.onAuthChanged = ((cb: () => void) => { change = cb; return () => {} }) as NonNullable<Window['tangu']>['onAuthChanged']
    data = snap(human())
    useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], kinds: { human: human({ held }) } } })
    await renderPage()
    expect(row()!.querySelectorAll('[data-ssync-human-file]')).toHaveLength(2)
    await act(async () => change())
    await settle()
    expect(row()!.querySelectorAll('[data-ssync-human-file]')).toHaveLength(0)
  })
  it('refreshes recovery when a status update reports a new round before get is reloaded', async () => {
    data = snap(human())
    await renderPage()
    expect(recovery().querySelector('[data-ssync-event]')).toBeNull()
    events = [event()]
    const lastRound = { startedAt: NOW - 5000, endedAt: NOW, completed: true, failures: 0, skipped: 0, held: 0, conflicts: 1 }
    await act(async () => useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], kinds: { human: human({ lastRound }) } } }))
    expect(recovery().querySelector('[data-ssync-event]')).toBeTruthy()
    expect(row()!.textContent).toContain('1 条日程')
  })
  it('uses only the actions of each file and passes back the opaque ref after confirmation', async () => {
    data = snap(human({ held, widgetIssue: 'widget_intents_unreadable', settingsIssue: 'settings_unavailable' }))
    await renderPage()
    const files = row()!.querySelectorAll('[data-ssync-human-file]')
    expect(files.length).toBe(2)
    expect(files[0].textContent).toContain('上次的共同版本已经无法用于合并')
    expect(files[0].textContent).not.toContain('另存原稿')
    expect(files[1].textContent).not.toContain('两边合并')
    expect(row()!.textContent).toContain('小组件删除记录读不出')
    expect(row()!.textContent).toContain('这次无法检查设置')
    confirm.mockReturnValueOnce(false)
    await click(button('用云端那份', files[1]))
    expect(sent('vaultsync:resolve')).toEqual([])
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(held[1].path))
    await click(button('用云端那份', files[1]))
    await click(button('两边合并（删过的可能回来）', files[0]))
    expect(sent('vaultsync:resolve')).toEqual([{ ref: held[1].ref, action: 'cloud' }, { ref: held[0].ref, action: 'both' }])
  })
  it.each(['file', 'all'])('confirms the merge scope before writing back to the original files (%s)', async scope => {
    const whole = scope === 'all'
    const target = whole ? ref() : held[0].ref
    data = snap(human(whole ? { state: 'paused', paused: 'ledger-lost', pauseRef: target, actions: ['both'] } : { held }))
    await renderPage()
    const merge = () => click(button('两边合并（删过的可能回来）'))
    confirm.mockReturnValueOnce(false)
    await merge()
    expect(sent('vaultsync:resolve')).toEqual([])
    const prompt = confirm.mock.calls[0][0]
    expect(prompt).toContain(whole ? '我的资料' : target.path)
    expect(prompt).toContain('写回原文件')
    expect(prompt).toContain('找回区')
    await merge()
    expect(sent('vaultsync:resolve')).toEqual([{ ref: target, action: 'both' }])
  })
  it('uses the settings chevrons for the collapsible list of pending files', async () => {
    data = snap(human({ held }))
    await renderPage()
    const toggle = () => row()!.querySelector('button[aria-expanded][data-ssync-held-toggle]')
    expect(toggle()?.querySelector('svg')).toBeTruthy()
    await click(toggle())
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(row()!.querySelectorAll('[data-ssync-human-file]')).toHaveLength(0)
    await click(toggle())
    expect(row()!.querySelectorAll('[data-ssync-human-file]')).toHaveLength(2)
  })
  it.each([
    ['ledger-lost', 'cloud', '以云端为准'], ['ledger-lost', 'both', '两边合并（删过的可能回来）'],
    ['owner-mismatch', 'claim', '这些资料属于当前账号'], ['legacy-paused', 'resume', '继续同步'],
  ] as const)('uses pauseRef for %s / %s only', async (paused, action, label) => {
    const pauseRef = ref()
    data = snap(human({ state: 'paused', paused, pauseRef, actions: [action] }))
    await renderPage()
    expect(row()!.querySelectorAll('[data-ssync-human-action]').length).toBe(1)
    if (action === 'cloud') {
      confirm.mockReturnValueOnce(false)
      await click(button(label))
      expect(sent('vaultsync:resolve')).toEqual([])
    }
    await click(button(label))
    expect(sent('vaultsync:resolve')).toEqual([{ ref: pauseRef, action }])
  })
  it('shows the deletion sides and sends the displayed token only after confirmation', async () => {
    const deletes = { count: 2, token: 'batch-2', latched: true, items: [{ path: 'first.db', side: 'local' as const }, { path: 'other.db', side: 'cloud' as const }] }
    data = snap(human({ deletes }))
    await renderPage()
    const card = row()!.querySelector('[data-ssync-human-deletes]')!
    expect(card.textContent).toContain('云端删了「first.db」，确认后也会删除这台电脑上的副本')
    expect(card.textContent).toContain('这台电脑删了「other.db」，确认后也会删除云端的副本')
    expect(card.textContent).toContain('选择「不删除」会用另一边的副本恢复已删的文件')
    confirm.mockReturnValueOnce(false)
    await click(button('确认删除', card))
    expect(sent('vaultsync:deletes:confirm')).toEqual([])
    await click(button('确认删除', card))
    await click(button('不删除', card))
    const args = [{ bindingId: 'kind-human', token: deletes.token }]
    expect(sent('vaultsync:deletes:confirm')).toEqual(args)
    expect(sent('vaultsync:deletes:abandon')).toEqual(args)
    expect(confirm).toHaveBeenCalledTimes(2)
    await renderRow(human({ deletes: { ...deletes, items: [] } }), null)
    expect(button('确认删除')).toBeUndefined()
  })
  it('asks once for a previously disabled profile and sends only an explicit enable', async () => {
    data = snap(human({ state: 'off', ask: 'unknown-off' }))
    await renderPage()
    expect(row()!.textContent).toContain('之前关着同步')
    expect(sent('vaultsync:setEnabled')).toEqual([])
    await click(button('打开同步'))
    expect(sent('vaultsync:setEnabled')).toEqual([{ bindingId: 'kind-human', enabled: true }])
  })
  it('saves held originals by ref only, with no request on cancellation or picker rejection', async () => {
    data = snap(human({ held }))
    await renderPage()
    await click(button('另存原稿'))
    expect(pick).toHaveBeenCalledWith('calendar.db')
    pick.mockRejectedValueOnce(Error('destination_exists'))
    await click(button('另存原稿'))
    expect(row()!.textContent).toContain('同名文件已存在')
    expect(restore).not.toHaveBeenCalled()
    pick.mockResolvedValueOnce('/exports/profile.db')
    await click(button('另存原稿'))
    expect(sent('vaultsync:recovery:restore')).toEqual([{ ref: held[1].ref, action: 'saveOriginal', destination: '/exports/profile.db' }])
  })
})

describe('profile originals and vault recovery', () => {
  it('lists Human events, explains all origins, and never adds restore for missing actions', async () => {
    const reasons = ['first-contact', 'conflict', 'use-cloud', 'merge-both', 'legacy-held'] as const
    events = reasons.map((reason, i) => event({ reason, actions: i ? ['view'] : undefined, eventId: String(i) }))
    data = { ...snap(human()), recoveryCount: events.length }
    await renderPage()
    expect(sent('vaultsync:recovery:list')).toEqual([{ includeHuman: true }])
    for (const reason of reasons) expect(recovery().textContent).toContain(translate(`ssync.recovery.${reason}`))
    expect(recovery().textContent).not.toContain('30 天')
    expect(recovery().querySelectorAll('button')).toHaveLength(8)
    expect(button('放回被换掉的那几条')).toBeUndefined()
    expect(button('换回')).toBeUndefined()
    expect(button('另存原稿')).toBeUndefined()
  })
  it('uses view for plain text and clipboard, sends only the event and action, and shows zero restored', async () => {
    events = [event(), event({ eventId: 'second', actions: [] })]
    data = { ...snap(human()), recoveryCount: 2 }
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    const text = '<b>sample</b>\nnext'
    restore.mockReturnValue({ ok: true, value: { path: 'original.db', text } })
    await renderPage()
    await click(button('查看'))
    const preview = recovery().querySelector('textarea')!
    expect(preview.readOnly).toBe(true)
    expect(preview.value).toBe(text)
    expect(preview.getAttribute('aria-label')).toBe('original.db')
    await click(button('复制'))
    expect(write).toHaveBeenCalledWith(text)
    expect(sent('vaultsync:recovery:restore')).toEqual(Array(2).fill({ eventId: 'item', action: 'view' }))
    await click(button('收起原稿'))
    expect(recovery().querySelector('textarea')).toBeNull()
    confirm.mockReturnValueOnce(false)
    await click(button('放回被换掉的那几条'))
    expect(restore).toHaveBeenCalledTimes(2)
    restore.mockReturnValue({ ok: true, value: { path: 'original.db', restored: 0, skipped: 3 } })
    await click(button('放回被换掉的那几条'))
    expect(restore).toHaveBeenLastCalledWith({ eventId: 'item', action: 'recoverRows' })
    expect(recovery().textContent).toContain('放回 0 条，3 条之后又改过，没放回')
    const groups = recovery().querySelectorAll('.ssync-vault[data-ssync-event]')
    expect(groups).toHaveLength(2)
    expect(groups[0].querySelector('.ssync-ask-acts')?.parentElement?.nextElementSibling?.getAttribute('role')).toBe('status')
    expect(groups[1].querySelector('[role="status"]')).toBeNull()
  })
  it('passes the new destination for an original and leaves vault restore eventId-only', async () => {
    events = [event({ side: 'cloud', actions: ['saveOriginal'] }), event({ eventId: 'vault', bindingId: 'b-1', reason: 'pair-newer', actions: undefined })]
    data = { ...snap(human()), recoveryCount: 2 }
    await renderPage()
    await click(button('另存原稿'))
    expect(restore).not.toHaveBeenCalled()
    pick.mockResolvedValueOnce('/copies/original.db')
    await click(button('另存原稿'))
    await click(button('换回'))
    expect(sent('vaultsync:recovery:restore')).toEqual([{ eventId: 'item', action: 'saveOriginal', destination: '/copies/original.db' }, { eventId: 'vault' }])
  })
  it('drops an open picker result after an account switch', async () => {
    data = snap(human({ held }))
    let change!: () => void
    window.tangu!.onAuthChanged = ((cb: () => void) => { change = cb; return () => {} }) as NonNullable<Window['tangu']>['onAuthChanged']
    await renderPage()
    pick.mockImplementationOnce(async () => { change(); return '/copies/old.db' })
    await click(button('另存原稿'))
    expect(restore).not.toHaveBeenCalled()
  })
  it('distinguishes unknown count and list read errors from an empty list and retries both', async () => {
    data = { ...snap(human()), recoveryCount: null, recoveryError: 'recovery_ledger_corrupt' }
    await renderPage()
    expect(recovery().textContent).toContain('找回记录已损坏')
    expect(recovery().textContent).not.toContain('最近 30 天没有')
    data = snap(human())
    list.mockReturnValueOnce({ ok: false, error: 'recover_unreadable' })
    await click(button('重试', recovery()))
    expect(recovery().textContent).toContain('无法读取找回记录')
    expect(recovery().textContent).not.toContain('最近 30 天没有')
    await click(button('重试', recovery()))
    expect(recovery().textContent).toContain('最近 30 天没有')
  })
})
