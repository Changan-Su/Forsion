// 块转成页面之后,别处指向搬走那几块的链接跟着改(规则在 @amadeus-shared/movedAnchors,这里只管读写)。
// 写法照全库替换(noteBatchReplace):先冲洗这篇的待存 → 按住旧编辑器的整篇写 → 读 → 改 → 带基线比对写 →
// 放手并通知同窗开着它的实例回灌。这篇手里还有没落盘的字、被锁定、或期间被改过 → 不写,记进 failed 交给调用方提示。
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { linkNameFrom, restoreMovedAnchors, retargetMovedAnchors, type MovedAnchors } from '@amadeus-shared/movedAnchors'
import { amadeus } from '../api'
import { flushNoteForReplace, holdLegacyForReplace, usePageStore } from '../store/pageStore'
import { announceUnifiedWrite, hasDirtyUnifiedPath, hasUnifiedInstance, unifiedInsertMarkdown } from './lifecycle'
import { appendToNote, endsInsideOpenBlock } from './blockLinks'
import { fromDisk } from './eol'
import { readNoteLocked } from './viewMemory'

export interface LinkRewriteResult {
  rewritten: string[]
  failed: string[]
}

async function rewriteNotes(paths: readonly string[], fn: (raw: string, path: string) => string): Promise<LinkRewriteResult> {
  const out: LinkRewriteResult = { rewritten: [], failed: [] }
  const root = usePageStore.getState().vaultRoot
  for (const p of paths) {
    if (readNoteLocked(root, p)) { out.failed.push(p); continue }
    let held: Awaited<ReturnType<typeof holdLegacyForReplace>> | undefined
    let wrote = false
    try {
      await flushNoteForReplace(p)
      held = await holdLegacyForReplace(p)
      const raw = await amadeus.readTextFile(p)
      if (raw == null) { out.failed.push(p); continue }
      const next = fn(raw, p)
      if (next === raw) continue
      if (held.dirty() || hasDirtyUnifiedPath(p)) { out.failed.push(p); continue }
      const r = await amadeus.writeTextFile(p, next, { base: textFingerprint(raw), strictExisting: true })
      wrote = r?.ok !== false
      ;(wrote ? out.rewritten : out.failed).push(p)
    } catch {
      out.failed.push(p)
    } finally {
      await held?.release(wrote).catch(() => {})
      if (wrote) announceUnifiedWrite(p, {})
    }
  }
  return out
}

/** 正向:按链接索引找引用了 parent 的笔记,把指向搬走锚的链接改指 child。pages = 转换后的页表(含 child)。 */
export async function retargetBacklinks(parent: string, child: string, moved: MovedAnchors, pages: readonly string[]): Promise<LinkRewriteResult> {
  if (!moved.headings.size && !moved.ids.size) return { rewritten: [], failed: [] }
  const refs = await amadeus.backlinks(parent).catch(() => null)
  if (!refs) return { rewritten: [], failed: [] }
  const paths = [...new Set(refs.map((r) => r.path))].filter((p) => p !== parent && p !== child && /\.md$/i.test(p)).sort()
  return rewriteNotes(paths, (raw, p) => retargetMovedAnchors(raw, p, parent, child, pages, moved))
}

/** 反向(撤销转换):只动正向改过的那几篇,指向 child 的链接改回 parent。pages 要在 child 进回收站之前取。 */
export function restoreBacklinks(parent: string, child: string, files: readonly string[], pages: readonly string[], titleAnchor: string): Promise<LinkRewriteResult> {
  return rewriteNotes(files, (raw, p) => restoreMovedAnchors(raw, p, parent, child, pages, titleAnchor))
}

/** 左栏「＋」/ 右键「新建子笔记」之后,父页末尾加一行页面行 `[[子页]]`(方案 more.html 第 3 条)。
 *  只在新建时调(拖进来变成子页面不改父页正文)。父页锁定 → 不加;父页开着 → 走它的编辑器(进它的撤销栈、它自己存);
 *  没开(或那份编辑器不收,比如在阅读模式)→ 冲洗 + 带基线写,冲突 / 结尾落在没收口的代码块里 → 不加、不报错。 */
export async function appendPageRow(parent: string, child: string, pages: readonly string[]): Promise<boolean> {
  if (readNoteLocked(usePageStore.getState().vaultRoot, parent)) return false
  const md = `[[${linkNameFrom(child, pages, parent)}]]`
  if (hasUnifiedInstance(parent) && unifiedInsertMarkdown(parent, md, 'end')) return true
  const r = await rewriteNotes([parent], (raw) => (endsInsideOpenBlock(fromDisk(raw).text) ? raw : appendToNote(raw, md)))
  return r.rewritten.length > 0
}
