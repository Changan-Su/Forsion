import { promises as fs, readFileSync } from 'node:fs'
import { expect, onTestFinished, vi } from 'vitest'

/** 进入 sync 时取内容，等真实刷盘完成再注入故障或改变提交条件。 */
export function watchTempSync(order?: string[]) {
  const synced = vi.fn<(file: string, bytes: Buffer) => void | Promise<void>>()
  const open = fs.open
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    const file = String(args[0])
    if (file.includes('.tmp-')) {
      if (order) {
        const write = handle.writeFile.bind(handle)
        const close = handle.close.bind(handle)
        handle.writeFile = async (...args) => { await write(...args); order.push('write') }
        handle.close = async () => { await close(); order.push('close') }
      }
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        const bytes = readFileSync(file)
        await sync()
        await synced(file, bytes)
        order?.push('sync')
      }
    }
    return handle
  })
  onTestFinished(() => { spy.mockRestore() })
  return synced
}

export async function expectSingleWindowsRename(file: string, write: () => Promise<unknown>) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
  const rename = vi.spyOn(fs, 'rename').mockImplementationOnce(async () => {
    await fs.writeFile(file, '{"external":true}')
    throw busy
  })
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await expect(write()).rejects.toMatchObject({ code: 'EBUSY' })
    expect(rename).toHaveBeenCalledOnce()
    expect(await fs.readFile(file, 'utf8')).toBe('{"external":true}')
  } finally {
    Object.defineProperty(process, 'platform', platform)
    rename.mockRestore()
  }
}
