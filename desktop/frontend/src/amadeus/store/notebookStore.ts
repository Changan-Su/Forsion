/** 笔记本(`X.notebook.md`)的目录:读、加页、删页、排序。页里写的字归 drawingStore,一页一份,互不相干。
 *
 *  不变量:
 *  - 目录只经 `editDirectory` 改:读盘 → editNotebook → 比对后写,写输了重读再来。读不出就停手,绝不写回。
 *  - 加页先写页文件再进目录;删页先出目录再把页文件移进回收站。中断只会留下「没排进来」的页(见 loosePages)。
 *  - 目录里只有页的文件名。改名、移动、删除整本由 `.fd` 的级联带着页文件夹走,目录不用改。 */
import { create } from 'zustand'
import { editNotebook, isNotebookPath, loosePages, newNotebookText, newPageFile, notebookPagePath, readNotebook, readNotebookView, type NotebookEdit, type NotebookView } from '@amadeus-shared/notebook'
import { blankDrawing, BLANK_SCENE_JSON, isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { DEFAULT_BOARD, readBoard, writeBoard, type BoardSettings } from '@amadeus-shared/excalidraw/board'
import { splitBoard } from '@amadeus-shared/notebookSplit'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { amadeus } from '../api'
import { fileViewKey, readFileView, writeFileView } from '../lib/fileViewMemory'
import { collectInk, drawingUnsaved, useDrawStore } from './drawingStore'
import { onNotePathGone, trashVaultFiles, usePageStore } from './pageStore'

export interface Notebook {
  /** missing = 文件不在或读不到;bad = 在,但不是笔记本目录。两种都不许写。 */
  status: 'loading' | 'ok' | 'missing' | 'bad'
  /** 页序(文件名)。 */
  pages: string[]
  /** 目录里记的滚动方式。读不到或不是笔记本时回落到 flip。 */
  view: NotebookView
}

interface NotebookState {
  books: Record<string, Notebook>
  /** 现在翻到哪一页(文件名)。本机记着,各设备各记各的。 */
  at: Record<string, string>
  load(path: string): Promise<void>
  goTo(path: string, file: string): void
}

const slash = (p: string): string => p.replace(/\\/g, '/')
const root = (): string | null => usePageStore.getState().vaultRoot

export const useNotebooks = create<NotebookState>((set, get) => ({
  books: {},
  at: {},
  async load(path) {
    path = slash(path)
    const at = root()
    if (!at) return
    if (!get().books[path]) set((s) => ({ books: { ...s.books, [path]: { status: 'loading', pages: [], view: 'flip' } } }))
    const text = await amadeus.readTextFile(path).catch(() => null)
    if (root() !== at) return
    const pages = text === null ? null : readNotebook(text)
    if (pages) return publish(path, pages, readNotebookView(text!) ?? 'flip')
    const known = get().books[path]
    // 已经开着的本子一时读不到(正在同步、盘忙):页还在屏幕上,先留着
    if (known?.status === 'ok' && text === null) return
    set((s) => ({ books: { ...s.books, [path]: { status: text === null ? 'missing' : 'bad', pages: [], view: 'flip' } } }))
  },
  goTo(path, file) {
    path = slash(path)
    if (get().at[path] === file) return
    set((s) => ({ at: { ...s.at, [path]: file } }))
    writeFileView('notebook', fileViewKey('notebook', root(), path), { page: file })
  },
}))

function publish(path: string, pages: string[], view: NotebookView): void {
  useNotebooks.setState((s) => {
    const old = s.books[path]
    const same = old?.status === 'ok' && old.view === view && old.pages.length === pages.length && old.pages.every((f, i) => f === pages[i])
    const books = same ? s.books : { ...s.books, [path]: { status: 'ok' as const, pages, view } }
    // 正看着的那页没了(别的设备删的):停在它原来的位置上
    const at = s.at[path] ?? readFileView('notebook', fileViewKey('notebook', root(), path))?.page
    const here = at && pages.includes(at) ? at : pages[Math.min(Math.max(0, old?.pages.indexOf(at ?? '') ?? 0), pages.length - 1)]
    return { books, ...(here && here !== s.at[path] ? { at: { ...s.at, [path]: here } } : {}) }
  })
}

const queues = new Map<string, Promise<unknown>>()
/** 同一本的改动排队做:两次加页不能都从同一份旧目录算起。 */
function inOrder<T>(path: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(path) ?? Promise.resolve()).then(job, job)
  const tail = run.catch(() => {})
  queues.set(path, tail)
  void tail.then(() => { if (queues.get(path) === tail) queues.delete(path) })
  return run
}

