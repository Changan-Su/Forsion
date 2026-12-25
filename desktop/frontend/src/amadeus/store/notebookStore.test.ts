import { beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { readNotebook } from '@amadeus-shared/notebook'
import { readBoard } from '@amadeus-shared/excalidraw/board'
import { withSceneJson } from '@amadeus-shared/excalidraw/format'

const PATH = '课/生物.notebook.md'
const DIR = '课/生物.notebook.fd'
const PAPER = { paper: 'A4', landscape: false, gridH: 32, gridV: 0, pattern: null } as const

const h = vi.hoisted(() => ({ disk: new Map<string, string>(), log: [] as string[], fail: null as null | ((op: string, p: string) => boolean), external: [] as ((p: string) => void)[], gone: [] as ((f: string, k: 'file' | 'prefix', t: string | null) => void)[], before: null as null | (() => void) }))

vi.mock('./pageStore', () => {
  const state = { vaultRoot: '/vault', files: [] as string[], refreshStructure: async () => {} }
  return {
    onNotePathGone: (f: (typeof h.gone)[number]) => { h.gone.push(f); return () => {} },
    usePageStore: { getState: () => state, subscribe: () => () => {} },
    trashVaultFiles: async (paths: string[]) => { for (const p of paths) { h.log.push(`trash ${p}`); if (!h.fail?.('trash', p)) h.disk.delete(p) } },
  }
})

let usePageStore: { getState(): { vaultRoot: string } }
const setup = async () => {
  vi.resetModules()
  h.disk.clear(); h.log.length = 0; h.external.length = 0; h.gone.length = 0; h.fail = null; h.before = null
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size } })
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    onExternalChange: (f: (p: string) => void) => { h.external.push(f); return () => {} },
    readTextFile: async (p: string) => { if (h.fail?.('read', p)) throw new Error('EIO'); return h.disk.get(p) ?? null },
    writeTextFile: async (p: string, text: string, o: { create?: boolean; base?: string; expectedRoot?: string } = {}) => {
      h.before?.()
      if (o.expectedRoot !== undefined && o.expectedRoot !== usePageStore.getState().vaultRoot) throw new Error('Vault changed')
      if (h.fail?.('write', p)) throw new Error('ENOSPC')
      const cur = h.disk.get(p)
      if (o.create && cur !== undefined) return { ok: false, current: cur }
      if (o.base !== undefined && (cur === undefined || textFingerprint(cur) !== o.base)) return { ok: false, current: cur ?? null }
      h.disk.set(p, text)
      h.log.push(`write ${p}`)
      return { ok: true }
    },
    readDrawing: async (p: string) => (h.disk.has(p) ? { status: 'ok', path: p, source: h.disk.get(p) } : { status: 'missing' }),
    writeDrawing: async (p: string, text: string, base: string) => { if (h.fail?.('ink', p)) throw new Error('ENOSPC'); if (textFingerprint(h.disk.get(p)!) !== base) return { ok: false, current: h.disk.get(p) }; h.disk.set(p, text); return { ok: true } },
  } })
  usePageStore = (await import('./pageStore')).usePageStore as unknown as typeof usePageStore
  usePageStore.getState().vaultRoot = '/vault'
  const m = await import('./notebookStore')
  const draw = (await import('./drawingStore')).useDrawStore
  expect(await m.createNotebookFiles(PATH, PAPER)).toBe('ok')
  return { ...m, draw, pages: () => readNotebook(h.disk.get(PATH)!)!, book: () => m.useNotebooks.getState() }
}
let s: Awaited<ReturnType<typeof setup>>
beforeEach(async () => { s = await setup() })

it('writes the first page before the directory that lists it', () => {
  const [file] = s.pages()
  expect(h.log).toEqual([`write ${DIR}/${file}`, `write ${PATH}`])
  expect(readBoard(h.disk.get(`${DIR}/${file}`)!)).toMatchObject({ paper: 'A4', gridH: 32 })
})

it('never takes over a name that is in use, and leaves no page behind', async () => {
  const before = [...h.disk.keys()]
  expect(await s.createNotebookFiles(PATH, PAPER)).toBe('exists')
  h.fail = (op, p) => op === 'write' && p.endsWith('化学.notebook.md')
  expect(await s.createNotebookFiles('课/化学.notebook.md', PAPER)).toBe('failed')
  expect([...h.disk.keys()]).toEqual(before)
})

