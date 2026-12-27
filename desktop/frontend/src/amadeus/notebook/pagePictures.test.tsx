// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'

type Scene = { elements: { id: string }[] }
const h = vi.hoisted(() => ({ drawn: [] as { ids: string; done: () => void }[] }))
const store = vi.hoisted(() => ({ use: null as never as ReturnType<typeof makeStore> }))
const makeStore = () => create(() => ({ gen: 0, entries: {} as Record<string, { status: 'ok'; scene: Scene; settings: object }>, seedFor: (p: string): Scene => store.use.getState().entries[p].scene }))

vi.mock('../api', () => ({ amadeus: {} }))
vi.mock('../store/pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} } }))
vi.mock('../store/drawingStore', () => ({ drawingUnsaved: () => false, get useDrawStore() { return store.use } }))
vi.mock('../blocks/excalidraw/xuanRuntime', () => ({
  loadXuanPages: async () => ({ image: (scene: Scene) => new Promise((resolve) => { h.drawn.push({ ids: scene.elements.map((e) => e.id).join(), done: () => resolve(new Blob()) }) }) }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const PAGE = '课/生物.notebook.fd/p1.excalidraw.md'
const OTHER = '课/生物.notebook.fd/p2.excalidraw.md'
const settings = {}
const holds = (page: string, ...ids: string[]): void => store.use.setState((s) => ({ entries: { ...s.entries, [page]: { status: 'ok', scene: { elements: ids.map((id) => ({ id })) }, settings } } }))
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

beforeEach(() => { h.drawn.length = 0; store.use = makeStore() })

it('照新内容画好的图一定换上,哪怕画的那一刻页面正在换内容', async () => {
  const urls = new Map<string, string>()
  let last = ''
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { const url = `blob:${urls.size}`; urls.set(url, last); return url })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  /** 排在最前面的那张画完了。 */
  const finish = (): void => { const one = h.drawn.shift()!; last = one.ids; one.done() }
  const { usePagePicture, faceBehind } = await import('./pagePictures')
  const Look = ({ page }: { page: string }): ReactNode => <p>{urls.get(usePagePicture('face', page, 800)?.url ?? '')}</p>
  const box = document.createElement('div')
  const root = createRoot(box)
  const shown = (): string[] => [...box.querySelectorAll('p')].map((p) => p.textContent!)
  holds(OTHER, 'x')
  holds(PAGE, 'a')
  await act(async () => { root.render(<><Look page={OTHER} /><Look page={PAGE} /></>) })
  finish()
  await settle()
  finish()
  await settle()
  expect(shown()).toEqual(['x', 'a'])

  await act(async () => holds(OTHER, 'x', 'y')) // 正在画
  await act(async () => holds(PAGE, 'a', 'b')) // 排在它后面
  // 排着的那一趟开画时,内容已经又多了一笔,页面还没来得及跟着重画
  store.use.getState().entries[PAGE] = { status: 'ok', scene: { elements: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, settings }
  finish()
  await settle()
  expect(h.drawn.map((d) => d.ids)).toEqual(['a,b,c'])
  await act(async () => store.use.setState((s) => ({ entries: { ...s.entries } })))
  finish()
  await settle()
  expect(h.drawn).toEqual([])
  expect(faceBehind(PAGE)).toBe(false)
  expect(shown()).toEqual(['x,y', 'a,b,c'])
  await act(async () => root.unmount())
})
