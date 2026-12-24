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

const VIEW = 'plugin:studio:bench'
const open = vi.fn((type: string, _at?: string, params?: Record<string, unknown>) => { panels([{ id: 'p1', params: { ...params, __type: type } }]) })
const panels = (list: unknown[]): void => useWorkspace.setState({ api: { panels: list } as never })
function Chat({ sid, view }: { sid: string | null; view: string | null }) { useModeSide(sid, view); return null }
let root: Root
const show = (sid: string | null, view: string | null = VIEW) => act(async () => { root.render(React.createElement(Chat, { sid, view })) })
const vanish = async (): Promise<void> => { await act(async () => { panels([]) }); await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  localStorage.clear(); resetModeSide(); open.mockClear(); space.id = 'tangu'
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
