// 双链右键「复制为双链」要放进剪贴板的那段 `[[…]]`(12-04)。按目标文件重新生成,不照抄这条链接原来的写法:原写法可能带别名,
// 也可能是「相对来源笔记才解析得到」的短名(同名笔记就近命中),贴到库里别的地方会指向另一篇。
//   · 笔记:唯一即最短(同反链「链接」按钮的 mentionInner):名字全库唯一 → `[[名]]`;重名 → `[[目录/名|名]]`(根目录那篇 `[[/名|名]]`);
//   · 文件:文件名(不分大小写)全库唯一 → `[[文件名]]`;重名 → `[[库内路径|文件名]]`;白板照惯例省掉 `.md`(`[[X.excalidraw]]`);
//   · 生成后**反查一次**:候选写法按从短到长试,取第一个解析回同一个文件的 —— 短名会撞到别的类型(笔记 `Report.pdf.md` 的短名
//     `Report.pdf` 会被当成 PDF;`budget.db` 会命中笔记 `budget.db.md`),撞了就退到带路径 / 带 `.md` 的写法(Codex 评审);
//   · `#标题` / `#^块` 子路径保留(插在别名前);文件的锚点(`#page=12`、`#t=95`)从原链接里照搬;右键的是嵌入 → 保留 `!`;
//   · 还没建的笔记:就用原来那个名字。
// 天花板:根目录的文件与别的文件夹里的同名文件,文件解析不认前导 `/`,没有一种写法能从任何笔记都精确指到根目录那份 —— 退到裸名。
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { mentionInner } from './amadeusBacklinks'
import { resolveWikiTarget, type WikiTarget } from '@amadeus/lib/wikiTarget'

const leaf = (p: string): string => p.replace(/\\/g, '/').split('/').pop() ?? p

/** 原链接里目标那段的 `#…`(别名之前);没有 → ''。 */
function anchorOf(original?: string): string {
  const target = (original ?? '').split('|')[0]
  const i = target.indexOf('#')
  return i < 0 ? '' : target.slice(i + 1)
}

export function wikilinkText(target: WikiTarget, pages: string[], files: string[], embed = false, original?: string): string | null {
  // 候选 = [目标段, 显示名?];按顺序取第一个反查回 target 的,一个都不中就用第一个
  let cands: Array<[string, string?]>
  let anchor = ''
  if (target.kind === 'note') {
    const path = target.path.replace(/\\/g, '/')
    const title = leaf(path).replace(/\.md$/i, '')
    const short = mentionInner(path, pages, title)
    const bar = short.indexOf('|')
    const head = bar < 0 ? short : short.slice(0, bar)
    // 根目录那篇有同名的:mentionInner 给 `名|名`,裸名会就近解析到别处那篇 —— 带 `/` 钉到库根(带 `/` 的名字按整条路径比)
    const rooted = bar >= 0 && !head.includes('/') ? `/${head}` : head
    cands = [[rooted, bar < 0 ? undefined : title], [`/${path.replace(/\.md$/i, '')}`, title], [`/${path}`, title]]
    anchor = target.subpath ?? ''
  } else if (target.kind === 'file') {
    const path = target.path.replace(/\\/g, '/')
    const strip = (s: string): string => (isDrawingPath(s) ? s.replace(/\.md$/i, '') : s)
    const name = leaf(path)
    const unique = files.filter((f) => leaf(f).toLowerCase() === name.toLowerCase()).length <= 1
    cands = unique ? [[strip(name)], [strip(path), strip(name)], [path, strip(name)]] : [[strip(path), strip(name)], [path, strip(name)]]
    anchor = anchorOf(original)
  } else if (target.kind === 'missing') {
    return `${embed ? '!' : ''}[[${target.name}]]`
  } else return null
  const same = (t: WikiTarget): boolean => t.kind === target.kind && 'path' in t && t.path === target.path
  const [head, alias] = cands.find(([h]) => same(resolveWikiTarget(h, pages, files))) ?? cands[0]
  return `${embed ? '!' : ''}[[${head}${anchor ? `#${anchor}` : ''}${alias && alias !== head ? `|${alias}` : ''}]]`
}
