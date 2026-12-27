// @vitest-environment happy-dom
import { act, createElement, type FormEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { emitCloudLibraryState } from '../../../../web/src/amadeus/cloudScope'
import { usePageStore } from '../amadeus/store/pageStore'
import { useUiStore } from '../amadeus/store/uiStore'
import { UnifiedPage } from '../amadeus/unified/UnifiedPage'
import { toastSaveFailed } from '../amadeus/unified/writeSafety'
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
const write = vi.fn()
vi.mock('../amadeus/api', () => ({ amadeus: {
  get writeTextFile() { return write },
  listPages: async () => [],
  readTextFile: async () => 'saved',
} }))
vi.mock('../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))
vi.mock('../amadeus/blocks/markdown/MarkdownBlock', async (original) => ({
  ...await original<typeof import('../amadeus/blocks/markdown/MarkdownBlock')>(),
  MilkdownInner: ({ initial, onChange }: { initial: string; onChange(text: string): void }) =>
    createElement('textarea', { id: 'body', defaultValue: initial, onInput: (e: FormEvent<HTMLTextAreaElement>) => onChange(e.currentTarget.value) }),
}))

const prefs = useNotifications.getState().prefs
const host = document.createElement('div')
const toast = () => host.querySelector('.amx-toast')?.textContent
const bar = () => host.querySelector('[data-save="failed"] .mk-notice-body')?.textContent
const saveWarning = () => useNotifications.getState().items.filter((n) => n.dedupeKey?.startsWith('amx-savefail:')).at(-1)
let root: Root
let bridge: ReturnType<typeof createCloudAmadeusBridge>
const controllers: AbortController[] = []
function replaceBridge(vaultId: string) {
  const ctrl = new AbortController()
  controllers.push(ctrl)
  bridge = createCloudAmadeusBridge({
    apiBase: 'https://cloud.test/api', getToken: () => 'test-' + 'fixture', onAuthError: vi.fn(), signal: ctrl.signal,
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
  usePageStore.setState({ vaultSurface: 'online', vaultRoot: 'cloud://notes', activePage: null, activeNotePath: 'a.md' })
  write.mockReset().mockResolvedValue({ ok: true })
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  controllers.splice(0).forEach((ctrl) => ctrl.abort())
  useNotifications.getState().dismissAll()
  useNotifications.getState().setBanner(false)
  useNotifications.setState({ prefs })
  useUiStore.setState({ toast: null, saveFailure: undefined })
  setLocaleGlobal('zh')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount() {
  act(() => root.render(createElement(HostLocaleProvider, null, createElement(AmadeusOverlays))))
}

async function failEditorWrite() {
  vi.useFakeTimers()
  write.mockRejectedValueOnce(new Error('Offline'))
  await act(async () => root.render(createElement(HostLocaleProvider, null,
    createElement(AmadeusOverlays), createElement(UnifiedPage, { path: 'a.md', initial: 'saved', compact: true }))))
  expect(bar()).toBeUndefined()
  await act(async () => {
    const input = host.querySelector<HTMLTextAreaElement>('#body')!
    input.value = 'pending'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(write).toHaveBeenCalledTimes(1)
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

const deleted = { kind: 'deleted', vaultId: 'notes', libraryId: 'notes', purgeAt: null } as const
const cases = [
  { locale: 'zh', kind: 'deleted', title: '智库已删除', text: '之后的改动不会保存。请先复制未保存的内容。' },
  { locale: 'en', kind: 'deleted', title: 'Vault deleted', text: 'Edits won’t be saved. Copy any unsaved work.' },
  { locale: 'zh', kind: 'moved', title: '智库已移至「Work」', text: '之后的改动不会保存。请先复制未保存的内容，再从智库列表重新打开。' },
  { locale: 'en', kind: 'moved', title: 'Vault moved to “Work”', text: 'Edits won’t be saved. Copy any unsaved work, then reopen the vault from the vault list.' },
] as const

function stoppedText({ locale, kind, text }: typeof cases[number], name = 'a') {
  return locale === 'zh'
    ? `${text}「${name}」没能保存（${kind === 'deleted' ? '智库已删除' : '智库已移走'}）。`
    : `${text} Couldn’t save "${name}" (${kind === 'deleted' ? 'Vault deleted' : 'Vault moved'}).`
}

it.each(cases)('uses the $kind instructions when the vault stops accepting writes before the error ($locale)', async (row) => {
  const { locale, kind } = row
  setLocaleGlobal(locale)
  mount()
  if (kind === 'deleted') await failSave()
  else act(() => {
    emitCloudLibraryState(moved)
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect(saveWarning()?.text).toBe(stoppedText(row))
})

it.each(cases)('updates the visible notification and editor bar when $kind follows a failed write ($locale)', async (row) => {
  const { locale, kind, title, text } = row
  setLocaleGlobal(locale)
  await failEditorWrite()
  const retry = locale === 'zh'
    ? '「a」没能保存（Offline），正在自动重试。保存成功之前请不要关闭它。'
    : 'Couldn’t save "a" (Offline). Retrying automatically — keep it open until it’s saved.'
  const retryBar = locale === 'zh' ? '未保存：写入失败，正在自动重试' : 'Unsaved: the write failed and is being retried'
  expect(bar()).toBe(retryBar)
  const first = saveWarning()!
  expect(first.text).toBe(retry)
  act(() => emitCloudLibraryState(kind === 'deleted' ? deleted : moved))
  expect.soft(bar()).toBe(locale === 'zh' ? `未保存：${title}。${text}` : `Unsaved: ${title}. ${text}`)
  expect.soft(saveWarning()).toEqual({ ...first, text: stoppedText(row) })
  act(() => replaceBridge('other'))
  expect(bar()).toBe(retryBar)
  act(() => {
    emitCloudLibraryState({ kind: 'open', vaultId: 'other', libraryId: 'other' })
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect(saveWarning()?.text).toBe(retry)
  expect(useNotifications.getState().items.find((n) => n.id === first.id)?.text).toBe(stoppedText(row))
})

it.each(cases)('updates the queued phone warning for $kind before it reaches the screen ($locale)', (row) => {
  vi.useFakeTimers()
  vi.stubGlobal('tangu', { cloudWeb: true, mobile: true })
  setLocaleGlobal(row.locale)
  useNotifications.getState().setBanner(true)
  mount()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  try {
    act(() => toastSaveFailed('a.md', new Error('Offline')))
    const first = useNotifications.getState().queue[0]
    expect(first.text).toContain(row.locale === 'zh' ? '正在自动重试' : 'Retrying automatically')
    act(() => emitCloudLibraryState(row.kind === 'deleted' ? deleted : moved))
    expect.soft(useNotifications.getState().queue[0]).toEqual({ ...first, text: stoppedText(row) })
  } finally { visibility.mockRestore() }
  act(() => {
    useNotifications.getState().visibilityChanged()
    vi.advanceTimersByTime(PHONE.gap)
  })
  expect(saveWarning()?.text).toBe(stoppedText(row))
})

it.each(cases)('shows one set of $kind instructions in the bottom toast after an offline failure ($locale)', (row) => {
  setLocaleGlobal(row.locale)
  useNotifications.setState({ prefs: { ...prefs, enabled: false } })
  mount()
  act(() => toastSaveFailed('a.md', new Error('Offline')))
  expect(toast()).toContain(row.locale === 'zh' ? '正在自动重试' : 'Retrying automatically')
  act(() => emitCloudLibraryState(row.kind === 'deleted' ? deleted : moved))
  expect(toast()).toContain(row.title)
  expect(toast()).toContain(row.locale === 'zh' ? '「a」没能保存' : 'Couldn’t save "a"')
  expect(toast()?.split(row.text)).toHaveLength(2)
  expect(toast()).not.toMatch(/正在自动重试|Retrying automatically/)
})

it.each(cases.filter((row) => row.kind === 'moved'))('keeps the destination name in the vault title and leads with the warning on mobile ($locale)', (row) => {
  vi.stubGlobal('tangu', { cloudWeb: true, mobile: true })
  setLocaleGlobal(row.locale)
  mount()
  const name = 'x'.repeat(60)
  act(() => {
    emitCloudLibraryState({ ...moved, to: { ...moved.to, name: 'Load failed' } })
    toastSaveFailed(`${name}.md`, new Error('Offline'))
  })
  expect(useNotifications.getState().items[0].title).toContain('Load failed')
  expect(saveWarning()?.text).toBe(stoppedText(row, name))
})

it('keeps the retry wording when a moved vault can still receive writes', async () => {
  replaceBridge('work')
  await bridge.readTextFile('a.md')
  await failEditorWrite()
  act(() => emitCloudLibraryState(moved))
  expect(useNotifications.getState().items.at(-1)?.text).toBe('后续保存请求将发往新位置。')
  expect(saveWarning()?.text).toContain('正在自动重试')
  expect(bar()).toBe('未保存：写入失败，正在自动重试')
})

it('preserves the ordinary failure in a bottom toast for a writable move', async () => {
  replaceBridge('work')
  await bridge.readTextFile('a.md')
  useNotifications.setState({ prefs: { ...prefs, enabled: false } })
  mount()
  act(() => {
    emitCloudLibraryState(moved)
    toastSaveFailed('a.md', new Error('Offline'))
  })
  expect(toast()).toContain('后续保存请求将发往新位置。')
  expect(toast()).toContain('正在自动重试')
})

it('leaves an unrelated bottom toast alone when the vault stops accepting writes', () => {
  useNotifications.setState({ prefs: { ...prefs, enabled: false } })
  mount()
  act(() => {
    toastSaveFailed('a.md', new Error('Offline'))
    useUiStore.getState().notify('Other message')
    emitCloudLibraryState(deleted)
  })
  expect(toast()).toBe('智库已删除 · 之后的改动不会保存。请先复制未保存的内容。 Other message')
})

it('updates only the active bridge after a local interlude and still merges repeat failures within it', () => {
  vi.stubGlobal('tangu', { cloudWeb: true, mobile: true })
  mount()
  act(() => toastSaveFailed('a.md', new Error('Offline')))
  const first = saveWarning()!
  Reflect.deleteProperty(window, 'amadeusCloudVaults')
  act(() => usePageStore.setState({ vaultSurface: 'local' }))
  act(() => {
    replaceBridge('work')
    usePageStore.setState({ vaultSurface: 'online' })
  })
  act(() => {
    toastSaveFailed('a.md', new Error('Offline'))
    toastSaveFailed('a.md', new Error('Offline'))
    emitCloudLibraryState({ ...deleted, vaultId: 'work', libraryId: 'work' })
  })
  const items = useNotifications.getState().items
  expect(items).toHaveLength(3)
  expect(items[0]).toEqual(first)
  expect(items[1]).toMatchObject({ text: stoppedText(cases[0]), count: 2 })
})

it.each(['all', 'system'])('keeps both warnings in the bottom toast when %s notifications are off', async (setting) => {
  useNotifications.setState({ prefs: setting === 'all' ? { ...prefs, enabled: false }
    : { ...prefs, levels: { ...prefs.levels, 'system.generic': 'off' } } })
  mount()
  await failSave()
  expect(useNotifications.getState().items).toHaveLength(0)
  expect(toast()).toContain('智库已删除')
  expect(toast()?.split('改动不会保存')).toHaveLength(2)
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
  expect(useNotifications.getState().items[0]?.text).toBe(stoppedText(cases[0]))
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
  expect(unsaved.text).toBe(stoppedText(cases[0]))
  act(() => replaceBridge('work'))
  expect(window.amadeus).toBe(shell)
  expect(useNotifications.getState().items).toEqual([unsaved])
  await failSave()
  const warning = useNotifications.getState().items.find((n) => n.level === 'error')
  expect(warning?.text).toContain('改动不会保存')
  expect(warning?.id).not.toBe(deleted.id)
  const second = saveWarning()!
  expect(second.id).not.toBe(unsaved.id)
  act(() => root.render(null))
  expect(useNotifications.getState().items).toEqual([unsaved, second])
})
