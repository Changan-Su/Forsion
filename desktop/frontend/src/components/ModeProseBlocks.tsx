/**
 * 插件模式点名的围栏块画法(modeProse.ts 把围栏换成 div[data-prose=…],这里接手):分步 / 折叠提示 / 来源卡。
 * 折叠提示的展开状态只在内存里(本会话内保持),按「消息 + 块在源码里的位置」记;一次只露一级。
 */
import React, { useContext, useSyncExternalStore } from 'react'
import { ChevronRight, FileText, Lightbulb } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'prose.hint': { zh: '提示 {n}', en: 'Hint {n}' },
  'prose.hintLocked': { zh: '先看前一条提示', en: 'Open the previous hint first' },
  'prose.page': { zh: '第 {n} 页', en: 'Page {n}' },
  'prose.openSource': { zh: '打开原文', en: 'Open source' },
})

/** 这段 Markdown 属于哪条消息(折叠提示的状态按它记);没给 = 状态只活在组件里。 */
export const ProseMsgContext = React.createContext<string | null>(null)

const opened = new Map<string, Map<number, number>>() // 消息 → (块位置 → 级别)
const listeners = new Set<() => void>()
let tick = 0
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const snap = () => tick

export function openHint(msg: string, at: number, level: number): void {
  if (!opened.has(msg)) opened.set(msg, new Map())
  opened.get(msg)!.set(at, level)
  tick++
  for (const l of [...listeners]) l()
}

/** 这一级能不能点开:第 1 级总能;第 N 级要求前面(源码更靠前)已有第 N-1 级点开过。 */
export function hintUnlocked(msg: string | null, at: number, level: number): boolean {
  if (level <= 1) return true
  const m = msg ? opened.get(msg) : undefined
  if (!m) return false
  for (const [pos, lv] of m) if (lv === level - 1 && pos < at) return true
  return false
}
export const hintOpen = (msg: string | null, at: number): boolean => !!msg && !!opened.get(msg)?.has(at)

/** 仅供单测。 */
export const __resetHints = (): void => { opened.clear(); tick++ }

function Hint({ at, level, children }: { at: number; level: number; children: React.ReactNode }) {
  const { t } = useI18n()
  const msg = useContext(ProseMsgContext)
  useSyncExternalStore(subscribe, snap, snap)
  const [localOpen, setLocalOpen] = React.useState(false)
  const open = msg ? hintOpen(msg, at) : localOpen
  const unlocked = hintUnlocked(msg, at, level) || (!msg && level <= 1)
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

/** 文件名:路径最后一段。 */
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() || p

function Cite({ file, page, Anchor, children }: { file: string; page?: number; Anchor: React.ComponentType<any>; children: React.ReactNode }) {
  const { t } = useI18n()
  const href = encodeURI(file) + (page ? `#page=${page}` : '')
  return (
    <div className="mode-cite">
      <div className="mode-cite-head">
        <FileText size={13} />
        <span className="mode-cite-file" title={file}>{baseName(file)}</span>
        {page ? <span className="mode-cite-page">{t('prose.page', { n: page })}</span> : null}
      </div>
      {children && <div className="mode-cite-quote">{children}</div>}
      <div className="mode-cite-foot"><Anchor href={href}>{t('prose.openSource')}</Anchor></div>
    </div>
  )
}

/** Markdown 的 div 组件遇到 data-prose 时交给这里。 */
export function ProseBlock({ props, Anchor }: { props: Record<string, any>; Anchor: React.ComponentType<any> }): React.JSX.Element {
  const kind = props['data-prose']
  const at = Number(props['data-at']) || 0
  if (kind === 'steps') return <div className="mode-steps">{props.children}</div>
  if (kind === 'hint') return <Hint at={at} level={Number(props['data-level']) || 1}>{props.children}</Hint>
  if (kind === 'cite') {
    const page = Number(props['data-page']) || undefined
    return <Cite file={String(props['data-file'] || '')} page={page} Anchor={Anchor}>{props.children}</Cite>
  }
  return <div>{props.children}</div>
}
