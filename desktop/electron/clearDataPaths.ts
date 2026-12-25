/**
 * 应用内「卸载 / 清空数据」(app:clearData)要删哪些路径 —— 读盘核对、不删东西,单测用临时目录(含软链)钉住;真删在 main.ts。
 *
 *   · 这台电脑的主人(默认那台):引擎 home(显式 TANGU_HOME 时只删它本身,不删推导出的父目录)+ 默认工作区 + ~/.tangu、~/Tangu 兼容软链;
 *     名册里任何一台文件夹 Unit 的文件夹和要删的路径沾边(在里面 / 盖住 / 同一个,按真实路径比)→ 整个不删;名册读不出 → 也不删。
 *     要删的路径就是家目录或系统的「文稿」这类目录、或盖住它们 → 也不删(TANGU_HOME 配错)。指到别的用户目录(如 ~/Projects)
 *     认不出来:引擎 home 里没有「这是 Forsion 建的」标记,新建的 home 还是空的。
 *   · 插件沙箱:只删它自己的 home 与工作区(兼容软链是整机的,不归它管);
 *   · 文件夹 Unit:只删本文件夹下的 home/ 与 Forsion/,路径由文件夹本身推出,不看环境变量;
 *     每条都按**真实路径**核:不能是软链、必须就在本文件夹里(文件夹本身没被换掉),不能和默认那台的数据目录
 *     (~/.forsion、~/.forsion-dev、~/Forsion、~/Forsion-Dev、~/.tangu、~/Tangu、默认 userData)、别的 Unit 的文件夹沾边,
 *     不能是家目录或盖住家目录;说不准就算沾边。
 *   · 名册里的 Unit 不在登记的位置(用户在文件管理器里挪走了)时,在要删的目录里按标记文件里的 id 找它,找到就不删;没找到
 *     (多半已经删掉了,或在没插的外接盘上)不挡清除。找的途中有读不出的标记或子目录 → 说不准,不删。标记文件丢了的 Unit 认不出来。
 *   · 有一条不行 → 一条都不删(remove 为空,refused 列出原因),由调用方告诉用户。
 *   · 「桌面」那一半三种身份相同:只删自己 userData 下的几份壳层文件(整个 userData 被 Electron 占着,不整删;
 *     文件夹 Unit 的 userData 就是本文件夹的 app-data/)。
 * 计划只算一次;真删前每条只核它自己(verifyClearTarget):已经没了不算失败、软链只删链接、目录要还是原来那一个。
 */
import { lstatSync, readdirSync, type BigIntStats, type Dirent } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { LOCAL_UNIT_DIRS, LOCAL_UNIT_MARKER } from '../shared/localUnits'
import { dirIdentity, dirIdentityFromStat, sameDevIno, type DirIdentity } from './dirIdentity'
import { readLocalUnitMarkerState } from './localUnitMarker'
import { guardConflict, pathRelation, realPathLoose, type PathGuard } from './pathOverlap'

/** 名册里的一条:登记时的 id 和路径。 */
export interface RegisteredUnit { id: string; path: string }

export interface ClearDataInput {
  role: 'owner' | 'sandbox' | 'folder'
  tangu?: boolean
  desktop?: boolean
  /** process.env.TANGU_HOME(可空)。 */
  envTanguHome?: string
  forsionHome: string
  workspace: string
  userData: string
  /** userData 下要删的壳层文件名。 */
  desktopFiles: readonly string[]
  /** 系统用户目录(os.homedir())。 */
  home: string
  /** 系统给用户的那几个目录(文稿、桌面、下载……)。默认那台绝不删它们本身或它们的上级;在它们里面的照常删。 */
  userFolders?: readonly string[]
  /** 文件夹 Unit 的文件夹(role = folder 时必填)。 */
  folderDir?: string
  /** 文件夹 Unit 启动时这个文件夹的身份:清数据时对不上(被换成了别的目录 / 软链)、或启动时没读到 → 不删。 */
  folderIdentity?: DirIdentity | null
  /** 名册里的文件夹 Unit(文件夹 Unit 自己那份除外)。null = 名册读不出(不知道 ≠ 没有)→ owner / folder 都不删。 */
  units?: readonly RegisteredUnit[] | null
  /** 文件夹 Unit 另外绝不碰的根(默认那台的 userData 两种写法、启动时的 TANGU_HOME / 工作区重定向;main.ts 传 localUnitGuard 的 strict)。 */
  protectedRoots?: readonly string[]
}

