/**
 * 白板卡(Tangu 白板工具,方案 B;契约 tangu-agent/src/contracts/board.ts):一条消息里每块被 board_edit / board_create
 * 写成功的白板出一张宿主原生卡,挂在对这块板的**最后一次**成功写之后(同 WebCards:工具行照旧留着,卡排在那段工具末尾)。
 *  - 改动数 = 这条消息里对这块板每次成功写的结果首行(formatBoardHead → parseBoardHead)相加;只有 board_create = 「新白板」。
 *  - 缩略图 = 这一轮写完时白板的样子(白板还在那个 revision 就画现在那份,否则用本次会话记下的那份场景:turnScenes);
 *    都没有(重开应用后、只有 board_create)才画白板现在的样子,并在图上标「现在的样子」。进视口才加载 Xuan,拿不到画图标。
 *    图按框宽 × devicePixelRatio 出(2x 屏不发虚),框按图的宽高比定高(上下限内),超出的部分铺图的底色,不留灰边。
 *  - 「撤销这次修改」只在本机有这次 run 对这块板的日志时出(amadeus/boardAgent/journal;卡按结果首行里的 revision 认 run)。
 * ponytail: 没有分段的旧历史 / 语音整条朗读不出卡(同网页卡)。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { PenTool } from 'lucide-react'
import type { ToolEvent } from '../../types'
import { isInflightTool } from '../../tangu/inflightTool'
import { parseBoardHead } from '../../../../../tangu-agent/src/contracts/board'
import { WebCard, type WebCardAction } from '../../components/WebCard'
import { registerMessages, useI18n } from '../../i18n'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
// The card's one host dependency (check:tanguboundary): board scene, thumbnail, undo journal, theme.
import { findBoardJournal, journalVersion, renderBoardThumb, subscribeJournal, undoAgentRun, useBoardTheme, useCardScene, type BoardThumb, type CardSceneState, type UndoOutcome, type UndoResult } from '../../amadeus/boardAgent/cardHost'
import '../../components/PluginToolCard.css'
import './BoardCards.css'

registerMessages({
  'boardcard.title': { zh: '白板', en: 'Whiteboard' },
  'boardcard.changes': { zh: '{n} 处修改', en: '{n} changes' },
  'boardcard.oneChange': { zh: '1 处修改', en: '1 change' },
  'boardcard.new': { zh: '新白板', en: 'New board' },
  'boardcard.open': { zh: '打开', en: 'Open' },
  'boardcard.undo': { zh: '撤销这次修改', en: 'Undo this change' },
  'boardcard.undoing': { zh: '正在撤销…', en: 'Undoing…' },
  'boardcard.undone': { zh: '已撤销', en: 'Undone' },
  'boardcard.undone.summary': { zh: '已撤销：{parts}', en: 'Undone: {parts}' },
  'boardcard.undone.restored': { zh: '还原了 {n} 处', en: 'restored {n}' },
  'boardcard.undone.removed': { zh: '移除了 {n} 个新加的', en: 'removed {n} added' },
  'boardcard.undone.skipped': { zh: '{n} 处你之后改过，保留未动', en: 'kept {n} you changed since' },
  'boardcard.undone.sep': { zh: '，', en: ', ' },
  'boardcard.undone.none': { zh: '没有可撤销的：这些改动你之后都改过了', en: 'Nothing to undo: you changed all of it since' },
  'boardcard.undoFailed': { zh: '没能撤销，稍后再试', en: 'Could not undo. Try again later' },
  'boardcard.gone': { zh: '白板不在了', en: 'Board is gone' },
  'boardcard.now': { zh: '现在的样子', en: 'As it is now' },
  'boardcard.now.title': { zh: '这一轮写完时的样子没有留下，这是白板现在的样子', en: 'The board as this turn left it was not kept; this is the board now' },
})

export interface BoardCardSpec {
  path: string
  /** Summed over this message's successful writes to this board. */
  added: number
  updated: number
  deleted: number
  created: boolean
  edited: boolean
  /** Revisions this message's board_edit calls wrote: the journal lookup key (UI messages carry no run id). */
  revisions: string[]
  /** Revision the message's last write to this board left (board_create included): the scene the thumbnail shows. */
  lastRevision?: string
}

