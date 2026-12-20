import { create } from 'zustand'
import { amadeus } from '@amadeus/api'
import { fdDirOf, isNoteMd } from '@amadeus/lib/fd'
import { flushAllScopes, holdNotePath, remapScopePaths, usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import type { EntryReceipt } from '@amadeus-shared/ipc'
import { foreignVaultOwner, useSharedVault } from './stores/sharedVaultStore'
import { registerMessages, translate as t } from './i18n'

registerMessages({
  'treeClip.copy': { zh: '复制文件', en: 'Copy files' },
  'treeClip.cut': { zh: '剪切', en: 'Cut' },
  'treeClip.duplicate': { zh: '创建副本', en: 'Duplicate' },
  'treeClip.import': { zh: '导入文件…', en: 'Import files…' },
  'treeClip.all': { zh: '全选', en: 'Select all' },
  'treeClip.cancel': { zh: '取消剪切', en: 'Cancel cut' },
  'treeClip.paste': { zh: '粘贴应用内文件（{n}）', en: 'Paste in-app files ({n})' },
  'treeClip.keyPaste': { zh: '将应用内的 {n} 项粘贴到「{dest}」？', en: 'Paste {n} in-app items into “{dest}”?' },
  'treeClip.keyMove': { zh: '将剪切的 {n} 项移动到「{dest}」？', en: 'Move {n} cut items to “{dest}”?' },
  'treeClip.cleanup': { zh: '复制未完成，请检查目标目录中保留的文件', en: 'Copy incomplete. Check the files left in the destination.' },
  'treeClip.same': { zh: '项目已在目标目录', en: 'Already in the destination folder' },
  'treeClip.changed': { zh: '来源已更改，请重新选择', en: 'Source changed. Select it again' },
  'treeClip.recursive': { zh: '不能放入自身或子目录', en: 'Cannot paste inside itself or its descendants' },
  'treeClip.unsupported': { zh: '包含隐藏文件或不支持的类型', en: 'Contains hidden files or unsupported entries' },
  'treeClip.empty': { zh: '没有可粘贴的文件', en: 'No files to paste' },
  'treeClip.local': { zh: '仅支持桌面端同一份本机智库', en: 'Requires the same local desktop vault' },
  'treeClip.select': { zh: '请先选择文件', en: 'Select files first' },
  'treeClip.target': { zh: '请选择目标目录', en: 'Choose a destination folder' },
  'treeClip.conflict': { zh: '存在同名项目。确定保留两份，取消跳过同名项。', en: 'Name conflict. Choose OK to keep both or Cancel to skip conflicts.' },
  'treeClip.failed': { zh: '未完成，请检查来源、目标和权限：{names}', en: 'Incomplete. Check sources, destination and permissions: {names}' },
  'treeClip.warning': { zh: '已写入，请检查子目录及引用：{names}', en: 'Written. Check child folders and references: {names}' },
  'treeClip.db': { zh: '无法安全复制多维表', en: 'Databases cannot be safely duplicated' },
  'treeClip.done': { zh: '已粘贴：{names}', en: 'Pasted: {names}' },
})
type Item = EntryReceipt & { source: string }
type Clip = { root: string; mode: 'cut' | 'copy'; items: Item[] }
export const useNoteClipboard = create<{ clip: Clip | null }>(() => ({ clip: null }))
const ps = usePageStore.getState
const get = () => useNoteClipboard.getState().clip
let busy = false
let generation = 0
export function clearNoteClip() {
  generation++
  if (get()) useNoteClipboard.setState({ clip: null })
}
// A pending cut must expire even while the tree is unmounted.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('forsion:file-clipboard', clearNoteClip)
  document.addEventListener('copy', clearNoteClip, true)
  document.addEventListener('cut', clearNoteClip, true)
}
function reason(error: unknown) {
  const message = String(error)
  if (message.includes('Incomplete copy cleanup')) return t('treeClip.cleanup')
  if (message.includes('Already here')) return t('treeClip.same')
  if (message.includes('Entry changed')) return t('treeClip.changed')
  if (message.includes('Recursive destination')) return t('treeClip.recursive')
  if (message.includes('Database identity')) return t('treeClip.db')
  if (message.includes('Unsupported')) return t('treeClip.unsupported')
  return ''
}
export function canTransfer(root = ps().vaultRoot) {
  return !!root && root === ps().vaultRoot && !!amadeus?.transferEntry && vaultKindOf(ps()) === 'local' && !foreignVaultOwner(useSharedVault.getState())
}
export function topEntries(paths: string[]) {
  const set = new Set(paths)
  const covered = new Set([...set, ...paths.filter(isNoteMd).map(fdDirOf)])
  return [...set].filter(p => !p.split('/').some((_, i, a) => i > 0 && covered.has(a.slice(0, i).join('/'))))
}
async function report(names: string[], key = 'treeClip.failed') {
  if (!names.length) return
  const { useApp } = await import('./stores/appStore')
  useApp.getState().toast(t(key, { names: names.join(', ') }), key !== 'treeClip.done')
}
export async function markNotes(paths: string[], mode: Clip['mode'], duplicate = false, root = ps().vaultRoot, chooseDestination = false) {
  if (!root || !canTransfer(root) || busy || !paths.length) return
  busy = true
  if (!duplicate && !chooseDestination) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('forsion:note-clipboard'))
    clearNoteClip()
  }
  const token = generation
  const items: Item[] = [], failed: string[] = []
  try {
    await flushAllScopes(true)
    for (const source of topEntries(paths)) {
      try {
        if (!canTransfer(root)) throw Error()
        const info = await amadeus.transferEntry!({ source, mode: 'inspect', root })
        items.push({ source, ...info })
      } catch { failed.push(source) }
    }
    if (items.length && canTransfer(root) && token === generation) {
      const clip = { root, mode, items }
      if (chooseDestination) { await report(failed); return clip }
      if (duplicate) await apply(clip, paths[0].slice(0, Math.max(0, paths[0].lastIndexOf('/'))), true)
      else useNoteClipboard.setState({ clip })
    }
    await report(failed)
  } catch { await report(paths) }
  finally { busy = false }
}
export async function pasteNotes(dest: string, clip = get(), direct = false) {
  if (!clip || (!direct && clip !== get()) || !canTransfer(clip.root) || busy) return
  busy = true
  try { await apply(clip, dest, false, direct) }
  catch { await report(clip.items.map(i => i.source)) }
  finally { busy = false }
}
async function apply(clip: Clip, dest: string, duplicate: boolean, direct = false) {
  const { root, mode, items } = clip
  const known = new Set([...ps().folders, ...ps().pages, ...ps().files])
  const skip = !duplicate && items.some(({ source }) => {
    const target = (dest ? dest + '/' : '') + source.split('/').pop()
    return known.has(target) || (isNoteMd(target) && known.has(fdDirOf(target)))
  }) && !window.confirm(t('treeClip.conflict'))
  const failed: string[] = [], done: string[] = [], warnings: string[] = []
  const moved = new Set<Item>()
  for (const item of items) {
    const { source, stamp, folder, children } = item
    const held: Array<{ path: string; kind: 'file' | 'prefix'; release: Awaited<ReturnType<typeof holdNotePath>> }> = []
    let receipt: EntryReceipt | undefined
    try {
      await flushAllScopes(true)
      if (mode === 'cut') {
        const kind = folder ? 'prefix' : 'file'
        held.push({ path: source, kind, release: await holdNotePath(source, kind) })
        if (children) held.push({ path: fdDirOf(source), kind: 'prefix', release: await holdNotePath(fdDirOf(source), 'prefix') })
      }
      if (!canTransfer(root) || (!duplicate && !direct && get() !== clip)) throw Error()
      receipt = await amadeus.transferEntry!({ root, source, stamp, dest, mode, skip })
      if (!receipt.paths.length) throw Error()
      moved.add(item)
      const to = receipt.paths[0][1]
      if (receipt.warning) warnings.push(to)
      else done.push(to)
    } catch (error) {
      const detail = reason(error)
      failed.push(detail ? source + ' (' + detail + ')' : source)
    } finally {
      for (const { path, kind, release } of held) {
        const to = receipt?.paths.find(([old]) => old === path)?.[1] ?? null
        try { await release(to) } catch { warnings.push(path) }
        if (to && ps().vaultRoot === root) {
          try { remapScopePaths(path, to, kind) } catch { warnings.push(path) }
        }
      }
    }
  }
  if (mode === 'cut' && get() === clip) {
    const remaining = items.filter(i => !moved.has(i))
    useNoteClipboard.setState({ clip: remaining.length ? { ...clip, items: remaining } : null })
  }
  if (moved.size && canTransfer(root)) {
    try {
      await ps().refreshStructure()
      if (canTransfer(root)) await ps().syncFdParentsOf([...(mode === 'cut' ? Array.from(moved, i => i.source) : []), ...done])
    } catch { warnings.push(...done.splice(0)) }
  }
  await report(done, 'treeClip.done')
  await report(warnings, 'treeClip.warning')
  await report(failed)
}
