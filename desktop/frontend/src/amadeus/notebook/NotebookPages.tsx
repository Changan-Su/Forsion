/** 笔记本里正在写的那一页。
 *
 *  一块画布一辈子只绑一个页文件。翻页:旧画布先把邻页的图滑到位,下一页的画布叠在它上面(看不见)装好,
 *  报「第一帧画出来了」再把旧的拿掉。同一时刻最多两块画布,只有上面那块收输入。
 *  翻到哪一页记在 notebookStore 的 `at`:画布里翻的、右栏点的、链接打开的都走它。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { BookFace, BookProps, BookView } from '@forsion/xuan/canvas'
import { notebookPagePath } from '@amadeus-shared/notebook'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate, useI18n } from '../../i18n'
import { ExcalidrawEmbed, type BookHost } from '../blocks/excalidraw/ExcalidrawEmbed'
import type { ShellProps } from '../blocks/excalidraw/boardShell'
import { loadXuanPages } from '../blocks/excalidraw/xuanRuntime'
import { useDrawStore } from '../store/drawingStore'
import { addPage, useNotebooks } from '../store/notebookStore'
import { usePagePicture } from './pagePictures'

registerMessages({
  'notebook.addFailed': { zh: '没能加上新的一页，本子没有改动。', en: 'The new page could not be added. The notebook is unchanged.' },
  'notebook.prev': { zh: '上一页', en: 'Previous page' },
  'notebook.next': { zh: '下一页', en: 'Next page' },
  'notebook.pages': { zh: '页面', en: 'Pages' },
})

const TOOLS_KEY = 'amx.notebook.tools'
const tools: BookHost['tools'] = {
  read() {
    try {
      const v = JSON.parse(localStorage.getItem(TOOLS_KEY) ?? '{}') as unknown
      return v && typeof v === 'object' ? v as Record<string, unknown> : {}
    } catch { return {} }
  },
  write(patch) {
    try { localStorage.setItem(TOOLS_KEY, JSON.stringify({ ...tools.read(), ...patch })) } catch { /* 存不下:这次的笔只在这块画布上有效 */ }
  },
}

interface Layer {
  id: number
  file: string
  view: BookView | null
  ready: boolean
}
let ids = 0
/** 新画布这么久还没画出来就不等了,直接露出来(它自己会说在读取还是读不出)。 */
const GIVE_UP_MS = 6000

export function NotebookPages({ path, shell, onOverview }: { path: string; shell: ShellProps; onOverview: () => void }): React.JSX.Element | null {
  const { t } = useI18n()
  const pages = useNotebooks((s) => s.books[path]?.pages)
  const at = useNotebooks((s) => s.at[path])
  const [layers, setLayers] = useState<Layer[]>([])
  /** 画布里翻过来的:新画布从这个画面开始,不重新摆。 */
  const arriving = useRef<{ file: string; view: BookView } | null>(null)
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!at) return
    const view = arriving.current?.file === at ? arriving.current.view : null
    arriving.current = null
    setLayers((now) => (now.at(-1)?.file === at ? now : [...now.filter((l) => l.ready).slice(-1), { id: ++ids, file: at, view, ready: false }]))
  }, [at])

  const settle = useCallback((id: number) => {
    setLayers((now) => {
      const top = now.at(-1)
      return top?.id === id && !top.ready ? [{ ...top, ready: true }] : now
    })
  }, [])

  // 键盘跟过去:旧画布带着焦点卸载以后,方向键和 PageDown 还要能接着翻
  const top = layers.at(-1)
  useEffect(() => {
    if (!top?.ready) return
    const now = document.activeElement
    if (now && now !== document.body && !host.current?.contains(now)) return
    host.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(top.file)}"] .excalidraw`)?.focus({ preventScroll: true })
  }, [top?.id, top?.ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // 左右两页先读好;翻远了的放掉,一本翻到底不会把每一页都留在内存里
  const near = useMemo(() => {
    const i = pages?.indexOf(at ?? '') ?? -1
    return i < 0 || !pages ? [] : pages.slice(Math.max(0, i - 1), i + 2)
  }, [pages, at])
  const loaded = useRef(new Set<string>())
  useEffect(() => {
    const store = useDrawStore.getState()
    const keep = new Set(near.map((file) => notebookPagePath(path, file)))
    for (const page of keep) { loaded.current.add(page); void store.load(page, page) }
    const timer = setTimeout(() => {
      for (const page of loaded.current) {
        if (keep.has(page)) continue
        useDrawStore.getState().release(page)
        if (!useDrawStore.getState().entries[page]) loaded.current.delete(page)
      }
    }, 3000)
    return () => clearTimeout(timer)
  }, [near, path])

  const open = useCallback(async (file: string, view: BookView): Promise<boolean> => {
    const page = notebookPagePath(path, file)
    const from = useNotebooks.getState().at[path]
    // 画布等 8 秒没等到就自己滑回去:比它早一点放弃,免得它滑回去之后又翻过来
    const slow = Symbol()
    const got = await Promise.race([useDrawStore.getState().load(page, page), new Promise((resolve) => setTimeout(() => resolve(slow), 7000))])
    // 等的时候已经从总览或链接去了别的页:不再把人拉回来
    if (got === slow || useNotebooks.getState().at[path] !== from) return false
    arriving.current = { file, view }
    useNotebooks.getState().goTo(path, file)
    return true
  }, [path])

  if (!pages) return null
  return (
    <div ref={host} className="amx-book">
      {layers.map((layer, i) => (
        <Page
          key={layer.id} path={path} layer={layer} pages={pages} front={i === layers.length - 1} alone={layers.length === 1}
          shell={shell} onOverview={onOverview} onSettled={settle} open={open} t={t}
        />
      ))}
    </div>
  )
}