/** 改目录。false = 没写成(读不出、文件没了、换了库、一直被别处抢先),盘上原样。
 *  `at` = 这件事开始时的库:前面还有别的步骤时由调用方在第一步之前取,中途换了库就停,不写进新库里同名的本子。 */
export function editDirectory(path: string, edit: NotebookEdit, at = root()): Promise<boolean> {
  path = slash(path)
  return inOrder(path, async () => {
    for (let attempt = 0; at && attempt < 5; attempt++) {
      if (root() !== at) return false
      const text = await amadeus.readTextFile(path).catch(() => null)
      const next = text === null ? null : editNotebook(text, edit)
      if (text === null || next === null) return false
      if (next !== text) {
        const r = await amadeus.writeTextFile(path, next, { base: textFingerprint(text), expectedRoot: at, strictExisting: true }).catch(() => null)
        if (r === null) return false
        if (r && !r.ok) continue
      }
      if (root() === at) publish(path, readNotebook(next)!, readNotebookView(next) ?? 'flip')
      return true
    }
    return false
  })
}

export type PagePaper = Partial<Pick<BoardSettings, 'paper' | 'landscape' | 'gridH' | 'gridV' | 'pattern' | 'gridOpacity'>>
const paperOf = (s: PagePaper): PagePaper => ({ paper: s.paper, landscape: s.landscape, gridH: s.gridH, gridV: s.gridV, pattern: s.pattern, gridOpacity: s.gridOpacity ?? 100 })
export const pageText = (paper: PagePaper): string => writeBoard(blankDrawing(BLANK_SCENE_JSON), { ...DEFAULT_BOARD, ...paper })

/** 写一个新的页文件,返回文件名。名字撞上就换一个。 */
async function writePage(path: string, text: string, taken: readonly string[], at: string): Promise<string | null> {
  const used = [...taken]
  for (let i = 0; i < 4; i++) {
    const file = newPageFile(used)
    const r = await amadeus.writeTextFile(notebookPagePath(path, file), text, { create: true, expectedRoot: at }).catch(() => null)
    if (r === null) return null
    if (!r || r.ok) return file
    used.push(file)
  }
  return null
}

async function insertText(path: string, text: string, after: string | null | undefined, at = root()): Promise<string | null> {
  path = slash(path)
  const book = useNotebooks.getState().books[path]
  if (book?.status !== 'ok' || !at || root() !== at) return null
  const file = await writePage(path, text, book.pages, at)
  if (!file) return null
  const listed = await editDirectory(path, { op: 'insert', files: [file], after }, at)
  void usePageStore.getState().refreshStructure() // 目录没写成时,这一页要能在「没排进来」里看见
  return listed ? file : null
}

/** 把这几页还没存的笔迹写下去。返回没写成的那些。 */
export async function flushPages(path: string, files: readonly string[]): Promise<string[]> {
  collectInk()
  const pages = files.map((f) => [f, notebookPagePath(path, f)] as const)
  await Promise.all(pages.map(([, page]) => useDrawStore.getState().flush(page).catch(() => {})))
  return pages.filter(([, page]) => drawingUnsaved(page)).map(([f]) => f)
}

/** 加一张空白页。after:跟在哪一页后面,null = 最前面,不给 = 最后面。返回文件名;没加成 = null。 */
export const addPage = (path: string, paper: PagePaper, after?: string | null): Promise<string | null> => insertText(path, pageText(paperOf(paper)), after)

/** 复制一页,放在它后面。先把还没存的笔迹写下去;写不下去就不复制,免得副本少几笔还看不出来。 */
export async function duplicatePage(path: string, file: string): Promise<string | null> {
  const at = root()
  if ((await flushPages(slash(path), [file])).length) return null
  const text = await amadeus.readTextFile(notebookPagePath(slash(path), file)).catch(() => null)
  return text === null ? null : insertText(path, text, file, at)
}

