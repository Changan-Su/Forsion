import { selectionOf, useImageStudio } from '../../stores/imageStudioStore'
import { boardItems, cloneItems, contains, isFrame, isImage, replaceItems, type StudioItem } from './model'
import { imageAttachment, renderBoard } from './files'
import { promptImageStudio } from './session'
import { translate } from '../../i18n'

// Session clipboard deliberately keeps original Blobs; no OS clipboard access or personal data read.
let clipboard: StudioItem[] = []
export function selectedItems(boardId: string | undefined, includeFrameContents = false): StudioItem[] {
  const state = useImageStudio.getState(), board = boardId ? state.boards[boardId] : undefined, selection = selectionOf(state, boardId)
  if (!board) return []
  const items = boardItems(board), frames = items.filter(i => selection.includes(i.id) && isFrame(i))
  return items.filter(i => selection.includes(i.id) || (includeFrameContents && !isFrame(i) && frames.some(frame => contains(frame, i))))
}
export function copySelection(boardId: string | undefined): void { clipboard = selectedItems(boardId, true) }
export function hasCopiedItems(): boolean { return clipboard.length > 0 }
export function pasteSelection(id: string | undefined, duplicate = false): void {
  const store = useImageStudio.getState()
  if (!id) return
  const copies = cloneItems(duplicate ? selectedItems(id, true) : clipboard)
  if (!copies.length) return
  store.update(id, b => replaceItems(b, [...boardItems(b), ...copies]))
  store.select(id, copies.map(i => i.id))
}
export function removeSelection(id: string | undefined): void {
  const store = useImageStudio.getState(), ids = new Set(selectionOf(store, id))
  if (!id) return
  store.update(id, b => replaceItems(b, boardItems(b).filter(i => i.locked || !ids.has(i.id))))
  store.select(id, [])
}
export async function referenceSelection(boardId: string | undefined): Promise<void> {
  const state = useImageStudio.getState(), board = boardId ? state.boards[boardId] : undefined, selection = selectionOf(state, boardId)
  if (!board) return
  const items = boardItems(board).filter(i => selection.includes(i.id) && !i.hidden)
  if (!items.length) return
  if (items.length > 8) throw new Error(translate('imageStudio.referenceLimit'))
  const attachments = items.every(isImage) ? await Promise.all(items.map(image => imageAttachment(image))) : await (async () => {
    const blob = await renderBoard(board, selection, { format: 'png', scale: 1, background: 'transparent', quality: .92 })
    // Reuse attachment bounding and PNG encoding for a composited frame/selection.
    const { makeImage } = await import('./files')
    return [await imageAttachment(await makeImage(blob, `${board.name}.png`, 'import'))]
  })()
  await promptImageStudio(board.id, translate('imageStudio.referencePrompt'), attachments)
}