export interface ClearRefusal { path: string; reason: 'not_absolute' | 'link' | 'moved' | 'overlap' | 'user_folder' | 'unit_inside' | 'registry_unreadable' | 'unverifiable'; with?: string }
/**
 * 要删的一条,连同算计划那一刻它在盘上是什么:dir(带 dev + ino)/ link(软链,只删链接本身,绝不跟进去)/ file / absent(那时还没有)。
 * scope 决定真删前要不要再核沾边:folder = 文件夹 Unit 的 home / Forsion;owner = 默认那台的 home / 工作区;plain = 不核(沙箱、壳层文件)。
 */
export interface ClearTarget { path: string; kind: 'dir' | 'link' | 'file' | 'absent'; id?: DirIdentity; scope: 'folder' | 'owner' | 'plain' }
export interface ClearPlan { remove: string[]; targets: ClearTarget[]; refused: ClearRefusal[] }

/** 默认那台的数据根:文件夹 Unit 的清理绝不碰到它们(含它们里面的任何东西)。 */
export function machineDataRoots(home: string): string[] {
  return ['.forsion', '.forsion-dev', 'Forsion', 'Forsion-Dev', '.tangu', 'Tangu'].map((n) => join(home, n))
}
/** 旧的开发版缺省父目录(现在是 ~/.forsion-dev-units):已经登记在那里的老 Unit 照样能清自己的数据。 */
export const legacyDevUnitsParent = (home: string): string => join(home, '.forsion-dev', 'units')

const missing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')
/** 盘上此刻是什么(不跟软链);读不出(没权限之类)、或目录没有编号(ino 为 0,之后认不出它有没有被换掉)→ null。 */
function snapshot(path: string, scope: ClearTarget['scope']): ClearTarget | null {
  let st: BigIntStats
  try { st = lstatSync(path, { bigint: true }) } catch (e) { return missing(e) ? { path, kind: 'absent', scope } : null }
  if (st.isSymbolicLink()) return { path, kind: 'link', scope }
  if (st.isDirectory()) return st.ino === 0n ? null : { path, kind: 'dir', id: dirIdentityFromStat(st), scope }
  return { path, kind: 'file', scope }
}

/** 登记的路径上什么都没有(读不出不算):清除碰不到它,不用比路径。Unit 去了哪里由 movedUnitProblem 按 id 找。 */
function vacant(path: string): boolean {
  try { lstatSync(path); return false } catch (e) { return missing(e) }
}
const presentUnits = (i: ClearDataInput): string[] => (i.units ?? []).map((u) => u.path).filter((p) => !vacant(p))

/** 列目录时报成链接的,实际可能是真目录:Windows 上云盘的占位目录就这样,删除时会进到里面去。 */
function listedAsLinkButDir(path: string): boolean {
  try { return lstatSync(path).isDirectory() } catch { return false }
}

/**
 * 名册只记 id 和路径,用户把 Unit 的文件夹挪走后登记的路径就对不上了;跟着文件夹走的是标记文件里的 id。
 * 有 Unit 不在登记的位置时,在 target 里面和 above(缺省 = 它的上一级)往上的各级找这些 id 的标记 → 找到的那条拒绝;没有 → null。
 * 读不出的标记或子目录算说不准,也拒绝。不跟软链(删的时候也只删链接本身)。
 * ponytail: 同步走完整棵目录,一万个目录约 1 秒 CPU,这期间界面不动;只在有 Unit 不在原处时才走。嫌慢再改成异步。
 */