it('adds pages after a page, in front, and at the end', async () => {
  const [one] = s.pages()
  const end = await s.addPage(PATH, PAPER)
  const front = await s.addPage(PATH, PAPER, null)
  const mid = await s.addPage(PATH, PAPER, one)
  expect(s.pages()).toEqual([front, one, mid, end])
  expect(s.book().books[PATH].pages).toEqual(s.pages())
})

it('two adds at once both end up in the directory', async () => {
  const [a, b] = await Promise.all([s.addPage(PATH, PAPER), s.addPage(PATH, PAPER)])
  expect(s.pages()).toHaveLength(3)
  expect(s.pages()).toEqual(expect.arrayContaining([a, b]))
})

it('keeps a page another device added between the read and the write', async () => {
  let once = true
  h.before = () => {
    if (!once || !h.log.at(-1)?.includes('.fd/')) return
    once = false
    h.disk.set(PATH, h.disk.get(PATH)!.trimEnd() + '\n![[theirs00.excalidraw.md]]\n')
  }
  h.log.length = 0
  const mine = await s.addPage(PATH, PAPER)
  expect(once).toBe(false)
  expect(s.pages()).toEqual([expect.any(String), 'theirs00.excalidraw.md', mine])
})

it('a directory that cannot be read is never written', async () => {
  const was = h.disk.get(PATH)!
  h.fail = (op, p) => op === 'read' && p === PATH
  expect(await s.addPage(PATH, PAPER)).toBeNull()
  h.fail = null
  expect(h.disk.get(PATH)).toBe(was)
  h.disk.set(PATH, '# 普通笔记\n')
  expect(await s.addPage(PATH, PAPER)).toBeNull()
  expect(h.disk.get(PATH)).toBe('# 普通笔记\n')
})

it('a page whose file could not be written is not listed', async () => {
  h.fail = (op, p) => op === 'write' && p.includes('.fd/')
  expect(await s.addPage(PATH, PAPER)).toBeNull()
  expect(s.pages()).toHaveLength(1)
})

it('deleting takes the page out of the directory first; undo puts it back with its ink', async () => {
  const [one] = s.pages()
  const two = (await s.addPage(PATH, PAPER))!
  const three = (await s.addPage(PATH, PAPER))!
  const inked = withSceneJson(h.disk.get(`${DIR}/${two}`)!, JSON.stringify({ elements: [{ id: 'ink', version: 1 }] }))!
  h.disk.set(`${DIR}/${two}`, inked)
  h.log.length = 0
  const undo = await s.removePages(PATH, [two])
  expect(h.log).toEqual([`write ${PATH}`, `trash ${DIR}/${two}`])
  expect(s.pages()).toEqual([one, three])
  expect(await undo!()).toBe(true)
  expect(s.pages()).toEqual([one, two, three])
  expect(h.disk.get(`${DIR}/${two}`)).toBe(inked)
})

it('deleting saves a stroke that was still waiting, so undo brings it back', async () => {
  const two = (await s.addPage(PATH, PAPER))!
  const page = `${DIR}/${two}`
  await s.draw.getState().load(page, page)
  s.draw.getState().save(page, JSON.stringify({ elements: [{ id: 'late', version: 1, versionNonce: 1 }], files: {} }))
  const undo = await s.removePages(PATH, [two])
  await undo!()
  expect(h.disk.get(page)).toContain('"late"')
})

it('a page whose last strokes cannot be saved is neither deleted nor copied', async () => {
  const two = (await s.addPage(PATH, PAPER))!
  const page = `${DIR}/${two}`
  await s.draw.getState().load(page, page)
  s.draw.getState().save(page, JSON.stringify({ elements: [{ id: 'late', version: 1, versionNonce: 1 }], files: {} }))
  h.fail = (op) => op === 'ink'
  expect(await s.removePages(PATH, [two])).toBeNull()
  expect(await s.duplicatePage(PATH, two)).toBeNull()
  expect(s.pages()).toHaveLength(2)
  expect(h.disk.has(page)).toBe(true)
  h.fail = null
  expect(await s.duplicatePage(PATH, two)).not.toBeNull()
  expect(h.disk.get(page)).toContain('"late"')
})

