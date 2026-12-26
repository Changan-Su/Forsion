import { requestLink } from '../lib/linkRequest'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { holdInteraction } from '../../services/interactionLock'
import { createContext, useContext } from 'react'
import { create, useStore } from 'zustand'
import type { FocusPlace } from '../blocks/registry'
import { bumpNextId, generateColumnId, generateRowId, nextBlockId, stripPageBasename } from '@amadeus-shared/compiler/names'
import { compile, parsePageSource } from '@amadeus-shared/compiler'
import type {
  BlockEntry,
  BlockId,
  ColumnId,
  ColumnNode,
  LoadedPage,
  PageManifest,
  RowId,
  RowNode,
  StackNode,
} from '@amadeus-shared/compiler/types'
import { pageKey, resolvePageName } from '@amadeus-shared/links'
import { parseAppRefInner } from '../../../../shared/appRefs'
import { parseBlockSubpath, parsePdfLinkInner, parseMediaLinkInner, splitLinkInner } from '@amadeus-shared/pdfLink'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { patchFmExtraText } from '@amadeus-shared/db/pageFrontmatter'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { amadeus } from '../api'
import type { OnlineVaultRef, VaultInfo } from '@amadeus-shared/ipc'
import { computeFdChildren, fdDirOf, isNoteMd, nearestFd, noteOfFd } from '../lib/fd'
import { resolveFileLink, resolveFileName, resolveVaultPath } from '../lib/vaultFiles'
import { makeUndoStack, type Snap } from '../lib/undoHistory'
import { useUiStore } from './uiStore'
import { flushNoteViewProps } from './noteViewStore'
import { awaitTypingQuiet, installTypingGuard, noteLocalEdit } from './typingGuard'
import { flushUnifiedPath, flushUnifiedScopes, holdUnifiedPath, pathHit, retireUnifiedPath, unifiedPatchFm } from '../unified/lifecycle'
import { remapNotePageStylePrefix, remapNoteViewMemory } from '../unified/viewMemory'
import { remapFileViews } from '../lib/fileViewMemory'
import { mergeMovedText, toastRenameCopy, toastSaveFailed, writeConflictCopy } from '../unified/writeSafety'
import { track } from '../../achievements/store'
import { act } from '../../activity/log'
import { registerMessages, translate } from '../../i18n'
import { ipcErrorCode, ipcErrorText } from '../../ipcError'
import { sharedEntryFor, useSharedVault } from '../../stores/sharedVaultStore'
import { askNoteBirth, hasNoteBirthProviders } from '../plugins/templateHooks'
import { markPluginCreated } from '../plugins/pluginCreated'

registerMessages({
  'amadeus.share.notShared': { zh: '{name} 没有把这一页共享给你', en: "{name} hasn't shared this page with you" },
  'pagestore.error.renameUnsupportedType': { zh: '该文件类型不支持在标题栏改名', en: 'This file type cannot be renamed from the title bar' },
  'pagestore.error.fdNameTaken': { zh: '目标名称已被同名 .fd 文件夹占用', en: 'That name is already taken by a .fd folder' },
  'pagestore.error.moveIntoOwnSubpage': { zh: '不能移动到该笔记自己的子页面里', en: "A note can't be moved into its own subpages" },
  'pagestore.error.fdExistsAtDest': { zh: '目标位置已存在同名 .fd 文件夹', en: 'A .fd folder with the same name already exists at the destination' },
  'pagestore.error.fdMoveFailed': { zh: '子页面文件夹未跟随移动：{err}', en: "The subpage folder didn't move along with the note: {err}" },
  'pagestore.notify.movedToTrash': { zh: '已移入回收站', en: 'Moved to trash' },
  'pagestore.birth.failed': { zh: '没能新建「{name}」：{reason}', en: 'Couldn’t create "{name}": {reason}' },
  'pagestore.birth.unknown': { zh: '文件没有建成', en: 'the file wasn’t created' },
  'pagestore.rename.vaultChanged': { zh: '智库已切换，请在原智库里重命名。', en: 'The vault has changed. Rename the note in its original vault.' },
  'pagestore.birth.vaultChanged': { zh: '等插件准备内容时换了智库', en: 'the library changed while a plugin was preparing it' },
  'pagestore.birth.createdAway': { zh: '已新建「{name}」', en: 'Created "{name}"' },
  'pagestore.birth.open': { zh: '打开', en: 'Open' },
  'pagestore.confirm.deleteEmbeddedBlock': {
    zh: '有 {n} 处笔记嵌入了这个块，删除后那些嵌入会显示「丢失」。仍要删除？',
    en: 'This block is embedded in {n} place(s). Those embeds will show as missing once it is deleted. Delete anyway?',
  },
})

export interface BlockState {
  id: BlockId
  type: string
  content: string
}

interface Loc {
  rowIdx: number
  colIdx: number
  childIdx: number
}

const clone = <T>(x: T): T => structuredClone(x)

// 外部回灌不许打断正在敲的那一下(输入法 + 尚未落进 store 的最新输入),见 typingGuard.ts。
if (typeof document !== 'undefined') installTypingGuard(document)

function locate(root: StackNode, id: BlockId): Loc | null {
  for (let r = 0; r < root.children.length; r++) {
    const row = root.children[r]
    for (let c = 0; c < row.columns.length; c++) {
      const i = row.columns[c].children.findIndex((ref) => ref.ref === id)
      if (i >= 0) return { rowIdx: r, colIdx: c, childIdx: i }
    }
  }
  return null
}

/** 跨块 ↑↓ 的结构化落点(替代 flatOrder 顺序跳块):先同列上/下邻块;到列顶/底则去相邻行中
 *  「goalX 所在列」的末/首块;整页顶/底 → null(留在原地)。两栏时列顶按 ↑ 不会横跳到另一列。 */
function spatialFocusTarget(
  root: StackNode,
  id: BlockId,
  dir: 'prev' | 'next',
  goalX: number | undefined,
): BlockId | null {
  const loc = locate(root, id)
  if (!loc) return null
  const col = root.children[loc.rowIdx].columns[loc.colIdx]
  if (dir === 'prev') {
    if (loc.childIdx > 0) return col.children[loc.childIdx - 1].ref // 同列上一块
    if (loc.rowIdx > 0) {
      const prevRow = root.children[loc.rowIdx - 1]
      const kids = prevRow.columns[columnByGoalX(prevRow, goalX)].children
      return kids.length ? kids[kids.length - 1].ref : null // 上一行、goalX 所在列的末块
    }
    return null // 整页首块
  }
  if (loc.childIdx < col.children.length - 1) return col.children[loc.childIdx + 1].ref // 同列下一块
  if (loc.rowIdx < root.children.length - 1) {
    const nextRow = root.children[loc.rowIdx + 1]
    const kids = nextRow.columns[columnByGoalX(nextRow, goalX)].children
    return kids.length ? kids[0].ref : null // 下一行、goalX 所在列的首块
  }
  return null // 整页末块
}

/** 相邻行里哪一列水平盖住 goalX(取该列各块 DOM 的 union 横跨);单列/无 goalX → 0;都不盖住 → 最近列。
 *  ponytail: 靠已挂载块的 DOM 几何判列。相邻行整行尚未分片挂载(大页 >24 行且恰在挂载前沿)时无几何 → 回退列 0;
 *  极少见,后果仅「偶尔落错栏」。要更准可按 column.width 分数 + 行容器宽推算,但那行容器多半也未挂载,不值当。 */
function columnByGoalX(row: RowNode, goalX: number | undefined): number {
  if (row.columns.length <= 1 || goalX == null) return 0
  let best = 0
  let bestDist = Infinity
  for (let c = 0; c < row.columns.length; c++) {
    let left = Infinity
    let right = -Infinity
    for (const ref of row.columns[c].children) {
      const el = document.querySelector(`.block-host[data-block-id="${CSS.escape(ref.ref)}"]`)
      if (!el) continue
      const r = el.getBoundingClientRect()
      left = Math.min(left, r.left)
      right = Math.max(right, r.right)
    }
    if (right <= left) continue // 该列未挂载/无几何
    if (goalX >= left && goalX <= right) return c
    const d = Math.abs(goalX - (left + right) / 2)
    if (d < bestDist) {
      bestDist = d
      best = c
    }
  }
  return best
}

function findColumn(root: StackNode, colId: ColumnId): { row: RowNode; col: ColumnNode } | null {
  for (const row of root.children) {
    for (const col of row.columns) {
      if (col.id === colId) return { row, col }
    }
  }
  return null
}

function normalizeWidths(row: RowNode): void {
  if (row.columns.length === 1) {
    row.columns[0].width = 1
    return
  }
  const sum = row.columns.reduce((s, c) => s + (c.width > 0 ? c.width : 0), 0)
  if (sum <= 0) {
    const w = 1 / row.columns.length
    row.columns.forEach((c) => (c.width = w))
    return
  }
  row.columns.forEach((c) => (c.width = (c.width > 0 ? c.width : 0) / sum))
}

/** Drop empty columns and rows, renormalizing widths of survivors. */
function cleanup(root: StackNode): void {
  for (let r = root.children.length - 1; r >= 0; r--) {
    const row = root.children[r]
    for (let c = row.columns.length - 1; c >= 0; c--) {
      if (row.columns[c].children.length === 0) row.columns.splice(c, 1)
    }
    if (row.columns.length === 0) {
      root.children.splice(r, 1)
      continue
    }
    normalizeWidths(row)
  }
}

function appendToEnd(root: StackNode, id: BlockId): void {
  const lastRow = root.children[root.children.length - 1]
  if (lastRow) {
    lastRow.columns[lastRow.columns.length - 1].children.push({ ref: id })
  } else {
    root.children.push({
      type: 'row',
      id: generateRowId(),
      columns: [{ id: generateColumnId(), width: 1, children: [{ ref: id }] }],
    })
  }
}

/** 从布局里一次性摘出一组块，返回原文档视觉顺序的 ref。
 *  多选拖拽不能逐块调用 moveBlock：每次调用都会各自 clone/commit，既制造多步撤销，也会让后一次
 *  按变化后的布局重新解释落点。单事务摘取后再落位，整组才不会只剩主动拖起的第一块。 */
function takeBlockRefs(root: StackNode, ids: BlockId[]): Array<{ ref: BlockId }> {
  const wanted = new Set(ids)
  const taken: Array<{ ref: BlockId }> = []
  for (const row of root.children) {
    for (const col of row.columns) {
      const keep: Array<{ ref: BlockId }> = []
      for (const ref of col.children) {
        if (wanted.has(ref.ref)) taken.push(ref)
        else keep.push(ref)
      }
      col.children = keep
    }
  }
  return taken
}

const blockIds = (ids: BlockId | BlockId[]): BlockId[] => [...new Set(Array.isArray(ids) ? ids : [ids])]

/** 把 id 所在的「单列多子」行拆开,让 id 独占一行(前段留原行、后段成新行);
 *  多列行/已独占行原样不动。原地修改 root,返回 id 所在行的下标(找不到块返回 null)。
 *  这是分栏 Notion 化的关键:页面块常年堆在同一行同一列里,行级分栏会把整页劈两半。 */
function isolateBlockRow(root: StackNode, id: BlockId): number | null {
  const loc = locate(root, id)
  if (!loc) return null
  const row = root.children[loc.rowIdx]
  if (row.columns.length !== 1 || row.columns[0].children.length <= 1) return loc.rowIdx
  const col = row.columns[0]
  const before = col.children.slice(0, loc.childIdx)
  const self = col.children[loc.childIdx]
  const after = col.children.slice(loc.childIdx + 1)
  const mkRow = (children: { ref: BlockId }[]): RowNode => ({
    type: 'row',
    id: generateRowId(),
    columns: [{ id: generateColumnId(), width: 1, children }],
  })
  const rows: RowNode[] = []
  let selfRow: RowNode
  if (before.length) {
    col.children = before // 原行(保行/列 id)装前段
    rows.push(row)
    selfRow = mkRow([self])
  } else {
    col.children = [self] // 无前段:原行即本块行
    selfRow = row
  }
  rows.push(selfRow)
  if (after.length) rows.push(mkRow(after))
  root.children.splice(loc.rowIdx, 1, ...rows)
  return root.children.indexOf(selfRow)
}

export type Status = 'idle' | 'loading' | 'ready' | 'saving'
// 单源在 blocks/registry(2026-08-18 加 'body-enter' 档时两份撞车,这里改成转发别再分叉)。
export type { FocusPlace }

interface StartupFallback {
  read(): Promise<VaultInfo | null>
  current(): boolean
  published(): void
}

interface PageState {
  vaultRoot: string | null
  onlineVault: OnlineVaultRef | null
  /** 胶囊滑块所在侧:local=用户自选 vault,cloud=云镜像目录(仅桌面;web/mobile 恒 local)。 */
  vaultSide: 'local' | 'cloud'
  vaultSurface?: 'local' | 'online' | 'shared'
  pages: string[]
  folders: string[]
  /** Non-page files (attachments/.db/…), vault-relative — shown in the vault tree. */
  files: string[]
  /** files 还在路上的那个库根;null = 没有在途的。打开 / 恢复 / 切库时 files 先清空再异步补齐,这段时间里
   *  「files 里没有它」不等于「它不是插件文件」—— 编辑器面板据此先不给归属没确认的 .md 挂编辑器(amadeusViews 的 ownership)。
   *  列表读失败就一直挂着(下一次 refreshStructure 成功才清):宁可多等,也不把插件的文件当笔记打开。
   *  只有下面三条装载路径会置它;直接 setState 摆好 files 的(台架、手机切库前的清空)不受影响。 */
  filesPendingFor: string | null
  /** 页面 emoji 图标(fm icon: 键;path → emoji)。桌面索引供给,其余端为空表。 */
  icons: Record<string, string>
  activePage: string | null
  /** 导航乐观反馈:点击即置,加载成败后清。侧边栏高亮用 pendingPage ?? activePage,高延迟(云端)下点击零等待变色。 */
  pendingPage: string | null
  manifest: PageManifest | null
  blocks: Record<BlockId, BlockState>
  /** 整页装载身份:每次整页 hydrate(loadPage/改名/新建/外部回灌)换一个新对象。跨 await 的
   *  破坏性操作(deleteBlock 的反链确认)必须比对它 —— 只比 activePage 路径,A→B→A 往返后
   *  路径相同但块 id 已易主,会删掉新页里的同名块(Codex P0,2026-08-14)。 */
  loadNonce: object
  status: Status
  error: string | null
  /** 启动恢复 Vault 在途(云端首开 GET /vaults+/tree):侧栏树据此显示骨架屏,别把加载态当「未开 Vault」空态。 */
  vaultLoading: boolean
  /** The main window can render before the online bridge or its local fallback is ready. */
  onlineVaultOpening?: Promise<void>
  /** 上一次 restoreVault 抛错了(云端冷启动断网:GET /vaults 或 /tree 失败)、没装上库。ensureAmadeusReady 据此在
   *  联网 / 再进笔记时重试;返回 null(本地没选过库)不算失败。 */
  vaultRestoreFailed: boolean
  /** 上一次 restoreVault 没装上库、且原因是智库设置文件读不了(amadeus-config-*)时的原始原因码,空态提示用
   *  ipcErrorText 把它换成一句话(跟着语言走);别的失败(断网等)= null,空态照旧。仓库级,随 VAULT_KEYS 镜像到各面板。 */
  vaultRestoreError: string | null
  /** A pending request to move the caret into a specific block (after create/delete/nav). */
  /** anchor:源码↔可视切换带过来的「光标前文本」,块内按它找回落点(见 lib/modeCursor)。 */
  focusRequest: { id: BlockId; place: FocusPlace; goalX?: number; anchor?: string } | null
  /** Transient drag state for drop-target feedback (the block being dragged / hovered). */
  dndActiveId: string | null
  dndOverId: string | null
  /** Bumped whenever on-disk links may have changed (save / external reconcile); backlink & tag panels watch it. */
  linkGraphVersion: number
  /** 本 scope 当前在看的笔记路径 —— **v3 与 v4 通用**。v4/unified 刻意不设 activePage
   *  (那是 v3 块编辑器的装载态,给了它 reconcile 会拿陈旧快照回写=延时毁档,见 releasePage),
   *  于是反链/图谱这些只读面板一律读空。它由编辑器 leaf 的 notePath 驱动,两条路由都写,
   *  面板一律用 `activePage ?? activeNotePath`。releasePage 交出 v3 快照时**不清**它。 */
  activeNotePath: string | null
  setActiveNotePath(path: string | null): void
  /** 盘上链接可能变了(v4 unified 自写账本不走 store 的 save,得自己吱一声)。 */
  bumpLinkGraph(): void

