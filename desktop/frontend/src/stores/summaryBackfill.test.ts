// @vitest-environment happy-dom
// Tangu 右栏缺省展开(12-19 用户定):新建 / 重置布局一律展开停在概览;升级用户第一次还原已存布局时补展开一次。
// 走真 dockview + 真 setActiveSpace / tryRestoreLayout,不只测判定函数。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDockview, type DockviewApi } from 'dockview-core'
import { getActiveSpace, registerSpace, registerView, spaceLayoutName, unregisterView, useSpaceStore } from '@lcl/engine'
import { attachLayoutCoordinator, tryRestoreLayout, liveLayoutOwner, useWorkspace } from '@lcl/engine/dockviewStore'
import { runRestoredHook } from '@lcl/engine/spaceRegistry'
import { loadNamedLayout, saveNamedLayout } from '@lcl/engine/layoutPersist'
import { registerSpaces } from '../spaces'
import { SUMMARY_VIEW, backfillSummaryOpen, decideSummaryMoved, readSummaryMoved, readSummaryOpened } from './summaryHost'

vi.mock('../components/SpaceAppearancePanel', () => ({ SpaceAppearancePanel: () => null }))
vi.mock('../objects/install', () => ({ installObjectLayer: vi.fn() }))
vi.mock('../views/agentProfileNav', () => ({ openAgentsSpace: vi.fn(), trackChatActivations: () => () => {} }))

const ws = useWorkspace.getState
/** 补展开推到下一个宏任务(等右栏规则对账先跑完),断言前等一拍。 */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const types = ['chat', 'workspace', SUMMARY_VIEW, 'tangu-details', 'outline', 'other-main']
let api: DockviewApi
let layout: ReturnType<typeof attachLayoutCoordinator>
let canvas: HTMLElement, viewport: HTMLElement

function mount(): void {
  viewport = document.createElement('div'); canvas = document.createElement('div')
  viewport.append(canvas); document.body.append(viewport)
  Object.defineProperty(viewport, 'clientWidth', { value: 1500, configurable: true })
  Object.defineProperty(viewport, 'clientHeight', { value: 800, configurable: true })
  api = createDockview(canvas, { defaultRenderer: 'always', disableAutoResizing: true, createComponent: () => ({ element: document.createElement('div'), init() {} }) })
  api.layout(1500, 800)
  ws().setApi(api)
  ws().setDefaultBuilder(() => getActiveSpace()?.build()) // 同 bootstrapEngine.buildDefaultLayout
  layout = attachLayoutCoordinator(api, viewport, canvas)
}
function unmount(): void {
  layout?.dispose(); api?.dispose()
  useWorkspace.setState({ api: null, mainTabs: [] })
  document.body.replaceChildren()
}
const rightFront = (): string | undefined => {
  const p = api.panels.find((x) => x.params?.__loc === 'right' && x.group.activePanel?.id === x.id)
  return p?.params?.__type as string | undefined
}
/** 在 Tangu 里摆一份布局并存进它的命名槽:右栏开着(前台 `front`)或收着。 */
function saveTangu(open: boolean, front?: string): void {
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  ws().resetLayout()
  if (front) ws().showSideView('right', front)
  if (!open && ws().rightVisible) ws().toggleSidebar('right')
  ws().saveNamed(spaceLayoutName('tangu'))
}

beforeEach(() => {
  localStorage.clear()
  decideSummaryMoved() // 启动早期那次判定(registerTanguViews);这里 = 新装
  for (const type of types) registerView({ type, displayName: type, singleton: type !== 'workspace' && type !== 'chat', factory: () => null })
  useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [] })
  registerSpaces()
  registerSpace({ id: 'other', name: 'Other', sidebarDefaults: { left: [], right: [] }, build() { ws().openView('other-main', {}, 'main') } })
  mount()
  layout.initialize()
})
afterEach(() => { unmount(); types.forEach(unregisterView); vi.unstubAllGlobals() })

/** 模拟「上一版跑过」:存档布局已在,两个一次性键回到本版第一次启动前的样子。 */
function asUpgrade(): void {
  localStorage.removeItem('forsion.summaryOpened.v1')
  localStorage.setItem('forsion.summaryMoved.v1', 'pending')
  decideSummaryMoved()
}

it('新装:没存过布局 → 不补展开(记 done),新建布局本身展开停在概览', () => {
  expect(readSummaryOpened()).toBe('done')
  expect(readSummaryMoved()).toBe('fresh')
  ws().resetLayout()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe(SUMMARY_VIEW)
  expect(ws().rightTabs.map(t => t.type)).toEqual([SUMMARY_VIEW])
  expect(readSummaryMoved()).toBe('done') // 新装的「不提示」结论用掉
})

