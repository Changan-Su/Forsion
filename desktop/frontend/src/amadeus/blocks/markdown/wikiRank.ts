// `[[ ]]` 候选排序。抽成纯函数只为一件事:让「附件/数据库到底露不露面」可被单测钉住。
//
// 病(用户实报「双链没有包括附件和数据库」):候选池本来就含文件,但 fuzzyScore 对**空查询**恒返回 1
// —— 刚打完 `[[` 还没输字时页面与文件同分,稳定排序把页面全排在前面,slice(0, 8) 一刀切完,
// 于是笔记数 ≥8 的 vault 里附件/数据库**永远**不出现。看起来就是「这功能没做」。
// 药:先按分排,再给文件留固定名额(有文件候选时至少露 FILE_SLOTS 条),名额从队尾挤。

import { rankNames, type PinyinReadings } from '../../lib/nameSearch'

export interface Cand {
  /** vault 相对路径。 */
  path: string
  /** 展示名:页面剥 .md,文件保留扩展名。 */
  base: string
  /** 文件候选(附件/.db/画板…);页面为 false。 */
  file: boolean
  /** 别名候选(fm `aliases:`,L-13):base = 别名,path = 它所属的笔记;选中插 `[[笔记|别名]]`。 */
  alias?: string
  /** 还没建的笔记(全库别处写过 `[[这个名字]]`,库里却没有这篇;Obsidian 同款):path = base = 链接里写的名字,选中原样插 `[[名字]]`。 */
  ghost?: boolean
}

export const WIKI_LIMIT = 8
/** 文件候选的保底名额。ponytail: 定值够用;要按「文件占比」动态分配再说。 */
export const FILE_SLOTS = 2

/** 按 query 排序候选并截断;文件候选保底 FILE_SLOTS 条(不足则有多少给多少)。 */
export function pickWikiResults(cands: Cand[], query: string, limit = WIKI_LIMIT, lookup?: PinyinReadings): Cand[] {
  // 空查询不列别名 / 还没建的笔记:每篇笔记会平白多出几行,冲掉最近优先的顺序。
  const q = query.trim().toLowerCase()
  if (!q) {
    // Empty scores are all equal. Keep recency order and the same file reservation
    // without allocating a score and sorting it for every entry in a large vault.
    return reserveFiles(cands.filter(c => !c.alias && !c.ghost), limit)
  }
  const rank = (list: Cand[]): Cand[] => rankNames(list, query, (c) => c.base, (c) => (c.alias || c.ghost) ? undefined : c.path, lookup)
  // 还没建的笔记排在真笔记后面:回车默认选第一行,`fors` 不该默认链到一篇不存在的 Forsion 而放过真有的 Forsaken。
  // 唯一例外是整名一字不差(不分大小写)—— 那就是用户要的那一个,放最前;但真有同名的(别名 / 文件)时让给真的:
  // `Atlas` 是 Project 的别名、别处又有一条断掉的 [[Atlas]],回车该插 [[Project|Atlas]] 而不是断链(Codex 评审)。
  const ghosts = rank(cands.filter((c) => c.ghost))
  const realExact = cands.some((c) => !c.ghost && c.base.toLowerCase() === q)
  const exactGhosts = realExact ? [] : ghosts.filter((c) => c.base.toLowerCase() === q)
  const ranked = [...exactGhosts, ...rank(cands.filter((c) => !c.ghost)), ...ghosts.filter((c) => !exactGhosts.includes(c))]
  return reserveFiles(ranked, limit)
}

function reserveFiles(ranked: Cand[], limit: number): Cand[] {
  const head = ranked.slice(0, limit)
  const spare: Cand[] = []
  for (const c of ranked) {
    if (c.file && !head.includes(c)) spare.push(c)
    if (spare.length === FILE_SLOTS) break
  }
  return spare.length ? [...head.slice(0, limit - spare.length), ...spare] : head
}