  mountVault(info: VaultInfo, side: 'local' | 'cloud', onlineVault?: OnlineVaultRef | null): Promise<void>
  openVault(): Promise<void>
  /** keepOpenNote:有面板已经开着笔记就不再跳到 lastPage —— 断网冷启动后的重开用(这时用户可能早就在看别的笔记了)。 */
  restoreVault(opts?: { keepOpenNote?: boolean; attachOnly?: boolean }, startup?: StartupFallback): Promise<void>
  /** 本地侧换到清单里的另一个库 / 新建一个库并打开;失败抛给调用方(菜单弹提示),当前库原样不动。 */
  switchLocalVault(root: string): Promise<void>
  createLocalVault(name: string): Promise<void>
  /** Local↔Cloud 全局切活动 vault(树/编辑器/聚合全跟随);仅桌面(window.amadeusSync)。 */
  switchVaultSide(side: 'local' | 'cloud', opts?: { legacyMirror?: boolean }): Promise<string | null | void>
  /** 启动时从主进程取当前侧(lastVault 可能落在云镜像)。 */
  initVaultSide(): Promise<void>
  refreshPages(): Promise<void>
  /** 只刷全库页面图标(path → emoji)。⚠️ refreshPages **不碰** icons —— 这张表的真源是主进程索引,
   *  改完 frontmatter 想让侧栏 emoji 跟上就得显式调它(2026-08-31 用户实报的一半症状)。 */
  refreshIcons(): void
  loadPage(path: string, signal?: AbortSignal): Promise<void>
  createPage(): Promise<void>
  /** Create a new untitled page inside `folder` (vault-relative; '' = vault root) and open it. */
  createPageInFolder(folder: string): Promise<void>
  /** 统一实例编辑器接管 path:flush 后清空本 scope 快照(防陈旧快照经 reconcile 回写)。
   *  unifiedPath = 面板已判给 unified 的那篇:它的在途装载一并作废,别篇的在途导航不动。 */
  releasePage(path: string, unifiedPath?: string): Promise<void>
  /** 打开某路径的笔记;不存在则先创建(日记等「打开或新建」语义)。 */
  openOrCreate(path: string): Promise<void>
  renamePage(newName: string): Promise<boolean>
  /** Open the page named by a [[wikilink]];未解析 → 记入 pendingWikiCreate 询问,不再静默创建。
   *  opts.newTab(⌘/Ctrl+点击、中键,L-11):命中的笔记(含 `笔记#锚点`)和应用内打开的文件(PDF / 多维表 / 白板 /
   *  带时刻的媒体 / 插件接管的文件类型)都在新标签页打开;交给系统程序的附件、外链、未解析的照原路径,newTab 不适用。
   *  opts.split(编辑器里点双链的默认,2026-10-13 用户定):应用内打开的**文件**(PDF / 多维表 / 白板 / 带时刻的媒体 /
   *  插件接管的文件类型)开在旁边那半屏,笔记留在原地;笔记目标不认它(照旧就地打开),图片不算。 */
  openWikiLink(name: string, sourcePath?: string, opts?: { newTab?: boolean; split?: boolean; legacySplit?: boolean }): void
  /** 未解析 [[链接]] 点击后的待确认创建请求(确认框据此渲染)。 */
  pendingWikiCreate: { name: string; sourcePath: string | null } | null
  /** 确认创建:裸名 → 源笔记 .fd 子笔记;带路径 → 按链接写明的精确路径;无源 → vault 根。 */
  confirmWikiCreate(): Promise<void>
  cancelWikiCreate(): void
  /** 显式创建意图(QuickSwitcher 新建):vault 根、不询问(= 历史 openWikiLink 的创建分支)。 */
  createWikiPage(name: string): Promise<void>
  /** 新建笔记的统一出生 + 打开(评审 G4-12):素文件出生(已存在则不写、只打开)→ 刷新结构 →
   *  新建才发标题聚焦 → 宿主 openNote 门面导航(无人接管才就地 loadPage)。 */
  birthAndOpen(path: string): Promise<void>
  /** 在 parentPath 的 .fd 里建子笔记(名字对全库 pageKey 与 .fd 内文件双重去重,同步父 children),
   *  返回新 vault 相对路径;不导航。「在笔记内创建文件」的统一落点。 */
  /** 在父笔记的 .fd 里建子笔记(斜杠「页面」、左栏 ＋、块菜单「转换为 › 页面」共用一个落点)。
   *  opts.body 给了 = 带内容出生(块转页面):不问插件出生钩子、不抢标题焦点。 */
  createChildNote(parentPath: string, name: string, opts?: { body?: string }): Promise<string>
  /** 重算并写回 parent 的 frontmatter children(= .fd 直接子文件清单;父笔记开着时走内存路径)。 */
  syncFdChildren(parentNotePath: string): Promise<void>
  /** 对一批路径,找各自所属 .fd 的父笔记并同步 children(去重)。 */
  syncFdParentsOf(paths: string[]): Promise<void>
  /** 设置/清除页面 emoji 图标(写 fm icon: 键;活动页走内存 fmExtra 防 clobber)。 */
  setPageIcon(pagePath: string, icon: string | null): Promise<void>
  /** 设置/清除页面封面(fm cover: 键 = http URL 或 vault 相对路径;同 icon 双路写)。 */
  setPageCover(pagePath: string, cover: string | null): Promise<void>
  /** 设置封面纵向焦点(fm cover_y: 0-100 百分比,object-position 用;拖拽调焦点落盘)。 */
  setPageCoverY(pagePath: string, y: number | null): Promise<void>

  /** Refresh both the page list and the folder list from disk. */
  refreshStructure(): Promise<void>
  /** Delete a page; if it was active, open another (or clear). */
  deletePage(pagePath: string): Promise<void>
  /** Move a page into another folder ('' = vault root). */
  movePage(pagePath: string, destFolder: string): Promise<void>
  /** Create a folder under `parentFolder` ('' = vault root). */
  createFolder(parentFolder: string, name: string): Promise<void>
  /** Rename a folder; remaps the active page's path if it lived inside. */
  renameFolder(folderPath: string, newName: string): Promise<void>
  /** Move a folder (with its subtree) into another folder ('' = vault root); same chain as renameFolder
   *  (flush, hold open notes, rewrite links, remap panels). Failures land in `error`, like renameFolder. */
  moveFolder(folderPath: string, destFolder: string): Promise<void>
  /** Delete a folder and its contents; if the active page was inside, open another (or clear). */
  deleteFolder(folderPath: string): Promise<void>

  requestFocus(id: BlockId, place: FocusPlace, goalX?: number): void
  /** 源码模式切回可视时把光标送回原块:落在 anchor 之后,找不到则块首。 */
  requestFocusAt(id: BlockId, anchor: string): void
  consumeFocus(id: BlockId): void
  flatOrder(): BlockId[]
  focusAdjacent(id: BlockId, dir: 'prev' | 'next', goalX?: number): void
  deleteBlockFocusPrev(id: BlockId): void
  /** Merge a block's content into the previous block, then delete it (Backspace at start). */
  mergeWithPrev(id: BlockId): void

  setBlockContent(id: BlockId, content: string): void
  insertBlockAfter(afterId: BlockId | null, colId?: ColumnId, initialContent?: string): BlockId
  /** Insert several blocks after `afterId`(模板插入;单次 _commit,布局依序排在其后)。 */
  insertBlocksAfter(afterId: BlockId | null, contents: string[]): void
  /** Append a cross-note embed cell (`![[target]]`) as a new full-width row. */
  insertEmbed(target: string): void
  duplicateBlock(id: BlockId): void
  deleteBlock(id: BlockId): Promise<void>
  /** Move one block or a selected block group into a column, before `beforeId` (or to the end when null). */
  moveBlock(id: BlockId | BlockId[], toColId: ColumnId, beforeId: BlockId | null): void
  /** Move a block up/down within its column (keyboard reorder). */
  moveBlockDir(id: BlockId, dir: 'up' | 'down'): void
  /** Transient drag feedback. */
  setDnd(activeId: string | null, overId: string | null): void
  /** Split: pull one block or a selected block group into a new column on one side of a row. */
  addColumnWithBlock(rowId: RowId, id: BlockId | BlockId[], side: 'left' | 'right'): void
  /** 分栏(Notion 语义):本块独占一行后与新空块并排成两栏;焦点落新栏。 */
  splitToColumn(id: BlockId, side: 'left' | 'right'): void
  /** 拖到某块左/右边缘:所拖单块/多选组与目标块并排成行(多选组在新列内保持原顺序)。 */
  pairBlocks(dragId: BlockId | BlockId[], targetId: BlockId, side: 'left' | 'right'): void
  /** Pull one block or a selected block group into a brand-new full-width row. */
  addRowWithBlock(afterRowIndex: number, id: BlockId | BlockId[]): void
  /** Resize the divider between two adjacent columns (leftFraction of their combined width). */
  resizeColumns(rowId: RowId, leftColId: ColumnId, rightColId: ColumnId, leftFraction: number): void

  /** Overwrite the note's foreign frontmatter(属性面板;'' = 清空)。 */
  setFmExtra(text: string): void

  save(): Promise<void>
  /** Force any pending debounced save to disk now, so the main index is fresh before navigating/searching. */
  flushSave(strict?: boolean): Promise<void>
  hasPendingSave(): boolean
  reconcileExternal(path: string): Promise<void>

  /** 文档级撤销/重做(Cmd+Z / Cmd+Shift+Z / Cmd+Y):覆盖块内文字 + 块的增删/合并/移动/斜杠转换。 */
  undo(): void
  redo(): void

  _commit(manifest: PageManifest, blocks?: Record<BlockId, BlockState>): void
  /** 挪动 / 改名 IPC 在途时按住(holdNotePath):活动页在 path 上(kind='prefix' 含子树)就停写它,已发出的那发写落定、
   *  记下盘上原文后 resolve 出放手函数(to = 挪成了的新路径,null = 没挪成);不在这条路径上 / 只读 / 内存作用域 → null。 */
  _holdForMove(path: string, kind: 'file' | 'prefix'): Promise<((to: string | null) => Promise<void>) | null>
}

function hydrate(page: LoadedPage): {
  manifest: PageManifest
  blocks: Record<BlockId, BlockState>
  loadNonce: object
} {
  const blocks: Record<BlockId, BlockState> = {}
  for (const [id, b] of Object.entries(page.blocks)) {
    blocks[id] = { id, type: b.type, content: b.content }
  }
  return { manifest: page.manifest, blocks, loadNonce: {} }
}

/**
 * 一份文档状态 = 一个 store 实例。**每个编辑器面板各持一份**,分屏才能同时编辑两篇不同笔记
 * (此前是模块级单例,两个面板并排显示的必然是同一篇 —— 用户实报「不能分屏」)。
 * ⚠️ 保存定时器 / 载入序号 / 在途写这几个可变量必须住在**实例闭包**里:留在模块级就会被另一个
 * 面板清掉,表现为「一边打字另一边的保存被取消」。
 */
/** 作用域级选项(pageStoreFor 首次建店时传入)。
 *  sink = **内存作用域**:save() 不写库,把编译输入(manifest + 块内容)交给它 —— 插件仪表盘挂载
 *  (dashboardSurface)用它把「渲染仪表盘」与「住在库里」解耦:没有打开的笔记库也能开,手排的布局
 *  由插件自己持久化。有 sink 的作用域**绝不**碰 amadeus.savePage/loadPage。 */
export interface PageStoreOptions {
  /** A stale listing must never recreate a deleted home on mobile. */
  existingOnly?: boolean
  sink?: (path: string, manifest: PageManifest, contents: Record<string, string>) => Promise<void> | void
}

