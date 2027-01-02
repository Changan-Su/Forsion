import { fileReferenceKey } from '../../store/fileIdentity'
/** `![[画板.excalidraw]]` → 可编辑的 Excalidraw 画布(照 DatabaseEmbed 的 `![[x.db]]` 先例)。
 *  文件是 Obsidian Excalidraw 插件(zsviczian)同款的 `.excalidraw.md`,同一个库两边可互开
 *  —— 格式细节见 shared/amadeus/excalidraw/format。 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { lazyRetry } from '../../../lazyRetry'
import { holdDrawing, useDrawStore, registerDrawingApplier, type DrawingRemoteApplier } from '../../store/drawingStore'
import { mergeScenes, sameElements, type SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { useVisualTheme as useTheme } from '../../../stores/themeStore'
import { registerMessages, useI18n } from '../../../i18n'
import { amadeus } from '../../api'
import type { BoardSettings } from '@amadeus-shared/excalidraw/board'
import { usePageStore } from '../../store/pageStore'
import { fileViewKey, readFileView, writeFileView } from '../../lib/fileViewMemory'

import { usePluginStore } from '../../plugins/pluginStore'
import { XUAN_ID } from './xuanSource'
import { sendToTanguProps } from './boardSendToTangu'
import type { ShellProps } from './boardShell'
import type { BookFace, BookProps, BookView } from '@forsion/xuan/canvas'

/** 上下滚动用的那几样。Xuan 0.2.7 / 0.2.8 的类型里还没有,旧组件收到也不看;钉上带 `pages.vertical` 的版本以后换成它自己的类型。
 *  每一项的约定写在 Xuan 的 canvasTypes.ts。 */
export interface BookStrip {
  ids: readonly string[]
  page(i: number): (BookFace & { stale?: boolean }) | null
  onRange(first: number, last: number): void
  onGo(i: number, view: BookView): boolean | void | Promise<boolean | void>
  onInk(i: number, elements: readonly unknown[]): Promise<boolean>
  registerFlush?(flush: () => void): () => void
}
export type StripBookProps = Omit<BookProps, 'prev' | 'next' | 'onTurn'> & { strip: BookStrip; asleep: boolean; view: BookView | null }

/** 笔记本的一页:只在 AmadeusNotebookView 里给。 */
export interface BookHost {
  props: BookProps | StripBookProps
  /** 翻过来的那一刻画面停在哪;null = 按页摆好。 */
  view: { x: number; y: number; z: number } | null
  /** 笔、颜色、粗细整个应用共用一份:翻一页不该换笔,页文件里也不写它。 */
  tools: { read(): Record<string, unknown>; write(patch: Record<string, unknown>): void }
}

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
    EXCALIDRAW_EXPORT_SOURCE?: string
  }
}

const ExcalidrawCanvasLazy = lazyRetry(() => import('./ExcalidrawCanvas'))
/** Xuan 的 `chrome` 档(笔记卡片里的精简工具岛)。Genesis 钉的 npm 版类型里还没有它 —— 放宽类型传;
 *  旧 Xuan 忽略这个 prop,编辑态退回整套界面,照样能用。 */
type CanvasWithChrome = React.ComponentType<Omit<React.ComponentProps<typeof ExcalidrawCanvasLazy>, 'book'> & { chrome?: 'full' | 'embed'; book?: BookHost['props'] }>
const ExcalidrawCanvas = ExcalidrawCanvasLazy as unknown as CanvasWithChrome

// 嵌入层(unified/embedLayer)的独立 React 根也渲染本组件 —— 那里靠 HostLocaleProvider 拿到 useI18n(评审 R-15)。
registerMessages({
  'drawembed.disabled': { zh: '在插件设置中启用 Forsion-Xuan 即可打开白板。', en: 'Enable Forsion-Xuan in plugin settings to open this drawing.' },
  'drawembed.loading': { zh: '读取画板…', en: 'Loading drawing…' },
  'drawembed.missing': { zh: '画板文件缺失：', en: 'Drawing file not found: ' },
  'drawembed.corrupt': { zh: '画板文件读不出场景数据，已进入只读保护。', en: "Can't read the drawing's scene data, so it is open read-only." },
  'drawembed.reveal': { zh: '在文件管理器中显示', en: 'Show in file manager' },
  'drawembed.loadingEditor': { zh: '加载画板编辑器…', en: 'Loading drawing editor…' },
})

