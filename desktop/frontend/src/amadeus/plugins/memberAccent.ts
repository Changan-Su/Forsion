import { customAccentVars } from '../../theme/lcl/lovableData'
import type { ThemeContribution } from './types'

let selected: { owner: object; clear(): void } | undefined

// Legacy themes use data-theme for color. The current shell reserves it for layout.
// Only map the two mode-specific primary colors into the host's accent palette.
export function memberAccent(theme: ThemeContribution) {
  if (!/^[a-z0-9-]+$/.test(theme.id)) return
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(theme.css)
  const blocks: string[] = []
  for (const mode of ['light', 'dark']) {
    const selector = `[data-theme="${theme.id}"][data-mode="${mode}"]`
    const rule = Array.from(sheet.cssRules).find((r): r is CSSStyleRule =>
      r instanceof CSSStyleRule && r.selectorText.replaceAll("'", '"') === selector)
    const primary = rule?.style.getPropertyValue('--primary').trim()
    if (!primary || !/^#[\da-f]{6}$/i.test(primary)) return
    const vars = { ...customAccentVars(primary, mode === 'dark'),
      '--action-fill': 'var(--accent-ink)', '--action-fill-hover': 'var(--accent-ink)',
      '--on-action': 'var(--on-accent-ink)' }
    const css = Object.entries(vars).map(([key, value]) => `${key}:${value} !important`).join(';')
    blocks.push(`:root[data-mode="${mode}"]{${css}}`)
  }
  const owner = {}
  const active = () => selected?.owner === owner
  const clear = () => { if (active()) selected?.clear() }
  const toggle = () => {
    if (active()) return clear()
    selected?.clear()
    const style = document.createElement('style')
    style.textContent = blocks.join('\n')
    document.head.appendChild(style)
    const root = document.documentElement
    const skin = root.dataset.skin
    const seed = root.style.getPropertyValue('--accent')
    const observer = new MutationObserver(() => {
      if (root.dataset.skin !== skin || root.style.getPropertyValue('--accent') !== seed) clear()
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-skin', 'style'] })
    selected = { owner, clear() { observer.disconnect(); style.remove(); selected = undefined } }
  }
  return { active, clear, toggle }
}
