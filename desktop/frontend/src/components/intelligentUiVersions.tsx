/** Transcript-only presentation of confirmed card versions (#1097, step 3). */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ChevronRight } from 'lucide-react'
import { reducedMotion, scrollToElement } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import type { CardVersion } from './intelligentUiCarry'

registerMessages({
  'iui.version.below': { zh: '已有第 {n} 版', en: 'Version {n} is below' },
  'iui.version.jump': { zh: '跳到最新版（第 {n} 版）', en: 'Jump to the latest version (version {n})' },
})

// Sample once at the change, never when an old block scrolls into view later.
function inViewport(el: HTMLElement): boolean {
  if (!el.isConnected || document.hidden || el.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }) === false) return false
  const r = el.getBoundingClientRect(), clip = el.closest('.t2-stream')?.getBoundingClientRect()
  return Math.max(0, r.top, clip?.top ?? 0) < Math.min(innerHeight, r.bottom, clip?.bottom ?? innerHeight)
    && Math.max(0, r.left, clip?.left ?? 0) < Math.min(innerWidth, r.right, clip?.right ?? innerWidth)
}

/** A separate colour animation leaves the block's streaming entrance and FLIP animations alone.
 * CSS keyframes are globally suppressed under reduced motion; keep just a single fading tint there. */
export function flashChangedBlocks(root: HTMLElement, changed: readonly string[]): void {
  const ids = new Set(changed)
  const blocks = [...root.querySelectorAll<HTMLElement>('.iui-block[data-block-id]')].filter(el => ids.has(el.dataset.blockId!) && inViewport(el))
  if (!blocks.length) return
  const calm = reducedMotion()
  const tokens = getComputedStyle(root)
  const duration = /^(\d*\.?\d+)(ms|s)$/.exec(tokens.getPropertyValue('--flash-duration').trim())
  const easing = tokens.getPropertyValue('--ease-calm').trim() || 'ease'
  const tint = calm ? 'var(--accent-tint)' : 'color-mix(in srgb, var(--accent-tint) 70%, transparent)'
  const frame = (offset: number, color: string) => ({
    offset, easing, backgroundColor: color, borderRadius: 'var(--radius-md)',
    boxShadow: `0 0 0 8px ${color}`, // shadow-contract: interaction
  })
  const frames = calm ? [frame(0, tint), frame(.7, tint), frame(1, 'transparent')]
    : [frame(0, 'transparent'), frame(.22, tint), frame(.5, 'transparent'), frame(.72, tint), frame(1, 'transparent')]
  const timing = { id: 'iui10-flash', duration: duration ? Number(duration[1]) * (duration[2] === 'ms' ? 1 : 1000) : 1100 }
  for (const block of blocks) block.animate?.(frames, timing)
}

export function VersionBody({ version, title, sessionId, children }: {
  version?: CardVersion; title: string; sessionId: string; children: ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const latest = version?.latest
  const id = useId(), body = useRef<HTMLDivElement>(null), toggle = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(!latest)
  const [animate, setAnimate] = useState(false)
  useLayoutEffect(() => {
    const el = body.current
    if (!el || !latest) { setOpen(true); return }
    if (!open) return
    // Measure the still-open body before changing its height. Restored stubs start closed.
    setAnimate(!reducedMotion() && inViewport(el))
    if (el.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true })
    setOpen(false)
  }, [latest?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const jump = (): void => {
    if (!latest) return
    const stream = body.current?.closest('.t2-stream')
    const card = stream && [...stream.querySelectorAll<HTMLElement>('[data-iui-key]')].find(el => el.dataset.iuiKey === latest.key)
    // Land on the exact card, including in a long answer with several cards. Outside the mounted
    // transcript window the normal chat jump first has to load the message.
    if (stream && card) scrollToElement(stream, card, 24)
    else useApp.getState().setJumpTarget(sessionId, latest.messageId)
  }
  return <>
    {latest && <div className="iui10-stubwrap">
      <button ref={toggle} type="button" className="iui10-stub" aria-expanded={open} aria-controls={id}
        onClick={() => { setAnimate(!reducedMotion()); setOpen(!open) }}>
        <ChevronRight size={14} data-motion="chevron" data-open={open} />
        <span className="iui10-st" title={title}>{title}</span>
      </button>
      <span className="iui10-sm">{t('iui.version.number', { n: version.revision })} · </span>
      <button type="button" className="iui10-link" aria-label={t('iui.version.jump', { n: latest.revision })} onClick={jump}>
        {t('iui.version.below', { n: latest.revision })}<ArrowDown size={12} />
      </button>
    </div>}
    <div ref={body} id={id} className="iui10-body" data-motion="collapse" data-open={open} data-settled={!latest || undefined}
      data-instant={!animate || undefined} inert={!open || undefined}>
      <div>{children}</div>
    </div>
  </>
}
