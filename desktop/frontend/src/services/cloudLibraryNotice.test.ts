// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { emitCloudLibraryState } from '../../../../web/src/amadeus/cloudScope'
import { usePageStore } from '../amadeus/store/pageStore'
import { useUiStore } from '../amadeus/store/uiStore'
import { SaveFailureText, toastSaveFailed } from '../amadeus/unified/writeSafety'
import { AmadeusOverlays } from '../amadeusOverlays'
import { HostLocaleProvider, setLocaleGlobal } from '../i18n'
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
const bar = () => host.querySelector('[data-save="failed"]')?.textContent
const saveWarning = () => useNotifications.getState().items.find((n) => n.dedupeKey === 'amx-savefail:a.md')?.text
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
  setLocaleGlobal('zh')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount() {
  act(() => root.render(createElement(HostLocaleProvider, null,
    createElement(AmadeusOverlays),
    createElement('span', { 'data-save': 'failed' }, createElement(SaveFailureText)))))
}

async function failSave() {
  await act(async () => {
    const error = await window.amadeus!.writeTextFile('a.md', 'pending', { base: textFingerprint('saved') }).catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 410 })
    toastSaveFailed('a.md', error)
  })
}

const moved = {
  kind: 'moved', from: { vaultId: 'notes', libraryId: 'notes:Amadeus/Notes/' },
  to: { vaultId: 'work', libraryId: 'work', name: 'Work' }, prefix: 'Notes/', reopen: true,
} as const

it.each([
  { locale: 'zh', kind: 'deleted', title: '智库已删除', text: '之后的改动不会保存。请先复制未保存的内容。' },
  { locale: 'en', kind: 'deleted', title: 'Vault deleted', text: 'Edits won’t be saved. Copy any unsaved work.' },
  { locale: 'zh', kind: 'moved', title: '智库已移至「Work」', text: '之后的改动不会保存。请先复制未保存的内容，再从智库列表重新打开。' },
  { locale: 'en', kind: 'moved', title: 'Vault moved to “Work”', text: 'Edits won’t be saved. Copy any unsaved work, then reopen the vault from the vault list.' },
] as const)('matches the $kind vault instructions in the save warning and bar ($locale)', async ({ locale, kind, title, text }) => {
  setLocaleGlobal(locale)
  mount()
  if (kind === 'deleted') await failSave()
  else act(() => {
    emitCloudLibraryState(moved)
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect.soft(saveWarning()).toBe(locale === 'zh' ? `「a」没能保存（${title}）。${text}` : `Couldn’t save "a" (${title}). ${text}`)
  expect.soft(bar()).toBe(locale === 'zh' ? `未保存：${title}。${text}` : `Unsaved: ${title}. ${text}`)

  act(() => replaceBridge('other'))
  expect(bar()).toBe(locale === 'zh' ? '未保存：写入失败，正在自动重试' : 'Unsaved: the write failed and is being retried')
  act(() => {
    emitCloudLibraryState({ kind: 'open', vaultId: 'other', libraryId: 'other' })
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect(saveWarning()).toBe(locale === 'zh'
    ? '「a」没能保存（Offline），正在自动重试。保存成功之前请不要关闭它。'
    : 'Couldn’t save "a" (Offline). Retrying automatically — keep it open until it’s saved.')
})

it('keeps the retry wording when a moved vault can still receive writes', async () => {
  replaceBridge('work')
  await bridge.readTextFile('a.md')
  mount()
  act(() => {
    emitCloudLibraryState(moved)
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect(useNotifications.getState().items[0]?.text).toBe('后续保存请求将发往新位置。')
  expect(saveWarning()).toContain('正在自动重试')
  expect(bar()).toBe('未保存：写入失败，正在自动重试')
})

it.each(['all', 'system'])('keeps both warnings in the bottom toast when %s notifications are off', async (setting) => {
  useNotifications.setState({ prefs: setting === 'all' ? { ...prefs, enabled: false }
    : { ...prefs, levels: { ...prefs.levels, 'system.generic': 'off' } } })
  mount()
  await failSave()
  expect(useNotifications.getState().items).toHaveLength(0)
  expect(toast()).toContain('智库已删除')
  expect(toast()).toContain('改动不会保存')
  expect(toast()).not.toContain('正在自动重试')
  const editorWarning = useUiStore.getState().toast
  expect(editorWarning).toContain('「a」没能保存')
  Reflect.deleteProperty(window, 'amadeusCloudVaults')
  act(() => usePageStore.setState({ vaultSurface: 'local' }))
  expect(toast()).toBe(editorWarning)
  act(() => toastSaveFailed('a.md', new Error('Offline')))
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
  expect(useNotifications.getState().items[0]?.text).toContain('「a」没能保存（智库已删除）。之后的改动不会保存。')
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
  expect(unsaved.text).toContain('「a」没能保存（智库已删除）。之后的改动不会保存。')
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
