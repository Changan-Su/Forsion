import { describe, expect, it } from 'vitest'
import { parseMarkdown } from './markdownParse'
import { remarkWiki } from './wikiChat'
import { chatFileIndex, citationRoot, fileReferenceEvents, remarkFileRefs, type ChatFileSource } from './chatFileRefs'

const source: ChatFileSource = {
  sessionId: 'here', local: true, execMode: 'host', cfg: {} as ChatFileSource['cfg'], cwd: '/Users/a/project',
  toolEvents: ['src/main.ts', '/Users/a/Downloads/场务 手册.pdf'].map((path, i) => ({
    id: String(i), done: true, name: i ? 'read_document' : 'read_file', result: 'ok', arguments: JSON.stringify({ path }),
  })),
}
const links = (text: string, options: Partial<ChatFileSource> = {}) => {
  const tree = parseMarkdown(text)
  remarkWiki()(tree)
  remarkFileRefs(chatFileIndex({ ...source, ...options }, '/vault'))(tree)
  return [...JSON.stringify(tree).matchAll(/"url":"#wiki=([^"]+)"/g)].map(m => decodeURIComponent(m[1]))
}
describe('Assistant file references', () => {
  it('promotes completed results and keeps line ranges and pages', () => {
    expect(links('参见 `~/Downloads/场务 手册.pdf` 第 3 页，以及 src/main.ts:12-14。')).toEqual([
      '/Users/a/Downloads/场务 手册.pdf#page=3', '/Users/a/project/src/main.ts#L12-L14'])
    expect(links('main.ts#L9, ./src/main.ts:7.')).toEqual(['/Users/a/project/src/main.ts#L9', '/Users/a/project/src/main.ts#L7'])
    expect(links('`C:\\project\\file.ts:2`', { displayFiles: [{ name: 'file.ts', path: 'C:\\project\\file.ts' }] })).toEqual(['C:/project/file.ts#L2'])
  })
  it('leaves commands, URLs, math, link labels, fences and unrelated paths alone', () => {
    expect(links(['rg -n TODO src/main.ts', 'cat src/main.ts', '`cat src/main.ts`', '[main.ts](https://example.org)', 'https://example.org/main.ts', 'other/main.ts', 'main.tsx', '$main.ts$', '```sh\ncat main.ts\n```'].join('\n\n'))).toEqual([])
    expect(links('[[/tmp/book.pdf#page=2]]')).toEqual(['/tmp/book.pdf#page=2'])
  })
  it('binds Git Bash spelling to the same Windows file and keeps POSIX roots intact', () => {
    const displayFiles = [{ name: 'file.ts', path: '/c/project/file.ts' }]
    expect(links('/c/project/file.ts:4', { displayFiles, cwd: 'C:\\project' })).toEqual(['C:/project/file.ts#L4'])
    expect(links('/c/project/file.ts:4', { displayFiles })).toEqual(['/c/project/file.ts#L4'])
  })
  it('keeps an absolute sandbox PDF out of the local vault even when their roots coincide', () => {
    const index = chatFileIndex({ ...source, local: false, execMode: 'sandbox' })
    expect(citationRoot('/vault', '/vault/book.pdf', index)).toBeNull()
    expect(citationRoot('/vault', 'book.pdf', index)).toBe('/vault')
    expect(citationRoot('/vault', '/vault/book.pdf', chatFileIndex(source))).toBe('/vault')
  })
  it('never trusts stale, remote, failed, unconfirmed or ambiguous files', () => {
    for (const over of [{ local: false }, { execMode: 'sandbox' as const }, ...[{ done: false }, { isError: true }, { result: undefined }, { result: 'Error: denied' }, { parked: true }].map(patch => ({ toolEvents: [{ ...source.toolEvents![0], ...patch }] }))]) {
      expect(links('main.ts', over)).toEqual([])
    }
    expect(links('main.ts src/main.ts other.ts note.md', { displayFiles: [
      { name: 'main.ts', path: '/tmp/main.ts' }, { name: 'note.md', path: '/vault/note.md' },
      { name: 'other.ts', path: '/tmp/other.ts', sourceSessionId: 'elsewhere' },
    ] })).toEqual(['/Users/a/project/src/main.ts'])
    expect(links('main.ts')).toHaveLength(1)
    expect(links('main.ts', { toolEvents: [] })).toEqual([])
  })
  it('retains eligible calls across deltas but invalidates changed or removed paths', () => {
    const calls = source.toolEvents!
    const pending = { id: 'new-file', name: 'read_file', done: false, arguments: '{"path":"Notes.md"}' }
    expect(fileReferenceEvents([{ ...calls[0] }, pending, calls[1]], calls)).toBe(calls)
    const changed = { ...calls[0], arguments: '{"path":"Work.md"}' }
    expect(fileReferenceEvents([changed, calls[1]], calls)).toEqual([changed, calls[1]])
    expect(fileReferenceEvents([calls[0], pending], calls)).toEqual([calls[0]])
    expect(fileReferenceEvents(undefined, calls)).toEqual([])
  })
})
