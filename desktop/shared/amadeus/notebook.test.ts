import { describe, expect, it } from 'vitest'
import {
  editNotebook, isNotebookPath, loosePages, mergeNotebooks, newNotebookText, newPageFile,
  notebookFolder, notebookName, notebookOfPage, notebookPagePath, readNotebook, withPages,
} from './notebook'

const f = (id: string): string => `${id}.excalidraw.md`
const ids = (text: string | null): string => (readNotebook(text ?? '') ?? ['?']).map((x) => x.replace('.excalidraw.md', '')).join(' ')
const book = (...pages: string[]): string => newNotebookText(pages.map(f))

describe('paths', () => {
  it('recognises the file, its folder and its pages', () => {
    expect(isNotebookPath('a/生物.notebook.md')).toBe(true)
    expect(isNotebookPath('a/生物.md')).toBe(false)
    expect(notebookName('a\\生物.notebook.md')).toBe('生物')
    expect(notebookFolder('a\\生物.notebook.md')).toBe('a/生物.notebook.fd')
    expect(notebookPagePath('生物.notebook.md', f('k1'))).toBe('生物.notebook.fd/k1.excalidraw.md')
    expect(notebookOfPage('a\\生物.notebook.fd\\k1.excalidraw.md')).toEqual({ notebook: 'a/生物.notebook.md', file: f('k1') })
    expect(notebookOfPage('a/生物.fd/k1.excalidraw.md')).toBeNull()
    expect(notebookOfPage('a/生物.notebook.fd/sub/k1.excalidraw.md')).toBeNull()
  })
  it('never hands out a file name that is taken', () => {
    const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0.99, 0, 0, 0, 0, 0, 0, 0]
    expect(newPageFile([f('00000000').toUpperCase()], () => seq.shift() ?? 0)).toBe(f('z0000000'))
  })
})

describe('reading', () => {
  it('takes page order from the lines, in any spelling Obsidian writes', () => {
    const text = '---\nforsion-notebook: 1\ntags: [a]\n---\n# 标题\n![[a1.excalidraw.md]]\n- ![[生物.notebook.fd/b2.excalidraw|600]]\n看 ![[c3.excalidraw.md]] 这页\n![[a1.excalidraw.md]]\n![[图.png]]\n'
    expect(ids(text)).toBe('a1 b2')
  })
  it('is unknown, not empty, without the key', () => {
    for (const text of ['', '![[a1.excalidraw.md]]', '---\ntitle: x\n---\n![[a1.excalidraw.md]]', '---\nforsion-notebook: false\n---\n![[a1.excalidraw.md]]', '---\nforsion-notebook: 2\n---\n![[a1.excalidraw.md]]', 'forsion-notebook: 1']) {
      expect(readNotebook(text)).toBeNull()
      expect(editNotebook(text, { op: 'insert', files: [f('n')] })).toBeNull()
      expect(withPages(text, [])).toBeNull()
      expect(mergeNotebooks(text, null, book('a'))).toBeNull()
    }
    expect(readNotebook(book())).toEqual([])
  })
})

describe('editing', () => {
  it('inserts after a page, first, last, and last again when that page is gone', () => {
    const t = book('a', 'b')
    expect(ids(editNotebook(t, { op: 'insert', files: [f('n')], after: f('a') }))).toBe('a n b')
    expect(ids(editNotebook(t, { op: 'insert', files: [f('n')], after: null }))).toBe('n a b')
    expect(ids(editNotebook(t, { op: 'insert', files: [f('n')] }))).toBe('a b n')
    expect(ids(editNotebook(t, { op: 'insert', files: [f('n')], after: f('gone') }))).toBe('a b n')
    expect(editNotebook(t, { op: 'insert', files: [f('a')] })).toBe(t)
  })
  it('moves several pages together and removes them', () => {
    const t = book('a', 'b', 'c', 'd')
    expect(ids(editNotebook(t, { op: 'move', files: [f('a'), f('c')], after: f('d') }))).toBe('b d a c')
    expect(ids(editNotebook(t, { op: 'move', files: [f('d')], after: null }))).toBe('d a b c')
    expect(ids(editNotebook(t, { op: 'remove', files: [f('b'), f('x')] }))).toBe('a c d')
    expect(editNotebook(t, { op: 'move', files: [f('a')], after: null })).toBe(t)
    expect(ids(editNotebook(book('a'), { op: 'remove', files: [f('a')] }))).toBe('')
    expect(ids(editNotebook(book(), { op: 'insert', files: [f('n')] }))).toBe('n')
  })
  it('leaves every other line where it was, and keeps CRLF', () => {
    const t = '---\r\nforsion-notebook: 1\r\n---\r\n第一章\r\n![[a.excalidraw.md|600]]\r\n第二章\r\n![[b.excalidraw.md]]\r\n尾注\r\n'
    expect(editNotebook(t, { op: 'move', files: [f('b')], after: null })).toBe(t.replace('![[a.excalidraw.md|600]]', '#').replace('![[b.excalidraw.md]]', '![[a.excalidraw.md|600]]').replace('#', '![[b.excalidraw.md]]'))
expect(editNotebook(t, { op: 'remove', files: [f('a')] })).toBe(t.replace('![[a.excalidraw.md|600]]\r\n', ''))
    expect(editNotebook(t, { op: 'insert', files: [f('n')], after: f('a') })).toBe(t.replace('|600]]\r\n', '|600]]\r\n![[n.excalidraw.md]]\r\n'))
    expect(editNotebook(t, { op: 'insert', files: [f('n')], after: null })).toBe(t.replace('第一章\r\n', '第一章\r\n![[n.excalidraw.md]]\r\n'))
  })
})

