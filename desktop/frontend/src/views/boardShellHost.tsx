/** The part of a whiteboard's shell the host draws, shared by the whiteboard view and the notebook view: which handle the canvas
 *  gets, the page's More rows on a phone, the right-panel properties, and the head row (BoardHead). */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MoreHorizontal, Share2 } from 'lucide-react'
import { inSingleColumnShell, layoutCoordinator, nativeSheetPresenter, useNativeChromeExtras, usePhoneForm, useWorkspace, UI_ZOOM_EVENT, type NativeChromePageAction, type ViewProps } from '@lcl/engine'
import { ViewHead } from '@lcl/components'
import { registerMessages, translate } from '../i18n'
import { usePageStore } from '@amadeus/store/pageStore'
import { registerBoardShell, touchBoardShell, type BoardMenuItem, type BoardShell, type ShellProps } from '@amadeus/blocks/excalidraw/boardShell'
import { ShareCard } from '../components/ShareCard'

registerMessages({
  'drawview.share': { zh: '共享或发布', en: 'Share or publish' },
  'drawview.more': { zh: '更多操作', en: 'More actions' },
  'drawview.props': { zh: '属性', en: 'Properties' },
})

/** The person closed the right-panel properties (reason 'dismiss'). Clicking the selection bar's More still opens them: that is
 *  the person asking. What is remembered is "don't open it by yourself" — this view never opens it on its own, so nothing reads it yet. */
export const BOARD_PROPS_DISMISSED = 'amx.boardProps.dismissed'

export interface BoardShellHost {
  shellHost: boolean
  shell: BoardShell | null
  /** For the canvas. */
  canvas: ShellProps
  /** For the view's root element. */
  root: { onPointerDownCapture?: () => void; onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void }
}

/** `rows`: the view's own rows, in the board's menu: the phone page's More (ahead of the canvas's rows) and the canvas's main menu. */
export function useBoardShell({ leaf, extendView, preview = false, rows }: Pick<ViewProps, 'leaf' | 'extendView'> & { preview?: boolean; rows?: () => BoardMenuItem[] }): BoardShellHost {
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
      return [...(rows?.() ?? []), ...(menuShell.menuItems?.() ?? []).filter((row) => !(native && row.id === 'copy-png')).map((row) => ({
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
      }))]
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
  return {
    shellHost,
    shell,
    canvas: {
      // Both only from the main area (shellHost): in a side panel the extension would cover the whiteboard itself (inline
      // extension) and the Library tab follows the main area, so there the canvas keeps its own menu, library and left-side panel.
      // The phone shell gets a handle too (pageShell), for the page's More menu only: no head row, no right-panel properties.
      registerShell: shellHost ? registerShell : pageShell && !noPageMenu ? registerPageShell : undefined,
      shellMode: pageShell ? 'page' : undefined,
      onRequestProps: shellHost ? onRequestProps : undefined,
      menuRows: preview ? undefined : rows?.(),
    },
    root: {
      onPointerDownCapture: shellHost && shell ? () => touchBoardShell(leaf.id) : undefined,
      onKeyDown: propsEl ? (e) => {
        // Esc on the canvas ends a tool / edit or clears the selection there (the canvas has already handled it). The extension
        // host would also take it as the person closing the right-panel properties, and remember that. Marked handled, it does not.
        // Only for keys pressed in this view's own DOM: the properties panel is portalled into the right panel and still bubbles
        // here through React, and Esc there should close it. Full-screen mode keeps its own Esc (Xuan skips handled events).
        if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node) || e.currentTarget.querySelector('.amx-boardhost[data-full]')) return
        e.preventDefault()
      } : undefined,
    },
  }
}

type Fit = 'all' | 'more' | 'below'

/** Keep both canvas buffers at one resolution across a sidebar animation. The frame clips
 * the extra pixels. The toolbar follows the frame and the engine still owns input coordinates. */
function reserveBoardWidth(view: HTMLElement, delta: number | null): (() => void) | undefined {
  const host = view.querySelector<HTMLElement>(':scope > .amx-draw > .amx-boardhost')
  if (!host || host.matches('[data-phone], [data-full], [data-preview], [data-strip], [data-penbox], [data-zoomwrite], :active') ||
    !host.querySelector(':scope > .excalidraw > canvas.interactive') || host.querySelector('textarea:focus') ||
    !CSS.supports('width', '100cqw') || (delta === null && !CSS.supports('width', 'round(up, 100%, 160px)'))) return
  const bounds = host.getBoundingClientRect()
  const zoom = view.offsetWidth ? view.getBoundingClientRect().width / view.offsetWidth : 1
  const change = (delta ?? 0) * zoom
  const narrowest = bounds.width + Math.min(0, change)
  // A zoomed or horizontally scrolling page must keep its own pan limits. Only center
  // paper that already fits at both ends. A live drag can cross that limit in either direction.
  const paper = host.hasAttribute('data-paper')
  if (narrowest < 640) return
  if (paper) {
    const grid = host.querySelector<HTMLElement>('.amx-grid')?.getBoundingClientRect()
    if (!grid?.width || grid.width > narrowest || Math.abs(grid.left + grid.right - bounds.left - bounds.right) > 2) return
  }
  host.style.setProperty('--amx-reserved-width', delta == null ? 'round(up, 100%, 160px)' : `${bounds.width + Math.max(0, change)}px`)
  host.dataset.resizingBoard = paper ? 'center' : 'start'
  // Keep the reserved origin through pointer capture. Resetting the centered margin
  // on press would change the origin before Xuan can recalculate its paper scroll.
  const release = (): void => {
    observer?.disconnect()
    window.removeEventListener(UI_ZOOM_EVENT, release)
    host.style.removeProperty('--amx-reserved-width')
    delete host.dataset.resizingBoard
  }
  const observer = delta === null ? new ResizeObserver(() => {
    const page = paper ? host.querySelector<HTMLElement>('.amx-grid') : null
    if (host.clientWidth < Math.max(640, page?.offsetWidth ?? 0)) release()
  }) : null
  observer?.observe(host)
  window.addEventListener(UI_ZOOM_EVENT, release)
  return release
}

/** The whiteboard's view head row: on the tool island's band, at its right end, taking no height of its own.
 *  The canvas cancels the UI zoom and this row does not, so the band is measured (not assumed) and converted into this row's space.
 *  A narrow leaf: the row first drops Share (More stays); if More alone would still touch the island, it moves just below the band. */
export function BoardHead({ leafId, path, shell, t }: { leafId: string; path: string; shell: BoardShell; t: (key: string) => string }) {
  const onlineVault = usePageStore((s) => s.onlineVault)
  const canShare = !onlineVault && !!window.amadeusCollab
  const [shareCard, setShareCard] = useState<{ x: number; y: number } | null>(null)
  const headRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const view = headRef.current?.closest<HTMLElement>('.amx-drawview')
    if (!view) return
    return layoutCoordinator(useWorkspace.getState().api)?.onWidthTransition(leafId, delta => reserveBoardWidth(view, delta))
  }, [leafId])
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
