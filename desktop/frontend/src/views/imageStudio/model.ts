import type { DisplayFile, UiMessage } from '../../types'
import type { VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import type { Box } from '../../amadeus/unified/canvasKit/geometry'

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export interface StudioLayer extends Box {
  id: string
  name: string
  locked?: boolean
  hidden?: boolean
}
/** A clip shot from a video ticket. The project keeps only this reference; `blob` is the cover, so an app that does not
 *  know the field still shows a picture. The clip itself is read from the ticket when it is played. */
export interface StudioVideo { ticket: string; index: number; /** No cover could be read: `blob` is a plain stand-in. */ blank?: true }
export interface StudioImage extends StudioLayer {
  blob: Blob
  width: number
  height: number
  source: 'import' | 'generated'
  sourceKey?: string
  /** The source image remains independent; this id only records version lineage. */
  parentId?: string
  prompt?: string
  brightness: number
  contrast: number
  saturation: number
  crop?: Box
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  video?: StudioVideo
}
export interface StudioElement extends StudioLayer {
  kind: 'text' | 'rectangle' | 'ellipse' | 'frame'
  fill: string
  stroke: string
  strokeWidth: number
  radius: number
  text: string
  fontSize: number
  fontFamily: 'sans-serif' | 'serif' | 'monospace'
  bold: boolean
  align: 'left' | 'center' | 'right'
}
export type StudioItem = StudioImage | StudioElement
export interface ImageBoard {
  version: 1 | 2
  id: string
  name: string
  updatedAt: number
  sessionId: string | null
  images: StudioImage[]
  /** Removed outputs stay acknowledged, so history reload does not resurrect them. */
  collected: string[]
  elements?: StudioElement[]
  order?: string[]
}
export function newBoard(name: string): ImageBoard {
  return { version: 2, id: crypto.randomUUID(), name, updatedAt: Date.now(), sessionId: null, images: [], elements: [], order: [], collected: [] }
}
/** A project's cover: its leftmost visible images, in canvas order. */
export function coverImages(board: ImageBoard, count: number): StudioImage[] {
  return board.images.filter(image => !image.hidden).sort((a, b) => a.x - b.x || a.y - b.y).slice(0, count)
}
export function imageBox(width: number, height: number, images: readonly StudioImage[]): Box {
  const scale = Math.min(1, 360 / Math.max(width, height))
  return { x: images.length ? Math.max(...images.map(i => i.x + i.w)) + 32 : 0, y: 0, w: width * scale, h: height * scale }
}
export function collectImageOutputs(messages: readonly UiMessage[]): Array<{ key: string; file: DisplayFile; prompt: string }> {
  const found = new Map<string, { key: string; file: DisplayFile; prompt: string }>()
  let prompt = ''
  for (const message of messages) {
    if (message.role === 'user') prompt = message.content
    for (const [index, file] of (message.displayFiles || []).entries()) {
      if (!IMAGE_TYPES.has(file.mime || '') && !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) continue
      if (!file.path && !file.dataUrl) continue
      const key = file.path ? `${file.sourceSessionId || ''}:${file.path}` : `${message.id}:${index}:${file.name}`
      found.set(key, { key, file, prompt })
    }
  }
  return [...found.values()]
}
/** The images that count as a chat's works: made there, not found on the web. */
export const chatWorks = (messages: readonly UiMessage[]): ReturnType<typeof collectImageOutputs> => collectImageOutputs(messages).filter(output => output.file.source !== 'image_search')
/** A finished clip of one of the chat's video tickets. */
export interface ClipOutput { key: string; ticket: string; index: number; name: string; prompt: string; ratio: string; firstFrame: boolean }
export const chatClips = (tickets: readonly VideoTicket[]): ClipOutput[] => tickets.flatMap(ticket => ticket.clips
  .filter(clip => clip.state === 'ready' && readVideo({ ticket: ticket.id, index: clip.index }))
  .map(clip => ({ key: videoKey(ticket.id, clip.index), ticket: ticket.id, index: clip.index, name: clip.file?.name || ticket.id, prompt: ticket.prompt, ratio: ticket.params.ratio, firstFrame: !!ticket.frames.first })))
/** The project a chat's works belong to. The host creates it under this fixed id, so two windows that get there at the
 *  same moment name the same project and the versioned save lets only one of them create it. */
export const chatBoardId = (sessionId: string): string => 'chat:' + sessionId
export const isChatBoard = (board: Pick<ImageBoard, 'id'>): boolean => board.id.startsWith('chat:')
/** A chat may also be linked to a project started in Image Studio; one rule picks the same one everywhere. */
export function boardForSession(boards: readonly ImageBoard[], sessionId: string): ImageBoard | undefined {
  const own = boards.filter(board => board.sessionId === sessionId)
  return own.find(board => board.id === chatBoardId(sessionId)) || own.sort((a, b) => a.id < b.id ? -1 : 1)[0]
}
/** Vertical room under each image for its name, on a chat's canvas. */
export const COLUMN_GAP = 56
/** Where the next image goes: a chat's canvas is one column (it lives on the narrow Desk), other projects one row. */
export function nextBox(board: Pick<ImageBoard, 'id'>, width: number, height: number, images: readonly StudioImage[], pending: readonly Box[] = []): Box {
  const box = imageBox(width, height, images), column = [...images, ...pending]
  return isChatBoard(board) ? { ...box, x: 0, y: column.length ? Math.max(...column.map(i => i.y + i.h)) + COLUMN_GAP : 0 } : box
}
export interface CollectedImage { key: string; image: StudioImage; box?: Box }
/** Add images made in the chat. An output that was ever collected stays out, also when the user has removed it since.
 *  `pending` = places on the canvas held by images still being made. */
export function addCollected(board: ImageBoard, additions: readonly CollectedImage[], pending: readonly Box[] = []): ImageBoard {
  const had = new Set(board.collected), images = [...board.images], keys: string[] = []
  for (const { key, image, box } of additions) {
    if (had.has(key)) continue
    had.add(key); keys.push(key)
    images.push({ ...image, ...(box || nextBox(board, image.width, image.height, images, pending)), sourceKey: key })
  }
  return keys.length ? { ...board, images, collected: [...board.collected, ...keys] } : board
}
/** What another window collected on top of the copy we last read, or null when it changed anything else. */
export function onlyCollected(base: ImageBoard, theirs: ImageBoard): CollectedImage[] | null {
  const plain = (value: unknown) => JSON.stringify(value, (key, v) => key === 'blob' ? undefined : v)
  if (base.name !== theirs.name || base.sessionId !== theirs.sessionId) return null
  if (plain(base.elements || []) !== plain(theirs.elements || []) || plain(base.order || []) !== plain(theirs.order || [])) return null
  const kept = new Set(base.images.map(image => image.id)), known = new Set(base.collected)
  if (plain(base.images) !== plain(theirs.images.filter(image => kept.has(image.id)))) return null
  if (!base.collected.every(key => theirs.collected.includes(key))) return null
  const added = theirs.images.filter(image => !kept.has(image.id)), keys = theirs.collected.filter(key => !known.has(key))
  if (added.length !== keys.length || !added.every(image => image.sourceKey && keys.includes(image.sourceKey))) return null
  return added.map(image => ({ key: image.sourceKey!, image, box: { x: image.x, y: image.y, w: image.w, h: image.h } }))
}
export function arrangeImages(images: readonly StudioImage[]): StudioImage[] {
  const columns = Math.max(1, Math.ceil(Math.sqrt(images.length)))
  return images.map((image, index) => {
    const size = imageSize(image), scale = 300 / Math.max(size.w, size.h)
    return { ...image, x: (index % columns) * 340, y: Math.floor(index / columns) * 360, w: size.w * scale, h: size.h * scale }
  })
}
export function imageFilter(image: StudioImage): string {
  return `brightness(${image.brightness}%) contrast(${image.contrast}%) saturate(${image.saturation}%)`
}
export function isImageBoard(input: unknown): input is ImageBoard {
  const b = input as ImageBoard | null
  if (!b || (b.version !== 1 && b.version !== 2) || typeof b.id !== 'string' || typeof b.name !== 'string') return false
  const valid =
    (b.sessionId === null || typeof b.sessionId === 'string') && Number.isFinite(b.updatedAt)
    && Array.isArray(b.collected) && b.collected.every(k => typeof k === 'string')
    && Array.isArray(b.images) && b.images.every(i => validLayer(i)
      && i.blob instanceof Blob && IMAGE_TYPES.has(i.blob.type) && i.blob.size <= MAX_IMAGE_BYTES
      && [i.x, i.y, i.w, i.h, i.width, i.height, i.brightness, i.contrast, i.saturation].every(Number.isFinite)
      && i.w > 0 && i.h > 0 && i.width > 0 && i.height > 0
      && [i.brightness, i.contrast, i.saturation].every(value => value >= 0 && value <= 200)
      && (i.crop === undefined || validCrop(i.crop, i.width, i.height))
      && (i.rotation === undefined || (Number.isFinite(i.rotation) && i.rotation >= 0 && i.rotation < 360))
      && (i.parentId === undefined || typeof i.parentId === 'string')
      && [i.flipX, i.flipY].every(v => v === undefined || typeof v === 'boolean'))
    && (b.elements === undefined || (Array.isArray(b.elements) && b.elements.every(validElement)))
    && (b.order === undefined || (Array.isArray(b.order) && b.order.every(id => typeof id === 'string')))
  if (!valid) return false
  const ids = [...b.images, ...(b.elements || [])].map(i => i.id)
  return new Set(ids).size === ids.length
}

export const isImage = (item: StudioItem): item is StudioImage => 'blob' in item && item.blob instanceof Blob
export const isFrame = (item: StudioItem): item is StudioElement & { kind: 'frame' } => !isImage(item) && item.kind === 'frame'
const validLayer = (i: StudioLayer): boolean => !!i && typeof i.id === 'string' && typeof i.name === 'string'
  && [i.x, i.y, i.w, i.h].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000) && i.w > 0 && i.h > 0
  && [i.locked, i.hidden].every(v => v === undefined || typeof v === 'boolean')
