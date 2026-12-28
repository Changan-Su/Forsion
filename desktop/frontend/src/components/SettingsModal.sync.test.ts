// @vitest-environment happy-dom
// PR #1105: run the real settings page, including POST/GET feedback and account-change guards.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import type { SyncRunResult, SyncStatusResult } from '../services/backendService'
import type { StoredDesktopConfig } from '../types'

const rpc = vi.hoisted(() => ({ syncNow: vi.fn(), getSyncStatus: vi.fn() }))
vi.mock('../product', () => ({ PRODUCT: { agentBackend: true }, PRODUCT_DISPLAY_NAME: 'Forsion' }))
vi.mock('../services/backendService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(actual)) out[k] = typeof v === 'function' ? vi.fn().mockRejectedValue(new Error('not in this fixture')) : v
  out.listModels = vi.fn().mockResolvedValue({ models: [], directProviders: [] })
  return { ...out, ...rpc }
})
vi.mock('../services/agentRunService', () => ({}))
vi.mock('../services/sessionLog', () => ({}))
vi.mock('../services/ttsService', () => ({}))
vi.mock('../achievements/store', () => ({ track: vi.fn() }))
vi.mock('../stores/themeStore', () => ({ useTheme: (pick: any) => pick({ bg: 'cream', bgSeed: '', setBg: vi.fn(), setBgSeedValue: vi.fn() }) }))
vi.mock('../stores/appStore', () => ({ useApp: Object.assign(vi.fn(), { getState: () => ({ cfg: {} }) }) }))
vi.mock('../theme/registry', () => ({ listLanguages: () => [], listSkins: () => [], forcedSchemeForLanguage: () => null }))
vi.mock('../fontPresets', () => ({ listFonts: () => [] }))
vi.mock('../uiFont', () => ({ readFont: () => '', applyUiFonts: vi.fn(), writeFont: vi.fn() }))
vi.mock('../uiZoom', () => ({ getUiZoom: () => 1, setUiZoom: vi.fn() }))
vi.mock('../smoothCaret', () => ({ isSmoothCaretOn: () => false }))
vi.mock('../mobileUiCommand', () => ({}))
vi.mock('../activityViewCommand', () => ({}))
vi.mock('../activeWindowCommand', () => ({}))
vi.mock('../changelog', () => ({ APP_VERSION: '2.14.5', CHANGELOG: [] }))
vi.mock('../views/ChangelogView', () => ({ ChangelogEntries: () => null, releaseNotesFor: () => undefined }))
vi.mock('@lcl/engine', () => ({ UI_MODE: 'desktop', UI_ZOOM_EVENT: 'zoom', useWorkspace: vi.fn(), useNativeChromeClaim: () => {}, useNativeChromeInstalled: () => false, linkPreviewEnabled: () => true }))
vi.mock('@amadeus/plugins/pluginStore', () => ({ usePluginStore: (pick: any) => pick({ plugins: [], activeIds: [], settings: {}, settingsViews: [] }) }))
vi.mock('@amadeus/lib/wikiFiles', () => ({}))
vi.mock('@amadeus/lib/upgradeV4', () => ({}))
vi.mock('@amadeus/blocks/markdown/spellcheck', () => ({ useNotesSpellcheck: () => false, setNotesSpellcheckEnabled: () => {} }))
vi.mock('@amadeus/components/askDeleteAssets', () => ({ deleteAssetsPref: () => 'ask' }))
vi.mock('@amadeus/unified/canvasPrefs', () => ({ canvasDoubleClickFocusEnabled: () => true, canvasOverviewZoom: () => 1 }))
vi.mock('./ThemeCard', () => ({ ThemeCard: () => null }))
vi.mock('./ThemePreview', () => ({ ThemePreview: () => null }))
vi.mock('./ThemeSettingsPanel', () => ({ ThemeSettingsPanel: () => null }))
vi.mock('./BrandLogo', () => ({ BrandLogo: () => null }))
vi.mock('./LocaleToggle', () => ({ LocaleToggle: () => null }))
vi.mock('./Markdown', () => ({ Markdown: () => null }))
vi.mock('./AsrModelChoice', () => ({ AsrModelChoice: () => null }))
vi.mock('./EnvProbeSection', () => ({ EnvProbeSection: () => null }))
vi.mock('./AccountSwitcher', () => ({ AccountSwitcher: () => null }))
vi.mock('./ChannelsTab', () => ({ ChannelsTab: () => null }))
vi.mock('./RemoteSyncSection', () => ({ RemoteSyncSection: () => null, openPenzorSync: () => {}, penzorSyncReady: () => false }))
// These pages are not mounted in the Brain sync section; avoid booting the note editor and onboarding.
vi.mock('./CloudSyncDialog', () => ({ HeldSyncNotice: () => null }))
vi.mock('./SyncSettings', () => ({ SyncSettings: () => null }))
vi.mock('./OnboardingWizard', () => ({ likelyMainlandChina: () => false }))
vi.mock('./AppearanceSettings', () => ({ AppearanceSettings: () => null }))
vi.mock('./RibbonSettings', () => ({ RibbonSettings: () => null }))
vi.mock('./UnitSwitcher', () => ({ UnitSettings: () => null }))
vi.mock('./GitAccountsSection', () => ({ GitAccountsSection: () => null }))
vi.mock('./GlobalSkillsLibrary', () => ({ GlobalSkillsLibrary: () => null }))
vi.mock('./TrashSettings', () => ({ TrashSettings: () => null }))
vi.mock('./WhatsNewDialog', () => ({ openWhatsNew: () => {} }))
vi.mock('./UpdateActions', () => ({ UpdateActions: () => null }))
vi.mock('./ModelGroupList', () => ({ ModelGroupList: () => null }))
vi.mock('./ModelSelect', () => ({ ModelSelect: () => null }))
vi.mock('./AgentsTab', () => ({ AgentsTab: () => null }))
vi.mock('./SpecialAgentsTab', () => ({ SpecialAgentsTab: () => null }))
vi.mock('./TtsVoiceStudio', () => ({ TtsVoiceStudio: () => null }))
vi.mock('./ShortcutsTab', () => ({ ShortcutsTab: () => null }))
vi.mock('./PluginsTab', () => ({ PluginsTab: () => null }))
vi.mock('./AmadeusPluginsTab', () => ({ AmadeusPluginsTab: () => null }))
vi.mock('./SpacesTab', () => ({ SpacesTab: () => null }))
vi.mock('./NotificationsTab', () => ({ NotificationsTab: () => null, StatusBarTab: () => null }))
vi.mock('./HooksTab', () => ({ HooksTab: () => null }))
vi.mock('./PluginSettingsPage', () => ({ PluginSettingsPage: () => null }))
vi.mock('./PluginSettingsHost', () => ({ EnginePluginSettingsHostPage: () => null, ForsionPluginSettingsPage: () => null, PluginSettingsDirectory: () => null, enginePluginSource: () => 'local', forsionPluginSource: () => 'local', pluginMetaLine: () => '' }))
vi.mock('./AgentClisTab', () => ({ AgentClisTab: () => null }))
vi.mock('./QrImage', () => ({ QrImage: () => null }))

