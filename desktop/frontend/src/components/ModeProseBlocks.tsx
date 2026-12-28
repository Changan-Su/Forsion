/**
 * 插件模式点名的围栏块画法(modeProse.ts 把围栏换成 div[data-prose=…],这里接手):分步 / 折叠提示 / 来源卡。
 * 折叠提示:点开的记录存在本进程内存里(关掉应用就没了),按「消息 id + 块在源码里的位置」记;点开的各级一直展开着。
 * 第 N 级只在这条消息里前面画着还没点开的第 N-1 级时锁住;前一级不在这条消息里就不锁。
 */
import React, { useContext, useSyncExternalStore } from 'react'
import { ChevronRight, FileText, Lightbulb } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'prose.hint': { zh: '提示 {n}', en: 'Hint {n}' },
  'prose.hintLocked': { zh: '先看前一条提示', en: 'Open the previous hint first' },
  'prose.page': { zh: '第 {n} 页', en: 'Page {n}' },
  'prose.openOriginal': { zh: '打开原文', en: 'Open original' },
})

/** 这段 Markdown 属于哪条消息(折叠提示的状态按它记);没给 = 状态只活在组件里。 */
export const ProseMsgContext = React.createContext<string | null>(null)

const opened = new Map<string, Map<number, number>>() // 消息 → (块位置 → 级别)
const shown = new Map<string, Map<number, number>>() // 消息 → 正画着的提示(块位置 → 级别)
const listeners = new Set<() => void>()
let tick = 0
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const snap = () => tick

const bump = (): void => { tick++; for (const l of [...listeners]) l() }
/** 提示块挂上 / 卸下时登记(门控只看这条消息里真画着的前一级)。 */
export function showHint(msg: string, at: number, level: number): () => void {
  if (!shown.has(msg)) shown.set(msg, new Map())
  shown.get(msg)!.set(at, level)
  bump()
  return () => { const m = shown.get(msg); if (m?.get(at) === level) { m.delete(at); if (!m.size) shown.delete(msg) } bump() }
}

export function openHint(msg: string, at: number, level: number): void {
  if (!opened.has(msg)) opened.set(msg, new Map())
  opened.get(msg)!.set(at, level)
  bump()
}

/** 这一级能不能点开:第 1 级总能;第 N 级只在这条消息里前面(源码更靠前)画着第 N-1 级、且都还没点开时锁着。
 *  前一级不在这条消息里(上一条回答给的)= 不锁。 */
export function hintUnlocked(msg: string | null, at: number, level: number): boolean {
  if (level <= 1 || !msg) return true
  const prev = [...(shown.get(msg) ?? new Map<number, number>())].filter(([pos, lv]) => lv === level - 1 && pos < at)
  if (!prev.length) return true
  const o = opened.get(msg)
  return prev.some(([pos]) => o?.has(pos))
}
export const hintOpen = (msg: string | null, at: number): boolean => !!msg && !!opened.get(msg)?.has(at)

/** 仅供单测。 */
export const __resetHints = (): void => { opened.clear(); shown.clear(); tick++ }

function Hint({ at, level, children }: { at: number; level: number; children: React.ReactNode }) {
  const { t } = useI18n()
  const msg = useContext(ProseMsgContext)
  useSyncExternalStore(subscribe, snap, snap)
  const [localOpen, setLocalOpen] = React.useState(false)
  React.useEffect(() => (msg ? showHint(msg, at, level) : undefined), [msg, at, level])
  const open = msg ? hintOpen(msg, at) : localOpen
  const unlocked = hintUnlocked(msg, at, level)
  return (
    <div className="mode-hint" data-open={open || undefined}>
      <button type="button" className="mode-hint-head" disabled={open || !unlocked} aria-expanded={open}
        title={!open && !unlocked ? t('prose.hintLocked') : undefined}
        onClick={() => { if (msg) openHint(msg, at, level); else setLocalOpen(true) }}>
        <Lightbulb size={13} />
        <span>{t('prose.hint', { n: level })}</span>
        {!open && <ChevronRight size={13} className="mode-hint-chev" />}
      </button>
      {open && <div className="mode-hint-body">{children}</div>}
    </div>
  )
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() || p

/** 「打开原文」:目标解析后要落在会话工作目录或笔记库里(modeProse.citeTarget),否则不给按钮。 */
export type CiteOpener = React.ComponentType<{ file: string; page?: number; label: string }>

function Cite({ file, page, Open, children }: { file: string; page?: number; Open: CiteOpener; children: React.ReactNode }) {
  const { t } = useI18n()
  return (
    <div className="mode-cite">
      <div className="mode-cite-head">
        <FileText size={13} />
        <span className="mode-cite-file" title={file}>{baseName(file)}</span>
        {page ? <span className="mode-cite-page">{t('prose.page', { n: page })}</span> : null}
      </div>
      {children && <div className="mode-cite-quote">{children}</div>}
      <Open file={file} page={page} label={t('prose.openOriginal')} />
    </div>
  )
}

export function ProseBlock({ props, Open }: { props: Record<string, any>; Open: CiteOpener }): React.JSX.Element {
  const kind = props['data-prose']
  const at = Number(props['data-at']) || 0
  if (kind === 'steps') return <div className="mode-steps">{props.children}</div>
  if (kind === 'hint') return <Hint at={at} level={Number(props['data-level']) || 1}>{props.children}</Hint>
  if (kind === 'cite') {
    const page = Number(props['data-page']) || undefined
    return <Cite file={String(props['data-file'] || '')} page={page} Open={Open}>{props.children}</Cite>
  }
  return <div>{props.children}</div>
}
