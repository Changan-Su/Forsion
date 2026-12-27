import { chatCanvasAvailable } from '../../useCanvasEntry'
import { setActiveSpace, getView, useSpaceStore, WINDOW_SPACE_ID } from '@lcl/engine'
import { imageInTangu } from '../../spaceLanding'
import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import { translate } from '../../i18n'
import { imageBox, type StudioImage } from './model'
import { makeImage } from './files'
import { openTanguPage } from '../tanguPageNav'

type Input = { src: string; name: string }
export async function chatImageKey(sid: string, blobs: Blob[]) {
  const hashes = await Promise.all(blobs.map(async blob =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))).join('.')))
  return 'chat-images:' + sid + ':' + hashes.join('/')
}

export async function editChatImages(sessionId: string, inputs: Input[]): Promise<boolean> {
  return openChatBoard(sessionId, inputs)
}

export async function saveChatCanvas(sid: string, images: StudioImage[], active: () => boolean) {
  return openChatBoard(sid, { images, active })
}

/** Open a project in Image Studio, in the main window when this one is detached. */
export async function openStudioProject(id: string, selected?: string[]): Promise<void> {
  const studio = useImageStudio.getState()
  if (WINDOW_SPACE_ID && WINDOW_SPACE_ID !== 'tangu') {
    await studio.flush()
    if (useImageStudio.getState().error || !window.tangu?.requestMainAction) throw Error(useImageStudio.getState().error || 'IMAGE_STUDIO_UNAVAILABLE')
    window.tangu.requestMainAction('open-studio-item', 'image:' + id)
    return
  }
  studio.open(id)
  if (selected) studio.select(id, selected)
  if (imageInTangu()) openTanguPage('image-studio')
  else setActiveSpace('image-studio')
}

async function openChatBoard(sessionId: string, source: Input[] | { images: StudioImage[]; active(): boolean }): Promise<boolean> {
  const inputs = Array.isArray(source) ? source : source.images
  if (!inputs.length || !chatCanvasAvailable()) return false
  const owner = useSpaceStore.getState().activeSpaceId
  try {
    const studio = useImageStudio.getState()
    const blobs = !Array.isArray(source) ? source.images.map(i => i.blob) : await Promise.all(
      source.map(async ({ src }) => {
        if (!/^(blob:|data:image\/)/i.test(src)) throw Error()
        return (await fetch(src)).blob()
      }),
    )
    if (!(await studio.refresh())) throw Error()
    let key = await chatImageKey(sessionId, blobs)
    // A changed layout is a separate version. Never overwrite an already collected board.
    const canvas = Array.isArray(source) ? undefined : source
    if (canvas) {
      const layout = (i: StudioImage) => [i.x, i.y, i.w, i.h, i.rotation ?? 0, i.flipX ?? false, i.brightness]
      const original: StudioImage[] = []
      for (const item of canvas.images) original.push({ ...item, ...imageBox(item.width, item.height, original), rotation: 0, flipX: false, brightness: 100 })
      const snapshot = JSON.stringify(canvas.images.map(layout))
      if (snapshot !== JSON.stringify(original.map(layout))) key += ':' + snapshot
    }
    const find = () => Object.values(useImageStudio.getState().boards).find((b) => b.collected.includes(key))
    const images: StudioImage[] = canvas?.images ?? []
    if (!canvas && !find())
      for (const [i, blob] of blobs.entries()) {
        const item = await makeImage(blob, inputs[i].name, 'import')
        images.push({ ...item, ...imageBox(item.width, item.height, images) })
      }
    if (studio.create !== useImageStudio.getState().create || (canvas && !canvas.active()) || !chatCanvasAvailable() || !getView('image-studio') || owner !== useSpaceStore.getState().activeSpaceId) return false
    let id = find()?.id
    if (!id) {
      id = studio.create(inputs[0].name.replace(/\.[^.]+$/, '') || translate('imageStudio.untitled'))
      studio.update(id, (b) => ({ ...b, images, order: images.map((i) => i.id), collected: [key] }), false)
    }
    await openStudioProject(id)
    return true
  } catch {
    useApp.getState().toast(translate('viewer.canvasFailed'), true)
    return false
  }
}
