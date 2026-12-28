// 文件树行内改名与双链右键「重命名」共用的分派(12-04 起两处入口;此前只在树上,双链菜单的文件头注释特意说过
// 「各类型各有各的流程,别在这儿另写一套」—— 所以抽到这里两边共用,而不是菜单里再抄一份)。
//   · 插件复合后缀文件(`X.canvas.md`):输入框给主名,提交时把复合段补回(主进程改名 IPC 只认 .md,见 normalizePluginRename);
//     非 .md 的插件后缀走不了这条 IPC → 不给改名;
//   · 笔记(含仪表盘 / 白板这些 .md 文件,口径同树上):renameNoteFile —— 物理移动 + 全库引用重写 + 开着的面板跟过去;
//   · 多维表 .db:renameDb(文件 + 内部 name + 全库引用一起动);
//   · 附件保留文件后缀，移动原文件并按移动前的目标更新引用。
import { attachmentRenamePath } from '@amadeus-shared/attachmentRenamePath'
import { amadeus } from '../api'
import { findFileType, usePluginStore } from '../plugins/pluginStore'
import { normalizePluginRename } from '../plugins/pluginExt'
import { flushAllScopes, remapScopePaths, usePageStore } from '../store/pageStore'
import { registerMessages, translate } from '../../i18n'
import { renameDb } from './dbFileOps'
import { renameNoteFile } from './noteRename'

registerMessages({
  'entryRename.failed': { zh: '重命名失败：{e}', en: 'Rename failed: {e}' },
  'entryRename.invalidAttachmentName': { zh: '请输入可用于双链的文件名', en: 'Enter a filename that can be used in a wikilink' },
  'entryRename.partial': {
    zh: '文件已重命名为「{name}」，部分引用更新失败。{error}',
    en: 'The file was renamed to “{name}”. Some references could not be updated. {error}',
  },
})

const leaf = (p: string): string => p.split(/[\\/]/).pop() ?? p
const isNotePath = (p: string): boolean => /\.md$/i.test(p)
const isDbPath = (p: string): boolean => /\.db$/i.test(p)

function compoundExtension(path: string): string | undefined {
  const ext = /\.(?:dashboard|excalidraw|notebook)\.md$/i.exec(path)?.[0]
  return ext ?? findFileType(usePluginStore.getState().fileTypes, path)?.extensions.find(e => path.toLowerCase().endsWith(e.toLowerCase()))
}

/** 改名框里给的初始名字;null = 这份文件没有改名流程(入口不给这一项)。 */
export function renameDraft(path: string): string | null {
  const ext = compoundExtension(path)
  if (isNotePath(path)) return leaf(path).slice(0, -(ext?.length ?? 3))
  if (isDbPath(path)) return leaf(path).replace(/\.db$/i, '')
  const suffix = ext ?? /\.[\w-]+$/.exec(leaf(path))?.[0]
  return amadeus?.renameAttachmentFile && suffix && suffix.length < leaf(path).length
    ? leaf(path).slice(0, -suffix.length)
    : null
}

/** 按类型改名;名字没变 / 空 = 什么都不做。失败弹提示(调用方不必再接),无论成败都刷新目录。
 *  返回改名后的路径(没改 / 失败 = 原路径)。 */
export async function renameVaultEntry(path: string, rawName: string): Promise<string> {
  const name = rawName.trim()
  const draft = renameDraft(path)
  if (!name || draft == null || name === draft) return path
  let out = path
  try {
    const ext = compoundExtension(path)
    if (isDbPath(path)) {
      if (name.replace(/\.db$/i, '') !== draft) out = await renameDb(path, name)
    } else if (isNotePath(path) && ext) {
      const withStem = normalizePluginRename(name, ext)
      if (withStem !== draft + ext.replace(/\.md$/i, '')) out = await renameNoteFile(path, withStem)
    } else if (isNotePath(path)) {
      out = await renameNoteFile(path, name)
    } else if (amadeus.renameAttachmentFile) {
      const candidate = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name
      if (!attachmentRenamePath(path, candidate)) throw new Error(translate('entryRename.invalidAttachmentName'))
      const root = usePageStore.getState().vaultRoot
      await flushAllScopes(true)
      if (usePageStore.getState().vaultRoot !== root) throw new Error(translate('pagestore.rename.vaultChanged'))
      const result = await amadeus.renameAttachmentFile(path, candidate)
      out = result.newPath
      if (usePageStore.getState().vaultRoot === root) remapScopePaths(path, out, 'file')
      if (result.rewriteError) window.alert(translate('entryRename.partial', { name: leaf(out), error: result.rewriteError }))
    }
  } catch (e) {
    window.alert(translate('entryRename.failed', { e: e instanceof Error ? e.message : String(e) }))
  }
  await usePageStore.getState().refreshStructure().catch(() => {})
  return out
}
