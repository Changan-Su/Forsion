/** `?notebook`(check:notebook):真 AmadeusNotebookView 和右栏「页面」,底下是一份内存里的库(同一份字节、同一套比对后写)。
 *  参数:`&pages=N` 几页(缺省 3);`&phone` 单列壳那种摆法(没有右栏,总览盖满这一页);`&side` 旁边摆右栏「页面」;
 *  `&dark` / `&skin=teal`;`&slow=ms` 每次读文件多等这么久;`&bad=i` 第 i 页(0 起)是坏档;`&loose` 多一张没排进来的页;`&tile` Desk 磁贴那种只读预览。
 *  调试口:window.__notebook —— files(整个库,路径 → 文本)、order()、at()、create() 弹新建对话框、external(path, text) 从外面改。 */
import { useMemo } from 'react'
import { ExtendViewHost } from '@lcl/engine'
import type { ExtendViewPresenter } from '@lcl/engine/extendView'
import type { Leaf } from '@lcl/engine/types'
import { newNotebookText, notebookPagePath, readNotebook } from '@amadeus-shared/notebook'
import { parseDrawing, withSceneJson } from '@amadeus-shared/excalidraw/format'
import { PAPERS, PAPER_KINDS } from '@amadeus-shared/excalidraw/board'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { usePageStore } from '../amadeus/store/pageStore'
import { useDrawStore } from '../amadeus/store/drawingStore'
import { pageText, useNotebooks } from '../amadeus/store/notebookStore'
import { PageOverview } from '../amadeus/notebook/PageOverview'
import { useVisualTheme } from '../stores/themeStore'
import { applyTheme } from '../theme/loader'
import '../theme/skins.css'
import { AmadeusOverlays } from '../amadeusOverlays'
import { NotificationHost } from '../components/NotificationHost'
import { AmadeusNotebookView } from '../views/AmadeusNotebookView'
import { createNotebook } from '../amadeusNav'

const params = new URLSearchParams(location.search)
const num = (key: string, or: number): number => Number(params.get(key) ?? or)
export const BOOK = '课/生物.notebook.md'
const files = new Map<string, string>()
const listeners = new Set<(path: string) => void>()

/** 手写似的一串笔画:每页不同,看得出翻到了哪一页。 */
export function strokes(page: number, count: number): object[] {
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / 8)
    const points = Array.from({ length: 14 }, (_, k) => [k * 5, Math.sin((k + i + page * 3) * 0.9) * 9 + (k % 3) * 2])
    return {
      id: `s${page}-${i}`, type: 'freedraw', x: 90 + (i % 8) * 78, y: 118 + row * 32, width: 65, height: 22, angle: 0,
      strokeColor: page % 3 === 1 ? '#1971c2' : '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100,
      groupIds: [], frameId: null, index: `a${String(i).padStart(4, '0')}`, roundness: null, seed: 1 + i, version: 2, versionNonce: 7 + i, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
      points, pressures: points.map(() => 0.5), simulatePressure: false, lastCommittedPoint: null,
    }
  })
}
const withInk = (text: string, elements: object[]): string => {
  const scene = JSON.parse(parseDrawing(text)!.sceneJson) as { elements: object[] }
  return withSceneJson(text, JSON.stringify({ ...scene, elements: [...scene.elements, ...elements] }))!
}

