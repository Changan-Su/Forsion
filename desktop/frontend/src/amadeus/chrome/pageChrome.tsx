/** 页面 chrome 共用件(2026-08-13 自 amadeusViews.tsx 原样搬出):封面横幅 / 封面选择器 /
 *  emoji 图标选择器。搬家动机:UnifiedPage(v4 统一编辑器)也要用,而 amadeusViews 渲染
 *  UnifiedPage —— 留在原处就是模块环。v3 路径(NoteTitle/编辑器)行为不变:所有新 props 均可缺省,
 *  缺省即原来的 pageStore 写法;unified 传显式 props 走自己的 fm 管线(绝不碰 pageStore)。 */
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Search, Images, Image, Link2, Upload, X, Check } from 'lucide-react'
import { create } from 'zustand'
import './pageChrome.css'
import { UNSPLASH_COVERS, searchFeaturedCovers } from './coverImages'
import { coverCredit, coverValue, reportCoverUsed, searchCovers, type CoverHit, type CoverResults } from './coverSearch'
import { useCoverImage } from './useCoverImage'
import { UploadRing } from '@lcl/components'
import { cancelUpload, oneSaveAtATime, retryUpload, startUpload, uploadFraction, useUploads } from '../../services/uploads'
import { OverlayAt } from '@lcl/engine'
import { amadeus } from '@amadeus/api'
import { getAttachmentPrefs } from '@amadeus/lib/attachments'
import { usePageStore, useScopedPageStore } from '@amadeus/store/pageStore'
import { parseFmObject } from '@amadeus-shared/db/pageFrontmatter'
import { builtinCover, builtinCovers, coverSource } from './builtinCovers'
import { joinRel } from '@amadeus-shared/assets'
import { EMOJI_ALL, EMOJI_GROUPS, searchEmoji } from '@amadeus/lib/emoji'
import { registerMessages, useI18n } from '../../i18n'

registerMessages({
  'pgchrome.coverDragHint': { zh: '上下拖动图片调整位置', en: 'Drag the image up or down to reposition' },
  'pgchrome.coverDone': { zh: '完成', en: 'Done' },
  'pgchrome.coverChange': { zh: '更换封面', en: 'Change cover' },
  'pgchrome.coverReposition': { zh: '调整位置', en: 'Reposition' },
  'pgchrome.coverRemove': { zh: '移除', en: 'Remove' },
  'pgchrome.coverTitle': { zh: '封面', en: 'Cover' },
  'pgchrome.close': { zh: '关闭封面选择器', en: 'Close cover picker' },
  'pgchrome.featured': { zh: 'Unsplash 精选', en: 'Unsplash picks' },
  'pgchrome.imageFailed': { zh: '图片加载失败', en: 'Image failed to load' },
  'pgchrome.coverFailed': { zh: '封面加载失败，请检查网络或更换图片。', en: 'The cover could not load. Check your connection or choose another image.' },
  'pgchrome.cacheFailed': { zh: '图片已显示，但无法保存本地缓存。', en: 'The image is displayed, but could not be saved for offline use.' },
  'pgchrome.retryImage': { zh: '重试', en: 'Retry' },
  'pgchrome.searching': { zh: '正在搜索…', en: 'Searching…' },
  'pgchrome.searchFailed': { zh: '联网搜索失败，请检查网络后重试。下面是内置图片。', en: 'Online search failed. Check your connection and try again. Built-in images are shown below.' },
  'pgchrome.results': { zh: '搜索结果', en: 'Search results' },
  'pgchrome.chooseCover': { zh: '选择封面 {index}', en: 'Choose cover {index}' },
  'pgchrome.imageUrl': { zh: '图片链接', en: 'Image URL' },
  'pgchrome.urlHint': { zh: '使用公开可访问的图片链接。', en: 'Use a publicly accessible image URL.' },
  'pgchrome.uploadTitle': { zh: '上传封面图片', en: 'Upload a cover image' },
  'pgchrome.tabGallery': { zh: '图库', en: 'Gallery' },
  'pgchrome.tabUrl': { zh: '链接', en: 'Link' },
  'pgchrome.tabUpload': { zh: '上传', en: 'Upload' },
  'pgchrome.searchPlaceholder': { zh: '搜索图片…', en: 'Search images…' },
  'pgchrome.search': { zh: '搜索', en: 'Search' },
  'pgchrome.searchEmpty': { zh: '没有找到图片，换个词试试，或使用链接、上传。', en: 'No images found. Try another word, or use Link or Upload.' },
  'pgchrome.urlPlaceholder': { zh: '粘贴图片地址（https://…)', en: 'Paste an image URL (https://…)' },
  'pgchrome.setCover': { zh: '设为封面', en: 'Set as cover' },
  'pgchrome.coverUploadFailed': { zh: '封面没传上去', en: 'The cover didn’t upload' },
  'pgchrome.coverRetry': { zh: '重试', en: 'Retry' },
  'pgchrome.coverDiscard': { zh: '不用了', en: 'Discard' },
  'pgchrome.chooseLocal': { zh: '选择本地图片…', en: 'Choose a local image…' },
  'pgchrome.uploadHint': { zh: '图片会保存到当前智库的附件位置。', en: 'Images are saved with attachments in this vault.' },
  'pgchrome.emojiPlaceholder': { zh: '搜索 emoji（中/英），或粘贴任意字符后回车…', en: 'Search emoji (Chinese or English), or paste any character and press Enter…' },
  'pgchrome.emojiEmpty': { zh: '没有匹配的 emoji —— 回车可直接用你输入的字符', en: 'No matching emoji — press Enter to use what you typed' },
  'pgchrome.removeIcon': { zh: '移除图标', en: 'Remove icon' },
})

