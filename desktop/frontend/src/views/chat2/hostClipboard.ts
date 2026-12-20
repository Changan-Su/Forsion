import { accountStorageId } from '../../services/engine/targets'
import { registerMessages, translate } from '../../i18n'

registerMessages({
  'hostClip.copy': { zh: '复制文件', en: 'Copy files' },
  'hostClip.cut': { zh: '剪切', en: 'Cut' },
  'hostClip.cancel': { zh: '取消剪切', en: 'Cancel cut' },
  'hostClip.paste': { zh: '粘贴到此处', en: 'Paste here' },
  'hostClip.empty': { zh: '没有可粘贴的本机文件', en: 'No local files to paste' },
  'hostClip.failed': { zh: '未完成，请检查文件是否变化或位于智库中：{names}', en: 'Incomplete. Check for changed files or vault entries: {names}' },
  'hostClip.warning': { zh: '请检查目标，副本可能不完整或原件仍保留：{names}', en: 'Check destination for incomplete copies or retained originals: {names}' },
  'hostClip.done': { zh: '已粘贴：{names}', en: 'Pasted: {names}' },
})

type Source = { path: string; stamp: string; folder: boolean }
type Clip = { mode: 'copy' | 'cut'; items: Source[]; account: string | null }
let clip: Clip | null = null
let busy = false
let generation = 0
export function forgetHostClip() { generation++; clip = null }
// The clipboard outlives individual file panels.
if (typeof document !== 'undefined') {
  document.addEventListener('copy', forgetHostClip, true)
  document.addEventListener('cut', forgetHostClip, true)
  window.addEventListener('forsion:note-clipboard', forgetHostClip)
}
export const hostClip = () => clip?.account === accountStorageId() ? clip : null

type Feedback = (message: string, error?: boolean) => void
export async function markHostFiles(paths: string[], mode: Clip['mode'], toast: Feedback) {
  if (busy || !window.tangu?.inspectHostEntry) return
  window.dispatchEvent(new Event('forsion:file-clipboard'))
  forgetHostClip()
  const ticket = generation
  const account = accountStorageId()
  const items: Source[] = [], failed: string[] = []
  const selection = Array.from(new Set(paths))
  for (const path of selection) {
    if (selection.some(parent => path.startsWith(parent + '/') || path.startsWith(parent + '\\'))) continue
    try { items.push(await window.tangu.inspectHostEntry(path)) } catch { failed.push(path) }
  }
  if (ticket === generation && items.length) clip = { account, mode, items }
  if (failed.length) toast(translate('hostClip.failed', { names: failed.join(', ') }), true)
}

export async function pasteHostFiles(snapshot: Clip | null, path: string, toast: Feedback, refresh: (path: string) => void) {
  if (!snapshot || hostClip() !== snapshot || busy || !window.tangu?.inspectHostEntry || !window.tangu.pasteHostEntry) return
  busy = true
  const failed: string[] = [], done: string[] = [], warnings: string[] = []
  const consumed = new Set<Source>()
  try {
    const dest = await window.tangu.inspectHostEntry(path, true)
    for (const source of snapshot.items) {
      if (hostClip() !== snapshot) break
      try {
        const result = await window.tangu.pasteHostEntry({ source, dest, mode: snapshot.mode })
        if (result.warning) warnings.push(result.target)
        else done.push(result.target)
        if (snapshot.mode === 'cut' || result.warning) consumed.add(source)
        refresh(source.path)
      } catch { failed.push(source.path) }
    }
  } catch { failed.push(path) }
  finally {
    busy = false
    if (clip === snapshot && consumed.size) {
      const items = snapshot.items.filter(item => !consumed.has(item))
      clip = items.length ? { ...snapshot, items } : null
    }
  }
  if (done.length) toast(translate('hostClip.done', { names: done.join(', ') }))
  if (warnings.length) toast(translate('hostClip.warning', { names: warnings.join(', ') }), true)
  if (failed.length) toast(translate('hostClip.failed', { names: failed.join(', ') }), true)
}
