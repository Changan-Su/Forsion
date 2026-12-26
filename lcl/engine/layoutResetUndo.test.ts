/**
 * 「恢复本 Space 默认布局」的撤销(U-06):跑真 dockviewStore,Dockview 换成最小桩(同 activeMainPanel.test 先例)。
 * 真 Electron 那半(开标签 → 恢复 → 点通知里的撤销 → 标签与分屏复原)在 desktop/scripts/layout-reset.check.cjs。
 * 锁的是:
 *   ① reset 前拍快照 + 经 ribbonActions.notify 给出「撤销」动作;撤销 = 把快照原样 fromJSON 回去,侧栏开合一并还原
 *   ② 快照一次性:撤销过一次再点无效
 *   ③ 换 Space(画像键变了)/ 应用命名布局后快照作废 —— 不把别的 Space 的布局灌进来
 *   ④ 自动重置(进一个没存档的 Space 时 spaceRegistry 调的那种)不给撤销,且作废之前的快照(codex 评审 P1)
 *   ⑤ 撤销连收起侧栏的「当前项」stashActive 一起还原(codex 评审 P2)
 *   ⑥ 重置后用户第一次改了布局结构(新开标签 / 分屏)→ 快照作废、「撤销」提示收回(Codex 第一轮 C-1)
 *   ⑦ 重置后拖了主区分屏的分隔线 → 同样作废;只拖侧栏宽 / 重置自己的沉降不算(Codex 第三轮 H1-3)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'
import { namedLayoutRestorable, scheduleWorkspaceSave, tryRestoreLayout, useWorkspace } from './dockviewStore'
import { adoptSpaceLayoutCold, setActiveSpace, useSpaceStore } from './spaceRegistry'
import { loadLayout, loadNamedLayout, LAYOUT_KEY, NAMED_LAYOUTS_KEY } from './layoutPersist'
import { setRibbonActions, ribbonActions } from './ribbonRegistry'

function mkApi() {
  const loaded: unknown[] = []
  let layout: { tag: string } = { tag: 'user-layout' }
  const api = {
    panels: [] as unknown[],
    groups: [] as Array<{ panels: Array<{ id: string }> }>,
    activePanel: null,
    width: 1200,
    height: 800,
    getPanel: () => undefined,
    /** 序列化网格(layoutMetrics 读它):缺省空 branch;⑦ 里换成「左栏 | 主 1 | 主 2 | 右栏」。 */
    grid: { root: { type: 'branch', data: [] as unknown[] } } as { root: unknown },
    panelsJson: {} as Record<string, unknown>,
    clear() { layout = { tag: 'cleared' } },
    toJSON: () => ({ ...layout, grid: api.grid, panels: api.panelsJson }),
    fromJSON(j: { tag: string }) { loaded.push(j); layout = { tag: j.tag } },
  }
  useWorkspace.getState().setApi(api as unknown as DockviewApi)
  return { api, loaded }
}

afterEach(() => { setRibbonActions({ notify: undefined }) })