function makePageStore(opts: PageStoreOptions = {}) {
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let loadSeq = 0
  // 在途保存(save() 进行中):loadPage 并行化后,仅当目标 path 与在途写同文件时才需等待。
  // ponytail: 单槽记账——并发 save 罕见(防抖+flush 都走这里),槽被覆盖时最坏退回旧的「读到略旧内容」现状。
  let flushingPath: string | null = null
  let inflightSave: Promise<void> | null = null
  let saveFailure: { path: string; error: string } | null = null
  // 外部回灌的合流闸(每面板一份):打字静默期内押后,期间来的事件排进待办集合逐个补做。
  // ⚠️ reconcileGate 不只是记账 —— save() 必须等它,见 save() 顶部那段(评审 P0)。
  const reconcilePending = new Set<string>()
  let reconcileBusy = false
  let reconcileGate: Promise<void> | null = null
  // 挪动 IPC 在途的按住(_holdForMove;每次按住一项,放手摘掉自己那项 —— 同一篇慢挪途中又被拖一次,后一次失败放手不许清掉
  // 前一次)。按住期间 save() 不写被按住的路径,手里那份按路径记进 heldDocs(切页 / 关面板时从这里交接;文件夹改名途中
  // 在夹里切过几篇就记几篇,Codex 复核 P1);heldSkipped = 期间有字没写。
  const holds: Array<(p: string) => boolean> = []
  const heldDocs = new Map<string, { manifest: PageManifest; contents: Record<string, string> }>()
  let heldSkipped = false
  const isHeld = (p: string | null): boolean => !!p && holds.some((h) => h(p))

  return create<PageState>((set, get) => {
  const scheduleSave = (): void => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      // ⚠️ 必须在这里清空:定时器烧掉后 saveTimer 仍留着旧句柄,flushSave() 会误以为「还有待写」
      // 而再发一次 save —— 两次写盘并发,谁后完成谁说了算,先发的旧快照可能盖掉后发的新内容(Codex)。
      saveTimer = null
      void get().save()
    }, 400)
  }

  // 文档级撤销/重做:快照 = {manifest, blocks}。两者恒以不可变替换更新(mutation 一律 spread 出新对象),
  // 故存引用即安全 —— 旧快照不会被后续改动就地篡改。struct(结构变更,经 _commit)每步一快照;
  // edit(打字,setBlockContent)按 ~500ms 同类合并成一步,避免逐字建步。
  // 文档级撤销栈:快照 data = {manifest, blocks}。两者恒以不可变替换更新(mutation 一律 spread 出新对象),
  // 存引用即安全 —— 旧快照不会被后续改动就地篡改。纯栈逻辑(打字合并 + 跨页数据安全守卫)见 undoHistory.ts。
  type Doc = { manifest: PageManifest | null; blocks: Record<BlockId, BlockState> }
  const history = makeUndoStack<Doc>()
  const snapNow = (): Snap<Doc> => {
    const s = get()
    return { page: s.activePage, data: { manifest: s.manifest, blocks: s.blocks } }
  }
  const pushUndo = (kind: 'edit' | 'struct'): void => history.push(snapNow(), kind, Date.now())

  const contentsOf = (blocks: Record<BlockId, BlockState>): Record<string, string> =>
    Object.fromEntries(Object.entries(blocks).map(([id, b]) => [id, b.content]))

  /** 挪成了 → 按住期间手里的字交接到新路径(holdUnifiedPath 那套的 v3 版,UnifiedPage.handOver):主进程已按新位置改写过
   *  这篇的图片 / 附件引用与 [[链接]],拿手里的旧正文直接存 = 把改写盖回去(图裂),所以与盘上那版按行三方合并(基线 = 挪之前
   *  盘上的原文)再比对交换写;合不拢 / 一直被抢写 → 全文另存冲突副本(单篇挪动落在原路径旁,那里图打得开;文件夹改名落在新路径旁)。
   *  末了**按合并结果把本面板装到新路径** —— 手里不能再留旧引用,下一次存盘才不会盖回去;调用方随后的 remapScopePaths 见已改指就跳过。 */
  const handOverMove = async (from: string, base0: string | null, to: string, wholeFolder: boolean, root: string | null): Promise<void> => {
    // 手里此刻最新的一版:还在这篇上取 store,切走 / 关掉了取切走时记下的那份(交接 I/O 途中切走也认得到新打的字,Codex 复核 P1)。
    const latest = (): string | null => {
      const st = get()
      if (st.activePage === from && st.manifest) return compile(st.manifest, contentsOf(st.blocks))
      const d = heldDocs.get(from)
      return d ? compile(d.manifest, d.contents) : null
    }
    let ours = latest()
    if (ours == null) return // 切走 / 关掉前没有没写的字:没什么可交接
    const lf = (t: string): string => t.replace(/\r\n/g, '\n') // v3 存盘恒写 LF(compile);盘上若是 CRLF 先拉平再按行合
    let base = base0 == null ? null : lf(base0)
    // 每次落笔前核库根(同 v4 交接,Codex 复核 P0)。读**活的**库根:按住途中关掉的面板已出登记处,自己那份不再跟着换库(复核 P1)。
    const sameVault = (): boolean => liveVaultRoot() === root
    const copyBeside = wholeFolder ? to : from
    let theirs: string | null
    try {
      theirs = await amadeus.readTextFile(to)
      // 每轮把手里最新的一版并进盘面;交接途中又打了字就以刚交出去的那版为基线再来一轮 —— 跟进的字也走比对交换,
      // 不靠事后 savePage 盲写(会抹掉同篇另一面板刚交接进去的字,Codex 复核 P1)。
      for (let round = 0; round < 5; round++) {
        if (base == null || ours !== base) {
          let wrote: string | null = null
          for (let i = 0; i < 3 && theirs != null; i++) {
            const merged = base == null ? null : mergeMovedText(base, ours, lf(theirs))
            if (merged == null || !sameVault()) break
            const r = await amadeus.writeTextFile(to, merged, { base: textFingerprint(theirs) })
            if (!r || r.ok !== false) { wrote = merged; break }
            theirs = r.current // 被抢写:拿现文再合一次;null = 新路径也没了
          }
          if (wrote != null) theirs = wrote
          else {
            if (!sameVault()) return
            toastRenameCopy(to, await writeConflictCopy(copyBeside, ours), true)
            void get().refreshPages() // 副本是新文件:树 / 补全要看得见它
          }
        }
        const next = latest()
        if (next == null || next === ours) break
        base = ours
        ours = next
      }
    } catch (e) {
      if ((base != null && ours === base) || !sameVault()) return
      // 读写新路径出错:另存副本保字,编辑器改指副本 —— 不走 savePage 盲写,也不留着待写让随后的改指把手里的旧正文
      // 写到新路径(会抹掉主进程的改写与别处的改动,Codex 复核 P1)。
      let copy: string
      try { copy = await writeConflictCopy(copyBeside, ours) } catch { toastSaveFailed(to, e); return }
      toastRenameCopy(to, copy, true)
      if (get().activePage === from && sameVault()) {
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
        set({ activePage: copy, ...hydrate(parsePageSource(copy, ours, new Date().toISOString())), status: 'ready', error: null })
      }
      return
    }
    if (theirs == null || !sameVault() || get().activePage !== from) return
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    // ponytail: 追了 5 轮还在变(交接 I/O 途中一直在打字)才走到这:最后这截按本地合并装上、照常存 —— 那一下 savePage 是盲写,
    // 窗口毫秒级;同一行撞上合不拢就留手里那份照常存(引用退回挪之前的写法,字不丢)。
    const next = latest()
    let text: string | null = lf(theirs)
    if (next != null && next !== ours) {
      text = mergeMovedText(ours, next, text)
      if (text == null) { set({ activePage: to }); scheduleSave(); return }
    }
    // pendingPage 不动:交接途中开始的别篇导航照常落地(Codex 复核 P2)
    set({ activePage: to, ...hydrate(parsePageSource(to, text, new Date().toISOString())), status: 'ready', error: null })
    if (text !== lf(theirs)) scheduleSave()
  }

  /** 拉全库页面 emoji 图标(带重试)。此前失败被 `.catch(() => {})` 静默吞掉 → icons 永远空表:
   *  列表 emoji 与笔记标题大图标(都读这张表)一起消失,要手动刷新/切库才恢复(2026-08-05 用户实报
   *  「图标莫名不显示」)。移动端弱网/后台唤醒期一次失败很常见 → 3s/12s 各补一枪;
   *  root 已变(切库)立即放弃,由新根自己的流程拉,同原 root 守卫语义。 */
  /** 删没删掉以盘面为准。回收站是「先挪进 .trash、再记元数据 / 重建索引」,后两步失败也会 reject,可条目已经离库 ——
   *  当失败处理就不退休、不广播,开着的编辑器与待写会把它建回来(Codex 评审)。列不出清单时按「还在」保守处理。 */
  const entryGone = async (path: string): Promise<boolean> => {
    await get().refreshStructure().catch(() => {})
    const { pages, files, folders } = get()
    return !pages.includes(path) && !files.includes(path) && !folders.includes(path)
  }

  /** 补齐非笔记文件列表(打开 / 恢复 / 切库三条装载路径共用)。迟到的结果只在库没再换时落下(防旧库的文件列表污染新库的树);
   *  落下的同时清掉 filesPendingFor。读失败 = 不清(见该字段注释)。旧 preload 没有 listFiles → 当空列表。 */
  const loadFiles = (root: string): void => {
    const { onlineVault } = get()
    void (amadeus.listFiles?.() ?? Promise.resolve([] as string[]))
      .then((files) => {
        if (get().vaultRoot === root && get().onlineVault === onlineVault && get().filesPendingFor === root) {
          set({ files, filesPendingFor: null })
        }
      })
      .catch(() => {})
  }

  const fetchIcons = (root: string | null, attempt = 0): void => {
    void amadeus.pageIcons?.()
      .then((icons) => { if (get().vaultRoot === root) set({ icons }) })
      .catch(() => {
        if (attempt < 2 && get().vaultRoot === root) setTimeout(() => fetchIcons(root, attempt + 1), attempt === 0 ? 3000 : 12_000)
      })
  }

  /** 换了库根之后的装载(本地切库 / 换侧共用):旧库编辑器状态即刻作废,树 / 图标 / 末次页按新根重来。 */
  const mountSwitched = async (info: VaultInfo, side: 'local' | 'cloud', onlineVault: OnlineVaultRef | null = null): Promise<void> => {
    invalidateVaultRestore()
    set({
      onlineVault,
      vaultSurface: undefined,
      vaultSide: side,
      vaultRoot: info.root,
      pages: info.pages,
      folders: info.folders ?? [],
      files: [],
      filesPendingFor: info.root, // 迟到的文件列表只在库没再换时落进树
      icons: {}, // 换库必清:图标是 path 键,跨库残留会张冠李戴
      error: null,
      // 旧库编辑器状态即刻作废:换根往返窗口里的输入不得再借任何 flush 写进新根
      activePage: null,
      pendingPage: null,
      manifest: null,
      blocks: {},
    })
    resetAllScopeDocs() // 隔壁面板也一起作废,否则它那份旧库笔记随时会写进新根
    loadFiles(info.root)
    fetchIcons(info.root)
    const target = info.lastPage && info.pages.includes(info.lastPage) ? info.lastPage : info.pages[0]
    if (target) await get().loadPage(target)
    else set({ activeNotePath: null }) // 空库:清编辑器,防旧库笔记误存新根
  }

  // Relative writes still address the old vault until the main-process switch completes.
  // Match online switches: finish pending edits and prevent new UI input until remount.
  const switchFlushedVault = async (open: () => Promise<VaultInfo | null>, side: 'local' | 'cloud') => {
    const release = typeof document !== 'undefined' && document.body ? holdInteraction() : undefined
    try {
      await flushAllScopes(true)
      const info = await open()
      if (info) await mountSwitched(info, side)
    } finally {
      release?.()
    }
  }

  return {
    vaultRoot: null,
    onlineVault: null,
    vaultSurface: undefined,
    vaultSide: 'local',
    pages: [],
    folders: [],
    files: [],
    filesPendingFor: null,
    icons: {},
    activePage: null,
    pendingPage: null,
    manifest: null,
    blocks: {},
    loadNonce: {},
    status: 'idle',
    error: null,
    vaultLoading: false,
    vaultRestoreFailed: false,
    vaultRestoreError: null,
    focusRequest: null,
    dndActiveId: null,
    dndOverId: null,
    linkGraphVersion: 0,
    activeNotePath: null,
    pendingWikiCreate: null,

    setActiveNotePath(path) {
      if (get().activeNotePath !== path) set({ activeNotePath: path })
    },
    bumpLinkGraph() {
      set((s) => ({ linkGraphVersion: s.linkGraphVersion + 1 }))
    },

    setDnd(activeId, overId) {
      set({ dndActiveId: activeId, dndOverId: overId })
    },

    requestFocus(id, place, goalX) {
      set({ focusRequest: { id, place, goalX } })
    },
    requestFocusAt(id, anchor) {
      set({ focusRequest: { id, place: 'start', anchor } })
    },
    consumeFocus(id) {
      const fr = get().focusRequest
      if (fr && fr.id === id) set({ focusRequest: null })
    },
    flatOrder() {
      const m = get().manifest
      if (!m) return []
      const out: BlockId[] = []
      for (const row of m.root.children)
        for (const col of row.columns) for (const ref of col.children) out.push(ref.ref)
      return out
    },
    focusAdjacent(id, dir, goalX) {
      const m = get().manifest
      if (!m) return
      const target = spatialFocusTarget(m.root, id, dir, goalX)
      if (!target) return // 真·顶/底边界 → 留在原地(列顶按 ↑ 不横跳邻列 = 直觉)
      get().requestFocus(target, dir === 'prev' ? 'end' : 'start', goalX)
    },
    deleteBlockFocusPrev(id) {
      const order = get().flatOrder()
      const i = order.indexOf(id)
      const prev = i > 0 ? order[i - 1] : null
      const next = i >= 0 && i < order.length - 1 ? order[i + 1] : null
      get().deleteBlock(id)
      const target = prev ?? next
      if (target) get().requestFocus(target, prev ? 'end' : 'start')
    },

    mergeWithPrev(id) {
      const order = get().flatOrder()
      const i = order.indexOf(id)
      if (i <= 0) return // no previous block
      const prevId = order[i - 1]
      const blocks = get().blocks
      const prevContent = blocks[prevId]?.content ?? ''
      const curContent = blocks[id]?.content ?? ''
      // 合并进同一个块 = 变成相邻两行(单个 '\n' 就是一次换行,见 softBreak.ts)。空行是用户敲出来的
      // 东西,合并不该凭空造一个 —— 从前用 '\n\n' 无妨(读端会把空段落吃掉),现在空行会如实还原。
      // ⚠️ 前块末行是列表/引用/表格时仍留空行:markdown 的 lazy continuation 会把后文吸进那个列表项。
      const lastLine = prevContent.split('\n').pop() ?? ''
      const lazyRisk = /^\s*(?:[-*+]\s|\d+[.)]\s|>|\||#{1,6}\s|```|~~~)/.test(lastLine)
      const sep = lazyRisk ? '\n\n' : '\n'
      const merged = prevContent && curContent ? `${prevContent}${sep}${curContent}` : prevContent + curContent
      pushUndo('struct') // 快照清白的合并前状态;下面 deleteBlock→_commit 的 struct 快照会被 500ms 同类合并掉
      set((s) => ({ blocks: { ...s.blocks, [prevId]: { ...s.blocks[prevId], content: merged } } }))
      get().deleteBlock(id) // commits manifest + schedules a save that persists merged content
      // 光标落**接缝处**(= 前块原内容之后),不是合并后整块的末尾:后者会把光标留在被并上来的
      // 那段文字尾巴上,用户看到的就是「内容上去了,光标还留在第二行」(实报)。
      // anchor 匹配纯文本;前块末尾含 markdown 语法时优雅退化到块首(见 lib/modeCursor)。
      if (prevContent && curContent) get().requestFocusAt(prevId, prevContent.slice(-40))
      else get().requestFocus(prevId, 'end')
    },

    mountVault: mountSwitched,
    async openVault() {
      try {
        if (get().onlineVaultOpening) await get().onlineVaultOpening
        if (get().onlineVault) {
          const { switchFromOnline } = await import('../desktopOnlineVault')
          await switchFromOnline((local) => local.openVault())
          return
        }
        // 与 switchVaultSide 同理:换根前先把各面板的待存内容写回【旧根】。
        // 这里的 flush 放在弹目录选择框之前,用户取消了也无害(本来就该落盘)。
        await switchFlushedVault(() => amadeus.openVault(), 'local')
      } catch (e) {
        set({ error: String(e) })
      }
    },

    async switchLocalVault(root) {
      if (get().onlineVaultOpening) await get().onlineVaultOpening
      if (get().onlineVault) {
        const { switchFromOnline } = await import('../desktopOnlineVault')
        await switchFromOnline((local) => local.switchVault!(root))
        return
      }
      if (!amadeus.switchVault || root === get().vaultRoot) return
      await switchFlushedVault(() => amadeus.switchVault!(root), 'local')
    },

    async createLocalVault(name) {
      if (get().onlineVaultOpening) await get().onlineVaultOpening
      if (get().onlineVault) {
        const { switchFromOnline } = await import('../desktopOnlineVault')
        await switchFromOnline((local) => local.createVault!(name))
        return
      }
      if (!amadeus.createVault) return
      await switchFlushedVault(() => amadeus.createVault!(name), 'local')
    },

    async restoreVault(opts, startup) {
      if (!startup && get().onlineVaultOpening) return get().onlineVaultOpening
      // 代次:断网重开的这一趟可能挂很久(请求 30 秒超时),期间用户切到本地库 / 换了账号 / 别处又开了库 ——
      // 迟到的结果整份作废,不进店、不 loadPage(经桥代理会落到**现在**那座桥上,本地桥读不到就建空文件,Codex 评审 P1)。
      const gen = ++restoreGen
      const rootAtStart = get().vaultRoot
      const kindAtStart = vaultKindOf(get())
      const stale = (): boolean => startup?.current() === false || gen !== restoreGen || get().vaultRoot !== rootAtStart || vaultKindOf(get()) !== kindAtStart
      set({ vaultLoading: true })
      try {
        const info = await (startup ? startup.read() : amadeus.restoreVault(opts?.attachOnly))
        if (stale()) return
        set({ vaultRestoreFailed: false, vaultRestoreError: null })
        if (!info) return
        // Root subscribers read the selected vault synchronously inside set().
        startup?.published()
        set({ vaultRoot: info.root, pages: info.pages, folders: info.folders ?? [], files: [], filesPendingFor: info.root, error: null })
        loadFiles(info.root)
        fetchIcons(info.root)
        if (opts?.attachOnly) {
          await get().initVaultSide()
          return
        }
        if (opts?.keepOpenNote && anyScopeHasNote()) return
        const target =
          info.lastPage && info.pages.includes(info.lastPage) ? info.lastPage : info.pages[0]
        if (!target) return
        // 启动页没装上:是「这篇已经不在了」(在线库冷启动先上屏的树快照比服务端旧,别处刚删掉它)还是读失败?
        // 按新树判,不解析错误文案(桌面 IPC 过来的错误没有类型)。只读不建:不存在就回落到新树里第一篇,没有就空态。
        // 新树也拉不到 = 不知道(读失败 ≠ 空):原样留着错误,归编辑器的「加载失败 + 重试」。
        // 用户在这期间自己点开了别的就不顶掉他:v3 导航会推进 loadSeq(loadPage 一进门就 ++,这次启动读该拿到的号是
        // mySeq;等完不是它 = 错误是用户那次的),v4 打开笔记只改 activeNotePath(noteOf 前后比)。
        // 库已装上,stale() 比的是开库前的根,这里改按装上的根判。
        const kindMounted = vaultKindOf(get())
        const moved = (): boolean => gen !== restoreGen || get().vaultRoot !== info.root || vaultKindOf(get()) !== kindMounted
        const noteAt = noteOf(get())
        const mySeq = loadSeq + 1
        await get().loadPage(target)
        const untouched = (): boolean => !moved() && loadSeq === mySeq && !get().pendingPage && noteOf(get()) === noteAt
        if (!untouched() || !get().error) return
        let live: string[]
        try {
          live = await amadeus.listPages()
        } catch {
          return
        }
        if (!untouched()) return // 先判再落:换库 / 用户导航之后迟到的列表不进店(refreshStructure 是先提交再给人判)
        set({ pages: live })
        if (live.includes(target)) return // 还在:是读失败,不是不存在
        set({ error: null })
        const next = live[0]
        if (next) await get().loadPage(next)
      } catch (e) {
        if (stale()) return
        // 库没装上才记失败;装上之后 loadPage 出错归编辑器自己的「加载失败 + 重试」。
        // 主进程的原因码换成当前语言的一句话(不认识的原样,只剥 invoke 前缀);设置文件读不了另记一份仓库级的,给空态提示
        const failed = get().vaultRoot == null
        const code = ipcErrorCode(e)
        set({
          error: ipcErrorText(e),
          vaultRestoreFailed: failed,
          vaultRestoreError: failed && code?.startsWith('amadeus-config-') ? code : null,
        })
      } finally {
        if (!get().onlineVaultOpening) set({ vaultLoading: false })
      }
    },

    async switchVaultSide(side, opts) {
      if (get().onlineVaultOpening) await get().onlineVaultOpening
      const api = window.amadeusSync
      if (side === 'cloud' && opts?.legacyMirror) {
        try {
          const { switchToLegacyMirror } = await import('../desktopOnlineVault')
          return await switchToLegacyMirror()
        } catch { return null }
      }
      if (side === 'local' && get().onlineVault) {
        const { returnToLocalVault } = await import('../desktopOnlineVault')
        await returnToLocalVault()
        return
      }
      if (side === 'cloud' && !opts?.legacyMirror && typeof window !== 'undefined' && window.amadeusLocal) {
        const { openDefaultOnlineVault } = await import('../desktopOnlineVault')
        if (await openDefaultOnlineVault()) return
      }
      if (get().onlineVault || !api?.switchSide || get().vaultSide === side) return
      try {
        // 切根前必须先把待存内容在【旧根】落盘并等掉在途写:保存走「相对路径 + 当前根」,
        // 根先换会把旧库活动页原样写进新库(本地页凭空复制进云端库、再被在线同步推上服务器)。
        // **所有面板**都要 flush —— 分屏后隔壁面板各有一份 store 和一个防抖定时器。
        await switchFlushedVault(() => api.switchSide!(side), side)
      } catch (e) {
        set({ error: String(e) })
      }
    },

    async initVaultSide() {
      // An attach-only restore has already set the root and calls back here before it can finish.
      if (get().onlineVaultOpening && !get().vaultRoot) await get().onlineVaultOpening
      const api = window.amadeusSync
      if (!api?.get || get().onlineVault) return
      try {
        const st = await api.get()
        const side = (st as { side?: 'local' | 'cloud' } | null)?.side
        if (side) set({ vaultSide: side })
      } catch {
        /* 旧主进程无此接口:保持 local */
      }
    },

    async refreshPages() {
      const pages = await amadeus.listPages()
      set({ pages })
    },

    refreshIcons() {
      fetchIcons(get().vaultRoot)
    },

    async loadPage(path, signal) {
      signal?.throwIfAborted()
      const seq = ++loadSeq // last-request-wins:双击/多 tab 竞速时,迟到的结果不得覆盖新导航
      const checkCancelled = (): void => {
        if (!signal?.aborted) return
        if (seq === loadSeq && get().pendingPage === path) set({ pendingPage: null, status: get().activePage ? 'ready' : 'idle' })
        signal.throwIfAborted()
      }
      // 乐观反馈先行:点击即高亮/即提示,再谈网络(云端一个往返 ~300ms,反馈不能等它)。
      set({ pendingPage: path, status: 'loading', error: null })
      // 上一页的在途保存与新页加载并行(不同文件互不相干);唯「读写同一文件」
      // (重载当前页/切回正在保存的页)才等写完,防读回旧内容。链接索引在保存侧推进,顺序无关。
      const flush = get().flushSave().catch(() => { /* save() 自己置 error */ })
      if (path === get().activePage || path === flushingPath) {
        await flush
        if (path === flushingPath) await inflightSave?.catch(() => {}) // 更早发起的在途写也要等
      }
      // 移动/改名会清掉旧路径的 pendingPage。等待保存期间路径已经失效时,不要再向旧地址发读请求。
      checkCancelled()
      if (seq !== loadSeq || get().pendingPage !== path) return
      try {
        const page = await (opts.existingOnly ? amadeus.readPage(path) : amadeus.loadPage(path))
        checkCancelled()
        if (seq !== loadSeq || get().pendingPage !== path) return // 新导航或路径变更已经取代本次读取
        set({ activePage: path, pendingPage: null, ...hydrate(page), status: 'ready' })
      } catch (e) {
        if (seq === loadSeq && get().pendingPage === path) set({ status: 'idle', error: String(e), pendingPage: null })
        if (signal) throw e // navigation transactions roll their cursor back on a failed restore
      }
    },

    async createPage() {
      await get().createPageInFolder('')
    },

    async openOrCreate(path) {
      // loadPage 两端都只读(桌面主进程 createIfMissing:false、在线桥 404 = 不存在,都不建),「没有就建」得先显式出生:
      // birthNoteFile 只新建不覆盖(已存在回 'exists'),pages[] 落后于盘 / 云端也清不掉已有笔记。
      // 不按 pages[] 跳过出生:列表可能还列着别处刚删的那篇,跳过就只剩一个读失败。
      const known = get().pages.includes(path)
      if ((await birthNoteFile(path)) === 'failed') return
      await get().loadPage(path)
      if (!known) await get().refreshPages()
    },

    async createPageInFolder(folder) {
      await get().flushSave() // 换页前落盘,防 400ms 待存的上一页内容被丢/写错对象
      const norm = folder.replace(/\\/g, '/').replace(/\/+$/, '')
      // 文件名跟界面语言走(落盘命名规矩,见 i18n 的 amadeus.default.*):中文界面下曾是 `untitled.md`(手机走查 2026-11-19)。
      // 撞名按不分大小写判:英文的 `Untitled.md` 碰上旧库里的 `untitled.md`,在不分大小写的盘上是同一个文件 ——
      // 出生会报「已存在」并把那篇旧的打开。扩展名大写的(`未命名.MD`)不在 pages 里、在 files 里,一起算。
      const existing = new Set([...get().pages, ...get().files].map((p) => p.toLowerCase()))
      const join = (base: string): string => (norm ? `${norm}/${base}` : base)
      const stem = translate('amadeus.default.note')
      let base = `${stem}.md`
      let n = 1
      while (existing.has(join(base).toLowerCase())) {
        n++
        base = `${stem}-${n}.md`
      }
      const path = join(base)
      // v4(2026-08-13):新建笔记以**素文件**出生(空纯 md,零 frontmatter 零标记)——
      // amadeusViews 的绞杀者路由把它送进统一实例编辑器,不再用 newPage 造 v3(amadeus_page+标记)。
      // 素文件对旧端=外来 md(照常可编辑,混装矩阵见 spec §5.2),不受「手机闸」限制。
      // 出生 + 打开统一走 birthAndOpen(评审 G4-12:其余新建入口此前各自调 newPage 造 v3、绕开门面)。
      await get().birthAndOpen(path)
    },

    async birthAndOpen(path) {
      const stay = birthNavGuard() // 先于出生取:问插件可能等好几分钟,等完用户若已去了别的面板 / 笔记,别把人拽回来
      const r = await birthNoteFile(path, { ask: true }) // 用户新建的空笔记:先问插件要初始内容(registerNoteBirth)
      await get().refreshStructure()
      if (r === 'failed') return // 没建成(已提示):绝不导航到一篇不存在的笔记
      if (!stay()) {
        // 不导航,只告诉一声 + 给个「打开」(标题聚焦随打开再要,别留一个过期的聚焦请求)。
        if (r === 'created') {
          const name = (path.split('/').pop() ?? path).replace(/\.md$/i, '')
          const open = (): void => { requestTitleFocus(path); if (!navigateToNote(path)) void get().loadPage(path) }
          window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { level: 'info', text: translate('pagestore.birth.createdAway', { name }), action: { label: translate('pagestore.birth.open'), run: open } } }))
        }
        return
      }
      // 聚焦请求必须先于导航:后设时 UnifiedPage 已经挂载并跑完一次性消费 effect,
      // 信号永远等不到下一次 path 变化,表现成"新笔记偶尔不进标题编辑"。已存在的笔记 = 打开,不抢标题。
      if (r === 'created') requestTitleFocus(path)
      // ⚠️ 导航必须交给宿主的 openNote 门面,别在这里直调 loadPage:loadPage 装的是**活动 scope**,
      // 而活动 scope 只跟着编辑器面板走(amadeusViews effect ②)—— 站在主页/聊天/新标签上新建时,
      // 它指着一个后台的编辑器 tab:笔记静默装进看不见的那份 store(当前 view 不跳),还会被那个 tab
      // 的 effect ③ 认领走(标题+params 被改写)。用户实报:"工作区列表里有新笔记,当前 view 没跳过去"。
      // 无人接管(纯 amadeus 宿主 / 台架 / 单测)→ 照旧就地装载。
      if (navigateToNote(path)) return
      // loadPage 对已存在的素文件走 importForeign(纯读不回写):店内快照一致 + effect③ 认领;
      // 视图层路由判为 unified 后会调 releasePage 把这份快照交出去。
      await get().loadPage(path)
    },

    async releasePage(path, unifiedPath) {
      // 统一实例编辑器(UnifiedPage)接管的文件:本 scope 的 v3 快照必须交出去。留着的话,
      // 它订阅的 reconcileExternal 会拿**陈旧内容**跟磁盘做合并回写 —— unified 的保存走
      // 自写账本不进 store,快照只会越来越旧,这条链等于延时毁档。flush 在先防丢待写。
      // 面板已归 unified 的那篇还在读盘(如读盘途中按后退回到它):作废,否则快照晚到后再没人交。
      if (unifiedPath && get().pendingPage === unifiedPath) set({ pendingPage: null })
      if (get().activePage !== path) return
      await get().flushSave()
      if (get().activePage !== path) return // flush 间隙已切走
      // pendingPage 只清这一篇的:在途的别篇导航照常落地。切侧后默认页才判为 unified 时,点开的那篇正在读盘,清掉它 loadPage 就放弃了。
      set((s) => ({ activePage: null, pendingPage: s.pendingPage === path ? null : s.pendingPage, manifest: null, blocks: {} }))
    },

    async renamePage(newName) {
      const { manifest: manifest0, activePage } = get()
      if (!manifest0 || !activePage) return false
      // 复合后缀保全(.canvas.md 等插件文件类型):标题栏给的是剥掉全后缀的基名,而主进程
      // IPC 只剥/补 `.md` —— 不在**入口**把 `.canvas` 段补回去,改名一次就把文件类型改丢。
      // 归一化与树上 commitRename 共用 pluginExt.normalizePluginRename(口径分叉=叠床名,评审 P2)。
      // 动态 import 破 pageStore↔pluginStore 静态环(先例:pluginStore.ts:150 注)。
      {
        const { matchFileType } = await import('../plugins/pluginStore')
        const { normalizePluginRename } = await import('../plugins/pluginExt')
        const ext = matchFileType(activePage)?.extensions.find((e) => activePage.toLowerCase().endsWith(e.toLowerCase()))
        if (ext) {
          // 本 IPC 恒产出 .md 路径:非 .md 类插件后缀(注册面允许 '.xyz')走这条必然改坏类型,直接拒。
          if (!/\.md$/i.test(ext)) {
            set({ error: translate('pagestore.error.renameUnsupportedType') })
            return false
          }
          newName = normalizePluginRename(newName, ext)
        }
      }
      // .fd 级联预检:新名对应的 .fd 位置已被占 → 先中止,不做半级联。
      const oldFd = fdDirOf(activePage)
      const hasFd = get().folders.includes(oldFd)
      if (hasFd) {
        let base = newName.trim().replace(/[\\/]/g, '')
        if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
        if (base) {
          const dir = activePage.includes('/') ? activePage.slice(0, activePage.lastIndexOf('/')) : ''
          const newFd = dir ? `${dir}/${base}.fd` : `${base}.fd`
          const { pages, folders, files } = get()
          if (newFd !== oldFd && (folders.includes(newFd) || pages.includes(newFd) || files.includes(newFd))) {
            set({ error: translate('pagestore.error.fdNameTaken') })
            return false
          }
        }
      }
      // A title change moves the bytes currently on disk. Sending this panel's compiled snapshot
      // would overwrite a guarded replacement from another editor after its CAS already succeeded.
      let release: ((to: string | null) => Promise<void>) | undefined
      try {
        await flushAllScopes(true)
        if (get().activePage !== activePage || !get().manifest) return false
        release = await holdNotePath(activePage)
        const newPath = await amadeus.renamePageFile(activePage, newName, true)
        const handoff = release
        release = undefined
        await handoff(newPath === activePage ? null : newPath)
        if (newPath !== activePage) {
          remapScopePaths(activePage, newPath, 'file')
          if (hasFd) await cascadeFdAfterRename(activePage, newPath)
        }
        await get().refreshStructure()
        return true
      } catch (e) {
        await release?.(null)
        set({ error: String(e) })
        return false
      }
    },

    async setPageCover(pagePath, cover) {
      const patch = { cover: cover ?? undefined }
      const { activePage, manifest } = get()
      if (pagePath === activePage && manifest) {
        const next = patchFmExtraText(manifest.fmExtra ?? '', patch)
        if (next !== null && next !== (manifest.fmExtra ?? '')) get().setFmExtra(next)
      } else {
        await (unifiedPatchFm(pagePath, patch) ?? amadeus.setPageFrontmatter?.(pagePath, patch))
      }
    },

    async setPageCoverY(pagePath, y) {
      const patch = { cover_y: y ?? undefined }
      const { activePage, manifest } = get()
      if (pagePath === activePage && manifest) {
        const next = patchFmExtraText(manifest.fmExtra ?? '', patch)
        if (next !== null && next !== (manifest.fmExtra ?? '')) get().setFmExtra(next)
      } else {
        await (unifiedPatchFm(pagePath, patch) ?? amadeus.setPageFrontmatter?.(pagePath, patch))
      }
    },

    async setPageIcon(pagePath, icon) {
      const patch = { icon: icon ?? undefined }
      // 乐观更新本地表(索引重建有延迟);下次 refreshStructure 以索引为准
      set((st) => {
        const icons = { ...st.icons }
        if (icon) icons[pagePath] = icon
        else delete icons[pagePath]
        return { icons }
      })
      const { activePage, manifest } = get()
      if (pagePath === activePage && manifest) {
        // 活动页:改内存 fmExtra 走防抖保存(外科写会被 save() 用旧 fmExtra 盖回,同 syncFdChildren)
        const next = patchFmExtraText(manifest.fmExtra ?? '', patch)
        if (next !== null && next !== (manifest.fmExtra ?? '')) get().setFmExtra(next)
      } else {
        await (unifiedPatchFm(pagePath, patch) ?? amadeus.setPageFrontmatter?.(pagePath, patch))
      }
    },

    openWikiLink(name, sourcePath, opts) {
      const raw = name.trim()
      if (!raw) return
      const src = sourcePath ?? get().activePage ?? undefined
      // 应用 / 窗口引用(shared/appRefs.ts):目标带 ://,不是笔记 —— 切过去,绝不落到最后「要不要新建这篇笔记」。
      // 兜底:各处先自己拿完整内文认(窗口标题在别名那一格,多数调用方到这里已经把别名剥掉了,只剩应用)。
      const appRef = parseAppRefInner(raw)
      if (appRef) { void window.tangu?.appRefs?.open(appRef); return }
      const follow = (): boolean => requestLink({ inner: raw, src, newTab: opts?.newTab, split: opts?.split })
      const media = parseMediaLinkInner(raw)
      if (!media && follow()) return
      // PDF 目标 [[report.pdf#page=N]] → 应用内 PDF 阅读器(必须先接住 raw:linkTarget 会砍掉 #page=)。
      const pdf = parsePdfLinkInner(raw)
      if (pdf) {
        const pdfFile = resolveFileName(pdf.target, get().files, src)
        if (pdfFile) window.dispatchEvent(new CustomEvent('amadeus:open-pdf', { detail: { path: pdfFile, page: pdf.loc?.page, q: pdf.loc?.q, newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit } }))
        return // 是 PDF 链接:命中即开;未命中也不落「创建笔记」兜底(带 # 的名字无意义)
      }
      // 媒体时刻锚 [[lecture.mp4#t=95]] → 先问本页有没有这个播放器(就地 seek,不重建元素);
      // 没人接 → 开独立的 amadeus-media 视图(方案 P1,2026-08-28 落地)。在此之前这里回落系统
      // 播放器,时间戳静默丢失 —— 那是本轮修掉的另一半 bug(聊天引用条是同一个病的第一半)。
      // 必须先接住 raw:linkTarget 会砍掉 `#t=`,与上面 PDF 分支同一个坑。
      if (media) {
        const hit = resolveFileName(media.target, get().files, src)
        if (hit && media.loc && !opts?.newTab) { // 新标签页打开:不找本页的播放器,直接另开
          // 同步派发 + handled 回执:监听器同步执行,派发完就能读到有没有人认领。
          const ev = new CustomEvent('amadeus:media-goto', {
            detail: { path: hit, at: media.loc.at, to: media.loc.to, handled: false },
          })
          window.dispatchEvent(ev)
          if ((ev.detail as { handled: boolean }).handled) return
        }
        if (hit && follow()) return
        // 应用内播放器。裸 `[[a.mp4]]` 也走这里(2026-10-13 用户定:文件类双链点了开在旁边的分屏;此前只有带时刻锚的
        // 才开应用内、裸链交系统播放器,那样「开在旁边」对它就是一句空话)。
        // 动态 import:amadeusNav 反向 import 本模块,静态引会绕出模块环。
        if (hit) {
          const loc = media.loc ?? undefined
          void import('../../amadeusNav').then((m) => m.openMedia(hit, loc, { newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit }))
        }
        return // 带 # 的名字落「创建笔记」兜底无意义,同 PDF 分支
      }
      // 裸 URL [[https://…]] → 外链。**绝不落「创建笔记」兜底**:此前它过不了下面三道解析,
      // 直落 pendingWikiCreate,用户点确认就会在库里造出一篇叫 `https:/x.com/a.md` 的垃圾笔记。
      if (/^https?:\/\//i.test(raw)) {
        // 桌面走主进程 shell:openExternal;web/移动端没有 window.tangu —— 不兜底就是**点了没反应**
        // (降级铁律:能力缺席时必须给可点落点,绝不静默)。
        if (window.tangu?.openExternal) void window.tangu.openExternal(raw)
        else window.open(raw, '_blank', 'noopener')
        return
      }
      // 画板命名空间([[X.excalidraw]] 链接,Obsidian 惯例省 .md;listPages 不收画板 → 页面命中不可能):
      // 应用内开白板 tab(事件解耦同 open-db)。绝不落「创建笔记」兜底 —— createWikiPage 的 newPage
      // 会把已有画板文件覆盖成空笔记。
      if (isDrawingPath(raw)) {
        const hit = resolveFileLink(raw, get().files, src)
        window.dispatchEvent(new CustomEvent('amadeus:open-drawing', { detail: { path: hit ?? raw, newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit } }))
        return
      }
      // 笔记内锚点(评审 L-05):`[[笔记#标题]]` / `[[笔记#^块]]` / `[[#标题]]`(笔记名为空 = 本页)。
      // 必须赶在下面的页面 / 文件解析之前拆开 —— 整串 `笔记#标题` 解析不到任何页面,会一路落到
      // 「要不要新建一篇叫 `笔记#标题` 的笔记」。整串恰好是真实页名(文件名里带 `#`)时照旧按页名开。
      let wanted = raw
      const anchor = raw.includes('#') && !resolvePageName(raw, get().pages, src) ? splitLinkInner(raw) : null
      if (anchor?.subpath) {
        const sub = anchor.subpath
        const owner = anchor.target ? resolvePageName(anchor.target, get().pages, src) : src && isNoteMd(src) ? src : null
        if (owner) {
          if (owner !== src && !opts?.newTab) void get().loadPage(owner)
          // 定位走聊天引用条同一套(amadeusNav 的 reveal*WhenReady:等实例挂上、600ms 补跳、找不到就不动)。
          // 动态 import 同上面的媒体分支(amadeusNav 反向 import 本模块)。`^` 开头却不合块锚字符集的
          // 畸形形态不当标题(与 ChatWikiLink 同口径):只开笔记不动。newTab:先在新标签页开,再定位。
          const block = parseBlockSubpath(sub)
          void import('../../amadeusNav').then(async (m) => {
            if (opts?.newTab) await m.openNote(owner, { newTab: true })
            if (block) await m.revealBlockWhenReady(owner, block)
            else if (!sub.startsWith('^')) await m.revealHeadingWhenReady(owner, sub)
          })
          return
        }
        if (!anchor.target) return // 本页锚点却没有可定位的来源页:无处可跳,也绝不落「创建」兜底
        wanted = anchor.target // 目标笔记不存在:下面的「询问创建」只用笔记名,不带 `#标题`
      }
      const match = resolvePageName(wanted, get().pages, src)
      if (match) {
        // newTab 走 openNote 门面(动态 import 同上);就地打开仍装进本 scope 的 store。
        if (opts?.newTab) void import('../../amadeusNav').then((m) => m.openNote(match, { newTab: true }))
        else void get().loadPage(match)
        return
      }
      // 文件命名空间([[xxx.db]]/[[photo.png]],页面未命中才轮到):.db 应用内开(渲染层不 import 宿主 openDb,发事件由
      // amadeusOverlays 接),其余交宿主的 openFile —— 与文件树点开同一条路:应用里开得了的(图片、插件声明的文件类型、
      // 本地 .html…)开在应用里并认 newTab / split,开不了的它自己回落系统默认程序。此前这里一律直交系统程序,
      // 「新标签页 / 开在旁边」对这些文件全是空话。handled 回执:没挂监听的宿主照旧直交系统程序,不能点了没反应。
      const file = resolveFileName(wanted, get().files, src)
      if (file) {
        if (/\.db$/i.test(file)) window.dispatchEvent(new CustomEvent('amadeus:open-db', { detail: { path: file, newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit } }))
        else {
          const ev = new CustomEvent('amadeus:open-file', { detail: { path: file, newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit, handled: false } })
          window.dispatchEvent(ev)
          if (!(ev.detail as { handled: boolean }).handled) void amadeus.openVaultFile?.(file)?.catch(() => {})
        }
        return
      }
      // 名字直接命中库里的一个**已存在文件**(插件声明的文件类型走这条:`[[图.mindmap.md]]`、
      // 省 .md 的 `[[图.mindmap]]`、任何 `.<子类型>.md` 复合后缀)。必须赶在下面的「创建笔记」兜底
      // 之前 —— newPage 会把这份已有文件覆盖成空笔记 = 毁档。
      // 用 resolveVaultPath 而非上面的 resolveFileName:后者的 isFileRef 闸把一切 `.md` 结尾的名字
      // 都挡掉,而这些类型的正典写法恰恰以 `.md` 结尾,过不了那道闸就永远解析不到。
      // 事件解耦同 open-db:渲染层不 import 宿主的 openFile(无监听的宿主静默)。
      const vaultHit = resolveVaultPath(wanted, get().files, src) ?? resolveVaultPath(`${wanted}.md`, get().files, src)
      if (vaultHit) {
        window.dispatchEvent(new CustomEvent('amadeus:open-file', { detail: { path: vaultHit, newTab: opts?.newTab, split: opts?.split ?? opts?.legacySplit } }))
        return
      }
      // 共享页里的范围外双链:对方看不到这一页,别问要不要新建。
      const shared = src ? sharedEntryFor(useSharedVault.getState(), src, get().onlineVault) : null
      if (shared) {
        void import('../../stores/appStore').then(({ useApp }) => useApp.getState().toast(translate('amadeus.share.notShared', { name: shared.ownerName ?? '' })))
        return
      }
      // 未解析:询问而非静默建根。源须是笔记(.db 独立视图等无 .fd 语义 → 走根兜底)。
      set({ pendingWikiCreate: { name: wanted, sourcePath: src && isNoteMd(src) ? src : null } })
    },

    async createWikiPage(name) {
      const base = name.trim().replace(/[\\/]/g, '') // filesystem-safe basename for the new page
      if (!base) return
      try {
        await get().flushSave() // 换页前落盘,防待存的上一页内容被丢/写错对象
        await get().birthAndOpen(`${base}.md`)
      } catch (e) {
        set({ error: String(e) })
      }
    },

    async confirmWikiCreate() {
      const pending = get().pendingWikiCreate
      if (!pending) return
      set({ pendingWikiCreate: null })
      const { name, sourcePath } = pending
      try {
        if (/[\\/]/.test(name)) {
          // 路径限定链接:按链接写明的精确路径创建(Obsidian 语义,不折叠进 .fd)。
          const clean = name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
          if (!clean) return
          await get().flushSave()
          await get().birthAndOpen(/\.md$/i.test(clean) ? clean : `${clean}.md`)
          return
        }
        if (sourcePath) {
          const stay = birthNavGuard() // 出生可能先问插件、等很久:等完用户已去了别处就不跳
          const p = await get().createChildNote(sourcePath, name)
          // 导航交给宿主 openNote 门面(同 createPageInFolder 的理由);无人接管才就地装载。
          if (stay() && !navigateToNote(p)) await get().loadPage(p)
          return
        }
        await get().createWikiPage(name)
      } catch (e) {
        set({ error: String(e) })
      }
    },

    cancelWikiCreate() {
      set({ pendingWikiCreate: null })
    },

    async createChildNote(parentPath, name, opts) {
      await get().flushSave() // 父笔记先落盘(正文与新子文件同批可见)
      const fd = fdDirOf(parentPath)
      const stem = name.trim().replace(/[\\/]/g, '').replace(/\.md$/i, '') || translate('amadeus.default.note')
      const { pages, files } = get()
      // 双重去重:全库 pageKey(保证父笔记里插入的 [[base]] 唯一解析到新子笔记)+ .fd 内同名文件。
      const globalKeys = new Set(pages.map(pageKey))
      const inFd = new Set(
        [...pages, ...files].filter((p) => p.startsWith(`${fd}/`)).map((p) => p.split('/').pop()!.toLowerCase()),
      )
      let base = stem
      for (let i = 1; globalKeys.has(pageKey(base)) || inFd.has(`${base}.md`.toLowerCase()); i++) base = `${stem}-${i}`
      const path = `${fd}/${base}.md`
      // 素文件出生(G4-12);mkdir -p 语义:desktop atomicWrite / cloud materializeParents / mobile recursive。
      // 没建成(已提示)→ 抛:调用方都会拿这个路径去插链接 / 打开,不许交出一篇不存在的笔记。
      const withBody = opts?.body != null
      // 带内容出生只认「真由这一次建出来」:'exists' 说明去重之后仍被别人抢先占了这个名字,不能把块写进别人的笔记。
      const born = await birthNoteFile(path, withBody ? { initial: opts!.body } : { ask: true })
      if (born === 'failed' || (withBody && born !== 'created')) throw new Error(`create failed: ${path}`)
      await get().syncFdChildren(parentPath) // 内含 refreshStructure
      if (!withBody) requestTitleFocus(path) // 打开后落光标到标题栏(调用方负责导航)
      return path
    },

    async syncFdChildren(parentNotePath) {
      await get().refreshStructure() // children 是 pages/files 的纯函数,先取最新
      const { pages, files, activePage, manifest } = get()
      if (!pages.includes(parentNotePath)) return // 父笔记不在(孤儿 .fd / 已删)→ 跳过
      const children = computeFdChildren(parentNotePath, pages, files)
      const patch = { children: children.length ? children : undefined }
      if (parentNotePath === activePage && manifest) {
        // 父笔记开着:改内存 fmExtra 走防抖保存 —— 外科写会被后续 save() 用旧 fmExtra 盖回去
        // (桌面自写 ledger 抑制 reconcile 回声,内存不会自动更新),这是实测过的真实风险。
        const next = patchFmExtraText(manifest.fmExtra ?? '', patch)
        if (next !== null && next !== (manifest.fmExtra ?? '')) get().setFmExtra(next)
      } else {
        await (unifiedPatchFm(parentNotePath, patch) ?? amadeus.setPageFrontmatter?.(parentNotePath, patch)) // ?. 容忍旧 preload 缺位(漂移可自愈)
      }
    },

    async syncFdParentsOf(paths) {
      const parents = new Set<string>()
      for (const p of paths) {
        const fd = nearestFd(p)
        if (fd) parents.add(noteOfFd(fd))
      }
      for (const parent of parents) await get().syncFdChildren(parent)
    },

    async refreshStructure() {
      const { vaultRoot: root, onlineVault } = get()
      const [pages, folders, files] = await Promise.all([
        amadeus.listPages(),
        amadeus.listFolders(),
        amadeus.listFiles?.() ?? [], // 旧 preload(无 listFiles)下优雅降级为空
      ])
      // A late structural read must not replace any of the new vault's lists.
      if (get().vaultRoot !== root || get().onlineVault !== onlineVault) return
      set({ pages, folders, files, filesPendingFor: null })
      fetchIcons(root)
    },

    async deletePage(pagePath) {
      const fd = isNoteMd(pagePath) ? fdDirOf(pagePath) : null
      const hasFd = !!fd && get().folders.includes(fd)
      const active = get().activePage
      // 级联删 .fd:活动页在父笔记或其 .fd 子树内都要善后(不能让待存回魂/编辑器悬空)。
      const activeInside =
        !!active && (active === pagePath || (hasFd && active.startsWith(`${fd}/`)))
      if (activeInside && saveTimer) {
        clearTimeout(saveTimer) // don't let a pending save resurrect the deleted page
        saveTimer = null
      }
      // unified(v4)实例:先冲洗在途写,**删除成功后**才退休 —— 先退休再删,一旦删除 IPC 失败,
      // 文件还在而编辑器已永久只读,后续输入全部静默丢失(Codex 终审 P0)。删除 IPC 窗口里新排的
      // 防抖写 ≥800ms,晚于紧随其后的退休,复活窗口可忽略。多维表 / 白板的待写同理先落盘(回收站里是最新的)。
      await Promise.all([flushUnifiedScopes(), flushFileStores()])
      // 桌面端优先移入回收站(.trash,可恢复);缺 trash API 的端保持硬删。
      const trash = amadeus.trashEntry?.bind(amadeus)
      try {
        if (trash) await trash(pagePath)
        else await amadeus.deletePage(pagePath)
      } catch (e) {
        set({ error: String(e) })
        if (!(await entryGone(pagePath))) return
      }
      retireUnifiedPath(pagePath)
      clearScopeNotePaths(pagePath, 'file') // v4:activeInside 那条善后分支看不见它(Codex 评审 high)
      let fdGone = false
      if (hasFd && fd) {
        try {
          if (trash) await trash(fd)
          else await amadeus.deleteFolder(fd)
          fdGone = true
        } catch (e) {
          set({ error: String(e) }) // 失败 = 孤儿 .fd,树里按普通文件夹可见,可手动处理
          fdGone = await entryGone(fd)
        }
        // 同本页:删成功才退休 / 清路径 / 广播。.fd 没删掉时它下面的文件都还在 —— 退休了编辑器打字静默不落盘,
        // 广播了标签被关、多维表白板的待写被丢(Codex 评审 P1)。
        if (fdGone) {
          retireUnifiedPath(fd, 'prefix')
          clearScopeNotePaths(fd, 'prefix')
        }
      }
      if (trash) useUiStore.getState().notify(translate('pagestore.notify.movedToTrash'))
      await get().refreshStructure()
      await get().syncFdParentsOf([pagePath]) // 删的若是别人的 .fd 子文件,更新那位父亲的 children
      if (activeInside) {
        const next = get().pages.find((p) => p !== pagePath) ?? null
        if (next) await get().loadPage(next)
        else set({ activePage: null, pendingPage: null, manifest: null, blocks: {}, status: 'idle', activeNotePath: null })
      }
      // 放在善后**之后**广播:v3 此刻 activePage 才落到 next,标签的回落逻辑读它才是对的。
      emitNotePathGone(pagePath, 'file', null)
      if (fdGone && fd) emitNotePathGone(fd, 'prefix', null)
    },

    async movePage(pagePath, destFolder) {
      const fd = isNoteMd(pagePath) ? fdDirOf(pagePath) : null
      const hasFd = !!fd && get().folders.includes(fd)
      const dst = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      if (hasFd) {
        if (dst === fd || dst.startsWith(`${fd}/`)) {
          set({ error: translate('pagestore.error.moveIntoOwnSubpage') })
          return
        }
        // 预检目标位置的同名 .fd,避免 .md 移完文件夹移不动的半级联。
        const fdName = fd.split('/').pop()!
        const fdDst = dst ? `${dst}/${fdName}` : fdName
        const { pages, folders, files } = get()
        if (fdDst !== fd && (folders.includes(fdDst) || pages.includes(fdDst) || files.includes(fdDst))) {
          set({ error: translate('pagestore.error.fdExistsAtDest') })
          return
        }
      }
      // 移动会触发全库引用重写:所有面板先落盘(不止本面板;理由同 renamePage,Codex 评审 P1)。
      await flushAllScopes()
      // IPC 在途时旧路径随时会没、编辑器却还没改指:按住同篇的编辑器不写它,回来后交接到新路径再改指(2026-10-19)。
      const release = await holdNotePath(pagePath)
      let held = true
      try {
        const newPath = await amadeus.movePage(pagePath, dst)
        held = false
        await release(newPath === pagePath ? null : newPath)
        if (newPath === pagePath) return
        remapScopePaths(pagePath, newPath, 'file')
        if (hasFd) {
          try {
            const newFd = await amadeus.moveFolder(fd, dst)
            remapScopePaths(fd, newFd, 'prefix')
          } catch (e) {
            set({ error: translate('pagestore.error.fdMoveFailed', { err: String(e) }) })
          }
        }
        await get().refreshStructure()
        await get().syncFdParentsOf([pagePath, newPath]) // 拖出/拖入 .fd 两端的父亲都同步
      } catch (e) {
        if (held) await release(null)
        set({ error: String(e) })
        await get().refreshStructure()
      }
    },

    async createFolder(parentFolder, name) {
      try {
        await amadeus.createFolder(parentFolder, name)
      } catch (e) {
        set({ error: String(e) })
        return
      }
      await get().refreshStructure()
    },

    async renameFolder(folderPath, newName) {
      // 文件夹改名触发树下全部页面的引用重写:所有面板先落盘(理由同 renamePage,Codex 评审 P1)。
      await flushAllScopes()
      const release = await holdNotePath(folderPath, 'prefix') // 同 movePage:IPC 在途时树下开着的笔记不写旧路径
      try {
        const newFolder = await amadeus.renameFolder(folderPath, newName)
        await release(newFolder === folderPath ? null : newFolder)
        remapScopePaths(folderPath, newFolder, 'prefix')
      } catch (e) {
        await release(null)
        set({ error: String(e) })
        return
      }
      await get().refreshStructure()
    },

    async moveFolder(folderPath, destFolder) {
      // 与 renameFolder 同一条链(文件树不拖文件夹,目前只有插件 ctx.app.movePath 走这里):树下全部页面的引用重写 →
      // 所有面板先落盘;IPC 在途时按住树下开着的笔记;回来后交接到新路径再改指。
      const dst = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      await flushAllScopes()
      const release = await holdNotePath(folderPath, 'prefix')
      try {
        const newFolder = await amadeus.moveFolder(folderPath, dst)
        await release(newFolder === folderPath ? null : newFolder)
        remapScopePaths(folderPath, newFolder, 'prefix')
      } catch (e) {
        await release(null)
        set({ error: String(e) })
        return
      }
      await get().refreshStructure()
    },

    async deleteFolder(folderPath) {
      const active = get().activePage
      const activeInside = !!active && (active === folderPath || active.startsWith(folderPath + '/'))
      if (activeInside && saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      // 同 deletePage:先冲洗,删除成功后才退休(删失败不许把树下 unified 实例变永久只读,Codex 终审 P0)。
      await Promise.all([flushUnifiedScopes(), flushFileStores()])
      try {
        if (amadeus.trashEntry) {
          await amadeus.trashEntry(folderPath)
          useUiStore.getState().notify(translate('pagestore.notify.movedToTrash'))
        } else {
          await amadeus.deleteFolder(folderPath)
        }
      } catch (e) {
        set({ error: String(e) })
        if (!(await entryGone(folderPath))) return
      }
      retireUnifiedPath(folderPath, 'prefix') // 树下 unified 实例的防抖写会复活刚删的文件(Codex P0)
      clearScopeNotePaths(folderPath, 'prefix') // 同 deletePage:v4 的 activeNotePath 不清就指着已删的路径
      await get().refreshStructure()
      if (activeInside) {
        const next = get().pages[0] ?? null
        if (next) await get().loadPage(next)
        else set({ activePage: null, pendingPage: null, manifest: null, blocks: {}, status: 'idle', activeNotePath: null })
      }
      emitNotePathGone(folderPath, 'prefix', null)
    },

    setBlockContent(id, content) {
      noteLocalEdit()
      pushUndo('edit')
      set((s) => ({ blocks: { ...s.blocks, [id]: { ...s.blocks[id], content } } }))
      scheduleSave()
    },

    insertBlockAfter(afterId, colId, initialContent = '') {
      const m = get().manifest
      const page = get().activePage
      if (!m || !page) return ''
      const newId = nextBlockId(Object.keys(m.blocks), m.nextId)
      const root = clone(m.root)

      if (afterId) {
        const loc = locate(root, afterId)
        if (loc) root.children[loc.rowIdx].columns[loc.colIdx].children.splice(loc.childIdx + 1, 0, { ref: newId })
        else appendToEnd(root, newId)
      } else if (colId) {
        const t = findColumn(root, colId)
        if (t) t.col.children.push({ ref: newId })
        else appendToEnd(root, newId)
      } else {
        appendToEnd(root, newId)
      }

      const entry: BlockEntry = { type: 'markdown' }
      const blocks = {
        ...get().blocks,
        [newId]: { id: newId, type: 'markdown', content: initialContent },
      }
      get()._commit({ ...m, root, blocks: { ...m.blocks, [newId]: entry }, nextId: bumpNextId(m.nextId, newId) }, blocks)
      get().requestFocus(newId, initialContent ? 'end' : 'start')
      return newId
    },

    insertBlocksAfter(afterId, contents) {
      const m = get().manifest
      if (!m || !contents.length) return
      const root = clone(m.root)
      // 逐个生成 id(nextBlockId 需已知全集防撞)。
      const ids: BlockId[] = []
      let known = Object.keys(m.blocks)
      for (let i = 0; i < contents.length; i++) {
        const id = nextBlockId(known, m.nextId)
        ids.push(id)
        known = [...known, id]
      }
      const loc = afterId ? locate(root, afterId) : null
      if (loc) root.children[loc.rowIdx].columns[loc.colIdx].children.splice(loc.childIdx + 1, 0, ...ids.map((ref) => ({ ref })))
      else for (const id of ids) appendToEnd(root, id)
      const bm = { ...m.blocks }
      const blocks = { ...get().blocks }
      ids.forEach((id, i) => {
        bm[id] = { type: 'markdown' }
        blocks[id] = { id, type: 'markdown', content: contents[i] }
      })
      get()._commit({ ...m, root, blocks: bm, nextId: ids.reduce(bumpNextId, m.nextId) }, blocks)
      get().requestFocus(ids[ids.length - 1], 'end')
    },

    insertEmbed(target) {
      // An embed is just a normal block whose content is an `![[ ]]` directive; BlockHost
      // renders such a block read-only by resolving the target. Append it as a new row.
      get().insertBlockAfter(null, undefined, `![[${target}]]`)
    },

    duplicateBlock(id) {
      const src = get().blocks[id]
      if (!src) return
      get().insertBlockAfter(id, undefined, src.content)
    },

    async deleteBlock(id) {
      const m = get().manifest
      const page = get().activePage
      const nonce = get().loadNonce
      if (!m) return
      // Embedded elsewhere? Warn before its content is removed. Block ids are note-local,
      // so the backlink query is scoped by the active note.
      if (m.blocks[id] && page) {
        try {
          const refs = await amadeus.blockBacklinks(`${stripPageBasename(page)}#${id}`)
          if (refs.length > 0) {
            const ok = window.confirm(
              translate('pagestore.confirm.deleteEmbeddedBlock', { n: refs.length }),
            )
            if (!ok) return
          }
        } catch {
          /* backlink check is best-effort */
        }
      }
      // 二次读取:上面的 backlink 查询是 await,期间可能有别的结构操作改了 manifest / fmExtra;仍按最初
      // 快照 m 提交会把那次改动(含 mindmap 关系 frontmatter)一并回滚(Codex)。改用 await 后的最新 manifest。
      // 且必须**核对活动页 + 装载身份**:块 id 是页内递增的(两页都有 `b1`),await 期间用户切了页就会
      // 删掉另一个文件里的同名块;只比路径不够 —— A→B→A 往返后路径相同但页已重装、id 已易主,
      // loadNonce 每次整页 hydrate 都换新对象,比它才关得死(Codex P0,2026-08-14)。
      if (get().activePage !== page || get().loadNonce !== nonce) return
      const cur = get().manifest
      if (!cur) return
      const root = clone(cur.root)
      const loc = locate(root, id)
      if (loc) root.children[loc.rowIdx].columns[loc.colIdx].children.splice(loc.childIdx, 1)
      cleanup(root)
      const blocks = { ...get().blocks }
      delete blocks[id]
      const bm = { ...cur.blocks }
      delete bm[id]
      // 删除也要抬高水位:干净的 1,2 笔记没有存量 floor,删 2 后必须记 3,否则下次插入原地复用 2。
      get()._commit({ ...cur, root, blocks: bm, nextId: bumpNextId(cur.nextId, id) }, blocks)
    },

    moveBlock(id, toColId, beforeId) {
      const m = get().manifest
      if (!m) return
      const root = clone(m.root)
      const ids = blockIds(id)
      if (beforeId && ids.includes(beforeId)) return
      const refs = takeBlockRefs(root, ids)
      if (!refs.length) return
      const target = findColumn(root, toColId)
      if (!target) return
      const idx = beforeId
        ? (() => {
            const i = target.col.children.findIndex((r) => r.ref === beforeId)
            return i >= 0 ? i : target.col.children.length
          })()
        : target.col.children.length
      target.col.children.splice(idx, 0, ...refs)
      cleanup(root)
      get()._commit({ ...m, root })
    },

    moveBlockDir(id, dir) {
      const m = get().manifest
      if (!m) return
      const root = clone(m.root)
      const loc = locate(root, id)
      if (!loc) return
      const col = root.children[loc.rowIdx].columns[loc.colIdx]
      const target = loc.childIdx + (dir === 'up' ? -1 : 1)
      if (target < 0 || target >= col.children.length) return // within-column only (P2)
      const tmp = col.children[loc.childIdx]
      col.children[loc.childIdx] = col.children[target]
      col.children[target] = tmp
      get()._commit({ ...m, root })
    },

    splitToColumn(id, side) {
      // Notion 语义:本块先独占一行,再与一个新空块并排成两栏(原先在「大杂烩行」里
      // 一分就与前面所有块劈开 —— 实报已修);焦点落新空栏。
      const m = get().manifest
      const page = get().activePage
      if (!m || !page) return
      const root = clone(m.root)
      const rowIdx = isolateBlockRow(root, id)
      if (rowIdx === null) return
      const row = root.children[rowIdx]
      if (row.columns.length >= 4) return // ponytail: 4 列封顶,再多没法读
      const newId = nextBlockId(Object.keys(m.blocks), m.nextId)
      const col: ColumnNode = { id: generateColumnId(), width: 1, children: [{ ref: newId }] }
      if (side === 'left') row.columns.unshift(col)
      else row.columns.push(col)
      const w = 1 / row.columns.length
      row.columns.forEach((c) => (c.width = w))
      const entry: BlockEntry = { type: 'markdown' }
      const blocks = { ...get().blocks, [newId]: { id: newId, type: 'markdown', content: '' } }
      get()._commit({ ...m, root, blocks: { ...m.blocks, [newId]: entry }, nextId: bumpNextId(m.nextId, newId) }, blocks)
      get().requestFocus(newId, 'start')
    },

    pairBlocks(dragId, targetId, side) {
      // 拖到某块左/右边缘 = 与那一块并排(先隔离目标行,所拖多选组进同行同一新列);
      // 4 列封顶时整组退回行尾。摘取/落位只 commit 一次 = 一步撤销。
      const m = get().manifest
      const ids = blockIds(dragId)
      if (!m || ids.includes(targetId)) return
      const root = clone(m.root)
      const refs = takeBlockRefs(root, ids)
      if (!refs.length) return
      cleanup(root) // 拖空的列/行先清,防后续索引漂移
      const rowIdx = isolateBlockRow(root, targetId)
      if (rowIdx === null) {
        refs.forEach((ref) => appendToEnd(root, ref.ref)) // 目标消失:整组兜底回页尾,绝不丢块
      } else {
        const row = root.children[rowIdx]
        if (row.columns.length >= 4) {
          refs.forEach((ref) => appendToEnd(root, ref.ref))
        } else {
          const col: ColumnNode = { id: generateColumnId(), width: 1, children: refs }
          if (side === 'left') row.columns.unshift(col)
          else row.columns.push(col)
          const w = 1 / row.columns.length
          row.columns.forEach((c) => (c.width = w))
        }
      }
      cleanup(root)
      get()._commit({ ...m, root })
    },

    addColumnWithBlock(rowId, id, side) {
      const m = get().manifest
      if (!m) return
      const root = clone(m.root)
      const refs = takeBlockRefs(root, blockIds(id))
      if (!refs.length) return
      const row = root.children.find((r) => r.id === rowId)
      if (!row) {
        // target row vanished — fall back to a fresh row
        root.children.push({
          type: 'row',
          id: generateRowId(),
          columns: [{ id: generateColumnId(), width: 1, children: refs }],
        })
      } else {
        const col: ColumnNode = { id: generateColumnId(), width: 1, children: refs }
        if (side === 'left') row.columns.unshift(col)
        else row.columns.push(col)
        // equal split on structural change; user can fine-tune via the resizer
        const w = 1 / row.columns.length
        row.columns.forEach((c) => (c.width = w))
      }
      cleanup(root)
      get()._commit({ ...m, root })
    },

    addRowWithBlock(afterRowIndex, id) {
      const m = get().manifest
      if (!m) return
      const root = clone(m.root)
      // gap:index 是拖前布局的位置。若所拖组搬空了前面的行，直接用旧 index 会多偏一行；
      // 先记“这个 gap 前有哪些原行”，摘取清理后按仍存活的原行数还原视觉落点。
      const beforeRowIds = new Set(root.children.slice(0, Math.max(0, afterRowIndex + 1)).map((row) => row.id))
      const refs = takeBlockRefs(root, blockIds(id))
      if (!refs.length) return
      cleanup(root)
      const newRow: RowNode = {
        type: 'row',
        id: generateRowId(),
        columns: [{ id: generateColumnId(), width: 1, children: refs }],
      }
      const insertAt = root.children.filter((row) => beforeRowIds.has(row.id)).length
      root.children.splice(insertAt, 0, newRow)
      get()._commit({ ...m, root })
    },

    resizeColumns(rowId, leftColId, rightColId, leftFraction) {
      const m = get().manifest
      if (!m) return
      const root = clone(m.root)
      const row = root.children.find((r) => r.id === rowId)
      if (!row) return
      const left = row.columns.find((c) => c.id === leftColId)
      const right = row.columns.find((c) => c.id === rightColId)
      if (!left || !right) return
      const combined = left.width + right.width
      const f = Math.max(0.12, Math.min(0.88, leftFraction))
      left.width = combined * f
      right.width = combined * (1 - f)
      get()._commit({ ...m, root })
    },

    setFmExtra(text) {
      const m = get().manifest
      if (!m) return
      const fmExtra = text.replace(/^\n+|\n+$/g, '')
      const next: PageManifest = { ...m }
      if (fmExtra) next.fmExtra = fmExtra
      else delete next.fmExtra
      get()._commit(next)
    },

    async save() {
      // ⚠️ 有外部回灌在等静默 / 在途 → 先让它落地再写。押后闸只推迟了回灌**没推迟保存**,而防抖保存
      // 400ms 恒早于静默窗 700ms(两者都由 setBlockContent 同一 tick 起算)—— 那发写会带着**未合并**的
      // 本地内容盖掉对端 / agent 的整段改动,且悄无声息:云端 seq 已被 409 学新 → PUT 直接 200;桌面
      // savePage 是整文件覆写,连冲突都没有。正是 externalChange 注释里已经翻过一次车的失败模式。评审 P0。
      if (reconcileGate) await reconcileGate.catch(() => {})
      // 串行化:同一份文档的写盘绝不并发。并发时两次写的先后由 IPC 回来的顺序决定,
      // 先发的旧快照可能压在后发的新内容上。等前一次落完再读状态,后写的必然更新。
      const prev = inflightSave
      if (prev) await prev.catch(() => {})
      const { manifest, activePage, blocks } = get()
      if (!manifest || !activePage) return
      // 挪动 IPC 在途(_holdForMove):旧路径随时会没,主进程 savePage 缺文件即建 = 原文件夹里复活一篇旧的,挪过去的那篇
      // 没有这些字。不写,手里这份留到放手时交接。⚠️ 与下面立 inflightSave 之间不许有 await(按住方靠等它收住已发出的写)。
      if (isHeld(activePage)) {
        heldDocs.set(activePage, { manifest, contents: contentsOf(blocks) })
        heldSkipped = true
        return
      }
      set({ status: 'saving' })
      // 记在途保存(path+promise):loadPage 借此只在「读写同一文件」时才等写完,其余并行(高 RTT 省一整个往返)。
      const savedPath = activePage
      flushingPath = savedPath
      inflightSave = (async () => {
        try {
          const contents: Record<string, string> = {}
          for (const [id, b] of Object.entries(blocks)) contents[id] = b.content
          const toSave: PageManifest = { ...manifest, updatedAt: new Date().toISOString() }
          // 内存作用域(插件仪表盘):写盘出口换成 sink,库是否打开与本作用域无关
          if (opts.sink) await opts.sink(savedPath, toSave, contents)
          else await amadeus.savePage(savedPath, toSave, contents)
          if (saveFailure?.path === savedPath) saveFailure = null
          // 并行时代守卫:完成时若已导航去别页,绝不把旧页 manifest/status 盖回画面
          // 保存期间(await savePage)若有结构操作改了 manifest(加删块 / setFmExtra),完成时绝不能把
          // in-memory manifest 整个换回启动快照 toSave,否则那次改动被回滚、下一次防抖又把回滚态存盘 =
          // 静默丢新块/关系(Codex)。只把这次写盘的 updatedAt 合并进【当前】manifest,保住期间的改动。
          set((s) => (s.activePage === savedPath
            ? { manifest: s.manifest ? { ...s.manifest, updatedAt: toSave.updatedAt } : toSave, status: 'ready' as const, error: null, linkGraphVersion: s.linkGraphVersion + 1 }
            : { linkGraphVersion: s.linkGraphVersion + 1 }))
        } catch (e) {
          saveFailure = { path: savedPath, error: String(e) }
          set((s) => (s.activePage === savedPath ? { status: 'ready' as const, error: String(e) } : { error: String(e) }))
        } finally {
          flushingPath = null
          inflightSave = null
        }
      })()
      await inflightSave
    },

    hasPendingSave: () => !!(saveTimer || inflightSave || heldDocs.has(get().activePage ?? '')),

    async flushSave(strict = false) {
      if (saveTimer || (strict && saveFailure?.path === get().activePage)) {
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = null
        await get().save() // save() 自己会先等在途写
      } else {
        // No timer does not mean no write: an earlier save may still be in flight.
        await inflightSave?.catch(() => {})
      }
      if (strict && saveFailure?.path === get().activePage) throw new Error(saveFailure.error)
    },

    async reconcileExternal(path) {
      if (!get().manifest || path !== get().activePage) return
      // 正在打字就先押后:hydrate 换内容会让编辑器整只重挂(MarkdownBlock 渲染期换 key),
      // 输入法当场被关、防抖里那截字一起没。多设备同编时这条 SSE 是密集的。见 typingGuard.ts。
      // ⚠️ 待办用**集合**不用布尔量:单次失败/切页要 `continue` 掉这一条,不能连带把合并进来的
      // 别的事件一起丢(丢了就再没人补,面板停在陈旧内容,下一发防抖保存把它写回盘)。评审 P1。
      reconcilePending.add(path)
      if (reconcileBusy) return
      reconcileBusy = true
      // 闸必须在**第一个 await 之前**同步立起来,否则 save() 抢在这一拍里就绕过去了。
      let release = (): void => {}
      reconcileGate = new Promise<void>((r) => { release = r })
      try {
        while (reconcilePending.size) {
          const p = reconcilePending.values().next().value as string
          reconcilePending.delete(p)
          if (get().activePage !== p) continue // 押后期间切页/关页了
          await awaitTypingQuiet()
          const { manifest, blocks, activePage } = get()
          if (!manifest || activePage !== p) continue
          const contents: Record<string, string> = {}
          for (const [id, b] of Object.entries(blocks)) contents[id] = b.content
          try {
            const page = await amadeus.reconcilePage(p, manifest, contents)
            if (get().activePage !== p) continue // 在途期间切走 → 别把这篇的内容灌进另一篇
            set((s) => ({ ...hydrate(page), linkGraphVersion: s.linkGraphVersion + 1 }))
          } catch (e) {
            set({ error: String(e) }) // 这一条失败不影响待办里的其余条目
          }
        }
      } finally {
        reconcileBusy = false
        reconcileGate = null
        release()
      }
    },

    undo() {
      const r = history.undo(snapNow())
      if (!r) return
      set({ manifest: r.data.manifest, blocks: r.data.blocks })
      scheduleSave()
    },
    redo() {
      const r = history.redo(snapNow())
      if (!r) return
      set({ manifest: r.data.manifest, blocks: r.data.blocks })
      scheduleSave()
    },

    _commit(manifest, blocks) {
      pushUndo('struct')
      set(blocks ? { manifest, blocks } : { manifest })
      scheduleSave()
    },

    async _holdForMove(path, kind) {
      const { activePage, manifest, blocks } = get()
      const hit = (p: string): boolean => pathHit(p, path, kind)
      if (opts.sink || !activePage || !manifest || manifest.schemaTooNew || !hit(activePage)) return null
      const from = activePage
      const root = liveVaultRoot()
      // A clean editor may still show the revision from before a peer's guarded write.
      // Only keystrokes made since this local snapshot belong in the post-move merge.
      const cleanBase = !saveTimer && !inflightSave && !saveFailure ? compile(manifest, contentsOf(blocks)) : null
      holds.push(hit)
      if (saveTimer) { // 待写不发去旧路径:字留在手里、记一份(之后切走时 flushSave 见不到计时器,Codex 复核 P1),放手时交接
        clearTimeout(saveTimer)
        saveTimer = null
        heldSkipped = true
        heldDocs.set(from, { manifest, contents: contentsOf(blocks) })
      }
      await inflightSave?.catch(() => {}) // 已经发出的那发写先落定(在主进程动文件之前)
      let base: string | null = cleanBase
      if (base == null) {
        try { base = await amadeus.readTextFile(from) } catch { /* a dirty editor with no base is preserved in a separate copy */ }
      }
      return async (to) => {
        const skipped = heldSkipped
        try {
          if (to) {
            const dest = (p: string): string => (kind === 'file' ? to : to + p.slice(path.length))
            await handOverMove(from, base, dest(from), kind === 'prefix', root)
            // 文件夹改名途中在夹里切去别篇又打了字:基线不明(没在按住时读到),交接一律落副本 —— 字不丢(Codex 复核 P1)
            for (const p of [...heldDocs.keys()]) if (p !== from && hit(p)) await handOverMove(p, null, dest(p), true, root)
          } else {
            // 没挪成,原路径还在:切走 / 关掉前记下的字照旧写回原处(不写就随清表丢了,Codex 复核 P1);还开着的那篇走下面的防抖。
            for (const [p, d] of heldDocs) {
              if (!hit(p) || p === get().activePage || holds.some((h) => h !== hit && h(p))) continue
              await amadeus.savePage(p, d.manifest, d.contents).catch((e: unknown) => toastSaveFailed(p, e))
            }
          }
        } finally { // 交接做完才摘:交接途中的防抖写照样不许落到旧路径
          holds.splice(holds.indexOf(hit), 1)
          if (!holds.length) { heldDocs.clear(); heldSkipped = false }
        }
        if (!to && skipped && get().activePage === from && !isHeld(from)) scheduleSave() // 没挪成:原路径还在,照旧写
      }
    },
  }
  })
}

