// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import type { DesktopPermissionsSnapshot } from '../types'

// Exercise the real settings navigation and permissions component; unrelated pages stay out of this fixture.
// 首启引导 11-05 起不再有设备权限一步(只在电脑历史打开后请辅助功能),引导的流程测试在 OnboardingWizard.test.ts。
vi.mock('../product', () => ({ PRODUCT: { agentBackend: true }, PRODUCT_DISPLAY_NAME: 'Forsion' }))
vi.mock('../services/backendService', () => ({ listModels: vi.fn().mockResolvedValue({ models: [], directProviders: [] }), getSpecialConfig: vi.fn(), saveSpecialConfig: vi.fn() }))
vi.mock('../services/agentRunService', () => ({}))
vi.mock('../services/sessionLog', () => ({}))
vi.mock('../services/ttsService', () => ({}))
vi.mock('../achievements/store', () => ({ track: vi.fn() }))
vi.mock('../stores/themeStore', () => ({ useTheme: (pick: any) => pick({ bg: 'cream', bgSeed: '', setBg: vi.fn(), setBgSeedValue: vi.fn() }) }))
const store = vi.hoisted(() => ({ onboardingUpdate: false }))
vi.mock('../stores/appStore', () => ({ useApp: Object.assign(vi.fn(), { getState: () => ({ cfg: {}, refreshSpecialEnabled: vi.fn(), onboardingUpdate: store.onboardingUpdate }) }) }))
vi.mock('../theme/registry', () => ({ listLanguages: () => [], listSkins: () => [], forcedSchemeForLanguage: () => null }))
vi.mock('../fontPresets', () => ({ listFonts: () => [] }))
vi.mock('../uiFont', () => ({ readFont: () => '', applyUiFonts: vi.fn(), writeFont: vi.fn() }))
vi.mock('../uiZoom', () => ({ getUiZoom: () => 1, setUiZoom: vi.fn() }))
vi.mock('../smoothCaret', () => ({ isSmoothCaretOn: () => false }))
vi.mock('../mobileUiCommand', () => ({}))
vi.mock('../activityViewCommand', () => ({}))
vi.mock('../activeWindowCommand', () => ({}))
vi.mock('../changelog', () => ({ APP_VERSION: '2.10.1', CHANGELOG: [] }))
vi.mock('../views/ChangelogView', () => ({ ChangelogEntries: () => null }))
vi.mock('@lcl/engine', () => ({ UI_MODE: 'desktop', UI_ZOOM_EVENT: 'zoom', useWorkspace: vi.fn(), useNativeChromeClaim: () => {}, useNativeChromeInstalled: () => false, linkPreviewEnabled: () => true, setLinkPreviewEnabled: vi.fn(), useSpaceStore: (pick: any) => pick({ spaces: [] }), setActiveSpace: vi.fn() }))
vi.mock('@amadeus/plugins/pluginStore', () => ({ usePluginStore: (pick: any) => pick({ plugins: [], activeIds: [], settings: {}, settingsViews: {} }) }))
vi.mock('@amadeus/lib/wikiFiles', () => ({}))
vi.mock('@amadeus/lib/upgradeV4', () => ({}))
vi.mock('@amadeus/components/askDeleteAssets', () => ({ deleteAssetsPref: () => 'ask' }))
vi.mock('@amadeus/unified/canvasPrefs', () => ({ canvasDoubleClickFocusEnabled: () => true, canvasOverviewZoom: () => 1 }))
vi.mock('./ThemeCard', () => ({ ThemeCard: () => null }))
vi.mock('./ThemePreview', () => ({ ThemePreview: () => null }))
vi.mock('./ThemeSettingsPanel', () => ({ ThemeSettingsPanel: () => null }))
vi.mock('./BrandLogo', () => ({ BrandLogo: () => null }))
vi.mock('./LocaleToggle', () => ({ LocaleToggle: () => null }))
vi.mock('./Markdown', () => ({ Markdown: () => null }))
vi.mock('./AsrModelChoice', () => ({ AsrModelChoice: () => React.createElement('div', { 'data-speech-step': true }) }))
vi.mock('./EnvProbeSection', () => ({ EnvProbeSection: () => null }))
vi.mock('./AccountSwitcher', () => ({ AccountSwitcher: () => null }))
vi.mock('./ChannelsTab', () => ({ ChannelsTab: () => null }))
vi.mock('./RemoteSyncSection', () => ({ RemoteSyncSection: () => null }))
vi.mock('./UpdateActions', () => ({ UpdateActions: () => null }))
vi.mock('./ModelGroupList', () => ({ ModelGroupList: () => null }))
vi.mock('./ModelSelect', () => ({ ModelSelect: () => null }))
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

