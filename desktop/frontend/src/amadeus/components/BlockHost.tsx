import { requestLink } from '@amadeus/lib/linkRequest'
import { Suspense, createContext, memo, useContext, useEffect, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { lazyRetry } from '../../lazyRetry'
import { Columns2, Copy, Link2, Maximize2, Trash2 } from 'lucide-react'
import { useDroppable } from '@dnd-kit/core'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { stripPageBasename } from '@amadeus-shared/compiler/names'
import { toAssetUrl } from '@amadeus-shared/assets'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { isPlainNoteRef } from '@amadeus-shared/builtinTypes'
// 音视频后缀与时刻锚解析共用 shared 一份(三条分类链免得再漂;那份刻意不含 mkv|avi)。
import { parseMediaLinkInner, VIDEO_EXT_RE, mediaLabel, embedUrlOf} from '@amadeus-shared/pdfLink'
import { MediaPlayer } from './MediaPlayer'
import { WebEmbed } from './WebEmbed'
import type { EmbedResolved } from '@amadeus-shared/ipc'
import { getBlockType } from '../blocks/registry'
import { EmbeddedDatabase } from '../blocks/database/EmbeddedDatabase'
import { ExcalidrawEmbed } from '../blocks/excalidraw/ExcalidrawEmbed'
import { BookmarkCard } from './BookmarkCard'
import { ButtonBlock } from '../blocks/button/ButtonBlock'
import { parseButtonBlock, serializeButtonBlock } from '../blocks/button/format'
import { useBlockSelection } from '../store/blockSelection'
import { OverlayAt } from '../lib/clampMenu'
import { OverlayPortal } from '../lib/overlayPortal'
import { attachResizeHandle } from '../lib/imageResize'
import { usePageStore, useScopedPageStore } from '../store/pageStore'
import { usePluginStore, findEmbedRenderer } from '../plugins/pluginStore'
import { PluginEmbed } from '../blocks/plugin/PluginEmbed'
import { amadeus } from '../api'
import { resolveFileName } from '../lib/vaultFiles'
import { registerMessages, useI18n } from '../../i18n'

registerMessages({
  'blockhost.openTitle': { zh: '打开（⌘/Ctrl+点击在新标签页打开）', en: 'Open (⌘/Ctrl+click to open in a new tab)' },
  'blockhost.openAria': { zh: '打开引用的内容', en: 'Open the referenced content' },
  'blockhost.viewSource': { zh: '查看源码', en: 'View source' },
  'blockhost.dragHandle': { zh: '点击打开菜单，按住拖动', en: 'Click for menu, hold to drag' },
  'blockhost.addBelow': { zh: '在下方插入块', en: 'Add block below' },
  'blockhost.copyEmbedRef': { zh: '复制嵌入引用', en: 'Copy embed reference' },
  'blockhost.duplicate': { zh: '复制块', en: 'Duplicate block' },
  'blockhost.moveToColumn': { zh: '移到新列', en: 'Move to new column' },
  'blockhost.removeEmbed': { zh: '移除嵌入', en: 'Remove embed' },
  'blockhost.delete': { zh: '删除', en: 'Delete' },
  'blockhost.openInTab': { zh: '在 Forsion 标签页中打开', en: 'Open in a Forsion tab' },
  'blockhost.openPdfInTab': { zh: '在 Forsion 标签页中打开', en: 'Open in a Forsion tab' },
  'blockhost.openWithSystem': { zh: '用系统默认程序打开', en: 'Open with the default app' },
  'blockhost.open': { zh: '打开 ↗', en: 'Open ↗' },
  'blockhost.startAt': { zh: '起播时刻', en: 'Start time' },
  'blockhost.badAnchor': { zh: '锚点无效 · 从 0 秒起播', en: 'Invalid anchor · playing from 0:00' },
  'blockhost.collapse': { zh: '收起', en: 'Collapse' },
  'blockhost.expand': { zh: '展开', en: 'Expand' },
  'blockhost.loadingPdf': { zh: '加载 PDF…', en: 'Loading PDF…' },
  'blockhost.embedBadgeTitle': { zh: '跨笔记嵌入（只读）', en: 'Cross-note embed (read-only)' },
  'blockhost.embedBadge': { zh: '↪ 嵌入', en: '↪ Embed' },
  'blockhost.editAtSource': { zh: '去源头编辑', en: 'Edit at the source' },
  'blockhost.resolving': { zh: '解析中…', en: 'Resolving…' },
  'blockhost.embedMissing': { zh: '嵌入丢失：', en: 'Embed missing: ' },
  'blockhost.unknownType': { zh: '未知块类型：{type}', en: 'Unknown block type: {type}' },
})

// PDF 预览用内置阅读器的内嵌形态(Chromium 内置 iframe 阅读器观感突兀且不认主题)。
// 懒加载:pdf.js viewer 较重,chunk 与独立 PDF 视图共用,笔记里真有 PDF 块才拉。
const PdfEmbedViewer = lazyRetry(() => import('../pdf/PdfAnnotator').then((m) => ({ default: m.PdfAnnotator })))

const noop = (): void => {}

export type EmbedDisplayState = EmbedResolved | null | 'loading'
export type EmbedIdentity = { target: string; pagePath: string }

export function embedIdentityChanged(previous: EmbedIdentity | null, next: EmbedIdentity): boolean {
  return previous?.target !== next.target || previous?.pagePath !== next.pagePath
}

/** Keep the displayed embed instance when a background refresh returns the same payload. */
export function updateEmbedDisplayState(previous: EmbedDisplayState, next: EmbedResolved | null): EmbedDisplayState {
  if (previous === 'loading') return next
  if (previous === null && next === null) return previous
  if (previous && next && previous.owner === next.owner && previous.type === next.type && previous.content === next.content) {
    return previous
  }
  return next
}

/** A host surface (e.g. the mindmap plugin's canvas) that OWNS block structure. When present, a block's
 *  NOTE-structural editor commands are neutralized — backspace-merge / delete-empty at the edges,
 *  move up/down, arrow-out to a flat-adjacent block — because in a mindmap those keystrokes would
 *  silently create orphan roots / delete nodes / move content between unrelated nodes.
 *  `insertAfter` is NOT neutralized but REROUTED: content that can't be merged into the current
 *  block (a `/数据库` `![[x.db]]` scaffold, a code block, Shift+Enter) must still land somewhere —
 *  the surface decides where (a mindmap makes it a child node). Dropping it on the floor is how a
 *  `/数据库` in a non-empty node became "创建了文件但什么也没出现" (user-reported).
 *  Content editing, the slash menu, embeds and wiki links always stay. */
export interface BlockSurface {
  insertAfter: (blockId: string, content: string) => void
}
export const BlockSurfaceContext = createContext<BlockSurface | null>(null)

/** A block whose entire content is a single `![[ ]]` is a cross-note embed. */
const EMBED_RE = /^!\[\[([^\]\n]+)\]\]$/
/** `![[pic.png]]` (optionally `![[pic.png|width]]`) is an image transclusion, not a block embed. */
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i
/** `![[report.pdf]]` — a non-image file transclusion (has a file extension, no block anchor `#`) → file card. */
const FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i
/** `![[tasks.db]]` — a Database file transclusion → interactive table (see blocks/database). */
const DB_EXT_RE = /\.db$/i
/* 可内联预览的文件类型(经 amadeus-asset:// 协议;PDF 用 Chromium 内置阅读器,音视频靠协议的 Range 支持 seek)。 */
const PDF_EXT_RE = /\.pdf$/i

