/** 聊天里的多维表卡(core-database-views 的 `table` 组件):表名和条件 → 视图页签 + 三个去处 → 卡身 → 行数、合计、打开原表。
 *  卡是活的:内容每次都从表里读;切视图只记在这张卡上,不写表。固定在卡片区 / 仪表盘 / 主页的那份由所在处画卡头,这里不画页签。
 *  读不到分三种说:回收站里真有这张表才说「不在了」;换了智库、没同步到、一时没读出来,一律说现在读不到。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CalendarDays, ChartColumn, ClipboardList, Columns3, Ellipsis, Images, List, Table2 } from 'lucide-react'
import { OverlayAt, UI_MODE } from '@lcl/engine'
import { componentKey } from '@amadeus-shared/componentRef'
import { dbId, selectorForView, viewsOf, type CellValue, type DbFile, type DbView } from '@amadeus-shared/db/schema'
import { registerMessages, translate, useI18n } from '../../../i18n'
import { panelToast } from '../../../components/PanelNotice'
import { ContextMenu, type CtxItem, type CtxMenu } from '../../../components/RightPanel'
import { PlaceButtons, usePlaces, type PlaceKind } from '../../../components/WidgetHost'
import { openDbAt } from '../../../amadeusNav'
import { act } from '../../../activity/log'
import { amadeus } from '../../api'
import { useVisualTheme } from '../../../stores/themeStore'
import { fileReferenceKey } from '../../store/fileIdentity'
import { dbBusy, pinnedWritesSupported, useDbStore, writePinnedDb } from '../../store/dbStore'
import { usePageStore } from '../../store/pageStore'
import type { WidgetMountContext } from '../../plugins/types'
import { DatabaseEmbed, kindOfIn } from './DatabaseEmbed'
import { totalColumn, useWasText, type DbCompactSpec } from './DbCompact'
import { DRAFT_VIEW_ID } from './draftViews'
import { newRowCells } from './propertyTypes'
import { cardViews, conditionsText, DB_CARD_PLUGIN, DB_CARD_WIDGET, draftOf, draftViewOf, planTabs, sameView, staleCondition, suggestName, type DbCardParams } from './dbCardParams'
import './dbCard.css'

registerMessages({
  'dbcard.query': { zh: '这次查的', en: 'This query' },
  'dbcard.live': { zh: '实时', en: 'Live' },
  'dbcard.moreViews': { zh: '还有 {n} 个视图', en: '{n} more views' },
  'dbcard.more': { zh: '更多', en: 'More' },
  'dbcard.columnGone': { zh: '条件里用到的一列不在了，这次的条件用不了', en: "A column used by this query is gone, so its filters can't be applied" },
  'dbcard.conditionStale': { zh: '「{name}」换了类型，这次的条件用不了', en: "{name} changed type, so this query's filters can't be applied" },
  'dbcard.viewGone': { zh: '这个视图不在了', en: 'This view is gone' },
  'dbcard.gone': { zh: '「{name}」不在了，可以从回收站恢复', en: '{name} is gone. You can restore it from the trash' },
  'dbcard.unread': { zh: '现在读不到「{name}」', en: "Can't read {name} right now" },
  'dbcard.unreadHint': { zh: '可能改了名、挪了位置，或者还没同步过来', en: 'It may have been renamed or moved, or not synced yet' },
  'dbcard.otherVault': { zh: '「{name}」在另一个智库里，切过去就能看', en: '{name} is in another vault. Switch to it to see this' },
  'dbcard.corrupt': { zh: '「{name}」的内容读不出来', en: "{name} can't be read: its content isn't valid" },
  'dbcard.retry': { zh: '再读一次', en: 'Try again' },
  'dbcard.nameTitle': { zh: '给这个视图起个名字', en: 'Name this view' },
  'dbcard.nameDash': { zh: '会在「{name}」里多一个视图，再放到仪表盘「{board}」。', en: 'Adds a view to {name}, then puts it on the {board} dashboard.' },
  'dbcard.nameRail': { zh: '会在「{name}」里多一个视图，再放进卡片区。', en: 'Adds a view to {name}, then adds it to cards.' },
  'dbcard.nameHome': { zh: '会在「{name}」里多一个视图，再放到主页。', en: 'Adds a view to {name}, then puts it on Home.' },
  'dbcard.cancel': { zh: '取消', en: 'Cancel' },
  'dbcard.save': { zh: '存好并放上去', en: 'Save and place' },
  'dbcard.saving': { zh: '正在存…', en: 'Saving…' },
  'dbcard.saveFailed': { zh: '视图没存进表，也没有放上去，请再试一次', en: "The view wasn't saved and nothing was placed. Try again" },
})

const base = (p: string): string => (p.split('/').pop() || p).replace(/\.db$/i, '')
const VIEW_ICON: Record<string, typeof Table2> = { chart: ChartColumn, calendar: CalendarDays, kanban: Columns3, list: List, gallery: Images, form: ClipboardList }
const viewIcon = (type: string, size = 13): ReactNode => { const I = VIEW_ICON[type] ?? Table2; return <I size={size} /> }

type Source =
  | { status: 'loading' }
  | { status: 'ok'; path: string; ref: string; db: DbFile }
  | { status: 'gone' }
  | { status: 'unread' | 'otherVault' | 'corrupt'; retry: () => void }

/** 参数里的表 → 现在读到的样子。读到的路径要和参数一致(按文件名找到的同名表不算);带了表编号的,挪了位置也找得到,编号对不上不认。 */
function useCardSource(p: DbCardParams): Source {
  const onlineVault = usePageStore((s) => s.onlineVault)
  const root = usePageStore((s) => s.vaultRoot)
  const listed = usePageStore((s) => s.files.includes(p.db))
  const [moved, setMoved] = useState<string | null>(null)
  const [trashed, setTrashed] = useState<boolean | null>(null)
  const [again, setAgain] = useState(0)
  const path = moved ?? p.db
  const entry = useDbStore((s) => s.entries[fileReferenceKey(path, path)])
  const gen = useDbStore((s) => s.gen)
  const here = (onlineVault?.vaultId ?? undefined) === p.vault
  useEffect(() => { setMoved(null); setTrashed(null) }, [root, p.db, p.t])
  useEffect(() => { if (root && here) void useDbStore.getState().load(path, path) }, [path, gen, root, here, listed])
  const mine = entry?.status === 'ok' && entry.path === path && (!p.t || entry.data?.tableId === p.t)
  const lost = !!root && here && !!entry && entry.status !== 'loading' && entry.status !== 'corrupt' && !mine && entry.reason !== 'unknown'
  useEffect(() => {
    if (!lost) { setTrashed(null); return }
    let alive = true
    void (async () => {
      if (p.t && amadeus.findDatabaseByTableId) {
        const hit = await amadeus.findDatabaseByTableId(p.t, p.db).catch(() => null)
        const to = hit?.status === 'found' ? hit.path : null
        if (alive && to && to !== path) { setMoved(to); return }
        // 没找成(读不了、有两份同编号)不等于没有:只有确定库里没有这张表,才去看回收站
        if (hit?.status !== 'none') { if (alive) setTrashed(false); return }
      }
      const list = await amadeus.listTrash?.().catch(() => null)
      if (alive) setTrashed(!!list?.some((x) => x.original === p.db || (x.dir && p.db.startsWith(x.original.replace(/\/?$/, '/')))))
    })()
    return () => { alive = false }
  }, [lost, p.db, p.t, path, gen, listed, again])
  const retry = useCallback(() => { setTrashed(null); setMoved(null); setAgain((n) => n + 1); void useDbStore.getState().reload(p.db, p.db) }, [p.db])
  if (root && !here) return { status: 'otherVault', retry }
  if (!root) return { status: 'unread', retry }
  if (mine && entry.data) return { status: 'ok', path, ref: entry.identity ?? fileReferenceKey(path, path), db: entry.data }
  if (!entry || entry.status === 'loading') return { status: 'loading' }
  if (entry.status === 'corrupt') return { status: 'corrupt', retry }
  if (lost && trashed === null) return { status: 'loading' }
  return lost && trashed ? { status: 'gone' } : { status: 'unread', retry }
}

