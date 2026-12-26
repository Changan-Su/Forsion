import { promises as fs } from 'node:fs'
import { onTestFinished, vi } from 'vitest'

/** 在真实刷盘完成、调用方拿到结果前注入故障或改变提交条件。 */
export function watchTempSync() {
  const synced = vi.fn<(file: string) => void>()
  const open = fs.open
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    const file = String(args[0])
    if (args[1] === 'wx' && file.includes('.tmp-')) {
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        synced(file)
      }
    }
    return handle
  })
  onTestFinished(() => { spy.mockRestore() })
  return synced
}
