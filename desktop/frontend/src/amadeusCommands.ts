import { amadeusAvailable } from './features/runtime'
/** Amadeus Space 的命令集:进入 Space 时注册进 engine 命令面板(mod+k),离开时撤销
 *  (engine 命令是全局平面列表,没有 Space 作用域,只能 add/remove 手动圈地)。
 *  mod+n 在 Space 内让位给「新建笔记」:进入时摘下 new-chat、离开时原样放回;
 *  若进入时 new-chat 尚未注册(启动即恢复到 Amadeus),它随后注册也排在本命令集之后,分发仍先命中这里。 */
import { useCommandStore, useSpaceStore, useWorkspace } from '@lcl/engine'
import type { Command } from '@lcl/engine'
import { noteOf, usePageStore } from '@amadeus/store/pageStore'
import { useUiOverlay } from './amadeusOverlayStore'
import { amadeus } from '@amadeus/api'
import { openDailyNote } from './amadeusTemplates'
import { openTutorial } from './amadeusTutorial'
import { openManual } from './amadeusManual'
import { useAmadeusPrefs } from './amadeusPrefs'
import { createBoard, createDashboard } from './amadeusNav'
import { openListSearch } from './amadeusPanels'
import { setWikiFilesEnabled, wikiFilesEnabled } from '@amadeus/lib/wikiFiles'
import { translate } from './i18n'
import { FOLD_COMMANDS } from '@amadeus/unified/foldCommands'
import { canRevealInFileManager } from '@amadeus/lib/hostCaps'
import { LINK_COMMANDS } from '@amadeus/unified/linkCommands'
import { CANVAS_COMMANDS } from '@amadeus/unified/canvasToggleCommand'
import { READING_COMMANDS } from '@amadeus/unified/readingCommands'

// 「当前这篇」一律 noteOf(v4 统一页不设 activePage,只有 activeNotePath;评审 C-10)。
const ps = () => usePageStore.getState()
const ws = () => useWorkspace.getState()
const cs = () => useCommandStore.getState()

/** 导出给单测(C-10:收藏 / 在文件管理器中显示作用于 v4 笔记)。 */
export const CMDS: Command[] = [
  { id: 'amadeus-new-note', title: () => translate('amadeus.new.note'), keywords: 'new note create 新建 笔记', hotkey: 'mod+n', run: () => { if (ps().vaultRoot) void ps().createPage() } },
  { id: 'amadeus-new-drawing', title: () => translate('amadeus.new.drawing'), keywords: 'new drawing whiteboard canvas excalidraw 新建 白板 画板 笔记本 notebook baiban', run: () => { if (ps().vaultRoot) void createBoard('') } },
  { id: 'amadeus-new-notebook', title: () => translate('amadeus.new.notebook'), keywords: 'new notebook handwriting paper pages goodnotes 新建 笔记本 手写 纸张 bijiben', run: () => { if (ps().vaultRoot) void createBoard('', 'notebook') } },
  { id: 'amadeus-new-dashboard', title: () => translate('amadeus.new.dashboard'), keywords: 'new dashboard canvas grid widget 新建 仪表盘 面板 看板 yibiaopan', run: () => { if (ps().vaultRoot) void createDashboard('') } },
  // (「快速切换」amadeus-quick-switcher 已并入全局快速查找 quick-find(bootstrapEngine,mod+p):两条命令同绑 mod+p,
  //  分发取先注册的那条,能新建笔记的这个切换器永远按不出来(评审 G4-11)。新建 / ⌘Enter 新标签都搬进了 quickFind.tsx。)
  { id: 'amadeus-search', title: () => translate('amadeus.cmd.search'), keywords: 'search full text 搜索 全文', hotkey: 'mod+shift+f', run: () => openSearchView() },
  { id: 'amadeus-tutorial', title: () => translate('amadeus.cmd.tutorial'), keywords: 'tutorial guide help onboarding 教程 使用教程 帮助 入门 新手 jiaocheng bangzhu', run: () => void openTutorial() },
  { id: 'amadeus-manual', title: () => translate('amadeus.cmd.manual'), keywords: 'manual handbook reference docs help 手册 使用手册 说明书 参考 帮助 文档 shouce cankao', run: () => void openManual() },
  { id: 'amadeus-daily-note', title: () => translate('amadeus.cmd.dailyNote'), keywords: 'daily note today journal 日记 今天 riji', run: () => void openDailyNote() },
  { id: 'amadeus-toggle-star', title: () => translate('amadeus.cmd.toggleStar'), keywords: 'star favorite bookmark 收藏 星标 shoucang', run: () => { const p = noteOf(ps()); if (p) useAmadeusPrefs.getState().toggleStar(p) } },
  { id: 'amadeus-toggle-source', title: () => translate('amadeus.cmd.toggleSource'), keywords: 'source markdown wysiwyg toggle 源码 可视', run: () => useUiOverlay.getState().toggleEditorMode() },
  { id: 'amadeus-open-vault', title: () => translate('amadeus.cmd.openVault'), keywords: 'vault open folder 打开 仓库 文件夹', run: () => void ps().openVault() },
  { id: 'amadeus-reveal', title: () => translate('amadeus.cmd.reveal'), keywords: 'reveal finder explorer 文件管理器 显示', run: () => { const p = noteOf(ps()); if (p) void amadeus.revealInFileManager(p) } },
  { id: 'amadeus-reindex', title: () => translate('amadeus.cmd.reindex'), keywords: 'reindex search index 索引 重建', run: () => void amadeus.reindex() },
  {
    id: 'amadeus-toggle-wiki-files',
    title: () => translate('amadeus.cmd.toggleWikiFiles'),
    keywords: 'wikilink attachment database toggle 双链 附件 数据库 补全 切换 fujian shujuku',
    run: () => {
      const next = !wikiFilesEnabled()
      setWikiFilesEnabled(next) // 先就地生效,再落盘(设置页读的是 config)
      void window.tangu?.setConfig?.({ notesWikiIncludeFiles: next })
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate(next ? 'amadeus.cmd.wikiFilesOn' : 'amadeus.cmd.wikiFilesOff') } }))
    },
  },
  // 标题 / 列表折叠:切换(mod+alt+enter)/ 全部折叠 / 全部展开(B-13;动作懒取,本模块不连 Milkdown)。
  ...FOLD_COMMANDS,
  // 打开光标处链接(alt+enter)/ 在新标签页打开(alt+shift+enter)(L-20;动作懒取,本模块不连 Milkdown)。
  ...LINK_COMMANDS,
  // 文档 / 画布切换(V-20;落点 = 最近用过的那一篇,见 canvasToggleCommand)。
  ...CANVAS_COMMANDS,
  ...READING_COMMANDS,
]

