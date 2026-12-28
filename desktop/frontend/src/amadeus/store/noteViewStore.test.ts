import { expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { PageProps } from '@amadeus-shared/ipc'
import { usePageStore } from './pageStore'
import { useNoteViewStore } from './noteViewStore'

vi.mock('./pageStore', async () => {
  const { createStore } = await import('zustand/vanilla')
  return { usePageStore: createStore(() => ({ vaultRoot: null, onlineVault: null })) }
})
vi.mock('../unified/lifecycle', () => ({}))
vi.mock('../../i18n', () => ({}))
vi.mock('../api', () => ({ amadeus: { listPageProps: (folder: string) => read(folder) } }))

const read = vi.fn<(folder: string) => Promise<PageProps[]>>()
const { load, refresh } = useNoteViewStore.getState()
const view = (folder: string) => useNoteViewStore.getState().folders[folder]
const rows = (title: string) => [{ path: 'x.md', title, fm: {} }]
const folders = fc.constantFrom('', 'One', 'One/Two', '笔记', '__proto__')
let vault = 0
function switchVault() {
  usePageStore.setState({ vaultRoot: 'vault-' + ++vault, onlineVault: null })
  read.mockReset()
}
function deferRead() {
  let settle!: (title: string | null) => void
  const value = new Promise<PageProps[]>((resolve, reject) => {
    settle = title => title == null ? reject(new Error('offline')) : resolve(rows(title))
  })
  read.mockReturnValueOnce(value)
  return settle
}

it('concurrent views perform a single scan per folder, retry failures and keep loaded results', async () => {
  await fc.assert(fc.asyncProperty(fc.array(folders, { minLength: 2, maxLength: 36 }), async paths => {
    switchVault()
    read.mockRejectedValueOnce(new Error('offline')).mockImplementation(async folder => rows(folder))
    await Promise.all([...paths, ...paths].map(load))
    const unique = [...new Set(paths)]
    expect(read.mock.calls.map(([folder]) => folder)).toEqual(unique)
    expect(view(paths[0]).status).toBe('error')
    await Promise.all([...paths, ...paths].map(load))
    expect(read).toHaveBeenCalledTimes(unique.length + 1)
    for (const folder of unique) expect(view(folder)).toEqual({ status: 'ok', props: rows(folder) })
  }), { seed: 121216, numRuns: 50 })
})

it('a late scan or failure cannot overwrite an explicit refresh', async () => {
  await fc.assert(fc.asyncProperty(folders, fc.boolean(), fc.boolean(), async (folder, fail, newerFirst) => {
    switchVault()
    const old = deferRead()
    const latest = deferRead()
    const pending = load(folder)
    await Promise.resolve()
    const updated = refresh(folder)
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(2)
    if (newerFirst) { latest('new'); await updated }
    old(fail ? null : 'stale')
    await Promise.resolve()
    if (!newerFirst) {
      expect(view(folder).status).toBe('loading')
      latest('new')
    }
    await Promise.all([pending, updated])
    expect(view(folder)).toEqual({ status: 'ok', props: rows('new') })
  }), { seed: 121217, numRuns: 32 })
})

it('f93c9a016 • scans and their cleanup never leak between vaults or accounts', async () => {
  await fc.assert(fc.asyncProperty(folders, fc.boolean(), fc.boolean(), async (folder, account, fail) => {
    switchVault()
    const old = deferRead()
    const fresh = deferRead()
    const pending = load(folder)
    await Promise.resolve()
    if (account) {
      usePageStore.setState({ onlineVault: { kind: 'online', account: 'other', libraryId: 'x', vaultId: 'x', prefix: 'x/', name: 'x' } })
    } else usePageStore.setState({ vaultRoot: 'other' })
    const next = load(folder)
    old(fail ? null : 'previous')
    await pending
    const another = load(folder)
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(2)
    fresh('current')
    await Promise.all([next, another])
    expect(view(folder)).toEqual({ status: 'ok', props: rows('current') })
  }), { seed: 121218, numRuns: 32 })
})

it('registers the read before notifying synchronous subscribers', async () => {
  switchVault()
  read.mockResolvedValue(rows('one'))
  let again: Promise<void> | undefined
  const off = useNoteViewStore.subscribe(() => {
    off()
    again = Promise.all(Array.from({ length: 99 }, () => load(''))).then(() => {})
  })
  await Promise.all([load(''), again])
  expect(read).toHaveBeenCalledTimes(1)
  expect(view('').status).toBe('ok')
})

it('deletes several notes one at a time, the open one last, and rescans once', async () => {
  switchVault()
  const log: string[] = []
  read.mockImplementation(async folder => { log.push('scan'); return rows(folder) })
  usePageStore.setState({ activePage: 'n/a.fd/sub.md', deletePage: async (path: string) => {
    log.push(`start ${path}`); await Promise.resolve(); log.push(`end ${path}`)
  } } as never)
  await useNoteViewStore.getState().deleteNotes('n', ['n/a.md', 'n/b.md', 'n/c.md'])
  expect(log).toEqual(['n/b.md', 'n/c.md', 'n/a.md'].flatMap(p => [`start ${p}`, `end ${p}`]).concat('scan'))
})
