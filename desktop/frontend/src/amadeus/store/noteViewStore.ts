/** 「笔记视图」(Bases 式)渲染端 store:一张视图的行 = source.folder 直属笔记(实时)。
 *  行不存 .db —— props(path/title/frontmatter)从主进程 listPageProps 拉;单元格读写直落笔记 frontmatter。
 *  外部改动(Properties 面板/其他编辑器/外部增删)经 watcher 回灌;自写走原子账本不回声。
 *  写穿:setProp 乐观改本地 + per(note,key) 500ms 防抖(照 dbStore 先例)。 */
import { create } from 'zustand'
import type { PageProps } from '@amadeus-shared/ipc'
import { cellToFmValue } from '@amadeus-shared/db/pageFrontmatter'
import type { CellValue, ColumnType } from '@amadeus-shared/db/schema'
import { amadeus } from '../api'
import { translate } from '../../i18n'
import { birthNoteFile, cascadeFdAfterRename, renameNoteWithEditors, remapScopePaths, usePageStore } from './pageStore'
import { fdDirOf } from '../lib/fd'
import { flushUnifiedPath, unifiedPatchFm } from '../unified/lifecycle'

export interface FolderView {
  status: 'loading' | 'ok' | 'error'
  props: PageProps[]
}

interface NoteViewState {
  folders: Record<string, FolderView>
  /** 幂等加载:已 ok 的 folder 跳过。 */
  load(folder: string): Promise<void>
  refresh(folder: string): Promise<void>
  /** 改一格属性:乐观更新本地 + 防抖写笔记 frontmatter。 */
  setProp(folder: string, notePath: string, key: string, value: CellValue | undefined, type: ColumnType): void
  /** 同 setProp,值是 frontmatter 原值(undefined = 删键)。撤销走这里:经格子值折算一遍写不回「12 天」这样的原文。 */
  writeProp(folder: string, notePath: string, key: string, fmVal: unknown): void
  /** 列改名 = 跨该文件夹所有笔记重写 frontmatter 键(旧键删、新键置)。 */
  renameProp(folder: string, oldKey: string, newKey: string): Promise<void>
  /** 新行 = 在文件夹里建一篇「未命名」笔记;返回其 vault 相对路径。 */
  addNote(folder: string, preferredName?: string): Promise<string>
  /** 删行 = 删对应笔记文件(调用方负责二次确认)。 */
  deleteNote(folder: string, notePath: string): Promise<void>
  /** 一次删几篇:一篇一篇地删,全删完再刷新。 */
  deleteNotes(folder: string, notePaths: readonly string[]): Promise<void>
  /** 改 Page Name = 重命名笔记文件。 */
  renameNote(folder: string, notePath: string, newTitle: string): Promise<string>
}

interface PendingProp {
  root: string
  generation: number
  path: string
  patch: Record<string, unknown>
  write: typeof amadeus.setPageFrontmatter
  timer?: ReturnType<typeof setTimeout>
}
const pending = new Map<string, PendingProp>()
const inFlight = new Map<string, Promise<void>>()
const WRITE_DELAY = 500
const loaded = new Set<string>()
const reads = new Map<string, Promise<void>>()
let generation = 0
let watching = false

function watchVaultScope(): void {
  if (watching) return
  watching = true
  usePageStore.subscribe((next, previous) => {
    if (next.vaultRoot === previous.vaultRoot && next.onlineVault?.account === previous.onlineVault?.account) return
    generation++
    for (const edit of pending.values()) clearTimeout(edit.timer)
    loaded.clear()
    reads.clear()
    useNoteViewStore.setState({ folders: {} })
  })
  // watcher 回灌:内容改 → 刷新含该笔记的已载 folder;结构改(无 path)→ 刷新全部已载 folder。
  if (typeof window !== 'undefined' && window.amadeus) {
    amadeus.onExternalChange?.((p) => {
      for (const folder of loaded) {
        const inFolder = folder === '' ? !p.includes('/') : p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes('/')
        if (inFolder) void useNoteViewStore.getState().refresh(folder)
      }
    })
    amadeus.onStructureChange?.(() => {
      for (const folder of loaded) void useNoteViewStore.getState().refresh(folder)
    })
  }
}

