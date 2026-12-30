import { describe, expect, it } from 'vitest'
import { parseMarkdown } from './markdownParse'
import { remarkWiki } from './wikiChat'
import { chatFileIndex, citationRoot, remarkFileRefs, type ChatFileSource } from './chatFileRefs'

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
})

describe('Windows paths without tool results', () => {
  const here = { ...source, toolEvents: [] }
  it('links drive paths and local file URLs without granting hover reads', () => {
    expect(links('见 C:\\项目\\报告.txt，D:/Work/。另见 file:///C:/My%20Docs/report.pdf#page=2', here))
      .toEqual(['C:\\项目\\报告.txt', 'D:/Work/', 'C:/My Docs/report.pdf#page=2'])
    expect(links('打开 `C:\\My Docs\\项目`，或 "D:\\My Docs\\a.ts:4"。', here))
      .toEqual(['C:\\My Docs\\项目', 'D:\\My Docs\\a.ts#L4'])
    const index = chatFileIndex(here)
    const tree = parseMarkdown('Open C:\\Work\\report.txt')
    remarkFileRefs(index)(tree)
    expect(JSON.stringify(tree)).toContain(encodeURIComponent('C:\\Work\\report.txt'))
    expect(index.paths.size).toBe(0)
  })
  it('skips code, commands, remote sessions and non-local addresses', () => {
    for (const opts of [{ local: false }, { execMode: 'sandbox' as const }]) expect(links('C:\\Work\\报告.txt', opts)).toEqual([])
    expect(links(['cd C:\\Work', 'dir C:\\Work', 'https://example.org/C:/x', 'file://host/C:/x', '\\\\server\\test', 'C:relative',
      '[C:/Work](https://example.org)', '\x60cat D:/a.txt\x60', '\x60\x60\x60\nC:/Work\n\x60\x60\x60'].join('\n\n'), here)).toEqual([])
  })
})
