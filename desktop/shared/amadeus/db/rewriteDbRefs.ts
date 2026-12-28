/** .db 改名时的引用重写(纯函数,桌面主进程 / 移动端 renameDbFile 共用,可测;结构照 rewriteNoteRefs)。
 *
 *  规则:对每处 `[[x.db]]` / `![[x.db]]`,按**现行解析**在「改名前」的快照上求它指向哪份 —— 指向旧文件的,
 *  改名后应指向新文件;指向别处的,改名后应仍指向那份。改名后的解析已经对了就不动;不对才改写成仍指得到它的
 *  最小形态(裸名优先;原文带路径的保持带路径;都指不准 → 库根全路径)。这样同时覆盖:
 *   · 改名(旧名解析不到了);
 *   · 同名不同文件夹(`A/Budget.db` 与 `B/Budget.db`):只改确实指向被改那份的,另一份的引用不碰(12-05 修);
 *   · 新名与别处同名:裸名写回会落到别处那份时写全路径;
 *   · 遮蔽:新名字抢走了别人原本的裸名引用(同目录优先 / 遍历序)→ 被抢的钉成全路径。
 *
 *  「现行解析」按语法分两套,和编辑器里实际发生的一致(两套裸名规则本身不一致,是已知的另一件事):
 *   · 双链 `[[x.db]]` / `[[x.db#锚]]`:渲染端 resolveWikiTarget —— 先按笔记名(`x.db.md` 这篇笔记存在就是笔记链接,
 *     不归本函数管),再 resolveVaultPath(同目录优先,再字典序首个;大小写不敏感);
 *   · 嵌入 `![[x.db]]`(独占一段或一软行,列表项 / 引用 / 表格格里的也算 —— 同 unified/embedLayer,见 isBlockEmbedAt):主进程
 *     dbRead → resolveAttachment —— 带路径的先按页相对、再按库根;裸名走 findByBasename(库里遍历序首个,
 *     与源笔记无关,只有文件系统知道顺序)→ 由调用方问好放进快照。和正文混排的 `![[x.db]]`
 *     不是嵌入,渲染成链接、点开走 resolveWikiTarget → 按双链判。
 *
 *  只有旧名、新名这两个文件名的引用去向可能变,其余一律不看。围栏代码块里的不是引用,跳过。
 *  已知缺口:`[名](rel.db)` markdown 链接不重写(v1)。 */
import { CODE_MASK, mapOutsideFences, outsideCodeSpans } from '../links'
import { resolveSnapshotPage } from '../pageLookup'
import { resolveVaultPath } from '../vaultPath'

export interface DbRefSnapshot {
  /** Cloud GET matches path-qualified references exactly. */
  exactPaths?: boolean
  /** 库里的非笔记文件(listFiles,渲染端 pageStore.files 同源):双链解析、带路径嵌入判存在用。 */
  files: readonly string[]
  /** 库里的笔记(listPages,已排序):`[[x.db]]` 先按笔记名解析(笔记优先于文件,同 resolveWikiTarget)。 */
  pages: readonly string[]
  /** 裸名嵌入的实际去向(主进程 resolveAttachment 的答案),键 = 小写文件名,只含 dbRenameBareNames 给的那几个。 */
  bareEmbeds: ReadonlyMap<string, string | null>
  /** 带路径嵌入判存在时 files 之外还算的文件:这次改名的那份。它在点开头的文件夹里时 listFiles 看不到,
   *  主进程的 fs.access 却读得到(只从表格嵌入的标题改得到名)。 */
  also: readonly string[]
}

export interface DbRenamePlan {
  oldRel: string
  newRel: string
  /** 移动**之前**取的快照。 */
  before: DbRefSnapshot
  /** 移动之后取的快照。 */
  after: DbRefSnapshot
}

const norm = (s: string): string => s.replace(/\\/g, '/')
const lower = (s: string): string => s.toLowerCase()
const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')))
const safeDecode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
/** 这条 `![[..]]` 在编辑器里是不是表格嵌入(unified/embedLayer:doc.descendants 里每个段落、段落里每一软行,
 *  去掉强调等标记后的文字恰好是 `![[..]]`)。按行近似:前面只有列表 / 任务 / 引用标记,GFM 表格行里看它所在的那一格;
 *  两侧可以包着成对的强调符号(`**![[x.db]]**`)。和编辑器的对照钉在 unified/dbRefEmbedParity.test.ts。 */