export type PageStoreApi = ReturnType<typeof makePageStore>

// ── 新建流的两个一次性信号(跨 scope)──────────────────────────────────────
// 「新建笔记」的落点面板由宿主的 openNote 门面现算(可能是新开的 leaf),创建方拿不到它的 scope id ——
// 所以这两个信号都住模块级、按 path 认领,谁先挂载谁拿走。放进 store 就会锁死在创建时的那个 scope 上。

/** 导航请求:交给宿主的 openNote 门面(amadeusOverlays 接;`amadeus/` 是可移植层,不 import 宿主)。
 *  返回 true = 已被接管;false = 没人听(纯 amadeus 宿主 / 台架 / 单测)→ 调用方自己 loadPage。 */
export function navigateToNote(path: string): boolean {
  // cancelable + preventDefault:平台自带的「有人接管了吗」握手,不用再自己发明标志位。
  const ev = typeof CustomEvent === 'function' ? new CustomEvent('amadeus:navigate-note', { detail: { path }, cancelable: true }) : null
  return !!ev && window.dispatchEvent?.(ev) === false
}

/** 新建笔记的**唯一**出生动作(评审 G4-12):空纯 md,零 frontmatter 零块标记 —— v4「素文件出生」约定。
 *  老入口(快切新建 / 未解析链接确认 / 子笔记 / 笔记视图加行)此前调 `amadeus.newPage`,生出的是 v3
 *  (amadeus_page 三键 + `<!-- a 1 -->`),而且主进程 newPage 对已存在的文件照写 = 覆盖风险。
 *  已存在(以**磁盘**为准:pages[] 可能落后于磁盘)→ 不写,回 'exists',调用方照常打开它。
 *  写用 create:true = 宿主原子的**仅新建**(Codex 复核返修 P1-1):「读后写前」那道窄缝里别处刚建了同名 → 宿主不写、交回现文
 *  → 'exists'。宿主说没建成且拿不出现文(current:null)/ 写抛错 → 'failed' 并提示 —— **绝不当成已存在**去导航到一篇不存在的笔记
 *  (上一轮就是这么回归的:带 base 的新建被「文件不在 = 拒写」拦下,却按已存在打开)。base 留着给只认比对交换写的旧宿主兜底。
 *  `opts.ask`(2026-11-16):先问插件(ctx.registerNoteBirth)要初始内容,写进出生那一写 —— 只给「用户新建一篇空笔记」的入口
 *  (birthAndOpen / createChildNote / 没有日记模板的日记)。笔记视图加行不问:调用方随后写属性或整份复制内容进去。
 *  同一路径的出生排成一条队:问插件可能要等用户回答,等的途中别处(插件在 initial 里调 createPage、用户又点一次新建)
 *  按陈旧的 pages 挑中同一个 untitled.md —— 等前一个落定再判,它就看到「已存在」。 */
