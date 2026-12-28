import { expect, it, vi } from 'vitest'
import { patchDbView } from '@amadeus-shared/db/schema'
import { propagateDbViewRename } from './dbViewRename'

const mocks = vi.hoisted(() => ({ write: vi.fn(), failed: vi.fn(), release: vi.fn() }))
vi.mock('@lcl/engine/contentStorageScope', () => ({ contentStorageKey: () => 'vault' }))
vi.mock('../plugins/pluginStore', () => ({ pluginNoteOwnership: () => () => false }))
vi.mock('../store/dbStore', () => ({ useDbStore: { getState: () => ({ flushAll: vi.fn() }) } }))
vi.mock('../store/pageStore', () => ({
  usePageStore: { getState: () => ({ vaultRoot: 'vault' }) },
  flushNoteForReplace: vi.fn(),
  holdLegacyForReplace: async (path: string) => ({ dirty: () => false, release: (wrote: boolean) => mocks.release(path, wrote) }),
}))
vi.mock('../unified/lifecycle', () => ({ announceUnifiedWrite: vi.fn(), hasDirtyUnifiedPath: () => false, holdUnifiedPath: vi.fn() }))
vi.mock('../unified/viewMemory', () => ({ readNoteLocked: () => false }))
vi.mock('../unified/writeSafety', () => ({ readDraft: () => null }))
vi.mock('./renameLinksToast', () => ({ toastRenameRewriteFailed: mocks.failed }))
vi.mock('../api', () => ({ amadeus: {
  listPages: async () => ['partial.md', 'next.md'],
  readTextFile: async (path: string) => path === 'partial.md' ? '![[A.db|Old]]\n![[B.db|Old]]' : '![[A.db|Old]]',
  readDatabase: async (_path: string, ref: string) => ref === 'B.db'
    ? { status: 'missing', reason: 'unknown' }
    : { status: 'ok', path: ref, data: { views: patchDbView([{ id: 'v', type: 'table', name: 'Old' }], 'v', { name: 'New' }) } },
  writeTextFile: mocks.write,
} }))

it('同一篇笔记有引用读失败时整篇跳过并报告，下一篇仍更新视图名', async () => {
  mocks.write.mockResolvedValue({ ok: true })
  await propagateDbViewRename('vault', 'A.db', 'v', 'Old')
  expect(mocks.failed).toHaveBeenCalledWith(['partial.md'])
  expect(mocks.write).toHaveBeenCalledOnce()
  expect(mocks.write).toHaveBeenCalledWith('next.md', '![[A.db|New]]', expect.anything())
  expect(mocks.release.mock.calls).toEqual([['partial.md', false], ['next.md', true]])
})
