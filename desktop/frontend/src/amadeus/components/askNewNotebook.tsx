import { isImeKeyEvent } from '@lcl/engine/ime'
import { registerMessages, useI18n } from '../../i18n'
/** 新建笔记本:名字、纸、大小在一个弹窗里问掉(同 askNewDrawing)。Host 挂在 AmadeusOverlays(三端共用)。 */
import { useState } from 'react'
import { create } from 'zustand'
import { PAPERS, PAPER_KINDS, type Paper, type PaperKind } from '@amadeus-shared/excalidraw/board'
import type { PagePaper } from '../store/notebookStore'
import '../notebook/paperNames'
import { DialogFrame } from './DialogFrame'

registerMessages({
  'notebookDialog.name': { zh: '名字', en: 'Name' },
  'notebookDialog.paper': { zh: '纸', en: 'Paper' },
  'notebookDialog.size': { zh: '大小', en: 'Size' },
  'notebookDialog.screen': { zh: '跟屏幕', en: 'This screen' },
  'notebookDialog.screenHint': { zh: '一页和现在这块屏幕一样大，不用放大就能写。换到别的设备上字会显得大些或小些。', en: 'One page is as large as this screen, so you can write without zooming in. On another device the writing will look larger or smaller.' },
  'notebookDialog.portrait': { zh: '纵向', en: 'Portrait' },
  'notebookDialog.landscape': { zh: '横向', en: 'Landscape' },
  'notebookDialog.create': { zh: '创建', en: 'Create' },
  'notebookDialog.cancel': { zh: '取消', en: 'Cancel' },
})

export interface NewNotebook { name: string; paper: PagePaper }

interface Req { title: string; initial: string; resolve: (v: NewNotebook | null) => void }

const useStore = create<{ req: Req | null }>(() => ({ req: null }))

export function askNewNotebook(title: string, initial = ''): Promise<NewNotebook | null> {
  return new Promise((resolve) => {
    useStore.getState().req?.resolve(null) // 单例,与 askString 同款
    useStore.setState({ req: { title, initial, resolve } })
  })
}

export function NewNotebookHost(): React.JSX.Element | null {
  const req = useStore((s) => s.req)
  if (!req) return null
  const settle = (v: NewNotebook | null): void => {
    if (useStore.getState().req !== req) return
    useStore.setState({ req: null })
    req.resolve(v)
  }
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <Dialog req={req} settle={settle} />
    </div>
  )
}

const SIZES = ['A4', 'A5', 'B5'] as const
type Size = (typeof SIZES)[number] | 'screen'

/** 「跟屏幕」:宽 = 这块屏幕的宽,高按屏幕去掉上下两条界面之后的比例。界限同 Xuan 的自定义纸(200–4000)。 */
export function screenPaper(width: number, height: number): Paper {
  const clamp = (v: number): number => Math.min(4000, Math.max(200, Math.round(v)))
  return `${clamp(width)}x${clamp(Math.max(height - 180, width * 0.6))}`
}

function Dialog({ req, settle }: { req: Req; settle: (v: NewNotebook | null) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [name, setName] = useState(req.initial)
  const [kind, setKind] = useState<PaperKind>('lined')
  const [size, setSize] = useState<Size>('A4')
  const [landscape, setLandscape] = useState(false)
  const submit = (): void => {
    const v = name.trim()
    if (!v) return
    settle({ name: v, paper: { ...PAPERS[kind], ...(size === 'screen' ? { paper: screenPaper(window.innerWidth, window.innerHeight), landscape: false } : { paper: size, landscape }) } })
  }
  return (
    <DialogFrame title={req.title} onClose={() => settle(null)} footer={
      <div className="dialog-actions">
        <button className="dialog-btn" onClick={() => settle(null)}>{t('notebookDialog.cancel')}</button>
        <button className="dialog-btn" data-primary disabled={!name.trim()} onClick={submit}>{t('notebookDialog.create')}</button>
      </div>
    }>
      <input
        className="dialog-input" data-initial-focus aria-label={t('notebookDialog.name')} value={name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKeyEvent(e)) { e.preventDefault(); submit() } }}
      />
      <div className="dialog-msg">{t('notebookDialog.paper')}</div>
      <div className="amx-paperpick" role="radiogroup" aria-label={t('notebookDialog.paper')}>
        {PAPER_KINDS.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className="amx-paperpick-one" data-on={kind === k || undefined} onClick={() => setKind(k)}>
            <span className="amx-paperpick-sheet" data-kind={k} />
            <span>{t(`paperKind.${k}`)}</span>
          </button>
        ))}
      </div>
      <div className="dialog-msg">{t('notebookDialog.size')}</div>
      <div className="amx-bs-row">
        {SIZES.map((s) => <button key={s} type="button" className="amx-bs-chip" data-on={size === s || undefined} onClick={() => setSize(s)}>{s}</button>)}
        <button type="button" className="amx-bs-chip" data-on={size === 'screen' || undefined} onClick={() => setSize('screen')}>{t('notebookDialog.screen')}</button>
      </div>
      {size === 'screen'
        ? <p className="amx-paperpick-hint">{t('notebookDialog.screenHint')}</p>
        : (
          <div className="amx-bs-row" style={{ marginTop: 6 }}>
            <button type="button" className="amx-bs-chip" data-on={!landscape || undefined} onClick={() => setLandscape(false)}>{t('notebookDialog.portrait')}</button>
            <button type="button" className="amx-bs-chip" data-on={landscape || undefined} onClick={() => setLandscape(true)}>{t('notebookDialog.landscape')}</button>
          </div>
        )}
    </DialogFrame>
  )
}
