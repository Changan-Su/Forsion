import { cleanVideos, isImageBoard, type ImageBoard } from './model'

// A database handle belongs to exactly one account. Never fall back to a device
// database if mobile account identification failed.
export function boardStorage(scope: string | null | undefined) {
  let database: Promise<IDBDatabase> | undefined
  function open(): Promise<IDBDatabase> {
    return database ??= new Promise((resolve, reject) => {
      if (scope === null) { reject(new Error('Image Studio account unavailable')); return }
      const request = indexedDB.open(scope === undefined ? 'forsion-image-studio' : 'forsion-image-studio:' + scope, 1)
      request.onupgradeneeded = () => request.result.createObjectStore('boards', { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => { database = undefined; reject(request.error) }
      request.onblocked = () => { database = undefined; reject(new Error('Image Studio storage is blocked by another window')) }
    })
  }
  async function loadBoards(): Promise<ImageBoard[]> {
    const db = await open()
    return new Promise((resolve, reject) => {
      const request = db.transaction('boards').objectStore('boards').getAll()
      request.onsuccess = () => {
        if (!request.result.every(isImageBoard)) { reject(new Error('Image Studio contains an unreadable project')); return }
        resolve(request.result.map(cleanVideos))
      }
      request.onerror = () => reject(request.error)
    })
  }
  async function saveBoard(board: ImageBoard, expected: number | undefined): Promise<void> {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('boards', 'readwrite')
      // Compare inside the same transaction as the write. A competing window
      // cannot commit between these operations, even when both tabs had focus.
      const store = tx.objectStore('boards')
      const read = store.get(board.id)
      read.onsuccess = () => {
        const prior = read.result
        if (prior === undefined ? expected !== undefined : !isImageBoard(prior) || prior.updatedAt !== expected) {
          reject(new Error('IMAGE_BOARD_CONFLICT'))
          tx.abort()
          return
        }
        store.put(board)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error || new Error('Image Studio save was interrupted'))
    })
  }
  return { loadBoards, saveBoard }
}
export const { loadBoards, saveBoard } = boardStorage(undefined)
