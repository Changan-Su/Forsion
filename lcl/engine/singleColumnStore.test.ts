/**
 * 单列(移动/mini)布局持久化。病史:这四个方法原本是写死的 no-op —— 冷启动 `mainLeaves.length===0`
 * 就直接 buildDefault、切 Space 时 applyNamed 恒 false 落到 resetLayout,于是**每次进 app / 每次进
 * Space 都是一张新页**,用户实报「移动端进去每次都是 new 的页面」。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useWorkspace, adoptSingleColumnLayoutCold, clearSingleColumnLayouts, restoreSingleColumnLayout, setAfterLayoutHook, mainOpenCount } from './singleColumnStore'
import { beginNavSpace, finishNavSpace } from './navStore'
import { registerView } from './viewRegistry'

const EMPTY = {
  mainLeaves: [], leftLeaves: [], rightLeaves: [],
  activeMainId: null, leftActiveId: null, rightActiveId: null,
  leftVisible: false, rightVisible: false, focusedChatLeafId: null,
  wideMode: false, leftDocked: false, sidebarDefaults: { left: [], right: [] }, defaultBuilder: null,
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  for (const t of ['chat', 'note', 'files']) registerView({ type: t, displayName: () => t, factory: () => null })
  useWorkspace.setState(EMPTY)
})

/** 造一份「两个主标签,激活第二个」的现场。 */
function seed(): void {
  useWorkspace.getState().openView('chat', { sessionId: 's1' }, 'main')
  useWorkspace.getState().openView('note', { path: 'a.md' }, 'main', { newTab: true })
  useWorkspace.getState().openView('files', {}, 'left')
}

