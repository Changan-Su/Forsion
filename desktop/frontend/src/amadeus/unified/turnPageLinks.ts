// 块转成页面之后,别处指向搬走那几块的链接跟着改(规则在 @amadeus-shared/movedAnchors,这里只管读写)。
// 写法照全库替换(noteBatchReplace):先冲洗这篇的待存 → 按住旧编辑器的整篇写 → 读 → 改 → 带基线比对写 →
// 放手并通知同窗开着它的实例回灌。这篇手里还有没落盘的字、被锁定、或期间被改过 → 不写,记进 failed 交给调用方提示。
// 一串写到一半换了库:后面的一篇都不碰(同一相对路径在新库里是另一篇笔记);能声明库根的宿主,写盘时再由主进程核一次。
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { linkNameFrom, restoreReplacedTokens, retargetMovedAnchors, type MovedAnchors } from '@amadeus-shared/movedAnchors'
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

/** 正向改过的一篇:撤销时按 pairs(原样, 新样)逐处换回。 */
export interface RetargetedNote {
  path: string
  pairs: Array<[string, string]>
}

/** fn 回 null = 这篇不用改。 */
async function rewriteNotes(paths: readonly string[], fn: (raw: string, path: string) => string | null, root = usePageStore.getState().vaultRoot): Promise<LinkRewriteResult> {
  const out: LinkRewriteResult = { rewritten: [], failed: [] }
  for (const p of paths) {
    if (usePageStore.getState().vaultRoot !== root || readNoteLocked(root, p)) { out.failed.push(p); continue }
    let held: Awaited<ReturnType<typeof holdLegacyForReplace>> | undefined
    let wrote = false
    try {
      await flushNoteForReplace(p)
      held = await holdLegacyForReplace(p)
      if (usePageStore.getState().vaultRoot !== root) { out.failed.push(p); continue }
      const raw = await amadeus.readTextFile(p)
      if (raw == null) { out.failed.push(p); continue }
      const next = fn(raw, p)
      if (next == null || next === raw) continue
      if (held.dirty() || hasDirtyUnifiedPath(p) || usePageStore.getState().vaultRoot !== root) { out.failed.push(p); continue }
      const r = await amadeus.writeTextFile(p, next, {
        base: textFingerprint(raw), strictExisting: true, ...(root && amadeus.scopedTextWrites ? { expectedRoot: root } : {}),
      })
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

/** 正向:按链接索引找引用了 parent 的笔记,把指向搬走锚的链接改指 child。pages = 转换后的页表(含 child)。
 *  root = 转换发起时的库根(期间换了库就一篇都不写)。 */
export async function retargetBacklinks(parent: string, child: string, moved: MovedAnchors, pages: readonly string[], root: string | null): Promise<{ notes: RetargetedNote[]; failed: string[] }> {
  if (!moved.headings.size && !moved.ids.size) return { notes: [], failed: [] }
  const refs = await amadeus.backlinks(parent).catch(() => null)
  if (!refs) return { notes: [], failed: [] }
  const paths = [...new Set(refs.map((r) => r.path))].filter((p) => p !== parent && p !== child && /\.md$/i.test(p)).sort()
  const pairsOf = new Map<string, Array<[string, string]>>()
  const r = await rewriteNotes(paths, (raw, p) => {
    const pairs: Array<[string, string]> = []
    const next = retargetMovedAnchors(raw, p, parent, child, pages, moved, (a, b) => pairs.push([a, b]))
    pairsOf.set(p, pairs) // 期间被重读重算时以最后一次为准
    return next
  }, root)
  return { notes: r.rewritten.map((path) => ({ path, pairs: pairsOf.get(path) ?? [] })), failed: r.failed }
}

/** 反向(撤销转换):只动正向改过的那几篇、只换回正向记下的那几处。某篇有记下的那处找不到了也算没改回(failed)。 */
export async function restoreBacklinks(notes: readonly RetargetedNote[], root: string | null): Promise<LinkRewriteResult> {
  const pairsOf = new Map(notes.map((n) => [n.path, n.pairs] as const))
  const missed = new Set<string>()
  const r = await rewriteNotes(notes.map((n) => n.path), (raw, p) => {
    const { text, missed: m } = restoreReplacedTokens(raw, pairsOf.get(p) ?? [])
    if (m) missed.add(p)
    return text
  }, root)
  const failed = [...new Set([...r.failed, ...[...missed].filter((p) => !r.failed.includes(p))])]
  return { rewritten: r.rewritten, failed }
}

/** 左栏「＋」/ 右键「新建子笔记」之后,父页末尾加一行页面行 `[[子页]]`(方案 more.html 第 3 条)。
 *  只在新建时调(拖进来变成子页面不改父页正文)。父页锁定 → 不加;父页开着 → 走它的编辑器(进它的撤销栈、它自己存);
 *  没开(或那份编辑器不收,比如在阅读模式)→ 冲洗 + 带基线写,冲突 / 结尾落在没收口的代码块里 → 不加、不报错。 */
export async function appendPageRow(parent: string, child: string, pages: readonly string[]): Promise<boolean> {
  if (readNoteLocked(usePageStore.getState().vaultRoot, parent)) return false
  const md = `[[${linkNameFrom(child, pages, parent)}]]`
  if (hasUnifiedInstance(parent) && unifiedInsertMarkdown(parent, md, 'end')) return true
  const r = await rewriteNotes([parent], (raw) => (endsInsideOpenBlock(fromDisk(raw).text) ? null : appendToNote(raw, md)))
  return r.rewritten.length > 0
}
