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
 *   · 双链 `[[x.db]]`:渲染端 resolveFileLink → resolveVaultPath(同目录优先,再字典序首个;大小写不敏感);
 *   · 嵌入 `![[x.db]]`(独占一段,列表项 / 引用里的段落也算 —— 同 unified/embedLayer 的 EMBED_RE):主进程
 *     dbRead → resolveAttachment —— 带路径的先按页相对、再按库根;裸名走 findByBasename(库里遍历序首个,
 *     与源笔记无关,只有文件系统知道顺序)→ 由调用方问好放进快照。和正文混排、在表格格里的 `![[x.db]]`
 *     不是嵌入,渲染成链接、点开走 resolveWikiTarget → 按双链判。
 *
 *  只有旧名、新名这两个文件名的引用去向可能变,其余一律不看。围栏代码块里的不是引用,跳过。
 *  已知缺口:`[名](rel.db)` markdown 链接不重写(v1)。 */
import { mapOutsideFences } from '../links'
import { resolveVaultPath } from '../vaultPath'

export interface DbRefSnapshot {
  /** 库里的非笔记文件(listFiles,渲染端 pageStore.files 同源):双链解析、带路径嵌入判存在用。 */
  files: readonly string[]
  /** 裸名嵌入的实际去向(主进程 resolveAttachment 的答案),键 = 小写文件名,只含 dbRenameBareNames 给的那几个。 */
  bareEmbeds: ReadonlyMap<string, string | null>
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
const same = (a: string | null | undefined, b: string): boolean => a != null && lower(norm(a)) === lower(norm(b))
const safeDecode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
/** `![[..]]` 前面只有列表 / 任务 / 引用标记、后面只剩空白 = 独占一段 → 编辑器把它渲染成表格嵌入。 */
const BLOCK_PREFIX = /^\s*(?:(?:>\s?)|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*$/
const isBlockEmbed = (line: string, at: number, len: number): boolean =>
  BLOCK_PREFIX.test(line.slice(0, at)) && !line.slice(at + len).trim()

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

/** 库里有没有这个文件(精确优先,再大小写不敏感 —— mac / Windows 的 fs.access 不分大小写)→ 库里的原样写法。 */
const findFile = (files: readonly string[], rel: string | null): string | null => {
  if (!rel) return null
  return files.find((f) => norm(f) === rel) ?? files.find((f) => lower(norm(f)) === lower(rel)) ?? null
}

/** 这次改名要问调用方「裸名嵌入落在哪份」的文件名:旧名与新名(去向只可能在这两个名字上变)。 */
export function dbRenameBareNames(oldRel: string, newRel: string): string[] {
  return [...new Set([baseOf(norm(oldRel)), baseOf(norm(newRel))])]
}

/** 取一份快照:files = listFiles();resolveBare(名) = 主进程对裸名 `![[名]]` 的解析(库相对路径 / null)。 */
export async function snapshotDbRefs(
  names: readonly string[],
  io: { listFiles(): Promise<string[]>; resolveBare(name: string): Promise<string | null> },
): Promise<DbRefSnapshot> {
  const files = (await io.listFiles()).map(norm)
  const bare = await Promise.all(names.map(async (n) => [lower(n), await io.resolveBare(n)] as const))
  return { files, bareEmbeds: new Map(bare.map(([n, p]) => [n, p == null ? null : norm(p)])) }
}

/** 一条 `.db` 引用在这份快照下指向哪份(库相对路径;指不到 = null)。target 不含 `|` 尾巴。 */
export function resolveDbRef(target: string, embed: boolean, pageRel: string, snap: DbRefSnapshot): string | null {
  const t = norm(target.trim())
  if (!embed) return resolveVaultPath(t, snap.files, pageRel)
  if (!t.includes('/')) return snap.bareEmbeds.get(lower(t)) ?? null
  const dec = safeDecode(t.replace(/^<|>$/g, ''))
  if (dec.startsWith('/')) return null // 绝对路径:resolveAttachment 解到库外 → 拒绝
  const page = norm(pageRel)
  return findFile(snap.files, joinRel(page.slice(0, Math.max(0, page.lastIndexOf('/'))), dec)) ?? findFile(snap.files, joinRel('', dec))
}

export function rewriteDbRefs(source: string, pageRel: string, plan: DbRenamePlan): string {
  if (!source.includes('[[')) return source
  const oldRel = norm(plan.oldRel)
  const newRel = norm(plan.newRel)
  const names = new Set(dbRenameBareNames(oldRel, newRel).map(lower))
  return mapOutsideFences(source, (line) =>
    line.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (m, bang: string, inner: string, at: number) => {
      // 名字止于第一个 `|` 或表格里的 `\|`(同 rewriteNoteRefs.splitInner):尾巴(别名 / 视图)原样接回。
      const cut = inner.search(/\\\||\|/)
      const t = norm((cut < 0 ? inner : inner.slice(0, cut)).trim())
      const suffix = cut < 0 ? '' : inner.slice(cut)
      if (!/\.db$/i.test(t) || !names.has(lower(baseOf(t)))) return m
      const embed = bang === '!' && isBlockEmbed(line, at, m.length)
      const was = resolveDbRef(t, embed, pageRel, plan.before)
      if (!was) return m // 本来就是断的:不接手,断的保持断
      const toOld = same(was, oldRel)
      const want = toOld ? newRel : was
      if (same(resolveDbRef(t, embed, pageRel, plan.after), want)) return m // 现在的写法仍准确
      const wantBase = baseOf(want)
      // 原文带路径 → 保持带路径(只换最后一段),不替用户降级成裸名;都指不准再写库根全路径。
      const cands = t.includes('/') ? [t.slice(0, t.lastIndexOf('/') + 1) + wantBase, want] : [wantBase, want]
      const hit = cands.find((c) => same(resolveDbRef(c, embed, pageRel, plan.after), want))
      if (hit) return `${bang}[[${hit}${suffix}]]`
      // 写不出精确指得到它的形态(如库根文件被别处同名裸名遮蔽):原本指旧文件的,旧名已不再指它,换成新名
      // (至少名字对,同改前的行为);只是被遮蔽的那些不动,不比原样更好。
      return toOld ? `${bang}[[${cands[0]}${suffix}]]` : m
    }),
  )
}
