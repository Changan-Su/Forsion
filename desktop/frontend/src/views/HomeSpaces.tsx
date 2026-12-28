/**
 * 主页网格下方的「Space」一节(2026-12-18 主页 Space 抽屉方案 A)。只挂在人的主页上(Muse / Agent 主页不挂)。
 * 格子、顺序、收纳夹读写的都是 homeShelf(= Ribbon 上区),和收纳面板(⇧⌘O)同一份,不另存;
 * 显示开关和展开状态是本机偏好(homeSpacesPref.ts),不写 `.dashboard.md`。
 * 一行按宽度自适应,最多两行,多出的给「展开全部」;搜索框只筛这一节;「整理」= 打开收纳面板。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable'
import { LayoutGrid, Search } from 'lucide-react'
import { label, objectContextMenuHandler, useRibbonStore, useSpaceStore, type SpaceDefinition } from '@lcl/engine'
import { isImeKeyEvent } from '@lcl/engine/ime'
import { IS_VIEW_WINDOW } from '@lcl/engine/uiMode'
import { launchSpace, spaceRef } from '../objects/space'
import { registerMessages, useI18n } from '../i18n'
import { shelfMove, shelfMoveIntoFolder, shelfTiles, type ShelfTile } from './homeShelf'
import { SortableTile, TileVisual, moveOutItem, toggleSpaceOrganizer } from './SpaceOrganizer'
import { useHomeSpacesPref, writeHomeSpacesPref } from './homeSpacesPref'
import './homeSpaces.css'

registerMessages({
  'home.spaces.title': { zh: 'Space', en: 'Spaces' },
  'home.spaces.search': { zh: '搜索 Space', en: 'Search Spaces' },
  'home.spaces.organize': { zh: '整理', en: 'Organize' },
  'home.spaces.expand': { zh: '展开全部（{n}）', en: 'Show all ({n})' },
  'home.spaces.collapse': { zh: '收起', en: 'Show less' },
  'home.spaces.noMatch': { zh: '没有叫这个名字的 Space', en: 'No Space matches' },
  'home.spaces.folderEmpty': { zh: '这个收纳夹是空的', en: 'This folder is empty' },
})

/** 和 homepage.css 的 .hp-tile 宽度、本节 gap 对齐;只用来算一行放几格。 */
const TILE = 82
const GAP = 6
const HOME = 'home'

const asTile = (space: SpaceDefinition): ShelfTile => ({ kind: 'space', id: `space:${space.id}`, space })