/** 嵌入块“二次选中”时,预览上方浮出的可编辑源码行(![[目标]])。回车/失焦提交→重解析,Esc 取消。
 *  刻意用原生 <input>(非 mini 编辑器):就一行链接文本,所见即所得改目标即可。 */
function EmbedSourceLine({
  content,
  onCommit,
  onDone,
}: {
  content: string
  onCommit: (v: string) => void
  onDone: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const valRef = useRef(content) // 追踪当前值,供卸载兜底提交(此时 DOM 可能已 detach)
  const done = useRef(false)
  // done 闩:Enter/Esc/blur/卸载 只认第一次。提交值取自 valRef,不依赖仍挂载的 DOM。
  const finish = (commit: boolean): void => {
    if (done.current) return
    done.current = true
    if (commit) {
      const v = valRef.current.trim()
      if (v && v !== content.trim()) onCommit(v)
    }
    onDone()
  }
  const finishRef = useRef(finish)
  finishRef.current = finish
  useEffect(() => {
    const el = ref.current
    if (el) {
      el.focus()
      el.select() // 刻意编辑触发(双击):全选待重打。被动 arrow-in 触发已押后,不会误全选覆盖
    }
    // 卸载兜底提交:外部点击清 activeEmbed 会直接卸载本组件,触控/笔/滚动条/程序化导航未必先触发 blur;
    // 不在此提交则用户改的 ![[目标]] 被静默丢弃(Codex M5)。已 Enter/Esc/blur 过则 done 闩令其空转。
    return () => finishRef.current(true)
  }, [])
  return (
    <div className="block-body embed-src-line">
      <input
        ref={ref}
        className="embed-src-input"
        defaultValue={content}
        spellCheck={false}
        onChange={(e) => {
          valRef.current = e.currentTarget.value
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            finish(false)
          }
        }}
        onBlur={() => finish(true)}
      />
    </div>
  )
}

/** Universal wrapper around any block: drag handle + actions + the resolved BlockType editor.
 *  A block whose content is just `![[note#id]]` renders the target read-only with a source link. */