type Table = Extract<Source, { status: 'ok' }>
/** 往表里加一样东西(一个视图、一行回答)要的三件事。编号由调用方定,重试用同一个,上一次其实写成了也不会多出第二份。 */
interface Addition { has: (d: DbFile) => boolean; add: (d: DbFile) => DbFile; drop: (d: DbFile) => DbFile }
const viewAddition = (view: DbView): Addition => ({
  has: (d) => viewsOf(d).some((v) => v.id === view.id),
  add: (d) => ({ ...d, views: [...viewsOf(d), view] }),
  drop: (d) => (d.views ? { ...d, views: d.views.filter((v) => v.id !== view.id) } : d),
})
/** 答案对着的还是那份问卷吗:视图在、答过的列都在、题型没换。对不上就不写,填的字留在卡里。 */
const sameForm = (d: DbFile, was: DbFile, viewId: string, cells: Record<string, CellValue>): boolean =>
  !d.source && viewsOf(d).some((v) => v.id === viewId && v.type === 'form') &&
  Object.keys(cells).every((id) => { const c = d.columns.find((x) => x.id === id); return !!c && c.type === was.columns.find((x) => x.id === id)?.type })
const rowAddition = (id: string, cells: Record<string, CellValue>): Addition => ({
  has: (d) => d.rows.some((r) => r.id === id),
  add: (d) => ({ ...d, rows: [...d.rows, { id, cells: { ...cells, ...newRowCells(d) } }] }), // 盖章按写的那一刻的行算,压在最后
  drop: (d) => ({ ...d, rows: d.rows.filter((r) => r.id !== id) }),
})
/** 加进表里,确认落了盘才回 true。没成就不留:表里不多东西,也不会过一会儿自己写进去。 */
async function commit(src: Table, what: Addition, fits: (d: DbFile) => boolean = () => true): Promise<boolean> {
  const table = src.db.tableId
  const add = (d: DbFile): DbFile => (what.has(d) ? d : what.add(d))
  if (table && pinnedWritesSupported()) {
    // 只写给编号对得上、还在原处的那张表:普通写口撞上缺文件会重建,撞上换过的文件会把视图加给别的表
    const r = await writePinnedDb(src.path, (d) => (d.tableId === table && fits(d) ? { table, next: add(d) } : null), Date.now() + 8000)
    if (r.status === 'ok') return true
    if (r.status !== 'unknown') return false
    await useDbStore.getState().reloadByPath(src.path)
    return landed(src, what)
  }
  // 按不了编号写的地方(网页、手机、没有编号的表):先看一眼还是不是这张表。没有编号就看列还在不在
  const { gen } = useDbStore.getState()
  const same = (d: DbFile): boolean => d.tableId === table && fits(d) && (!!table || src.db.columns.every((c) => d.columns.some((x) => x.id === c.id)))
  const now = await amadeus.readDatabase(src.path, src.path).catch(() => null)
  if (now?.status !== 'ok' || now.path !== src.path || !same(now.data) || useDbStore.getState().gen !== gen) return false
  useDbStore.getState().mutate(src.ref, (d) => (same(d) ? add(d) : d))
  if (await landed(src, what)) return true
  if (useDbStore.getState().gen === gen) useDbStore.getState().mutate(src.ref, (d) => (what.has(d) ? what.drop(d) : d))
  return false
}
/** 已经在盘上了吗。只看这一张表:别的表有没写完的改动不拦这里。 */
async function landed(src: Table, what: Addition): Promise<boolean> {
  const gen = useDbStore.getState().gen
  await useDbStore.getState().flushAll()
  const s = useDbStore.getState()
  const e = s.entries[src.ref]
  return s.gen === gen && !dbBusy(src.ref) && e?.status === 'ok' && !!e.data && what.has(e.data)
}

