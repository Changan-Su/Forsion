// @vitest-environment happy-dom
/** 工作区文件预览里的本机 .pdf 听「默认打开方式」(2026-11-04):插件认领了库外 PDF(声明 external)→ openFile 进它的视图;
 *  没认领照旧 wsfile;远程会话的文件没有 path,不走这条;别的后缀照旧同步开。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  panels: [] as Array<{ id: string; params: Record<string, unknown> }>,
  openView: vi.fn(), activate: vi.fn(), openFile: vi.fn(), claimed: false,
  match: vi.fn(), rel: null as string | null,
}))
vi.mock('@lcl/engine', () => ({ useWorkspace: { getState: () => ({ api: { panels: m.panels }, openView: m.openView, activateLeaf: m.activate }) } }))
vi.mock('../builtins', () => ({ openLocalHtml: () => false }))
vi.mock('../services/fileKinds', () => ({ b64ToBytes: () => new Uint8Array() }))
vi.mock('../amadeus/plugins/pluginStore', () => ({ matchFileType: m.match }))
vi.mock('../amadeusNav', () => ({ openFile: m.openFile }))
vi.mock('../openFileInstall', () => ({ vaultRelOf: () => m.rel }))
import { openWsFile } from './wsFileNav'

const settle = () => new Promise((r) => setTimeout(r, 0))
const target = (path?: string) => ({ name: path?.split('/').pop() ?? 'x.pdf', path, load: async () => null })

beforeEach(() => {
  vi.clearAllMocks()
  m.panels = []
  m.match.mockImplementation(() => (m.claimed ? { id: 'pdf' } : undefined))
  m.claimed = false
  m.rel = null
})

describe('openWsFile × 本机 PDF', () => {
  it('插件认领了 → openFile(绝对路径)开新标签,不开 wsfile、不顶掉当前标签', async () => {
    m.claimed = true
    openWsFile(target('/Users/a/Desktop/Book.PDF'))
    await settle()
    expect(m.match).toHaveBeenCalledWith('/Users/a/Desktop/Book.PDF')
    expect(m.openFile).toHaveBeenCalledWith('/Users/a/Desktop/Book.PDF', { newTab: true })
    expect(m.openView).not.toHaveBeenCalled()
  })
  it('插件认领了、同一份已在插件视图里开着 → 交给 openFile 聚焦它;⌘ 点(newTab)照样另开', async () => {
    m.claimed = true
    m.panels = [{ id: 'v1', params: { __type: 'amadeus-plugin-file', filePath: '/Users/a/Book.pdf' } }]
    openWsFile(target('/Users/a/Book.pdf'))
    await settle()
    expect(m.openFile).toHaveBeenLastCalledWith('/Users/a/Book.pdf', undefined)
    openWsFile(target('/Users/a/Book.pdf'), { newTab: true })
    await settle()
    expect(m.openFile).toHaveBeenLastCalledWith('/Users/a/Book.pdf', { newTab: true })
  })
  it('库里的那份按库内路径开(不另开一份库外视图去抢同一个批注文件)', async () => {
    m.claimed = true
    m.rel = 'Papers/Book.pdf'
    m.panels = [{ id: 'v1', params: { __type: 'amadeus-plugin-file', filePath: 'Papers/Book.pdf' } }]
    openWsFile(target('/Users/a/Vault/Papers/Book.pdf'))
    await settle()
    expect(m.match).toHaveBeenCalledWith('Papers/Book.pdf')
    expect(m.openFile).toHaveBeenCalledWith('Papers/Book.pdf', undefined)
  })
  it('没认领 → 照旧 wsfile 标签', async () => {
    openWsFile(target('/Users/a/Desktop/Book.pdf'))
    await settle()
    expect(m.openFile).not.toHaveBeenCalled()
    expect(m.openView).toHaveBeenCalledWith('wsfile', { path: '/Users/a/Desktop/Book.pdf', name: 'Book.pdf' }, 'main', { newTab: true })
  })
  it('没认领、同一份已开着 → 聚焦那个标签', async () => {
    m.panels = [{ id: 'p1', params: { __type: 'wsfile', path: '/Users/a/Book.pdf' } }]
    openWsFile(target('/Users/a/Book.pdf'))
    await settle()
    expect(m.activate).toHaveBeenCalledWith('p1')
    expect(m.openView).not.toHaveBeenCalled()
  })
  it('远程会话的文件(没有 path)→ 瞬态 wsfile,不查插件', async () => {
    m.claimed = true
    openWsFile(target(undefined))
    await settle()
    expect(m.match).not.toHaveBeenCalled()
    expect(m.openView).toHaveBeenCalledWith('wsfile', expect.objectContaining({ tkey: expect.any(String) }), 'main', { newTab: true })
  })
  it('Office 三种同 PDF:认领了进插件视图(库里按库内路径),没认领 / 选了「不用插件」照旧 wsfile;宏格式不问插件', async () => {
    m.claimed = true
    openWsFile(target('/Users/a/Desktop/Report.DOCX'))
    await settle()
    expect(m.openFile).toHaveBeenCalledWith('/Users/a/Desktop/Report.DOCX', { newTab: true })
    m.rel = 'Docs/Sheet.xlsx'
    openWsFile(target('/Users/a/Vault/Docs/Sheet.xlsx'))
    await settle()
    expect(m.match).toHaveBeenCalledWith('Docs/Sheet.xlsx')
    expect(m.openFile).toHaveBeenCalledWith('Docs/Sheet.xlsx', { newTab: true })
    m.claimed = false // 没认领,或默认打开方式选了「不用插件」(findFileType 回 undefined)
    m.rel = null
    openWsFile(target('/Users/a/Desktop/Deck.pptx'))
    await settle()
    expect(m.openView).toHaveBeenCalledWith('wsfile', { path: '/Users/a/Desktop/Deck.pptx', name: 'Deck.pptx' }, 'main', { newTab: true })
    m.match.mockClear()
    openWsFile(target('/Users/a/Desktop/Macro.docm'))
    expect(m.match).not.toHaveBeenCalled()
  })
  it('别的后缀照旧同步开(不多等一拍)', () => {
    m.claimed = true
    openWsFile(target('/Users/a/notes.txt'))
    expect(m.openView).toHaveBeenCalledWith('wsfile', { path: '/Users/a/notes.txt', name: 'notes.txt' }, 'main', { newTab: true })
    expect(m.match).not.toHaveBeenCalled()
  })
})
