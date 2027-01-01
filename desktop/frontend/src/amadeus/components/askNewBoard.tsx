import { isImeKeyEvent } from '@lcl/engine/ime'
import { registerMessages, translate, useI18n } from '../../i18n'
/** 新建白板笔记本:名字和形态(无限画布 / 笔记本)在一个弹窗里问掉,纸张只归笔记本。Host 挂在 AmadeusOverlays(三端共用)。 */
import { useRef, useState, type KeyboardEvent } from 'react'
import { create } from 'zustand'
import { PAPERS, PAPER_IDS, PAPER_KINDS, type Paper, type PaperId, type PaperKind } from '@amadeus-shared/excalidraw/board'
import type { PagePaper } from '../store/notebookStore'
import '../notebook/paperNames'
import { useMobileBackClose } from '../lib/mobileBack'
import { DialogFrame } from './DialogFrame'

registerMessages({
  'boardDialog.name': { zh: '名字', en: 'Name' },
  'boardDialog.kind': { zh: '形态', en: 'Type' },
  'boardDialog.canvas': { zh: '无限画布', en: 'Infinite canvas' },
  'boardDialog.canvasHint': { zh: '一整块，往哪边都能画', en: 'One open space, draw in any direction' },
  'boardDialog.notebook': { zh: '笔记本', en: 'Notebook' },
  'boardDialog.notebookHint': { zh: '一页一页，写满就翻页', en: 'Page by page, turn when it is full' },
  'boardDialog.paper': { zh: '纸', en: 'Paper' },
  'boardDialog.size': { zh: '大小', en: 'Size' },
  'boardDialog.screen': { zh: '跟屏幕', en: 'This screen' },
  'boardDialog.screenHint': { zh: '一页和现在这块屏幕一样大，不用放大就能写。换到别的设备上字会显得大些或小些。', en: 'One page is as large as this screen, so you can write without zooming in. On another device the writing will look larger or smaller.' },
  'boardDialog.orientation': { zh: '方向', en: 'Orientation' },
  'boardDialog.portrait': { zh: '纵向', en: 'Portrait' },
  'boardDialog.landscape': { zh: '横向', en: 'Landscape' },
  'boardDialog.create': { zh: '创建', en: 'Create' },
  'boardDialog.cancel': { zh: '取消', en: 'Cancel' },
})

export type BoardKind = 'canvas' | 'notebook'
export type NewBoard = { kind: 'canvas'; name: string } | { kind: 'notebook'; name: string; paper: PagePaper }

interface Req { id: number; title: string; kind: BoardKind; resolve: (v: NewBoard | null) => void }

const useStore = create<{ req: Req | null }>(() => ({ req: null }))

let reqId = 0

/** 上次建的是哪种,只存这台设备。 */
const KIND_KEY = 'forsion_new_board_kind'
export function lastBoardKind(): BoardKind {
  try { return localStorage.getItem(KIND_KEY) === 'notebook' ? 'notebook' : 'canvas' } catch { return 'canvas' }
}

/** kind = 这一次的预选(命令面板的「新建笔记本」);点了创建才记成「上次的选择」。 */
export function askNewBoard(title: string, kind: BoardKind = lastBoardKind()): Promise<NewBoard | null> {
  return new Promise((resolve) => {
    useStore.getState().req?.resolve(null) // 单例,与 askString 同款
    useStore.setState({ req: { id: ++reqId, title, kind, resolve } })
  })
}

export function settleNewBoard(v: NewBoard | null): void {
  const req = useStore.getState().req
  if (!req) return
  if (v) { try { localStorage.setItem(KIND_KEY, v.kind) } catch { /* 存不进去就下次照旧 */ } }
  useStore.setState({ req: null })
  req.resolve(v)
}

export function NewBoardHost(): React.JSX.Element | null {
  const req = useStore((s) => s.req)
  useMobileBackClose(!!req, () => settleNewBoard(null)) // Android 返回 = 取消
  if (!req) return null
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <Dialog key={req.id} req={req} settle={(v) => { if (useStore.getState().req === req) settleNewBoard(v) }} />
    </div>
  )
}

export type NotebookSize = PaperId | 'screen'

/** 「跟屏幕」:宽 = 这块屏幕的宽,高按屏幕去掉上下两条界面之后的比例。界限同 Xuan 的自定义纸(200–4000)。 */
export function screenPaper(width: number, height: number): Paper {
  const clamp = (v: number): number => Math.min(4000, Math.max(200, Math.round(v)))
  return `${clamp(width)}x${clamp(Math.max(height - 180, width * 0.6))}`
}

export function notebookPaper(kind: PaperKind, size: NotebookSize, landscape: boolean): PagePaper {
  return { ...PAPERS[kind], ...(size === 'screen' ? { paper: screenPaper(window.innerWidth, window.innerHeight), landscape: false } : { paper: size, landscape }) }
}

/** 没改过的名字跟着形态走;typed = 用户打的字,null = 没改过。 */
export const boardName = (typed: string | null, kind: BoardKind): string =>
  typed ?? translate(kind === 'notebook' ? 'amadeus.default.notebook' : 'amadeus.default.drawing')

/** 写盘用的文件名:去掉斜杠和用户自己敲的后缀。清理后是空的就不能创建。 */
export const boardFileName = (name: string, kind: BoardKind): string =>
  name.trim().replace(/[\\/]/g, '').replace(kind === 'notebook' ? /\.notebook(\.md)?$/i : /\.excalidraw(\.md)?$/i, '').trim()

