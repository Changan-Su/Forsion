import { beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { readNotebook, readNotebookView } from '@amadeus-shared/notebook'
import { DEFAULT_BOARD, pageRect, readBoard, writeBoard } from '@amadeus-shared/excalidraw/board'
import { blankDrawing, parseDrawing, withSceneJson } from '@amadeus-shared/excalidraw/format'

const PATH = '课/生物.notebook.md'
const DIR = '课/生物.notebook.fd'
const A4 = { ...DEFAULT_BOARD, paper: 'A4' } as const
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

it('changes the notebook view without changing pages and keeps no-op identity', async () => {
  const before = s.book().books[PATH]
  expect(await s.setNotebookView(PATH, 'flip')).toBe(true)
  expect(s.book().books[PATH]).toBe(before)
  expect(readNotebookView(h.disk.get(PATH)!)).toBe('flip')
  expect(await s.setNotebookView(PATH, 'vertical')).toBe(true)
  const vertical = s.book().books[PATH]
  expect(vertical).not.toBe(before)
  expect(vertical.view).toBe('vertical')
  expect(vertical.pages).toEqual(s.pages())
  expect(await s.setNotebookView(PATH, 'vertical')).toBe(true)
  expect(s.book().books[PATH]).toBe(vertical)
  expect(await s.setNotebookView(PATH, 'flip')).toBe(true)
  expect(s.book().books[PATH].view).toBe('flip')
  expect(h.disk.get(PATH)).toBe(`---\nforsion-notebook: 1\nforsion-notebook-view: flip\n---\n\n${s.pages().map((file) => `![[${file}]]`).join('\n')}\n`)
})

it('concurrent insert and view edits both survive, including a compare-and-set retry', async () => {
  const initial = [...s.pages()]
  const [file, viewed] = await Promise.all([s.addPage(PATH, PAPER), s.setNotebookView(PATH, 'vertical')])
  expect(file).not.toBeNull()
  expect(viewed).toBe(true)
  expect(s.pages()).toEqual([...initial, file!])
  expect(s.book().books[PATH].view).toBe('vertical')

  let once = true
  h.before = () => {
    if (!once) return
    once = false
    h.disk.set(PATH, h.disk.get(PATH)!.trimEnd() + '\n![[theirs-view00.excalidraw.md]]\n')
  }
  const beforeRetry = [...s.pages()]
  expect(await s.setNotebookView(PATH, 'flip')).toBe(true)
  expect(once).toBe(false)
  expect(s.pages()).toEqual([...beforeRetry, 'theirs-view00.excalidraw.md'])
  expect(readNotebookView(h.disk.get(PATH)!)).toBe('flip')
})

it('does not write a view when the vault changes or the directory cannot be read', async () => {
  const was = h.disk.get(PATH)!
  h.before = () => { h.before = null; usePageStore.getState().vaultRoot = '/other' }
  expect(await s.setNotebookView(PATH, 'vertical')).toBe(false)
  expect(h.disk.get(PATH)).toBe(was)

  usePageStore.getState().vaultRoot = '/vault'
  h.fail = (op, p) => op === 'read' && p === PATH
  expect(await s.setNotebookView(PATH, 'vertical')).toBe(false)
  expect(h.disk.get(PATH)).toBe(was)
  expect(s.book().books[PATH].view).toBe('flip')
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

it('follows an external view change while keeping the current page', async () => {
  const [one] = s.pages()
  s.book().goTo(PATH, one)
  h.disk.set(PATH, h.disk.get(PATH)!.replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: vertical\n'))
  h.external.forEach((f) => f(PATH))
  await vi.waitFor(() => expect(s.book().books[PATH].view).toBe('vertical'))
  expect(s.book().at[PATH]).toBe(one)
})

it('uses flip for missing and bad notebook records', async () => {
  await s.book().load('课/缺失.notebook.md')
  expect(s.book().books['课/缺失.notebook.md']).toEqual({ status: 'missing', pages: [], view: 'flip' })
  h.disk.set('课/坏.notebook.md', '# ordinary note\n')
  await s.book().load('课/坏.notebook.md')
  expect(s.book().books['课/坏.notebook.md']).toEqual({ status: 'bad', pages: [], view: 'flip' })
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
  expect(h.disk.get(page)!.includes('"late"')).toBe(true)
})

it('collects ink a canvas still holds before a page is deleted, copied, or shown another way', async () => {
  const two = (await s.addPage(PATH, PAPER))!
  const page = `${DIR}/${two}`
  await s.draw.getState().load(page, page)
  const { appendInk, registerInkHolder } = await import('./drawingStore')
  const held: string[] = []
  const off = registerInkHolder(() => { for (const id of held.splice(0)) appendInk(page, [{ id, type: 'freedraw', version: 1, versionNonce: 1 }]) })
  held.push('one')
  const copy = (await s.duplicatePage(PATH, two))!
  expect(h.disk.get(`${DIR}/${copy}`)).toContain('"one"')
  held.push('two')
  expect(await s.setNotebookView(PATH, 'vertical')).toBe(true)
  expect(h.disk.get(page)).toContain('"two"')
  held.push('three')
  await (await s.removePages(PATH, [two]))!()
  expect(h.disk.get(page)).toContain('"three"')
  held.push('four')
  await s.draw.getState().flushAll(true)
  expect(h.disk.get(page)).toContain('"four"')
  off()
  held.push('five')
  await s.draw.getState().flushAll(true)
  expect(held).toEqual(['five'])
})

it('switching vaults while the last ink is being saved leaves the notebook of the same name in the new vault alone', async () => {
  const [one] = s.pages()
  const page = `${DIR}/${one}`
  await s.draw.getState().load(page, page)
  s.draw.getState().save(page, JSON.stringify({ elements: [{ id: 'late', version: 1, versionNonce: 1 }], files: {} }))
  const text = h.disk.get(PATH)
  const switching = s.setNotebookView(PATH, 'vertical')
  usePageStore.getState().vaultRoot = '/other'
  expect(await switching).toBe(false)
  expect(h.disk.get(PATH)).toBe(text)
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
  expect(h.disk.get(page)!.includes('"late"')).toBe(true)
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
  expect(h.disk.get(page)!.includes('"last"')).toBe(true)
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
  expect(h.disk.get(page)!.includes('"x"')).toBe(true)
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

const BOARD = '课/力学.excalidraw.md'
const boardText = (n = 2): string => writeBoard(blankDrawing(JSON.stringify({
  type: 'excalidraw', version: 2, appState: {}, files: {},
  elements: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'rectangle', x: 20, y: 20 + i * pageRect(A4, 1)!.y, width: 10, height: 10 })),
})), A4)

it('turns a paper whiteboard into a notebook beside it and leaves the whiteboard alone', async () => {
  const text = boardText()
  h.disk.set(BOARD, text)
  h.log.length = 0
  expect(await s.convertBoard(BOARD)).toEqual({ path: '课/力学.notebook.md' })
  const pages = readNotebook(h.disk.get('课/力学.notebook.md')!)!
  expect(h.log).toEqual([...pages.map((f) => `write 课/力学.notebook.fd/${f}`), 'write 课/力学.notebook.md'])
  expect(pages.map((f) => JSON.parse(parseDrawing(h.disk.get(`课/力学.notebook.fd/${f}`)!)!.sceneJson).elements[0].id)).toEqual(['e0', 'e1'])
  expect(h.disk.get(BOARD)).toBe(text)
  expect(s.book().books['课/力学.notebook.md']).toEqual({ status: 'ok', pages, view: 'flip' })
})

it('numbers the notebook when the name is taken, and never touches the one that has it', async () => {
  h.disk.set(BOARD, boardText())
  h.disk.set('课/力学.notebook.md', 'mine')
  expect(await s.convertBoard(BOARD)).toEqual({ path: '课/力学 2.notebook.md' })
  expect(h.disk.get('课/力学.notebook.md')).toBe('mine')
  expect([...h.disk.keys()].filter((p) => p.startsWith('课/力学.notebook.fd/'))).toEqual([])
})

it('leaves nothing behind when a page or the directory cannot be written', async () => {
  h.disk.set(BOARD, boardText(3))
  const before = [...h.disk.keys()]
  let writes = 0
  h.fail = (op) => op === 'write' && ++writes === 3
  expect(await s.convertBoard(BOARD)).toBe('failed')
  expect([...h.disk.keys()]).toEqual(before)
  h.fail = (op, p) => op === 'write' && p.endsWith('.notebook.md')
  expect(await s.convertBoard(BOARD)).toBe('failed')
  expect([...h.disk.keys()]).toEqual(before)
})

it('stops when the vault changes half way', async () => {
  h.disk.set(BOARD, boardText(3))
  let writes = 0
  h.before = () => { if (++writes === 2) usePageStore.getState().vaultRoot = '/other' }
  expect(await s.convertBoard(BOARD)).toBe('failed')
  expect(h.disk.has('课/力学.notebook.md')).toBe(false)
})

it('does not convert what it cannot read, or an infinite canvas', async () => {
  h.disk.set(BOARD, writeBoard(boardText(), DEFAULT_BOARD))
  const before = [...h.disk.keys()]
  expect(await s.convertBoard(BOARD)).toBe('unreadable')
  h.fail = (op) => op === 'read'
  expect(await s.convertBoard(BOARD)).toBe('unreadable')
  expect([...h.disk.keys()]).toEqual(before)
})

it('does not take a directory it cannot read for a free name', async () => {
  h.disk.set(BOARD, boardText())
  h.fail = (op, p) => op === 'read' && p === '课/力学.notebook.md'
  const before = [...h.disk.keys()]
  expect(await s.convertBoard(BOARD)).toBe('failed')
  expect([...h.disk.keys()]).toEqual(before)
})

it('keeps the pages when the directory was written but the answer got lost', async () => {
  h.disk.set(BOARD, boardText())
  const bridge = (window as unknown as { amadeus: { writeTextFile(p: string, t: string, o?: object): Promise<unknown> } }).amadeus
  const write = bridge.writeTextFile
  bridge.writeTextFile = async (p, t, o) => { const r = await write(p, t, o); if (p.endsWith('.notebook.md')) throw new Error('timeout'); return r }
  expect(await s.convertBoard(BOARD)).toEqual({ path: '课/力学.notebook.md' })
  expect(readNotebook(h.disk.get('课/力学.notebook.md')!)!.every((f) => h.disk.has(`课/力学.notebook.fd/${f}`))).toBe(true)
  // Not even readable afterwards: the pages stay, nothing points at missing files
  h.disk.delete('课/力学.notebook.md')
  let sent = false
  bridge.writeTextFile = async (p, t, o) => { if (p.endsWith('.notebook.md')) sent = true; return sent ? Promise.reject(new Error('timeout')) : write(p, t, o) }
  h.fail = (op, p) => op === 'read' && sent && p.endsWith('.notebook.md')
  const had = h.disk.size
  expect(await s.convertBoard(BOARD)).toBe('failed')
  expect(h.disk.size).toBeGreaterThan(had)
})