describe('桌面布局的交接', () => {
  const active = 'forsion_tangu_active_space'
  let disk: Map<string, string>
  let api: ReturnType<typeof mkApi>['api']
  const ws = useWorkspace.getState()
  beforeEach(() => {
    vi.useFakeTimers()
    disk = new Map([[active, 'work']])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => disk.get(key) ?? null,
      setItem: (key: string, value: string) => { disk.set(key, value) },
      removeItem: (key: string) => { disk.delete(key) },
    })
    const spaces = ['work', 'notes', 'other'].map(id => ({ id, name: id, build: vi.fn(), sidebarDefaults: { left: [], right: [] } }))
    useSpaceStore.setState({ spaces, activeSpaceId: 'work' })
    adoptSpaceLayoutCold('work', 'work')
    api = mkApi().api
    api.panelsJson = { tab: { id: 'tab', params: { label: 'latest' } } }
    ws.setDefaultBuilder(() => { api.panelsJson = {} })
    ws.setSideProfile('work', {})
    ws.saveCurrent()
  })
  afterEach(() => {
    useWorkspace.setState({ defaultBuilder: ws.defaultBuilder, sideProfileKey: null })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each(['{"space:work":', '', 'null', '[]', 'denied', 'quota'])('命名表不可读，默认布局、自动和退出保存都保留原件 (%j)', failure => {
    const current = disk.get(LAYOUT_KEY)!
    const other = { ...JSON.parse(current), space: 'other' }
    const restored = JSON.stringify({ 'space:other': other })
    const raw = failure === 'denied' ? restored : failure === 'quota' ? '{' : failure
    disk.set(NAMED_LAYOUTS_KEY, raw)
    const get = localStorage.getItem, set = localStorage.setItem
    localStorage.getItem = key => {
      if (key === NAMED_LAYOUTS_KEY && failure === 'denied') throw Error('unavailable')
      return get(key)
    }
    localStorage.setItem = (key, value) => {
      if (key.startsWith('lcl_layout_backup:') && failure === 'quota') throw Error('quota')
      set(key, value)
    }
    adoptSpaceLayoutCold('work', 'work')
    expect(tryRestoreLayout(api as unknown as DockviewApi)).toBe(false)
    api.clear()
    useWorkspace.getState().defaultBuilder?.()
    scheduleWorkspaceSave()
    vi.advanceTimersByTime(200)
    setActiveSpace('notes')
    vi.advanceTimersByTime(200)
    ws.saveCurrent()
    expect(api.toJSON().tag).toBe('cleared')
    expect(disk.get(LAYOUT_KEY)).toBe(current)
    expect(disk.get(NAMED_LAYOUTS_KEY)).toBe(raw)
    expect(disk.get(`lcl_layout_backup:${NAMED_LAYOUTS_KEY}`)).toBe(['denied', 'quota'].includes(failure) ? undefined : raw)
    localStorage.getItem = get
    localStorage.setItem = set
    disk.set(NAMED_LAYOUTS_KEY, restored)
    setActiveSpace('work')
    ws.saveCurrent()
    expect(loadNamedLayout('space:other')).toEqual(other)
    expect(loadNamedLayout('space:work')).toEqual(JSON.parse(current))
    expect(loadLayout()?.space).toBe('work')
  })

  it.each([false, true])('归档写入被忽略，只有原槽未变才补存最新标签（槽已变 %s）', changed => {
    const current = disk.get(LAYOUT_KEY)!
    disk.set(NAMED_LAYOUTS_KEY, JSON.stringify({ 'space:work': JSON.parse(current) }))
    api.panelsJson = { ...api.panelsJson, note: { id: 'new' } }
    const latest = api.toJSON()
    const set = localStorage.setItem
    localStorage.setItem = (key, value) => { if (key !== NAMED_LAYOUTS_KEY) set(key, value) }
    setActiveSpace('notes')
    vi.advanceTimersByTime(200)
    expect(disk.get(LAYOUT_KEY)).toBe(current)
    expect(loadNamedLayout('space:work')).toEqual(JSON.parse(current))
    localStorage.setItem = set
    const other = { ...JSON.parse(current), dockview: { panels: { tab: { id: 'other' } } } }
    if (changed) disk.set(NAMED_LAYOUTS_KEY, JSON.stringify({ 'space:work': other }))
    setActiveSpace('other')
    vi.advanceTimersByTime(200)
    if (changed) {
      expect(loadNamedLayout('space:work')).toEqual(other)
      expect(disk.get(LAYOUT_KEY)).toBe(current)
      expect(ws.layoutTemporary()).toBe(true)
    } else {
      expect(loadNamedLayout('space:work')?.dockview).toEqual(latest)
      expect(ws.layoutTemporary()).toBe(false)
    }
  })

  it.each(['corrupt', 'first', 'ignored'])('归档失败后切换和延时保存保留原布局，修好后能回到原标签 (%s)', (failure) => {
    const current = disk.get(LAYOUT_KEY)
    const get = localStorage.getItem, set = localStorage.setItem
    if (failure === 'corrupt') disk.set(NAMED_LAYOUTS_KEY, '{')
    let once = true
    localStorage.getItem = key => {
      if (key === NAMED_LAYOUTS_KEY && failure === 'first' && once) { once = false; throw Error('unavailable') }
      return get(key)
    }
    localStorage.setItem = (key, value) => { if (key !== NAMED_LAYOUTS_KEY || failure !== 'ignored') set(key, value) }
    setActiveSpace('notes')
    vi.advanceTimersByTime(200)
    expect(api.toJSON().tag).toBe('cleared')
    expect(disk.get(LAYOUT_KEY)).toBe(current)
    expect(disk.get(active)).toBe('work')
    localStorage.setItem = set
    disk.set(NAMED_LAYOUTS_KEY, JSON.stringify({ 'space:notes': { ...JSON.parse(current!), space: 'notes' } }))
    expect(namedLayoutRestorable('space:notes')).toBe(true)
    ws.saveCurrent()
    expect(disk.get(LAYOUT_KEY)).toBe(current)
    setActiveSpace('other')
    vi.advanceTimersByTime(200)
    expect(loadNamedLayout('space:work')).toEqual(JSON.parse(current!))
    expect(loadNamedLayout('space:notes')?.dockview).toMatchObject({ tag: 'user-layout' })
    setActiveSpace('work')
    expect(api.toJSON().tag).toBe('user-layout')
  })

  it.each(['ignored', 'denied', 'broken'])('冷启动还原落空后，默认构建和延时保存也保留原件 (%s)', (failure) => {
    if (failure === 'broken') disk.set(LAYOUT_KEY, '{')
    const current = disk.get(LAYOUT_KEY)
    const old = { ...loadLayout(), dockview: { tag: 'old' } }
    disk.set(NAMED_LAYOUTS_KEY, JSON.stringify({ 'space:work': old }))
    const get = localStorage.getItem, set = localStorage.setItem
    localStorage.getItem = key => {
      if (key === LAYOUT_KEY && failure === 'denied') throw Error('unavailable')
      return get(key)
    }
    localStorage.setItem = (key, value) => { if (key !== NAMED_LAYOUTS_KEY || failure !== 'ignored') set(key, value) }
    adoptSpaceLayoutCold('work', 'notes')
    ws.setSideProfile('notes', {})
    expect(tryRestoreLayout(api as unknown as DockviewApi)).toBe(false)
    api.clear()
    useWorkspace.getState().defaultBuilder?.()
    scheduleWorkspaceSave()
    vi.advanceTimersByTime(200)
    expect(disk.get(LAYOUT_KEY)).toBe(current)
    if (failure === 'broken') expect(disk.get(`lcl_layout_backup:${LAYOUT_KEY}`)).toBe(current)
  })

  it('手动应用失败不阻止原布局继续保存，临时布局须等显式重置后再保存', () => {
    disk.set(NAMED_LAYOUTS_KEY, '{')
    expect(ws.applyNamed('Notes')).toBe(false)
    api.panelsJson = { edit: { id: 'edit' } }
    ws.saveCurrent()
    expect(loadLayout()?.dockview).toMatchObject({ panels: api.panelsJson })
    setActiveSpace('notes')
    expect(ws.saveNamed('Notes')).toBe(false)
    expect(ws.namedLayouts()).toBeNull()
    disk.set(NAMED_LAYOUTS_KEY, '{}')
    ws.resetLayout({ undoable: true })
    vi.advanceTimersByTime(200)
    expect(loadLayout()?.space).toBe('notes')
    expect(disk.get(active)).toBe('notes')
    expect(ws.saveNamed('Notes')).toBe(true)
    expect(loadNamedLayout('space:work')?.dockview).toMatchObject({ panels: { edit: { id: 'edit' } } })
  })

  it.each(['missing', 'throws'])('目标无法还原时，切走也不覆盖该槽 (%s)', (failure) => {
    const bad = { ...loadLayout(), space: 'notes', dockview: failure === 'missing' ? undefined : api.toJSON() }
    disk.set(NAMED_LAYOUTS_KEY, JSON.stringify({ 'space:notes': bad }))
    api.fromJSON = () => { throw Error('unreadable') }
    setActiveSpace('notes')
    vi.advanceTimersByTime(200)
    setActiveSpace('other')
    expect(JSON.parse(disk.get(NAMED_LAYOUTS_KEY)!)['space:notes']).toEqual(JSON.parse(JSON.stringify(bad)))
  })
})

