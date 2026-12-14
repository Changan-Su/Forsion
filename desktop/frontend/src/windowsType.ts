/** Window-local font compensation. Share only the user's strength, never DPI or computed weights. */
const KEY = 'forsion_windows_type_strength'
const roles = { caption: 100, meta: 75, body: 50, heading: 25 } as const
type Role = keyof typeof roles

export const supportsWindowsType = (): boolean =>
  typeof window !== 'undefined' && window.tangu?.platform === 'win32' && !window.tangu.mobile

export function canAdjustFont(font: string, theme: string): boolean {
  return font === 'inter' || font === 'noto-sans' ||
    (!font && ['lovable', 'soft', 'genesis-2'].includes(theme))
}

// Same curve as the live preview. At 1x the four roles get their reference
// increments. At 22 rendered pixels the extra weight fades out completely.
export function adjustedWeight(role: Role, size: number, scale: number, strength: number): number {
  if (!(size > 0 && size < 16 && scale > 0 && strength > 0)) return 400
  const t = Math.max(0, Math.min(1.25, (22 - size * scale) / (22 - size)))
  return 400 + Math.round(Math.min(180, roles[role] * strength / 100 * t ** 1.5))
}

function readStrength(): number {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw !== null && /^\d+$/.test(raw) && Number(raw) <= 160) return Number(raw)
  } catch { /* storage unavailable */ }
  return 100
}

let strength = 100
let preset = ''
let installed = false
let media: MediaQueryList | undefined
const subscribers = new Set<() => void>()
export function subscribeStrength(fn: () => void): () => void {
  subscribers.add(fn)
  return () => { subscribers.delete(fn) }
}
export const getStrength = (): number => strength

export function setStrength(value: number): void {
  if (!supportsWindowsType() || !Number.isFinite(value)) return
  strength = Math.max(0, Math.min(160, Math.round(value)))
  try { localStorage.setItem(KEY, String(strength)) } catch { /* keep in this window */ }
  refreshWindowsType()
  subscribers.forEach(fn => fn())
}

export function refreshWindowsType(): void {
  if (!installed) return
  const root = document.documentElement
  const enabled = strength > 0 && canAdjustFont(preset, root.dataset.theme ?? '')
  // Read the live computed style before writing any custom properties.
  const styles = enabled ? getComputedStyle(root) : null
  // --uiz includes the narrow-touch fallback. Page zoom is already in DPR.
  const scale = (window.devicePixelRatio || 1) * (Number(styles?.getPropertyValue('--uiz')) || 1)
  const weights = (Object.keys(roles) as Role[]).map(role => {
    const size = parseFloat(styles?.getPropertyValue('--ui-font-' + role) ?? '')
    return { role, weight: adjustedWeight(role, size, scale, strength) }
  })
  const active: Role[] = []
  for (const { role, weight } of weights) {
    const key = '--win-weight-' + role
    if (weight > 400) {
      active.push(role)
      root.style.setProperty(key, String(weight))
    } else root.style.removeProperty(key)
  }
  if (active.length) {
    const types = active.join(' ')
    const face = preset || root.dataset.theme
    if (root.dataset.winType !== types) root.dataset.winType = types
    if (root.dataset.winFace !== face) root.dataset.winFace = face
  } else {
    delete root.dataset.winType
    delete root.dataset.winFace
  }
}

function watchResolution(): void {
  media?.removeEventListener('change', watchResolution)
  media = window.matchMedia?.('(resolution: ' + window.devicePixelRatio + 'dppx)')
  media?.addEventListener('change', watchResolution)
  refreshWindowsType()
}

export function applyWindowsType(font: string): void {
  if (!supportsWindowsType()) return
  preset = font
  if (installed) { refreshWindowsType(); return }
  installed = true
  strength = readStrength()
  window.addEventListener('storage', e => {
    if (e.key !== null && e.key !== KEY) return
    strength = readStrength()
    refreshWindowsType()
    subscribers.forEach(fn => fn())
  })
  window.addEventListener('pageshow', watchResolution)
  window.addEventListener('focus', watchResolution)
  window.matchMedia?.('(pointer: coarse) and (max-width: 820px)').addEventListener('change', refreshWindowsType)
  new MutationObserver(refreshWindowsType).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme'],
  })
  watchResolution()
}