/** 删页(本子里至少留一页)。返回撤销:把那几页原样放回原来的位置;null = 没删成。 */
export async function removePages(path: string, files: readonly string[]): Promise<null | (() => Promise<boolean>)> {
  path = slash(path)
  const at = root()
  const pages = useNotebooks.getState().books[path]?.pages ?? []
  const gone = pages.filter((f) => files.includes(f))
  if (!gone.length || gone.length >= pages.length) return null
  if ((await flushPages(path, gone)).length) return null
  if (!(await editDirectory(path, { op: 'remove', files: gone }, at))) return null
  // 出了目录,画布才换走,换走之前可能又写了几笔:再存一次,撤销用的底稿以这时盘上的为准。这一次没存成的页留在文件夹里,不进回收站
  const stuck = await flushPages(path, gone)
  const kept = await Promise.all(gone.map((f) => amadeus.readTextFile(notebookPagePath(path, f)).catch(() => null)))
  if (root() !== at) return null
  await trashVaultFiles(gone.filter((f) => !stuck.includes(f)).map((f) => notebookPagePath(path, f)))
  void usePageStore.getState().refreshStructure()
  return async () => {
    let ok = true
    for (const [i, file] of gone.entries()) {
      const text = kept[i]
      const back = text === null || !at ? null : await amadeus.writeTextFile(notebookPagePath(path, file), text, { create: true, expectedRoot: at }).catch(() => null)
      // 名字还占着 = 页文件没删掉,内容还在盘上,排回去就行
      if (back === null) { ok = false; continue }
      const before = pages.slice(0, pages.indexOf(file)).reverse().find((f) => (useNotebooks.getState().books[path]?.pages ?? []).includes(f)) ?? null
      ok = (await editDirectory(path, { op: 'insert', files: [file], after: before }, at)) && ok
    }
    void usePageStore.getState().refreshStructure()
    return ok
  }
}

export const movePages = (path: string, files: readonly string[], after: string | null): Promise<boolean> => editDirectory(path, { op: 'move', files, after })

/** Change the notebook's persisted view without changing its pages. Ink that is still waiting is saved first, because the canvases
 *  are mounted anew. Returns false when that ink, the vault or the directory is unavailable, or the write loses its compare-and-set retries. */
export async function setNotebookView(path: string, view: NotebookView): Promise<boolean> {
  path = slash(path)
  const at = root()
  const unsaved = await flushPages(path, useNotebooks.getState().books[path]?.pages ?? [])
  return !unsaved.length && editDirectory(path, { op: 'view', view }, at)
}

/** 这一页的纸。读不出 = null。 */
export async function paperOfPage(path: string, file: string): Promise<PagePaper | null> {
  const page = notebookPagePath(slash(path), file)
  const entry = useDrawStore.getState().entries[page]
  if (entry?.status === 'ok') return entry.settings
  const text = await amadeus.readTextFile(page).catch(() => null)
  return text === null ? null : readBoard(text)
}

/** 换纸:这几页各改各的文件,只改 `paper` 里给的那几项。返回撤销(每页换回原来的纸)。 */
export async function setPagePaper(path: string, files: readonly string[], paper: PagePaper): Promise<() => Promise<void>> {
  const before: [file: string, paper: PagePaper][] = []
  for (const file of files) {
    const page = notebookPagePath(slash(path), file)
    const store = useDrawStore.getState()
    const open = !!store.entries[page]
    await store.load(page, page)
    const entry = useDrawStore.getState().entries[page]
    if (entry?.status !== 'ok') continue
    before.push([file, Object.fromEntries(Object.keys(paper).map((key) => [key, entry.settings[key as keyof PagePaper] ?? null]))])
    await store.setSettings(page, paper)
    if (!open) store.release(page)
  }
  return async () => { for (const [file, old] of before) await setPagePaper(path, [file], old) }
}

/** 把文件夹里没排的一页放到最后。读不出的不放;它要是没有纸(原来是无限白板),放进去以后配上这本的纸。 */
export async function takeInPage(path: string, file: string): Promise<boolean> {
  path = slash(path)
  const at = root()
  const last = useNotebooks.getState().books[path]?.pages.at(-1)
  const own = await paperOfPage(path, file)
  if (!own || !(await editDirectory(path, { op: 'insert', files: [file] }, at))) return false
  const like = !own.paper && last ? await paperOfPage(path, last) : null
  if (like?.paper) await setPagePaper(path, [file], { paper: like.paper, landscape: like.landscape })
  return true
}