describe('单列布局持久化', () => {
  it('存 → 清空 → 还原:主区标签、参数、激活项都回来', () => {
    seed()
    const activeBefore = useWorkspace.getState().activeMainId
    useWorkspace.getState().saveCurrent()

    useWorkspace.setState(EMPTY)
    expect(restoreSingleColumnLayout()).toBe(true)

    const s = useWorkspace.getState()
    expect(s.mainLeaves.map((r) => r.type)).toEqual(['chat', 'note'])
    expect(s.mainLeaves[1].params).toEqual({ path: 'a.md' })
    expect(s.activeMainId).toBe(activeBefore)
    expect(s.leftLeaves.map((r) => r.type)).toEqual(['files'])
    expect(s.mainTabs.find((t) => t.active)?.type).toBe('note') // refreshTabs 也补跑了
  })

  it('抽屉开合不还原(单列侧栏是全屏浮层,一进 app 不该先看到它)', () => {
    seed()
    useWorkspace.getState().toggleSidebar('left')
    expect(useWorkspace.getState().leftVisible).toBe(true)
    useWorkspace.getState().saveCurrent()

    useWorkspace.setState(EMPTY)
    restoreSingleColumnLayout()
    expect(useWorkspace.getState().leftVisible).toBe(false)
    expect(useWorkspace.getState().leftLeaves.map((r) => r.type)).toEqual(['files']) // 内容还在,打开就有
  })

  it('视图已下线的 leaf 逐个剔除,不整份丢(端间差异:Tangu Web 没有 amadeus-*)', () => {
    seed()
    useWorkspace.setState({ mainLeaves: [...useWorkspace.getState().mainLeaves, { id: 'ghost#1', type: 'ghost', loc: 'main', params: {}, title: 'ghost' }] })
    useWorkspace.getState().saveCurrent()

    useWorkspace.setState(EMPTY)
    expect(restoreSingleColumnLayout()).toBe(true)
    expect(useWorkspace.getState().mainLeaves.map((r) => r.type)).toEqual(['chat', 'note'])
  })

  it('激活项指向已剔除的 leaf 时回落到最后一个,不留悬空 id', () => {
    useWorkspace.getState().openView('chat', {}, 'main')
    useWorkspace.setState({
      mainLeaves: [...useWorkspace.getState().mainLeaves, { id: 'ghost#1', type: 'ghost', loc: 'main', params: {}, title: 'g' }],
      activeMainId: 'ghost#1',
    })
    useWorkspace.getState().saveCurrent()

    useWorkspace.setState(EMPTY)
    restoreSingleColumnLayout()
    expect(useWorkspace.getState().activeMainId).toBe('chat#1')
  })

  // Codex 评审 2026-08-13:isBlob 只查三个桶是不是数组,桶里塞 null / 少字段就会在 knownLeaves
  // 里 `r.type` 抛错 —— 而 restoreSingleColumnLayout 外面没有 catch,壳会进错误边界而不是回落默认。
  it('结构损坏的存档不抛错,坏 leaf 逐个剔掉', () => {
    const bad = [null, 42, { type: 'chat' }, { id: 'x#1', type: 'chat', loc: 'main', params: null }, { id: 'ok#1', type: 'chat', loc: 'main', params: {}, title: 'ok' }]
    localStorage.setItem('lcl_sc_layout_v1', JSON.stringify({ v: 1, main: bad, left: [null], right: [], activeMainId: null, leftActiveId: null, rightActiveId: null }))
    expect(() => restoreSingleColumnLayout()).not.toThrow()
    expect(useWorkspace.getState().mainLeaves.map((r) => r.id)).toEqual(['ok#1'])
    expect(useWorkspace.getState().leftLeaves).toEqual([])
  })

  it('整份坏掉(主区一个都不剩)→ false,调用方去 buildDefault', () => {
    localStorage.setItem('lcl_sc_layout_v1', JSON.stringify({ v: 1, main: [null, { nope: 1 }], left: [], right: [], activeMainId: null, leftActiveId: null, rightActiveId: null }))
    expect(restoreSingleColumnLayout()).toBe(false)
  })

  it('首启 / 存过但主区全没了 → false,调用方去 buildDefault', () => {
    expect(restoreSingleColumnLayout()).toBe(false)
    useWorkspace.getState().saveCurrent() // 空现场
    expect(restoreSingleColumnLayout()).toBe(false)
  })

  it('命名布局(每-Space 槽)独立成对存取', () => {
    seed()
    useWorkspace.getState().saveNamed('space:tangu')
    expect(useWorkspace.getState().namedLayouts()).toEqual(['space:tangu'])

    useWorkspace.setState(EMPTY)
    useWorkspace.getState().openView('chat', {}, 'main')
    useWorkspace.getState().saveNamed('space:amadeus')

    expect(useWorkspace.getState().applyNamed('space:tangu')).toBe(true)
    expect(useWorkspace.getState().mainLeaves.map((r) => r.type)).toEqual(['chat', 'note'])
    expect(useWorkspace.getState().applyNamed('space:nope')).toBe(false) // 没存过 → 调用方 resetLayout
  })
})

describe('afterLayout 钩子(两级导航据此落回列表层)', () => {
  it('布局整份换新(还原 / 命名布局 / 重置 / 关掉最后一个主区视图)各调一次;普通开视图不调', () => {
    let calls = 0
    setAfterLayoutHook(() => { calls++ })
    try {
      registerView({ type: 'home', displayName: () => 'home', factory: () => null })
      seed()
      useWorkspace.getState().saveCurrent()
      useWorkspace.getState().saveNamed('space:a')
      expect(calls).toBe(0) // openView / 存盘不算换布局

      useWorkspace.setState(EMPTY)
      expect(restoreSingleColumnLayout()).toBe(true)
      expect(calls).toBe(1)
      expect(useWorkspace.getState().applyNamed('space:a')).toBe(true)
      expect(calls).toBe(2)
      expect(useWorkspace.getState().applyNamed('space:nope')).toBe(false) // 没换成 → 不调(调用方接着 resetLayout)
      expect(calls).toBe(2)
      useWorkspace.getState().resetLayout()
      expect(calls).toBe(3)

      const only = useWorkspace.getState().openView('chat', {}, 'main')!
      useWorkspace.getState().closeLeaf(only.id) // 最后一个主区视图 → 就地变 home 空态
      expect(useWorkspace.getState().mainLeaves.map((r) => r.type)).toEqual(['home'])
      expect(calls).toBe(4)
    } finally { setAfterLayoutHook(null) }
  })
})

