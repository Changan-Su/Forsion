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

/** 写临时文件 → fsync → renameAtomic。不刷盘就 rename,断电 / 死机后可能留下长度还在、字节全是 0x00 的文件(magpie #1505)。
 *  tmp 由调用方给(watcher 按名字认自写临时文件),必须是不存在的唯一名:`wx` 独占创建,名字被占就抛 EEXIST、不碰那个文件。
 *  传入 publish 时，临时文件刷盘并关闭后由它负责最后核对和改名。改名成功返回 true，放弃返回 false。
 *  建出临时文件之后任何一步失败或放弃都清理临时文件，原文件不动。
 *  ponytail: 不 fsync 目录 —— 断电丢的是这次 rename,原位仍是上一份完整的。 */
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
