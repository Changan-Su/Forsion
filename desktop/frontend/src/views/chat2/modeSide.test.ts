// @vitest-environment happy-dom
/** 模式声明的右侧视图:进会话自动打开;用户关了 / 收了,这条会话不再自动开;切 Space、插件撤下造成的消失不算用户关的。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const space = vi.hoisted(() => ({ id: 'tangu' }))
vi.mock('@lcl/engine', async (real) => ({ ...(await real<object>()), getActiveSpace: () => space }))
const { registerView, unregisterView, useWorkspace } = await import('@lcl/engine')
const { usePluginStore } = await import('../../amadeus/plugins/pluginStore')
const { resetModeSide, useModeSide } = await import('./modeSide')
const { registerChatModeRender } = await import('../chatModes')

const VIEW = 'plugin:studio:bench'
const open = vi.fn((type: string, _at?: string, params?: Record<string, unknown>) => { if (!useWorkspace.getState().api?.panels.length) panels([{ id: 'p1', params: { ...params, __type: type, __loc: 'right' } }]) })
const setParams = vi.fn()
const panels = (list: unknown[]): void => useWorkspace.setState({ api: { panels: list } as never, leafById: ((id: string) => ({ setParams: (p: unknown) => setParams(id, p) })) as never })
function Chat({ sid, view, here }: { sid: string | null; view: string | null; here?: boolean }) { useModeSide(sid, view, here); return null }
let root: Root
const show = (sid: string | null, view: string | null = VIEW) => act(async () => { root.render(React.createElement(Chat, { sid, view })) })
const vanish = async (): Promise<void> => { await act(async () => { panels([]) }); await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  localStorage.clear(); resetModeSide(); open.mockClear(); setParams.mockClear(); space.id = 'tangu'
  registerView({ type: VIEW, displayName: 'Bench', component: () => null } as never)
  usePluginStore.setState({ viewOpener: open as never })
  panels([])
  root = createRoot(document.createElement('div'))
})
afterEach(async () => { await act(async () => root.unmount()); unregisterView(VIEW); usePluginStore.setState({ viewOpener: null }); vi.useRealTimers(); vi.unstubAllGlobals() })

it('进会话打开一次,带上会话 id;没声明的模式不开', async () => {
  await show('s1', null)
  expect(open).not.toHaveBeenCalled()
  await show('s1')
  expect(open.mock.calls).toEqual([[VIEW, 'right', { sessionId: 's1' }]])
})
it('用户关掉后这条会话不再自动开,重开应用也一样;别的会话照开', async () => {
  await show('s1'); await vanish()
  await show('s2')
  expect(open).toHaveBeenCalledTimes(2)
  await show('s1')
  expect(open).toHaveBeenCalledTimes(2)
  resetModeSide() // 重开应用:只剩存下来的
  await show('s2'); await show('s1')
  expect(open.mock.calls.filter((c) => (c[2] as { sessionId: string }).sessionId === 's1')).toHaveLength(1)
})
it.each([
  ['切到别的 Space', () => { space.id = 'home' }],
  ['插件撤下(视图已经反注册)', () => unregisterView(VIEW)],
])('%s 造成的消失不算用户关的', async (_name, cause) => {
  await show('s1')
  cause(); await vanish()
  space.id = 'tangu'; registerView({ type: VIEW, displayName: 'Bench', component: () => null } as never)
  await show(null); await show('s1')
  expect(open).toHaveBeenCalledTimes(2)
})
it('换到别的会话的工夫关掉,不记在原来那条上', async () => {
  await show('s1'); await show('task', null); await vanish()
  await show('s1')
  expect(open).toHaveBeenCalledTimes(2)
})
it('插件撤下时声明一起没了:不再盯着,也不会去开', async () => {
  await show('s1'); await show('s1', null); unregisterView(VIEW); await vanish()
  await show('s1')
  expect(open, '视图没登记就不开').toHaveBeenCalledTimes(1)
})

it('换会话时视图还开着:把新会话号交给它(打开器只切到前面,不换参数)', async () => {
  await show('s1')
  expect(setParams).not.toHaveBeenCalled()
  await show('s2')
  expect(setParams.mock.calls).toEqual([['p1', { sessionId: 's2' }]])
})
it('视图比模式声明晚登记:登记了再开,只开一次', async () => {
  unregisterView(VIEW)
  await show('s1')
  expect(open).not.toHaveBeenCalled()
  await act(async () => { registerView({ type: VIEW, displayName: 'Bench', component: () => null } as never) })
  expect(open).toHaveBeenCalledTimes(1)
})
it('用户自己把它放在主区:不抢过去,只跟着换会话;主区还开着时关掉右侧那份照样记下', async () => {
  const main = { id: 'm1', params: { __type: VIEW, __loc: 'main', sessionId: 's0' } }
  panels([main]); await show('s1')
  expect(open).not.toHaveBeenCalled()
  expect(setParams.mock.calls).toEqual([['m1', { sessionId: 's1' }]])
  panels([main, { id: 'p1', params: { __type: VIEW, __loc: 'right', sessionId: 's2' } }]); await show('s2')
  await act(async () => { panels([main]) }); await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  open.mockClear(); await show(null); await show('s2')
  expect(open).not.toHaveBeenCalled()
  expect(localStorage.getItem('tangu.modeSideClosed.s2')).not.toBeNull()
})

it('换到别的模式的对话:右侧那份跟着收起,不算用户关的,回来照开;用户放在主区的不动', async () => {
  const controls = { close: vi.fn((_t: string, _o?: { collapse?: boolean }) => panels([])), replace: () => 0 }
  const closeLeaf = vi.fn((id: string) => panels((useWorkspace.getState().api!.panels as Array<{ id: string }>).filter((p) => p.id !== id)))
  usePluginStore.setState({ viewControls: controls as never }); useWorkspace.setState({ closeLeaf } as never)
  await show('s1')
  await show('task', null); await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  expect(controls.close.mock.calls).toEqual([[VIEW, { collapse: true }]])
  await show('s1')
  expect(open, '没记成用户关的').toHaveBeenCalledTimes(2)
  const main = { id: 'm1', params: { __type: VIEW, __loc: 'main' } }
  panels([main, { id: 'p1', params: { __type: VIEW, __loc: 'right' } }])
  await show('task', null)
  expect(closeLeaf.mock.calls).toEqual([['p1']])
  expect(controls.close).toHaveBeenCalledTimes(1)
  usePluginStore.setState({ viewControls: null })
})
it('对话开在两个标签里:只听正显示的那个;换到别的模式的标签就收,换回来再开;退到后面时被收掉不算用户关的', async () => {
  const controls = { close: vi.fn(() => panels([])), replace: () => 0 }
  usePluginStore.setState({ viewControls: controls as never })
  const tabs = (front: 'media' | 'task' | 'other') => act(async () => { root.render(React.createElement(React.Fragment, null,
    React.createElement(Chat, { key: 'm', sid: 's1', view: VIEW, here: front === 'media' }), React.createElement(Chat, { key: 't', sid: 'task', view: null, here: front === 'task' }))) })
  await tabs('task')
  expect(open, '后面的标签不开').not.toHaveBeenCalled()
  await tabs('media')
  expect(open).toHaveBeenCalledTimes(1)
  await tabs('task')
  expect(controls.close).toHaveBeenCalledTimes(1)
  await tabs('media')
  expect(open).toHaveBeenCalledTimes(2)
  await tabs('other'); await vanish() // 主区换成插件自己的放大视图,它把右侧那份收了
  await tabs('media')
  expect(open).toHaveBeenCalledTimes(3)
  usePluginStore.setState({ viewControls: null })
})
it('切了 Space、插件撤下:不去收', async () => {
  const controls = { close: vi.fn(), replace: () => 0 }
  usePluginStore.setState({ viewControls: controls as never })
  await show('s1'); space.id = 'home'; await show('task', null); space.id = 'tangu'
  await show('s1'); unregisterView(VIEW); await show('task', null)
  expect(controls.close).not.toHaveBeenCalled()
  usePluginStore.setState({ viewControls: null })
})
it('重开应用:右栏照上次的布局摆着上一条对话的,主区是新对话 → 插件就绪后收起;同一条对话的不动', async () => {
  const controls = { close: vi.fn(() => panels([])), replace: () => 0 }
  usePluginStore.setState({ viewControls: controls as never })
  const left = () => panels([{ id: 'p1', params: { __type: VIEW, __loc: 'right', sessionId: 's1' } }])
  left(); await show(null, null)
  expect(controls.close, '还不知道这是哪个模式的视图').not.toHaveBeenCalled()
  let off = (): void => {}
  const ready = () => act(async () => { off = registerChatModeRender(['studio'], { id: 'm', surround: { side: { view: 'bench' } } }) })
  await ready()
  expect(controls.close.mock.calls).toEqual([[VIEW, { collapse: true }]])
  off(); controls.close.mockClear(); resetModeSide(); await act(async () => root.unmount()); root = createRoot(document.createElement('div'))
  left(); await show('s1', null); await ready()
  expect(controls.close).not.toHaveBeenCalled()
  off(); usePluginStore.setState({ viewControls: null })
})