const { SettingsModal } = await import('./SettingsModal')
const cfg = { backendUrl: 'http://127.0.0.1:53999', token: 'managed-ephemeral', modelId: '' }
const props = { themeLang: 'lovable', themeSkin: 'cream', themeMode: 'light' as const, themeModePref: 'light' as const, themeSeed: '', onThemeChange: vi.fn(), onSeedChange: vi.fn() }
const result = (patch: Partial<SyncRunResult> = {}): SyncRunResult => ({ ok: true, agents: 1, pushed: 3, pulled: 1, conflicts: 0, memory: 'skipped', logs: [], ...patch })
const status = (lastResult: SyncRunResult | null): SyncStatusResult => ({ available: true, running: false, lastAt: lastResult ? 1000 : null, lastResult })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
let host: HTMLDivElement
let root: Root
let nextResult: SyncRunResult
let lastStatus: SyncStatusResult
let accountId: string
let authChanged: (() => void) | undefined
let setConfig: ReturnType<typeof vi.fn>
const savedConfig = (): StoredDesktopConfig => ({
  ...cfg, mode: 'managed', cloudUrl: '', sandbox: 'auto',
  forsionSyncEnabled: false, forsionSyncAccountId: accountId, forsionLastSyncedAt: 500,
})

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  localStorage.clear()
  setLocaleGlobal('zh')
  nextResult = result()
  lastStatus = status(null)
  accountId = 'acct-a'
  authChanged = undefined
  rpc.syncNow.mockReset().mockImplementation(async () => { lastStatus = status(nextResult); return nextResult })
  rpc.getSyncStatus.mockReset().mockImplementation(async () => lastStatus)
  setConfig = vi.fn(async (patch: object) => ({ ...savedConfig(), ...patch }))
  window.tangu = {
    getConfig: vi.fn(async () => savedConfig()), setConfig,
    backendStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    forsionLogin: vi.fn(),
    authStatus: vi.fn(async () => ({ loggedIn: true, tokenValid: true, accountId })),
    onAuthChanged: vi.fn((cb: () => void) => { authChanged = cb; return () => { authChanged = undefined } }),
  } as unknown as Window['tangu']
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
})
const render = (open = true, config = cfg) => act(async () => root.render(React.createElement(LocaleProvider, {
  children: React.createElement(SettingsModal, { ...props, open, initialTab: 'forsion/f-sync', cfg: config, flatOn: false, onFlatChange: vi.fn(), glassOn: true, onClose: vi.fn(), onConfigChange: vi.fn(), onGlassChange: vi.fn(), onReconnect: vi.fn() }),
})))
const notice = () => host.querySelector<HTMLElement>('[data-agent-sync-result]')
const syncButton = () => [...host.querySelectorAll<HTMLButtonElement>('[data-setting-anchor="memory-sync"] button')]
  .find((button) => button.textContent?.includes(translate('settings.forsion.syncNow')))!
