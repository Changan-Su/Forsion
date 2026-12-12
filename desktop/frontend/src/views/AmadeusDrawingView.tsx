/** 独立白板视图:树上点 .excalidraw.md 在应用内打开 Excalidraw 画布(多实例,params.drawingPath
 *  认领文件并随布局持久化)。target=pagePath=完整 vault 相对路径 —— 与 AmadeusDbView 同一约定,
 *  resolveAttachment 页相对落空会回退按 vault 根解析;与笔记内嵌 `![[X.excalidraw]]` 共享 drawingStore。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MoreHorizontal, PenTool, Share2 } from 'lucide-react'
import { inSingleColumnShell, nativeSheetPresenter, useNativeChromeExtras, usePhoneForm, useWorkspace, UI_ZOOM_EVENT, type NativeChromePageAction, type ViewProps } from '@lcl/engine'
import { ViewHead } from '@lcl/components'
import { registerMessages, translate, useI18n } from '../i18n'
import { openNote } from '../amadeusNav'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { usePageStore } from '@amadeus/store/pageStore'
import { ExcalidrawEmbed } from '@amadeus/blocks/excalidraw/ExcalidrawEmbed'
import { registerBoardShell, touchBoardShell, type BoardShell } from '@amadeus/blocks/excalidraw/boardShell'
import { ShareCard } from '../components/ShareCard'
import { useVaultRelParam } from './vaultRelParam'

registerMessages({
  'drawview.openInBoard': { zh: '在白板中打开', en: 'Open in whiteboard' },
  'drawview.share': { zh: '共享或发布', en: 'Share or publish' },
  'drawview.more': { zh: '更多操作', en: 'More actions' },
  'drawview.props': { zh: '属性', en: 'Properties' },
  'drawview.noFile': { zh: '未指定白板文件。', en: 'No whiteboard file was given.' },
})

const drawBase = (p: string): string => (p.split(/[\\/]/).pop() || p).replace(/\.excalidraw(\.md)?$/i, '')

/** The person closed the right-panel properties (reason 'dismiss'). Clicking the selection bar's More still opens them: that is
 *  the person asking. What is remembered is "don't open it by yourself" — this view never opens it on its own, so nothing reads it yet. */
export const BOARD_PROPS_DISMISSED = 'amx.boardProps.dismissed'