/** 页文件夹里有、目录里没排的页。 */
export const looseIn = (path: string, files: readonly string[]): string[] => {
  const book = useNotebooks.getState().books[slash(path)]
  return book?.status === 'ok' ? loosePages(slash(path), book.pages, files) : []
}

/** 先把每一页写成,再写目录。名字被占 → 'exists'。没写成时把写过的页移进回收站;目录写没写成说不准时先读回来看,
 *  读不出就把页留着:多几张没用的页看得见、能删,目录指着没了的页就是一本坏的。 */
async function createWith(path: string, texts: readonly string[], at: string): Promise<'ok' | 'exists' | 'failed'> {
  const taken = await amadeus.readTextFile(path).catch(() => undefined)
  if (taken !== null) return taken === undefined ? 'failed' : 'exists' // 读失败不当成没有这个文件
  const files: string[] = []
  const undo = async (): Promise<void> => { if (files.length && root() === at) await trashVaultFiles(files.map((f) => notebookPagePath(path, f))) }
  for (const text of texts) {
    const file = await writePage(path, text, files, at)
    if (!file) { await undo(); return 'failed' }
    files.push(file)
  }
  const text = newNotebookText(files)
  const r = await amadeus.writeTextFile(path, text, { create: true, expectedRoot: at }).catch(() => null)
  if (r === null || (r && !r.ok)) {
    if (root() !== at) return 'failed'
    const now = await amadeus.readTextFile(path).catch(() => undefined)
    if (now !== text) {
      if (now !== undefined) await undo()
      return typeof now === 'string' ? 'exists' : 'failed'
    }
  }
  if (root() === at) publish(path, files, 'flip')
  return 'ok'
}

/** 新建一本,里面一张空白页。 */
export async function createNotebookFiles(path: string, paper: PagePaper): Promise<'ok' | 'exists' | 'failed'> {
  const at = root()
  return at ? createWith(slash(path), [pageText(paperOf(paper))], at) : 'failed'
}

/** 把一块纸张白板转成笔记本:在它旁边新写一本同名的,名字有人用了就在后面加数字。
 *  先把白板上还没存的笔迹照常存进它自己的文件;除此以外不动原文件。
 *  'unsaved' = 白板上还有存不下去的笔迹,这时转出来的会少几笔,所以不转。 */
export async function convertBoard(source: string): Promise<{ path: string } | 'unsaved' | 'unreadable' | 'failed'> {
  source = slash(source)
  const at = root()
  if (!at || !isDrawingPath(source)) return 'failed'
  await useDrawStore.getState().flush(source).catch(() => {})
  if (drawingUnsaved(source)) return 'unsaved'
  const text = await amadeus.readTextFile(source).catch(() => null)
  const pages = text === null ? null : splitBoard(text)
  if (!pages) return 'unreadable'
  const stem = source.replace(/\.excalidraw(\.md)?$/i, '')
  for (let n = 1; n < 100; n++) {
    if (root() !== at) return 'failed'
    const path = `${stem}${n > 1 ? ` ${n}` : ''}.notebook.md`
    const made = await createWith(path, pages, at)
    if (made === 'exists') continue
    if (made === 'failed') return 'failed'
    void usePageStore.getState().refreshStructure()
    return { path }
  }
  return 'failed'
}

amadeus?.onExternalChange?.((p) => {
  const path = slash(p)
  if (isNotebookPath(path) && useNotebooks.getState().books[path]) void useNotebooks.getState().load(path)
})

onNotePathGone((from, kind, to) => {
  const hit = (p: string): boolean => p === from || (kind === 'prefix' && p.startsWith(`${from}/`))
  useNotebooks.setState((s) => {
    const move = <T,>(map: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(map)
      .flatMap(([p, v]) => (!hit(p) ? [[p, v]] : to ? [[to + p.slice(from.length), v]] : [])))
    return { books: move(s.books), at: move(s.at) }
  })
})

// 换了库:同名路径是另一本
let vault = usePageStore.getState().vaultRoot
usePageStore.subscribe((s) => {
  if (s.vaultRoot === vault) return
  vault = s.vaultRoot
  useNotebooks.setState({ books: {}, at: {} })
})
