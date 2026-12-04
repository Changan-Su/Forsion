/** 块转成页面之后,别处的 `[[原页#标题]]` / `[[原页#^块]]` 跟着改指新页(纯函数,可测)。
 *
 *  规则:正文里(围栏外)每处 `[[..]]` / `![[..]]`,笔记名按「写这条链接的那篇」就近解析到原页,且锚落在搬走的那几块里 →
 *  改成指新页。成了页名的那个标题(转的是一节 / 以标题打头的多块)→ 去掉锚,直接 `[[新页]]`;其余标题、块 ID 原样带过去。
 *  别名、`!` 嵌入、表格里的 `\|` 原样保留。原页里也有同名标题(搬走的不是唯一那个)的不动 —— 说不清指的是哪一个。
 *  反方向(撤销转换):指向新页的链接改回原页,锚原样;没有锚的回到成了页名的那个标题。
 */
import { mapOutsideFences, resolvePageName } from './links'

/** 锚的归一:与编辑器写标题链接时的 anchorSafe 同一口径,再忽略大小写。 */
export const normAnchor = (s: string): string => s.replace(/[[\]|#^]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

export interface MovedAnchors {
  /** 搬走的标题(normAnchor 后)→ 在新页里保不保留锚:false = 它成了页名。 */
  headings: ReadonlyMap<string, boolean>
  /** 搬走的块 ID → 在新页里保不保留锚:false = 它所在的块成了页名。 */
  ids: ReadonlyMap<string, boolean>
}

const baseNameNoMd = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')

/** 从 srcPath 写一条指向 target 的链接用的名字:裸名能就近解析回它就用裸名,否则带路径。 */
export function linkNameFrom(target: string, pages: readonly string[], srcPath: string): string {
  const bare = baseNameNoMd(target)
  return resolvePageName(bare, pages as string[], srcPath) === target ? bare : target.replace(/\.md$/i, '')
}

/** inner 拆成 笔记名 / 锚(不含 `#`,可空)/ 尾巴(`|别名` 或表格里的 `\|别名`,原样接回)。 */
function splitLink(inner: string): { note: string; anchor: string | null; tail: string } {
  const cut = inner.search(/\\\||\|/)
  const head = cut < 0 ? inner : inner.slice(0, cut)
  const tail = cut < 0 ? '' : inner.slice(cut)
  const hash = head.indexOf('#')
  return hash < 0 ? { note: head, anchor: null, tail } : { note: head.slice(0, hash), anchor: head.slice(hash + 1), tail }
}

const eachLink = (source: string, fn: (bang: string, inner: string) => string | null): string =>
  source.includes('[[')
    ? mapOutsideFences(source, (line) => line.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (m, bang: string, inner: string) => fn(bang, inner) ?? m))
    : source

/** 正向:指向 parent 里被搬走的锚 → 指 child。pages = 转换后的页表(含 child,已排序)。 */
export function retargetMovedAnchors(source: string, srcPath: string, parent: string, child: string, pages: readonly string[], moved: MovedAnchors): string {
  return eachLink(source, (bang, inner) => {
    const { note, anchor, tail } = splitLink(inner)
    if (anchor == null || !note.trim()) return null // 无锚的整页链接不动;[[#x]] 是写链接那篇自己的锚
    if (resolvePageName(note.trim(), pages as string[], srcPath) !== parent) return null
    let keep: boolean | undefined
    if (anchor.startsWith('^')) keep = moved.ids.get(anchor.slice(1).trim())
    else {
      // Obsidian 的嵌套写法 `#一级#二级` 指最后那一级
      const segs = anchor.split('#')
      keep = moved.headings.get(normAnchor(segs[segs.length - 1]))
    }
    if (keep === undefined) return null
    const name = linkNameFrom(child, pages, srcPath)
    return `${bang}[[${name}${keep ? `#${anchor}` : ''}${tail}]]`
  })
}

/** 反向(撤销转换):指向 child 的链接 → 回 parent;没锚的回到 titleAnchor(成了页名的那个标题;空 = 整页)。
 *  pages = 转换后的页表(child 还在表里时解析)。 */
export function restoreMovedAnchors(source: string, srcPath: string, parent: string, child: string, pages: readonly string[], titleAnchor: string): string {
  return eachLink(source, (bang, inner) => {
    const { note, anchor, tail } = splitLink(inner)
    if (!note.trim() || resolvePageName(note.trim(), pages as string[], srcPath) !== child) return null
    const name = linkNameFrom(parent, pages, srcPath)
    const a = anchor ?? titleAnchor
    return `${bang}[[${name}${a ? `#${a}` : ''}${tail}]]`
  })
}
