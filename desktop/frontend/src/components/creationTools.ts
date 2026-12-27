// Host-owned surfaces exposed through the existing inline file boundary.
// The plugin supplies draft callbacks. Neither Studio imports the chat store.
import { lazyRetry } from '../lazyRetry'
import { codingInTangu } from '../spaceLanding'
import { chatCanvasAvailable as imageInTangu } from '../useCanvasEntry'
import { boardForSession, chatClips, chatWorks } from '../views/imageStudio/model'
import { MAX_ATTACHMENTS, TOTAL_B64_BUDGET } from './imageMarkupModel'

const canvas = () => import('../views/creation/CreationImages')
export const creationTools = {
  canvas, imageInTangu, codingInTangu, MAX_ATTACHMENTS, TOTAL_B64_BUDGET,
  Images: lazyRetry(canvas),
  PickEditor: lazyRetry(() => import('../views/creation/CanvasPickEditor')),
  Preview: lazyRetry(() => import('../views/creation/CreationPreview')),
  Source: lazyRetry(() => import('./CodeView')),
  // A chat's works (views/imageStudio/WorksView.tsx): which outputs count, putting them into the chat's project, selecting one.
  chatWorks, chatClips,
  collectWorks: async (...args: Parameters<typeof import('../views/imageStudio/collect').collectImages>) => (await import('../views/imageStudio/collect')).collectImages(...args),
  collectClips: async (...args: Parameters<typeof import('../views/imageStudio/collect').collectClips>) => (await import('../views/imageStudio/collect')).collectClips(...args),
  imageAttachment: async (...args: Parameters<typeof import('../views/imageStudio/files').imageAttachment>) => (await import('../views/imageStudio/files')).imageAttachment(...args),
  selectWork: async (sessionId: string, key: string) => (await import('../views/imageStudio/collect')).selectCollected(sessionId, key),
  hasWorks: async (sessionId: string) => {
    const { boards } = (await import('../stores/imageStudioStore')).useImageStudio.getState()
    return !!boardForSession(Object.values(boards), sessionId)?.images.some(image => !image.hidden)
  },
  read: async (path: string) => (await import('../views/coding/editorSession')).readStudioSource(path),
}
