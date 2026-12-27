/** 上下滚动的笔记本:所有页竖着连成一条,管事的那一页是画布,别的页是整页图。滚动、落笔归哪一页、什么时候换手都由 Xuan 定
 *  (约定写在它的 canvasTypes.ts),这里管三件事:挂哪几块画布(stripLayers)、把屏上那几页的图备好、把写在图上的笔存下去。
 *
 *  - 新画布装好之前,旧的照常能滚能写;不设「等几秒就硬换」,只有这一页压根没有画布(缺失、坏档)才由这边直接换。
 *  - 现在是哪一页仍记在 notebookStore 的 `at`:画布里滚到的、右栏点的、链接打开的都走它。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookView } from '@forsion/xuan/canvas'
import { notebookPagePath } from '@amadeus-shared/notebook'
import type { BoardSettings } from '@amadeus-shared/excalidraw/board'
import { sameElements, type SceneElement, type SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate } from '../../i18n'
import { ExcalidrawEmbed, type BookStrip } from '../blocks/excalidraw/ExcalidrawEmbed'
import type { ShellProps } from '../blocks/excalidraw/boardShell'
import { appendInk, registerInkHolder, useDrawStore } from '../store/drawingStore'
import { useNotebooks } from '../store/notebookStore'
import { HostPill, faceWidth, tools, useAddPage, useNearPages, type NotebookPagesProps } from './bookParts'
import { faceBehind, usePagePicture } from './pagePictures'
import { bringPage, comingOf, dropPages, frontOf, settlePage, type StripLayer } from './stripLayers'

registerMessages({
  'notebook.inkFailed': { zh: '这一页读不出来，刚写在上面的几笔没有存下。', en: 'This page could not be read, so what you just wrote on it was not saved.' },
})

interface Look { settings: BoardSettings; image?: string }
let ids = 0

export function StripPages({ path, shell, onOverview }: NotebookPagesProps): React.JSX.Element | null {
  const pages = useNotebooks((s) => s.books[path]?.pages)
  const at = useNotebooks((s) => s.at[path])
  const [layers, setLayers] = useState<StripLayer[]>([])
  const mounted = useRef(layers)
  mounted.current = layers
  const [near, setNear] = useState<readonly string[]>([])
  const [looks, setLooks] = useState<Record<string, Look>>({})
  const host = useRef<HTMLDivElement>(null)
  const gen = useRef(useDrawStore.getState().gen)
  /** 每块画布挂上时那一页有什么。换下来时不一样了 = 写过,有撤销历史要留。 */
  const seeds = useRef(new Map<number, SceneLike | null | undefined>())
  const asked = useRef(0)

  const bring = useCallback(async (file: string, view: BookView | null): Promise<boolean> => {
    const turn = ++asked.current
    const page = notebookPagePath(path, file)
    const front = frontOf(mounted.current)
    // 换走以后那一页只剩图:刚写的先存下去,图才照着它画
    if (front && front.file !== file) void useDrawStore.getState().flush(notebookPagePath(path, front.file))
    await useDrawStore.getState().load(page, page)
    if (turn !== asked.current) return true // 等着的时候又去了别处:听后来的
    if (!useNotebooks.getState().books[path]?.pages.includes(file)) return false
    const id = ++ids
    seeds.current.set(id, useDrawStore.getState().seedFor(page))
    setLayers((now) => bringPage(now, file, view, id))
    useNotebooks.getState().goTo(path, file)
    return true
  }, [path])

  // 总览、链接、删掉当前页:`at` 从外面变了
  useEffect(() => {
    if (!at) return
    if ((comingOf(mounted.current) ?? frontOf(mounted.current))?.file !== at) void bring(at, null)
  }, [at, bring])
  useEffect(() => { if (pages) setLayers((now) => dropPages(now, pages)) }, [pages])
  useEffect(() => {
    const alive = new Set(layers.map((l) => l.id))
    for (const id of seeds.current.keys()) if (!alive.has(id)) seeds.current.delete(id)
  }, [layers])

  /** 最近一块报「画好了」的画布。 */
  const [ready, setReady] = useState(0)
  const settle = useCallback((id: number) => {
    setReady(id)
    setLayers((now) => settlePage(now, id, (old) => {
      const page = notebookPagePath(path, old.file)
      const wrote = !sameElements(seeds.current.get(old.id)?.elements ?? [], useDrawStore.getState().seedFor(page)?.elements ?? [])
      return wrote && !!useNotebooks.getState().books[path]?.pages.includes(old.file)
    }))
  }, [path])

  // 键盘跟着管事的画布走:旧画布睡着或卸掉以后,PageDown 和撤销还要能用
  const front = frontOf(layers)
  useEffect(() => {
    if (!front || front.id !== ready) return
    const now = document.activeElement
    if (now && now !== document.body && !host.current?.contains(now)) return
    host.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(front.file)}"] .excalidraw`)?.focus({ preventScroll: true })
  }, [front?.id, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  useNearPages(path, near)
  const onLook = useCallback((file: string, look: Look | null) => {
    setLooks((now) => {
      if (look) return { ...now, [file]: look }
      if (!(file in now)) return now
      const { [file]: _gone, ...rest } = now
      return rest
    })
  }, [])

  const strip = useMemo<BookStrip>(() => ({
    ids: pages ?? [],
    page: (i) => {
      const file = pages?.[i]
      const look = file === undefined ? undefined : looks[file]
      return look ? { ...look, stale: faceBehind(notebookPagePath(path, file!)) } : null
    },
    onRange: (first, last) => {
      const files = (pages ?? []).slice(first, last + 1)
      setNear((now) => (now.length === files.length && now.every((f, i) => f === files[i]) ? now : files))
    },
    onGo: (i, view) => {
      const file = pages?.[i]
      return file === undefined ? false : bring(file, view)
    },
    onInk: async (i, elements) => {
      const file = pages?.[i]
      if (file === undefined || useDrawStore.getState().gen !== gen.current) return false
      const page = notebookPagePath(path, file)
      const ink = elements as readonly SceneElement[]
      if (appendInk(page, ink)) return true
      await useDrawStore.getState().load(page, page)
      if (useDrawStore.getState().gen === gen.current && appendInk(page, ink)) return true
      notifyApp({ text: translate('notebook.inkFailed'), level: 'error', receipt: true, sticky: false })
      return false
    },
    registerFlush: registerInkHolder,
  }), [pages, looks, path, bring])

  if (!pages) return null
  return (
    <div ref={host} className="amx-book">
      {near.map((file) => <PageLook key={file} path={path} file={file} onLook={onLook} />)}
      {layers.map((layer) => (
        <Page key={layer.id} path={path} layer={layer} pages={pages} strip={strip} shell={shell} onOverview={onOverview} onSettled={settle} bring={bring} />
      ))}
    </div>
  )
}

