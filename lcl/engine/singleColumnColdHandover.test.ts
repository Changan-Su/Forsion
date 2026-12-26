/**
 * 手机 App 的冷启动布局交接(单列存档)。病史(2026-10-12 查清):单列壳只存一份「在用」的布局、不记它是哪个 Space 的,
 * 启动时的交接(adoptSpaceLayoutCold)只搬桌面存档 →
 *  ① 上次退出的 Space(Tangu)的现场从没归档进它自己的槽,启动落在主页后被覆盖:Tangu 每次启动都丢一次上次开着的标签;
 *  ② 「启动时进入」固定成主页以外的 Space,它穿着上次退出那个 Space 的布局(主区标签 + 两侧面板)。
 * 跑的是手机构建里的接线:spaceRegistry 经 workspaceStore 拿到的是单列 store(mobile vite 的 engineSwap)。
 * 只经改动前就有的入口驱动(adoptSpaceLayoutCold / restoreSingleColumnLayout / setActiveSpace…),同一份测试在旧代码上是红的。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { SpaceDefinition } from './types'

import { useSpaceStore, setActiveSpaceCold, adoptSpaceLayoutCold, setActiveSpace, getActiveSpace } from './spaceRegistry'
import { useWorkspace, restoreSingleColumnLayout, namedLayoutRestorable } from './singleColumnStore'
import { registerView } from './viewRegistry'

vi.mock('./workspaceStore', async () => await import('./singleColumnStore')) // 手机构建的 engineSwap

const LAYOUT = 'lcl_sc_layout_v1'
const NAMED = 'lcl_sc_named_layouts_v1'
const ACTIVE = 'forsion_tangu_active_space'
let disk: Map<string, string>

const mkSpace = (id: string, main: string, left: string[] = []): SpaceDefinition => ({
  id, name: id,
  build: () => { useWorkspace.getState().openView(main, {}, 'main') },
  sidebarDefaults: { left: left.map((type) => ({ type, params: {} })), right: [] },
})
const SPACES = [mkSpace('home', 'homev'), mkSpace('tangu', 'chat', ['sessions']), mkSpace('agents', 'agentsv')]

beforeEach(() => {
  vi.useFakeTimers()
  disk = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) },
    removeItem: (k: string) => { disk.delete(k) },
    clear: () => disk.clear(),
  })
  for (const type of ['homev', 'chat', 'agentsv', 'sessions', 'note']) registerView({ type, displayName: type, factory: () => null })
  boot('home', 'home') // 首启:什么都没存
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

/** 一次进程启动:内存清空,盘上的留着。顺序照 installEngine(定位 → 交接 → 画像)+ SingleColumnHost(还原,落空才建默认)。 */
function boot(lastExit: string, target: string, spaces: SpaceDefinition[] = SPACES): void {
  useSpaceStore.setState({ spaces, activeSpaceId: spaces.some((s) => s.id === lastExit) ? lastExit : spaces[0].id, recent: [] })
  useWorkspace.setState({ mainLeaves: [], leftLeaves: [], rightLeaves: [], activeMainId: null, leftActiveId: null, rightActiveId: null, leftVisible: false, rightVisible: false })
  setActiveSpaceCold(target, false)
  adoptSpaceLayoutCold(lastExit, target)
  setActiveSpaceCold(target)
  const sp = getActiveSpace()!
  useWorkspace.getState().setSidebarDefaults(sp.sidebarDefaults)
  useWorkspace.getState().setSideProfile(sp.id, {}, {})
  useWorkspace.getState().setDefaultBuilder(() => getActiveSpace()?.build())
  if (!restoreSingleColumnLayout()) getActiveSpace()!.build()
}
/** 退出前那一下自动存盘(200ms 节流 / pagehide)。 */
const quit = (): void => useWorkspace.getState().saveCurrent()
const main = (): string[] => useWorkspace.getState().mainLeaves.map((r) => `${r.type}${r.params.sessionId ? `:${r.params.sessionId}` : ''}`)
const left = (): string[] => useWorkspace.getState().leftLeaves.map((r) => r.type)
const slot = (id: string): { space?: string; main: Array<{ type: string; params: Record<string, unknown> }> } | undefined => JSON.parse(disk.get(NAMED) ?? '{}')[`space:${id}`]
const inUse = (): { space?: string; main: Array<{ type: string }> } | null => JSON.parse(disk.get(LAYOUT) ?? 'null')