const switchAccount = () => act(async () => { accountId = 'acct-b'; authChanged!() })

it('shows a partial POST immediately, without waiting for GET or recording a full-success timestamp', async () => {
  nextResult = result({ unreadable: ['human/Settings/', 'human/.legacy-mirror.json'] })
  await render()
  expect(notice()).toBeNull()
  const refresh = deferred<SyncStatusResult>()
  rpc.getSyncStatus.mockReturnValueOnce(refresh.promise)
  expect(syncButton().disabled).toBe(false)
  await act(async () => syncButton().click())
  expect(rpc.syncNow).toHaveBeenCalledOnce()
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('partial')
  expect(notice()?.getAttribute('role')).toBe('status')
  expect(notice()?.textContent).toContain('部分内容已跳过')
  expect(notice()?.textContent).toContain('human/Settings/')
  expect(notice()?.textContent).toContain('human/.legacy-mirror.json')
  expect(notice()?.textContent).not.toContain('已同步（')
  expect(notice()?.textContent).not.toContain('2 个文件')
  expect(setConfig).not.toHaveBeenCalled()
  expect(nextResult.ok).toBe(true)
  await act(async () => refresh.resolve(status(nextResult)))
})

it('loads a persisted partial result on opening settings and clears it after a clean result on reopening', async () => {
  lastStatus = status(result({ unreadable: ['human/'] }))
  await render()
  expect(rpc.syncNow).not.toHaveBeenCalled()
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('partial')
  expect(notice()?.textContent).toContain('human/')
  expect(host.querySelector('[data-setting-anchor="memory-sync"]')?.textContent).toContain('上次同步尝试')
  await render(false)
  lastStatus = status(result())
  await render()
  expect(notice()).toBeNull()
  expect(host.querySelector('[data-setting-anchor="memory-sync"]')?.textContent).not.toContain('上次同步尝试')
  expect(setConfig).not.toHaveBeenCalled()
})

it('keeps a real failure primary and also explains unreadable records', async () => {
  nextResult = result({ ok: false, error: 'cloud file hash mismatch', unreadable: ['USER.md'] })
  await render()
  await act(async () => syncButton().click())
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('error')
  expect(notice()?.textContent).toContain('同步失败')
  expect(notice()?.textContent).toContain('cloud file hash mismatch')
  expect(notice()?.textContent).toContain('USER.md')
  expect(notice()?.textContent).not.toContain('已同步（')
  expect(setConfig).not.toHaveBeenCalled()
})

