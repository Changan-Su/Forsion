import { afterEach, expect, it, vi } from 'vitest'
import { HttpError } from '../../../web/src/amadeus/cloudHttp'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { folderUploadKey, importToFolder, importToPage, useFolderUploads } from './amadeusImport'
import { forgetUpload, retryUpload, useUploads } from './services/uploads'

const fixture = vi.hoisted(() => ({
  saveAttachment: vi.fn(),
  attachmentUploadLimit: vi.fn(),
  notify: vi.fn(),
  page: { vaultSurface: 'online' as const, vaultRoot: 'cloud://a', activePage: 'note.md', insertBlockAfter: () => null },
}))

vi.mock('@amadeus/api', () => ({
  amadeus: { saveAttachment: fixture.saveAttachment, attachmentUploadLimit: fixture.attachmentUploadLimit },
}))
vi.mock('@amadeus/store/pageStore', () => ({ usePageStore: { getState: () => fixture.page } }))
vi.mock('@amadeus/store/uiStore', () => ({ useUiStore: { getState: () => ({ notify: fixture.notify }) } }))
vi.mock('@amadeus/lib/attachments', () => ({
  getAttachmentPrefs: async () => ({ opts: { mode: 'same', folder: '' }, preview: false }),
}))

const MiB = 1024 * 1024
const attachment = () => new File([new Uint8Array(6 * MiB)], 'document.pdf')

afterEach(() => {
  fixture.page.vaultRoot = 'cloud://a'
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('sends a 6 MiB attachment to the open online vault even when the old mirror reports 5 MiB', async () => {
  vi.stubGlobal('window', { amadeusSync: { get: async () => ({ maxFileBytes: 5 * MiB }) } })
  fixture.saveAttachment.mockResolvedValue({ pageRel: 'document.pdf', base: 'document.pdf' })

  await importToPage([attachment()], 'note.md')

  expect(fixture.saveAttachment).toHaveBeenCalledOnce()
  expect(fixture.saveAttachment.mock.calls[0][2]).toHaveLength(6 * MiB)
})

it('uses the limit returned by the actual upload when the online vault rejects a file', async () => {
  vi.stubGlobal('window', {})
  fixture.saveAttachment.mockRejectedValue(new HttpError(413, { code: 'TOO_LARGE', maxBytes: 5 * MiB }))

  await importToPage([attachment()], 'note.md')

  expect(fixture.notify).toHaveBeenLastCalledWith(expect.stringContaining('5 MB'))
})

it('leaves an oversized attachment unread when the current vault confirms its limit', async () => {
  fixture.attachmentUploadLimit.mockResolvedValue(5 * MiB)
  const file = attachment()
  const read = vi.spyOn(file, 'arrayBuffer')

  await importToPage([file], 'note.md')

  expect(read).not.toHaveBeenCalled()
  expect(fixture.saveAttachment).not.toHaveBeenCalled()
  expect(fixture.notify).toHaveBeenLastCalledWith(expect.stringContaining('5 MB'))
})

it('reports full vault capacity separately from the attachment limit', async () => {
  fixture.saveAttachment.mockRejectedValue(new HttpError(413, { code: 'VAULT_FULL', maxBytes: 1024 * MiB }))

  await importToPage([attachment()], 'note.md')

  expect(fixture.notify).toHaveBeenLastCalledWith(expect.stringContaining('智库容量已满'))
})

it('keeps a root upload in its original vault and refuses retry after a vault switch', async () => {
  fixture.saveAttachment.mockRejectedValueOnce(new HttpError(413, { code: 'TOO_LARGE', maxBytes: 5 * MiB }))
  const key = folderUploadKey(vaultScopeKey(fixture.page), '')
  const importing = importToFolder([attachment()], '')
  const id = await vi.waitFor(() => {
    const [uploadId] = useFolderUploads.getState()[key] ?? []
    expect(useUploads.getState()[uploadId]?.phase).toBe('failed')
    return uploadId
  })
  try {
    fixture.page.vaultRoot = 'cloud://b'
    expect(useFolderUploads.getState()[folderUploadKey(vaultScopeKey(fixture.page), '')]).toBeUndefined()
    retryUpload(id)
    await vi.waitFor(() => expect(useUploads.getState()[id]?.error).toContain('智库已切换'))
    expect(fixture.saveAttachment).toHaveBeenCalledOnce()
  } finally {
    forgetUpload(id)
    await importing
  }
})
