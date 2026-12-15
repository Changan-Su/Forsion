import { expect, it, vi } from 'vitest'
import { requireVaultEntry } from './requireVaultEntry'

it('opens ordinary notes with attachments in the vault and refreshes once for newly saved notes', async () => {
  const index = { vaultRoot: 'vault', pages: ['Notes/One.md'], files: ['Docs.pdf'], refreshStructure: vi.fn(async () => { index.pages.push('New.md') }) }
  expect(await requireVaultEntry('Notes\\One.md', () => index)).toBe('Notes/One.md')
  expect(await requireVaultEntry('Docs.pdf', () => index)).toBe('Docs.pdf')
  expect(index.refreshStructure).not.toHaveBeenCalled()
  expect(await requireVaultEntry('New.md', () => index)).toBe('New.md')
  expect(index.refreshStructure).toHaveBeenCalledTimes(1)
  await expect(requireVaultEntry('Missing.md', () => index)).rejects.toThrow('no such file')
})

it('rejects a result from a different vault', async () => {
  const index = { vaultRoot: 'A', pages: [] as string[], files: [], refreshStructure: async () => {} }
  let current = index
  index.refreshStructure = async () => { current = { ...index, vaultRoot: 'B', pages: ['New.md'] } }
  await expect(requireVaultEntry('New.md', () => current)).rejects.toThrow('vault changed')
})