describe('原地换视图(replaceViewsOfType,插件 ctx.replaceView 的单列半身)', () => {
  it('抽屉里收着的也照换、不替用户打开抽屉;sidebarDefaults 跟着换;目标没注册就不动', () => {
    seed()
    useWorkspace.getState().setSidebarDefaults({ left: [{ type: 'files', params: {} }], right: [] })
    const id = useWorkspace.getState().leftLeaves[0].id
    expect(useWorkspace.getState().replaceViewsOfType('files', 'note', { path: 'b.md' })).toBe(1)
    const s = useWorkspace.getState()
    expect(s.leftLeaves.map((r) => [r.id, r.type, r.params])).toEqual([[id, 'note', { path: 'b.md' }]])
    expect(s.leftVisible).toBe(false)
    expect(s.sidebarDefaults.left).toEqual([{ type: 'note', params: { path: 'b.md' } }])
    expect(useWorkspace.getState().replaceViewsOfType('note', 'not-registered')).toBe(0)
    expect(useWorkspace.getState().leftLeaves[0].type).toBe('note')
  })
})

describe('宽屏并排左栏(横屏平板 / 手机):布局整份换新后有左栏视图就展开', () => {
  const FILES = { left: [{ type: 'files', params: {} }], right: [] }
  it('切 Space 落空走默认(resetLayout):宽屏展开并按缺省填;窄屏照旧收起;没有左栏视图不开空栏', () => {
    useWorkspace.setState({ wideMode: true, leftDocked: true, sidebarDefaults: FILES })
    useWorkspace.getState().setDefaultBuilder(() => useWorkspace.getState().openView('chat', {}, 'main'))
    useWorkspace.getState().resetLayout()
    expect(useWorkspace.getState().leftVisible).toBe(true)
    expect(useWorkspace.getState().leftLeaves.map((r) => r.type)).toEqual(['files'])

    useWorkspace.setState({ ...EMPTY, sidebarDefaults: FILES })
    useWorkspace.getState().resetLayout()
    expect(useWorkspace.getState().leftVisible).toBe(false)

    useWorkspace.setState({ ...EMPTY, wideMode: true, leftDocked: true })
    useWorkspace.getState().resetLayout()
    expect(useWorkspace.getState().leftVisible).toBe(false)
  })

  it('冷启动还原 / 切回存过的 Space(applySCBlob):宽屏展开,且先于 afterLayout(一页式 Space 的落点要能再收回)', () => {
    seed()
    useWorkspace.getState().saveCurrent()
    useWorkspace.setState({ ...EMPTY, wideMode: true, leftDocked: true })
    let seen: boolean | null = null
    setAfterLayoutHook(() => { seen = useWorkspace.getState().leftVisible })
    try { expect(restoreSingleColumnLayout()).toBe(true) } finally { setAfterLayoutHook(null) }
    expect(useWorkspace.getState().leftVisible).toBe(true)
    expect(useWorkspace.getState().leftLeaves.map((r) => r.type)).toEqual(['files'])
    expect(seen).toBe(true)
  })

  it('a narrow landscape overlay closes after a selection without replacing the selected leaf', () => {
    seed()
    const ws = useWorkspace.getState()
    const active = ws.activeMainId!
    ws.setWideMode(true, false)
    ws.toggleSidebar('left')
    expect(useWorkspace.getState().leftVisible).toBe(true)
    ws.activateLeaf(active)
    expect(useWorkspace.getState()).toMatchObject({ wideMode: true, activeMainId: active, leftVisible: false })
  })
})