describe('merging two devices', () => {
  const base = book('a', 'b', 'c')
  it('keeps the pages both sides added at the same spot', () => {
    expect(ids(mergeNotebooks(book('a', 'b', 'c', 'x'), base, book('a', 'b', 'c', 'y')))).toBe('a b c y x')
    expect(ids(mergeNotebooks(book('a', 'x', 'b', 'c'), base, book('a', 'b', 'y', 'c')))).toBe('a x b y c')
  })
  it('one side sorts, the other adds or deletes', () => {
    expect(ids(mergeNotebooks(book('a', 'b', 'x', 'c'), base, book('c', 'b', 'a')))).toBe('c b x a')
    expect(ids(mergeNotebooks(book('c', 'b', 'a'), base, book('a', 'c')))).toBe('c a')
    expect(ids(mergeNotebooks(book('a', 'c'), base, book('c', 'b', 'a')))).toBe('c a')
  })
  it('without a common version nothing is dropped', () => {
    expect(ids(mergeNotebooks(book('a', 'x'), null, book('a', 'y')))).toBe('a y x')
  })
  it('text around the pages: one side wins only if the other left it alone', () => {
    const note = (t: string, s: string): string => t.replace('---\n\n', `---\n${s}\n`)
    expect(mergeNotebooks(note(book('a'), '我的'), book('a'), book('a', 'y'))).toContain('我的')
    expect(ids(mergeNotebooks(book('a', 'x'), book('a'), note(book('a'), '他的')))).toBe('a x')
    expect(mergeNotebooks(note(book('a'), '我的'), book('a'), note(book('a'), '他的'))).toBeNull()
  })
  it('never loses a page that either side added, for random edits', () => {
    let seed = 7
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let round = 0; round < 400; round++) {
      const start = Array.from({ length: rnd(6) }, (_, i) => `p${i}`)
      const side = (tag: string): { text: string; added: string[] } => {
        let text = book(...start)
        const added: string[] = []
        for (let i = 0; i < 4; i++) {
          const now = readNotebook(text)!
          const some = now.length ? now[rnd(now.length)] : undefined
          const kind = rnd(3)
          if (kind === 0) { added.push(`${tag}${i}`); text = editNotebook(text, { op: 'insert', files: [f(`${tag}${i}`)], after: some })! }
          else if (kind === 1 && some && /^p/.test(some)) text = editNotebook(text, { op: 'remove', files: [some] })!
          else if (some) text = editNotebook(text, { op: 'move', files: [some], after: rnd(2) ? null : undefined })!
        }
        return { text, added }
      }
      const [x, y] = [side('x'), side('y')]
      const merged = readNotebook(mergeNotebooks(x.text, book(...start), y.text)!)!
      for (const id of [...x.added, ...y.added]) expect(merged).toContain(f(id))
      expect(new Set(merged).size).toBe(merged.length)
      const [px, py] = [readNotebook(x.text)!, readNotebook(y.text)!]
      for (const id of start.map(f)) expect(merged.includes(id)).toBe(px.includes(id) && py.includes(id))
    }
  })
})

it('finds pages that are in the folder but not in the list', () => {
  const files = ['生物.notebook.fd/a.excalidraw.md', '生物.notebook.fd\\z.excalidraw.md', '生物.notebook.fd/图.png', '化学.notebook.fd/q.excalidraw.md']
  expect(loosePages('生物.notebook.md', [f('a')], files)).toEqual([f('z')])
})