/** 打开(或聚焦)左栏全文搜索。旧引擎只激活已存在面板,后半段保留为跨版本兜底。
 *  手机的列表层只画笔记列表(Space 的 soleList):左栏那个检索视图不在屏上,改在列表里就地打开(openListSearch)。 */
export function openSearchView(): void {
  if (!amadeusAvailable()) return
  if (openListSearch()) return
  ws().showSideView('left', 'amadeus-search')
  const st = useWorkspace.getState()
  const api = (st as unknown as { api?: { panels: Array<{ params?: Record<string, unknown> }> } }).api
  if (st.leftVisible && !api?.panels.some((p) => p.params?.__type === 'amadeus-search')) {
    ws().openView('amadeus-search', {}, 'left')
  }
}

let stashedNewChat: Command | undefined

function enter(): void {
  const st = cs()
  stashedNewChat = st.commands.find((c) => c.id === 'new-chat')
  if (stashedNewChat) st.removeCommand('new-chat')
  // 宿主做不了的不注册(G2-13:没有文件管理器的宿主上「在文件管理器中显示」是死键)。进 Space 时现判 —— 模块加载那一刻
  // 桥未必已就位。leave 照旧按全表摘,摘一条没注册过的命令是 no-op。
  for (const c of CMDS) if (c.id !== 'amadeus-reveal' || canRevealInFileManager()) st.addCommand(c)
}

function leave(): void {
  const st = cs()
  for (const c of CMDS) st.removeCommand(c.id)
  if (stashedNewChat) { st.addCommand(stashedNewChat); stashedNewChat = undefined }
}

let installed = false
/** 由 registerSpaces() 在 window.amadeus && dev-gate 内调用一次。 */
export function installAmadeusCommands(): void {
  if (!amadeusAvailable()) return
  if (installed) return
  installed = true
  const apply = (id: string | null | undefined): void => { if (id === 'amadeus') enter(); else leave() }
  // 初始应用推迟一拍:registerSpaces 在 installEngine 里先于内置命令注册,
  // 启动即在 Amadeus 时同步 enter() 会摘不到 new-chat(其后注册 → 面板里「新对话」与「新建笔记」并存)。
  setTimeout(() => apply(useSpaceStore.getState().activeSpaceId), 0)
  useSpaceStore.subscribe((s, p) => { if (s.activeSpaceId !== p.activeSpaceId) apply(s.activeSpaceId) })
}
