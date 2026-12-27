import { describe, expect, it } from 'vitest'
import {
  editNotebook, isNotebookPath, loosePages, mergeNotebooks, newNotebookText, newPageFile,
  notebookFolder, notebookName, notebookOfPage, notebookPagePath, readNotebook, readNotebookView, withPages,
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
  it('reads the optional view line without changing unreadable values', () => {
    expect(readNotebookView(book('a'))).toBe('flip')
    expect(readNotebookView('plain text')).toBeNull()
    expect(readNotebookView(book('a').replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: vertical\n'))).toBe('vertical')
    expect(readNotebookView(book('a').replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: "vertical"\n'))).toBe('vertical')
    expect(readNotebookView(book('a').replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: sideways\n'))).toBe('flip')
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
  it('edits the first view line in place and keeps the rest byte-for-byte', () => {
    const t = '\uFEFF---\r\nforsion-notebook: 1\r\nforsion-notebook-view: "vertical"\r\nunknown: keep\r\nforsion-notebook-view: flip\r\n---\r\n正文\r\n![[a.excalidraw.md]]\r\n'
    const changed = editNotebook(t, { op: 'view', view: 'flip' })!
    expect(changed).toBe(t.replace('"vertical"', '"flip"'))
    expect(editNotebook(changed, { op: 'view', view: 'flip' })).toBe(changed)
    expect(editNotebook(book('a'), { op: 'view', view: 'flip' })).toBe(book('a'))
    const inserted = editNotebook(book('a'), { op: 'view', view: 'vertical' })!
    expect(inserted).toBe('---\nforsion-notebook: 1\nforsion-notebook-view: vertical\n---\n\n![[a.excalidraw.md]]\n')
    expect(editNotebook(inserted, { op: 'view', view: 'flip' })).toBe('---\nforsion-notebook: 1\nforsion-notebook-view: flip\n---\n\n![[a.excalidraw.md]]\n')
    const crlf = '\uFEFF---\r\nforsion-notebook: 1\r\n---\r\n![[a.excalidraw.md]]\r\n'
    expect(editNotebook(crlf, { op: 'view', view: 'vertical' })).toBe('\uFEFF---\r\nforsion-notebook: 1\r\nforsion-notebook-view: vertical\r\n---\r\n![[a.excalidraw.md]]\r\n')
  })
  it('keeps unknown frontmatter rows unchanged while inserting, removing and sorting pages', () => {
    const t = '\uFEFF---\r\nforsion-notebook: 1\r\nforsion-notebook-view: vertical\r\ntags: [a]\r\ncustom: preserve\r\n---\r\n正文\r\n![[a.excalidraw.md]]\r\n![[b.excalidraw.md]]\r\n'
    const head = '\uFEFF---\r\nforsion-notebook: 1\r\nforsion-notebook-view: vertical\r\ntags: [a]\r\ncustom: preserve\r\n---\r\n正文\r\n'
    expect(editNotebook(t, { op: 'insert', files: [f('c')] })).toBe(`${head}![[a.excalidraw.md]]\r\n![[b.excalidraw.md]]\r\n![[c.excalidraw.md]]\r\n`)
    expect(editNotebook(t, { op: 'remove', files: [f('a')] })).toBe(`${head}![[b.excalidraw.md]]\r\n`)
    expect(editNotebook(t, { op: 'move', files: [f('b')], after: null })).toBe(`${head}![[b.excalidraw.md]]\r\n![[a.excalidraw.md]]\r\n`)
  })
  it('does not treat an indented view key as notebook metadata', () => {
    const t = '---\nforsion-notebook: 1\n  forsion-notebook-view: vertical\n---\n\n![[a.excalidraw.md]]\n'
    expect(readNotebookView(t)).toBe('flip')
    expect(editNotebook(t, { op: 'view', view: 'vertical' })).toBe('---\nforsion-notebook: 1\nforsion-notebook-view: vertical\n  forsion-notebook-view: vertical\n---\n\n![[a.excalidraw.md]]\n')
  })
})

describe('merging two devices', () => {
  const base = book('a', 'b', 'c')
  const notebook = (view: string | null, body = '', pages = ['a']): string => {
    let text = newNotebookText(pages.map(f))
    if (body) text = text.replace('---\n\n', `---\n${body}\n`)
    return view ? text.replace('forsion-notebook: 1\n', `forsion-notebook: 1\n${view}\n`) : text
  }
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
    expect(mergeNotebooks(note(book('a'), '我的'), book('a'), book('a', 'y'))).toBe(note(book('a', 'y'), '我的'))
    expect(ids(mergeNotebooks(book('a', 'x'), book('a'), note(book('a'), '他的')))).toBe('a x')
    expect(mergeNotebooks(note(book('a'), '我的'), book('a'), note(book('a'), '他的'))).toBeNull()
  })
  it('merges the exact first view line, including quotes, comments and unknown values', () => {
    const common = notebook(null, 'base')
    const ours = notebook('forsion-notebook-view: "vertical" # keep', 'base')
    const theirs = notebook(null, 'changed')
    expect(mergeNotebooks(ours, common, theirs)).toBe(notebook('forsion-notebook-view: "vertical" # keep', 'changed'))
    const grid = notebook('forsion-notebook-view: grid # future', 'base')
    expect(mergeNotebooks(grid, common, theirs)).toBe(notebook('forsion-notebook-view: grid # future', 'changed'))
  })
  it('keeps a deletion, chooses ours for different changes, and handles no base', () => {
    const baseLine = notebook('forsion-notebook-view: "vertical" # base')
    expect(mergeNotebooks(notebook(null), baseLine, baseLine)).toBe(notebook(null))
    const differentBase = notebook('forsion-notebook-view: flip # base')
    const ours = notebook('forsion-notebook-view: vertical # ours')
    const theirs = notebook('forsion-notebook-view: grid # theirs')
    expect(mergeNotebooks(ours, differentBase, theirs)).toBe(ours)
    const only = notebook('forsion-notebook-view: grid # only')
    expect(mergeNotebooks(only, null, notebook(null))).toBe(only)
    expect(mergeNotebooks(notebook(null), null, only)).toBe(only)
    expect(mergeNotebooks(ours, null, theirs)).toBe(ours)
    const indented = notebook(null, 'base').replace('forsion-notebook: 1\n', 'forsion-notebook: 1\n  forsion-notebook-view: vertical\n')
    expect(readNotebookView(indented)).toBe('flip')
    expect(mergeNotebooks(indented, notebook(null, 'base'), notebook(null, 'changed'))).toBeNull()
  })
  it('is stable when merged again and converges after opposite syncs', () => {
    const common = notebook(null, 'base')
    const ours = notebook('forsion-notebook-view: vertical # ours', 'base')
    const theirs = notebook(null, 'changed')
    const merged = mergeNotebooks(ours, common, theirs)!
    expect(merged).toBe(notebook('forsion-notebook-view: vertical # ours', 'changed'))
    expect(mergeNotebooks(merged, common, ours)).toBe(merged)
    expect(mergeNotebooks(merged, common, theirs)).toBe(merged)
    const left = mergeNotebooks(ours, common, theirs)!
    const right = mergeNotebooks(theirs, common, ours)!
    expect(left).toBe(right)
    expect(mergeNotebooks(left, left, right)).toBe(mergeNotebooks(right, right, left))
  })
  it('keeps one explicit view line when there is no base', () => {
    const ours = book('a').replace('forsion-notebook: 1\n', 'forsion-notebook: 1\nforsion-notebook-view: flip\n')
    const theirs = editNotebook(book('a'), { op: 'view', view: 'vertical' })!
    expect(readNotebookView(mergeNotebooks(ours, null, book('a'))!)).toBe('flip')
    expect(readNotebookView(mergeNotebooks(book('a'), null, theirs)!)).toBe('vertical')
    expect(readNotebookView(mergeNotebooks(ours, null, theirs)!)).toBe('flip')
  })
  it('never loses a page that either side added, for random edits', () => {
    let seed = 7
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let round = 0; round < 400; round++) {
      const start = Array.from({ length: rnd(6) }, (_, i) => `p${i}`)
      const side = (tag: string): { text: string; added: string[]; view: { present: boolean; value: string } } => {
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
        if (rnd(3) === 0) text = editNotebook(text, { op: 'view', view: 'vertical' })!
        else if (rnd(3) === 0) text = editNotebook(text, { op: 'view', view: 'flip' })!
        return { text, added, view: { present: /(?:^|\n)forsion-notebook-view\s*:/.test(text), value: readNotebookView(text)! } }
      }
      const [x, y] = [side('x'), side('y')]
      const mergedText = mergeNotebooks(x.text, book(...start), y.text)!
      const merged = readNotebook(mergedText)!
      for (const id of [...x.added, ...y.added]) expect(merged.includes(f(id))).toBe(true)
      expect(new Set(merged).size).toBe(merged.length)
      const [px, py] = [readNotebook(x.text)!, readNotebook(y.text)!]
      for (const id of start.map(f)) expect(merged.includes(id)).toBe(px.includes(id) && py.includes(id))
      const expectedView = x.view.present && !y.view.present ? x.view : !x.view.present && y.view.present ? y.view : x.view
      expect({ present: /(?:^|\n)forsion-notebook-view\s*:/.test(mergedText), value: readNotebookView(mergedText)! }).toEqual(expectedView)
    }
  })
})

it('finds pages that are in the folder but not in the list', () => {
  const files = ['生物.notebook.fd/a.excalidraw.md', '生物.notebook.fd\\z.excalidraw.md', '生物.notebook.fd/图.png', '化学.notebook.fd/q.excalidraw.md']
  expect(loosePages('生物.notebook.md', [f('a')], files)).toEqual([f('z')])
})