const BOARD_WRITES = new Set(['board_edit', 'board_create'])
const succeeded = (ev: ToolEvent): boolean => ev.done && !ev.isError && !ev.parked && !isInflightTool(ev) && !/^Error[:\s]/i.test(ev.result || '')
const argPath = (ev: ToolEvent): string | null => {
  try {
    const v = JSON.parse(ev.arguments || '{}') as { path?: unknown }
    return typeof v?.path === 'string' && isDrawingPath(v.path) ? v.path : null
  } catch {
    return null
  }
}

/** Which tool call in a message is followed by which board card (call id → card): one per board, after its last successful write.
 *  The board is the engine-resolved path from the result head (the model may spell the argument differently across calls). */
export function planBoardCards(events: ToolEvent[] | undefined): Map<string, BoardCardSpec> {
  const byPath = new Map<string, { last: string; spec: BoardCardSpec }>()
  for (const ev of events ?? []) {
    if (!BOARD_WRITES.has(ev.name) || !succeeded(ev)) continue
    const head = parseBoardHead(ev.result)
    // board_edit without a head line did not write (stale / invalid answers are plain text for the model)
    if (!head && ev.name === 'board_edit') continue
    const path = head?.path ?? argPath(ev)
    if (!path) continue
    const cur = byPath.get(path) ?? { last: ev.id, spec: { path, added: 0, updated: 0, deleted: 0, created: false, edited: false, revisions: [] } }
    cur.last = ev.id
    if (head) cur.spec.lastRevision = head.revision
    if (ev.name === 'board_create') cur.spec.created = true
    else if (head) {
      cur.spec.edited = true
      cur.spec.added += head.added
      cur.spec.updated += head.updated
      cur.spec.deleted += head.deleted
      if (!cur.spec.revisions.includes(head.revision)) cur.spec.revisions.push(head.revision)
    }
    byPath.set(path, cur)
  }
  return new Map([...byPath.values()].map(({ last, spec }) => [last, spec]))
}

export const boardName = (path: string): string => (path.split('/').pop() || path).replace(/\.excalidraw(\.md)?$/i, '')

/** The card's title line, e.g. `周会白板 · 4 处修改` / `Weekly board · 4 changes`; board_create only → `… · 新白板`. */
export function boardCardTitle(spec: BoardCardSpec, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const n = spec.added + spec.updated + spec.deleted
  const what = !spec.edited && spec.created ? t('boardcard.new') : n === 1 ? t('boardcard.oneChange') : t('boardcard.changes', { n })
  return `${boardName(spec.path)} · ${what}`
}

export function undoNote(o: UndoOutcome, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const parts = [
    o.restored ? t('boardcard.undone.restored', { n: o.restored }) : '',
    o.tombstoned ? t('boardcard.undone.removed', { n: o.tombstoned }) : '',
    o.skipped ? t('boardcard.undone.skipped', { n: o.skipped }) : '',
  ].filter(Boolean)
  return o.restored || o.tombstoned ? t('boardcard.undone.summary', { parts: parts.join(t('boardcard.undone.sep')) }) : t('boardcard.undone.none')
}

function useVisible(): [RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || visible) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const io = new IntersectionObserver((list) => { if (list.some((e) => e.isIntersecting)) setVisible(true) }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [visible])
  return [ref, visible]
}

/** Longest side (device px) to render the thumbnail at: the thumbnail box's width × devicePixelRatio, in steps of 160 so
 *  a resize only redraws when it matters. */
export function thumbMaxSize(boxWidth: number, dpr: number): number {
  const px = Math.max(160, boxWidth) * Math.min(3, Math.max(1, dpr || 1))
  return Math.min(2400, Math.ceil(px / 160) * 160)
}