export function birthNoteFile(path: string, opts?: { ask?: boolean; initial?: string }): Promise<'created' | 'exists' | 'failed'> {
  // 发起时的库根跟着这一单走(Codex 复核 P1):排在前一单后面的这一单,轮到它时库若已换,就不建 —— 否则落进新库。
  const root = usePageStore.getState().vaultRoot
  const key = `${root ?? ''}\u0000${path}`
  const prev = birthChains.get(key) ?? Promise.resolve()
  const run = prev.then(() => birthNoteFileNow(path, root, opts), () => birthNoteFileNow(path, root, opts))
  const tail = run.catch(() => {})
  birthChains.set(key, tail)
  void tail.then(() => { if (birthChains.get(key) === tail) birthChains.delete(key) })
  return run
}
const birthChains = new Map<string, Promise<unknown>>()

/** 插件建的路径记账(插件改名 / 挪动的授权口径,plugins/pluginCreated.ts):出生钩子替插件填了内容的笔记算这个插件建的,
 *  它随后 ctx.app.renamePath / movePath 这篇不再弹确认。记在出生那一刻的库根下(等插件期间换库的出生早已作废,不会走到这里)。 */
function notePluginCreated(pluginId: string, path: string, root: string | null): void {
  if (root) markPluginCreated(pluginId, path, root)
  else markPluginCreated(pluginId, path)
}