function movedUnitProblem(target: string, i: ClearDataInput, above?: string): ClearRefusal | null {
  const lost = new Set((i.units ?? []).filter((u) => {
    const m = readLocalUnitMarkerState(u.path)
    return m.state !== 'valid' || m.marker.id !== u.id
  }).map((u) => u.id))
  if (!lost.size) return null
  const unsure = (dir: string): ClearRefusal => ({ path: target, reason: 'unverifiable', with: dir })
  const check = (dir: string): ClearRefusal | null => {
    const m = readLocalUnitMarkerState(dir)
    if (m.state === 'missing') return null
    if (m.state === 'unreadable') return unsure(dir)
    return lost.has(m.marker.id) ? { path: target, reason: 'unit_inside', with: dir } : null
  }
  const real = realPathLoose(target)
  if (!real) return unsure(target)
  for (let up = above ?? dirname(real); ; up = dirname(up)) {
    const hit = check(up)
    if (hit) return hit
    if (dirname(up) === up) break
  }
  const todo = [real]
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch (e) {
      // 列出来之后刚被删掉的不算;名字不是合法 UTF-8 的(带替换字符)其实还在,只是按这个名字打不开
      if (missing(e) && !dir.includes('\uFFFD')) continue
      return unsure(dir)
    }
    for (const e of entries) {
      if (e.isDirectory() || (e.isSymbolicLink() && listedAsLinkButDir(join(dir, e.name)))) todo.push(join(dir, e.name))
      else if (e.name === LOCAL_UNIT_MARKER) {
        const hit = check(dir)
        if (hit) return hit
      }
    }
  }
  return null
}

function folderGuard(i: ClearDataInput): PathGuard {
  return {
    strict: [...machineDataRoots(i.home), ...(i.protectedRoots ?? []), ...presentUnits(i)],
    cover: [i.home],
    legacyParents: [legacyDevUnitsParent(i.home)],
  }
}

/** 文件夹本身:不是软链、身份还是启动时那个。对 → 它的身份;不对 → 拒绝原因。 */
function folderSelf(i: ClearDataInput): DirIdentity | ClearRefusal {
  const dir = i.folderDir
  if (!dir || !isAbsolute(dir)) return { path: String(dir ?? ''), reason: 'not_absolute' }
  if (i.units === null) return { path: dir, reason: 'registry_unreadable' }
  const t = snapshot(dir, 'folder')
  if (!t || t.kind === 'link') return { path: dir, reason: t ? 'link' : 'unverifiable' }
  if (!i.folderIdentity) return { path: dir, reason: 'unverifiable' } // 启动时没读到身份:无从知道现在这个是不是原来那个
  const id = dirIdentity(dir)
  if (!id || !sameDevIno(id, i.folderIdentity)) return { path: dir, reason: 'moved' }
  return id
}
const isRefusal = (v: DirIdentity | ClearRefusal): v is ClearRefusal => 'reason' in v

/** 文件夹 Unit 的一条目录:必须真的就在本文件夹里(真实路径的上一级按身份就是它),且不和要护住的路径沾边。 */
function folderDirProblem(p: string, folderId: DirIdentity, i: ClearDataInput): ClearRefusal | null {
  const real = realPathLoose(p)
  const parentId = real ? dirIdentity(dirname(real)) : null
  if (!real || !parentId || !sameDevIno(parentId, folderId)) return { path: p, reason: 'moved' }
  const clash = guardConflict(p, folderGuard(i))
  return clash ? { path: p, reason: 'overlap', with: clash } : movedUnitProblem(p, i, dirname(dirname(real))) // 本文件夹自己的标记不用看
}

function folderTargets(i: ClearDataInput, refused: ClearRefusal[]): ClearTarget[] {
  const self = folderSelf(i)
  if (isRefusal(self)) { refused.push(self); return [] }
  const out: ClearTarget[] = []
  for (const p of [join(i.folderDir!, LOCAL_UNIT_DIRS.home), join(i.folderDir!, LOCAL_UNIT_DIRS.workspace)]) {
    const t = snapshot(p, 'folder')
    if (!t) { refused.push({ path: p, reason: 'unverifiable' }); continue }
    if (t.kind === 'absent') continue // 本来就没有:不用删
    if (t.kind === 'link') { refused.push({ path: p, reason: 'link' }); continue }
    const problem = folderDirProblem(p, self, i)
    if (problem) { refused.push(problem); continue }
    out.push(t)
  }
  return out
}

/** 默认那台的一条:不能是家目录或系统给用户的目录、也不能盖住它们,名册里的 Unit 不能和它沾边(软链例外 —— 只删链接本身,碰不到链接指向的东西)。 */
function ownerProblems(t: ClearTarget, i: ClearDataInput): ClearRefusal[] {
  if (t.kind === 'link') return []
  const out: ClearRefusal[] = []
  const homeClash = guardConflict(t.path, { strict: [], cover: [i.home] })
  if (homeClash) out.push({ path: t.path, reason: 'user_folder', with: homeClash })
  for (const dir of i.userFolders ?? []) {
    // 说不准的不算冲突:「下载」是指向外接盘的软链、盘没插时,清除不能一直做不了
    if (['equal', 'contains'].includes(pathRelation(t.path, dir))) out.push({ path: t.path, reason: 'user_folder', with: dir })
  }
  for (const u of presentUnits(i)) {
    const rel = pathRelation(u, t.path)
    if (rel !== 'none') out.push({ path: t.path, reason: rel === 'unknown' ? 'unverifiable' : 'unit_inside', with: u })
  }
  const moved = out.length || t.kind !== 'dir' ? null : movedUnitProblem(t.path, i)
  return moved ? [moved] : out
}