function useThumbMaxSize(ref: RefObject<HTMLDivElement | null>, visible: boolean): number {
  const [size, setSize] = useState(0)
  useEffect(() => {
    const box = ref.current?.querySelector('.wc-thumb')
    if (!visible || !box) return
    const measure = (): void => setSize(thumbMaxSize(box.getBoundingClientRect().width, window.devicePixelRatio))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [ref, visible])
  return size
}

function useBoardThumb(path: string, revision: string | undefined, visible: boolean, maxSize: number): { thumb: BoardThumb | null; state: CardSceneState; gone: boolean } {
  const { scene, state, gone } = useCardScene(path, revision, visible)
  const theme = useBoardTheme()
  // The picture and the state it was drawn for travel together: the "As it is now" badge never sits on an older picture.
  const [thumb, setThumb] = useState<(BoardThumb & { state: CardSceneState }) | null>(null)
  const drawn = useRef(false)
  useEffect(() => {
    if (!visible || !scene || !maxSize) return
    let live = true
    // The board may be open and being drawn on: redraw at most every ~1.2 s.
    const timer = setTimeout(() => {
      void renderBoardThumb(scene, theme, maxSize).then((u) => { if (live) { drawn.current = true; setThumb(u && { ...u, state }) } }, () => {})
    }, drawn.current ? 1200 : 0)
    return () => { live = false; clearTimeout(timer) }
  }, [visible, scene, state, theme, maxSize])
  return { thumb, state: thumb?.state ?? state, gone }
}

export function BoardCard({ spec }: { spec: BoardCardSpec }) {
  const { t } = useI18n()
  const [ref, visible] = useVisible()
  const thumb = useBoardThumb(spec.path, spec.lastRevision, visible, useThumbMaxSize(ref, visible))
  const jv = useSyncExternalStore(subscribeJournal, journalVersion, journalVersion)
  const revKey = spec.revisions.join(',')
  const journal = useMemo(() => findBoardJournal(spec.path, spec.revisions), [jv, spec.path, revKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<UndoResult | null>(null)
  const outcome = result?.ok ? result.outcome : journal?.undone
  const undo = (): void => {
    if (!journal || busy) return
    setBusy(true)
    void undoAgentRun(journal.runId, journal.path)
      .then(setResult, (e: unknown) => setResult({ ok: false, reason: 'error', error: String(e) }))
      .finally(() => setBusy(false))
  }
  const open = (): void => { void import('../../amadeusNav').then((m) => m.openDrawing(spec.path)) }
  const actions: WebCardAction[] = thumb.gone ? [] : [{ key: 'open', label: t('boardcard.open'), onClick: open }]
  const trailing: WebCardAction[] = journal && !outcome && !thumb.gone
    ? [{ key: 'undo', label: busy ? t('boardcard.undoing') : t('boardcard.undo'), onClick: undo, disabled: busy }]
    : []
  const note = outcome ? undoNote(outcome, t)
    : result && !result.ok ? (result.reason === 'missing' ? t('boardcard.gone') : t('boardcard.undoFailed'))
    : undefined
  return (
    <div ref={ref} className="sketch-card plugin-tool-card web-card-host board-card-host" data-board-card={spec.path}>
      <div className="sketch-card-head">
        <span className="sketch-card-title">{t('boardcard.title')}</span>
      </div>
      <div className="plugin-tool-card-body inline">
        <WebCard
          name={boardCardTitle(spec, t)}
          status={thumb.gone ? { label: t('boardcard.gone'), tone: 'muted' } : outcome ? { label: t('boardcard.undone'), tone: 'muted' } : undefined}
          address={{ text: spec.path, icon: 'file', struck: thumb.gone }}
          note={note}
          placeholder={thumb.thumb ? (
            <>
              <img
                className="board-card-thumb"
                src={thumb.thumb.url}
                alt=""
                draggable={false}
                data-thumb-state={thumb.state}
                style={{ aspectRatio: `${thumb.thumb.width} / ${thumb.thumb.height}`, backgroundColor: thumb.thumb.paper }}
              />
              {thumb.state === 'now' && !thumb.gone && <span className="board-card-now" title={t('boardcard.now.title')}>{t('boardcard.now')}</span>}
            </>
          ) : <PenTool size={22} strokeWidth={1.6} />}
          actions={actions}
          trailing={trailing}
        />
      </div>
    </div>
  )
}
