import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openTargetFs } from './targetFs'

const root = process.env.FORSION_SYNC_MEDIA_ROOT
const format = process.env.FORSION_SYNC_MEDIA_FORMAT
const detached = process.env.FORSION_SYNC_MEDIA_PHASE === 'detached'

describe.skipIf(process.platform !== 'win32' || !root)(`Windows ${format} folder target`, () => {
  const spec = { kind: 'folder', folder: { path: root! } } as const

  it.skipIf(detached)('creates exclusively, preserves existing bytes and removes temp files', async () => {
    const target = openTargetFs(spec, '')
    const link = vi.spyOn(fs, 'link')
    try {
      const created = await target.writeFile('首次.md', Buffer.from('first'), 0, undefined, null)
      expect(created.id).toBe((await target.stat('首次.md'))?.id)
      expect(link).toHaveBeenCalledTimes(1)
      if (format !== 'SMB') {
        const result = link.mock.results[0]
        expect(result.type).toBe('return')
        await expect(result.value).rejects.toMatchObject({ code: expect.any(String) })
      }
      await expect(target.writeFile('首次.md', Buffer.from('collision'), 0, undefined, null)).rejects.toThrow(/^cas-conflict/)
      expect(await fs.readFile(join(root!, '首次.md'), 'utf8')).toBe('first')
      expect(await fs.readdir(root!)).toEqual(['首次.md'])
    } finally {
      link.mockRestore()
    }
  })

  it('distinguishes a missing child and a detached root', async () => {
    const err = await openTargetFs(spec, 'missing-child').walk().catch((error) => error)
    expect(err.code).toBe(detached ? 'ENOENT' : 'TARGET_DIR_MISSING')
    if (detached) await expect(openTargetFs(spec, '').walk()).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
