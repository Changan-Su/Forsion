import { describe, expect, it, vi } from 'vitest'

// 插件文件类型:思维导图认领 .mindmap.md;「默认打开方式」把 PDF 交给了插件时 .pdf 也算被认领(override)。
// Office 三种走真的 findFileType(带「默认打开方式」偏好),认领表是 claimed.office。
type Owned = Parameters<typeof import('@amadeus/plugins/pluginStore').findFileType>[0]
const claimed = { pdf: false, office: [] as Owned }
vi.mock('@amadeus/plugins/pluginStore', async (orig) => {
  const actual = await orig<typeof import('@amadeus/plugins/pluginStore')>()
  return {
    ...actual,
    matchFileType: (p: string) => (/\.mindmap\.md$/i.test(p) || (claimed.pdf && /\.pdf$/i.test(p)) ? { extensions: [] } : actual.findFileType(claimed.office, p)),
  }
})

const { fileViewRef } = await import('./amadeusNav')
const { usePageStore } = await import('@amadeus/store/pageStore')
const { attachmentPath, linkView, noteView, previewNote } = await import('./linkNavigation')

// 11-23 Desk 标签栏互通:拆分 / 新窗口先算「会开成哪个视图」。次序必须与 openNote / openFile 一致 ——
// 插件文件类型(.mindmap.md)或 .db 开进笔记编辑器 = 毁档。
describe('link destinations', () => {
  it('does not choose a different duplicate attachment when preview is enabled', () => {
    const files = ['paper.pdf', 'z/paper.pdf', 'assets/photo.png']
    expect(attachmentPath(files, 'z/note.md', 'paper.pdf')).toBeUndefined()
    expect(attachmentPath(files, 'z/note.md', './paper.pdf')).toBe('z/paper.pdf')
    expect(attachmentPath(files, 'z/note.md', '../paper.pdf')).toBe('paper.pdf')
    expect(attachmentPath(files, 'z/note.md', 'photo.png')).toBe('assets/photo.png')
  })
  it('preserves note, plugin PDF and media anchors while leaving unknown files to the system', () => {
    expect(linkView({ kind: 'note', path: 'a.md', subpath: '^ref' }, 'a#^ref')).toEqual({
      type: 'amadeus-editor', params: { notePath: 'a.md', wikiSubpath: '^ref' },
    })
    expect(linkView({ kind: 'file', path: 'b.mp4' }, 'b.mp4#t=95,120')).toEqual({
      type: 'amadeus-media', params: { path: 'b.mp4', at: 95, to: 120 },
    })
    expect(linkView({ kind: 'file', path: 'c.zip' }, 'c.zip')).toBeNull()
    expect(linkView({ kind: 'external' }, 'https://example.org/a.pdf')).toBeNull()
    expect(linkView({ kind: 'missing', name: 'New note' }, 'New note')).toBeNull()
    claimed.pdf = true
    try {
      expect(linkView({ kind: 'file', path: 'dir/report.pdf' }, 'report.pdf#page=7')).toMatchObject({
        type: 'amadeus-plugin-file', params: { filePath: 'dir/report.pdf', page: 7 },
      })
    } finally { claimed.pdf = false }
  })
})

describe('noteView (plugin openNote preview)', () => {
  it('puts the heading where a [[note#heading]] link would; non-note editors and block-like headings go back to the full page', () => {
    expect(noteView('notes/周计划.md', '下周')).toEqual({ type: 'amadeus-editor', params: { notePath: 'notes/周计划.md', wikiSubpath: '下周' } })
    expect(noteView('notes/周计划.md')).toEqual({ type: 'amadeus-editor', params: { notePath: 'notes/周计划.md' } })
    expect(noteView('notes/周计划.md', '^abc')).toBeNull()
    expect(noteView('notes/周计划.md', '#^abc')).toBeNull() // wikiSubpath 会把它当块锚 abc
    expect(noteView('notes/周计划.md', 'C# 笔记')).toMatchObject({ params: { wikiSubpath: 'C# 笔记' } })
    expect(noteView('boards/格局.excalidraw.md', 'x')).toBeNull()
    expect(noteView('maps/计划.mindmap.md')).toBeNull()
  })
  it('previewNote reports false when no preview card can open (no preview host here), so the caller opens the page', async () => {
    await expect(previewNote('notes/周计划.md', '下周')).resolves.toBe(false)
    await expect(previewNote('boards/格局.excalidraw.md')).resolves.toBe(false)
  })
})

