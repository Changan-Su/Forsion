import { useEffect } from 'react'
import { useSpaceStore } from '@lcl/engine/spaceRegistry'
import { useVisualTheme } from '../stores/themeStore'
import { paletteFromRgba, type AmbientPalette, type AmbientRect } from '../../../shared/ambientPalette'
import { watchAmbient } from './ambientWatch'
import './spaceAmbient.css'

// Paper only: sampling chrome would feed the previous palette back into itself.
function visiblePaper(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('.dv-render-overlay[data-lcl-loc="main"][data-lcl-visible="true"] > .dv-react-part, .dv-groupview:not(:has(.wb-tab--icon)) .dv-content-container > .dv-react-part, .mb-main')]
    .filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 20)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
}

/** Web/mobile fallback: visible DOM surfaces and readable images. Desktop uses
 * composited pixels, which also include canvas and cross-origin media. */
function domPalette(paper: HTMLElement, rect: AmbientRect): AmbientPalette | null {
  const canvas = document.createElement('canvas')
  canvas.width = 6; canvas.height = 9
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.fillStyle = getComputedStyle(paper).backgroundColor
  ctx.fillRect(0, 0, 6, 9)
  const imageCanvas = document.createElement('canvas')
  imageCanvas.width = 1; imageCanvas.height = 1
  const imageCtx = imageCanvas.getContext('2d', { willReadFrequently: true })
  for (let y = 0; y < 9; y++) for (let x = 0; x < 6; x++) {
    const px = rect.x + (x + .5) * rect.width / 6
    const py = rect.y + (y + .5) * rect.height / 9
    const elements = document.elementsFromPoint(px, py).filter((el) => el === paper || paper.contains(el)).reverse()
    for (const el of elements) {
      ctx.fillStyle = getComputedStyle(el).backgroundColor
      ctx.fillRect(x, y, 1, 1)
      if (el instanceof HTMLImageElement && el.complete && el.naturalWidth && imageCtx) {
        try {
          imageCtx.drawImage(el, 0, 0, 1, 1)
          const pixel = imageCtx.getImageData(0, 0, 1, 1).data
          ctx.fillStyle = `rgba(${pixel[0]},${pixel[1]},${pixel[2]},${pixel[3] / 255})`
          ctx.fillRect(x, y, 1, 1)
        } catch { imageCanvas.width = 1 /* discard tainted canvas */ }
      }
    }
  }
  return paletteFromRgba(ctx.getImageData(0, 0, 6, 9).data, 6, 9)
}

// Writing each sample to <html> triggers style recalculation throughout the document.
const paletteHost = () => document.querySelector<HTMLElement>('.shell-host > .shell, .shell-host > .mb-shell')
const bands = ['--space-ambient-top', '--space-ambient-middle', '--space-ambient-bottom']

function clearPalette(): void {
  const host = paletteHost()
  if (host) for (const band of bands) host.style.removeProperty(band)
}

export function useSpaceAmbient(): void {
  const lang = useVisualTheme((s) => s.lang)
  const glass = useVisualTheme((s) => s.glass)
  const ambient = useVisualTheme((s) => s.ambient)
  const mode = useVisualTheme((s) => s.mode)
  const bg = useVisualTheme((s) => s.bg)
  const bgSeed = useVisualTheme((s) => s.bgSeed)
  const space = useSpaceStore((s) => s.activeSpaceId)
  useEffect(() => () => clearPalette(), [])
  useEffect(() => {
    if (lang !== 'genesis-2' || !glass || !ambient) { clearPalette(); return }
    // Retain the last palette until the new Space's first capture arrives.
    // Clearing it here would flash neutral chrome on every Space switch.
    return watchAmbient(async (force, stale) => {
      const paper = visiblePaper()
      if (!paper) return false
      const box = paper.getBoundingClientRect()
      const rect = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(innerWidth, box.right) - Math.max(0, box.x), height: Math.min(innerHeight, box.bottom) - Math.max(0, box.y) }
      if (rect.width < 16 || rect.height < 16) return false
      try {
        const palette = window.tangu?.sampleAmbientPalette ? await window.tangu.sampleAmbientPalette(rect, force) : domPalette(paper, rect)
        if (stale() || !paper.isConnected || !palette) return false
        const host = paletteHost()
        if (!host) return false
        palette.forEach((color, i) => host.style.setProperty(bands[i], color))
        return true
      } catch { return false /* host unavailable; keep last palette */ }
    }, visiblePaper, window.tangu?.onWindowFocused)
  }, [lang, glass, ambient, mode, bg, bgSeed, space]) // 换背景色只改 <html> 上的变量,内容区里没有变动可听
}
