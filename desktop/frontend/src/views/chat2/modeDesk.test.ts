// @vitest-environment happy-dom
/** 模式把作品和分镜放上 Agent Desk:什么时候收图、放上、展开,点图去哪。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UiMessage } from '../../types'

const { registerView, unregisterView, useWorkspace } = await import('@lcl/engine')
const { creationTools } = await import('../../components/creationTools')
const { installTanguSlice, useApp } = await import('../../stores/appStore')
const { TANGU_SLICE } = await import('../../tangu/store/tanguSlice')
const { deskReduce } = await import('../../stores/deskPlan')
const M = await import('./modeDesk')
installTanguSlice(TANGU_SLICE)
type Input = Parameters<typeof M.useModeDesk>[0]

const NO_VIDEOS = { tickets: [], board: null }
const S = 's1', BOARD = 'plugin:film:board'
const saved = new Map<string, Set<string>>()
let broken = false
const collect = vi.fn(async (sid: string, outputs: readonly { key: string }[]) => {
  if (broken) return { boardId: '', errors: ['unreadable'] }
  saved.set(sid, new Set([...(saved.get(sid) ?? []), ...outputs.map((x) => x.key)]))
  return { boardId: 'b', errors: [] as string[] }
})
const pic = (name: string, more = {}) => ({ name, path: `/w/${name}`, mime: 'image/png', ...more })
const msg = (id: string, files: object[] = [], tools: object[] = []) => ({ id, role: 'assistant', content: '', displayFiles: files, toolEvents: tools }) as unknown as UiMessage
const drew = (id: string) => ({ id, name: 'edit_storyboard', done: true })
const shots = (n: number) => ({ rev: n, film: {}, shots: Array.from({ length: n }, (_, i) => ({ id: `x${i}`, name: '', cards: [`t${i}`] })) })
let out: ReturnType<typeof M.useModeDesk>
let input: Input
let root: Root
function Chat(p: Input) { out = M.useModeDesk(p); return null }
const show = async (patch: Partial<Input> = {}): Promise<void> => { input = { ...input, ...patch }; await act(async () => { root.render(React.createElement(Chat, input)) }); await act(async () => {}) }
const desk = () => useApp.getState().deskBySession[S]
const on = () => (desk()?.items ?? []).map((x) => x.view?.type)
const openView = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear(); M.resetModeDesk(); saved.clear(); broken = false; collect.mockClear(); openView.mockClear()
  creationTools.collectWorks = collect as never
  creationTools.collectClips = collect as never
  creationTools.hasWorks = async (sid) => !!saved.get(sid)?.size
  creationTools.selectWork = async (sid, key) => !!saved.get(sid)?.has(key)
  for (const type of [M.WORKS_VIEW, BOARD]) registerView({ type, displayName: type, component: () => null } as never)
  useApp.setState({ desktopConfig: { agentDeskEnabled: true } as never, deskBySession: {}, humanDeskBySession: {} })
  useWorkspace.setState({ api: { panels: [] } as never, openView: openView as never })
  input = { sessionId: S, desk: { canvas: true, storyboard: BOARD }, on: true, front: true, reachable: true, title: 'Poster', messages: [], loading: false, running: true, videos: NO_VIDEOS }
  root = createRoot(document.createElement('div'))
})
afterEach(async () => { await act(async () => root.unmount()); for (const type of [M.WORKS_VIEW, BOARD]) unregisterView(type); vi.unstubAllGlobals() })

it('puts the first image on the Desk and opens the Desk once', async () => {
  await show({ messages: [msg('m1')] })
  expect(collect).not.toHaveBeenCalled()
  expect(desk()).toBeUndefined()
  await show({ messages: [msg('m1', [pic('a.png')])] })
  expect(on()).toEqual([M.WORKS_VIEW])
  expect(desk()).toMatchObject({ mode: 'open', items: [{ pin: true, by: 'mode' }] })
  await act(async () => useApp.getState().patchDesk(S, { mode: undefined }))
  await show({ messages: [msg('m1', [pic('a.png'), pic('b.png')])] })
  expect(collect).toHaveBeenCalledTimes(2)
  expect(desk().mode).toBeUndefined()
})
it('an old chat gets the card only, and older pages are not new work', async () => {
  await show({ loading: true, running: false, messages: [] })
  await show({ loading: false, messages: [msg('m2', [pic('a.png')])] })
  expect(on()).toEqual([M.WORKS_VIEW])
  expect(desk().mode).not.toBe('open')
  await show({ running: true, messages: [msg('m1', [pic('old.png')]), msg('m2', [pic('a.png')])] })
  expect(desk().mode).not.toBe('open')
  await show({ messages: [msg('m1', [pic('old.png')]), msg('m2', [pic('a.png')]), msg('m3', [pic('new.png')])] })
  expect(desk().mode).toBe('open')
})
it('does not open the Desk after the user has folded it, or where it cannot be shown', async () => {
  await show({ messages: [msg('m1')], reachable: false })
  await show({ messages: [msg('m1', [pic('a.png')])] })
  expect(on()).toEqual([M.WORKS_VIEW])
  expect(desk().mode).not.toBe('open')
  await act(async () => useApp.getState().patchDesk(S, { mode: 'open' }))
  await act(async () => useApp.getState().patchDesk(S, { mode: undefined }))
  await show({ reachable: true, messages: [msg('m1', [pic('a.png'), pic('b.png')])] })
  expect(desk().mode).toBeUndefined()
})
it('puts nothing on the Desk when the works cannot be read, or the image came from the web', async () => {
  broken = true
  await show({ messages: [msg('m1')] })
  await show({ messages: [msg('m1', [pic('a.png')])] })
  expect(desk()).toBeUndefined()
  broken = false
  await show({ sessionId: 's2', messages: [msg('w1', [pic('web.png', { source: 'image_search' })])] })
  expect(saved.get('s2')).toBeUndefined()
})
it('swaps the storyboard in when it first exists and when the agent changes it', async () => {
  await show({ messages: [msg('m1', [pic('a.png')])], running: false })
  await show({ running: true, messages: [msg('m1', [pic('a.png')]), msg('m2', [], [drew('e1')])], videos: { ...NO_VIDEOS, board: shots(2) as never } })
  expect(on()).toEqual([BOARD])
  expect(desk().recent?.map((x) => x.view?.type)).toContain(M.WORKS_VIEW)
  expect(desk().mode).not.toBe('open')
  expect(out.storyboard).toMatchObject({ shots: 2 })
  expect([...out.storyboard!.cards]).toEqual(['t0', 't1'])
  await act(async () => useApp.getState().deskShowMode(S, { type: M.WORKS_VIEW }))
  await show({ messages: [msg('m1', [pic('a.png')]), msg('m2', [], [drew('e1')])], videos: { ...NO_VIDEOS, board: shots(3) as never } })
  expect(on()).toEqual([M.WORKS_VIEW]) // the user edited it: not the agent
  await show({ messages: [msg('m1', [pic('a.png')]), msg('m2', [], [drew('e1'), drew('e2')])] })
  expect(on()).toEqual([BOARD])
  // the user puts something else there: from now on it is theirs
  useApp.setState((s) => ({ deskBySession: { [S]: { ...s.deskBySession[S], ...deskReduce(s.deskBySession[S], { type: 'pick', slot: 0, item: { key: 'n', path: '/w/n.md', name: 'n', at: 1 } }) } } }))
  await show({ messages: [msg('m1', [pic('a.png')]), msg('m2', [], [drew('e1'), drew('e2'), drew('e3')])] })
  expect(desk().items.map((x) => x.name)).toEqual(['n'])
})
it('opening an old chat with a storyboard keeps the works in sight', async () => {
  await show({ running: false, messages: [msg('m1', [pic('a.png')], [drew('e1')])] })
  await show({ videos: { ...NO_VIDEOS, board: shots(2) as never } })
  expect(on()).toEqual([M.WORKS_VIEW])
  expect(desk().recent?.map((x) => x.view?.type)).toContain(BOARD)
})
it('a storyboard that cannot be read hides nothing', async () => {
  await show({ messages: [msg('m1')], videos: { ...NO_VIDEOS, board: { trouble: 'damaged' } as never } })
  expect(out.storyboard).toBeNull()
  expect(desk()).toBeUndefined()
})
it('clicking an image selects it on the Desk, or in a tab when the Desk cannot be shown', async () => {
  const a = pic('a.png'), gone = pic('gone.png')
  await show({ running: false, messages: [msg('m1', [a, gone])] })
  expect(await out.works!.open({ ...a } as never)).toBe(true)
  expect(desk().mode).toBe('open')
  expect(openView).not.toHaveBeenCalled()
  await show({ reachable: false })
  expect(await out.works!.open(a as never)).toBe(true)
  expect(openView).toHaveBeenCalledWith(M.WORKS_VIEW, { sessionId: S }, 'main', { newTab: true })
  expect([out.works!.has(a as never), out.works!.has(pic('other.png') as never)]).toEqual([true, false])
  expect(await out.works!.open(pic('other.png') as never)).toBe(false)
  creationTools.selectWork = async () => false // taken off the canvas by the user
  expect(await out.works!.open(gone as never)).toBe(false)
})
it('does nothing for a mode that declares nothing, or a place that may not', async () => {
  await show({ desk: null, messages: [msg('m1', [pic('a.png')])] })
  expect(out).toEqual({ works: null, storyboard: null })
  await show({ desk: { canvas: true }, on: false })
  expect(out).toEqual({ works: null, storyboard: null })
  expect(collect).not.toHaveBeenCalled()
  expect(desk()).toBeUndefined()
})

const shot = (...states: string[]) => [{ id: 'vt_0123456789abcdef0123', prompt: '', params: { ratio: '16:9' }, frames: {}, clips: states.map((state, index) => ({ index, state })) }] as never
it('a clip that finishes here goes in and opens the Desk; clips an old chat already had do not open it', async () => {
  await show({ running: false, messages: [msg('m1')], videos: { ...NO_VIDEOS, listed: true } })
  await show({ videos: { ...NO_VIDEOS, listed: true, tickets: shot('running') } })
  expect(collect).not.toHaveBeenCalled()
  await show({ videos: { ...NO_VIDEOS, listed: true, tickets: shot('ready') } })
  expect([...saved.get(S)!]).toEqual(['video:vt_0123456789abcdef0123/0'])
  expect(desk()).toMatchObject({ mode: 'open', items: [{ pin: true, by: 'mode' }] })
  // opened once: a further clip goes in quietly after the user has folded it
  await act(async () => useApp.getState().patchDesk(S, { mode: undefined }))
  await show({ videos: { ...NO_VIDEOS, listed: true, tickets: shot('ready', 'ready') } })
  expect(saved.get(S)!.size).toBe(2)
  expect(desk().mode).toBeUndefined()
})
it('does not take the clips of an old chat for new ones while the list is still on its way', async () => {
  await show({ running: false, messages: [msg('m1')] })
  await show({ videos: { ...NO_VIDEOS, listed: true, tickets: shot('ready') } })
  expect(on()).toEqual([M.WORKS_VIEW])
  expect(desk().mode).not.toBe('open')
})
