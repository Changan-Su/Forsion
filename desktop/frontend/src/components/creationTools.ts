// Host-owned surfaces exposed through the existing inline file boundary.
// The plugin supplies draft callbacks. Neither Studio imports the chat store.
import { lazyRetry } from '../lazyRetry'
import { codingInTangu } from '../spaceLanding'
import { chatCanvasAvailable as imageInTangu } from '../useCanvasEntry'
import { MAX_ATTACHMENTS, TOTAL_B64_BUDGET } from './imageMarkupModel'

const canvas = () => import('../views/creation/CreationImages')
export const creationTools = {
  canvas, imageInTangu, codingInTangu, MAX_ATTACHMENTS, TOTAL_B64_BUDGET,
  Images: lazyRetry(canvas),
  PickEditor: lazyRetry(() => import('../views/creation/CanvasPickEditor')),
  Preview: lazyRetry(() => import('../views/creation/CreationPreview')),
  Source: lazyRetry(() => import('./CodeView')),
  read: async (path: string) => (await import('../views/coding/editorSession')).readStudioSource(path),
}