/** preview:Desk 磁贴 / 笔记卡片的只读缩略(整张适配、引擎界面全收);同样一笔不写。
 *  chrome:交给 Xuan 的界面档(笔记卡片编辑态 = 'embed');不传 = 引擎缺省(整套)。
 *  rememberViewport=false:不读也不写 fileViewMemory 的视口(笔记卡片每次从整张适配开始)。 */
export function ExcalidrawEmbed({ target, pagePath, readOnly = false, preview = false, chrome, rememberViewport = true, book, ...shell }: {
  target: string
  pagePath: string
  readOnly?: boolean
  preview?: boolean
  chrome?: 'full' | 'embed'
  rememberViewport?: boolean
  book?: BookHost
} & ShellProps): React.JSX.Element {
  const disabled = usePluginStore(s => s.disabledIds.includes(XUAN_ID))
  // 只订阅用得到的几项:每次存盘都会换掉整个条目,订阅条目本身就是写一笔、整块画布重渲染一次
  const key = fileReferenceKey(pagePath, target)
  const status = useDrawStore((s) => s.entries[key]?.status)
  const path = useDrawStore((s) => s.entries[key]?.path ?? null)
  const identity = useDrawStore((s) => s.entries[key]?.identity)
  const settings = useDrawStore((s) => s.entries[key]?.settings)
  const hasScene = useDrawStore((s) => !!s.entries[key]?.scene)
  const generation = useDrawStore((s) => s.gen)
  const { t } = useI18n()
  useEffect(() => {
    void useDrawStore.getState().load(pagePath, target) // 幂等,多处嵌入共用一次载入
  }, [pagePath, target, generation])

  if (disabled) return <div className="amx-draw amx-draw-state">{t('drawembed.disabled')}</div>
  if (!status || !settings || status === 'loading') {
    return <div className="amx-draw amx-draw-state">{t('drawembed.loading')}</div>
  }
  if (status === 'missing') {
    return (
      <div className="amx-draw amx-draw-state">
        {t('drawembed.missing')}<code>{target}</code>
        <button className="amx-db-linkbtn" onClick={() => void useDrawStore.getState().reload(pagePath, target)}>{t('common.retry')}</button>
      </div>
    )
  }
  if (status === 'corrupt' || !hasScene) {
    return (
      <div className="amx-draw amx-draw-state">
        {t('drawembed.corrupt')}
        {path && (
          <button className="amx-db-linkbtn" onClick={() => void amadeus.revealInFileManager(path)}>
            {t('drawembed.reveal')}
          </button>
        )}
        <button className="amx-db-linkbtn" onClick={() => void useDrawStore.getState().reload(pagePath, target)}>{t('common.retry')}</button>
      </div>
    )
  }
  return <Board key={`${generation}:${identity ?? target}`} target={identity ?? key} settings={settings} context={pagePath === path ? '' : pagePath} generation={generation} readOnly={readOnly || preview} preview={preview} chrome={chrome} rememberViewport={rememberViewport} book={book} {...shell} />
}

/** 只在 entry 成 ok 后挂载,好把 initialData 一次性定种:<Excalidraw> 挂载后自持编辑态,
 *  initialData 之后再变它也不看。种子必须取 seedFor(最新落盘态,含防抖窗内的 pending)——
 *  取初次载入的旧 scene 就是「白板关掉重开回到旧内容」,旧种子再画一笔还会盖掉磁盘新内容。 */