/** 这张卡自己记着的:停在哪一格、展开着的问卷、填到一半的字(按视图)。只在内存里。 */
interface CardState { tab?: string; open?: string[]; typed?: Record<string, Record<string, CellValue> | undefined> }

export function DbCard({ params, surface, state, onGone }: {
  params: DbCardParams
  surface: WidgetMountContext['surface']
  state: WidgetMountContext['state']
  onGone: () => void
}) {
  const { t, locale } = useI18n()
  const mode = useVisualTheme((s) => s.mode)
  const src = useCardSource(params)
  const inChat = surface === 'chat' || surface === 'desk'
  const phone = UI_MODE === 'mobile'
  const wasText = useWasText()
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const read = (): void => setWidth(el.clientWidth)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const narrow = phone || (width > 0 && width < 340)

  const db = src.status === 'ok' ? src.db : null
  const draft = useMemo(() => (params.view ? null : draftViewOf(draftOf(params), t('dbcard.query'))), [params, locale]) // eslint-disable-line react-hooks/exhaustive-deps
  const views = useMemo(() => (db ? cardViews(viewsOf(db)) : []), [db])
  const same = draft ? sameView(draft, views) : undefined
  const tabs = draft && !same ? [draft, ...views] : views
  const home = params.view ?? same?.id ?? DRAFT_VIEW_ID
  const saved = (): CardState => (state.get() as CardState | undefined) ?? {}
  const keep = (patch: CardState): void => state.set({ ...saved(), ...patch })
  const [picked, setPicked] = useState<string | null>(() => saved().tab ?? null)
  const pick = (id: string): void => { setPicked(id); keep({ tab: id }) }
  const [opened, setOpened] = useState<string[]>(() => saved().open ?? [])
  const active = tabs.find((v) => v.id === picked) ?? tabs.find((v) => v.id === home)
  const kindOf = useMemo(() => kindOfIn(db?.columns ?? []), [db?.columns])
  const stale = db && active ? staleCondition(active, db, kindOf) : null

  useEffect(() => { if (src.status === 'gone' && !inChat) onGone() }, [src.status, inChat]) // eslint-disable-line react-hooks/exhaustive-deps

  // 三个去处放的是当前这一格。存好的视图直接放;「这次查的」先起名存进表,落了盘再放,带条件的那份参数绝不固定出去。
  const pinKey = (viewId: string): string | null => {
    if (src.status !== 'ok') return null
    const v = viewsOf(src.db).find((x) => x.id === viewId)
    const own = v ? totalColumn(src.db, v, undefined, kindOf) : null
    return componentKey(DB_CARD_PLUGIN, DB_CARD_WIDGET, {
      v: 1, db: src.path, view: viewId, ...(params.vault ? { vault: params.vault } : {}), ...(src.db.tableId ? { t: src.db.tableId } : {}),
      ...(params.sum && own?.id !== params.sum ? { sum: params.sum } : {}),
    })
  }
  const [naming, setNaming] = useState<{ kind: PlaceKind; at: { x: number; y: number; top: number }; id: string; done: (key: string | null) => void } | null>(null)
  const unsaved = active?.id === DRAFT_VIEW_ID
  const places = usePlaces(active && !unsaved ? pinKey(active.id) : null, {
    disabled: src.status !== 'ok' || !active || !!stale,
    before: async (kind, el) => {
      if (src.status !== 'ok' || !active) return null
      if (!unsaved) {
        if (await landed(src, viewAddition(active))) return pinKey(active.id)
        panelToast(t('dbcard.saveFailed'), true)
        return null
      }
      const r = el?.getBoundingClientRect()
      return new Promise((done) => setNaming({ kind, at: { x: r?.right ?? 0, y: (r?.bottom ?? 0) + 4, top: (r?.top ?? 0) - 4 }, id: dbId(), done }))
    },
  })
  const closeNaming = (key: string | null): void => { naming?.done(key); setNaming(null) }
  // 起名时表读不到了、条件用不了了、换了智库,或者这张卡没了:当作取消,不留一个等不到结果的动作
  const usable = src.status === 'ok' && !stale
  useEffect(() => { if (!usable) closeNaming(null) }, [usable]) // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = useRef(naming)
  waiting.current = naming
  useEffect(() => () => waiting.current?.done(null), [])
  const saveAs = async (name: string): Promise<boolean> => {
    if (src.status !== 'ok' || !naming || stale) return false
    const view = draftViewOf(draftOf(params), name, naming.id)
    // 键按参数算,不等下一次渲染读到新视图:合计列已经写在这份视图里,不用再带 sum。先算好:路径太长拼不出引用时,别往表里留视图
    const key = componentKey(DB_CARD_PLUGIN, DB_CARD_WIDGET, { v: 1, db: src.path, view: view.id, ...(params.vault ? { vault: params.vault } : {}), ...(src.db.tableId ? { t: src.db.tableId } : {}) })
    if (!key || !(await commit(src, viewAddition(view)))) return false
    if (waiting.current?.id !== naming.id) return true
    pick(view.id)
    closeNaming(key)
    return true
  }

  const name = db?.name?.trim() || base(params.db)
  const cond = db && active && !stale && active.type !== 'form' ? conditionsText(active, db, kindOf) : ''
  const open = (rowId?: string): void => {
    if (src.status !== 'ok') return
    if (!active || unsaved) openDbAt(src.path, { ...(active && !stale ? { draft: draftOf(params) } : {}), row: rowId, table: src.db.tableId })
    else openDbAt(src.path, { view: selectorForView(viewsOf(src.db), active), row: rowId, table: src.db.tableId })
  }
  const viewId = active?.id ?? ''
  // 一份回答一个行编号,写成了才换新的:没写成再交一次,不会多出一行
  const answerId = useRef('')
  const submit = async (cells: Record<string, CellValue>): Promise<boolean> => {
    if (src.status !== 'ok') return false
    answerId.current ||= dbId()
    if (!(await commit(src, rowAddition(answerId.current, cells), (d) => sameForm(d, src.db, viewId, cells)))) {
      void useDbStore.getState().reloadByPath(src.path) // 表在别处改过了:换成现在的题目再填
      return false
    }
    answerId.current = ''
    act('row.new', { db: src.ref })
    return true
  }
  const isForm = active?.type === 'form'
  const spec: DbCompactSpec = {
    viewId, narrow, sumCol: params.sum, was: active?.id === home ? params.was : undefined, onOpen: open,
    form: {
      expands: (inChat || surface === 'cards') && !db?.source, // 行是笔记的表:交一份 = 建一篇笔记,去原表里填
      onSubmit: submit, open: opened.includes(viewId),
      onToggle: (on) => { const next = on ? [...opened, viewId] : opened.filter((x) => x !== viewId); setOpened(next); keep({ open: next }) },
      memo: { get: () => saved().typed?.[viewId], set: (v) => keep({ typed: { ...saved().typed, [viewId]: v } }) },
      // 卡片区里没有页签,切过去就回不来;「这次查的」带着条件,刚交的一行可能不在里面
      onGoTable: () => { const to = inChat && tabs.find((v) => v.type === 'table' && v.id !== DRAFT_VIEW_ID); if (to) pick(to.id) },
    },
  }
  const note = params.was ? <small>{wasText(params.was, db?.columns.find((c) => c.id === params.sum))}</small> : null
  const message = (text: string, retry?: () => void, hint?: string): ReactNode => (
    <div className="dbc-face"><div className="dbc-mid" role="status"><span>{text}{hint && <small>{hint}</small>}{note}{retry && <button type="button" className="dbc-link" onClick={retry}>{t('dbcard.retry')}</button>}</span></div></div>
  )
  const foot = <div className="dbc-foot"><span className="dbc-sum" /><button type="button" className="dbc-link" data-act="dbcard-open" onClick={() => open()}>{t('dbcard.open')}</button></div>

  // 题目的弹层挂到 body:聊天里每条消息有 content-visibility,框里 fixed 的东西会按消息定位、被消息裁掉。
  // data-follow-hold:焦点在卡里(页签、题目、"pop" = 挂到 body 的弹层)时,聊天有新内容也不自己滚到底
  const [popHost, setPopHost] = useState<HTMLElement | null>(null)
  const pops = isForm && createPortal(<div ref={setPopHost} className="am-app tangu-lovable" data-mode={mode} data-follow-hold="pop" style={{ display: 'contents' }} />, document.body)

  let body: ReactNode
  if (src.status === 'loading') body = <><div className="dbc-face" aria-busy="true"><div className="dbc-skel">{[62, 48, 55].map((w) => <i key={w} style={{ width: `${w}%` }} />)}</div></div><div className="dbc-foot" /></>
  else if (src.status === 'gone') body = message(t('dbcard.gone', { name }))
  else if (src.status === 'otherVault') body = message(t('dbcard.otherVault', { name }))
  else if (src.status === 'corrupt') body = message(t('dbcard.corrupt', { name }), src.retry)
  else if (src.status !== 'ok') body = message(t('dbcard.unread', { name }), src.retry, t('dbcard.unreadHint'))
  else if (!active) body = <>{message(t('dbcard.viewGone'))}{foot}</>
  else if (stale) body = <>{message(stale.kind === 'column' ? t('dbcard.columnGone') : t('dbcard.conditionStale', { name: stale.name }))}{foot}</>
  // 多维表的标签色、暗色档都挂在笔记那层取色壳下;壳本身不占位
  else body = <div className="am-app tangu-lovable" data-mode={mode} style={{ display: 'contents' }}><DatabaseEmbed target={src.path} pagePath={src.path} readOnly compact={spec} popHost={popHost} {...(draft ? { draftView: draft } : {})} /></div>

  return (
    <div className="dbc" ref={root} data-dbcard={src.status} data-narrow={narrow || undefined} data-phone={phone || undefined} data-pinned={!inChat || undefined} data-follow-hold={isForm || undefined}>
      {inChat ? (
        <div className="dbc-head">
          <Table2 size={14} aria-hidden /><b>{name}</b>{cond && <span className="dbc-cond" title={cond}>{cond}</span>}
          {src.status === 'ok' && <span className="dbc-live"><i />{t('dbcard.live')}</span>}
        </div>
      ) : active && <div className="dbc-head"><span className="dbc-cond" title={active.name}>{active.name}{cond && cond !== active.name ? ` · ${cond}` : ''}</span></div>}
      {inChat && src.status === 'loading' && <div className="dbc-bar" aria-hidden />}
      {inChat && src.status === 'ok' && <CardBar tabs={tabs} active={active?.id ?? ''} onPick={pick} places={phone ? null : places} phone={phone} />}
      {body}
      {pops}
      {naming && src.status === 'ok' && active && (
        <NameView at={naming.at} table={name} kind={naming.kind} initial={suggestName(active, src.db, kindOf, t('dbcard.query'))} onCancel={() => closeNaming(null)} onSave={saveAs} />
      )}
    </div>
  )
}

