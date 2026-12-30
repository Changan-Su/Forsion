import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import { targetFor } from '../../components/InlineFiles'
import { translate } from '../../i18n'
import { boardForSession, type ClipOutput, type CollectedImage, type collectImageOutputs, type ImageBoard } from './model'
import { coverOf } from './clip'
import { makeImage } from './files'
import { centerCropForAspect } from './generation'
import './messages'

type Output = ReturnType<typeof collectImageOutputs>[number]
/** boardId '' = this chat has no project, or the saved projects could not be read (then `errors` says so). */
export interface Collected { boardId: string; errors: string[]; /** Some images failed a moment ago and were not asked for again this time. */ waiting?: boolean }

const find = (sessionId: string, boardId?: string) => {
  const { boards } = useImageStudio.getState()
  return boardId ? boards[boardId] : boardForSession(Object.values(boards), sessionId)
}
/** One collector per chat at a time in this window; the canvas and the chat both ask for it. */
const queue = new Map<string, Promise<Collected>>()
/** Files that could not be read. Asked again when the user retries or after a minute, not on every streamed word. */
const unreadable = new Map<string, number>()

/**
 * Put the images made in a chat into the chat's project. Works without a canvas on screen.
 * `name` creates the project when the chat has none yet; null only adds to an existing one. `boardId` names one
 * project when several are linked to the chat.
 */
export function collectImages(sessionId: string, outputs: readonly Output[], name: string | null, retry = false, boardId?: string): Promise<Collected> {
  return enqueue(sessionId, outputs, name, retry, boardId, imageOf)
}
/** The same for the clips shot in the chat: each goes in as its cover, with a reference to the ticket it plays from. */
export function collectClips(sessionId: string, clips: readonly ClipOutput[], name: string | null, retry = false): Promise<Collected> {
  return enqueue(sessionId, clips, name, retry, undefined, async clip => {
    const { blob, blank } = await coverOf(sessionId, clip)
    const image = await makeImage(blob, clip.name, 'generated')
    return () => ({ key: clip.key, image: { ...image, prompt: clip.prompt, video: { ticket: clip.ticket, index: clip.index, ...(blank ? { blank: true as const } : {}) } } })
  })
}

/** Reads one output. What it resolves to runs only once the account is known to be the same. */
type Read<T> = (output: T, sessionId: string, board: ImageBoard | undefined) => Promise<() => CollectedImage>
function enqueue<T extends { key: string }>(sessionId: string, outputs: readonly T[], name: string | null, retry: boolean, boardId: string | undefined, read: Read<T>): Promise<Collected> {
  const board = find(sessionId, boardId)
  if (!outputs.length || (board && outputs.every(output => board.collected.includes(output.key)))) return Promise.resolve({ boardId: board?.id || '', errors: [] })
  const task = (queue.get(sessionId) || Promise.resolve()).then(() => run(sessionId, outputs, name, retry, boardId, read))
    .catch((e): Collected => ({ boardId: '', errors: [String(e)] }))
  queue.set(sessionId, task)
  void task.then(() => { if (queue.get(sessionId) === task) queue.delete(sessionId) })
  return task
}

/** Select the image an output became. False = the chat has no project, or the user took the image off it. */
export function selectCollected(sessionId: string, key: string): boolean {
  const board = find(sessionId), image = board?.images.find(item => item.sourceKey === key && !item.hidden)
  if (!board || !image) return false
  useImageStudio.getState().select(board.id, [image.id])
  return true
}

const imageOf: Read<Output> = async (output, sessionId, board) => {
  const app = useApp.getState()
  const mode = app.configBySession[output.file.sourceSessionId || sessionId]?.execMode || 'sandbox'
  const data = await targetFor(output.file, app.cfg, sessionId, mode).load()
  if (!data || 'tooLarge' in data) throw new Error(output.file.name)
  const blob = new Blob([data.bytes as BlobPart], { type: data.mimeType || output.file.mime })
  const image = await makeImage(blob, output.file.name, 'generated')
  return () => {
    const placement = board ? useImageStudio.getState().takeGeneration(board.id, sessionId) : undefined
    const crop = placement ? centerCropForAspect(image.width, image.height, placement.aspect) : undefined
    return { key: output.key, image: {
      ...image, prompt: output.prompt, ...(crop ? { crop } : {}), ...(placement?.sourceIds[0] ? { parentId: placement.sourceIds[0] } : {}),
    }, ...(placement ? { box: { x: placement.x, y: placement.y, w: placement.w, h: placement.h } } : {}) }
  }
}

async function run<T extends { key: string }>(sessionId: string, outputs: readonly T[], name: string | null, retry: boolean, target: string | undefined, read: Read<T>): Promise<Collected> {
  // The account can change while a file loads: keep writing to the store this started with.
  const studio = useImageStudio.getState()
  if (!studio.ready) await studio.hydrate()
  if (studio.collect !== useImageStudio.getState().collect) return { boardId: '', errors: [] }
  const state = useImageStudio.getState()
  if (!state.ready) return { boardId: '', errors: [state.error || 'IMAGE_STUDIO_UNAVAILABLE'] }
  const board = find(sessionId, target)
  if (!board && name === null) return { boardId: '', errors: [] }
  const missing = outputs.filter(output => !board?.collected.includes(output.key))
  if (!missing.length) return { boardId: board?.id || '', errors: [] }
  const errors: string[] = [], additions: CollectedImage[] = []
  let waiting = false
  for (const output of missing) {
    const key = sessionId + '\n' + output.key
    if (!retry && Date.now() - (unreadable.get(key) || 0) < 60_000) { waiting = true; continue }
    try {
      const ready = await read(output, sessionId, board)
      if (studio.collect !== useImageStudio.getState().collect) return { boardId: '', errors: [] }
      additions.push(ready())
      unreadable.delete(key)
    } catch (e) { unreadable.set(key, Date.now()); errors.push(String(e)) }
  }
  if (!additions.length) return { boardId: board?.id || '', errors, waiting }
  const boardId = await studio.collect(sessionId, name === null ? null : name.trim() || translate('imageStudio.untitled'), additions, target)
  if (!boardId) errors.push(useImageStudio.getState().error || 'IMAGE_STUDIO_UNAVAILABLE')
  return { boardId, errors, waiting }
}