// 原默认组从 Space 配置直接展开，标签不带规则标记。
async function restoreFourTabs({ collapsed = false, front = SUMMARY_VIEW, closeSummary = false, mode = 'files', tagged = false } = {}) {
  ws().resetLayout()
  ws().openView('tangu-details', {}, 'right')
  ws().openView('workspace', { mode, ...(tagged ? { __by: 'rule' } : {}) }, 'right')
  ws().openView('outline', {}, 'right')
  if (closeSummary) ws().closeLeaf(api.getPanel(SUMMARY_VIEW)!.id)
  api.getPanel(front)!.api.setActive()
  if (collapsed) ws().toggleSidebar('right')
  useSpaceStore.getState().setActiveSpace('other')
  const name = spaceLayoutName('tangu')
  const saved = loadNamedLayout(name)!
  saved.sidebars.right.rule = 'tangu-summary|tangu-details|workspace|outline'
  saveNamedLayout(name, saved)
  useSpaceStore.getState().setActiveSpace('tangu')
  await flush()
}

it.each([false, true])('恢复未改动的四个默认标签只留下概览，收起状态为 %s', async collapsed => {
  await restoreFourTabs({ collapsed })
  expect(ws().rightVisible).toBe(!collapsed)
  if (collapsed) ws().toggleSidebar('right')
  expect(ws().rightTabs.map(t => t.type)).toEqual([SUMMARY_VIEW])
})

it.each([false, true])('恢复旧布局时保留详情前台，尊重概览的关闭状态 %s', async closeSummary => {
  await restoreFourTabs({ front: 'tangu-details', closeSummary })
  expect(rightFront()).toBe('tangu-details')
  expect(ws().rightTabs.some(t => t.type === SUMMARY_VIEW)).toBe(!closeSummary)
})

it('收起后重启，保留停放在详情的旧布局', async () => {
  await restoreFourTabs({ collapsed: true, front: 'tangu-details' })
  ws().toggleSidebar('right')
  expect(rightFront()).toBe('tangu-details')
  expect(ws().rightTabs).toHaveLength(4)
})

it.each([false, true])('改过档位的工作区不再随规则关闭，收起状态为 %s', async collapsed => {
  await restoreFourTabs({ mode: 'notes', tagged: true, collapsed })
  if (collapsed) ws().toggleSidebar('right')
  registerView({ type: 'chat', displayName: 'chat', rightExtras: () => [{ type: 'other-main', params: {} }], factory: () => null })
  ws().applyRightRules()
  const files = api.panels.find(p => p.params?.__loc === 'right' && p.params?.__type === 'workspace')
  expect(files?.params?.mode).toBe('notes')
  expect(files?.params?.__by).toBeUndefined()
})

it('升级、右栏收着:第一次切进 Tangu 补展开一次、停在概览,提示记成看过', async () => {
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  expect(readSummaryOpened()).toBe('pending')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe(SUMMARY_VIEW)
  expect(readSummaryOpened()).toBe('done')
  expect(readSummaryMoved()).toBe('done')
})

/** 把 Tangu 存档改成概览上线(#1443)前的样子:组键、暂存、Dockview 里都没有概览;前台停在大纲。同 check:rightrules 第 9 步。 */
function ageTangu(): void {
  const name = spaceLayoutName('tangu')
  const b = loadNamedLayout(name) as unknown as { sidebars: { right: { rule?: string; stash: Array<{ type: string }> } }; dockview: { panels: Record<string, { params?: { __loc?: string; __type?: string } }>; grid?: { root: unknown } } }
  const rr = b.sidebars.right
  rr.rule = 'tangu-details|workspace|outline'
  rr.stash = rr.stash.filter((v) => v.type !== SUMMARY_VIEW)
  const gone = new Set(Object.entries(b.dockview.panels).filter(([, p]) => p.params?.__type === SUMMARY_VIEW).map(([id]) => id))
  for (const id of gone) delete b.dockview.panels[id]
  const walk = (n: { data?: unknown } | undefined): void => {
    if (!n) return
    if (Array.isArray(n.data)) (n.data as Array<{ data?: unknown }>).forEach(walk)
    else if (n.data && typeof n.data === 'object' && Array.isArray((n.data as { views?: string[] }).views)) {
      const d = n.data as { views: string[]; activeView?: string }
      d.views = d.views.filter((id) => !gone.has(id))
      if (!d.activeView || gone.has(d.activeView)) d.activeView = d.views.find((id) => b.dockview.panels[id]?.params?.__type === 'outline') ?? d.views[0]
    }
  }
  walk(b.dockview.grid?.root as { data?: unknown })
  saveNamedLayout(name, b as never)
}

it('升级、概览上线前的老存档(右栏收着):补展开后概览补在组首、停在前台', async () => {
  saveTangu(false, 'outline')
  useSpaceStore.getState().setActiveSpace('other')
  ageTangu()
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe(SUMMARY_VIEW)
  const right = api.panels.filter((p) => p.params?.__loc === 'right')
  expect(right[0]?.group.panels.map(p => p.params?.__type)).toEqual([SUMMARY_VIEW, 'outline'])
})

