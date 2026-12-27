/** `?notebook`(check:notebook):真 AmadeusNotebookView 和右栏「页面」,底下是一份内存里的库(同一份字节、同一套比对后写)。
 *  参数:`&pages=N` 几页(缺省 3);`&phone` 单列壳那种摆法(没有右栏,总览盖满这一页);`&side` 旁边摆右栏「页面」;
 *  `&dark` / `&skin=teal`;`&slow=ms` 每次读文件多等这么久;`&bad=i` 第 i 页(0 起)是坏档;`&loose` 多一张没排进来的页;`&rich` 第 1 页多出形状、文字、图片和框,第 2 页多出顶在最上面的框和裁过的图;`&tile` Desk 磁贴那种只读预览。
 *  调试口:window.__notebook —— files(整个库,路径 → 文本)、order()、at()、create() 弹新建对话框、external(path, text) 从外面改。 */
import { useMemo } from 'react'
import { ExtendViewHost } from '@lcl/engine'
import type { ExtendViewPresenter } from '@lcl/engine/extendView'
import type { Leaf } from '@lcl/engine/types'
import { newNotebookText, notebookPagePath, readNotebook } from '@amadeus-shared/notebook'
import { parseDrawing, withSceneJson } from '@amadeus-shared/excalidraw/format'
import { PAPERS, PAPER_KINDS, readBoard } from '@amadeus-shared/excalidraw/board'
import { loadXuanPages } from '../amadeus/blocks/excalidraw/xuanRuntime'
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
const listeners = (window as unknown as { __notebookListeners: Set<(path: string) => void> }).__notebookListeners

/** 手写似的一串笔画:每页不同,看得出翻到了哪一页。`index` 的首字母定位数(d = 后面四位、e = 五位),
 *  位数不对引擎会全部重编、版本号加一,看着就像有人写过。 */
