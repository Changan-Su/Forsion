import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openChatDirectory } from './chatDirectory'

it('only sends existing local directories to the file manager', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'chat 项目.v1-'))
  try {
    const open = vi.fn().mockResolvedValue('')
    for (const path of ['relative', 'file:///somewhere', '\\\\server\\share', '//server/share', '\\\\?\\C:\\', folder + '\0', join(folder, 'missing')]) {
      expect(await openChatDirectory(path, open)).toBe('unavailable')
    }
    for (const name of ['LICENSE', '报告.txt', 'script.cmd']) {
      const file = join(folder, name)
      await writeFile(file, 'test')
      expect(await openChatDirectory(file, open)).toBe('file')
    }
    expect(open).not.toHaveBeenCalled()
    expect(await openChatDirectory(folder, open)).toBe('opened')
    expect(open).toHaveBeenCalledWith(await realpath(folder) + sep)
    open.mockResolvedValue('failed')
    expect(await openChatDirectory(folder + sep, open)).toBe('unavailable')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