const { getSpecialConfig } = await import('../services/backendService')
const { SettingsModal } = await import('./SettingsModal')
const { PRODUCT } = await import('../product')
let host: HTMLDivElement
let root: Root
const cfg = { backendUrl: '', token: '', modelId: '' }
const props = {
  themeLang: 'lovable', themeSkin: 'cream', themeMode: 'light' as const, themeModePref: 'light' as const, themeSeed: '',
  onThemeChange: vi.fn(), onSeedChange: vi.fn(), onReconnect: vi.fn(), onFinish: vi.fn(),
}
const permissions: DesktopPermissionsSnapshot = {
  platform: 'darwin', appName: 'Forsion', computerUseAvailable: true, helperInstalled: false, helperRunning: false,
  permissions: { computerAccessibility: 'unknown', computerScreen: 'unknown', microphone: 'not-determined', camera: 'denied', screen: 'denied' },
}
const status = vi.fn().mockResolvedValue(permissions)
const request = vi.fn().mockResolvedValue(permissions)
const closeGuide = vi.fn().mockResolvedValue(undefined)

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  store.onboardingUpdate = false
  localStorage.clear()
  vi.mocked(getSpecialConfig).mockResolvedValue({ config: { historian: { enabled: true }, muse: { enabled: true } } } as any)
  setLocaleGlobal('zh')
  PRODUCT.agentBackend = true
  window.tangu = { getConfig: vi.fn().mockResolvedValue(cfg), setConfig: vi.fn(), desktopPermissionsStatus: status,
    desktopPermissionRequest: request, desktopPermissionsCloseGuide: closeGuide } as unknown as Window['tangu']
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
})
async function render(element: React.ReactElement) {
  await act(async () => root.render(React.createElement(LocaleProvider, { children: element })))
}
async function click(key: string, container: ParentNode = host) {
  const label = translate(key)
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === label)
  expect(button, `Missing button: ${label}`).toBeTruthy()
  expect(button!.disabled).toBe(false)
  await act(async () => button!.click())
}
const settings = (initialTab?: 'permissions', open = true) => React.createElement(SettingsModal, {
  ...props, open, initialTab, cfg, flatOn: false, onFlatChange: vi.fn(), glassOn: true, onClose: vi.fn(), onConfigChange: vi.fn(), onGlassChange: vi.fn(),
})

it('keeps a permanent permissions entry in Settings → System for a desktop without an Agent backend', async () => {
  PRODUCT.agentBackend = false
  await render(settings())
  const nav = host.querySelector('.settings-nav-list')!
  const entry = [...nav.querySelectorAll('button')].find((button) => button.textContent?.trim() === translate('desktopPermissions.title'))!
  expect(entry).toBeTruthy()
  expect(entry.closest('.settings-nav-group')?.textContent).toContain(translate('settings.group.system'))
  expect(status).not.toHaveBeenCalled()
  await click('desktopPermissions.title', nav)
  expect(host.querySelector('[data-permission="microphone"]')).not.toBeNull()
  await click('settings.tab.notifications', nav)
  expect(closeGuide).toHaveBeenCalledTimes(1)
  await click('desktopPermissions.title', nav)
  expect(status).toHaveBeenCalledTimes(2)
  await render(settings(undefined, false))
  expect(closeGuide).toHaveBeenCalledTimes(2)
})

it.each(['missing', 'cloudWeb', 'mobile', 'unitPage'] as const)('hides the settings permission entry and avoids an empty permission deep link for %s', async (kind) => {
  if (kind === 'missing') delete window.tangu!.desktopPermissionsStatus
  else window.tangu![kind] = true
  await render(settings('permissions'))
  expect(host.querySelector('.desktop-permissions')).toBeNull()
  expect(host.querySelector('.settings-nav-list')?.textContent).not.toContain(translate('desktopPermissions.title'))
  expect(host.querySelector('.settings-sub--permissions')).toBeNull()
  expect(status).not.toHaveBeenCalled()
})

it('opens the supported settings permission deep link directly', async () => {
  await render(settings('permissions'))
  expect(host.querySelector('.settings-sub--permissions .desktop-permissions')).not.toBeNull()
  expect(status).toHaveBeenCalledTimes(1)
})
