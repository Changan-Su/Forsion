// @vitest-environment happy-dom
/** 对话里的白板链接 `[[x.excalidraw.md]]`(白板右键「发给 Tangu」的引用首行、模型提到的白板):
 *  白板不在 pages 里(listPages 不收画板),按 files 找到就是可点链接,点开走 openNote(→ 白板视图)。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const m = vi.hoisted(() => ({
  state: { pages: ['Notes/A.md'], files: ['Plans/Release flow.excalidraw.md', 'Plans/x.png'], vaultRoot: '/v' },
  openNote: vi.fn(() => Promise.resolve()),
  followFile: vi.fn((_path: string, _params?: unknown, _newTab?: boolean) => false),
}))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({}) } }))
vi.mock('../services/engine/targets', () => ({ refForSession: () => ({ kind: 'local' }) }))
vi.mock('../amadeus/plugins/deskCompanion', () => ({ deskAcceptsFiles: () => false }))
vi.mock('../amadeus/plugins/pluginStore', () => ({ matchFileType: () => undefined }))
vi.mock('../openFileInstall', () => ({ vaultRelOf: () => null }))
vi.mock('../amadeus/store/pageStore', () => ({
  usePageStore: Object.assign((sel: (s: typeof m.state) => unknown) => sel(m.state), { getState: () => m.state }),
}))
vi.mock('../amadeusNav', () => ({ openNote: m.openNote, openNoteAtHeading: vi.fn(), openNoteAtBlock: vi.fn() }))
// Clicks first try the link-follow route (an open view of that file); openNote is the fallback.
vi.mock('../linkNavigation', () => ({ followFile: m.followFile }))
import { ChatWikiLink } from './ChatWikiLink'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
let host: HTMLElement | null = null
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  vi.clearAllMocks()
})

function mount(inner: string): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(ChatWikiLink, { inner })))
  return host
}

describe('ChatWikiLink × 白板', () => {
  it('库相对路径的白板 → 可点链接,点开 openNote', async () => {
    const el = mount('Plans/Release flow.excalidraw.md')
    const a = el.querySelector('a.wikilink') as HTMLAnchorElement | null
    expect(a?.dataset.wiki).toBe('Plans/Release flow.excalidraw.md')
    await act(async () => { a!.click(); await new Promise((r) => setTimeout(r, 0)) })
    expect(m.followFile.mock.calls[0]?.[0]).toBe('Plans/Release flow.excalidraw.md')
    expect(m.openNote).toHaveBeenCalledWith('Plans/Release flow.excalidraw.md', undefined)
  })

  it('link-follow 接手了白板 → 不再另开 openNote', async () => {
    m.followFile.mockReturnValueOnce(true)
    const a = mount('Plans/Release flow.excalidraw.md').querySelector('a.wikilink') as HTMLAnchorElement
    await act(async () => { a.click(); await new Promise((r) => setTimeout(r, 0)) })
    expect(m.followFile).toHaveBeenCalledTimes(1)
    expect(m.openNote).not.toHaveBeenCalled()
  })

  it('库绝对路径同样认;库里没有的白板照旧是灰的未解析', () => {
    expect(mount('/v/Plans/Release flow.excalidraw.md').querySelector('a.wikilink')).not.toBeNull()
    act(() => root?.unmount())
    host?.remove()
    expect(mount('Plans/Gone.excalidraw.md').querySelector('.wikilink-unresolved')).not.toBeNull()
  })

  it('不是白板的非页面文件不走这条(不把 png 当笔记开)', () => {
    expect(mount('Plans/x.png').querySelector('a.wikilink[data-wiki="Plans/x.png"]')).toBeNull()
  })
})