export function AmadeusDrawingView({ leaf, extendView }: ViewProps) {
  const drawingPath = useVaultRelParam(leaf, 'drawingPath')
  const mode = useTheme((s) => s.mode)
  const { t } = useI18n()
  // Desk 磁贴(走查续七 7.7 A):只读预览,只画图;要改就「在白板中打开」或双击,进主区那块白板。
  const preview = leaf.params.preview === true
  // Host-drawn shell (plan B + D): only in the main area of a view that can extend into the right panel — the Library tab and the
  // right-panel properties follow the main area's front whiteboard. In a side panel, a Desk preview / card or Mini (no extendView) the
  // canvas keeps its own in-canvas shell (menu and library buttons); the phone shell is pageShell below. leaf.loc comes from the panel params, which
  // a move between the main area and a side panel rewrites: the canvas then drops / re-registers its handle and the head row follows.
  // A canvas that cannot draw the shell never sends a handle (old Xuan, read-only), and then the head row stays away too.
  const shellHost = !preview && !inSingleColumnShell() && !!extendView && leaf.loc === 'main'
  // Phone shell (phone B): the page's own More menu lists the canvas menu's rows (shellMode 'page'). Only while that menu lists
  // a page's rows at all — the phone's form (the shell only reads `more` there); held sideways / wide the handle goes away and the
  // canvas takes its own menu button back. Invariant: canvas menu button hidden ⇔ its rows are in the page's More menu.
  const phoneForm = usePhoneForm()
  // The page's own view only: a dashboard card, a floating view or a Desk tile also hand over a leaf at loc 'main', but without
  // extendView — there the More menu belongs to the page around the card, and the canvas keeps its own menu button.
  const pageShell = !preview && inSingleColumnShell() && phoneForm && !!extendView && leaf.loc === 'main'
  const [shell, setShell] = useState<BoardShell | null>(null)
  const registerShell = useCallback((next: BoardShell) => {
    setShell(next)
    const off = registerBoardShell(leaf.id, next)
    return () => { off(); setShell((cur) => (cur === next ? null : cur)) }
  }, [leaf.id])
  // The phone's handle stays here: the right panel's Library tab and properties are not served in the phone shell (the library
  // is a row of the More menu), so it never goes into the registry the Library tab follows.
  // A handle without menuItems = a Xuan that knows the desktop shell but not 'page' (it hid its menu button for a head row this
  // view does not draw on a phone): take registerShell away again, and the canvas puts its own menu button back.
  const [noPageMenu, setNoPageMenu] = useState(false)
  useEffect(() => { if (!pageShell) setNoPageMenu(false) }, [pageShell])
  const registerPageShell = useCallback((next: BoardShell) => {
    if (typeof next.menuItems !== 'function') { setNoPageMenu(true); return () => {} }
    setShell(next)
    return () => setShell((cur) => (cur === next ? null : cur))
  }, [])
  // The rows, read fresh each time the menu opens (a getter on the object itself: the engine keeps reading `more` through it,
  // so a toggle's check follows).
  const menuShell = pageShell && typeof shell?.menuItems === 'function' ? shell : null
  const liveMenu = useRef<BoardShell | null>(null)
  liveMenu.current = menuShell
  useNativeChromeExtras(menuShell ? {
    where: 'main',
    get more(): NativeChromePageAction[] {
      // Copy as PNG writes the clipboard, which a WebView allows only inside a tap on the page itself; a tap in a natively
      // presented sheet does not count, so there the row could only fail. The web sheet keeps it.
      const native = !!nativeSheetPresenter()
      return (menuShell.menuItems?.() ?? []).filter((row) => !(native && row.id === 'copy-png')).map((row) => ({
        id: row.id, label: row.label,
        run: () => {
          // A sheet opened before rotating can still be tapped once the handle has gone: these are no longer the board's rows.
          if (liveMenu.current !== menuShell) return
          // The rows act inside the board (a dialog, its library, a drawer of its own): a side drawer over it closes first.
          const ws = useWorkspace.getState()
          if (ws.rightVisible) ws.toggleSidebar('right')
          if (ws.leftVisible) ws.toggleSidebar('left')
          row.run()
        },
        ...(row.icon ? { icon: row.icon } : {}), ...(row.on !== undefined ? { on: row.on } : {}), ...(row.section !== undefined ? { section: row.section } : {}),
      }))
    },
  } : null)
  // Right-panel properties: the extension hands us a container; whichever shell is current paints into it (a canvas that
  // remounts registers a new handle, and the open panel follows it).
  const [propsEl, setPropsEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!shell || !propsEl) return
    shell.setPropsHost(propsEl)
    return () => shell.setPropsHost(null)
  }, [shell, propsEl])
  const onRequestProps = useCallback(() => {
    if (!extendView) return
    try { localStorage.removeItem(BOARD_PROPS_DISMISSED) } catch { /* private mode */ }
    try {
      extendView.open({
        id: 'board-props', title: () => translate('drawview.props'), side: 'right',
        mount(el) {
          el.classList.add('amx-boardprops')
          setPropsEl(el)
          return () => setPropsEl((cur) => (cur === el ? null : cur))
        },
        onClose(reason) {
          if (reason === 'dismiss') try { localStorage.setItem(BOARD_PROPS_DISMISSED, '1') } catch { /* private mode */ }
        },
      })
    } catch (error) { console.warn('[drawview] properties panel did not open', error) }
  }, [extendView])
  // Left the main area with the properties open: the canvas takes its panel back, and the extension would stay behind empty
  // (in a side panel it covers the whiteboard). Close it — reason 'close', not remembered as the person dismissing it.
  useEffect(() => {
    if (!shellHost && propsEl) extendView?.close()
  }, [shellHost, propsEl, extendView])
  // navigateLeaf 会把标题重置为 displayName,挂载/参数变化后设回文件名(AmadeusDbView 同款)。
  useEffect(() => {
    if (drawingPath) leaf.setTitle(drawBase(drawingPath))
  }, [drawingPath]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!drawingPath) return <div className="amx-draw-state">{t('drawview.noFile')}</div>
  return (
    /* 编辑器同款契约域(.am-app+bridge 取色,镜像 mode/flat);.amx-drawview 让画布铺满 leaf */
    <div className="am-app tangu-lovable amx-pane amx-drawview" data-mode={mode} onPointerDownCapture={shellHost && shell ? () => touchBoardShell(leaf.id) : undefined}
      onKeyDown={propsEl ? (e) => {
        // Esc on the canvas ends a tool / edit or clears the selection there (the canvas has already handled it). The extension
        // host would also take it as the person closing the right-panel properties, and remember that. Marked handled, it does not.
        // Only for keys pressed in this view's own DOM: the properties panel is portalled into the right panel and still bubbles
        // here through React, and Esc there should close it. Full-screen mode keeps its own Esc (Xuan skips handled events).
        if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node) || e.currentTarget.querySelector('.amx-boardhost[data-full]')) return
        e.preventDefault()
      } : undefined}>
      <ExcalidrawEmbed target={drawingPath} pagePath={drawingPath} preview={preview}
        // Both only from the main area (shellHost): in a side panel the extension would cover the whiteboard itself (inline
        // extension) and the Library tab follows the main area, so there the canvas keeps its own menu, library and left-side panel.
        // The phone shell gets a handle too (pageShell), for the page's More menu only: no head row, no right-panel properties.
        registerShell={shellHost ? registerShell : pageShell && !noPageMenu ? registerPageShell : undefined} shellMode={pageShell ? 'page' : undefined}
        onRequestProps={shellHost ? onRequestProps : undefined} />
      {shellHost && shell && <BoardHead leafId={leaf.id} path={drawingPath} shell={shell} t={t} />}
      {preview && <>
        {/* 盖一层:磁贴里不选、不拖、滚轮不平移画布(滚的是外面的对话) */}
        <div className="amx-drawpreview-shield" onDoubleClick={() => void openNote(drawingPath)} />
        <button type="button" className="amx-drawpreview-open" onClick={() => void openNote(drawingPath)}><PenTool size={14} />{t('drawview.openInBoard')}</button>
      </>}
    </div>
  )
}