describe('fileViewRef', () => {
  it.each([
    ['boards/格局.excalidraw.md', 'amadeus-drawing', { drawingPath: 'boards/格局.excalidraw.md' }],
    ['boards/old.excalidraw', 'amadeus-drawing', { drawingPath: 'boards/old.excalidraw' }],
    ['课/生物.notebook.md', 'amadeus-notebook', { notebookPath: '课/生物.notebook.md' }],
    ['home.dashboard.md', 'dashboard', { dashPath: 'home.dashboard.md' }],
    ['data/tasks.db', 'amadeus-db', { dbPath: 'data/tasks.db' }],
    ['papers/白皮书.pdf', 'amadeus-pdf', { pdfPath: 'papers/白皮书.pdf' }],
    ['img/logo.png', 'amadeus-image', { imagePath: 'img/logo.png' }],
    ['media/clip.mp4', 'amadeus-media', { path: 'media/clip.mp4' }],
    ['maps/计划.mindmap.md', 'amadeus-plugin-file', { filePath: 'maps/计划.mindmap.md' }],
    ['notes/定价调研.md', 'amadeus-editor', { notePath: 'notes/定价调研.md' }],
  ])('%s → %s', (path, type, params) => {
    expect(fileViewRef(path)).toEqual({ type, params })
  })

  it('a page of a notebook opens its notebook there; once the notebook file is gone it is a plain board', () => {
    const page = '课/生物.notebook.fd/ab12.excalidraw.md'
    usePageStore.setState({ pages: ['课/生物.notebook.md'] })
    expect(fileViewRef(page)).toEqual({ type: 'amadeus-notebook', params: { notebookPath: '课/生物.notebook.md', page: 'ab12.excalidraw.md' } })
    usePageStore.setState({ pages: [] })
    expect(fileViewRef(page)).toEqual({ type: 'amadeus-drawing', params: { drawingPath: page } })
  })

  it('本地 .html 与没人认领的类型开不成主区标签', () => {
    expect(fileViewRef('site/index.html')).toBeNull()
    expect(fileViewRef('data/table.csv')).toBeNull()
  })

  it('PDF 被插件接管时开插件视图,不进内置阅读器', () => {
    claimed.pdf = true
    try {
      expect(fileViewRef('papers/白皮书.pdf')).toEqual({ type: 'amadeus-plugin-file', params: { filePath: 'papers/白皮书.pdf' } })
    } finally { claimed.pdf = false }
  })
})

describe('Office files follow the default opener', () => {
  it('claimed → plugin view; "No plugin" → null (openFile hands it to the system app); outside the vault needs external + bridge', async () => {
    const { setFileOpener, BUILTIN_OPENER } = await import('@amadeus/plugins/pluginStore')
    claimed.office = [{ pluginId: 'docx', item: { id: 'docx', extensions: ['.docx'], mount: () => {} } }]
    try {
      expect(fileViewRef('Docs/Report.docx')).toEqual({ type: 'amadeus-plugin-file', params: { filePath: 'Docs/Report.docx' } })
      expect(fileViewRef('/tmp/Report.docx')).toBeNull() // not external-aware
      setFileOpener('.docx', BUILTIN_OPENER)
      expect(fileViewRef('Docs/Report.docx')).toBeNull()
    } finally {
      setFileOpener('.docx', '')
      claimed.office = []
    }
    expect(fileViewRef('Docs/Report.docx')).toBeNull() // no plugin claims it
  })
})