// SingleColumnHost 据此判「横着的时候在主区点开过东西没有」(手机转回竖屏落在哪一层,走查 2026-11-19 g)。
describe('mainOpenCount:只数人点开的', () => {
  it('主区打开 / 就地换 / 激活各算一次;侧栏里开的不算', () => {
    const n0 = mainOpenCount()
    useWorkspace.getState().openView('chat', { sessionId: 's1' }, 'main')
    useWorkspace.getState().openView('note', { path: 'a.md' }, 'main')
    const id = useWorkspace.getState().activeMainId as string
    useWorkspace.getState().activateLeaf(id)
    useWorkspace.getState().openView('files', {}, 'left')
    expect(mainOpenCount() - n0).toBe(3)
  })
  it('重置布局时默认布局开出来的不算(Codex 评审:横着重置后转回去落在空编辑器上)', () => {
    useWorkspace.setState({ defaultBuilder: () => { useWorkspace.getState().openView('note', { path: 'b.md' }, 'main') } })
    const n0 = mainOpenCount()
    useWorkspace.getState().resetLayout()
    expect(useWorkspace.getState().mainLeaves.map((r) => r.type)).toEqual(['note'])
    expect(mainOpenCount()).toBe(n0)
  })
  it('切 Space 期间(布局换新连同落点)开的不算;切完再开的照算(从主页「继续」点开 = 先切再开)', () => {
    const n0 = mainOpenCount()
    beginNavSpace('home', 'amadeus')
    try { useWorkspace.getState().openView('note', { path: 'c.md' }, 'main') } finally { finishNavSpace() }
    expect(mainOpenCount()).toBe(n0)
    useWorkspace.getState().openView('note', { path: 'd.md' }, 'main')
    expect(mainOpenCount()).toBe(n0 + 1)
  })
  it('还原布局不算', () => {
    seed()
    useWorkspace.getState().saveCurrent()
    useWorkspace.setState(EMPTY)
    const n0 = mainOpenCount()
    expect(restoreSingleColumnLayout()).toBe(true)
    expect(mainOpenCount()).toBe(n0)
  })
})

describe('单列命名表的写回', () => {
  const NAMED = 'lcl_sc_named_layouts_v1'
  const CURRENT = 'lcl_sc_layout_v1'
  const BACKUP = `lcl_layout_backup:${NAMED}`

  it('原文读不出来:存、冷启动归档、重置都不写原键,原文留底', () => {
    const broken = '{"space:a":{"v":1'
    localStorage.setItem(NAMED, broken)
    seed()
    useWorkspace.getState().saveNamed('space:b')
    expect(localStorage.getItem(NAMED)).toBe(broken)
    expect(localStorage.getItem(BACKUP)).toBe(broken)

    useWorkspace.getState().saveCurrent()
    const current = localStorage.getItem(CURRENT)
    expect(current).toBeTruthy()
    adoptSingleColumnLayoutCold('b', 'c', 'b')
    expect(localStorage.getItem(NAMED)).toBe(broken)
    expect(localStorage.getItem(CURRENT)).toBe(current) // 归档没落盘,仅存的这份不动

    clearSingleColumnLayouts()
    expect(localStorage.getItem(NAMED)).toBe(broken)
    expect(localStorage.getItem(BACKUP)).toBe(broken)
  })

  it('键不存在:正常保存,不留底', () => {
    seed()
    useWorkspace.getState().saveNamed('space:b')
    expect(JSON.parse(localStorage.getItem(NAMED)!)['space:b'].main).toHaveLength(2)
    expect(localStorage.getItem(BACKUP)).toBeNull()
  })

  it('认不出的条目:存另一条之后它还原样在表里', () => {
    const odd = { v: 9, extra: [1, 2] }
    localStorage.setItem(NAMED, JSON.stringify({ 'space:odd': odd }))
    seed()
    useWorkspace.getState().saveNamed('space:b')
    const table = JSON.parse(localStorage.getItem(NAMED)!)
    expect(table['space:odd']).toEqual(odd)
    expect(table['space:b'].main).toHaveLength(2)
  })
})