/** 屏上那几页各挂一个:纸和图有了、换了,就报上去。 */
function PageLook({ path, file, onLook }: { path: string; file: string; onLook: (file: string, look: Look | null) => void }): null {
  const page = notebookPagePath(path, file)
  const settings = useDrawStore((s) => (s.entries[page]?.status === 'ok' ? s.entries[page].settings : undefined))
  const broken = useDrawStore((s) => s.entries[page]?.status === 'missing' || s.entries[page]?.status === 'corrupt')
  const image = usePagePicture('face', page, faceWidth(), !!settings)?.url ?? undefined
  useLayoutEffect(() => {
    if (settings) onLook(file, { settings, image })
    else if (broken) onLook(file, null) // 文件没了、坏了:不能还摆着原来的样子
  }, [file, settings, broken, image, onLook])
  useEffect(() => () => onLook(file, null), [file, onLook]) // 离开屏幕以后图会被收走,不能再给
  return null
}

function Page({ path, layer, pages, strip, shell, onOverview, onSettled, bring }: {
  path: string
  layer: StripLayer
  pages: string[]
  strip: BookStrip
  shell: ShellProps
  onOverview: () => void
  onSettled: (id: number) => void
  bring: (file: string, view: BookView | null) => Promise<boolean>
}): React.JSX.Element {
  const page = notebookPagePath(path, layer.file)
  const status = useDrawStore((s) => s.entries[page]?.status)
  // 这一页刚被删、画布还没换走的那一下:页码先停在原来的位置
  const last = useRef(0)
  const found = pages.indexOf(layer.file)
  if (found >= 0) last.current = found
  const index = Math.min(last.current, pages.length - 1)
  const front = layer.state === 'front'
  const broken = status === 'missing' || status === 'corrupt'
  useEffect(() => { if (broken && layer.state === 'coming') onSettled(layer.id) }, [broken, layer.id, layer.state, onSettled])
  const onAdd = useAddPage(path, layer.file, bring)
  return (
    <div className="amx-book-page" data-page={layer.file} data-hidden={layer.state === 'coming' || undefined} data-under={!front || undefined} data-asleep={layer.state === 'asleep' || undefined} inert={!front || undefined}>
      <ExcalidrawEmbed
        target={page} pagePath={page} rememberViewport={false} {...shell}
        book={{ props: { index, count: pages.length, strip, asleep: layer.state === 'asleep', view: layer.view, onAdd, onOverview, onReady: () => onSettled(layer.id) }, view: layer.view, tools }}
      />
      {front && broken && <HostPill path={path} pages={pages} index={index} next={found < 0 ? undefined : pages[index + 1]} onOverview={onOverview} />}
    </div>
  )
}