/** 人在 Tangu 里开着一条钉住的会话、左边会话列表开着,就这么退出了。 */
function leaveInTangu(): void {
  setActiveSpace('tangu')
  useWorkspace.getState().openView('chat', { sessionId: 'left-here', followActive: false }, 'main', { newTab: true })
  useWorkspace.getState().toggleSidebar('left')
  quit()
}

describe('手机 App 冷启动:单列存档的交接', () => {
  it.each(['{"space:work":', '', 'null', '[]', 'denied', 'quota'])('冷启动读不出命名表时只显示目标的默认布局，切换和退出都不写回 (%j)', failure => {
    leaveInTangu()
    const current = disk.get(LAYOUT)
    const restored = JSON.stringify({ 'space:work': JSON.parse(current!) })
    const raw = failure === 'denied' ? restored : failure === 'quota' ? '{' : failure
    disk.set(NAMED, raw)
    const get = localStorage.getItem, set = localStorage.setItem
    localStorage.getItem = key => {
      if (key === NAMED && failure === 'denied') throw Error('unavailable')
      return get(key)
    }
    localStorage.setItem = (key, value) => {
      if (key.startsWith('lcl_layout_backup:') && failure === 'quota') throw Error('quota')
      set(key, value)
    }
    boot('tangu', 'home')
    expect(main()).toEqual(['homev'])
    vi.advanceTimersByTime(300)
    quit()
    setActiveSpace('agents')
    expect(main()).toEqual(['agentsv'])
    vi.advanceTimersByTime(300)
    quit()
    expect(disk.get(LAYOUT)).toBe(current)
    expect(disk.get(NAMED)).toBe(raw)
    expect(disk.get(`lcl_layout_backup:${NAMED}`)).toBe(['denied', 'quota'].includes(failure) ? undefined : raw)
    localStorage.getItem = get
    localStorage.setItem = set
    disk.set(NAMED, restored)
    boot(disk.get(ACTIVE)!, 'home')
    expect(slot('tangu')?.main[1].params.sessionId).toBe('left-here')
    quit()
    expect(inUse()?.space).toBe('home')
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
    expect(slot('work')).toEqual(JSON.parse(current!))
  })

  it('归档写入被忽略，原槽未变时补存切走前刚开的标签', () => {
    leaveInTangu()
    const old = disk.get(LAYOUT)!
    disk.set(NAMED, JSON.stringify({ 'space:tangu': JSON.parse(old) }))
    useWorkspace.getState().openView('note', { id: 'new' }, 'main', { newTab: true })
    const set = localStorage.setItem
    localStorage.setItem = (key, value) => { if (key !== NAMED) set(key, value) }
    setActiveSpace('home')
    vi.advanceTimersByTime(300)
    expect(disk.get(LAYOUT)).toBe(old)
    expect(slot('tangu')).toEqual(JSON.parse(old))
    localStorage.setItem = set
    setActiveSpace('agents')
    expect(slot('tangu')?.main[2]).toMatchObject({ type: 'note', params: { id: 'new' } })
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here', 'note'])
  })

  it('切换时存储拒读，恢复后切走不把临时布局写进刚恢复的槽', () => {
    leaveInTangu()
    const current = disk.get(LAYOUT)
    const restored = JSON.stringify({ 'space:home': JSON.parse(current!) })
    disk.set(NAMED, restored)
    const get = localStorage.getItem
    localStorage.getItem = (key) => {
      if (key === NAMED) throw Error('unavailable')
      return get(key)
    }
    setActiveSpace('home')
    quit()
    expect(main()).toEqual(['homev'])
    expect(disk.get(LAYOUT)).toBe(current)
    expect(disk.get(NAMED)).toBe(restored)
    localStorage.getItem = get
    setActiveSpace('agents')
    expect(slot('home')).toEqual(JSON.parse(current!))
    expect(slot('tangu')?.main[1].params.sessionId).toBe('left-here')
    quit()
    expect(inUse()?.space).toBe('agents')
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
  })

  it.each(['read', 'quota', 'ignored'])('切走时归档失败，下一次切换先保住原标签 (%s)', (failure) => {
    leaveInTangu()
    const current = disk.get(LAYOUT)
    const get = localStorage.getItem, set = localStorage.setItem
    let once = true
    localStorage.getItem = (key) => {
      if (key === NAMED && once && failure === 'read') { once = false; throw Error('unavailable') }
      return get(key)
    }
    localStorage.setItem = (key, value) => {
      if (key === NAMED && failure === 'quota') throw Error('quota')
      if (key !== NAMED || failure !== 'ignored') set(key, value)
    }
    setActiveSpace('home')
    quit()
    expect(main()).toEqual(['homev'])
    expect(disk.get(LAYOUT)).toBe(current)
    expect(disk.get(ACTIVE)).toBe('tangu')
    localStorage.getItem = get
    localStorage.setItem = set
    setActiveSpace('agents')
    quit()
    expect(slot('tangu')?.main[1].params.sessionId).toBe('left-here')
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
  })

  it('老布局没有归属时，表修好后按磁盘上的活动键重启', () => {
    leaveInTangu()
    const old = inUse()!
    delete old.space
    disk.set(LAYOUT, JSON.stringify(old))
    const home = slot('home')
    disk.set(NAMED, '{')
    boot(disk.get(ACTIVE)!, 'home')
    setActiveSpace('agents')
    quit()
    disk.set(NAMED, JSON.stringify({ 'space:home': home }))
    boot(disk.get(ACTIVE)!, 'home')
    expect(slot('home')).toEqual(home)
    expect(main()).toEqual(['homev'])
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
  })

  it.each(['current', 'parse', 'ignored'])('冷启动失败后宿主只构建目标默认布局，退出不覆盖原件 (%s)', (failure) => {
    leaveInTangu()
    if (failure === 'parse') disk.set(LAYOUT, '{')
    const current = disk.get(LAYOUT)
    const get = localStorage.getItem, set = localStorage.setItem
    localStorage.getItem = (key) => {
      if (key === LAYOUT && failure === 'current') throw Error('unavailable')
      return get(key)
    }
    localStorage.setItem = (key, value) => { if (key !== NAMED || failure !== 'ignored') set(key, value) }
    boot(disk.get(ACTIVE)!, 'agents')
    expect(main()).toEqual(['agentsv'])
    quit()
    expect(disk.get(LAYOUT)).toBe(current)
    expect(disk.get(ACTIVE)).toBe('tangu')
    if (failure === 'parse') expect(disk.get(`lcl_layout_backup:${LAYOUT}`)).toBe(current)
  })

  it('只查询布局或手动应用失败不改变正在使用的布局能否保存', () => {
    leaveInTangu()
    const table = disk.get(NAMED)!
    disk.set(NAMED, '{')
    const ws = useWorkspace.getState()
    expect(ws.applyNamed('Notes')).toBe(false)
    ws.openView('note', {}, 'main', { newTab: true })
    quit()
    expect(inUse()?.main).toHaveLength(3)
    setActiveSpace('agents')
    disk.set(NAMED, table)
    expect(namedLayoutRestorable('space:home')).toBe(true)
    ws.saveNamed('Notes')
    expect(disk.get(NAMED)).toBe(table)
    ws.resetLayout({ undoable: true })
    quit()
    expect(inUse()?.space).toBe('agents')
    expect(disk.get(ACTIVE)).toBe('agents')
    expect(ws.saveNamed('Notes')).toBe(true)
    expect(slot('tangu')?.main).toHaveLength(3)
  })

  it('目标有坏标签时保留原槽，列表仅提供能解码的条目', () => {
    leaveInTangu()
    const bad = { v: 1, main: [null], left: [], right: [] }
    disk.set(NAMED, JSON.stringify({ 'space:home': bad, Work: bad, Notes: inUse() }))
    setActiveSpace('home')
    expect(main()).toEqual(['homev'])
    expect(useWorkspace.getState().namedLayouts()).toEqual(['Notes', 'space:tangu'])
    quit()
    setActiveSpace('agents')
    expect(slot('home')).toEqual(bad)
  })

  it('单列保存保留未知条目，遇到无法解析的原表时不写', () => {
    const ws = useWorkspace.getState()
    const other = { v: 2 }
    disk.set(NAMED, JSON.stringify({ 'space:other': other }))
    ws.saveNamed('space:notes')
    const original = disk.get(NAMED)
    ws.saveNamed('space:other')
    expect(slot('other')).toEqual(other)
    expect(slot('notes')?.main).toHaveLength(1)
    disk.set(NAMED, '[]')
    ws.saveNamed('space:notes')
    expect(disk.get(NAMED)).toBe('[]')
    expect(disk.get(`lcl_layout_backup:${NAMED}`)).toBe(original)
    expect(disk.get(`lcl_layout_backup:${NAMED}:1`)).toBe('[]')
  })

  it('① 停在 Tangu 退出、启动落在主页:主页是主页自己的;再进 Tangu,上次开着的那条会话还在', () => {
    leaveInTangu()
    boot('tangu', 'home')
    const onHome = { main: main(), left: left() }
    quit() // 主页的自动存盘盖掉在用的那份 —— 旧代码里 Tangu 的现场就丢在这一下
    setActiveSpace('tangu')
    expect({ onHome, tangu: main() }).toEqual({ onHome: { main: ['homev'], left: [] }, tangu: ['chat', 'chat:left-here'] })
  })

  it('② 启动时进入固定成 Agents:它没存过 → 按它的默认建;存过 → 还原它自己的,不穿 Tangu 的布局', () => {
    leaveInTangu()
    boot('tangu', 'agents')
    expect({ main: main(), left: left() }).toEqual({ main: ['agentsv'], left: [] })
    expect(slot('tangu')?.main.map((r) => r.type)).toEqual(['chat', 'chat']) // 归档了,没丢
    // Agents 里开过一篇笔记,切回 Tangu 后退出 → 下次启动 Agents 是它自己那份
    useWorkspace.getState().openView('note', { path: 'a.md' }, 'main', { newTab: true })
    setActiveSpace('tangu')
    quit()
    boot('tangu', 'agents')
    expect(main()).toEqual(['agentsv', 'note'])
    setActiveSpace('tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
  })

  it('上次退出的就是启动 Space:只归档,在用的那份原样还原', () => {
    leaveInTangu()
    boot('tangu', 'tangu')
    expect(main()).toEqual(['chat', 'chat:left-here'])
    expect(slot('tangu')?.main.map((r) => r.type)).toEqual(['chat', 'chat'])
  })

  it('存盘记归属:在用的记屏上那个 Space,切走时存进槽的记它自己', () => {
    leaveInTangu()
    expect(inUse()?.space).toBe('tangu')
    setActiveSpace('agents')
    expect(slot('tangu')?.space).toBe('tangu')
  })

  it('老存档(没记归属)照旧信「上次退出在哪」', () => {
    leaveInTangu()
    const old = inUse()!
    delete old.space
    disk.set(LAYOUT, JSON.stringify(old))
    disk.delete(NAMED)
    boot('tangu', 'home')
    expect(slot('tangu')?.main.map((r) => r.type)).toEqual(['chat', 'chat'])
    expect(main()).toEqual(['homev'])
  })

  it('归属对不上、主人的槽里已有存档:不拿在用的这份盖它(插件 Space 没就位那一程,屏上是回落 Space)', () => {
    leaveInTangu()
    setActiveSpace('agents')                 // Tangu 的槽 = 那条会话
    useWorkspace.getState().setSideProfile('tangu', {}, {}) // 让在用的那份记成 Tangu 的、内容却是 Agents 默认(回落那一程的样子)
    quit()
    boot('plugin-space', 'home')             // 盘上的活动 id 是没装上的插件 Space
    expect(slot('tangu')?.main.map((r) => `${r.type}${r.params.sessionId ? `:${r.params.sessionId}` : ''}`)).toEqual(['chat', 'chat:left-here'])
    expect(main()).toEqual(['homev'])
  })

  it('归属对不上、在用的正是此刻活动 Space 自己的:原样留着还原(点名的 Space 还没注册,人先停在回落 Space)', () => {
    leaveInTangu()
    // 上次退出在插件 Space,它没注册 → 活动 id 归一成 Tangu;「上次退出」档下目标就是那个插件 Space,setActiveSpaceCold 认不出不动
    boot('plugin-space', 'plugin-space', [SPACES[1], SPACES[0], SPACES[2]])
    expect(main()).toEqual(['chat', 'chat:left-here'])
  })

  it('异步就位的 Space 的现场在回落 Space 下还原:存盘仍记在它名下,切走时存进它的槽而不是回落 Space 的', () => {
    const plugin = mkSpace('plugin-space', 'note')
    boot('plugin-space', 'plugin-space', [...SPACES, plugin])
    useWorkspace.getState().openView('chat', { sessionId: 'in-plugin', followActive: false }, 'main', { newTab: true })
    quit()
    boot('plugin-space', 'plugin-space') // 这一程它还没注册:活动 id 回落到首个 Space
    expect(useSpaceStore.getState().activeSpaceId).toBe('home')
    expect(main()).toEqual(['note', 'chat:in-plugin'])
    quit()
    expect(inUse()?.space).toBe('plugin-space')
    setActiveSpace('agents')
    expect(slot('plugin-space')?.main.map((r) => r.type)).toEqual(['note', 'chat'])
    expect(slot('home')).toBeUndefined()
  })

  it('归档没写进去(配额满):在用的那份一个字节都不动 —— 槽里那份旧的读回来也不算数', () => {
    leaveInTangu()
    setActiveSpace('agents'); setActiveSpace('tangu') // Tangu 的槽里有一份
    useWorkspace.getState().openView('note', { path: 'b.md' }, 'main', { newTab: true }) // 之后又开了一个
    quit()
    const before = disk.get(LAYOUT)
    const set = localStorage.setItem
    vi.stubGlobal('localStorage', { ...localStorage, setItem: (k: string, v: string) => { if (k === NAMED) throw new Error('QuotaExceededError'); set(k, v) } })
    adoptSpaceLayoutCold('tangu', 'home')
    expect(disk.get(LAYOUT)).toBe(before)
    expect(JSON.parse(before!).main.map((r: { type: string }) => r.type)).toEqual(['chat', 'chat', 'note'])
  })

  it('补定位用的 namedLayoutRestorable:槽不存在 / 引用了没注册的视图 → false;都在 → true', () => {
    leaveInTangu()
    setActiveSpace('agents')
    expect(namedLayoutRestorable('space:none')).toBe(false)
    expect(namedLayoutRestorable('space:tangu')).toBe(true)
    const all = JSON.parse(disk.get(NAMED)!)
    all['space:late'] = { ...all['space:tangu'], main: [...all['space:tangu'].main, { id: 'x#1', type: 'not-yet', loc: 'main', params: {}, title: '' }] }
    disk.set(NAMED, JSON.stringify(all))
    expect(namedLayoutRestorable('space:late')).toBe(false)
  })
})
