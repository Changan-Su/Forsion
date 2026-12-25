import { describe, expect, it } from 'vitest'
import { wikilinkText } from './wikilinkCopy'
import { resolvePageName } from '@amadeus-shared/links'

const pages = ['乙笔记.md', '资料/丙笔记.md', '归档/丙笔记.md', '甲笔记.md']
const files = ['预算.db', 'a/x.pdf', 'b/x.pdf', '白板.excalidraw.md', '图/图.png']

describe('wikilinkText(双链右键「复制为双链」)', () => {
  it('笔记:名字唯一给裸名;重名带路径 + |名字(不照抄原写法里的别名)', () => {
    expect(wikilinkText({ kind: 'note', path: '乙笔记.md' }, pages, files)).toBe('[[乙笔记]]')
    expect(wikilinkText({ kind: 'note', path: '资料/丙笔记.md' }, pages, files)).toBe('[[资料/丙笔记|丙笔记]]')
  })

  it('根目录那篇有同名的:带 / 钉到库根(裸名会就近解析到文件夹里那篇)', () => {
    const withRoot = [...pages, '丙笔记.md']
    expect(wikilinkText({ kind: 'note', path: '丙笔记.md' }, withRoot, files)).toBe('[[/丙笔记|丙笔记]]')
    expect(resolvePageName('/丙笔记', withRoot, '资料/甲.md')).toBe('丙笔记.md')
  })

  it('子路径保留,插在别名前', () => {
    expect(wikilinkText({ kind: 'note', path: '乙笔记.md', subpath: '说明' }, pages, files)).toBe('[[乙笔记#说明]]')
    expect(wikilinkText({ kind: 'note', path: '资料/丙笔记.md', subpath: '^abc' }, pages, files)).toBe('[[资料/丙笔记#^abc|丙笔记]]')
  })

  it('文件:文件名唯一给文件名;重名带库内路径;白板省 .md', () => {
    expect(wikilinkText({ kind: 'file', path: '预算.db' }, pages, files)).toBe('[[预算.db]]')
    expect(wikilinkText({ kind: 'file', path: 'b/x.pdf' }, pages, files)).toBe('[[b/x.pdf|x.pdf]]')
    expect(wikilinkText({ kind: 'file', path: '白板.excalidraw.md' }, pages, files)).toBe('[[白板.excalidraw]]')
  })

  it('短名会撞到别的类型时退到带路径 / 带 .md 的写法;文件锚点照搬原链接', () => {
    const p2 = [...pages, 'Report.pdf.md'], f2 = [...files, 'Report.pdf']
    expect(wikilinkText({ kind: 'note', path: 'Report.pdf.md' }, p2, f2)).toBe('[[/Report.pdf.md|Report.pdf]]')
    expect(wikilinkText({ kind: 'file', path: 'Report.pdf' }, p2, f2, false, 'Report.pdf#page=12')).toBe('[[Report.pdf#page=12]]')
    expect(wikilinkText({ kind: 'file', path: 'b/x.pdf' }, pages, files, false, 'x.pdf#page=3|第三页')).toBe('[[b/x.pdf#page=3|x.pdf]]')
  })

  it('嵌入保留 !;未创建的用原名;外链不给', () => {
    expect(wikilinkText({ kind: 'file', path: '图/图.png' }, pages, files, true)).toBe('![[图.png]]')
    expect(wikilinkText({ kind: 'missing', name: 'Forsion' }, pages, files)).toBe('[[Forsion]]')
    expect(wikilinkText({ kind: 'external' }, pages, files)).toBeNull()
  })
})