function Page({ path, layer, pages, front, alone, shell, onOverview, onSettled, open, t }: {
  path: string
  layer: Layer
  pages: string[]
  front: boolean
  alone: boolean
  shell: ShellProps
  onOverview: () => void
  onSettled: (id: number) => void
  open: (file: string, view: BookView) => Promise<boolean>
  t: (key: string) => string
}): React.JSX.Element {
  const page = notebookPagePath(path, layer.file)
  const status = useDrawStore((s) => s.entries[page]?.status)
  // 这一页刚被删、画布还没换走的那一下:页码先停在原来的位置
  const last = useRef(0)
  const found = pages.indexOf(layer.file)
  if (found >= 0) last.current = found
  const index = Math.min(last.current, pages.length - 1)
  const [prev, next] = [pages[index - 1], found < 0 ? undefined : pages[index + 1]]

  // 画布翻不了页(Xuan 太旧),或者这一页压根没有画布(缺失、坏档):页码和前后由这边画
  const [turns, setTurns] = useState(true)
  useEffect(() => { void loadXuanPages().then((p) => setTurns(!!p)) }, [])
  const broken = status === 'missing' || status === 'corrupt'
  useEffect(() => {
    if (layer.ready) return
    if (broken || (!turns && status === 'ok')) { onSettled(layer.id); return }
    const timer = setTimeout(() => onSettled(layer.id), GIVE_UP_MS)
    return () => clearTimeout(timer)
  }, [layer.id, layer.ready, broken, turns, status, onSettled])

  const own = useDrawStore((s) => s.entries[page]?.settings)
  const props: BookProps = {
    index,
    count: pages.length,
    prev: useFace(prev ? notebookPagePath(path, prev) : null, front, own),
    next: useFace(next ? notebookPagePath(path, next) : null, front, own),
    onTurn: (delta, view) => {
      const file = delta < 0 ? prev : next
      return file ? open(file, view) : false
    },
    onAdd: async (view) => {
      const file = own ? await addPage(path, own, layer.file) : null
      if (!file) {
        notifyApp({ text: translate('notebook.addFailed'), level: 'error', receipt: true, sticky: false })
        return false
      }
      return open(file, view)
    },
    onOverview,
    onReady: () => onSettled(layer.id),
  }
  const go = (file: string | undefined): void => { if (file) useNotebooks.getState().goTo(path, file) }
  return (
    <div className="amx-book-page" data-page={layer.file} data-hidden={(!layer.ready && !alone) || undefined} data-under={!front || undefined}>
      <ExcalidrawEmbed target={page} pagePath={page} rememberViewport={false} book={{ props, view: layer.view, tools }} {...shell} />
      {front && (broken || !turns) && (
        <div className="amx-book-pill">
          <button type="button" aria-label={t('notebook.prev')} title={t('notebook.prev')} disabled={!prev} onClick={() => go(prev)}><ChevronLeft size={16} /></button>
          <button type="button" className="amx-book-pill-n" aria-label={t('notebook.pages')} title={t('notebook.pages')} onClick={onOverview}>{index + 1} / {pages.length}</button>
          <button type="button" aria-label={t('notebook.next')} title={t('notebook.next')} disabled={!next} onClick={() => go(next)}><ChevronRight size={16} /></button>
        </div>
      )}
    </div>
  )
}

/** 邻页的样子。读好之前先按这一页的纸画一张空的。 */
function useFace(page: string | null, on: boolean, like: BookFace['settings'] | undefined): BookFace | null {
  const settings = useDrawStore((s) => (page && s.entries[page]?.status === 'ok' ? s.entries[page].settings : undefined))
  const loaded = !!settings
  const width = Math.min(1500, Math.round(820 * Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)))
  const picture = usePagePicture('face', page, width, on && loaded)
  const image = picture?.url ?? undefined
  return useMemo(() => {
    const paper = settings ?? like
    return page && paper ? { settings: paper, image } : null
  }, [page, settings, like, image])
}