export const validCrop = (c: Box, w: number, h: number): boolean => !!c && [c.x, c.y, c.w, c.h].every(Number.isFinite)
  && c.x >= 0 && c.y >= 0 && c.w >= 1 && c.h >= 1 && c.x + c.w <= w && c.y + c.h <= h
export function validElement(e: StudioElement): boolean {
  return validLayer(e) && !('blob' in e) && ['text', 'rectangle', 'ellipse', 'frame'].includes(e.kind)
    && [e.fill, e.stroke].every(c => typeof c === 'string' && /^(#[\da-f]{6}|transparent)$/i.test(c))
    && [e.strokeWidth, e.radius, e.fontSize].every(Number.isFinite)
    && e.strokeWidth >= 0 && e.strokeWidth <= 100 && e.radius >= 0 && e.radius <= 1000
    && e.fontSize >= 6 && e.fontSize <= 500 && typeof e.text === 'string' && e.text.length <= 10_000
    && ['sans-serif', 'serif', 'monospace'].includes(e.fontFamily) && typeof e.bold === 'boolean'
    && ['left', 'center', 'right'].includes(e.align)
}
export function imageSize(image: StudioImage): { w: number; h: number } {
  const c = image.crop || { w: image.width, h: image.height }, a = (image.rotation || 0) * Math.PI / 180
  return { w: Math.round((Math.abs(c.w * Math.cos(a)) + Math.abs(c.h * Math.sin(a))) * 1e8) / 1e8, h: Math.round((Math.abs(c.w * Math.sin(a)) + Math.abs(c.h * Math.cos(a))) * 1e8) / 1e8 }
}
export const isVideo = (item: StudioItem): item is StudioImage & { video: StudioVideo } => isImage(item) && !!item.video
/** The name one clip is collected under. */
export const videoKey = (ticket: string, index: number): string => `video:${ticket}/${index}`
export function readVideo(value: unknown): StudioVideo | undefined {
  const v = value as StudioVideo | null | undefined
  if (!v || typeof v !== 'object' || typeof v.ticket !== 'string' || !/^vt_[0-9a-f]{20}$/.test(v.ticket) || !Number.isInteger(v.index) || v.index < 0 || v.index > 999) return undefined
  return { ticket: v.ticket, index: v.index, ...(v.blank === true ? { blank: true as const } : {}) }
}
/** A reference that makes no sense is dropped and the item stays, as the picture its cover is. Runs on what was read, and
 *  never as part of isImageBoard: one failed board there makes every project unreadable. */
export function cleanVideos(board: ImageBoard): ImageBoard {
  if (!board.images.some(image => 'video' in image)) return board
  return { ...board, images: board.images.map(image => {
    if (!('video' in image)) return image
    const { video, ...still } = image, good = readVideo(video)
    return good ? { ...still, video: good } : still
  }) }
}
export function transformImage(image: StudioImage, patch: Partial<StudioImage>): StudioImage {
  const next = { ...image, ...patch }, size = imageSize(next), old = imageSize(image)
  const scale = image.w / old.w, w = size.w * scale, h = size.h * scale
  return { ...next, x: image.x + (image.w - w) / 2, y: image.y + (image.h - h) / 2, w, h }
}
export function boardItems(board: ImageBoard): StudioItem[] {
  const items: StudioItem[] = [...board.images, ...(board.elements || [])]
  const order = new Map((board.order || []).map((id, index) => [id, index]))
  return items.sort((a, b) => Number(isFrame(b)) - Number(isFrame(a)) || (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9))
}
export function replaceItems(board: ImageBoard, items: StudioItem[]): ImageBoard {
  return { ...board, version: 2, images: items.filter(isImage), elements: items.filter((i): i is StudioElement => !isImage(i)), order: items.map(i => i.id) }
}
export function mapItems(board: ImageBoard, edit: (i: StudioItem) => StudioItem): ImageBoard {
  return replaceItems(board, boardItems(board).map(edit))
}
export const contains = (outer: Box, inner: Box): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w + .01 && inner.y + inner.h <= outer.y + outer.h + .01
/** A frame moves its currently contained layers; resizing changes only the export area. */
export function moveItems(board: ImageBoard, next: Map<string, Box>): ImageBoard {
  const items = boardItems(board), expanded = new Map(next)
  for (const frame of items.filter(isFrame)) {
    const rect = next.get(frame.id)
    if (!rect || frame.locked || (rect.x === frame.x && rect.y === frame.y)) continue
    for (const item of items) if (!isFrame(item) && !item.locked && !expanded.has(item.id) && contains(frame, item)) {
      expanded.set(item.id, { ...item, x: item.x + rect.x - frame.x, y: item.y + rect.y - frame.y })
    }
  }
  return mapItems(board, i => i.locked || !expanded.has(i.id) ? i : { ...i, ...expanded.get(i.id)! })
}
export function newElement(kind: StudioElement['kind'], name: string, x = 0, y = 0): StudioElement {
  return { id: crypto.randomUUID(), kind, name, x, y, w: kind === 'frame' ? 1080 : 320, h: kind === 'frame' ? 1080 : kind === 'text' ? 120 : 240,
    fill: kind === 'frame' ? '#ffffff' : kind === 'text' ? '#242424' : '#c9c4b8', stroke: '#242424', strokeWidth: 0, radius: 0,
    text: kind === 'text' ? name : '', fontSize: 40, fontFamily: 'sans-serif', bold: false, align: 'left' }
}
export function cloneItems(items: StudioItem[], dx = 32, dy = 32): StudioItem[] {
  return items.map(i => ({ ...i, id: crypto.randomUUID(), locked: false, x: i.x + dx, y: i.y + dy }))
}
export function reorderItems(board: ImageBoard, ids: string[], direction: 'front' | 'back' | 'up' | 'down'): ImageBoard {
  const items = boardItems(board), selected = new Set(ids)
  if (direction === 'front' || direction === 'back') {
    const a = items.filter(i => selected.has(i.id)), b = items.filter(i => !selected.has(i.id))
    return replaceItems(board, direction === 'front' ? [...b, ...a] : [...a, ...b])
  }
  const sign = direction === 'up' ? 1 : -1
  for (let i = sign === 1 ? items.length - 2 : 1; i >= 0 && i < items.length; i -= sign) {
    if (selected.has(items[i].id) && items[i + sign] && !selected.has(items[i + sign].id)) [items[i], items[i + sign]] = [items[i + sign], items[i]]
  }
  return replaceItems(board, items)
}
/** How many columns show these pictures largest in a w × h space. */
export function cardColumns(items: readonly { w: number; h: number }[], w: number, h: number, gap: number): number {
  let best = 1, area = -1
  for (let columns = 1; columns <= items.length; columns++) {
    const rows = Math.ceil(items.length / columns)
    const cw = Math.max(0, (w - gap * (columns - 1)) / columns), ch = Math.max(0, (h - gap * (rows - 1)) / rows)
    const sum = items.reduce((total, item) => { const z = Math.min(cw / item.w, ch / item.h); return total + item.w * item.h * z * z }, 0)
    if (sum > area) { best = columns; area = sum }
  }
  return best
}