async function birthNoteFileNow(path: string, root: string | null, opts?: { ask?: boolean; initial?: string }): Promise<'created' | 'exists' | 'failed'> {
  const failed = (reason: string): 'failed' => {
    const name = (path.split('/').pop() ?? path).replace(/\.md$/i, '')
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { level: 'error', text: translate('pagestore.birth.failed', { name, reason }) } }))
    }
    return 'failed'
  }
  const sameVault = (): boolean => usePageStore.getState().vaultRoot === root
  // 排队期间换了库:这一篇不建、不开(提示;调用方按「没建成」处理,不导航)。
  if (!sameVault()) return failed(translate('pagestore.birth.vaultChanged'))
  const cur = await amadeus.readTextFile?.(path)?.catch(() => null)
  if (cur != null) return 'exists'
  let initial = opts?.initial ?? '' // 块转页面:内容随出生这一写落盘(仍是仅新建,不覆盖已有文件)
  let filledBy: string | null = null
  let expectedRoot: string | null = null
  if (opts?.ask && hasNoteBirthProviders()) {
    // 等插件(可能在弹框问用户)的途中换了库:立刻喊停这一问(插件不随换库重载 —— 不停的话它的框、等待提示和全局那把锁
    // 会挂满 10 分钟,新库里的新建一律不问),这一篇不建、不开、提示 —— 照原路径写就落进了另一个库。
    const stale = new AbortController()
    const off = usePageStore.subscribe(() => { if (!sameVault()) stale.abort() })
    let answer: Awaited<ReturnType<typeof askNoteBirth>>
    try {
      answer = await askNoteBirth(path, { signal: stale.signal })
    } finally {
      off()
    }
    if (!sameVault()) return failed(translate('pagestore.birth.vaultChanged'))
    if (answer) { initial = answer.text; filledBy = answer.pluginId }
    if (root && amadeus.scopedTextWrites) expectedRoot = root // 主进程在锁内再核一次库根(写到一半换库也拦得住)
  }
  let r: Awaited<ReturnType<typeof amadeus.writeTextFile>>
  try {
    // 插件给的初始内容随这一写落盘(仍是仅新建):编辑器挂载时读到的就是它,不存在「先空后填」的那扇窗。
    r = await amadeus.writeTextFile(path, initial, { create: true, base: textFingerprint(''), ...(expectedRoot ? { expectedRoot } : {}) })
  } catch (e) {
    return failed(e instanceof Error && e.message ? e.message : translate('pagestore.birth.unknown'))
  }
  if (r && r.ok === false) return r.current != null ? 'exists' : failed(translate('pagestore.birth.unknown'))
  track('note.create'); act('note.create', { f: path })
  if (filledBy && initial) notePluginCreated(filledBy, path, root) // 只记真由本次写出、带插件内容的;仅新建输给别人('exists')的不记
  return 'created'
}