export const UNTITLED_RE = /^(未命名|untitled)(-\d+)?$/i

/** 活动页 fm 的 cover 值(内置图、http URL 或 vault 相对路径);无 = null。 */
export function useActiveCover(): string | null {
  const fmExtra = usePageStore((s) => s.manifest?.fmExtra ?? '')
  return useMemo(() => {
    const v = parseFmObject(fmExtra).cover
    return typeof v === 'string' && v.trim() ? v.trim() : null
  }, [fmExtra])
}

/** 活动页封面纵向焦点(fm cover_y,0-100);缺省 50(居中)。 */
export function useActiveCoverY(): number {
  const fmExtra = usePageStore((s) => s.manifest?.fmExtra ?? '')
  return useMemo(() => {
    const v = parseFmObject(fmExtra).cover_y
    const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50
  }, [fmExtra])
}

/** 封面图在框里纵向能挪动的余量(CSS px):object-fit:cover 按 max(宽比, 高比) 缩放,画出来的高减去框高。
 *  object-position 的 Y% 语义是「余量的百分之几落在上方」—— 所以 1% = 余量/100 px,增益随图片比例而变;
 *  余量 ≤ 0(图比框还扁,缩放按高度走)时纵向调位没有意义。 */
export function coverSlack(img: HTMLImageElement): number {
  const nw = img.naturalWidth, nh = img.naturalHeight, bw = img.clientWidth, bh = img.clientHeight
  if (!nw || !nh || !bw || !bh) return 0
  return nh * Math.max(bw / nw, bh / nh) - bh
}

/** Notion/pixel-banner 式封面横幅:收进正文区、四角圆角裁切;上下拖动图片调纵向焦点(存 fm cover_y);
 *  底部柔和渐变逐渐融入页面背景色,与正文自然过渡;悬停出「更换/移除」。 */
/** 在传的封面(按页):封面区先出本地预览,盖纱 + 环;传完换成真封面,失败给重试 / 不用了(附件上传进度方案 r2)。
 *  放模块级:选图浮层关了、封面组件重挂,进度照样在。 */
const usePendingCovers = create<Record<string, { id: string; preview: string }>>(() => ({}))
function clearPendingCover(page: string, id: string): void {
  const cur = usePendingCovers.getState()[page]
  if (cur?.id !== id) return
  URL.revokeObjectURL(cur.preview)
  cancelUpload(id) // 还在传的:结果不再写封面(job 里看 signal)
  usePendingCovers.setState((all) => { const { [page]: _gone, ...rest } = all; return rest }, true)
}

/** 现在挂着的封面组件按页登记它的写口:上传传完(含换页再回来后点重试)时用**这一个**写,不用发起时那个选图浮层的旧回调 ——
 *  旧回调连着已经退役的那个页实例,拿它写封面会把那份旧正文一起写回去。没有挂着的封面组件才退回发起时的回调。 */