async function flushProp(key: string): Promise<void> {
  for (;;) {
    const prior = inFlight.get(key)
    if (prior) { await prior; continue }
    const edit = pending.get(key)
    if (!edit) return
    clearTimeout(edit.timer)
    if (edit.generation !== generation || edit.root !== usePageStore.getState().vaultRoot) throw new Error('vault-scope-changed')
    const save = Promise.resolve().then(async () => {
      if (edit.generation !== generation || edit.root !== usePageStore.getState().vaultRoot) throw new Error('vault-scope-changed')
      // An open unified editor owns the frontmatter. Otherwise use the bridge captured when the edit was made.
      const patched = unifiedPatchFm(edit.path, edit.patch)
      if (patched) {
        await patched
        if (edit.generation !== generation) throw new Error('vault-scope-changed')
        // The editor's ordinary patch promise settles even on write failure.
        await flushUnifiedPath(edit.path, true)
      } else {
        await edit.write(edit.path, edit.patch, true)
      }
      if (pending.get(key) === edit) pending.delete(key)
    })
    inFlight.set(key, save)
    try { await save } finally { inFlight.delete(key) }
  }
}

export function flushNoteViewProps(): Promise<void> | undefined {
  const edits = [...pending].filter(([, edit]) => edit.generation === generation)
  if (edits.length) return Promise.all(edits.map(([key]) => flushProp(key))).then(() => {})
}