describe('resetLayout 的撤销', () => {
  it('手动恢复默认清掉当前 Space 的尺寸，撤销还原；自动重建保留用户尺寸', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
    })
    try {
      mkApi()
      const widths = { left: 606, right: 380, bottom: 260 }
      const saved = JSON.stringify({ left: 606, right: 380, bottomH: 260 })
      values.set('lcl.sideWidth2.home', saved)
      values.set('lcl.sideWidth2.calendar', '{"left":450}')
      useWorkspace.setState({ sideProfileKey: 'home', sideWidths: widths })
      useWorkspace.getState().resetLayout()
      expect(useWorkspace.getState().sideWidths).toEqual(widths)
      expect(values.get('lcl.sideWidth2.home')).toBe(saved)
      useWorkspace.getState().resetLayout({ undoable: true })
      expect(useWorkspace.getState().sideWidths).toEqual({ left: null, right: null, bottom: null })
      expect(values.has('lcl.sideWidth2.home')).toBe(false)
      expect(values.get('lcl.sideWidth2.calendar')).toBe('{"left":450}')
      expect(useWorkspace.getState().undoResetLayout()).toBe(true)
      expect(useWorkspace.getState().sideWidths).toEqual(widths)
      expect(values.get('lcl.sideWidth2.home')).toBe(saved)
    } finally { vi.unstubAllGlobals() }
  })

  it('① 拍快照 + 通知带「撤销」;撤销后布局与侧栏开合复原', () => {
    const notify = vi.fn()
    setRibbonActions({ notify })
    const { loaded } = mkApi()
    useWorkspace.setState({ leftVisible: false, rightVisible: true, bottomVisible: false, sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    expect(useWorkspace.getState().leftVisible).toBe(true) // 重置把左栏打开了
    expect(notify).toHaveBeenCalledTimes(1)
    const [text, action] = notify.mock.calls[0] as [string, { label: string; run(): void }]
    expect(text).toBeTruthy()
    expect(action.label).toBeTruthy()
    action.run()
    expect(loaded).toHaveLength(1)
    expect((loaded[0] as { tag: string }).tag).toBe('user-layout')
    expect(useWorkspace.getState().leftVisible).toBe(false) // 快照里左栏是关的(桩没有左栏 panel)
    // ② 一次性
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(loaded).toHaveLength(1)
  })

  it('③ 换了 Space(画像键变了)→ 撤销静默作废', () => {
    setRibbonActions({ notify: vi.fn() })
    const { loaded } = mkApi()
    useWorkspace.setState({ sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    useWorkspace.setState({ sideProfileKey: 'calendar' })
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(loaded).toHaveLength(0)
  })

  it('③ 换了 api(窗口重建)→ 撤销作废', () => {
    mkApi()
    useWorkspace.setState({ sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    const second = mkApi()
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(second.loaded).toHaveLength(0)
  })

  it('④ 自动重置(不带 undoable)不弹撤销,还作废手动重置留下的快照', () => {
    const notify = vi.fn()
    setRibbonActions({ notify })
    const { loaded } = mkApi()
    useWorkspace.setState({ sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    expect(notify).toHaveBeenCalledTimes(1)
    useWorkspace.getState().resetLayout() // 如切进一个没存档的 Space:此刻 Dockview 里还是上一个 Space 的布局
    expect(notify).toHaveBeenCalledTimes(1)
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(loaded).toHaveLength(0)
  })

  it('⑤ 撤销还原收起侧栏的当前项(stashActive)', () => {
    setRibbonActions({ notify: vi.fn() })
    mkApi()
    useWorkspace.setState({ sideProfileKey: 'home', stashActive: { left: null, right: 'outline#2', bottom: null } })
    useWorkspace.getState().resetLayout({ undoable: true })
    expect(useWorkspace.getState().stashActive.right).toBeNull()
    expect(useWorkspace.getState().undoResetLayout()).toBe(true)
    expect(useWorkspace.getState().stashActive.right).toBe('outline#2')
  })

  it('⑥ 重置后新开了标签:布局回调到来即作废快照并收回提示;撤销不再把旧布局灌回', () => {
    const dismiss = vi.fn()
    setRibbonActions({ notify: vi.fn(() => dismiss) })
    const { api, loaded } = mkApi()
    useWorkspace.setState({ sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    // 重置本身引起的那批(异步到达的)布局回调:结构没变 → 撤销仍有效
    useWorkspace.getState().noteLayoutChange()
    expect(dismiss).not.toHaveBeenCalled()
    // 用户新开一个标签
    api.groups.push({ panels: [{ id: 'note#new' }] })
    useWorkspace.getState().noteLayoutChange()
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(loaded).toHaveLength(0)
  })

  it('⑥ 布局回调还没到就点了撤销:按结构指纹同样拒绝', () => {
    setRibbonActions({ notify: vi.fn() })
    const { api, loaded } = mkApi()
    useWorkspace.setState({ sideProfileKey: 'home' })
    useWorkspace.getState().resetLayout({ undoable: true })
    api.groups.push({ panels: [{ id: 'chat#2' }] })
    expect(useWorkspace.getState().undoResetLayout()).toBe(false)
    expect(loaded).toHaveLength(0)
  })

  describe('⑦ 尺寸 / 排列指纹', () => {
    /** 左栏 | 主 1 | 主 2 | 右栏(侧栏按绝对方向加在根 branch 上,主区分屏是它们的兄弟)。 */
    const split = (api: ReturnType<typeof mkApi>['api'], sizes: [number, number, number, number]) => {
      const leaf = (id: string, size: number) => ({ type: 'leaf', data: { views: [id], id: `g-${id}` }, size })
      api.grid = { root: { type: 'branch', data: [leaf('outline#1', sizes[0]), leaf('note#1', sizes[1]), leaf('note#2', sizes[2]), leaf('chat#1', sizes[3])] } }
      api.panelsJson = {
        'outline#1': { params: { __loc: 'left' } }, 'note#1': { params: { __loc: 'main' } },
        'note#2': { params: { __loc: 'main' } }, 'chat#1': { params: { __loc: 'right' } },
      }
    }
    const settle = () => vi.advanceTimersByTime(1000) // 过了重置自己的沉降窗口
    afterEach(() => { vi.useRealTimers() })

    it('拖主区分屏的分隔线 → 布局回调到来即作废快照、收回提示', () => {
      vi.useFakeTimers()
      const dismiss = vi.fn()
      setRibbonActions({ notify: vi.fn(() => dismiss) })
      const { api, loaded } = mkApi()
      split(api, [240, 480, 480, 240])
      useWorkspace.setState({ sideProfileKey: 'home' })
      useWorkspace.getState().resetLayout({ undoable: true })
      settle()
      split(api, [240, 600, 360, 240]) // 用户把主 1 | 主 2 的分隔线往右拖了 120px
      useWorkspace.getState().noteLayoutChange()
      expect(dismiss).toHaveBeenCalledTimes(1)
      expect(useWorkspace.getState().undoResetLayout()).toBe(false)
      expect(loaded).toHaveLength(0)
    })

    it('回调还没到就点撤销:按尺寸指纹同样拒绝', () => {
      vi.useFakeTimers()
      setRibbonActions({ notify: vi.fn() })
      const { api, loaded } = mkApi()
      split(api, [240, 480, 480, 240])
      useWorkspace.setState({ sideProfileKey: 'home' })
      useWorkspace.getState().resetLayout({ undoable: true })
      settle()
      split(api, [240, 360, 600, 240])
      expect(useWorkspace.getState().undoResetLayout()).toBe(false)
      expect(loaded).toHaveLength(0)
    })

    it('只拖左 / 右侧栏宽:撤销仍有效', () => {
      vi.useFakeTimers()
      const dismiss = vi.fn()
      setRibbonActions({ notify: vi.fn(() => dismiss) })
      const { api, loaded } = mkApi()
      split(api, [240, 480, 480, 240])
      useWorkspace.setState({ sideProfileKey: 'home' })
      useWorkspace.getState().resetLayout({ undoable: true })
      settle()
      split(api, [320, 400, 480, 240]) // 左栏拖宽 80:主 1 相应变窄,主 1 | 主 2 那条线不动
      useWorkspace.getState().noteLayoutChange()
      split(api, [320, 400, 380, 340]) // 右栏拖宽 100
      useWorkspace.getState().noteLayoutChange()
      expect(dismiss).not.toHaveBeenCalled()
      expect(useWorkspace.getState().undoResetLayout()).toBe(true)
      expect(loaded).toHaveLength(1)
    })

    it('重置自己的沉降(默认布局建完后尺寸还在变)不误伤撤销', () => {
      vi.useFakeTimers()
      const dismiss = vi.fn()
      setRibbonActions({ notify: vi.fn(() => dismiss) })
      const { api } = mkApi()
      split(api, [0, 0, 0, 0]) // 同步建完那一刻还没 layout
      useWorkspace.setState({ sideProfileKey: 'home' })
      useWorkspace.getState().resetLayout({ undoable: true })
      split(api, [240, 480, 480, 240]) // Dockview 异步 layout 落定
      useWorkspace.getState().noteLayoutChange()
      settle()
      useWorkspace.getState().noteLayoutChange()
      expect(dismiss).not.toHaveBeenCalled()
      expect(useWorkspace.getState().undoResetLayout()).toBe(true)
    })
  })

  it('没注入 notify 时照常重置、不抛', () => {
    expect(ribbonActions.notify).toBeUndefined()
    mkApi()
    expect(() => useWorkspace.getState().resetLayout({ undoable: true })).not.toThrow()
  })
})