it('a stroke written while the page is on its way out survives an undo', async () => {
  const two = (await s.addPage(PATH, PAPER))!
  const page = `${DIR}/${two}`
  await s.draw.getState().load(page, page)
  h.before = () => {
    h.before = null
    s.draw.getState().save(page, JSON.stringify({ elements: [{ id: 'last', version: 1, versionNonce: 1 }], files: {} }))
  }
  const undo = await s.removePages(PATH, [two])
  await undo!()
  expect(h.disk.get(page)).toContain('"last"')
})

it('switching vaults halfway through adding a page writes nothing into the new vault', async () => {
  const was = h.disk.get(PATH)!
  h.before = () => { h.before = null; usePageStore.getState().vaultRoot = '/other' }
  expect(await s.addPage(PATH, PAPER)).toBeNull()
  h.before = () => { if (h.log.at(-1)?.includes('.fd/')) usePageStore.getState().vaultRoot = '/other' }
  usePageStore.getState().vaultRoot = '/vault'
  h.log.length = 0
  expect(await s.addPage(PATH, PAPER)).toBeNull()
  expect(h.log).toHaveLength(1)
  expect(h.disk.get(PATH)).toBe(was)
})

it('takes in a loose page on this notebook\'s paper, but not one it cannot read', async () => {
  const [one] = s.pages()
  const loose = `${DIR}/loose000.excalidraw.md`
  h.disk.set(loose, s.pageText({ paper: null }))
  expect(await s.takeInPage(PATH, 'gone0000.excalidraw.md')).toBe(false)
  expect(s.pages()).toEqual([one])
  expect(await s.takeInPage(PATH, 'loose000.excalidraw.md')).toBe(true)
  expect(s.pages()).toEqual([one, 'loose000.excalidraw.md'])
  expect(readBoard(h.disk.get(loose)!)).toMatchObject({ paper: 'A4' })
})

it('the last page stays', async () => {
  expect(await s.removePages(PATH, s.pages())).toBeNull()
  expect(s.pages()).toHaveLength(1)
})

it('a deletion that did not reach the directory leaves the page file alone', async () => {
  const two = (await s.addPage(PATH, PAPER))!
  h.fail = (op, p) => op === 'write' && p === PATH
  expect(await s.removePages(PATH, [two])).toBeNull()
  expect(h.disk.has(`${DIR}/${two}`)).toBe(true)
})

it('duplicates a page with its content, right after it', async () => {
  const [one] = s.pages()
  const two = (await s.addPage(PATH, PAPER))!
  h.disk.set(`${DIR}/${one}`, withSceneJson(h.disk.get(`${DIR}/${one}`)!, JSON.stringify({ elements: [{ id: 'x', version: 1 }] }))!)
  const copy = (await s.duplicatePage(PATH, one))!
  expect(s.pages()).toEqual([one, copy, two])
  expect(h.disk.get(`${DIR}/${copy}`)).toBe(h.disk.get(`${DIR}/${one}`))
})

it('changing the paper of a page keeps its ink', async () => {
  const [one] = s.pages()
  const page = `${DIR}/${one}`
  h.disk.set(page, withSceneJson(h.disk.get(page)!, JSON.stringify({ elements: [{ id: 'x', version: 1 }] }))!)
  await s.setPagePaper(PATH, [one], { gridH: 24, gridV: 24, pattern: 'dots' })
  expect(readBoard(h.disk.get(page)!)).toMatchObject({ paper: 'A4', gridH: 24, gridV: 24, pattern: 'dots' })
  expect(h.disk.get(page)).toContain('"x"')
})

it('remembers the page, follows a rename, and steps aside when the page it is on goes away', async () => {
  const [one] = s.pages()
  const two = (await s.addPage(PATH, PAPER))!
  s.book().goTo(PATH, two)
  h.disk.set(PATH, h.disk.get(PATH)!.replace(`![[${two}]]\n`, ''))
  h.external.forEach((f) => f(PATH))
  await vi.waitFor(() => expect(s.book().at[PATH]).toBe(one))
  h.gone.forEach((f) => f(PATH, 'file', '课/生物二.notebook.md'))
  expect(s.book().books['课/生物二.notebook.md'].pages).toEqual([one])
  expect(s.book().books[PATH]).toBeUndefined()
})
