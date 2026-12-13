import { getView, useSpaceStore, WINDOW_SPACE_ID } from '@lcl/engine'
import { imageInTangu } from '../../spaceLanding'
import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import { translate } from '../../i18n'
import { imageBox, type StudioImage } from './model'
import { makeImage } from './files'
import { openTanguPage } from '../tanguPageNav'

type Input = { src: string; name: string }
export async function editChatImages(sessionId: string, inputs: Input[]): Promise<boolean> {
  if (!inputs.length || !imageInTangu()) return false
  const owner = useSpaceStore.getState().activeSpaceId
  try {
    const studio = useImageStudio.getState()
    const blobs = await Promise.all(
      inputs.map(async ({ src }) => {
        if (!/^(blob:|data:image\/)/i.test(src)) throw Error()
        return (await fetch(src)).blob()
      }),
    )
    if (!(await studio.refresh())) throw Error()
    // Scope the association to the source session and content, never a transient blob URL.
    const hashes = await Promise.all(
      blobs.map(async (blob) =>
        Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))).join('.'),
      ),
    )
    const key = 'chat-images:' + sessionId + ':' + hashes.join('/')
    const find = () => Object.values(useImageStudio.getState().boards).find((b) => b.collected.includes(key))
    const images: StudioImage[] = []
    if (!find())
      for (const [i, blob] of blobs.entries()) {
        const item = await makeImage(blob, inputs[i].name, 'import')
        images.push({ ...item, ...imageBox(item.width, item.height, images) })
      }
    if (!imageInTangu() || !getView('image-studio') || owner !== useSpaceStore.getState().activeSpaceId) return false
    let id = find()?.id
    if (!id) {
      id = studio.create(inputs[0].name.replace(/\.[^.]+$/, '') || translate('imageStudio.untitled'))
      studio.update(id, (b) => ({ ...b, images, order: images.map((i) => i.id), collected: [key] }), false)
    }
    if (WINDOW_SPACE_ID && WINDOW_SPACE_ID !== 'tangu') {
      await studio.flush()
      if (useImageStudio.getState().error || !window.tangu?.requestMainAction) throw Error()
      window.tangu.requestMainAction('open-studio-item', 'image:' + id)
      return true
    }
    studio.open(id)
    openTanguPage('image-studio')
    return true
  } catch {
    useApp.getState().toast(translate('viewer.canvasFailed'), true)
    return false
  }
}