export function strokes(page: number, count: number): object[] {
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / 8)
    const points = Array.from({ length: 14 }, (_, k) => [k * 5, Math.sin((k + i + page * 3) * 0.9) * 9 + (k % 3) * 2])
    return {
      id: `s${page}-${i}`, type: 'freedraw', x: 90 + (i % 8) * 78, y: 118 + row * 32, width: 65, height: 22, angle: 0,
      strokeColor: page % 3 === 1 ? '#1971c2' : '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100,
      groupIds: [], frameId: null, index: `d${String(i).padStart(4, '0')}`, roundness: null, seed: 1 + i, version: 2, versionNonce: 7 + i, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
      points, pressures: points.map(() => 0.5), simulatePressure: false, lastCommittedPoint: null,
    }
  })
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><circle cx="30" cy="20" r="18" fill="#2f9e44"/></svg>')}`
/** 除了笔迹,一页上还可能有的东西各来一样(`&rich`,看导出 PDF 全不全)。 */
function richScene(): { elements: object[]; files: Record<string, object> } {
  const base = {
    angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
    roundness: null, seed: 1, version: 2, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  }
  const text = { type: 'text', fontSize: 28, fontFamily: 5, textAlign: 'left', verticalAlign: 'top', containerId: null, lineHeight: 1.25 }
  const image = { type: 'image', scale: [1, 1], status: 'saved', crop: null, strokeColor: 'transparent' }
  return {
    elements: [
      { ...base, id: 'rect', type: 'rectangle', x: 100, y: 560, width: 150, height: 90, backgroundColor: '#a5d8ff', fillStyle: 'hachure', strokeStyle: 'dashed', angle: 0.4 },
      { ...base, id: 'round', type: 'rectangle', x: 300, y: 560, width: 150, height: 90, backgroundColor: '#ffc9c9', roundness: { type: 3 }, opacity: 60 },
      { ...base, id: 'ellipse', type: 'ellipse', x: 500, y: 560, width: 150, height: 90, backgroundColor: '#b2f2bb', fillStyle: 'cross-hatch' },
      { ...base, id: 'diamond', type: 'diamond', x: 560, y: 700, width: 120, height: 90 },
      { ...base, id: 'arrow', type: 'arrow', x: 100, y: 720, width: 380, height: 10, points: [[0, 0], [380, 10]], startArrowhead: 'dot', endArrowhead: 'triangle', startBinding: null, endBinding: null, elbowed: false, boundElements: [{ id: 'label', type: 'text' }] },
      { ...base, ...text, id: 'label', x: 250, y: 707, width: 80, height: 35, text: 'label', originalText: 'label', textAlign: 'center', verticalAlign: 'middle', containerId: 'arrow' },
      { ...base, ...text, id: 'words', x: 100, y: 800, width: 330, height: 70, text: 'Hello 你好，世界\nline two', originalText: 'Hello 你好，世界\nline two' },
      { ...base, ...image, id: 'png', x: 100, y: 920, width: 90, height: 60, fileId: 'f1' },
      { ...base, ...image, id: 'svg', x: 260, y: 920, width: 90, height: 60, fileId: 'f2' },
      { ...base, id: 'frame', type: 'frame', x: 430, y: 900, width: 160, height: 100, name: 'Frame' },
      { ...base, id: 'inside', type: 'rectangle', x: 540, y: 930, width: 120, height: 40, frameId: 'frame', backgroundColor: '#ffd43b' },
    ].map((e, i) => ({ ...e, index: `e${String(i).padStart(5, '0')}` })),
    files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: PNG, created: 1 }, f2: { id: 'f2', mimeType: 'image/svg+xml', dataURL: SVG, created: 1 } },
  }
}
/** 黑白四格,看得出裁的是哪一块。 */
function quarters(type: string): string {
  const c = document.createElement('canvas')
  c.width = c.height = 100
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, 100, 100)
  g.fillStyle = '#111'; g.fillRect(0, 0, 50, 50); g.fillRect(50, 50, 50, 50)
  return c.toDataURL(type)
}
/** 最上面是框的名字,框里的东西伸出框的左边;两张裁过的图(一张带圆角、转过)。 */
function edgeScene(): ReturnType<typeof richScene> {
  const [rect, png] = [richScene().elements[0], richScene().elements[7]]
  const crop = { x: 10, y: 20, width: 60, height: 50, naturalWidth: 100, naturalHeight: 100 }
  return {
    elements: [
      { ...rect, id: 'top', type: 'frame', x: 200, y: 40, width: 300, height: 70, name: 'Top', angle: 0, strokeStyle: 'solid', backgroundColor: 'transparent' },
      { ...rect, id: 'out', x: 120, y: 60, width: 200, height: 30, frameId: 'top', backgroundColor: '#1971c2', fillStyle: 'solid', angle: 0 },
      { ...png, id: 'cut', x: 100, y: 600, width: 180, height: 150, fileId: 'q1', crop },
      { ...png, id: 'cut2', x: 400, y: 600, width: 180, height: 150, fileId: 'q2', crop, angle: 0.5, roundness: { type: 3 } },
    ].map((e, i) => ({ ...e, index: `e${String(i).padStart(5, '0')}` })),
    files: { q1: { id: 'q1', mimeType: 'image/png', dataURL: quarters('image/png'), created: 1 }, q2: { id: 'q2', mimeType: 'image/jpeg', dataURL: quarters('image/jpeg'), created: 1 } },
  }
}
const withRich = (text: string, more = richScene()): string => {
  const scene = JSON.parse(parseDrawing(text)!.sceneJson) as { elements: object[] }
  return withSceneJson(text, JSON.stringify({ ...scene, elements: [...scene.elements, ...more.elements], files: more.files }))!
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
  if (params.has('rich')) files.set(notebookPagePath(BOOK, names[0]), withRich(files.get(notebookPagePath(BOOK, names[0]))!))
  if (params.has('rich') && names[1]) files.set(notebookPagePath(BOOK, names[1]), withRich(files.get(notebookPagePath(BOOK, names[1]))!, edgeScene()))
  if (params.has('loose')) files.set(notebookPagePath(BOOK, 'zz000000.excalidraw.md'), withInk(pageText({ paper: 'A4', ...PAPERS.lined }), strokes(9, 24)))
  files.set(BOOK, params.get('view') === 'vertical'
    ? newNotebookText(names).replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: vertical\n')
    : newNotebookText(names))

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
    /** 那一页的整页图(连纸带线),和导出的 PDF 对照用。垫一个看不见的大方块:Xuan 0.2.7 及更早的整页图不算框的名字有多高,框在最顶上时整页会往下偏。 */
    picture: async (file: string, width: number) => {
      const text = files.get(notebookPagePath(BOOK, file))!
      const scene = JSON.parse(parseDrawing(text)!.sceneJson) as { elements: object[] }
      const under = { ...richScene().elements[0], id: 'under', x: -400, y: -400, width: 1600, height: 1900, angle: 0, strokeColor: 'transparent', backgroundColor: 'transparent' }
      const blob = await (await loadXuanPages())!.image({ ...scene, elements: [...scene.elements, under] } as never, readBoard(text), { width, lines: true })
      return new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsDataURL(blob!) })
    },
    /** 换库、切账号之前走的那一道存盘。 */
    flush: () => useDrawStore.getState().flushAll(true),
    external: (path: string, text: string) => { files.set(path, text); for (const fn of listeners) fn(path) },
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