it('升级、右栏本来开着:不动开合也不换前台标签', async () => {
  saveTangu(true, 'tangu-details')
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe('tangu-details')
  expect(readSummaryOpened()).toBe('done')
  expect(readSummaryMoved()).toBe('pending') // 没替他展开:提示照旧(概览不在前台时出)
})

it('第二次进来不再展开:补展开后用户收起,来回切 Space 还是收着', async () => {
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(true)
  ws().toggleSidebar('right')
  useSpaceStore.getState().setActiveSpace('other')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
})

it('存档解析不了 = 不知道:不展开', async () => {
  localStorage.clear()
  localStorage.setItem('tangu2_layout:broken', '{not json')
  decideSummaryMoved()
  expect(readSummaryOpened()).toBe('unknown')
  localStorage.removeItem('tangu2_layout:broken')
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
})

it('localStorage 读不了:不展开、不抛', async () => {
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
  const real = globalThis.localStorage
  vi.stubGlobal('localStorage', { ...real, getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, key: () => null, length: 0 })
  expect(() => backfillSummaryOpen()).not.toThrow(); await flush()
  expect(ws().rightVisible).toBe(false)
})

it('写不进 done 就不展开(否则每次启动都展开)', async () => {
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  ws().toggleSidebar('right')
  localStorage.setItem('forsion.summaryOpened.v1', 'pending')
  const real = globalThis.localStorage
  vi.stubGlobal('localStorage', { getItem: (k: string) => real.getItem(k), setItem: () => { throw new Error('quota') }, key: (i: number) => real.key(i), get length() { return real.length } })
  backfillSummaryOpen(); await flush()
  expect(ws().rightVisible).toBe(false)
})

it('重置布局:Tangu 一律右栏展开停在概览(升级用户收着的存档也一样)', () => {
  saveTangu(false)
  asUpgrade()
  ws().resetLayout()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe(SUMMARY_VIEW)
})

it('冷启动还原(onReady 那一路:tryRestoreLayout + restored 钩子)同样补展开一次', async () => {
  saveTangu(false)
  ws().saveCurrent()
  asUpgrade()
  unmount(); mount()
  expect(tryRestoreLayout(api)).toBe(true)
  expect(ws().rightVisible).toBe(false)
  runRestoredHook(liveLayoutOwner())
  layout.initialize(); await flush()
  expect(ws().rightVisible).toBe(true)
  expect(rightFront()).toBe(SUMMARY_VIEW)
  expect(readSummaryOpened()).toBe('done')
})

it('升级后 Tangu 第一次是新建布局(没存过 Tangu 的):展开即消费,用户收起后再还原不再展开', async () => {
  localStorage.setItem('tangu2_named_layouts:other', '{"x":1}')
  asUpgrade()
  expect(readSummaryOpened()).toBe('pending')
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  ws().resetLayout()
  expect(readSummaryOpened()).toBe('done')
  ws().toggleSidebar('right')
  useSpaceStore.getState().setActiveSpace('other')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
})

it('概览被挪到主区:不展开右栏、不抢主区前台', async () => {
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  ws().resetLayout(); ws().toggleSidebar('right')
  const chat = api.panels.find((p) => p.params?.__type === 'chat')!
  api.removePanel(api.getPanel(SUMMARY_VIEW)!)
  api.addPanel({ id: 'sum-main', component: SUMMARY_VIEW, params: { __loc: 'main', __type: SUMMARY_VIEW }, position: { referencePanel: chat.id } })
  chat.api.setActive()
  ws().saveNamed(spaceLayoutName('tangu'))
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
  const sum = api.panels.find((p) => p.params?.__type === SUMMARY_VIEW)!
  expect(sum.params?.__loc).toBe('main')
  expect(sum.group.activePanel?.id).not.toBe(sum.id)
})

it('右栏暂存里有还没注册的视图:这回不展开也不消费', async () => {
  saveTangu(false, 'outline')
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  unregisterView('outline')
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(false)
  expect(readSummaryOpened()).toBe('pending')
  registerView({ type: 'outline', displayName: 'outline', singleton: true, factory: () => null })
})

it('补展开不抢焦点:前台面板还是原来那格对话', async () => {
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  ws().resetLayout(); ws().toggleSidebar('right')
  api.panels.find((p) => p.params?.__type === 'chat')!.api.setActive()
  ws().saveNamed(spaceLayoutName('tangu'))
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  useSpaceStore.getState().setActiveSpace('tangu'); await flush()
  expect(ws().rightVisible).toBe(true)
  expect(api.activePanel?.params?.__loc).toBe('main')
})

it('独立窗口不判也不消费', async () => {
  saveTangu(false)
  useSpaceStore.getState().setActiveSpace('other')
  asUpgrade()
  vi.stubGlobal('location', { ...location, search: '?window=space-tangu' })
  backfillSummaryOpen(); await flush()
  expect(readSummaryOpened()).toBe('pending')
})
