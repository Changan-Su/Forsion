// @vitest-environment happy-dom
// D25:聊天里指向文件的普通 Markdown 链接渲染成文件引用条(按会话工作目录拼绝对路径),不安全的地址照旧被清空。
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatFileSource } from './chatFileRefs'
import { Markdown } from './Markdown'
import { WikiText } from './ChatWikiLink'

const render = (content: string, cwd?: string): string => renderToStaticMarkup(createElement(Markdown, { content, run: cwd ? { cwd } : undefined }))

describe('chat Markdown file links', () => {
  it('`[x](src/a.ts:42)` → 文件引用条,路径按工作目录拼好、带行号', () => {
    const html = render('见 [src/a.ts:42](src/a.ts:42) 和 [这段](./lib/b.py:3-9)', '/repo')
    expect(html).toContain('data-wiki="/repo/src/a.ts"')
    expect(html).toContain('title="/repo/src/a.ts:42"')
    expect(html).toContain('title="/repo/lib/b.py:3-9"')
    const box = document.createElement('div'); box.innerHTML = html
    expect(box.textContent).toBe('见 a.ts:42 和 这段')
  })
  it('没有工作目录(插件说明之类)时相对路径不当文件,绝对路径照样当', () => {
    const html = render('[guide](docs/setup.md) [b](a.ts:3) [c](/abs/c.ts:9)')
    expect(html).toContain('href="docs/setup.md"')
    expect(html).not.toContain('a.ts:3"')
    expect(html).toContain('data-wiki="/abs/c.ts"')
  })
  it('网址照旧是网页链接;javascript: 照旧被清空', () => {
    const html = render('[a](https://example.org/a.ts) [b](javascript:alert(1))', '/repo')
    expect(html).toContain('href="https://example.org/a.ts"')
    expect(html).not.toContain('javascript:')
  })
})

const local: ChatFileSource = { local: true, execMode: 'host', sessionId: 'test', cfg: {} as ChatFileSource['cfg'] }
function targets(content: string, fileRefs?: ChatFileSource) {
  const box = document.createElement('div')
  box.innerHTML = renderToStaticMarkup(createElement(Markdown, { content, fileRefs }))
  return [...box.querySelectorAll('[data-chat-file]')].map(a => [a.getAttribute('data-chat-file'), a.textContent])
}

describe('local chat paths', () => {
  it('keeps drive roots, POSIX file URLs and pasted labels intact in user messages', () => {
    const text = 'Open C:\\ 或 file:///tmp/资料/ [项目](/tmp/Docs/)'
    const box = document.createElement('div')
    box.innerHTML = renderToStaticMarkup(createElement(WikiText, { text, fileRefs: local }))
    expect([...box.querySelectorAll('[data-wiki]')].map(a => a.getAttribute('data-wiki'))).toEqual(['C:/', '/tmp/资料/', '/tmp/Docs/'])
    expect(box.textContent).toBe(text)
    expect(targets('file:///tmp/资料/', local)).toEqual([['/tmp/资料/', '资料']])
    expect(targets('[项目](file:///C:/a%23b.txt)', local)).toEqual([['file:///C:/a%23b.txt', '项目']])
    expect(renderToStaticMarkup(createElement(Markdown, { content: '[项目](file:///C:/a%23b.txt)', fileRefs: local }))).toContain('data-wiki="C:/a#b.txt"')
  })
  it('keeps drive letters, labels, spaces, line numbers and file URL escapes through Markdown', () => {
    expect(targets('[A](C:\\Work\\报告.txt) [B](<D:\\项目 A\\main.ts:7>) [C](file:///C:/Work/%E6%8A%A5%E5%91%8A%20A.txt) [D](C:/Work/)', local))
      .toEqual([['C:\\Work\\报告.txt', 'A'], ['D:\\项目 A\\main.ts#L7', 'B'], ['C:/Work/报告 A.txt', 'C'], ['C:/Work/', 'D']])
  })
  it('allows explicit absolute folders only in local chats', () => {
    expect(targets('[项目](C:\\My Docs\\项目\\) [目录](D:\\Work\\)', local))
      .toEqual([['C:\\My Docs\\项目', '项目'], ['D:\\Work', '目录']])
    const msg = '[A](C:\\Work) [B](/tmp/项目/) [C](file:///D:/资料/) [D](docs/README)'
    expect(targets(msg, local)).toEqual([['C:\\Work', 'A'], ['/tmp/项目/', 'B'], ['D:/资料/', 'C']])
    expect(targets(msg, { ...local, local: false })).toEqual([])
    expect(targets(msg, { ...local, execMode: 'sandbox' })).toEqual([])
    expect(render(msg)).not.toContain('data-wiki')
  })
  it('does not promote remote shares, invalid protocols or ambiguous destinations', () => {
    expect(targets('[a](file://server/a.ts) [b](//server/share/a.ts) [c](file:////host/a.ts) [d](javascript:bad.txt) [e](C:/a%00.txt) [f](C:/a%7Cb.txt)', local)).toEqual([])
  })
})
