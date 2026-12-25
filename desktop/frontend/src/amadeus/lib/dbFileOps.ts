// .db 文件改名的渲染端编排器:树重命名与 DatabaseEmbed title 提交共用。
// 顺序有讲究:flush 在 IPC 前(防 pending 防抖把数据写回旧路径复活文件),
// dropByPath 在 IPC 后(防 stale entry 重挂 timer 再写旧路径)。
import { amadeus } from '../api'
import { flushAllScopes, remapScopePaths, usePageStore } from '../store/pageStore'
import { useDbStore } from '../store/dbStore'
import { useCalendarConfig } from '../store/calendarConfigStore'
import { translate } from '../../i18n'

/** 同目录重命名 .db(含内部 name 同步 + 全库引用重写),返回新 vault 相对路径。失败原样抛(调用方提示)。 */
export async function renameDb(oldPath: string, newBase: string): Promise<string> {
  // 全部落盘再动(同 noteRename.renameNoteFile):主进程要改写全库里指向这张表的引用,读的是盘上的正文。
  // 原先只冲活动面板 + dbStore —— 开着引用页的 v4 统一编辑器(写盘管线不在 scope store 里)和别的 v3 面板
  // 待写的字在改写之后才落盘,CAS 拒写后同一行的冲突按「本地胜」把旧链接写回(12-05)。dbStore / 白板的防抖写也在里面。
  const gen = useDbStore.getState().gen
  await flushAllScopes(true)
  const state = useDbStore.getState()
  if (state.gen !== gen) throw new Error(translate('dbstore.vaultChanged'))
  if (state.renaming.has(oldPath)) throw new Error(translate('dbstore.renamePending'))
  useDbStore.setState({ renaming: new Set([...state.renaming, oldPath]) })
  try {
    return await renameSavedDb(oldPath, newBase, gen)
  } finally {
    if (useDbStore.getState().gen === gen) useDbStore.setState(s => {
      const renaming = new Set(s.renaming)
      renaming.delete(oldPath)
      return { renaming }
    })
  }
}

async function renameSavedDb(oldPath: string, newBase: string, gen: number): Promise<string> {
  // 表的防抖写紧挨着 IPC 再冲一次(同原先「先笔记、后表」的顺序):上面并行冲刷等笔记 I/O 时别处改的单元格,
  // 否则 IPC 回来 dropByPath(oldPath) 会连计时器一起扔掉(Codex 复核)。
  await useDbStore.getState().flushAll(true)
  if (useDbStore.getState().gen !== gen) throw new Error(translate('dbstore.vaultChanged'))
  const { newPath, rewrittenPages } = await amadeus.renameDbFile(oldPath, newBase)
  if (newPath === oldPath || useDbStore.getState().gen !== gen) return newPath
  useDbStore.getState().dropByPath(oldPath)
  await usePageStore.getState().refreshStructure()
  // 主进程重写的 .md 是自写(watcher 静默),activePage 必须显式 reconcile,不能依赖树视图的订阅。
  const active = usePageStore.getState().activePage
  if (active && rewrittenPages.includes(active)) await usePageStore.getState().reconcileExternal(active)
  const vault = usePageStore.getState().vaultRoot
  if (vault) useCalendarConfig.getState().migratePath(vault, oldPath, newPath)
  // 已开的独立 db 标签跟着换路径:走与树上移动/删除同一条路径广播(AmadeusDbView 的 useFollowPathGone)。
  // 原先逐个 navigateLeaf —— 清空全部参数(正在看的视图 view 丢了)还把标签抢到前台,移动端无 api 直接不跟。
  remapScopePaths(oldPath, newPath, 'file')
  return newPath
}