export function installNotebookHarness(): void {
  const mode = params.has('dark') ? 'dark' : 'light'
  applyTheme('genesis-2', params.get('skin') ?? 'cream', 'cream', mode)
  useVisualTheme.setState({ mode })
  const names = Array.from({ length: num('pages', 3) }, (_, i) => `page${String(i + 1).padStart(4, '0')}.excalidraw.md`)
  names.forEach((name, i) => {
    const text = pageText({ paper: 'A4', landscape: false, ...PAPERS[PAPER_KINDS[i % PAPER_KINDS.length]] })
    files.set(notebookPagePath(BOOK, name), params.get('bad') === String(i) ? '---\n---\n坏了\n' : withInk(text, strokes(i, num('ink', 40))))
  })
  if (params.has('loose')) files.set(notebookPagePath(BOOK, 'zz000000.excalidraw.md'), withInk(pageText({ paper: 'A4', ...PAPERS.lined }), strokes(9, 24)))
  files.set(BOOK, newNotebookText(names))

  const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, num('slow', 0)))
  const bridge = window.amadeus!
  const structure = (): void => usePageStore.setState({ pages: [...files.keys()].filter((f) => !/\.excalidraw\.md$/.test(f)), files: [...files.keys()].filter((f) => /\.excalidraw\.md$/.test(f)) })
  Object.assign(bridge, {
    readTextFile: async (path: string) => { await wait(); return files.get(path) ?? null },
    writeTextFile: async (path: string, text: string, opts?: { base?: string; create?: boolean }) => {
      const now = files.get(path)
      if (opts?.create ? now !== undefined : opts?.base !== undefined && (now === undefined || textFingerprint(now) !== opts.base)) return { ok: false }
      files.set(path, text)
      return { ok: true }
    },
    readDrawing: async (_: string, ref: string) => { await wait(); const source = files.get(ref); return source === undefined ? { status: 'missing' } : { status: 'ok', path: ref, source } },
    writeDrawing: async (path: string, source: string) => { files.set(path, source); return { ok: true } },
    trashEntry: async (path: string) => { files.delete(path) },
    onExternalChange: (fn: (path: string) => void) => { listeners.add(fn); return () => listeners.delete(fn) },
  })
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready', refreshStructure: async () => structure() })
  structure()
  ;(window as unknown as { __notebook: unknown }).__notebook = {
    files,
    order: () => readNotebook(files.get(BOOK) ?? ''),
    at: () => useNotebooks.getState().at[BOOK],
    goTo: (file: string) => useNotebooks.getState().goTo(BOOK, file),
/** 磁盘上那一页的活元素数。 */
    count: (file: string) => (JSON.parse(parseDrawing(files.get(notebookPagePath(BOOK, file)) ?? '')?.sceneJson ?? '{"elements":[]}') as { elements: { isDeleted?: boolean }[] }).elements.filter((e) => !e.isDeleted).length,
    loaded: () => Object.keys(useDrawStore.getState().entries).filter((k) => k.endsWith('.md')),
    create: () => createNotebook(''),
    external: (path: string, text: string) => { files.set(path, text); if (path === BOOK) void useNotebooks.getState().load(BOOK); else for (const fn of listeners) fn(path) },
  }
}

export function NotebookHarness() {
  const phone = params.has('phone')
  const tile = params.has('tile')
  const leaf = useMemo<Leaf>(() => ({ id: 'notebook', type: 'amadeus-notebook', loc: phone ? 'left' : 'main', params: { notebookPath: BOOK, ...(tile ? { preview: true } : {}) }, setTitle() {}, setParams() {}, close() {} } as Leaf), [phone, tile])
  const present = useMemo<ExtendViewPresenter>(() => () => {
    const element = document.createElement('div')
    document.body.appendChild(element)
    return { element, dispose() { element.remove() } }
  }, [])
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--bg)' }}>
      <div style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex' }}>
        <ExtendViewHost present={present} ownerKey="notebook">
          {(extendView) => <AmadeusNotebookView leaf={leaf} params={leaf.params} extendView={extendView} />}
        </ExtendViewHost>
      </div>
      {params.has('side') && (
        <aside className="nb-side" style={{ width: 280, flex: 'none', borderLeft: '1px solid var(--border)', background: 'var(--bg)' }}>
          <PageOverview path={BOOK} layout="side" />
        </aside>
      )}
      <AmadeusOverlays />
      <NotificationHost />
    </div>
  )
}
