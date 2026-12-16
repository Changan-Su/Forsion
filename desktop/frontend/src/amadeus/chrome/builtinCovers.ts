import ink from '../../assets/ink-tide.webp?url'
import paper from '../../assets/paper-light.webp?url'
import { toAssetUrl } from '@amadeus-shared/assets'
import './builtinCovers.css'

// Persist stable names in the shared cover field, never the bundler's hashed URL.
export const inkTide = { id: 'ink', cover: 'forsion://cover/ink-tide', src: ink } as const
export const builtinCovers = [
  inkTide,
  { id: 'paper', cover: 'forsion://cover/paper-light', src: paper },
] as const

export const builtinFraming = {
  fit: 'contain', x: 0, y: 0, zoom: 100, fade: true, start: 20, end: 80,
} as const

export function builtinCover(cover: string) {
  return builtinCovers.find(item => item.cover === cover)
}

export function coverSource(cover: string) {
  if (!cover || /^https?:\/\//i.test(cover)) return cover
  return builtinCover(cover)?.src ?? toAssetUrl(cover)
}
