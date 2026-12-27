/** 笔记改名/移动后的引用重写(纯函数,主进程 propagateRenames 用,可测;与 db/rewriteDbRefs 同一先例)。
 *
 *  规则:对每处 `[[..]]` / `![[..]]`,取其笔记名部分,用 resolveSnapshotPage 在「操作前」的页面表上
 *  解析 —— 解析到的目标经 pairs 映射后,若「操作后」的解析结果已不等于它,就把笔记名改写成
 *  仍指向原目标的最小形态(裸名优先;裸名歧义或原文本就是路径限定 → 全路径)。
 *  这一条同时覆盖:改名(旧名解析不到了)、移动(路径限定断了)、以及**遮蔽**(移进来的同名
 *  文件靠「同文件夹优先」抢走了别人的裸名链接 —— 此时被抢的链接补路径限定)。
 *
 *  文件引用另由文件快照解析。Markdown 笔记链接按其在编辑器中的目标解析。
 */
import { rewriteMarkdownNoteLinks } from './markdownNoteRenames'
import { mapOutsideFences, outsideCodeSpans } from './links'
import { resolveSnapshotPage } from './pageLookup'
import type { fileRenameTargets, markdownAttachmentTarget } from './fileRenameTargets'
import { isDrawingPath } from './excalidraw/format'
import { isMediaPath, isPdfLinkInner } from './pdfLink'

export interface NoteRenamePlan {
  /** 旧页面路径 → 新页面路径(vault 相对、POSIX 分隔、含 .md)。文件夹操作 = 树下每页一对。 */
  fileTarget?: ReturnType<typeof fileRenameTargets>
  attachmentTarget?: ReturnType<typeof markdownAttachmentTarget>
  pairs: ReadonlyMap<string, string>
  /** 操作前的全量页面表。前后两份表按数组身份缓存索引，同名候选按表内顺序匹配，排序后不可原地修改。 */
  pagesBefore: readonly string[]
  /** 操作后的全量页面表,已排序。 */
  pagesAfter: readonly string[]
}

/** inner 拆成笔记名 + 尾巴:笔记名止于第一个 `#`、`|` 或表格里的 `\|`(与 linkTarget 的语义一致,L-09);
 *  尾巴原样接回 —— 表格里的 `\|别名` 改名后仍是 `\|别名`,不许把单元格拆开。 */
const splitInner = (inner: string): { note: string; suffix: string } => {
  const cut = inner.search(/\\\||[#|]/)
  return cut < 0 ? { note: inner, suffix: '' } : { note: inner.slice(0, cut), suffix: inner.slice(cut) }
}

const baseNameNoMd = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')

export function rewriteNoteRefs(source: string, srcBefore: string, srcAfter: string, plan: NoteRenamePlan, filesOnly = false): string {
  if (!filesOnly || plan.attachmentTarget) source = rewriteMarkdownNoteLinks(source, srcBefore, srcAfter, plan, filesOnly)
  if (!source.includes('[[')) return source
  const before = plan.pagesBefore
  const after = plan.pagesAfter
  // 围栏按 CommonMark 配对(同字符、闭栏 ≥ 开栏且不带信息串、容列表/引用前缀、只认有收尾的),
  // 与存盘还原 / 搜索解码同一套(links.mapOutsideFences)。旧的就地判断不认列表前缀、把 ```js 当闭栏 ——
  // 列表里的代码块之后整篇改名都不跟(09-18)。「```` 里的 ``` 不当闭栏」那条(Codex 评审 P1)照旧成立。
  const rewrite = (line: string) =>
    line.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (m, bang: string, inner: string) => {
      const { note, suffix } = splitInner(inner)
      const name = note.trim()
      if (!name) return m // [[#锚]] / ![[#块]]:本页内引用,无笔记名
      // PDF, media and whiteboard links resolve as files before looking at similarly named notes.
      const fileFirst = plan.fileTarget && (isPdfLinkInner(name) || isMediaPath(name) || isDrawingPath(name))
      const was = fileFirst ? null : resolveSnapshotPage(name, before, srcBefore)
      if (!was) {
        const target = plan.fileTarget?.(name, srcBefore, srcAfter, bang === '!', candidate => !fileFirst && !!resolveSnapshotPage(candidate, after, srcAfter))
        return target ? `${bang}[[${target}${suffix}]]` : m
      }
      if (filesOnly) return m
      const want = plan.pairs.get(was) ?? was
      if (resolveSnapshotPage(name, after, srcAfter) === want) return m // 现名仍准确(如裸名跨移动自愈)
      const bare = baseNameNoMd(want)
      const keepPath = /[\\/]/.test(name) // 原文是路径限定 → 保持路径限定,不替用户降级成裸名
      const target =
        !keepPath && resolveSnapshotPage(bare, after, srcAfter) === want ? bare : want.replace(/\.md$/i, '')
      return `${bang}[[${target}${suffix}]]`
    })
  return mapOutsideFences(source, line => line.includes('`') ? outsideCodeSpans(line, rewrite) : rewrite(line))
}
