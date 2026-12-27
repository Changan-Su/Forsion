import { beforeEach, expect, it, vi } from 'vitest'
import { canTransfer, clearNoteClip, markNotes, pasteNotes, topEntries, useNoteClipboard } from './noteClipboard'

const h = vi.hoisted(() => ({
  state: { vaultRoot: '/vault', vaultSurface: 'local', folders: ['Dest'], pages: ['A.md','B.md'], files: [],
    refreshStructure: vi.fn(), syncFdParentsOf: vi.fn() },
  transfer: vi.fn(), release: vi.fn(), remap: vi.fn(), flush: vi.fn(), toast: vi.fn(),
}))
vi.mock('@amadeus/api', () => ({ amadeus: { transferEntry: h.transfer } }))
vi.mock('@amadeus/store/pageStore', () => ({
  usePageStore: { getState: () => h.state }, flushAllScopes: h.flush, remapScopePaths: h.remap, holdNotePath: async () => h.release,
}))
vi.mock('./stores/appStore', () => ({ useApp: { getState: () => ({ toast: h.toast }) } }))
beforeEach(() => {
  vi.clearAllMocks()
  clearNoteClip()
  h.state.vaultSurface = 'local'
  h.state.vaultRoot = '/vault'
  h.transfer.mockImplementation(async ({ mode, source, dest }) => {
    if (mode === 'inspect') return { stamp: 's', folder: false, children: source === 'A.md', paths: [] }
    if (source === 'B.md') throw Error('Missing')
    return { paths: [[source, dest + '/' + source], ['A.fd', dest + '/A.fd']] }
  })
})
it('normalizes parent-child selections, including note sidecars', () => {
  expect(topEntries(['A.fd/n.md','A.md','A.md','f/x.md','f','ff/x.md'])).toEqual(['A.md','f','ff/x.md'])
})
it('does not move on cut and consumes only successful entries, handing off both editor paths', async () => {
  await markNotes(['A.md', 'B.md'], 'cut')
  expect(h.transfer.mock.calls.map(([r]) => r.mode)).toEqual(['inspect','inspect'])
  await pasteNotes('Dest')
  expect(h.flush).toHaveBeenCalledWith(true)
  expect(h.remap.mock.calls).toEqual([['A.md','Dest/A.md','file'],['A.fd','Dest/A.fd','prefix']])
  expect(h.release.mock.calls).toEqual([['Dest/A.md'],['Dest/A.fd'],[null]])
  expect(useNoteClipboard.getState().clip?.items.map(i => i.source)).toEqual(['B.md'])
  await pasteNotes('Dest')
  expect(h.transfer).toHaveBeenCalledTimes(5)
})
it('retains copied entries and ignores a stale menu after cancellation', async () => {
  await markNotes(['A.md'], 'copy')
  const clip = useNoteClipboard.getState().clip
  await pasteNotes('Dest')
  expect(useNoteClipboard.getState().clip).toBe(clip)
  clearNoteClip()
  await pasteNotes('Dest', clip)
  expect(h.transfer).toHaveBeenCalledTimes(2)
  expect(h.remap).not.toHaveBeenCalled()
})
it('rejects a different root, a shared surface, and a failed save barrier', async () => {
  await markNotes(['A.md'], 'cut')
  h.state.vaultRoot = '/other'
  await pasteNotes('Dest')
  h.state.vaultRoot = '/vault'
  h.state.vaultSurface = 'shared'
  expect(canTransfer()).toBe(false)
  await pasteNotes('Dest')
  h.state.vaultSurface = 'local'
  h.flush.mockRejectedValueOnce(Error('Unsaved changes'))
  await pasteNotes('Dest')
  expect(h.transfer).toHaveBeenCalledTimes(1)
  expect(useNoteClipboard.getState().clip?.items).toHaveLength(1)
})
it('reports unavailable entries before returning the remaining move selection', async () => {
  h.transfer.mockRejectedValueOnce(Error('missing'))
  const clip = await markNotes(['B.md', 'A.md'], 'cut', false, '/vault', true)
  expect(clip?.items.map(i => i.source)).toEqual(['A.md'])
  expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('B.md'), true)
})