it.each([null, result()])('does not replace the current POST failure with stale GET feedback (%j)', async (previous) => {
  lastStatus = status(previous)
  nextResult = result({ ok: false, error: 'cloud account/source changed', unreadable: ['human/'] })
  // An early or aborted POST need not update the engine's persisted lastResult.
  rpc.syncNow.mockResolvedValueOnce(nextResult)
  await render()
  await act(async () => syncButton().click())
  expect(rpc.getSyncStatus).toHaveBeenCalledTimes(2)
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('error')
  expect(notice()?.textContent).toContain('cloud account/source changed')
  expect(notice()?.textContent).toContain('human/')
  expect(notice()?.textContent).not.toContain('已同步（')
  expect(setConfig).not.toHaveBeenCalled()
  await render(true, { ...cfg })
  expect(notice()?.textContent).toContain('cloud account/source changed')
})

it('updates the row after a clean POST even if the follow-up GET fails', async () => {
  lastStatus = status(result({ unreadable: ['human/'] }))
  await render()
  const panel = host.querySelector('[data-setting-anchor="memory-sync"]')!
  expect(panel.textContent).toContain('上次同步尝试')
  rpc.getSyncStatus.mockRejectedValueOnce(new Error('status unavailable'))
  await act(async () => syncButton().click())
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('success')
  expect(panel.textContent).not.toContain('上次同步尝试')
  expect(panel.textContent).not.toContain('human/')
})

it('uses the current account from disk when the settings config read is still pending', async () => {
  await render()
  const saved = deferred<ReturnType<typeof savedConfig>>()
  vi.mocked(window.tangu!.getConfig).mockReturnValueOnce(saved.promise)
  await render(true, { ...cfg })
  accountId = 'acct-b'
  await act(async () => syncButton().click())
  await act(async () => saved.resolve(savedConfig()))
  expect(setConfig).toHaveBeenCalledExactlyOnceWith({ forsionLastSyncedAt: expect.any(Number), forsionSyncAccountId: 'acct-b' })
})

it.each([{ label: 'missing', unreadable: undefined }, { label: 'empty', unreadable: [] as string[] }])('preserves complete success for an old or clean engine (unreadable=$label)', async ({ unreadable }) => {
  nextResult = result(unreadable === undefined ? {} : { unreadable })
  await render()
  await act(async () => syncButton().click())
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('success')
  expect(notice()?.textContent).toContain('已同步（')
  expect(notice()?.textContent).not.toContain('部分内容已跳过')
  expect(setConfig).toHaveBeenCalledWith({ forsionLastSyncedAt: expect.any(Number), forsionSyncAccountId: 'acct-a' })
})

it.each([false, true])('ignores a late POST from the previous account (partial=%j)', async (partial) => {
  const old = deferred<SyncRunResult>()
  rpc.syncNow.mockReturnValueOnce(old.promise)
  await render()
  await act(async () => syncButton().click())
  expect(rpc.syncNow).toHaveBeenCalledOnce()
  await switchAccount()
  await act(async () => old.resolve(result(partial ? { unreadable: ['agents/private-a/'] } : {})))
  expect(notice()).toBeNull()
  expect(host.textContent).not.toContain('agents/private-a/')
  expect(rpc.getSyncStatus).toHaveBeenCalledOnce()
  expect(setConfig).not.toHaveBeenCalled()
})

it('ignores a late GET from the previous account', async () => {
  const old = deferred<SyncStatusResult>()
  rpc.getSyncStatus.mockReturnValueOnce(old.promise)
  await render()
  await switchAccount()
  await act(async () => old.resolve(status(result({ unreadable: ['agents/private-a/'] }))))
  expect(notice()).toBeNull()
  expect(host.textContent).not.toContain('agents/private-a/')
  expect(setConfig).not.toHaveBeenCalled()
})

it('keeps the current account busy when the previous account’s POST finishes first', async () => {
  const first = deferred<SyncRunResult>()
  const second = deferred<SyncRunResult>()
  rpc.syncNow.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await render()
  await act(async () => syncButton().click())
  await switchAccount()
  await act(async () => syncButton().click())
  await act(async () => first.resolve(result({ unreadable: ['agents/private-a/'] })))
  expect(notice()).toBeNull()
  expect(host.querySelector('[data-setting-anchor="memory-sync"] button:disabled')).not.toBeNull()
  await act(async () => second.resolve(result()))
  expect(notice()?.getAttribute('data-agent-sync-result')).toBe('success')
  expect(syncButton().disabled).toBe(false)
  expect(setConfig).toHaveBeenCalledExactlyOnceWith({ forsionLastSyncedAt: expect.any(Number), forsionSyncAccountId: 'acct-b' })
})
