import { promises as fs } from 'node:fs'

/** Windows readers/virus scanners can briefly deny replacement of an open file.
 * Retry the same atomic rename; never unlink the destination or fall back to copy. */
export async function renameAtomic(from: string, to: string, platform: NodeJS.Platform = process.platform, rename = fs.rename, pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))): Promise<void> {
  const delays = [20, 50, 100, 200]
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return }
    catch (error: any) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || attempt >= delays.length) throw error
      await pause(delays[attempt])
    }
  }
}

type Publish = (tmp: string, destination: string) => Promise<boolean>

/** 其他进程也能写目标时，重试可能覆盖首次改名失败后写入的新内容。 */
export const renameOnce: Publish = async (tmp, destination) => {
  await fs.rename(tmp, destination)
  return true
}

/** Windows 刷盘需要可写句柄，打开副本时不能截断。 */
export async function syncCopiedFile(file: string): Promise<void> {
  const handle = await fs.open(file, process.platform === 'win32' ? 'r+' : 'r')
  try { await handle.sync() } finally { await handle.close() }
}

/** 临时文件用 wx 独占创建。调用方提供的名字要能让文件监听器认出自写，重名时抛 EEXIST。
 *  写完后先刷盘再关闭，避免断电后留下长度正常、内容全零的文件。父目录不刷盘，最近一次改名仍可能丢失。
 *  默认用 renameAtomic。传入 publish 时由它负责最后核对和改名，改名成功必须返回 true，放弃则返回 false。
 *  失败或放弃时尽力清理本次创建的临时文件。 */
export function writeFileDurable(abs: string, tmp: string, data: string | Uint8Array): Promise<void>
export function writeFileDurable(abs: string, tmp: string, data: string | Uint8Array, publish: Publish): Promise<boolean>
export async function writeFileDurable(abs: string, tmp: string, data: string | Uint8Array, publish?: Publish): Promise<void | boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined = await fs.open(tmp, 'wx') // 在 try 外:没建成就没有要清的
  let committed = false
  try {
    await handle.writeFile(data)
    await handle.sync()
    const closing = handle; handle = undefined; await closing.close() // close 报错时也不能再关一次
    if (publish) {
      committed = await publish(tmp, abs)
      return committed
    }
    await renameAtomic(tmp, abs)
    committed = true
  } finally {
    if (handle) await handle.close().catch(() => {})
    if (!committed) await fs.rm(tmp, { force: true }).catch(() => {})
  }
}