const BLOCK_PREFIX = /^\s*(?:(?:>\s?)|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*([*_~=]*)$/
export function isBlockEmbedAt(line: string, at: number, len: number, table = false): boolean {
  let before = line.slice(0, at)
  let after = line.slice(at + len)
  if (table || /^\s*\|/.test(line)) {
    // 表格行:只看这一格(未转义的 `|` 是格界)
    const bars = (t: string): number[] => {
      const out: number[] = []
      for (let i = 0; i < t.length; i++) if (t[i] === '|' && t[i - 1] !== '\\') out.push(i)
      return out
    }
    const lastBar = bars(before).pop() ?? -1
    const nextBar = bars(after)[0] ?? after.length
    before = before.slice(lastBar + 1)
    after = after.slice(0, nextBar)
    const open = /^\s*([*_~=]*)$/.exec(before)
    const close = /^([*_~=]*)\s*$/.exec(after)
    return !!open && !!close && open[1] === [...close[1]].reverse().join('')
  }
  const open = BLOCK_PREFIX.exec(before)
  const close = /^([*_~=]*)\s*$/.exec(after)
  return !!open && !!close && open[1] === [...close[1]].reverse().join('')
}
/** GFM tables also allow rows without an outer pipe. Only treat a pipe in prose
 * as a cell boundary when the header and delimiter have the same column count. */
export function mapDbLines(source: string, edit: (line: string, table: boolean) => string): string {
  let lastRow = -2
  const cells = (s: string) => s.trim().replace(/\\\|/g, 'x').replace(/^\||\|$/g, '').split('|')
  return mapOutsideFences(source, (line, index, next) => {
    if (!line.trim()) return line
    // A thematic break terminates a table even without an intervening blank line.
    if (lastRow === index - 1 && /^(?:\*{3,}|-{3,}|_{3,})$/.test(line.replace(/[ \t\r]/g, ''))) return line
    let table = lastRow === index - 1 && !/^ {0,3}(?:>|#{1,6}\s|[*+-]\s|\d+[.)]\s)/.test(line)
    if (!table && next?.includes('|') && next.includes('-') && line.includes('|')) {
      const bars = cells(next)
      table = bars.every(c => /^\s*:?-+:?\s*$/.test(c)) && cells(line).length === bars.length
    }
    if (table) lastRow = index
    return edit(line, table)
  }, true)
}

// Only qualified embed paths get URI decoded. Encode the new segments once,
// leaving the original reference's directory (which may already be encoded) alone.
const encodePath = (s: string) => s.replace(/[%#|\[\]]/g, encodeURIComponent)

/** dir + rel 拼成库相对路径(消 '.'/'..');越出库根 → null(resolveAttachment 同样拒绝库外)。 */
const joinRel = (dir: string, rel: string): string | null => {
  const out: string[] = []
  for (const seg of `${dir}/${rel}`.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!out.length) return null
      out.pop()
    } else out.push(seg)
  }
  return out.join('/')
}

/** 从 dir 指到库相对路径 to 的页相对写法(总带 `/`,好让嵌入走路径解析):`./x.db`、`../A/x.db`。 */
const relFrom = (dir: string, to: string): string => {
  const a = dir ? dir.split('/') : []
  const b = to.split('/')
  let i = 0
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++
  const up = a.length - i
  return `${up ? '../'.repeat(up) : './'}${b.slice(i).join('/')}`
}

/** 库里有没有这个文件(精确优先,再大小写不敏感 —— mac / Windows 的 fs.access 不分大小写)→ 库里的原样写法。 */
const findFile = (lists: ReadonlyArray<readonly string[]>, rel: string | null, exact = false): string | null => {
  if (!rel) return null
  for (const l of lists) { const hit = l.find((f) => f === rel); if (hit) return hit }
  if (exact) return null
  for (const l of lists) { const hit = l.find((f) => lower(f) === lower(rel)); if (hit) return hit }
  return null
}

/** 这次改名要问调用方「裸名嵌入落在哪份」的文件名:旧名与新名(去向只可能在这两个名字上变)。 */
export function dbRenameBareNames(oldRel: string, newRel: string): string[] {
  return [...new Set([baseOf(norm(oldRel)), baseOf(norm(newRel))])]
}

/** 取一份快照:files / pages = listFiles() / listPages();resolveBare(名) = 主进程对裸名 `![[名]]` 的解析
 *  (库相对路径 / null);also = 这次改名的那份(移动前给旧路径,移动后给新路径)。 */
export async function snapshotDbRefs(
  names: readonly string[],
  io: { listFiles(): Promise<string[]>; listPages(): Promise<string[]>; resolveBare(name: string): Promise<string | null> },
  also: string,
): Promise<DbRefSnapshot> {
  const files = (await io.listFiles()).map(norm)
  const pages = (await io.listPages()).map(norm).sort()
  const bare = await Promise.all(names.map(async (n) => [lower(n), await io.resolveBare(n)] as const))
  return { files, pages, bareEmbeds: new Map(bare.map(([n, p]) => [n, p == null ? null : norm(p)])), also: [norm(also)] }
}

/** 一条 `.db` 引用在这份快照下指向哪份(库相对路径;指不到 / 是笔记链接 = null)。target 不含 `|` / `#` 尾巴。 */
export function resolveDbRef(target: string, embed: boolean, pageRel: string, snap: DbRefSnapshot): string | null {
  const t = norm(target.trim())
  if (!embed) return resolveSnapshotPage(t, snap.pages, pageRel) ? null : resolveVaultPath(t, snap.files, pageRel)
  if (!t.includes('/')) return snap.bareEmbeds.get(lower(t)) ?? null
  const dec = safeDecode(t.replace(/^<|>$/g, ''))
  if (dec.startsWith('/')) return null // 绝对路径:resolveAttachment 解到库外 → 拒绝
  const lists = [snap.files, snap.also]
  return findFile(lists, joinRel(dirOf(norm(pageRel)), dec), snap.exactPaths) ?? findFile(lists, joinRel('', dec), snap.exactPaths)
}

/** 改名的那份在快照里的原样写法(调用方给的路径大小写可能跟盘上不一样)。 */
const canon = (rel: string, snap: DbRefSnapshot): string => findFile([snap.files], norm(rel)) ?? norm(rel)

export function rewriteDbRefs(source: string, pageRel: string, plan: DbRenamePlan): string {
  if (!source.includes('[[')) return source
  const oldRel = canon(plan.oldRel, plan.before)
  const newRel = canon(plan.newRel, plan.after)
  const names = new Set(dbRenameBareNames(oldRel, newRel).map(lower))
  const pageDir = dirOf(norm(pageRel))
  return mapDbLines(source, (line, table) => {
    const masked = line.includes('`') ? outsideCodeSpans(line, s => s, code => CODE_MASK.repeat(code.length)) : line
    return line.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (m, bang: string, inner: string, at: number) => {
      if (masked[at] === CODE_MASK) return m
      const embed = bang === '!' && isBlockEmbedAt(line, at, m.length, table)
      // 名字止于第一个 `|`、表格里的 `\|`,双链还止于 `#`(同 rewriteNoteRefs.splitInner / resolveWikiTarget):
      // 尾巴(别名 / 视图 / 锚点)原样接回。带 `#` 的独占一段的 `![[..]]` 编辑器不当表格嵌入,不管。
      const cut = inner.search(embed ? /\\\||\|/ : /\\\||[#|]/)
      const t = norm((cut < 0 ? inner : inner.slice(0, cut)).trim())
      const suffix = cut < 0 ? '' : inner.slice(cut)
      if (embed && t.includes('#')) return m
      // 带路径的嵌入按 %XX 解码后的名字解析(普通双链和裸名嵌入不解码)。
      const shown = embed && t.includes('/') ? safeDecode(t) : t
      if (!/\.db$/i.test(shown) || !names.has(lower(baseOf(shown)))) return m
      const was = resolveDbRef(t, embed, pageRel, plan.before)
      if (!was) return m // 本来就是断的(或是笔记链接):不接手,断的保持断
      const toOld = was === oldRel
      const want = toOld ? newRel : was
      const points = (c: string): boolean => resolveDbRef(c, embed, pageRel, plan.after) === want
      if (points(t)) return m // 现在的写法仍准确
      const wantBase = baseOf(want)
      // 原文带路径 → 保持带路径(只换最后一段),不替用户降级成裸名;再试库根全路径;嵌入还能写页相对路径
      // (`./Report.db` 能钉住库根那份,双链没有这种写法)。
      const pathRef = (path: string) => embed && path.includes('/') ? encodePath(path) : path
      const first = t.includes('/') ? t.slice(0, t.lastIndexOf('/') + 1) + (embed ? encodePath(wantBase) : wantBase) : wantBase
      const cands = [first, pathRef(want)]
      if (embed) cands.push(encodePath(relFrom(pageDir, want)))
      // Delimiters would terminate the target before the resolver ever sees it.
      const usable = (ref: string) => !/[#|\]]/.test(ref) && !(embed && ref.includes('['))
      const hit = cands.find(ref => usable(ref) && points(ref))
      if (hit) return `${bang}[[${hit}${suffix}]]`
      // 写不出精确指得到它的形态(只剩双链指库根文件、被别处同名文件遮蔽这一种):原本指旧文件的,旧名已不再指它,
      // 换成新名(至少名字对,同改前的行为);只是被遮蔽的那些不动,不比原样更好。
      return toOld && !embed && usable(first) ? `${bang}[[${cands[0]}${suffix}]]` : m
    })
  })
}