export const useNoteViewStore = create<NoteViewState>((set, get) => ({
  folders: {},

  async load(folder) {
    if (get().folders[folder]?.status === 'ok') return
    return reads.get(folder) ?? get().refresh(folder)
  },

  refresh(folder) {
    watchVaultScope()
    const started = generation
    // Register before notifying synchronous subscribers. An explicit refresh always
    // starts a new scan. Older callers follow the newest result in the same vault.
    const request: Promise<void> = Promise.resolve().then(async () => {
      if (started !== generation) return
      try {
        const incoming = await amadeus.listPageProps(folder)
        if (started !== generation) return
        if (reads.get(folder) !== request) return reads.get(folder)
        const props = incoming.map((p) => {
          const fm = { ...p.fm }
          for (const edit of pending.values()) if (edit.generation === generation && edit.path === p.path) {
            for (const [key, value] of Object.entries(edit.patch)) {
              if (value === undefined) delete fm[key]
              else fm[key] = value
            }
          }
          return { ...p, fm }
        })
        loaded.add(folder)
        set((s) => ({ folders: { ...s.folders, [folder]: { status: 'ok', props } } }))
      } catch {
        if (started !== generation) return
        if (reads.get(folder) !== request) return reads.get(folder)
        set((s) => ({ folders: { ...s.folders, [folder]: { status: 'error', props: s.folders[folder]?.props ?? [] } } }))
      } finally {
        if (reads.get(folder) === request) reads.delete(folder)
      }
    })
    reads.set(folder, request)
    set((s) => ({
      folders: { ...s.folders, [folder]: { status: s.folders[folder]?.status ?? 'loading', props: s.folders[folder]?.props ?? [] } },
    }))
    return request
  },

  setProp(folder, notePath, key, value, type) {
    get().writeProp(folder, notePath, key, cellToFmValue(value, type))
  },

  writeProp(folder, notePath, key, fmVal) {
    const root = usePageStore.getState().vaultRoot
    if (!root) return
    watchVaultScope()
    const write = amadeus.setPageFrontmatter.bind(amadeus)
    set((s) => {
      const fv = s.folders[folder]
      if (!fv) return s
      const props = fv.props.map((p) => {
        if (p.path !== notePath) return p
        const fm = { ...p.fm }
        if (fmVal === undefined) delete fm[key]
        else fm[key] = fmVal
        return { ...p, fm }
      })
      return { folders: { ...s.folders, [folder]: { ...fv, props } } }
    })
    const tk = JSON.stringify([generation, notePath, key])
    clearTimeout(pending.get(tk)?.timer)
    const edit: PendingProp = { root, generation, path: notePath, patch: { [key]: fmVal }, write }
    pending.set(tk, edit)
    edit.timer = setTimeout(() => { void flushProp(tk).catch(() => {}) }, WRITE_DELAY)
  },

  async renameProp(folder, oldKey, newKey) {
    // 刚改的格子还在等着写:先写完,不然旧键会在改名之后又被写回来
    await flushNoteViewProps()
    const fv = get().folders[folder]
    if (!fv) return
    try { await Promise.all(
      fv.props.map((p) => {
        if (!(oldKey in p.fm)) return Promise.resolve()
        const patch = { [oldKey]: undefined, [newKey]: p.fm[oldKey] }
        return unifiedPatchFm(p.path, patch) ?? amadeus.setPageFrontmatter(p.path, patch) // 同 setProp(G1-05)
      }),
    ) } finally { await get().refresh(folder) }
  },

  async addNote(folder, preferredName) {
    const titles = new Set((get().folders[folder]?.props ?? []).map((p) => p.title.toLowerCase()))
    // 默认名会变成**真实文件名**,必须跟当前语言走(i18n.tsx「落盘产物的默认名」一节的规矩);
    // 编号名从同一个 base 派生,防两者词干漂移(第一行「未命名」第二行「Untitled 2」)。
    const base = preferredName?.replace(/[\\/:*?"<>|]/g, ' ').trim() || translate('amadeus.default.note')
    let name = base
    let i = 1
    for (;;) {
      while (titles.has(name.toLowerCase())) name = `${base} ${++i}`
      const notePath = folder ? `${folder}/${name}.md` : `${name}.md`
      // 素文件出生(评审 G4-12;此前 newPage 生 v3)。没建成(已提示)→ 抛,调用方不拿不存在的路径去写属性 / 打开。
      const r = await birthNoteFile(notePath)
      if (r === 'failed') throw new Error(`create failed: ${notePath}`)
      if (r === 'created') {
        await get().refresh(folder)
        return notePath
      }
      // 'exists':并发的另一次新建刚占了这个名字 / 列表还没刷新到 → 换下一个名字,**绝不认领**已有笔记
      // (认领了,调用方随后写的属性就盖进了别人的笔记;Codex 评审实测两次并发新建返回同一路径)。
      titles.add(name.toLowerCase())
      if (i > 999) throw new Error(`create failed: ${notePath}`)
    }
  },

  async deleteNote(folder, notePath) {
    // ⚠️ 必须走 pageStore.deletePage,别直打 IPC:那条路上挂着整串善后 —— 退休 unified 实例
    //    (不退休的话,被删笔记若正开在编辑器里,它 800ms 的防抖写会把文件**复活**)、级联 .fd、
    //    清各 scope 的 activeNotePath、广播给攥着该路径的编辑器标签改指。这里删的是「笔记视图」
    //    的一行,而那一行完全可能正开在旁边的标签里(2026-08-20)。
    await get().deleteNotes(folder, [notePath])
  },

  async deleteNotes(folder, notePaths) {
    // 正开着的那篇(或它的子页面)放到最后:删掉它时会跳到剩下的第一篇,放在前面就会跳到马上要删的笔记上
    const active = usePageStore.getState().activePage
    const isOpen = (p: string): boolean => !!active && (active === p || active.startsWith(`${fdDirOf(p)}/`))
    for (const path of [...notePaths].sort((a, b) => Number(isOpen(a)) - Number(isOpen(b)))) await usePageStore.getState().deletePage(path)
    await get().refresh(folder)
  },

  async renameNote(folder, notePath, newTitle) {
    if (!newTitle.trim()) return notePath
    let path = notePath
    try {
      // 改名触发全库引用重写:所有编辑器面板先落盘,防待存旧文本盖掉重写结果(Codex 评审 P1)。
      const newPath = await renameNoteWithEditors(notePath, newTitle.trim())
      path = newPath
      if (newPath !== notePath) {
        remapScopePaths(notePath, newPath, 'file') // 开着这页的面板跟着换路径,防旧路径被写活
        await cascadeFdAfterRename(notePath, newPath) // .fd 子页面文件夹跟随改名
      }
    } catch {
      /* 撞名/非法名:忽略,refresh 会还原显示 */
    }
    await get().refresh(folder)
    return path
  },
}))