const DOTS = Array.from({ length: 7 * 12 }, (_, i) => <circle key={i} cx={9 + (i % 12) * 12} cy={6 + Math.floor(i / 12) * 12} r=".8" />)
const ART: Record<BoardKind, React.JSX.Element> = {
  canvas: (
    <>
      <g className="amx-kindpick-dots">{DOTS}</g>
      <rect x="22" y="18" width="34" height="20" rx="5" />
      <rect x="90" y="46" width="38" height="20" rx="5" />
      <path d="M56 28h28q20 0 23 13" />
      <path d="m103 37 4 5 4-5" />
      <path d="M24 62c6-9 9 6 15-2s8 5 15-3" />
    </>
  ),
  notebook: (
    <>
      <rect x="62" y="8" width="48" height="66" rx="4" opacity=".45" />
      <rect x="52" y="8" width="48" height="66" rx="4" opacity=".7" />
      <rect x="42" y="8" width="48" height="66" rx="4" />
      <path className="amx-kindpick-lines" d="M48 22h36M48 31h36M48 40h36M48 49h36M48 58h36" />
      <path d="M50 21c4-5 6 3 10-1s6 3 12-1M50 30c5-5 8 3 13-1" />
    </>
  ),
}
const KINDS = ['canvas', 'notebook'] as const

function KindPick({ kind, onPick }: { kind: BoardKind; onPick: (k: BoardKind) => void }): React.JSX.Element {
  const { t } = useI18n()
  const box = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={box} className="amx-kindpick" role="radiogroup" aria-label={t('boardDialog.kind')}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        const next = kind === 'canvas' ? 'notebook' : 'canvas'
        onPick(next)
        box.current?.querySelector<HTMLElement>(`[data-kind="${next}"]`)?.focus()
      }}
    >
      {KINDS.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={kind === k} tabIndex={kind === k ? 0 : -1} data-kind={k} className="amx-kindpick-one" data-on={kind === k || undefined} onClick={() => onPick(k)}>
          <svg viewBox="0 0 150 84" aria-hidden="true">{ART[k]}</svg>
          <span className="amx-kindpick-name">{t(`boardDialog.${k}`)}</span>
          <span className="amx-kindpick-hint">{t(`boardDialog.${k}Hint`)}</span>
        </button>
      ))}
    </div>
  )
}

function Dialog({ req, settle }: { req: Req; settle: (v: NewBoard | null) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [typed, setTyped] = useState<string | null>(null)
  const [kind, setKind] = useState<BoardKind>(req.kind)
  const [paper, setPaper] = useState<PaperKind>('lined')
  const [size, setSize] = useState<NotebookSize>('A4')
  const [landscape, setLandscape] = useState(false)
  const name = boardName(typed, kind)
  const v = boardFileName(name, kind)
  const submit = (): void => {
    if (!v) return
    settle(kind === 'canvas' ? { kind, name: v } : { kind, name: v, paper: notebookPaper(paper, size, landscape) })
  }
  // 名字框里、或已选中的那一项上按回车 = 创建;没选中的项照常先选中。
  const onEnter = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key !== 'Enter' || e.repeat || isImeKeyEvent(e)) return
    const el = e.target as HTMLElement
    if (el.tagName !== 'INPUT' && !el.closest('[data-on]')) return
    e.preventDefault()
    submit()
  }
  return (
    <DialogFrame title={req.title} onClose={() => settle(null)} footer={
      <div className="dialog-actions">
        <button className="dialog-btn" onClick={() => settle(null)}>{t('boardDialog.cancel')}</button>
        <button className="dialog-btn" data-primary disabled={!v} onClick={submit}>{t('boardDialog.create')}</button>
      </div>
    }>
      <div className="amx-kindpick-form" onKeyDown={onEnter}>
      <input
        className="dialog-input" data-initial-focus aria-label={t('boardDialog.name')} value={name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value)}
      />
      <KindPick kind={kind} onPick={setKind} />
      {kind === 'notebook' && (
        <div className="amx-kindpick-paper">
          <div className="dialog-msg">{t('boardDialog.paper')}</div>
          <div className="amx-paperpick" role="radiogroup" aria-label={t('boardDialog.paper')}>
            {PAPER_KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={paper === k} className="amx-paperpick-one" data-on={paper === k || undefined} onClick={() => setPaper(k)}>
                <span className="amx-paperpick-sheet" data-kind={k} />
                <span>{t(`paperKind.${k}`)}</span>
              </button>
            ))}
          </div>
          <div className="dialog-msg">{t('boardDialog.size')}</div>
          <div className="amx-kindpick-size">
            <div className="amx-bs-row" role="group" aria-label={t('boardDialog.size')}>
              {PAPER_IDS.map((s) => <button key={s} type="button" className="amx-bs-chip" aria-pressed={size === s} data-on={size === s || undefined} onClick={() => setSize(s)}>{s}</button>)}
              <button type="button" className="amx-bs-chip" aria-pressed={size === 'screen'} data-on={size === 'screen' || undefined} onClick={() => setSize('screen')}>{t('boardDialog.screen')}</button>
            </div>
            {size !== 'screen' && (
              <div className="amx-bs-row" role="group" aria-label={t('boardDialog.orientation')}>
                <button type="button" className="amx-bs-chip" aria-pressed={!landscape} data-on={!landscape || undefined} onClick={() => setLandscape(false)}>{t('boardDialog.portrait')}</button>
                <button type="button" className="amx-bs-chip" aria-pressed={landscape} data-on={landscape || undefined} onClick={() => setLandscape(true)}>{t('boardDialog.landscape')}</button>
              </div>
            )}
          </div>
          {size === 'screen' && <p className="amx-paperpick-hint">{t('boardDialog.screenHint')}</p>}
        </div>
      )}
      </div>
    </DialogFrame>
  )
}
