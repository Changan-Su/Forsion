import ink from '../../assets/ink-tide.webp?url'
import paper from '../../assets/paper-light.webp?url'
import { toAssetUrl } from '@amadeus-shared/assets'
import './builtinCovers.css'

// Persist stable names in the shared cover field, never the bundler's hashed URL.
export const builtinCovers = [
  { id: 'ink', cover: 'forsion://cover/ink-tide', src: ink, x: 100, y: 98, zoom: 121 },
  { id: 'paper', cover: 'forsion://cover/paper-light', src: paper, x: 72, y: 98, zoom: 127 },
] as const

export function builtinCover(cover: string) {
  return builtinCovers.find(item => item.cover === cover)
}

export function coverSource(cover: string) {
  if (!cover || /^https?:\/\//i.test(cover)) return cover
  return builtinCover(cover)?.src ?? toAssetUrl(cover)
}
