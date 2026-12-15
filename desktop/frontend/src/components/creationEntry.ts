import type { PreviewDevice } from '../views/coding/studioModel'
import type { StudioImage } from '../views/imageStudio/model'
import type { Mark } from './imageMarkupModel'
export type { Mark } from './imageMarkupModel'
import { createContext, useContext } from 'react'

export interface ChatImage { name: string; src: string }
export interface WebWork { kind: 'web'; name: string; url: string; path?: string; project?: string; mtime?: number }
export interface CreationEntry {
  sid: string
  web(work: WebWork): void
  images(inputs: ChatImage[], index: number): Promise<boolean>
}

// A card may also be rendered by a child chat, history, or a detached viewer.
// Never resolve its owner from the globally active session.
export const CreationContext = createContext<CreationEntry | null>(null)
export function useCreationEntry(sid: string) {
  const entry = useContext(CreationContext)
  return entry?.sid === sid ? entry : null
}
export const localChatImage = (src: string) => /^(blob:|data:image\/)/i.test(src)

export interface ImageWork {
  kind: 'images'
  name: string
  images: StudioImage[]
  selected: string[]
  past: StudioImage[][]
  future: StudioImage[][]
  viewport?: { x: number; y: number; z: number }
  annotation?: { id: string; src: string; w: number; h: number; marks: Mark[] }
}
export type Creation = { key: string; sid: string } & (ImageWork | (WebWork & { device: PreviewDevice }))