export const BlockHost = memo(function BlockHost({
  blockId,
  autoFocus,
  readOnly,
  webEmbedMenuLocked,
  gutterLead,
  shareTables,
}: {
  blockId: string
  autoFocus?: boolean
  /** 只读呈现(Dashboard 的「编辑锁定」浏览态):文字不可改、无斜杠菜单,但双链可点、嵌入照常活。 */
  readOnly?: boolean
  /** 网格锁定布局时仍允许操作正文，网页嵌入菜单的两项操作都会增删卡片。 */
  webEmbedMenuLocked?: boolean
  /** 塞进左侧手柄槽的额外按钮(现只有标题折叠箭头)。⚠️必须进 .block-gutter 这条 flex ——
   *  行壳(.amx-hfold-wrap)与块的左缘差着一个 .edge-zone(14px,且「大杂烩行」还不渲染),
   *  在行壳里绝对定位怎么算都会压到 ⠿ 上(2026-08-08 实测)。 */
  gutterLead?: ReactNode
  /** 嵌的多维表给「共享 / 发布」。只有笔记正文传;仪表盘直接摆的卡片和插件画布不给。 */
  shareTables?: boolean
}) {
  const { t } = useI18n()
  const ps = useScopedPageStore() // 本面板那份文档 store:写操作绝不能落到隔壁半屏那篇去
  const block = usePageStore((s) => s.blocks[blockId])
  const setBlockContent = usePageStore((s) => s.setBlockContent)
  const insertBlockAfter = usePageStore((s) => s.insertBlockAfter)
  const duplicateBlock = usePageStore((s) => s.duplicateBlock)
  const splitToColumn = usePageStore((s) => s.splitToColumn)
  const deleteBlock = usePageStore((s) => s.deleteBlock)
  const deleteBlockFocusPrev = usePageStore((s) => s.deleteBlockFocusPrev)
  const mergeWithPrev = usePageStore((s) => s.mergeWithPrev)
  const focusAdjacent = usePageStore((s) => s.focusAdjacent)
  const moveBlockDir = usePageStore((s) => s.moveBlockDir)
  const requestFocus = usePageStore((s) => s.requestFocus)
  const consumeFocus = usePageStore((s) => s.consumeFocus)
  const openWikiLink = usePageStore((s) => s.openWikiLink)
  const focusPlace = usePageStore((s) => (s.focusRequest?.id === blockId ? s.focusRequest.place : null))
  const focusGoalX = usePageStore((s) => (s.focusRequest?.id === blockId ? s.focusRequest.goalX : undefined))
  const focusAnchor = usePageStore((s) => (s.focusRequest?.id === blockId ? s.focusRequest.anchor : undefined))
  const isDropTarget = usePageStore(
    (s) => s.dndOverId === blockId && s.dndActiveId !== null && s.dndActiveId !== blockId,
  )
  const pagePath = usePageStore((s) => s.activePage ?? '')
  const surface = useContext(BlockSurfaceContext) // mindmap 等宿主:接管结构语义(见 context 注释)
  const embedRenderers = usePluginStore((s) => s.embedRenderers)
  const selected = useBlockSelection((s) => s.ids.has(blockId))
  const isActiveEmbed = useBlockSelection((s) => s.activeEmbed === blockId)
  // linkGraphVersion 每次 save 都 bump;只有嵌入块(![[...]])需要跟着重解析。
  // 纯文本块订阅恒 0 → 不再「每次保存全页重渲染」(大页高频打字时的隐性卡源)。
  const linkVersion = usePageStore((s) =>
    (s.blocks[blockId]?.content ?? '').includes('![[') ? s.linkGraphVersion : 0,
  )

  const embedTarget = useMemo(() => {
    const m = EMBED_RE.exec((block?.content ?? '').trim())
    return m ? m[1] : null
  }, [block?.content])

  // `![[pic.png|200]]` → image transclusion: resolve the target (basename or vault path) to an
  // asset URL; the main asset protocol finds a bare basename anywhere in the vault (Obsidian-style).
  const embedImage = useMemo(() => {
    if (!embedTarget) return null
    const [rawPath, size] = embedTarget.split('|')
    const p = rawPath.trim()
    if (!IMG_EXT_RE.test(p)) return null
    const w = size?.trim()
    return { url: toAssetUrl(p), width: w && /^\d+$/.test(w) ? Number(w) : undefined, name: p }
  }, [embedTarget])

  // `![[https://…]]` → 网页嵌入(冻结封面 → 唤醒)。与 v4 embedLayer 同源:不加这一支,
  // 同一份 md 在仪表盘卡片里会掉到跨笔记分支变成「嵌入丢失」。
  const webUrl = useMemo(() => {
    // ⚠️ 走 embedUrlOf(整条 target,只剥末段宽度)——`split('|')[0]` 会把 `?q=a|b` 这类合法 URL
    // 拦腰截断,而「转为书签卡」再把截断的那半条写回正文 = 永久丢失(与另两条链同源)。
    const t = embedUrlOf(embedTarget || '')
    return t && !IMG_EXT_RE.test(t) ? t : null
  }, [embedTarget])

  // `![[xxx.db]]` → Database 嵌入(交互式表格,数据在独立 .db 文件;必须先于 embedFile 判定)。
  const embedDb = useMemo(() => {
    if (!embedTarget || embedImage || webUrl) return null
    const [rawPath, viewName] = embedTarget.split('|') // `![[tasks.db|看板]]` 的管道段 = 激活视图名(存笔记 md,不碰 .db)
    const t = rawPath.trim()
    if (t.includes('#') || !DB_EXT_RE.test(t)) return null
    return { name: t, view: viewName?.trim() || null }
  }, [embedTarget, embedImage])

  // `![[画板.excalidraw]]` → Excalidraw 画板(文件其实是 `画板.excalidraw.md`,Obsidian 链接省略 .md 的
  // 惯例;主进程解析 ref 时会补回来)。同 embedDb:必须先于 embedFile 判定,否则被文件卡吃掉。
  const embedDraw = useMemo(() => {
    if (!embedTarget || embedImage || webUrl || embedDb) return null
    const t = embedTarget.split('|')[0].trim()
    return !t.includes('#') && isDrawingPath(t) ? t : null
  }, [embedTarget, embedImage, webUrl, embedDb])

  // 插件声明的文件类型嵌入(如 `![[x.mindmap.md]]`)→ 插件自渲染只读预览块。必须先于 embedFile,否则被文件卡吃掉。
  const embedPlugin = useMemo(() => {
    if (!embedTarget || embedImage || webUrl || embedDb || embedDraw) return null
    // 先拿**完整 target** 问一次插件 matcher:`#` 和 `|` 也可以是文件夹/文件名的一部分
    // (笔记 `C# 日记.md` → `![[C# 日记.fd/x.mindmap.md]]`),无条件按 `#`/`|` 切断会把它误判成块锚点/别名
    // 而拒绝渲染(Codex)。完整串仍以插件声明的后缀结尾,足以与真正的 `file#block` 区分。
    const raw = embedTarget.trim()
    if (findEmbedRenderer(embedRenderers, raw)) return raw
    const t = raw.split('|')[0].trim()
    // 有 `#` 时只对**媒体锚点**剥 base(与 v4 embedLayer 同源):否则插件永远认领不了
    // `![[a.mp4#t=95]]`。`C# 日记.md` 这种文件名含 `#` 的仍拿不到 base,维持原样。
    const base = t.includes('#') ? parseMediaLinkInner(t)?.target ?? null : t
    return base && findEmbedRenderer(embedRenderers, base) ? base : null
  }, [embedTarget, embedImage, webUrl, embedDb, embedDraw, embedRenderers])

  // Non-image file (has an extension, no block anchor) → inline preview (pdf/video/audio) or file card.
  const embedFile = useMemo(() => {
    if (!embedTarget || embedImage || webUrl || embedDb || embedDraw || embedPlugin) return null
    const t = embedTarget.split('|')[0].trim()
    // 裸 `.md` 是笔记,不是文件卡(与 v4 embedLayer 同源判定;见 isPlainNoteRef)。
    if (isPlainNoteRef(t)) return null
    // 音视频(带或不带 `#t=` 时刻锚)—— 对 `#` 闸的精确开孔,判定与 v4 embedLayer 逐字同源。
    const media = parseMediaLinkInner(t)
    if (media) {
      return {
        name: media.target,
        kind: VIDEO_EXT_RE.test(media.target) ? 'video' : 'audio',
        url: toAssetUrl(media.target),
        loc: media.loc,
        badAnchor: t.includes('#') && !media.loc,
      }
    }
    if (t.includes('#') || !FILE_EXT_RE.test(t)) return null
    const kind = PDF_EXT_RE.test(t) ? 'pdf' : 'other'
    return { name: t, kind, url: kind === 'other' ? '' : toAssetUrl(t), loc: null, badAnchor: false }
  }, [embedTarget, embedImage, webUrl, embedDb, embedDraw, embedPlugin])
  // 图片块选中 → 挂右缘缩放把手;松手把新宽度写回 `![[名|W]]`(与行内图片同一枚把手)。
  const imgWrapRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const wrap = imgWrapRef.current
    const el = wrap?.firstElementChild as HTMLElement | null
    if (!wrap || !el || !embedImage || !selected || readOnly) return
    return attachResizeHandle(wrap, el, (w) => setBlockContent(blockId, `![[${embedImage.name}|${w}]]`))
  }, [embedImage, selected, readOnly, blockId, setBlockContent])
  const [previewOpen, setPreviewOpen] = useState(true)
  // PDF 嵌入:链接目标(可能是裸文件名)→ vault 路径,给只读阅读器读字节;解析不出退回 iframe。
  const vaultFiles = usePageStore((s) => s.files)
  const pdfVaultPath = useMemo(
    () => (embedFile?.kind === 'pdf' ? resolveFileName(embedFile.name, vaultFiles, pagePath) : null),
    [embedFile, vaultFiles, pagePath],
  )

  // 整块恰是一条裸 URL → 书签卡(og 元数据/YouTube 嵌入);md 落盘仍是那行 URL,零私有语法。
  const bookmarkUrl = useMemo(() => {
    const t = (block?.content ?? '').trim()
    return !embedTarget && /^https?:\/\/\S+$/i.test(t) ? t : null
  }, [block?.content, embedTarget])

  // 整块恰是一个 ```forsion-button 围栏 → 「按钮」块(点一下跑一条 manual 自动化)。
  // JSON 坏了 parse 返回 null → 自动回落成普通代码块,源码原样可见可改(绝不代用户重写)。
  const buttonSpec = useMemo(
    () => (embedTarget || bookmarkUrl ? null : parseButtonBlock(block?.content ?? '')),
    [block?.content, embedTarget, bookmarkUrl],
  )

  // Resolve a cross-note embed; re-resolve when the link graph changes (source edited externally).
  const [embed, setEmbed] = useState<EmbedDisplayState>('loading')
  const identityRef = useRef<EmbedIdentity | null>(null)
  const requestRef = useRef(0)
  useEffect(() => {
    if (!embedTarget || embedImage || webUrl || embedDb || embedDraw || embedPlugin || embedFile) {
      identityRef.current = null
      requestRef.current += 1
      return
    }
    const identity = { target: embedTarget, pagePath }
    const identityChanged = embedIdentityChanged(identityRef.current, identity)
    identityRef.current = identity
    const requestId = ++requestRef.current
    let alive = true
    if (identityChanged) setEmbed('loading')
    amadeus
      .resolveEmbed(embedTarget, pagePath)
      .then((r) => {
        if (alive && requestRef.current === requestId) setEmbed((previous) => updateEmbedDisplayState(previous, r))
      })
      .catch(() => {
        if (alive && requestRef.current === requestId) setEmbed((previous) => updateEmbedDisplayState(previous, null))
      })
    return () => {
      alive = false
    }
  }, [embedTarget, embedImage, webUrl, embedDb, embedDraw, embedPlugin, embedFile, pagePath, linkVersion])

  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: blockId })

  // 块级左右边缘落点(Notion 式两栏配对):仅拖拽进行中且非自身时激活/显示。
  // 多选拖拽时其它选中块也是载荷的一部分，不应再成为“与自己配对”的边缘落点。
  const dndPairing = usePageStore((s) => s.dndActiveId !== null && s.dndActiveId !== blockId) && !selected
  const leftEdge = useDroppable({ id: `bedge:${blockId}:left`, disabled: !dndPairing })
  const rightEdge = useDroppable({ id: `bedge:${blockId}:right`, disabled: !dndPairing })
  const blockEdges = dndPairing ? (
    <>
      <div ref={leftEdge.setNodeRef} className="block-edge" data-side="left" data-over={leftEdge.isOver || undefined} />
      <div ref={rightEdge.setNodeRef} className="block-edge" data-side="right" data-over={rightEdge.isOver || undefined} />
    </>
  ) : null

  // Notion 式块菜单:点 ⠿(不动即点击,动 5px 起才是拖拽)或块上右键呼出;替代原右侧悬浮小图标列。
  const [menuAnchor, setBlockMenu] = useState<{ x: number; y: number; webNonce?: object } | null>(null)
  const webNonce = usePageStore((s) => webUrl ? s.loadNonce : undefined)
  const webMenuDisabled = !!webUrl && (readOnly || webEmbedMenuLocked || !!surface)
  const blockMenu = !webMenuDisabled && menuAnchor?.webNonce === webNonce ? menuAnchor : null
  useEffect(() => {
    if (!blockMenu) {
      if (menuAnchor) setBlockMenu(null)
      return
    }
    // 捕获相 pointerdown/contextmenu:打开路径的 stopPropagation(止于 React 根)与 dnd-kit
    // 拖后吞 click(document 捕获)都拦不住它 → 别的块开菜单/起拖时旧菜单必被关(防同屏残留+拖拽期错位)。
    const close = (e: Event): void => {
      if (e.target instanceof Element && e.target.closest('.ctx-menu')) return // 点菜单项自身不先行卸载
      setBlockMenu(null)
    }
    window.addEventListener('pointerdown', close, { capture: true })
    window.addEventListener('contextmenu', close, { capture: true })
    return () => {
      window.removeEventListener('pointerdown', close, { capture: true })
      window.removeEventListener('contextmenu', close, { capture: true })
    }
  }, [blockMenu, menuAnchor])
  // 定位统一走 OverlayAt(菜单节点自己量测夹取):不能在这里 useClampedMenu —— OverlayPortal 的宿主
  // 在被动 effect 里才解析,外层 hook 的 layout effect 跑在菜单 DOM 存在之前,量测早退、哨兵坐标
  // 直接上屏 = 菜单永远钉在视口左上角(2026-08-06 实案)。

  // 只读控件块(嵌入/图片/db/画板/书签,无文本光标):方向键把 focusRequest 落到本块时,转成「选中整块」
  // (高亮 + 露只读源码行),先 blur 掉来源编辑器,后续方向键交给 BlockSelectionKeys 继续穿过(option A)。
  // 可编辑块由其自身编辑器的 focus effect 消费 focus 请求,不进此分支。
  const isWidgetHost = !!embedTarget || !!bookmarkUrl || !!buttonSpec
  useEffect(() => {
    if (focusPlace == null || !isWidgetHost) return
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    useBlockSelection.getState().select(blockId)
    consumeFocus(blockId)
  }, [focusPlace, isWidgetHost, blockId, consumeFocus])

  if (!block) return null

  const onCtxMenu = (e: ReactMouseEvent): void => {
    // ⚠️ readOnly 不只是「文字打不进去」:块菜单里有 删除 / 复制块 / 移到新列 —— 全是结构写操作。
    // Dashboard 的「编辑锁定」此前只把 .block-gutter 用 CSS 藏了,右键照样能删卡片(Codex 评审实证,
    // 而 check:dashboard 只断言了 contenteditable=false,是假绿)。真只读必须连菜单一起关。
    if (readOnly || webMenuDisabled) return
    e.preventDefault()
    e.stopPropagation()
    setBlockMenu({ x: e.clientX, y: e.clientY, webNonce })
  }

  // 焦点进入块 → 清块选中 / 退出嵌入源码编辑;但源码编辑器自身获焦除外(否则一聚焦就退出)。
  const onBlockFocus = (e: ReactFocusEvent): void => {
    if ((e.target as HTMLElement).closest?.('.embed-src-input')) return
    // 拖拽手柄在 PointerSensor 激活前会先获焦。这里若把 selection 清掉，PageView.onDragStart
    // 看到的就只剩一个主动块，多选拖拽永远退化成单块。只豁免手柄，＋/折叠等其它控件维持旧语义。
    if ((e.target as HTMLElement).closest?.('.drag-handle')) return
    const st = useBlockSelection.getState()
    if (st.ids.size || st.activeEmbed) st.clear()
  }

  // 源码行(注入到手柄之后、预览之上;非嵌入块 embedTarget 为空恒不显示):
  //  · 二次选中/编辑态(activeEmbed)→ 可编辑 EmbedSourceLine(双击/回车进入,自动聚焦)。
  //  · 仅选中态(方向键选中/点手柄)→ 只读显示 ![[...]] 源码(option A:露原始内容但不抢焦点)。
  // 嵌入块的源码行 + 悬停浮现的 `</>` 入口。两者同住一个片段:所有嵌入分支(图片/PDF/文件/画板/
  // 多维表/插件)都已经在渲染 {embedSrcLine},挂这儿就等于一次接入全部,不用逐个分支去加。
  // 源码编辑本来就有(双击 / 选中回车),EmbedSourceLine 失焦即提交并复渲染 —— `</>` 只是看得见的入口。
  const embedSrcLine = (
    <>
      {embedTarget && !isActiveEmbed && (
        <>
          {/* 打开被引用的内容:点击=当前页打开,Cmd/Ctrl+点击=新标签页。
              新标签走事件解耦(同 amadeus:open-db):amadeus/ 是可移植层,不 import 宿主的 openNote。 */}
          <button
            className="amx-src-btn amx-src-btn--block amx-open-btn"
            title={t('blockhost.openTitle')}
            aria-label={t('blockhost.openAria')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              if (e.metaKey || e.ctrlKey) {
                window.dispatchEvent(new CustomEvent('amadeus:open-note', { detail: { name: embedTarget, sourcePath: pagePath, newTab: true } }))
              } else openWikiLink(embedTarget)
            }}
          >
            <Maximize2 size={13} />
          </button>
          <button
            className="amx-src-btn amx-src-btn--block"
            title={t('blockhost.viewSource')}
            aria-label={t('blockhost.viewSource')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              useBlockSelection.getState().setActiveEmbed(blockId)
            }}
          >
            {'</>'}
          </button>
        </>
      )}
      {isActiveEmbed && embedTarget ? (
        <EmbedSourceLine
          content={block.content}
          onCommit={(v) => setBlockContent(blockId, v)}
          onDone={() => useBlockSelection.getState().setActiveEmbed(null)}
        />
      ) : selected && embedTarget && !embedDb ? (
        <div className="block-body embed-src-line embed-src-readonly" aria-hidden>
          {`![[${embedTarget}]]`}
        </div>
      ) : null}
    </>
  )

  const gutter = (
    <div className="block-gutter">
      <button
        ref={setActivatorNodeRef}
        className="drag-handle"
        {...attributes}
        {...listeners}
        onClick={(e) => {
          e.stopPropagation()
          const selection = useBlockSelection.getState()
          // 点未选块 = 单选；已在多选组内则保持整组。拖拽松手可能生成尾随 click，
          // 无条件 select(blockId) 会让布局虽整组搬完，高亮却只剩主动块。
          if (!selection.ids.has(blockId)) selection.select(blockId)
          if (webMenuDisabled) return
          const r = e.currentTarget.getBoundingClientRect()
          setBlockMenu({ x: r.left, y: r.bottom + 4, webNonce })
        }}
        title={t('blockhost.dragHandle')}
        aria-label="block menu / drag"
      >
        ⠿
      </button>
      {gutterLead}
      <button
        className="block-add"
        onClick={(e) => {
          e.stopPropagation()
          insertBlockAfter(blockId, undefined, '') // 自带 requestFocus,新块聚焦
        }}
        title={t('blockhost.addBelow')}
        aria-label="add block below"
      >
        ＋
      </button>
    </div>
  )

  // 整页重载可能复用块 ID，旧菜单卸载前收到的点击也要核对打开时的文档。
  const menuTargetCurrent = () => !webUrl || blockMenu?.webNonce === ps.getState().loadNonce

  /** 块菜单(fixed .ctx-menu):普通块四个动作;嵌入块只有 移到新列/移除。
   *  传送到最近的 .am-app:祖先有 transform(思维导图画布)时 fixed 会以它为包含块 → 菜单跑偏。 */
  const blockMenuNode = blockMenu && !readOnly && (
    <OverlayPortal>
    <OverlayAt x={blockMenu.x} y={blockMenu.y} className="ctx-menu" onClick={(e) => e.stopPropagation()}>
      {!embedTarget && (
        <button onClick={() => { void navigator.clipboard?.writeText(`![[${stripPageBasename(pagePath)}#${blockId}]]`); setBlockMenu(null) }}>
          <Link2 size={13} /> {t('blockhost.copyEmbedRef')}
        </button>
      )}
      {/* 结构类动作在「宿主接管结构」的面(思维导图)上一律不出现:它们直接调 store,会绕过宿主的
          关系图维护 —— 删除留下悬空的父子/关系线、复制出一个没有父级的游离节点、分栏更是笔记专属
          排版。这些操作在导图里由节点自己的菜单负责(Codex)。 */}
      {!embedTarget && !surface && (
        <button onClick={() => { duplicateBlock(blockId); setBlockMenu(null) }}><Copy size={13} /> {t('blockhost.duplicate')}</button>
      )}
      {!surface && (
        <button onClick={() => {
          if (menuTargetCurrent()) splitToColumn(blockId, 'right')
          setBlockMenu(null)
        }}>
          <Columns2 size={13} /> {t('blockhost.moveToColumn')}
        </button>
      )}
      {!surface && (
        <button className="danger" onClick={() => {
          setBlockMenu(null)
          if (menuTargetCurrent()) deleteBlock(blockId)
        }}>
          <Trash2 size={13} /> {embedTarget ? t('blockhost.removeEmbed') : t('blockhost.delete')}
        </button>
      )}
    </OverlayAt>
    </OverlayPortal>
  )

  // --- Image transclusion (`![[pic.png]]`) ---
  if (embedImage) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body embed-image-body">
          {/* 包一层定位父级,给缩放把手落脚(与行内图片同一枚把手、同一套 CSS)。 */}
          <span className="wiki-inline-img-wrap" ref={imgWrapRef}>
            <img
              className="embed-image"
              src={embedImage.url}
              alt={embedImage.name}
              draggable={false}
              style={embedImage.width ? { width: embedImage.width } : undefined}
              // 单击 = 选中本块(复制/剪切/删除随块选中态白拿);双击 = 露源码行。
              // 窗口捕获期那道 dblclick 无 shift 就早退,且注释里明说本体的普通双击留给组件自己 → 不冲突。
              onMouseDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                ;(document.activeElement as HTMLElement | null)?.blur?.()
                useBlockSelection.getState().select(blockId)
              }}
              onDoubleClick={() => !readOnly && useBlockSelection.getState().setActiveEmbed(blockId)}
            />
          </span>
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- 裸 URL 块 → 书签卡(✎ 就地改地址;删除走块菜单) ---
  if (webUrl) {
    // 画布在宿主上监听原生冒泡事件。可操作的网页块先接管右键，只读时留给卡片。
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenuCapture={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          <WebEmbed url={webUrl} toCard={() => setBlockContent(blockId, webUrl)} />
        </div>
        {blockMenuNode}
      </div>
    )
  }
  if (bookmarkUrl) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          <BookmarkCard url={bookmarkUrl} onChangeUrl={(next) => setBlockContent(blockId, next)} />
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- 「按钮」块(```forsion-button)→ 点一下跑一条 manual 自动化 ---
  if (buttonSpec) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        <div className="block-body">
          <ButtonBlock spec={buttonSpec} onChange={(next) => setBlockContent(blockId, serializeButtonBlock(next))} />
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- Database transclusion (`![[tasks.db]]`) → interactive table (✕ removes the block, not the file) ---
  if (embedDb) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          <EmbeddedDatabase
            placement={blockId}
            target={embedDb.name}
            pagePath={pagePath}
            initialView={embedDb.view}
            share={!!shareTables && !surface}
            onViewChange={(v) => setBlockContent(blockId, v ? `![[${embedDb.name}|${v}]]` : `![[${embedDb.name}]]`)}
          />
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- Excalidraw 画板(`![[画板.excalidraw]]`)→ 可编辑画布(✕ 只移除块,不删文件) ---
  if (embedDraw) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          <ExcalidrawEmbed target={embedDraw} pagePath={pagePath} />
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- 插件文件类型嵌入(`![[x.mindmap.md]]`)→ 插件只读预览块(✕ 只移除块,不删文件) ---
  if (embedPlugin) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          <PluginEmbed target={embedPlugin} pagePath={pagePath} blockId={blockId} />
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- Non-image file transclusion (`![[report.pdf]]`) → openable file card ---
  if (embedFile) {
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body">
          {embedFile.kind === 'other' ? (
            <button
              className="embed-file"
              onClick={() => {
                // 先试 wiki 解析:插件声明的文件类型(如 .mindmap.md)会在应用内开它自己的视图 ——
                // 直接丢给系统默认程序等于用 TextEdit 打开一张思维导图。
                if (/\.[a-z0-9]+\.md$/i.test(embedFile.name)) openWikiLink(embedFile.name, pagePath)
                else if (pagePath && !requestLink({ inner: embedFile.name, src: pagePath })) void amadeus.openAttachment(pagePath, embedFile.name)
              }}
              title={/\.[a-z0-9]+\.md$/i.test(embedFile.name) ? t('blockhost.openInTab') : t('blockhost.openWithSystem')}
            >
              <span className="embed-file-ic" aria-hidden>📄</span>
              <span className="embed-file-name">{embedFile.name}</span>
              <span className="embed-file-open">{t('blockhost.open')}</span>
            </button>
          ) : (
            <div className="embed-media">
              <div className="embed-media-head">
                <span className="embed-file-ic" aria-hidden>
                  {embedFile.kind === 'pdf' ? '📕' : embedFile.kind === 'video' ? '🎬' : '🎵'}
                </span>
                <span className="embed-file-name">{embedFile.name}</span>
                {embedFile.loc && <span className="embed-media-at" title={t('blockhost.startAt')}>@{mediaLabel(embedFile.loc.at)}</span>}
                {embedFile.badAnchor && <span className="embed-media-warn">{t('blockhost.badAnchor')}</span>}
                <button className="embed-media-btn" onClick={() => setPreviewOpen((o) => !o)}>
                  {previewOpen ? t('blockhost.collapse') : t('blockhost.expand')}
                </button>
                <button
                  className="embed-media-btn"
                  title={embedFile.kind === 'pdf' ? t('blockhost.openPdfInTab') : t('blockhost.openWithSystem')}
                  onClick={() => {
                    // PDF 在应用内新 tab 打开阅读器(openWikiLink 的 .pdf 分支);音视频仍交给系统播放器。
                    if (embedFile.kind === 'pdf') openWikiLink(embedFile.name, pagePath)
                    else if (pagePath && !requestLink({ inner: embedFile.name, src: pagePath })) void amadeus.openAttachment(pagePath, embedFile.name)
                  }}
                >
                  {t('blockhost.open')}
                </button>
              </div>
              {previewOpen && embedFile.kind === 'pdf' && (
                pdfVaultPath ? (
                  <div className="embed-pdf embed-pdf-live">
                    <Suspense fallback={<div className="embed-pdf-loading">{t('blockhost.loadingPdf')}</div>}>
                      <PdfEmbedViewer pdfPath={pdfVaultPath} embed />
                    </Suspense>
                  </div>
                ) : (
                  // webhost-ok: 固定已知嵌入(Chromium 内置 PDF 阅读器),无 sandbox 属性 → 不削能力
                  <iframe className="embed-pdf" src={embedFile.url} title={embedFile.name} />
                )
              )}
              {previewOpen && (embedFile.kind === 'video' || embedFile.kind === 'audio') && (
                <MediaPlayer
                  kind={embedFile.kind} url={embedFile.url} name={embedFile.name}
                  pagePath={pagePath} loc={embedFile.loc ?? null}
                />
              )}
            </div>
          )}
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- Cross-note embed (read-only) ---
  if (embedTarget) {
    const et = embed && embed !== 'loading' ? getBlockType(embed.type) : undefined
    const EmbedEditor = et?.Editor
    return (
      <div
        ref={setNodeRef}
        className="block-host"
        data-block-id={blockId}
        data-selected={selected || undefined}
        data-embed
        data-menu={blockMenu ? '' : undefined}
        data-dragging={isDragging || undefined}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
      >
        {isDropTarget && <div className="drop-line" />}
        {blockEdges}
        {gutter}
        {embedSrcLine}
        <div className="block-body embed-body">
          <div className="embed-head">
            <span className="embed-badge" title={t('blockhost.embedBadgeTitle')}>
              {t('blockhost.embedBadge')}
            </span>
            {embed && embed !== 'loading' && (
              <button
                className="embed-src"
                onClick={() => void ps.getState().loadPage(embed.owner)} // 已持有全路径,不走 basename 往返(重名会开错)
                title={t('blockhost.editAtSource')}
              >
                {stripPageBasename(embed.owner)} ↗
              </button>
            )}
          </div>
          {embed === 'loading' ? (
            <div className="embed-loading">{t('blockhost.resolving')}</div>
          ) : embed && EmbedEditor ? (
            <EmbedEditor
              blockId={blockId}
              content={embed.content}
              pagePath={embed.owner}
              readOnly
              onChange={noop}
              onInsertAfter={noop}
              onDeleteEmpty={noop}
              onMergePrev={noop}
              onArrowOut={noop}
              onMoveDir={noop}
              focusPlace={null}
              onFocused={noop}
              requestSelfFocus={noop}
              onOpenWiki={(name, o) => openWikiLink(name, embed.owner, o)} // 嵌入内容里的链接按其所有者解析
              getPageNames={() => ps.getState().pages}
            />
          ) : (
            <div className="embed-missing">
              {t('blockhost.embedMissing')}<code>{embedTarget}</code>
            </div>
          )}
        </div>
        {blockMenuNode}
      </div>
    )
  }

  // --- Normal (owned) block ---
  const bt = getBlockType(block.type)
  const Editor = bt?.Editor

  return (
    <div
      ref={setNodeRef}
      className="block-host"
      data-block-id={blockId}
      data-selected={selected || undefined}
      data-menu={blockMenu ? '' : undefined}
      data-dragging={isDragging || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onContextMenu={onCtxMenu}
        onFocusCapture={onBlockFocus}
    >
      {isDropTarget && <div className="drop-line" />}
      {blockEdges /* 七个 embed 分支都有,唯独普通块(text)漏了 → text 块左右分栏从来没有落点(实报根因) */}
      {gutter}
        {embedSrcLine}
      <div className="block-body">
        {Editor ? (
          <Editor
            blockId={blockId}
            content={block.content}
            pagePath={pagePath}
            autoFocus={autoFocus}
            readOnly={readOnly}
            onChange={(c) => setBlockContent(blockId, c)}
            onInsertAfter={surface ? (content) => surface.insertAfter(blockId, content ?? '') : (content) => insertBlockAfter(blockId, undefined, content)}
            onDeleteEmpty={surface ? noop : () => deleteBlockFocusPrev(blockId)}
            onMergePrev={surface ? noop : () => mergeWithPrev(blockId)}
            onArrowOut={surface ? noop : (dir, goalX) => focusAdjacent(blockId, dir, goalX)}
            onMoveDir={surface ? noop : (dir) => moveBlockDir(blockId, dir)}
            focusPlace={focusPlace}
            focusGoalX={focusGoalX}
            focusAnchor={focusAnchor}
            onFocused={() => consumeFocus(blockId)}
            requestSelfFocus={(place) => requestFocus(blockId, place)}
            onOpenWiki={(name, o) => openWikiLink(name, pagePath, o ?? { legacySplit: true })} // 文件类目标开在旁边那半屏,同 v4
            // 宿主接管时,`/嵌入块引用` 也必须交给宿主:store.insertEmbed 会把嵌入块追加到页尾,
            // 在导图里那是一个游离的新中心,而不是当前节点下的一条(Codex)。
            onInsertEmbed={(t) => (surface ? surface.insertAfter(blockId, `![[${t}]]`) : ps.getState().insertEmbed(t))}
            getPageNames={() => ps.getState().pages}
          />
        ) : (
          <div className="block-unknown">{t('blockhost.unknownType', { type: block.type })}</div>
        )}
      </div>
      {blockMenuNode}
    </div>
  )
})