/** 出生前取一次,出生后问「还该不该导航过去」。问插件(registerNoteBirth)可能等好几分钟:等完时活动面板或它那篇笔记变了
 *  = 用户已经去做别的事了,别把人拽走。没有出生提供者时恒为 true —— 不问插件的老路一字不差。 */
export function birthNavGuard(): () => boolean {
  if (!hasNoteBirthProviders()) return () => true
  const scope = activePageScope()
  // 直接查那个面板自己的店(不经 pageStoreFor:那会把正在回收的面板重新领养回来)。
  const noteIn = (sc: string): string | null => noteOf((stores.get(sc) ?? usePageStore).getState())
  const note = noteIn(scope)
  return () => activePageScope() === scope && noteIn(scope) === note
}

/** 标题聚焦请求(Notion 式:新建即先命名)。一次性,由装到该篇的编辑器认领。 */
let pendingTitleFocus: string | null = null
export function requestTitleFocus(path: string): void {
  pendingTitleFocus = path
}
/** 认领:命中则清掉并返回 true(NoteTitle 与 UnifiedPage 各自挂载时问一次)。 */
export function claimTitleFocus(path: string | null): boolean {
  if (!path || pendingTitleFocus !== path) return false
  pendingTitleFocus = null
  return true
}

// ── 面板作用域(分屏)────────────────────────────────────────────────────────
// scope = 编辑器面板的 leaf id。编辑器**子树内**经 PageScopeCtx 拿到自己那份;
// 编辑器**之外**的一切(侧栏 / 命令面板 / 状态栏 / 日历 / 快切)读「当前活动面板」那份 ——
// 那正是它们本来就想要的语义(「当前这篇笔记」)。
const stores = new Map<string, PageStoreApi>()

/** 默认作用域:没有分屏时就它一个,永不回收。 */
export const MAIN_SCOPE = 'main'
const useActiveScope = create<{ id: string }>(() => ({ id: MAIN_SCOPE }))
export const activePageScope = (): string => useActiveScope.getState().id
/** 门面此刻挂在哪个作用域(React 里订阅用)。 */
export const useActivePageScope = (): string => useActiveScope((s) => s.id)
/** 认领过门面、还没回收的作用域,最近的在后 —— 活动面板关掉时按它退回「剩下那半屏」。 */
const claimed: string[] = []
/** 活动面板跟随焦点。切换会把门面订阅整体改挂到新面板(见下面 attachFacade)。 */
export function setActivePageScope(id: string): void {
  const i = claimed.indexOf(id)
  if (i >= 0) claimed.splice(i, 1)
  claimed.push(id)
  if (useActiveScope.getState().id !== id) useActiveScope.setState({ id })
}

// 状态分两类:**文档级**(activePage/manifest/blocks/status/focusRequest…)每个面板各一份 —— 这才是分屏;
// **仓库级**(vault 根、页面/文件/文件夹清单、页面图标)全局只有一份真相,必须在面板间镜像:
// 新面板的 store 生下来是空的,不同步的话它里面的 [[ 补全没有候选、双链全判成未解析(红链)。
// vaultRestoreFailed 也是仓库级:restoreVault 写进当时的活动面板,ensureAmadeusReady 的重试读的是重试那刻的活动面板(11-09 台架实测两者不同)。
const VAULT_KEYS = ['vaultRoot', 'vaultSide', 'vaultSurface', 'onlineVault', 'onlineVaultOpening', 'pages', 'folders', 'files', 'filesPendingFor', 'icons', 'vaultRestoreFailed', 'vaultRestoreError'] as const
type VaultSlice = Pick<PageState, (typeof VAULT_KEYS)[number]>
const vaultSlice = (s: PageState, prev?: PageState): VaultSlice & { vaultLoading?: boolean } => ({
  vaultRoot: s.vaultRoot, vaultSide: s.vaultSide, vaultSurface: s.vaultSurface, onlineVault: s.onlineVault,
  onlineVaultOpening: s.onlineVaultOpening,
  // Only the initial online open owns the loading flag across all panes.
  ...(s.onlineVaultOpening !== prev?.onlineVaultOpening && { vaultLoading: !!s.onlineVaultOpening }),
  pages: s.pages, folders: s.folders, files: s.files, filesPendingFor: s.filesPendingFor, icons: s.icons,
  vaultRestoreFailed: s.vaultRestoreFailed, vaultRestoreError: s.vaultRestoreError,
})

/**
 * 换库(切本地/云端、换根)、改名、移动前:**所有面板**的待存内容先在旧根 / 旧路径落盘。
 * 保存走「相对路径 + 当前根」,只 flush 自己那份的话,隔壁面板揣着的旧库活动页会在根换掉之后才写出去 ——
 * 表现就是「切换本地/云端后,本地库里凭空多出一篇云端的笔记」(用户实报)。分屏之前只有一份 store,
 * 所以这条链是分屏引入的:switchVaultSide 里的单份 flush + 作废,分屏后只护住了当前面板。
 */
/** 挪动 / 改名在途(holdNotePath 按住到交接落定)的次数。 */
let movesInFlight = 0

export async function flushNoteForReplace(path?: string): Promise<void> {
  if (movesInFlight) throw new Error('A note is being moved')
  await Promise.all([path ? flushUnifiedPath(path, true) : flushUnifiedScopes(true), ...[...stores.values()]
    .map((store) => store.getState()).filter((state) => !path || state.activePage === path)
    .map((state) => state.flushSave(true))])
}

/** A direct CAS can spend time on the network. Hold legacy whole-document writers, then merge only
 * typing made during the hold into the acknowledged revision, as when a file is physically moved. */
export async function holdLegacyForReplace(path: string) {
  const open = [...stores.values()].filter(s => s.getState().activePage === path && !!s.getState().manifest)
  if (open.length) movesInFlight++
  const releases: Array<((to: string | null) => Promise<void>) | null> = []
  try {
    for (const s of open) releases.push(await s.getState()._holdForMove(path, 'file'))
  } catch (error) {
    await Promise.allSettled(releases.map(release => release?.(null)))
    if (open.length) movesInFlight--
    throw error
  }
  return {
    dirty: () => open.some(s => s.getState().activePage === path && s.getState().hasPendingSave()),
    release: async (wrote: boolean): Promise<void> => {
      try {
        let failure: unknown
        for (const release of releases) {
          try { await release?.(wrote ? path : null) } catch (error) { failure = error }
        }
        if (failure) throw failure
        if (wrote) {
          for (const s of stores.values()) {
            if (!open.includes(s) && s.getState().activePage === path) void s.getState().reconcileExternal(path)
          }
        }
      } finally { if (open.length) movesInFlight-- }
    },
  }
}

export function isMountedLegacyMirror(root: string | null | void): root is string {
  const state = usePageStore.getState()
  return !!root && state.vaultRoot === root && vaultKindOf(state) === 'legacy-mirror'
}

export async function flushAllScopes(strict = false, opts?: { retainOnlineDb?: boolean }): Promise<void> {
  // 严格冲洗(换库 / 切号屏障)要的是「全落盘」:有笔记正在挪,按住着的字还只在内存里(连按住途中关掉的面板),换了库
  // 交接就不写了 —— 拒绝(同 v4 按住时的严格冲洗,Codex 复核 P1)。
  if (strict && movesInFlight) throw new Error('A note is being moved')
  const props = flushNoteViewProps()
  if (props) await (strict ? props : props.catch(() => {}))
  await Promise.all([
    ...[...stores.values()].map((s) => strict ? s.getState().flushSave(true) : s.getState().flushSave().catch(() => {})),
    // unified(v4)实例的写盘管线不在 scope store 里,经登记处一起落盘(Codex P0:换库竞态)。
    flushUnifiedScopes(strict),
    flushFileStores(strict, opts?.retainOnlineDb),
  ])
}

/** File tree and database note rows can rename a note being edited in another panel. */
export async function renameNoteWithEditors(path: string, newName: string): Promise<string> {
  const root = usePageStore.getState().vaultRoot
  await flushAllScopes(true)
  const release = await holdNotePath(path)
  let to: string | null = null
  try {
    if (usePageStore.getState().vaultRoot !== root) throw new Error(translate('pagestore.rename.vaultChanged'))
    const next = await amadeus.renamePageFile(path, newName)
    if (next !== path) to = next
    return next
  } finally {
    await release(to)
  }
}

/** 多维表(dbStore 500ms)与白板(drawingStore 800ms)的防抖写也不在 scope store 里。动文件之前不冲的话,
 *  计时器照旧烧到**旧路径**:db:write-cas 与白板写都是缺文件即新建 —— 挪走 / 改名留下幽灵文件、删除把
 *  回收站里的文件建回来(2026-09-16)。之后攥着旧路径的条目由两个 store 各自订阅路径广播改指 / 标缺失。 */
async function flushFileStores(strict = false, retainOnlineDb = false): Promise<void> {
  // 动态 import:两个 store 反向静态 import 本模块
  const [{ useDbStore }, { useDrawStore }] = await Promise.all([import('./dbStore'), import('./drawingStore')])
  const settle = (p: Promise<void>): Promise<void> => (strict ? p : p.catch(() => {}))
  const db = useDbStore.getState()
  await Promise.all([settle(retainOnlineDb ? db.flushAll(strict, true) : db.flushAll(strict)), settle(useDrawStore.getState().flushAll(strict))])
}

/** 挪动 / 改名的 IPC 在途时按住开着 path(kind='prefix' 含子树)的编辑器:v4 实例(holdUnifiedPath)与 v3 面板
 *  (scope store 的 _holdForMove)一起 —— 主进程挪完文件旧路径就没了,渲染层要等 IPC 回来才改指,中间的防抖写会把
 *  旧路径写活(v3:savePage 缺文件即建 = 原文件夹复活一篇)/ 进原文件夹的冲突副本(v4)。返回放手函数,to = 挪成了的
 *  新路径(没挪成给 null);必须在 remapScopePaths **之前** await。面板在按住时取好:期间关掉的照样交接。 */
export async function holdNotePath(path: string, kind: 'file' | 'prefix' = 'file'): Promise<(to: string | null) => Promise<void>> {
  movesInFlight++
  const [unified, scoped] = await Promise.all([
    holdUnifiedPath(path, kind),
    Promise.all([...stores.values()].map((s) => s.getState()._holdForMove(path, kind).catch(() => null))),
  ])
  let done = false
  return async (to) => {
    if (done) return // 放手只认一次(调用方出错路径可能再放一次)
    done = true
    try {
      await unified(to)
      for (const r of scoped) if (r) await r(to).catch(() => {}) // 同篇多开逐个放手,后一个并进前一个写下的版本
    } finally {
      movesInFlight--
    }
  }
}

/**
 * 改名/移动后把 old→new 广播给**所有**面板 scope。分屏里别的面板还握着旧 activePage 的话,
 * 它的下一次防抖保存会把旧路径整个写回来 —— 旧文件复活、且内容是移动前的快照(Codex 评审 P1)。
 * kind='file' 精确匹配一页;kind='prefix' 匹配整棵子树(文件夹改名/移动、.fd 级联)。
 * 发起操作的面板自己已 set 过新路径 → 等值判定天然跳过,重复调用无害。
 */