type Fit = 'all' | 'more' | 'below'

/** The whiteboard's view head row: on the tool island's band, at its right end, taking no height of its own.
 *  The canvas cancels the UI zoom and this row does not, so the band is measured (not assumed) and converted into this row's space.
 *  A narrow leaf: the row first drops Share (More stays); if More alone would still touch the island, it moves just below the band. */
function BoardHead({ leafId, path, shell, t }: { leafId: string; path: string; shell: BoardShell; t: (key: string) => string }) {
  const onlineVault = usePageStore((s) => s.onlineVault)
  const canShare = !onlineVault && !!window.amadeusCollab
  const [shareCard, setShareCard] = useState<{ x: number; y: number } | null>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ top: number; fit: Fit } | null>(null)
  useLayoutEffect(() => {
    const head = headRef.current
    const view = head?.closest<HTMLElement>('.amx-drawview')
    if (!head || !view) return
    let island: HTMLElement | null = null
    const measure = (): void => {
      island ??= view.querySelector<HTMLElement>('.excalidraw .App-menu_top .App-toolbar')
      const vr = view.getBoundingClientRect()
      const z = view.offsetHeight ? vr.height / view.offsetHeight : 1 // this row's zoom, in screen px per CSS px
      const ir = island?.getBoundingClientRect()
      if (!ir || !ir.height || !z) { setPlace(null); return }
      const buttons = [...head.querySelectorAll<HTMLElement>('.amx-mode-btn')]
      const btn = buttons.find((b) => b.offsetWidth)?.offsetWidth ?? 24
      const pad = 10 // .lcl-viewhead's inline padding
      const gap = 2 // .lcl-viewhead-actions' gap
      const room = (vr.right - ir.right) / z - 8 // CSS px between the island's right edge and the view's, keeping 8px clear
      const n = buttons.length
      const fit: Fit = room >= n * btn + (n - 1) * gap + pad ? 'all' : room >= btn + pad ? 'more' : 'below'
      const mid = (fit === 'below' ? ir.bottom - vr.top + 4 * z + (32 * z) / 2 : ir.top + ir.height / 2 - vr.top) / z
      const top = Math.round((mid - 16) * 10) / 10
      setPlace((cur) => (cur && cur.top === top && cur.fit === fit ? cur : { top, fit }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(view)
    // The canvas paints its top row a beat after the handle arrives (and rebuilds it on a layout change): watch for it.
    const mo = new MutationObserver(() => {
      const next = view.querySelector<HTMLElement>('.excalidraw .App-menu_top .App-toolbar')
      if (next === island) return
      if (island) ro.unobserve(island)
      island = next
      if (island) ro.observe(island)
      measure()
    })
    mo.observe(view, { childList: true, subtree: true })
    if (island) ro.observe(island)
    window.addEventListener(UI_ZOOM_EVENT, measure)
    return () => { ro.disconnect(); mo.disconnect(); window.removeEventListener(UI_ZOOM_EVENT, measure) }
  }, [canShare])
  return (
    <>
      <div ref={headRef} className="amx-drawhead" data-fit={place?.fit ?? 'all'} style={place ? { top: place.top } : undefined}>
        <ViewHead leafId={leafId}>
          {canShare && (
            <button type="button" className="amx-mode-btn amx-drawhead-share" title={t('drawview.share')} aria-label={t('drawview.share')}
              onClick={(e) => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                setShareCard({ x: r.right, y: r.bottom })
              }}>
              <Share2 size={14} />
            </button>
          )}
          <button type="button" className="amx-mode-btn amx-more-btn" data-board-more title={t('drawview.more')} aria-label={t('drawview.more')}
            onClick={(e) => shell.toggleMenu(e.currentTarget)}>
            <MoreHorizontal size={14} />
          </button>
        </ViewHead>
      </div>
      {canShare && shareCard && <ShareCard path={path} anchor={shareCard} onClose={() => setShareCard(null)} />}
    </>
  )
}