const coverWriters = new Map<string, (cover: string) => void>()

function PendingCover({ page, id, preview }: { page: string; id: string; preview: string }) {
  const { t } = useI18n()
  const e = useUploads((all) => all[id])
  const failed = e?.phase === 'failed'
  return (
    <div className="amx-cover amx-cover--up" role="status">
      <img src={preview} alt="" draggable={false} />
      <div className="amx-cover-veil" />
      {!failed && <UploadRing value={uploadFraction(e)} size={28} />}
      {failed && (
        <div className="amx-cover-upfail" title={e?.error}>
          <span>{t('pgchrome.coverUploadFailed')}</span>
          <button onClick={() => retryUpload(id)}>{t('pgchrome.coverRetry')}</button>
          <button onClick={() => clearPendingCover(page, id)}>{t('pgchrome.coverDiscard')}</button>
        </div>
      )}
    </div>
  )
}

export function NoteCover({ page, cover: coverProp, coverY, onSetCover, onSetCoverY, readOnly = false }: {
  /** 缺省 = pageStore.activePage(v3 老路径);unified 传显式路径。 */
  page?: string
  cover?: string | null
  coverY?: number
  onSetCover?: (cover: string | null) => void
  onSetCoverY?: (y: number) => void
  /** 只读(公开分享页):只展示封面,不出「更换/调整/移除」工具条,也不许拖焦点。 */
  readOnly?: boolean
} = {}) {
  const { t } = useI18n()
  const activePage = usePageStore((s) => s.activePage)
  const storeCover = useActiveCover()
  const storeY = useActiveCoverY()
  // 写操作走**本面板**的 store:插件文件视图(画布文档模式)也挂这套 chrome,活动面板门面
  // (ps())在那里解析到隔壁编辑器面板,封面会写进别人那篇(2026-08-14 scope 化后必须如此)。
  const scoped = useScopedPageStore()
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null)
  const [dragY, setDragY] = useState<number | null>(null)
  const [imageAttempt, setImageAttempt] = useState(0)
  const [reposition, setReposition] = useState(false) // 「调整位置」模式:默认图片锁定,点按钮才解锁可拖
  const [slack, setSlack] = useState(0) // 纵向可调余量(见 coverSlack);≤0 不给「调整位置」
  const imgRef = useRef<HTMLImageElement | null>(null)
  /** 拖动中的现值:松手时从这里取,不在 setState 的 updater 里调 setY(那会在渲染期更新父组件,C-11 的 React 警告)。 */
  const drag = useRef<{ id: number; startY: number; base: number; z: number; slack: number; cur: number } | null>(null)
  const target = page ?? activePage
  const setCoverRef = useRef<(c: string | null) => void>(() => {})
  useEffect(() => {
    if (!target || readOnly) return
    const write = (c: string): void => setCoverRef.current(c)
    coverWriters.set(target, write)
    return () => { if (coverWriters.get(target) === write) coverWriters.delete(target) }
  }, [target, readOnly])
  useEffect(() => {
    const img = imgRef.current
    if (!img) return
    const measure = (): void => setSlack(coverSlack(img))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(img)
    return () => ro.disconnect()
  }, [target, coverProp, storeCover])
  useEffect(() => { if (reposition && slack < 1) setReposition(false) }, [reposition, slack])
  const cover = coverProp !== undefined ? coverProp : storeCover
  const savedY = coverY ?? storeY
  const posY = dragY ?? savedY
  const setCover = onSetCover ?? ((c: string | null) => { if (target) void scoped.getState().setPageCover(target, c) })
  const setY = onSetCoverY ?? ((y: number) => { if (target) void scoped.getState().setPageCoverY(target, y) })
  setCoverRef.current = setCover
  const originalSrc = coverSource(cover ?? '')
  const image = useCoverImage(originalSrc, imageAttempt)
  const credit = coverCredit(cover ?? '')
  const pending = usePendingCovers((all) => (target ? all[target] : undefined))
  if (target && pending) return <PendingCover page={target} {...pending} />
  if (!target || !cover) return null
  return (
    <div className={`amx-cover${reposition ? ' amx-cover-repo' : ''}${image.failed ? ' amx-cover--failed' : ''}`}>
      <img
        ref={imgRef}
        data-builtin-cover={builtinCover(cover)?.id}
        src={image.src || undefined}
        hidden={image.failed || !image.src}
        alt=""
        draggable={false}
        style={{ objectPosition: `50% ${posY}%` }}
        onLoad={(e) => setSlack(coverSlack(e.currentTarget))}
        // 仅「调整位置」模式解锁拖拽,图片**跟手** 1:1(评审 C-11):指针下移 Δ → 图片下移 Δ,即 Y% 减 Δ/余量×100。
        // 此前按框高换算且符号反了:16:9 约 1.3 倍、1:2 甩出框外、3:1 只有 0.37 倍,方向还与手相反。
        // pointer 事件 + capture:触屏也能拖,指针出框不丢;松手才落 fm cover_y。
        onPointerDown={(e) => {
          if (!reposition || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return
          const k = coverSlack(e.currentTarget)
          if (k < 1) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          const z = (e.currentTarget as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
          drag.current = { id: e.pointerId, startY: e.clientY, base: posY, z, slack: k, cur: posY }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          const dy = (e.clientY - d.startY) / d.z // 视口 px → 元素 CSS px(应用级 zoom)
          d.cur = Math.max(0, Math.min(100, d.base - (dy / d.slack) * 100))
          setDragY(d.cur)
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          drag.current = null
          setDragY(null)
          const y = Math.round(d.cur * 10) / 10
          if (y !== d.base) setY(y)
        }}
        onPointerCancel={() => { drag.current = null; setDragY(null) }}

      />
      <div className="amx-cover-grad" />
      {image.failed && <div className="amx-cover-error" role="status">
        <Image size={24} aria-hidden="true" />
        <span>{t('pgchrome.coverFailed')}</span>
        <div className="amx-cover-error-actions">
          <button onClick={() => setImageAttempt((n) => n + 1)}>{t('pgchrome.retryImage')}</button>
          {!readOnly && <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPick({ x: r.right, y: r.bottom + 6 }) }}>{t('pgchrome.coverChange')}</button>}
          {!readOnly && <button onClick={() => setCover(null)}>{t('pgchrome.coverRemove')}</button>}
        </div>
      </div>}
      {image.loaded && credit && <div className="amx-cover-credit">
        <a href={credit.authorUrl} target="_blank" rel="noreferrer">{credit.author}</a> / <a href="https://unsplash.com/?utm_source=forsion&utm_medium=referral" target="_blank" rel="noreferrer">Unsplash</a>
      </div>}
      {image.loaded && image.uncached && <div className="amx-cover-cache-hint" role="status">{t('pgchrome.cacheFailed')}</div>}
      {reposition && <div className="amx-cover-hint">{t('pgchrome.coverDragHint')}</div>}
      {!readOnly && (
        <div className="amx-cover-tools">
          {reposition ? (
            <button onClick={() => setReposition(false)}>{t('pgchrome.coverDone')}</button>
          ) : (
            <>
              <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPick({ x: r.right, y: r.bottom + 6 }) }}>{t('pgchrome.coverChange')}</button>
              {slack >= 1 && <button onClick={() => setReposition(true)}>{t('pgchrome.coverReposition')}</button>}
              <button onClick={() => setCover(null)}>{t('pgchrome.coverRemove')}</button>
            </>
          )}
        </div>
      )}
      {pick && <CoverPicker page={target} x={pick.x} y={pick.y} onApply={onSetCover ?? undefined} onClose={() => setPick(null)} />}
    </div>
  )
}