export function remapScopePaths(oldP: string, newP: string, kind: 'file' | 'prefix'): void {
  if (oldP === newP) return
  // 退休与路径广播必须是同一个入口的职责,否则笔记视图等调用者只 remap、漏停旧的 unified 写管线。
  // 带上新路径:实例把还没落盘的字存成新路径的草稿(评审 G2-03 —— 别处改名经 onPathGone 进这里,不许静默丢字)。
  retireUnifiedPath(oldP, kind, newP)
  // 本机视图记忆(模式 / 滚动 / 锁定 / 排版选项,评审 C-21)跟着新路径走:侧栏改名、移动、文件夹改名都经这里。
  // 只由发起的窗口搬:localStorage 各窗共用,转播过来的窗口再搬一遍会拿自己缓存里的旧条目盖掉刚搬好的新条目。
  if (!relayingRemote) {
    const root = usePageStore.getState().vaultRoot
    remapFileViews(root, oldP, newP, kind === 'prefix')
    if (kind === 'file') remapNoteViewMemory(root, oldP, newP)
    else remapNotePageStylePrefix(root, oldP, newP)
  }
  const hit = (a: string): boolean => pathHit(a, oldP, kind)
  const to = (a: string): string => (kind === 'file' ? newP : newP + a.slice(oldP.length))
  for (const s of stores.values()) {
    const st = s.getState()
    // activeNotePath 必须一起改:v4 面板的 activePage 恒 null,只 remap 它等于没 remap ——
    // 改名/移动之后 noteOf 会一直返回**旧路径**(Codex 评审 high)。
    const patch: Partial<PageState> = {}
    if (st.activePage && hit(st.activePage)) patch.activePage = to(st.activePage)
    if (st.activeNotePath && hit(st.activeNotePath)) patch.activeNotePath = to(st.activeNotePath)
    // 在途读取也握着旧路径:迟到的结果若仍能 hydrate,会把已迁移的 activePage/标签再次改回旧名。
    // 取消旧请求,由路径广播让宿主重新分类/装载新路径;不要把旧文件快照当作新路径的读取结果。
    if (st.pendingPage && hit(st.pendingPage)) {
      patch.pendingPage = null
      patch.status = st.manifest ? 'ready' : 'idle'
    }
    if (Object.keys(patch).length) s.setState(patch)
  }
  emitNotePathGone(oldP, kind, newP) // v4 标签自己改指(v3 走效果③,两边写同一个值,幂等)
}

type PathGoneListener = (from: string, kind: 'file' | 'prefix', to: string | null) => void
const pathGoneListeners = new Set<PathGoneListener>()

/** 某路径(或其子树)被**删除**(to=null)或**挪走/改名**(to=新路径)。攥着它的编辑器标签据此改指。
 *
 *  为什么需要这条广播:v3 有一条自愈链 —— deletePage/movePage 会把 store 导航/remap 到新页,
 *  `activePage` 一变,amadeusViews 的效果③ 就把本 leaf 的 notePath 认领过去。**v4 的 activePage
 *  恒 null,效果③ 永不触发**,标签于是一直攥着一个已删/已挪走的路径,显示着一个已退休
 *  (`pipe.retired`,打字静默不落盘)的编辑器。这条广播给 v4 补上同一条自愈链。 */
export function onNotePathGone(f: PathGoneListener): () => void {
  pathGoneListeners.add(f)
  return () => pathGoneListeners.delete(f)
}
function emitNotePathGone(from: string, kind: 'file' | 'prefix', to: string | null): void {
  for (const f of pathGoneListeners) f(from, kind, to)
  // 分离窗 / Mini 卡各是独立的 JS realm,这条广播只在本窗里跑;主进程那边只发不带路径的 structureChange。
  // 经主进程转给其它窗口,那边的标签 / scope / 多维表白板条目才跟得上(见下面的 onPathGone)。
  const root = usePageStore.getState().vaultRoot
  if (!relayingRemote && root) amadeus?.broadcastPathGone?.({ from, kind, to, root })
}

let relayingRemote = false
/** 别的窗口改名 / 挪走 / 删除了文件:盘已经动完,本窗只做内存侧的同一套收尾,不再转回去。
 *  带库根:主进程同一时刻只有一个库根,但本窗可能还攥着上一个库(待重载),对不上就不理。
 *  本窗没绑库根(只挂了 PDF / 图片的分离窗不触发 restoreVault)照样收:它的读写本来就落在主进程当前的库上。 */
amadeus?.onPathGone?.(({ from, kind, to, root }) => {
  const mine = usePageStore.getState().vaultRoot
  if (mine && mine !== root) return
  relayingRemote = true
  try {
    if (to) remapScopePaths(from, to, kind)
    else {
      retireUnifiedPath(from, kind)
      clearScopeNotePaths(from, kind)
      emitNotePathGone(from, kind, null)
    }
  } finally {
    relayingRemote = false
  }
})

/** 树外入口直接删库里的文件(删笔记连带独占附件、整块删除连带文件):逐个移入回收站(缺 trash 的端硬删),
 *  删成功的走树上删除同一套收尾并广播 —— 开着它的图片 / PDF / 多维表标签才会关,多维表白板的待写也才不会
 *  把它建回来(2026-09-17)。单个删不掉不中断其余。 */
export async function trashVaultFiles(paths: string[]): Promise<void> {
  if (!paths.length) return
  await flushFileStores()
  for (const p of paths) {
    // 只删文件:目录不是附件,整棵连带删属误删(主进程 exclusiveAssets 已滤,这里兜别的宿主)(Codex 评审)
    if (usePageStore.getState().folders.includes(p)) continue
    try {
      if (amadeus.trashEntry) await amadeus.trashEntry(p)
      else await amadeus.deletePage(p) // removeEntry:对任意 vault 文件通用(同左栏删文件)
    } catch {
      // 回收站先挪走、再写元数据与重建索引:后半段报错时盘上已经没了 —— 按刷新后的盘面判定(同 deletePage);
      // 刷不出盘面就当没删,旧列表证明不了什么(Codex 评审)
      const store = usePageStore.getState()
      const gone = await store.refreshStructure().then(() => {
        const { pages, files, folders } = usePageStore.getState()
        return !pages.includes(p) && !files.includes(p) && !folders.includes(p)
      }, () => false)
      if (!gone) continue
    }
    retireUnifiedPath(p)
    clearScopeNotePaths(p, 'file')
    emitNotePathGone(p, 'file', null)
  }
}

/** 删除后把各 scope 里指向该路径(或其子树)的 activeNotePath 清掉。
 *  v3 有 activeInside 那条善后分支兜底,v4 的 activePage 恒 null 走不到 —— 不清的话
 *  noteOf 会一直返回一个**已删掉的**路径,图谱/反链/在场/聊天引用全指着它(Codex 评审 high)。 */
export function clearScopeNotePaths(path: string, kind: 'file' | 'prefix'): void {
  for (const s of stores.values()) {
    const a = s.getState().activeNotePath
    if (!a) continue
    if (kind === 'file' ? a === path : a === path || a.startsWith(`${path}/`)) s.setState({ activeNotePath: null })
  }
}

/** restoreVault 的代次(见 restoreVault):换账号 / 换桥时调 invalidateVaultRestore,让在途的那一趟作废。 */
let restoreGen = 0
export function invalidateVaultRestore(): void {
  restoreGen++
  for (const s of stores.values()) s.setState({ vaultRestoreFailed: false, vaultRestoreError: null })
}

/** 有没有哪个面板开着(或正在打开)一篇笔记。 */
function anyScopeHasNote(): boolean {
  for (const s of stores.values()) {
    const st = s.getState()
    if (noteOf(st) || st.pendingPage) return true
  }
  return false
}

/**
 * 换库后:**所有面板**的编辑器状态即刻作废。save() 见 activePage=null 就直接 return,
 * 于是旧库那份内容再没有任何路径能写进新根(挂着的防抖定时器烧掉也只是空转)。
 * 发起切换的那个面板紧接着会 loadPage 新库的目标页,重新填回来。
 */
export function resetAllScopeDocs(): void {
  for (const s of stores.values()) {
    s.setState({ activePage: null, pendingPage: null, manifest: null, blocks: {}, status: 'idle', error: null, activeNotePath: null })
  }
}

/** 此刻的库根(活的):'main' 永不回收,仓库级字段在登记着的面板间恒等。关掉的面板已出登记处,它自己那份不再跟着换库。 */
function liveVaultRoot(): string | null {
  return (stores.get(MAIN_SCOPE) ?? stores.values().next().value)?.getState().vaultRoot ?? null
}

let mirroring = false // 防镜像回弹成无限循环
function mirrorVault(src: PageStoreApi, prev: PageState): void {
  if (mirroring) return
  mirroring = true
  const patch = vaultSlice(src.getState(), prev)
  for (const other of stores.values()) if (other !== src) other.setState(patch)
  mirroring = false
}

// 摘表在途标记(scope → 本次 dispose 的身份):dispose 的 stores.delete 挂在 flushSave().finally
// (至少一个微任务)之后,而 React 对同一 effect 的 cleanup→setup 同步连跑 —— 同名 scope 立即重建
// 会拿回同一个 store,随后旧 finalizer 的 `stores.get(scope)===s` 恰因同实例而通过,把**新主人正在用
// 的 store** 摘成孤儿:逃逸 flushAllScopes/resetAllScopeDocs/外部回灌广播,切库时旧内容可写进新库
// (评审 P0,2026-08-14)。修法 = 重领养即取消:pageStoreFor 命中已有实例就清掉在途摘表标记。
const pendingDispose = new Map<string, object>()

export function pageStoreFor(scope: string, opts?: PageStoreOptions): PageStoreApi {
  let s = stores.get(scope)
  if (s) {
    pendingDispose.delete(scope) // 重领养:取消在途摘表,旧 finalizer 作废
    return s
  }
  s = makePageStore(scope.startsWith('home-vault-') ? { ...opts, existingOnly: true } : opts) // opts 只在首次建店时生效(内存作用域由挂载方先建、再被子树 useScopedPageStore 领用)
  const seed = stores.values().next().value // 任取一个已有的:仓库级字段在它们之间恒等
  if (seed) s.setState(vaultSlice(seed.getState()))
  stores.set(scope, s)
  s.subscribe((n, p) => { if (VAULT_KEYS.some((k) => n[k] !== p[k])) mirrorVault(s!, p) })
  return s
}
/** 这个作用域(面板 leaf)在本窗是否还在(建过店、还没回收)。草稿分槽认领孤槽用:leaf 还开着 = 那一格有主(G1-02 返修)。 */
export function hasPageScope(scope: string): boolean {
  return stores.has(scope)
}
/** 面板关掉时回收(先落盘,别把没写完的改动带走)。'main' 是默认作用域,永不回收。 */
export function disposePageStoreScope(scope: string): void {
  if (scope === MAIN_SCOPE) return
  const s = stores.get(scope)
  if (!s) return
  // 先落盘、落完再摘表。摘早了 pageStoreFor() 会在 flush 还在飞的时候凭空重建一个空 store,
  // 那份空的一旦被写回就是把整篇笔记清掉。(真正的兜底仍是退出前的全局 flush,不在这一层。)
  // 摘表还须核对在途标记:期间有人 pageStoreFor 重领养过,这次摘表整体作废(见 pendingDispose)。
  const token = {}
  pendingDispose.set(scope, token)
  void s.getState().flushSave().finally(() => {
    if (pendingDispose.get(scope) !== token) return // 已被重领养,别摘新主人的店
    pendingDispose.delete(scope)
    if (stores.get(scope) === s) stores.delete(scope)
  })
  // 关掉的正好是活动面板 → 活动指针必须改投,否则下一次 getState() 会**凭空重建一个空 store**:
  // 侧栏/命令面板/状态栏立刻看到「没有活动笔记」,而剩下那半屏明明还开着。
  // 改投上一个认领过、还开着的面板;一个都不剩才回 'main'。以前投的是 stores 里第一个,而 'main'
  // 恒排第一(门面最先建它)→ 总落回 restoreVault 装进 'main' 的启动页,跟主区显示的对不上(09-23)。
  const i = claimed.indexOf(scope)
  if (i >= 0) claimed.splice(i, 1)
  if (activePageScope() === scope) {
    const next = claimed[claimed.length - 1] ?? MAIN_SCOPE
    // 退回 'main' = 没有面板可回了。它装的启动页谁也没在看 → 交出去(先落盘再清),门面显示「无当前笔记」,
    // 别让树高亮 / 插件 getActivePage 拿到一篇旧的。宿主若还有编辑器,会立刻把门面收养走(amadeusViews ②b)。
    if (next === MAIN_SCOPE) {
      const main = pageStoreFor(MAIN_SCOPE)
      const { activePage, pendingPage } = main.getState()
      if (activePage) void main.getState().releasePage(activePage)
      // 启动时 restoreVault 还在往里装(慢速云端):作废这次装载 —— loadPage 按 pendingPage 认领结果
      else if (pendingPage) main.setState({ pendingPage: null })
    }
    setActivePageScope(next)
  }
}
export { disposePageStoreScope as disposePageScope }

/** 编辑器子树用它声明「我属于哪个面板」;不在任何面板里(null)= 跟随活动面板。 */
export const PageScopeCtx = createContext<string | null>(null)

/** 组件当前该读哪份文档状态。 */
export function usePageScope(): string {
  const ctx = useContext(PageScopeCtx)
  const active = useActiveScope((s) => s.id)
  return ctx ?? active
}
/** 编辑器子树里做**写操作**时用它拿自己那份 store —— 别用 usePageStore.getState()。
 *  后者解析到「活动面板」,异步回调(防抖保存 / await 后的斜杠动作)里就可能写到隔壁那篇去。 */
/** 「本 scope 当前这篇」的统一读法:v3 有 activePage,v4 只有 activeNotePath。
 *  所有**只读**面板一律经它取路径,别再各写各的(v4 全面适配,2026-08-20)。 */
export function noteOf(s: Pick<PageState, 'activePage' | 'activeNotePath'>): string | null {
  return s.activePage ?? s.activeNotePath
}

/** 「本 scope 当前这篇是不是 v4/unified」的**判据单源**:activePage 只有 v3 块编辑器会设。
 *  是 → 返回它的路径(正文活在 UnifiedPage 私有 pipe 里,得经 unified/lifecycle 的接缝去问);
 *  不是(v3 / 没打开笔记)→ null。大纲·字数(lib/activeNote)与插件块表面共用它,别再各写各的。 */
export function v4PathOf(s: Pick<PageState, 'activePage' | 'activeNotePath'>): string | null {
  return s.activePage ? null : s.activeNotePath
}

export function useScopedPageStore(): PageStoreApi {
  return pageStoreFor(usePageScope())
}

// 门面订阅:转挂到当前活动面板。切面板时补发一次通知 —— 对订阅者来说「当前文档」确实整体换了。
type Listener = (s: PageState, prev: PageState) => void
const facadeListeners = new Set<Listener>()
let detachFacade: (() => void) | null = null
function attachFacade(prev?: PageStoreApi): void {
  detachFacade?.()
  const cur = pageStoreFor(activePageScope())
  detachFacade = cur.subscribe((s, p) => { for (const l of facadeListeners) l(s, p) })
  if (prev) for (const l of facadeListeners) l(cur.getState(), prev.getState())
}
useActiveScope.subscribe((s, p) => {
  if (s.id !== p.id) attachFacade(pageStoreFor(p.id))
})

/**
 * 门面 hook + 静态访问器。153 处 `usePageStore(sel)` 一行不用改:
 * 在编辑器子树里解析到本面板的 store,子树之外解析到活动面板的。
 */
export const usePageStore = Object.assign(
  function usePageStoreHook<T>(selector: (s: PageState) => T): T {
    return useStore(pageStoreFor(usePageScope()), selector)
  },
  {
    getState: (): PageState => pageStoreFor(activePageScope()).getState(),
    // 显式写 Partial:zustand v5 的 setState 是重载签名,Parameters<> 只会取到最后那条(整份替换),
    // 于是所有「只塞几个字段」的调用点都会被判缺 60 多个属性。
    setState: (partial: Partial<PageState> | ((s: PageState) => Partial<PageState>)): void => {
      pageStoreFor(activePageScope()).setState(partial)
    },
    subscribe: (listener: Listener): (() => void) => {
      facadeListeners.add(listener)
      if (!detachFacade) attachFacade()
      return () => {
        facadeListeners.delete(listener)
        if (!facadeListeners.size) { detachFacade?.(); detachFacade = null }
      }
    },
  },
)

// 外部改文件(agent 直接写盘 / Obsidian / 云端拉回)→ 回灌当前页。**必须模块级订阅**:
// 曾挂在 AmadeusPagesView(左栏笔记树)的 effect 里,左栏切到「会话/文件」档或人在 Agent Desk、
// Coding Space 时该组件根本没挂载 → 没人听 → 编辑器一直显示旧内容(要重开才刷新),
// 且下一次敲键的防抖保存会把陈旧文档写回去、抹掉 agent 的改动。
// drawingStore / dbAggregateStore 早就是模块级订阅,这里是漏网的一条。
// ⚠️ 分屏后必须**广播给每一个面板**,不能只喂活动的那个:另一半屏正显示被改的那篇时,
// 它收不到就一直是旧内容,而它下一次防抖保存会把陈旧文档写回盘 —— 正是上面这段注释里
// 已经翻过一次车的那个失败模式,只不过换成了「按面板」维度。reconcileExternal 自己会判
// 「这条改动是不是我这篇」,喂多了不会误伤。
amadeus?.onExternalChange?.((p) => reconcileLocalWrite(p))

/** 本窗口绕过编辑器直接写了一篇笔记(如小组件摆进看板)后回灌:writeTextFile 的回灌事件只发给别的窗口。 */
export function reconcileLocalWrite(p: string): void {
  for (const s of stores.values()) void s.getState().reconcileExternal(p)
}

/** 笔记改名后的 .fd 跟随改名(pageStore.renamePage 与 noteViewStore.renameNote 共用)。
 *  renameFolder 内部自带 flushSave / activePage 重映射 / refreshStructure / 失败置 error。 */
export async function cascadeFdAfterRename(oldPath: string, newPath: string): Promise<void> {
  const st = usePageStore.getState()
  const oldFd = fdDirOf(oldPath)
  if (!st.folders.includes(oldFd)) return
  const newBase = newPath.split('/').pop()!.replace(/\.md$/i, '')
  await st.renameFolder(oldFd, `${newBase}.fd`)
}
