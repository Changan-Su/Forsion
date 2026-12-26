/** 切库写入泄漏防线(2026-07-24 用户实报「切到云端,本地库文件自己出现在云端库/web 端」):
 *  保存走「相对路径 + 当前根」,switchVaultSide 若先切根、后靠 loadPage 的 flushSave 落盘,
 *  旧库活动页就会原样写进新库(云侧凭空复制、再被在线同步推上服务器)。契约:
 *  ① 切根前 flush:待存内容的 savePage 必须发生在 amadeusSync.switchSide 之前;
 *  ② 切根后旧编辑器状态作废(activePage/manifest/blocks 清空),之后不得再有任何 savePage。 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { addWidgetToBoard } from '@amadeus-shared/widgetBoard'

import type { VaultInfo } from '@amadeus-shared/ipc'

const calls: string[] = []
const savePage = vi.fn(async (path: string) => {
  calls.push(`save:${path}`)
})
const switchSide = vi.fn(async () => {
  calls.push('switch')
  // 空云库:switchVaultSide 走「清编辑器」分支,不涉 loadPage(本测试聚焦保存泄漏)
  return { root: '/cloud-root', pages: [], folders: [], lastPage: null }
})

async function freshStore() {
  vi.resetModules()
  calls.length = 0
  savePage.mockClear()
  switchSide.mockClear()
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  })
  vi.stubGlobal('window', {
    amadeus: {
      savePage,
      listPages: async () => [],
      backlinks: async () => [],
    },
    amadeusSync: { switchSide },
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  return await import('./pageStore')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function desktopStartup(stage: 'list' | 'tree' = 'tree') {
  vi.resetModules()
  const ref = { kind: 'online', account: 'a'.repeat(64), vaultId: 'work', libraryId: 'work', prefix: 'Amadeus/', name: 'Work' }
  let changed!: (data: { ref: null }) => void
  let notify!: () => void
  const local = {
    activeVaultGet: async () => ({ ref, selectionVersion: 1 }),
    onlineOpened: async () => {}, activeVaultSet: vi.fn(), onOpenOnline: () => () => {},
    onActiveVaultChanged: (fn: typeof changed) => { changed = fn },
    onStructureChange: (fn: typeof notify) => { notify = fn; return () => {} },
    restoreVault: vi.fn(async (_attachOnly?: boolean): Promise<VaultInfo> => ({ root: '/Notes', pages: [], folders: [] })),
    listVaults: async () => [{ root: '/Notes', current: true, exists: true }],
    switchVault: vi.fn(async (root: string) => ({ root, pages: [], folders: [] })),
    openVault: vi.fn(async () => null), createVault: vi.fn(async () => null),
    listPages: vi.fn(async () => ['Work.md']), listFiles: vi.fn(async () => ['Work.txt']),
    listMarks: vi.fn(async () => [{ path: 'Work.md' }]),
    readTextFile: vi.fn(async (_path: string): Promise<string | null> => null), writeTextFile: vi.fn(),
  }
  let finish!: () => void
  let fail!: () => void
  const tree = vi.fn(() => new Promise<VaultInfo>((resolve, reject) => {
    finish = () => resolve({ root: 'cloud://work', pages: [], folders: [] })
    fail = () => reject(new Error('offline'))
  }))
  const cloud = { restoreVault: tree, activate: vi.fn(), listFiles: async () => ['Notes.txt'] }
  vi.doMock('../../../../../web/src/amadeus/cloudBridge', () => ({ createCloudAmadeusBridge: () => cloud }))
  vi.doMock('../../windowKind', () => ({ windowKind: () => 'main' }))
  const toast = vi.fn()
  vi.doMock('../../stores/appStore', () => ({ useApp: { getState: () => ({ toast }) } }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
    if (channel === 'vaultsync:get') return { ok: true, value: { mode: 'full', onlineCapable: true } }
    if (channel === 'vaultsync:libraries') return { ok: true, value: { list: { libraries: [{ id: 'notes', kind: 'default' }] } } }
    if (channel === 'vaultsync:openOnline') return { ok: true }
    if (stage === 'list' && channel === 'cloudvault:fetch') {
      await new Promise<void>((_, reject) => { fail = () => reject(new Error('offline')) })
    }
    return { status: 200, headers: {}, json: { libraries: [{ id: 'work', vaultId: 'work', prefix: ref.prefix }] }, accountGeneration: 'host.1' }
  })
  vi.stubGlobal('window', {
    amadeusLocal: local, amadeusSync: { switchSide, get: async () => ({ side: 'local' }) },
    tangu: { cloudInvoke: invoke, onCloudVaultEvent: () => () => {} }, addEventListener() {}, removeEventListener() {},
  })
  await import('../bridgeShell')
  const { usePageStore: store, pageStoreFor } = await import('./pageStore')
  const before = pageStoreFor('before')
  const { startDesktopOnlineVault } = await import('../desktopOnlineVault')
  const { setLocaleGlobal } = await import('../../i18n')
  setLocaleGlobal('zh')
  vi.stubGlobal('document', { body: { inert: false }, addEventListener() {}, removeEventListener() {} })
  const ready = startDesktopOnlineVault()
  await vi.waitFor(() => expect(fail).toBeDefined())
  expect(tree).toHaveBeenCalledTimes(stage === 'tree' ? 1 : 0)
  return { before, after: pageStoreFor('after'), ready, store, ref, local, cloud, invoke, toast, fail,
    selectLocal: () => changed({ ref: null }), notify: () => notify(), finish: () => finish() }
}

describe('desktop vault startup', () => {
  afterEach(() => {
    vi.doUnmock('../../../../../web/src/amadeus/cloudBridge')
    vi.doUnmock('../../windowKind')
    vi.doUnmock('../../stores/appStore')
  })

  it.each(['list', 'tree'] as const)('reads the mounted summary cards on local fallback after a %s failure', async stage => {
    const rt = await desktopStartup(stage)
    const { boardPath, useBoardWidgets } = await import('../../services/widgetPlaces')
    const path = boardPath('rail', 'zh')
    const board = addWidgetToBoard(null, path, 'Notes', { id: 'w_notes', scope: 'all' })
    if (!board.ok) throw new Error(board.error)
    rt.local.readTextFile.mockImplementation(async p => p === path ? board.text : null)
    const dom = new Window()
    Object.assign(window, { document: dom.document, HTMLIFrameElement: dom.HTMLIFrameElement })
    vi.stubGlobal('document', dom.document)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    const root = createRoot(container)
    function Rail() {
      const state = useBoardWidgets('rail')
      return state.status === 'ok' ? state.items.map(item => item.ref.id).join() : state.status
    }
    try {
      await act(async () => root.render(createElement(Rail)))
      expect(container.textContent).toBe('loading')
      expect(rt.local.readTextFile).not.toHaveBeenCalled()
      expect(rt.local.restoreVault).not.toHaveBeenCalled()
      expect(rt.local.writeTextFile).not.toHaveBeenCalled()
      await act(async () => { rt.fail(); await rt.ready })
      expect(rt.toast).toHaveBeenCalledExactlyOnceWith('现在连不上蓬洲云，「Work」打不开，先打开了这台的「Notes」。')
      expect(container.textContent).toBe('w_notes')
      expect(rt.local.readTextFile.mock.calls.filter(([p]) => p === path)).toHaveLength(1)
      expect(rt.local.writeTextFile).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      await dom.close()
    }
  })

  it('loads reminders once on the resolved local vault without publishing an empty result', async () => {
    const rt = await desktopStartup()
    const { useMdMarkStore } = await import('./mdMarkStore')
    const first = useMdMarkStore.getState().load()
    const second = useMdMarkStore.getState().load()
    await Promise.resolve()
    expect(useMdMarkStore.getState().ready).toBe(false)
    expect(rt.local.listMarks).not.toHaveBeenCalled()
    rt.selectLocal()
    rt.finish()
    await Promise.all([rt.ready, first, second])
    expect(rt.local.listMarks).toHaveBeenCalledOnce()
    expect(useMdMarkStore.getState()).toMatchObject({ marks: [{ path: 'Work.md' }], ready: true })
  })

  it('shares the pending mount with both panes and switches from the real online identity to local', async () => {
    const rt = await desktopStartup()
    const opening = rt.store.getState().onlineVaultOpening
    expect(opening).toBeInstanceOf(Promise)
    for (const pane of [rt.before, rt.after]) {
      expect(pane.getState().onlineVaultOpening).toBe(opening)
      expect(pane.getState().vaultLoading).toBe(true)
    }
    const mounts: unknown[] = []
    const off = rt.store.subscribe((s, p) => { if (s.vaultRoot !== p.vaultRoot) mounts.push([s.vaultRoot, s.onlineVault]) })
    const request = rt.after.getState().switchVaultSide('local')
    expect(rt.local.switchVault).not.toHaveBeenCalled()
    rt.finish()
    await Promise.all([rt.ready, request])
    off()
    expect(mounts).toEqual([['cloud://work', rt.ref], ['/Notes', null]])
    expect(rt.local.switchVault).toHaveBeenCalledExactlyOnceWith('/Notes')
    for (const pane of [rt.before, rt.after]) {
      expect(pane.getState()).toMatchObject({ vaultRoot: '/Notes', onlineVaultOpening: undefined, vaultLoading: false })
    }
    rt.before.setState({ vaultLoading: true })
    expect(rt.after.getState().vaultLoading).toBe(false)
  })

  it('waits to request the default online library even when another online library is mounting', async () => {
    const rt = await desktopStartup()
    const request = rt.store.getState().switchVaultSide('cloud')
    await Promise.resolve()
    expect(rt.invoke).not.toHaveBeenCalledWith('vaultsync:libraries', {})
    rt.finish()
    await Promise.all([rt.ready, request])
    expect(rt.store.getState().onlineVault).toEqual(rt.ref)
    expect(rt.invoke).toHaveBeenCalledWith('vaultsync:openOnline', { libraryId: 'notes' })
    expect(rt.invoke.mock.calls.filter(([channel]) => channel === 'vaultsync:libraries')).toHaveLength(1)
  })

  it('keeps the parked bridge private through attach-only restore and ignores a superseded root', async () => {
    const rt = await desktopStartup()
    const event = vi.fn()
    const off = window.amadeus!.onStructureChange!(event)
    let attach!: () => void
    rt.local.restoreVault.mockImplementationOnce(() => new Promise(resolve => {
      attach = () => resolve({ root: '/Stale', pages: [], folders: [] })
    }))
    const mounts: string[] = []
    const stop = rt.store.subscribe((s, p) => { if (s.vaultRoot && s.vaultRoot !== p.vaultRoot) mounts.push(s.vaultRoot) })
    rt.selectLocal()
    rt.finish()
    await vi.waitFor(() => expect(rt.local.restoreVault).toHaveBeenCalledExactlyOnceWith(true))
    rt.notify()
    expect(event).not.toHaveBeenCalled()
    expect(() => window.amadeus!.listPages()).toThrow('vault-scope-changed')
    expect(() => window.amadeus!.writeTextFile('Notes.md', '')).toThrow('vault-scope-changed')
    expect(rt.local.writeTextFile).not.toHaveBeenCalled()
    rt.selectLocal()
    attach()
    await rt.ready
    expect(mounts).toEqual(['/Notes'])
    expect(rt.store.getState().files).toEqual(['Work.txt'])
    expect(rt.cloud.activate).not.toHaveBeenCalled()
    rt.notify()
    expect(event).toHaveBeenCalledOnce()
    stop()
    off()
  })

  it('waits for the local fallback before opening, creating or reselecting its root', async () => {
    const rt = await desktopStartup()
    const s = rt.store.getState()
    const requests = [s.openVault(), s.createLocalVault('Work'), s.switchLocalVault('/Notes'), s.initVaultSide()]
    expect(rt.local.openVault).not.toHaveBeenCalled()
    expect(rt.local.createVault).not.toHaveBeenCalled()
    rt.selectLocal()
    rt.finish()
    await Promise.all([rt.ready, ...requests])
    expect(rt.local.openVault).toHaveBeenCalledOnce()
    expect(rt.local.createVault).toHaveBeenCalledExactlyOnceWith('Work')
    expect(rt.local.switchVault).not.toHaveBeenCalled()
  })

  it('keeps an unreadable local configuration unknown after the online open fails', async () => {
    const rt = await desktopStartup()
    rt.local.restoreVault.mockRejectedValue(new Error('amadeus-config-unreadable'))
    window.amadeusLocal!.onlineOpened = vi.fn(async (ref) => { if (ref) throw Error('offline') })
    rt.finish()
    await rt.ready
    expect(rt.store.getState()).toMatchObject({ vaultRoot: null, vaultRestoreFailed: true, vaultRestoreError: 'amadeus-config-unreadable' })
    expect(rt.local.activeVaultSet).not.toHaveBeenCalled()
    expect(rt.local.writeTextFile).not.toHaveBeenCalled()
  })
})

describe('pageStore.switchVaultSide 写入泄漏防线', () => {
  it('a failed embedded database save cancels the root switch', async () => {
    const { usePageStore: store } = await freshStore()
    const { useDbStore } = await import('./dbStore')
    store.setState({ vaultSide: 'local', vaultRoot: '/local-root', activePage: 'private.md' })
    const flush = vi.spyOn(useDbStore.getState(), 'flushAll').mockRejectedValueOnce(new Error('Database disk full'))
    await store.getState().switchVaultSide('cloud')
    expect(flush).toHaveBeenCalledWith(true)
    expect(switchSide).not.toHaveBeenCalled()
    expect(store.getState().vaultRoot).toBe('/local-root')
    expect(store.getState().activePage).toBe('private.md')
    expect(store.getState().error).toContain('Database disk full')
    flush.mockRestore()
  })

  it('strict account flush rejects a failed save, preserves edits and allows retry', async () => {
    const { usePageStore: store, flushAllScopes } = await freshStore()
    store.setState({ vaultRoot: '/local-root', activePage: 'private.md', manifest: { blocks: {} } as never, blocks: {} })
    store.getState()._commit({ blocks: {} } as never)
    savePage.mockRejectedValueOnce(new Error('Disk full'))
    await expect(flushAllScopes(true)).rejects.toThrow('Disk full')
    expect(store.getState().activePage).toBe('private.md')
    expect(store.getState().manifest).not.toBeNull()
    await expect(flushAllScopes(true)).resolves.toBeUndefined()
    expect(savePage).toHaveBeenCalledTimes(2)
  })

  it('unrelated historical UI errors do not block an otherwise successful account flush', async () => {
    const { usePageStore: store, flushAllScopes } = await freshStore()
    store.setState({ vaultRoot: '/local-root', activePage: 'private.md', error: 'Link lookup failed' })
    await expect(flushAllScopes(true)).resolves.toBeUndefined()
    expect(savePage).not.toHaveBeenCalled()
  })

  it('待存内容先在旧根落盘(savePage 先于 switchSide),切根后绝无再写', async () => {
    vi.useFakeTimers()
    const { usePageStore: store } = await freshStore()
    // 灌入「本地库开着一页」的编辑态
    store.setState({
      vaultSide: 'local',
      vaultRoot: '/local-root',
      activePage: 'local-note.md',
      manifest: { blocks: {} } as never,
      blocks: { b1: { content: 'hello' } } as never,
      pages: ['local-note.md'],
    })
    // 触发一次结构提交 → 挂 400ms 防抖保存(dirty 状态)
    store.getState()._commit({ blocks: {} } as never)
    expect(calls).toEqual([]) // 防抖中,尚未落盘

    await store.getState().switchVaultSide('cloud')

    // ① 顺序:旧根落盘先于切根
    expect(calls).toEqual(['save:local-note.md', 'switch'])
    // ② 旧编辑器状态作废
    const s = store.getState()
    expect(s.vaultSide).toBe('cloud')
    expect(s.activePage).toBeNull()
    expect(s.manifest).toBeNull()
    expect(s.blocks).toEqual({})
    // ③ 残余定时器/微任务全部跑完,不得再有任何写
    await vi.advanceTimersByTimeAsync(2000)
    expect(savePage).toHaveBeenCalledTimes(1)
  })

  it('无待存内容时切根不产生任何写', async () => {
    const { usePageStore: store } = await freshStore()
    store.setState({ vaultSide: 'local', vaultRoot: '/local-root', activePage: 'a.md', pages: ['a.md'] })
    await store.getState().switchVaultSide('cloud')
    expect(calls).toEqual(['switch'])
    expect(savePage).not.toHaveBeenCalled()
  })

  // 分屏(2026-07-29 用户实报「切换本地和云端有时候会造成残留的页面存到本地」):
  // 每个面板一份 store + 一个防抖定时器,只护住发起切换的那一份 = 隔壁面板的旧库笔记
  // 在根换掉之后才落盘,凭空出现在新库里。
  it('分屏:另一半屏的待存内容也在旧根落盘,切根后一并作废', async () => {
    vi.useFakeTimers()
    const mod = await freshStore()
    const store = mod.usePageStore
    store.setState({
      vaultSide: 'local',
      vaultRoot: '/local-root',
      activePage: 'a.md',
      manifest: { blocks: {} } as never,
      blocks: { b1: { content: 'x' } } as never,
      pages: ['a.md', 'b.md'],
    })
    store.getState()._commit({ blocks: {} } as never) // 主面板挂上防抖
    const other = mod.pageStoreFor('leaf-2') // 另一半屏
    other.setState({
      activePage: 'b.md',
      manifest: { blocks: {} } as never,
      blocks: { b2: { content: 'y' } } as never,
    })
    other.getState()._commit({ blocks: {} } as never) // 它也挂上防抖
    expect(calls).toEqual([])

    await store.getState().switchVaultSide('cloud')

    // ① 两份都在【旧根】落了盘,且都先于切根
    expect(calls.indexOf('switch')).toBe(2)
    expect(calls.slice(0, 2).sort()).toEqual(['save:a.md', 'save:b.md'])
    // ② 隔壁面板的编辑器状态也作废了
    expect(other.getState().activePage).toBeNull()
    expect(other.getState().blocks).toEqual({})
    // ③ 残余定时器跑完,不得再有任何写
    await vi.advanceTimersByTimeAsync(2000)
    expect(savePage).toHaveBeenCalledTimes(2)
  })
})