/** 页签 + 三个去处,永远一行:先在看不见的一份上量宽,再按 planTabs 决定露哪几格、去处要不要收进「⋯」。 */
function CardBar({ tabs, active, onPick, places, phone }: { tabs: DbView[]; active: string; onPick: (id: string) => void; places: ReturnType<typeof usePlaces> | null; phone: boolean }) {
  const { t } = useI18n()
  const row = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ avail: number; widths: number[]; more: number; acts: number } | null>(null)
  const [menu, setMenu] = useState<CtxMenu>(null)
  const label = JSON.stringify([tabs.map((v) => [v.id, v.name, v.type]), places?.acts.map((a) => a.label)])
  useLayoutEffect(() => {
    const el = row.current
    const p = probe.current
    if (!el || !p) return
    const read = (): void => {
      const w = [...p.querySelectorAll<HTMLElement>('[data-probe="tab"]')].map((n) => n.offsetWidth)
      setSize({ avail: el.clientWidth, widths: w, more: p.querySelector<HTMLElement>('[data-probe="more"]')?.offsetWidth ?? 0, acts: p.querySelector<HTMLElement>('.wgt-acts')?.offsetWidth ?? 0 })
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el); ro.observe(p)
    return () => ro.disconnect()
  }, [label])
  const lone = tabs.length <= 1
  const at = Math.max(0, tabs.findIndex((v) => v.id === active))
  const fits = size && size.widths.length === tabs.length && size.avail > 0
  const plan = fits ? planTabs({ ...size, widths: lone ? [] : size.widths, active: at })
    : { shown: tabs.map((_, i) => i).slice(0, 4), hidden: tabs.map((_, i) => i).slice(4), more: tabs.length > 4, actsInline: true }
  if (lone && !places) return null
  const openMore = (el: HTMLElement): void => {
    const r = el.getBoundingClientRect()
    const items: CtxItem[] = plan.hidden.map((i) => ({ id: tabs[i].id, label: tabs[i].name, icon: viewIcon(tabs[i].type, 14), run: () => onPick(tabs[i].id) }))
    if (places && !plan.actsInline) places.acts.forEach((a, i) => items.push({ id: a.kind, label: a.label, icon: a.icon, checked: a.on, disabled: a.disabled, separatorBefore: i === 0 && items.length > 0, run: () => a.run(el) }))
    setMenu({ x: r.left, y: r.bottom + 4, anchorTop: r.top, items })
  }
  const tab = (v: DbView, probing = false): ReactNode => (
    <button key={v.id} type="button" className="dbc-tab" {...(probing ? { 'data-probe': 'tab', tabIndex: -1 } : { role: 'tab', 'aria-selected': v.id === active, title: v.name, onClick: () => onPick(v.id) })}>
      {viewIcon(v.type)}<span>{v.name}</span>
    </button>
  )
  return (
    <div className="dbc-bar plugin-tool-card" ref={row} data-phone={phone || undefined}>
      <div className="dbc-probe" ref={probe} aria-hidden inert>
        {!lone && tabs.map((v) => tab(v, true))}<button type="button" className="dbc-tab dbc-more" data-probe="more" tabIndex={-1}><Ellipsis size={14} /></button>
        {places && <span className="wgt-meta"><PlaceButtons acts={places.acts} /></span>}
      </div>
      {!lone && <div className="dbc-tabs" role="tablist">{plan.shown.map((i) => tab(tabs[i]))}</div>}
      {plan.more && (
        <button type="button" className="dbc-tab dbc-more" data-open={menu ? '' : undefined} aria-haspopup="menu" aria-label={plan.hidden.length ? t('dbcard.moreViews', { n: plan.hidden.length }) : t('dbcard.more')} title={plan.hidden.length ? t('dbcard.moreViews', { n: plan.hidden.length }) : t('dbcard.more')}
          onClick={(e) => openMore(e.currentTarget)}><Ellipsis size={14} /></button>
      )}
      {places && plan.actsInline && <span className="wgt-meta"><PlaceButtons acts={places.acts} /></span>}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

function NameView({ at, table, kind, initial, onCancel, onSave }: { at: { x: number; y: number; top: number }; table: string; kind: PlaceKind; initial: string; onCancel: () => void; onSave: (name: string) => Promise<boolean> }) {
  const { t } = useI18n()
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const setBox = useCallback((el: HTMLDivElement | null) => { box.current = el }, []) // OverlayAt 只收函数式 ref
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select() }, [])
  const cancel = useRef(onCancel)
  cancel.current = busy ? () => {} : onCancel
  useEffect(() => {
    const out = (e: PointerEvent): void => { if (!box.current?.contains(e.target as Node)) cancel.current() }
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); cancel.current() } }
    window.addEventListener('pointerdown', out, true)
    window.addEventListener('keydown', esc, true)
    return () => { window.removeEventListener('pointerdown', out, true); window.removeEventListener('keydown', esc, true) }
  }, [])
  const save = async (): Promise<void> => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    const ok = await onSave(n).catch((e: unknown) => { console.error('[database] saving the view failed', e); return false })
    if (!ok) { setBusy(false); panelToast(t('dbcard.saveFailed'), true) }
  }
  const text = kind === 'dash' ? t('dbcard.nameDash', { name: table, board: translate('amadeus.default.todayBoard') }) : t(kind === 'rail' ? 'dbcard.nameRail' : 'dbcard.nameHome', { name: table })
  // 挂到 body：聊天里每条消息有 content-visibility，框里 fixed 的东西会按消息定位、被消息裁掉
  return createPortal(
    <OverlayAt x={at.x} y={at.y} anchorTop={at.top} alignEnd innerRef={setBox} className="ui-popover dbc-name" role="dialog" aria-label={t('dbcard.nameTitle')}>
      <b>{t('dbcard.nameTitle')}</b>
      <input ref={input} value={name} disabled={busy} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save() }} aria-label={t('dbcard.nameTitle')} />
      <p>{text}</p>
      <div className="dbc-name-acts">
        <button type="button" className="btn ghost sm" disabled={busy} onClick={onCancel}>{t('dbcard.cancel')}</button>
        <button type="button" className="btn primary sm" disabled={busy || !name.trim()} onClick={() => void save()}>{t(busy ? 'dbcard.saving' : 'dbcard.save')}</button>
      </div>
    </OverlayAt>,
    document.body,
  )
}