export function HomeSpaces({ account }: { account: string }) {
  const { t } = useI18n()
  const pref = useHomeSpacesPref(account)
  const spaces = useSpaceStore((s) => s.spaces)
  const active = useSpaceStore((s) => s.activeSpaceId)
  const order = useRibbonStore((s) => s.order)
  const folders = useRibbonStore((s) => s.folders)
  const { tiles } = shelfTiles(spaces, order, folders, HOME)
  const [query, setQuery] = useState('')
  const [openFolder, setOpenFolder] = useState<{ id: string; x: number; y: number } | null>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [cols, setCols] = useState(0)
  // body 端级 zoom ≠ 1 时 DragOverlay 的 fixed 坐标会再被乘一次 zoom(预览脱离指针):起拖时量一次倍率反补偿,同 DashboardGridView
  const [overlayZoom, setOverlayZoom] = useState(1)
  const sectionRef = useRef<HTMLElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  // 只给指针拖:键盘在格子上按回车 / 空格要能直接打开,不能被键盘拖放接走
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  // 卸载后 PointerSensor 还会收到文档上的 pointerup 并带着旧 over 调 onDragEnd:卸载了就不再写 Ribbon(Codex 评审)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // 夹子没了 / 这一节被关掉:弹层和它的 Esc 监听一起收掉,别等重新显示时又冒出来
  const folderGone = !!openFolder && (!pref.show || !tiles.some((x) => x.id === openFolder.id && x.kind === 'folder'))
  useEffect(() => { if (folderGone) setOpenFolder(null) }, [folderGone])

  const visible = pref.show && tiles.length > 0
  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return
    const measure = (): void => {
      const w = el.clientWidth
      setCols(w > 0 ? Math.max(1, Math.floor((w + GAP) / (TILE + GAP))) : 0)
      setOpenFolder(null) // 宽度变了格子会换行,弹层坐标作废
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [visible])

  // 收纳夹弹层:点外面、按 Esc 收起
  useLayoutEffect(() => {
    if (!openFolder) return
    const outside = (e: Event): void => {
      const target = e.target as Element | null
      if (target?.closest?.('.home-spaces-pop, .ctx-menu') || target?.closest?.(`[data-id="${CSS.escape(openFolder.id)}"]`)) return
      setOpenFolder(null)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || isImeKeyEvent(e)) return
      // 上面又开了别的浮层(⌘K 等)或右键菜单:Esc 归它们
      if ([...document.querySelectorAll('.dialog-overlay, .ctx-menu')].some((x) => x.getClientRects().length)) return
      e.stopPropagation()
      setOpenFolder(null)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [openFolder])

  // 弹层开在格子上方(这一节在滚动区最底下,往下开会出视口);横向夹在节宽内,滚动区 overflow-x 是 hidden
  useLayoutEffect(() => {
    const pop = popRef.current
    const host = sectionRef.current
    if (!openFolder || !pop || !host) return
    const w = pop.offsetWidth
    pop.style.left = `${Math.max(0, Math.min(openFolder.x - w / 2, host.clientWidth - w))}px`
  }, [openFolder])

  if (!visible) return null

  const count = spaces.filter((s) => s.id !== HOME).length
  const q = query.trim().toLowerCase()
  const list: ShelfTile[] = q
    ? tiles.flatMap((x) => (x.kind === 'space' ? [x.space] : x.members))
      .filter((s) => label(s.name).toLowerCase().includes(q) || s.id.toLowerCase().includes(q)).map(asTile)
    : tiles
  const limit = cols * 2
  const overflow = !q && cols > 0 && list.length > limit
  const shown = overflow && !pref.expanded ? list.slice(0, limit) : list
  // 独立窗(视图窗口)的 Ribbon 只在启动时读一次,在那里写会拿旧快照覆盖主窗的顺序和收纳夹:只看不改(Codex 评审)
  const sorting = !q && !IS_VIEW_WINDOW
  const activeTile = drag ? tiles.find((x) => x.id === drag) : undefined
  const folder = openFolder ? tiles.find((x) => x.id === openFolder.id) : undefined

  const showFolder = (el: HTMLElement, id: string): void => {
    if (openFolder?.id === id) { setOpenFolder(null); return }
    const host = sectionRef.current?.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const zoom = (document.body as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
    setOpenFolder({ id, x: host ? (r.left + r.width / 2 - host.left) / zoom : 0, y: host ? (r.top - host.top) / zoom - 6 : 0 })
  }

  const dragEnd = (event: DragEndEvent): void => {
    const moved = String(event.active.id)
    const targetId = event.over ? String(event.over.id) : null
    setDrag(null)
    setOver(null)
    if (!alive.current || !targetId || moved === targetId) return
    const target = tiles.find((x) => x.id === targetId)
    if (!moved.startsWith('folder:') && target?.kind === 'folder') shelfMoveIntoFolder(targetId, moved)
    else shelfMove(moved, targetId)
  }

  return (
    <section ref={sectionRef} className="home-spaces" aria-label={t('home.spaces.title')}>
      <header className="home-spaces-head">
        <h2>{t('home.spaces.title')}<small>{count}</small></h2>
        <label className="home-spaces-search">
          <Search size={13} />
          <input
            value={query}
            spellCheck={false}
            placeholder={t('home.spaces.search')}
            aria-label={t('home.spaces.search')}
            onChange={(e) => { setQuery(e.target.value); setOpenFolder(null) }}
            onKeyDown={(e) => {
              if (isImeKeyEvent(e)) return
              if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') }
              else if (e.key === 'Enter' && q && list[0]?.kind === 'space') { e.preventDefault(); launchSpace(list[0].space.id) }
            }}
          />
        </label>
        {/* 收纳面板只挂在主窗(SpaceOrganizerHost),独立窗里不给入口 */}
        {!IS_VIEW_WINDOW && (
          <button type="button" className="home-spaces-btn" onClick={() => toggleSpaceOrganizer()}>
            <LayoutGrid size={13} />
            {t('home.spaces.organize')}
          </button>
        )}
      </header>
      <DndContext
        sensors={sensors}
        // 只认指针真正落在哪一格:落在格子外 = 不动(收纳面板的 dockCollision 会回落到最近一格,这里会误写 Ribbon)
        collisionDetection={pointerWithin}
        onDragStart={(event) => {
          const el = gridRef.current
          const z = el && el.offsetWidth > 0 ? el.getBoundingClientRect().width / el.offsetWidth : 1
          setOverlayZoom(Math.abs(z - 1) < 0.005 ? 1 : z)
          setDrag(String(event.active.id))
          setOpenFolder(null)
        }}
        onDragOver={(event) => setOver(event.over ? String(event.over.id) : null)}
        onDragCancel={() => { setDrag(null); setOver(null) }}
        onDragEnd={dragEnd}
      >
        <SortableContext items={shown.map((x) => x.id)} strategy={rectSortingStrategy}>
          <div ref={gridRef} className="home-spaces-grid" data-testid="home-spaces-grid">
            {shown.map((tile) => (
              <SortableTile
                key={tile.id}
                tile={tile}
                over={over === tile.id}
                open={openFolder?.id === tile.id}
                current={tile.kind === 'space' && tile.space.id === active}
                disabled={!sorting}
                onOpen={showFolder}
                onLaunch={launchSpace}
                spacePlace={{ kind: 'home-spaces' }}
              />
            ))}
            {!shown.length && <div className="home-spaces-empty">{t('home.spaces.noMatch')}</div>}
          </div>
        </SortableContext>
        <DragOverlay dropAnimation={null} style={overlayZoom !== 1 ? { zoom: 1 / overlayZoom } : undefined}>
          {activeTile && (
            <div className={`hp-tile hp-drag-overlay${activeTile.kind === 'folder' ? ' hp-folder' : ''}`}>
              <TileVisual tile={activeTile} />
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {overflow && (
        <button type="button" className="home-spaces-more" aria-expanded={pref.expanded} onClick={() => writeHomeSpacesPref(account, { expanded: !pref.expanded })}>
          {pref.expanded ? t('home.spaces.collapse') : t('home.spaces.expand', { n: list.length })}
        </button>
      )}
      {openFolder && folder?.kind === 'folder' && (
        <div ref={popRef} className="home-spaces-pop" role="dialog" aria-label={folder.folder.name} style={{ top: openFolder.y }}>
          <header>{folder.folder.name}<small>{folder.members.length}</small></header>
          {folder.members.length === 0
            ? <p>{t('home.spaces.folderEmpty')}</p>
            : (
              <div className="home-spaces-pop-grid">
                {folder.members.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    className="hp-tile"
                    data-id={`space:${member.id}`}
                    aria-label={label(member.name)}
                    title={label(member.name)}
                    onClick={() => { setOpenFolder(null); launchSpace(member.id) }}
                    onContextMenu={(event) => objectContextMenuHandler(() => ({
                      refs: [spaceRef(member.id)],
                      place: { kind: 'home-folder', container: folder.id },
                      placeSections: () => (IS_VIEW_WINDOW ? [] : [{ items: [moveOutItem(`space:${member.id}`, () => setOpenFolder(null))] }]),
                    }))(event)}
                  >
                    <TileVisual tile={asTile(member)} />
                  </button>
                ))}
              </div>
            )}
        </div>
      )}
    </section>
  )
}
