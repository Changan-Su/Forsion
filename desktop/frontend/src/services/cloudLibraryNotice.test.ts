// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { usePageStore } from '../amadeus/store/pageStore'
import { useUiStore } from '../amadeus/store/uiStore'
import { toastSaveFailed } from '../amadeus/unified/writeSafety'
import { AmadeusOverlays } from '../amadeusOverlays'
import { PHONE, useNotifications } from '../stores/notificationStore'

vi.mock('../amadeusNav', () => ({}))
vi.mock('../amadeus/components/WikiHoverPreview', () => ({ WikiHoverPreview: () => null }))
vi.mock('../components/GitCloneDialog', () => ({ GitCloneHost: () => null }))
vi.mock('../components/GitAddRemoteDialog', () => ({ GitAddRemoteHost: () => null }))
vi.mock('../amadeusAutomation', () => ({ AutomationBuilderHost: () => null }))
vi.mock('../views/SpaceOrganizer', () => ({ SpaceOrganizerHost: () => null }))
vi.mock('../amadeusPanels', () => ({}))
vi.mock('../components/CloudSyncDialog', () => ({ CloudSyncDialogHost: () => null }))
vi.mock('../sync/SyncRecordList', () => ({ SyncRecordsDialogHost: () => null }))
vi.mock('../amadeus/notebook/exportPdf', () => ({ ExportPdfHost: () => null }))
vi.mock('../amadeusLinkMenu', () => ({ WikiLinkMenuHost: () => null }))

const prefs = useNotifications.getState().prefs
const host = document.createElement('div')
const toast = () => host.querySelector('.amx-toast')?.textContent
let root: Root
let bridge: ReturnType<typeof createCloudAmadeusBridge>
const controllers: AbortController[] = []
function replaceBridge(vaultId: string) {
  const ctrl = new AbortController()
  controllers.push(ctrl)
  bridge = createCloudAmadeusBridge({
    apiBase: 'https://cloud.test/api', getToken: () => 'fixture', onAuthError: vi.fn(), signal: ctrl.signal,
    library: { vaultId, libraryId: vaultId },
    request: async (_, init) => init?.method === 'PUT'
      ? Response.json({ code: 'VAULT_DELETED' }, { status: 410 })
      : Response.json({ path: 'a.md', content: 'saved', seq: 1 }),
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', { cloudWeb: true })
  replaceBridge('notes')
  // 手机切换云桥时，浮层、转发壳和 vaultSurface 都保持不变。
  vi.stubGlobal('amadeus', new Proxy({}, { get: (_, key) => Reflect.get(bridge, key) }))
  usePageStore.setState({ vaultSurface: 'online' })
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  controllers.splice(0).forEach((ctrl) => ctrl.abort())
  useNotifications.getState().dismissAll()
  useNotifications.getState().setBanner(false)
  useNotifications.setState({ prefs })
  useUiStore.setState({ toast: null })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount() {
  act(() => root.render(createElement(AmadeusOverlays)))
}

async function failSave() {
  await act(async () => {
    const error = await window.amadeus!.writeTextFile('a.md', 'pending', { base: textFingerprint('saved') }).catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 410 })
    toastSaveFailed('a.md', error)
  })
}

it.each(['all', 'system'])('keeps both warnings in the bottom toast when %s notifications are off', async (setting) => {
  useNotifications.setState({ prefs: setting === 'all' ? { ...prefs, enabled: false }
    : { ...prefs, levels: { ...prefs.levels, 'system.generic': 'off' } } })
  mount()
  await failSave()
  expect(useNotifications.getState().items).toHaveLength(0)
  expect(toast()).toContain('智库已删除')
  expect(toast()).toContain('改动不会保存')
  expect(toast()).toContain('正在自动重试')
  act(() => usePageStore.setState({ vaultSurface: 'local' }))
  expect(toast()).toContain('正在自动重试')
  expect(toast()).not.toContain('智库已删除')
})

it('shows the reason immediately while the phone banner presents the editor warning', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('tangu', { cloudWeb: true, mobile: true })
  useNotifications.getState().setBanner(true)
  mount()
  await failSave()
  expect(toast()).toContain('智库已删除')
  expect(toast()).toContain('改动不会保存')
  act(() => { vi.advanceTimersByTime(PHONE.gap) })
  expect(useNotifications.getState().items[0]?.text).toContain('正在自动重试')
  expect(toast()).toContain('改动不会保存')
  act(() => { vi.advanceTimersByTime(PHONE.dwell + PHONE.gap) })
  expect(useNotifications.getState().items).toMatchObject([{ title: '智库已删除', sticky: true }])
  expect(toast()).toBeUndefined()
})

it('shows a bottom warning while all four web cards are occupied', async () => {
  for (let i = 0; i < 4; i++) useNotifications.getState().notify({ level: 'error', text: String(i), inAppOnly: true })
  mount()
  await failSave()
  expect(toast()).toContain('智库已删除')
  expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['0', '1', '2', '3'])
  expect(useNotifications.getState().queue).toHaveLength(2)
})

it('retires and resubscribes through the same mounted phone shell without removing the editor warning', async () => {
  vi.stubGlobal('tangu', { cloudWeb: true, mobile: true })
  const shell = window.amadeus
  mount()
  await failSave()
  const [deleted, unsaved] = useNotifications.getState().items
  expect(deleted.level).toBe('error')
  expect(unsaved.text).toContain('正在自动重试')
  act(() => replaceBridge('work'))
  expect(window.amadeus).toBe(shell)
  expect(useNotifications.getState().items).toEqual([unsaved])
  await failSave()
  const warning = useNotifications.getState().items.find((n) => n.level === 'error')
  expect(warning?.text).toContain('改动不会保存')
  expect(warning?.id).not.toBe(deleted.id)
  act(() => root.render(null))
  expect(useNotifications.getState().items.map((n) => n.id)).toEqual([unsaved.id])
})