function ownerTargets(i: ClearDataInput, refused: ClearRefusal[]): ClearTarget[] {
  const owner = i.role === 'owner'
  const paths = [i.envTanguHome || i.forsionHome, i.workspace, ...(owner ? [join(i.home, '.tangu'), join(i.home, 'Tangu')] : [])]
  if (owner && i.units === null) { refused.push({ path: paths[0], reason: 'registry_unreadable' }); return [] }
  const out: ClearTarget[] = []
  for (const p of paths) {
    const t = snapshot(p, owner ? 'owner' : 'plain')
    if (!t) { refused.push({ path: p, reason: 'unverifiable' }); continue }
    if (owner) refused.push(...ownerProblems(t, i))
    out.push(t)
  }
  return out
}

export function clearDataPaths(i: ClearDataInput): ClearPlan {
  const refused: ClearRefusal[] = []
  const tangu = i.tangu ? (i.role === 'folder' ? folderTargets(i, refused) : ownerTargets(i, refused)) : []
  if (refused.length) return { remove: [], targets: [], refused } // 有一条不行就一条都不删
  const desktop = i.desktop ? i.desktopFiles.map((f) => snapshot(join(i.userData, f), 'plain') ?? { path: join(i.userData, f), kind: 'file' as const, scope: 'plain' as const }) : []
  const targets = [...tangu, ...desktop]
  return { remove: targets.map((t) => t.path), targets, refused }
}

/** 拒绝时给用户看哪句话(main.ts 的 mt 键)。 */
export function clearRefusedTextKey(refused: readonly ClearRefusal[]): 'main.localUnits.clearRefusedUserFolder' | 'main.localUnits.clearRefusedUnit' | 'main.localUnits.clearRefused' {
  const has = (reason: ClearRefusal['reason']): boolean => refused.some((r) => r.reason === reason)
  return has('user_folder') ? 'main.localUnits.clearRefusedUserFolder' : has('unit_inside') ? 'main.localUnits.clearRefusedUnit' : 'main.localUnits.clearRefused'
}

/**
 * 真删某一条之前只核**这一条**(不重算整份计划 —— 前面删掉的东西会让后面的兼容软链悬空,那不是变故):
 *  · gone:已经没了(含前面删目录时连带没的)—— 跳过,不算失败;
 *  · unlink:软链或普通文件 —— 只删它本身,绝不跟进去;
 *  · rmdir:目录,而且还是算计划时那一个(dev + ino),按身份再核一次沾边 —— 整个删;
 *  · changed:算计划之后被换掉了(目录换成软链 / 另一个目录、文件夹被挪走、名册读不出……)、或目录没有编号核不了—— 不删,算清理不完整。
 * i 传删之前现读的输入(名册可能变了)。
 */
export function verifyClearTarget(t: ClearTarget, i: ClearDataInput): 'gone' | 'unlink' | 'rmdir' | 'changed' {
  let st: BigIntStats
  try { st = lstatSync(t.path, { bigint: true }) } catch (e) { return missing(e) ? 'gone' : 'changed' }
  if (st.isSymbolicLink() || !st.isDirectory()) return t.kind === 'dir' ? 'changed' : 'unlink'
  if (st.ino === 0n) return 'changed' // 没有编号:核不了是不是原来那一个
  // The preflight and the last check must compare the same full-width directory IDs.
  if (t.kind === 'dir' ? !t.id || !sameDevIno(t.id, dirIdentityFromStat(st)) : t.kind !== 'absent') return 'changed'
  if (t.scope === 'folder') {
    const self = folderSelf(i)
    if (isRefusal(self) || folderDirProblem(t.path, self, i)) return 'changed'
  } else if (t.scope === 'owner') {
    if (i.units === null || ownerProblems({ ...t, kind: 'dir' }, i).length) return 'changed'
  }
  return 'rmdir'
}