/** 缩略图与横幅共用设备缓存;失败时禁用选择,点击失败项可重试。 */
type ThumbnailState = 'loading' | 'ready' | 'failed'
function CoverThumbnail({ source, attempt, onState }: { source: string; attempt: number; onState: (state: ThumbnailState) => void }) {
  const { t } = useI18n()
  const image = useCoverImage(source, attempt)
  const status: ThumbnailState = image.failed ? 'failed' : image.loaded ? 'ready' : 'loading'
  useEffect(() => { onState(status) }, [status, onState])
  return image.failed
    ? <span className="amx-coverpick-failed">{t('pgchrome.imageFailed')} · {t('pgchrome.retryImage')}</span>
    : <img src={image.src || undefined} alt="" hidden={!image.src} />
}

/** 封面选择器:独立的媒体 popover,共享应用浮层材质与字号。
 *  tab = 图库(打开即精选,可联网搜图)/ 链接 / 上传;点缩略图即换封面但**不关闭**(可连选),点浮层外关闭。 */
export function CoverPicker({ page, x, y, onClose, onApply }: {
  page: string
  x: number
  y: number
  onClose: () => void
  /** 缺省 = pageStore.setPageCover(v3);unified 传自己的 fm 管线写法。 */
  onApply?: (cover: string) => void
}) {
  const { t } = useI18n()
  const scoped = useScopedPageStore() // 写本面板的 store(理由同 NoteCover:插件视图里 ps() 会写到隔壁)
  const [tab, setTab] = useState<'gallery' | 'url' | 'upload'>('gallery')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<CoverResults | 'loading' | 'failed' | null>(null)
  const [searched, setSearched] = useState('') // 已提交的搜索词;输入框里可能又改了
  const searchRun = useRef(0)
  useEffect(() => () => { searchRun.current++ }, [])
  const [thumbnailAttempts, setThumbnailAttempts] = useState<Record<string, number>>({})
  const [thumbnailStates, setThumbnailStates] = useState<Record<string, ThumbnailState>>({})
  const [url, setUrl] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const panelId = useId()
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([])
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation(); closeRef.current()
    }
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('keydown', escape, true)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  const tabs = [
    { id: 'gallery' as const, label: 'pgchrome.tabGallery', icon: Images },
    { id: 'url' as const, label: 'pgchrome.tabUrl', icon: Link2 },
    { id: 'upload' as const, label: 'pgchrome.tabUpload', icon: Upload },
  ]

  const apply = (cover: string): void => {
    // 明确选了别的(图库 / 链接):在传或传失败的那张作废,它传完也不再写封面,也不再挡住新封面
    const pend = usePendingCovers.getState()[page]
    if (pend) clearPendingCover(page, pend.id)
    setPicked(cover)
    if (onApply) onApply(cover)
    else void scoped.getState().setPageCover(page, cover) // 不自动关闭:用户可连选换图,点浮层外才关
  }
  const search = (): void => {
    const run = ++searchRun.current // 只认最后一次搜索的结果
    if (!q.trim()) { setFound(null); return }
    setSearched(q)
    setFound('loading')
    searchCovers(q).then((r) => { if (run === searchRun.current) setFound(r) }, () => { if (run === searchRun.current) setFound('failed') })
  }
  const results = found && typeof found === 'object' ? found : null
  const builtinMatches = found === 'failed' ? searchFeaturedCovers(searched) : []
  const upload = (): void => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.onchange = () => {
      const f = input.files?.[0]
      if (!f) return
      // 封面区先出本地预览 + 环(PendingCover);失败留在封面区给重试,不再静默吞掉
      const id: string = startUpload(f.name, f.size, async ({ stage, progress, signal }) => {
        stage('uploading')
        const bytes = new Uint8Array(await f.arrayBuffer())
        const { opts } = await getAttachmentPrefs()
        const { pageRel } = await oneSaveAtATime(() => amadeus.saveAttachment(page, f.name || 'cover.png', bytes, opts, (sent, total) => progress(total > 0 ? (sent / total) * f.size : null)))
        if (signal.aborted) return // 被下一张顶掉 / 选了别的 / 点了「不用了」:文件已存进附件,只是不当封面
        const rel = joinRel(page.split('/').slice(0, -1).join('/'), pageRel)
        clearPendingCover(page, id)
        const write = coverWriters.get(page)
        if (write) write(rel)
        else apply(rel)
      })
      const prev = usePendingCovers.getState()[page]
      if (prev) clearPendingCover(page, prev.id) // 连着换:前一张作废,它传完也不再写封面
      usePendingCovers.setState((all) => ({ ...all, [page]: { id, preview: URL.createObjectURL(f) } }), true)
    }
    input.click()
  }
  // 缩略图网格:选择后保留浮层,作者有信息时才显示,避免每张图重复同一来源标签。
  const grid = (items: CoverHit[]) => (
    <div className="amx-coverpick-grid">
      {items.map((h, index) => (
        <div key={h.full} className="amx-coverpick-cell">
        <button className="amx-coverpick-item" aria-label={t('pgchrome.chooseCover', { index: index + 1 })} aria-pressed={picked === coverValue(h)} aria-busy={!thumbnailStates[h.thumb] || thumbnailStates[h.thumb] === 'loading'} onClick={() => { if (thumbnailStates[h.thumb] === 'failed') setThumbnailAttempts((all) => ({ ...all, [h.thumb]: (all[h.thumb] || 0) + 1 })); else if (thumbnailStates[h.thumb] === 'ready') { if (picked !== coverValue(h)) { apply(coverValue(h)); reportCoverUsed(h) } } }}>
          <span className="amx-coverpick-thumb">
            <Image size={20} strokeWidth={1.7} aria-hidden="true" />
            <CoverThumbnail source={h.thumb} attempt={thumbnailAttempts[h.thumb] || 0} onState={(status) => setThumbnailStates((all) => all[h.thumb] === status ? all : { ...all, [h.thumb]: status })} />
            {picked === coverValue(h) && <span className="amx-coverpick-selected"><Check size={14} aria-hidden="true" /></span>}
          </span>
        </button>
        {h.author && (h.authorUrl
          ? <a className="amx-coverpick-cap" href={h.authorUrl} target="_blank" rel="noreferrer" title={h.author}>{h.author}</a>
          : <span className="amx-coverpick-cap" title={h.author}>{h.author}</span>)}
        </div>
      ))}
    </div>
  )
  return createPortal(
    <div className="ui-popover-backdrop am-app" onMouseDown={onClose}>
      <OverlayAt
        className="ui-popover amx-coverpick"
        role="dialog" aria-label={t('pgchrome.coverTitle')}
        x={x - 336}
        y={y}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="amx-coverpick-header">
          <span>{t('pgchrome.coverTitle')}</span>
          <button className="amx-coverpick-close" onClick={onClose} aria-label={t('pgchrome.close')}><X size={14} strokeWidth={1.7} aria-hidden="true" /></button>
        </div>
        <div className="amx-coverpick-tabs" role="tablist" aria-label={t('pgchrome.coverTitle')}>
          {tabs.map(({ id, label, icon: Icon }, index) => <button key={id} ref={(el) => { tabButtons.current[index] = el }}
            id={`${panelId}-${id}`} role="tab" aria-selected={tab === id} aria-controls={panelId} tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)} onKeyDown={(event) => {
              const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
              if (next < 0) return
              event.preventDefault(); setTab(tabs[next].id); tabButtons.current[next]?.focus()
            }}>
            <Icon size={14} strokeWidth={1.7} aria-hidden="true" />{t(label)}
          </button>)}
        </div>
        <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${tab}`} className="amx-coverpick-panel">
        {tab === 'gallery' && (
          <div className="amx-coverpick-body">
            <div className="amx-coverpick-search">
                <Search size={14} strokeWidth={1.7} aria-hidden="true" />
                <input aria-label={t('pgchrome.searchPlaceholder')} placeholder={t('pgchrome.searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) search() }} />
                <button className="amx-coverpick-go" disabled={!q.trim() || found === 'loading'} onClick={search}>{t('pgchrome.search')}</button>
            </div>
            <div role="status">
              {found === 'loading' && <div className="amx-coverpick-hint">{t('pgchrome.searching')}</div>}
              {found === 'failed' && <div className="amx-coverpick-section">{t('pgchrome.searchFailed')}</div>}
              {results?.hits.length === 0 && <div className="amx-coverpick-hint">{t('pgchrome.searchEmpty')}</div>}
            </div>
            {(!found || found === 'failed') && <>
              <div className="amx-coverpick-section">{t('dashArt.builtins')}</div>
              <div className="amx-coverpick-prints">
                {builtinCovers.map(({ id, cover, src }) => (
                  <button type="button" key={id} aria-pressed={picked === cover} onClick={() => apply(cover)}>
                    <span className="amx-coverpick-thumb">
                      <img data-builtin-cover={id} src={src} alt="" />
                      {picked === cover && <span className="amx-coverpick-selected"><Check size={14} aria-hidden="true" /></span>}
                    </span>
                    <span className="amx-coverpick-cap">{t(`dashArt.${id}`)}</span>
                  </button>
                ))}
              </div>
            </>}
            {found !== 'loading' && results?.hits.length !== 0 && <>
              {found !== 'failed' && <div className="amx-coverpick-section">{t(results ? 'pgchrome.results' : 'pgchrome.featured')}</div>}
              {grid(results?.hits ?? (builtinMatches.length ? builtinMatches : UNSPLASH_COVERS))}
              {results?.source === 'openverse'
                ? <a className="amx-coverpick-source" href="https://openverse.org/" target="_blank" rel="noreferrer">Openverse</a>
                : <a className="amx-coverpick-source" href="https://unsplash.com/?utm_source=forsion&utm_medium=referral" target="_blank" rel="noreferrer">Unsplash</a>}
            </>}
          </div>
        )}
        {tab === 'url' && (
          <div className="amx-coverpick-body amx-coverpick-url">
            <label htmlFor={`${panelId}-url-input`}>{t('pgchrome.imageUrl')}</label>
            <input id={`${panelId}-url-input`} placeholder={t('pgchrome.urlPlaceholder')} value={url} onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && /^https?:\/\//i.test(url.trim())) apply(url.trim()) }} />
            <div className="amx-coverpick-hint">{t('pgchrome.urlHint')}</div>
            <button className="amx-coverpick-go" disabled={!/^https?:\/\//i.test(url.trim())} onClick={() => { if (/^https?:\/\//i.test(url.trim())) apply(url.trim()) }}>{t('pgchrome.setCover')}</button>
          </div>
        )}
        {tab === 'upload' && (
          <div className="amx-coverpick-body amx-coverpick-upload">
            <Upload size={24} strokeWidth={1.5} aria-hidden="true" />
            <div className="amx-coverpick-upload-title">{t('pgchrome.uploadTitle')}</div>
            <div className="amx-coverpick-hint">{t('pgchrome.uploadHint')}</div>
            <button className="amx-coverpick-go" onClick={upload}>{t('pgchrome.chooseLocal')}</button>
          </div>
        )}
        </div>
      </OverlayAt>
    </div>, document.body
  )
}

/** Notion 行为:「添加图标」先随机给一个,再点可换。 */
export const randomEmoji = (): string => EMOJI_ALL[Math.floor(Math.random() * EMOJI_ALL.length)]

/** 页面图标 picker:分组 emoji 网格 + 中英关键词搜索 + 任意输入(系统 emoji 面板贴进来也行)。
 *  库在 amadeus/lib/emoji.ts。 */
export function IconPicker({ x, y, current, onPick, onClose }: {
  x: number
  y: number
  current: string | null
  onPick: (icon: string | null) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState('')
  // 输入框一框两用:命中关键词 → 当搜索;一个字都搜不到(如直接粘贴 emoji)→ 回车按原样采用。
  const hits = searchEmoji(draft)
  return (
    <div className="amx-db-popwrap" onMouseDown={onClose}>
      <OverlayAt className="amx-db-pop amx-iconpick" x={x} y={y} onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="amx-db-pop-input"
          autoFocus
          placeholder={t('pgchrome.emojiPlaceholder')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { onClose(); return }
            if (e.key !== 'Enter' || !draft.trim()) return
            // 有搜索结果 → 回车取第一个;没有 → 把输入本身当图标(保留「粘贴任意 emoji」的老用法)。
            onPick(hits && hits.length ? hits[0] : draft.trim())
          }}
        />
        <div className="amx-iconpick-grid">
          {hits
            ? hits.map((em) => (
                <button key={em} className={`amx-iconpick-item${current === em ? ' active' : ''}`} onClick={() => onPick(em)}>
                  {em}
                </button>
              ))
            : EMOJI_GROUPS.map((g) => (
                <Fragment key={g.nameKey}>
                  <div className="amx-iconpick-group">{t(g.nameKey)}</div>
                  {g.items.map(([em, kw]) => (
                    <button key={`${g.nameKey}-${em}`} className={`amx-iconpick-item${current === em ? ' active' : ''}`} title={kw} onClick={() => onPick(em)}>
                      {em}
                    </button>
                  ))}
                </Fragment>
              ))}
          {hits && hits.length === 0 && <div className="amx-iconpick-empty">{t('pgchrome.emojiEmpty')}</div>}
        </div>
        {current && (
          <button className="amx-db-opt amx-db-opt-clear" onClick={() => onPick(null)}>{t('pgchrome.removeIcon')}</button>
        )}
      </OverlayAt>
    </div>
  )
}