function Board({ target, settings: saved, context, generation, readOnly = false, preview = false, chrome, rememberViewport = true, book, ...shell }: {
  target: string
  settings: BoardSettings
  context: string
  generation: number
  readOnly?: boolean
  preview?: boolean
  chrome?: 'full' | 'embed'
  rememberViewport?: boolean
  book?: BookHost
} & ShellProps): React.JSX.Element {
  const owner = useRef({})
  // 笔记本里没有无限画布:手工排进目录的无限白板按 A4 显示,文件不改
  const settings = useMemo(() => (book && !saved.paper ? { ...saved, paper: 'A4' as const } : saved), [saved, !book])
  const [seed] = useState(() => useDrawStore.getState().seedFor(target) ?? {})
  const applier = useRef<DrawingRemoteApplier | null>(null)
  /** 画布装好以后报过第一次场景了(见 onSceneChange)。 */
  const loaded = useRef(false)
  const [initialTools] = useState(() => book ? book.tools.read() : useDrawStore.getState().toolsFor(target))
  const root = usePageStore((s) => s.vaultRoot)
  const path = useDrawStore((s) => s.entries[target]?.path ?? '')
  const memoryKey = fileViewKey('drawing', root, path, context)
  const [viewport] = useState(() => (book ? book.view : rememberViewport ? readFileView('drawing', memoryKey) : null))
  // 卸载即冲刷:防抖里的最后一笔立即落盘,scene 种子随之推进,下次挂载才拿得到最新内容。
  // 只读(分享页)一笔都没写过,不冲刷也不接任何写回调 —— 桥的 writeDrawing 本就会拒,这里在源头就不发。
  useEffect(() => {
    const letGo = holdDrawing(target)
    return () => {
      letGo()
      if (!readOnly && useDrawStore.getState().gen === generation) void useDrawStore.getState().flush(target)
    }
  }, [target, generation, readOnly])
  const mode = useTheme((s) => s.mode) // 注意:themeStore 的 lang 是**设计语言**(genesis-2/soft…),不是界面语言
  const { locale, t } = useI18n()
  return (
    <div className="amx-draw" onPointerDown={(e) => e.stopPropagation()}>
      <Suspense fallback={<div className="amx-draw-state">{t('drawembed.loadingEditor')}</div>}>
        <ExcalidrawCanvas
          initialData={seed}
          initialTools={initialTools}
          initialViewport={viewport}
          onViewportChange={(view) => { if (rememberViewport && !book && !readOnly && useDrawStore.getState().gen === generation) writeFileView('drawing', memoryKey, view) }}
          theme={mode}
          // ⚠️ 画布加载语言包时会伸手改 `document.documentElement` 的 lang 与 dir(它自己的全局约定)。
          // 而本 App 的 i18n(i18n.tsx:1910)也在写 html[lang] —— 必须喂同一个 locale,两边才不打架。
          langCode={locale === 'zh' ? 'zh-CN' : 'en'}
          settings={settings}
          viewMode={readOnly}
          preview={preview}
          {...shell}
          {...(chrome ? { chrome } : {})}
          {...(book ? { book: book.props } : {})}
          onSettings={(patch) => {
            if (readOnly || useDrawStore.getState().gen !== generation) return
            const { tools, ...rest } = patch
            if (book && tools) book.tools.write(tools)
            const mine = book ? rest : patch
            if (Object.keys(mine).length) void useDrawStore.getState().setSettings(target, mine)
          }}
          onSceneChange={(readScene) => {
            const store = useDrawStore.getState()
            if (store.gen !== generation) return
            if (!loaded.current) {
              loaded.current = true
              // 从取种子到引擎装好隔着几百毫秒。这中间别处写进来的(图片页上的笔、Agent、另一台设备)画布没见过,照它报的存就冲掉了。
              // 登记应用器那一刻补也不行:引擎随后才装入种子,补的又被盖掉。第一次报场景 = 已经装好
              const now = store.seedFor(target)
              if (now && now !== seed && !sameElements(seed.elements ?? [], now.elements ?? [])) {
                applier.current?.(now)
                if (!readOnly) store.save(target, JSON.stringify(mergeScenes(JSON.parse(readScene()) as SceneLike, now)), owner.current)
                return
              }
            }
            // 只交读取函数:整块板等真正要存时才序列化一次
            if (!readOnly) store.save(target, readScene, owner.current)
          }}
          registerApplier={(fn) => {
            if (useDrawStore.getState().gen !== generation) return () => {}
            applier.current = fn
            const off = registerDrawingApplier(target, fn, owner.current)
            return () => { off(); if (applier.current === fn) applier.current = null }
          }}
          // 右键「发给 Tangu」(boardSendToTangu.ts):放宽类型展开传,钉的 Xuan 0.1.0 类型里还没有这个 prop。
          {...sendToTanguProps(path, readOnly)}
        />
      </Suspense>
    </div>
  )
}
