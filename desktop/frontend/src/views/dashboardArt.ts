import { parseFmObject, patchFmExtraText } from '@amadeus-shared/db/pageFrontmatter'

import { builtinCover, builtinFraming } from '../amadeus/chrome/builtinCovers'

export type Fit = 'contain' | 'cover' | 'crop'
const pct = (n: unknown, fallback: number, min = 0, max = 100) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(n, max)) : fallback

/** 页面背景必须有自己的 v1 配置，普通笔记的 cover 只是 Banner。 */
export function hasExplicitBackground(extra: string): boolean {
  const value = parseFmObject(extra).dashboard_background
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return (value as Record<string, unknown>).version === 1
}

export function readBackground(extra: string) {
  const fm = parseFmObject(extra)
  const value = fm.dashboard_background
  const valid =
    !!value && typeof value === 'object' && !Array.isArray(value) && 'version' in value && value.version === 1
  const v: Record<string, unknown> = valid ? value : {}
  const start = pct(v.start, 20, 0, 99)
  const fit: Fit = v.fit === 'contain' || v.fit === 'crop' ? v.fit : 'cover'
  const cover = typeof fm.cover === 'string' ? fm.cover.trim() : ''
  const defaults = value === undefined && builtinCover(cover) ? builtinFraming : undefined
  const y = typeof fm.cover_y === 'string' ? parseFloat(fm.cover_y) : fm.cover_y
  return {
    cover,
    fit: defaults?.fit ?? fit,
    x: pct(v.x, defaults?.x ?? 50),
    y: pct(v.y, pct(y, defaults?.y ?? 50)),
    zoom: pct(v.zoom, defaults?.zoom ?? 135, 100, 400),
    fade: v.fade !== false,
    start,
    end: pct(v.end, Math.max(start + 1, 80), start + 1),
    hidden: v.hidden === true,
    vault: typeof v.vault === 'string' ? v.vault : '',
    unsupported: (value !== undefined && !valid) || (fm.cover != null && typeof fm.cover !== 'string'),
    stamp: JSON.stringify([fm.cover, fm.cover_y, value]),
  }
}
export type Background = ReturnType<typeof readBackground>
export function applyBackground(extra: string, d: Background) {
  const latest = readBackground(extra)
  if (latest.unsupported || d.stamp !== latest.stamp) return null
  const { cover, fit, x, y, zoom, fade, start, end, hidden, vault } = d
  const fm = parseFmObject(extra)
  const old = fm.dashboard_background as Record<string, unknown> | undefined
  return patchFmExtraText(extra, {
    ...(cover === latest.cover ? {} : { cover: cover || undefined }),
    dashboard_background: cover
      ? { ...old, version: 1, fit, x, y, zoom, fade, start, end, hidden, vault: vault || undefined }
      : undefined,
  })
}

// Keep the user's framing while previewing a print. This is editor state only.
function framing({ fit, x, y, zoom, fade, start, end }: Background) {
  return { fit, x, y, zoom, fade, start, end }
}
export type BackgroundDraft = Background & { customFrame?: ReturnType<typeof framing> }
export function switchFraming(
  current: BackgroundDraft,
  fromPrint: boolean,
  toPrint: boolean,
) {
  if (fromPrint === toPrint) return {}
  if (toPrint) return { customFrame: framing(current) }
  return { ...(current.customFrame ?? framing(readBackground(''))), customFrame: undefined }
}
