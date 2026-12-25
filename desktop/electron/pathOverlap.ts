/**
 * 两条路径在盘上是什么关系(同一个 / 一个在另一个里面 / 不相干 / 说不准),无 Electron 依赖。
 * 本机多 Unit 的「别碰默认那台的数据」都靠它:比的是**真实路径**(软链 / 别名解开)再加目录身份(dev + ino)兜底,
 * 不比路径字符串 —— `~/Forsion` 软链到某个 Unit 文件夹里、大小写不同的写法、同一卷挂了两处,字符串比较都看不出来。
 *
 * 说不准(没权限、悬空软链、软链成环、读不到目录编号)一律回 unknown,调用方按「有冲突」处理(拒绝),不当成「不相干」放行。
 */
import { lstatSync, realpathSync, statSync, type Stats } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

/** a 相对于 b:equal 同一个;inside a 在 b 里面;contains a 盖住了 b;none 不相干;unknown 说不准。 */
export type PathRelation = 'equal' | 'inside' | 'contains' | 'none' | 'unknown'

const FOLD_CASE = process.platform === 'darwin' || process.platform === 'win32'
const norm = (p: string): string => (FOLD_CASE ? p.toLowerCase() : p)
const withSep = (p: string): string => (p.endsWith(sep) ? p : p + sep)
const missing = (e: unknown): boolean => {
  const c = (e as NodeJS.ErrnoException)?.code
  return c === 'ENOENT' || c === 'ENOTDIR'
}

/**
 * 真实路径:存在 → realpath;还不存在 → 最近一级存在的祖先的真实路径 + 余下几段(还没建的路径照样能比);
 * 存在但解不开(悬空软链、没权限、成环)→ null。
 */
export function realPathLoose(p: string): string | null {
  const rest: string[] = []
  let cur = resolve(p)
  for (;;) {
    try {
      const real = realpathSync.native(cur)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch (e) {
      if (!missing(e)) return null
      try { lstatSync(cur); return null } catch (le) { if (!missing(le)) return null } // lstat 得到、realpath 不行 = 悬空软链
      const parent = dirname(cur)
      if (parent === cur) return null
      rest.push(basename(cur))
      cur = parent
    }
  }
}

// Keep the full file ID when comparing live paths. NTFS siblings can round to the same JS number.
type DevIno = { dev: bigint; ino: bigint }
/** 不存在 → absent(还没建的路径没有身份可比);存在但读不出(没权限、I/O 错)→ unknown。 */
const idOf = (p: string): DevIno | 'absent' | 'unknown' => {
  try { const st = statSync(p, { bigint: true }); return { dev: st.dev, ino: st.ino } } catch (e) { return missing(e) ? 'absent' : 'unknown' }
}
/** 是不是同一个目录。同一个卷上有一边的编号是 0(文件系统不给编号)→ unknown。 */
const same = (a: DevIno, b: DevIno): boolean | 'unknown' =>
  a.dev !== b.dev ? false : a.ino === 0n || b.ino === 0n ? 'unknown' : a.ino === b.ino
/**
 * p 自己或它的某一级祖先是不是 target 那个目录(id 是它的编号,两条都是真实路径);没找到、但有哪一级说不准 → unknown。
 * 说不准的那一级按路径就盖住 target 时不算:目录不会是它自己里面的东西,两边共用的上级(如 exFAT 盘的根)读不出编号不影响判断。
 */
function chainHas(p: string, target: string, id: DevIno): boolean | 'unknown' {
  let unsure = false
  for (let cur = p; ; cur = dirname(cur)) {
    const at = idOf(cur)
    const hit = at === 'absent' ? false : at === 'unknown' ? at : same(at, id)
    if (hit === true) return true
    if (hit === 'unknown' && !norm(target).startsWith(withSep(norm(cur)))) unsure = true
    if (dirname(cur) === cur) return unsure ? 'unknown' : false
  }
}

export function pathRelation(a: string, b: string): PathRelation {
  const ra = realPathLoose(a)
  const rb = realPathLoose(b)
  if (!ra || !rb) return 'unknown'
  const na = norm(ra), nb = norm(rb)
  if (na === nb) return 'equal'
  if (na.startsWith(withSep(nb))) return 'inside'
  if (nb.startsWith(withSep(na))) return 'contains'
  // 字符串不相干时再按身份核:同一个目录挂在两处(bind mount、大小写写法不同)也认得出
  const ida = idOf(ra), idb = idOf(rb)
  if (ida === 'unknown' || idb === 'unknown') return 'unknown'
  const equal = ida !== 'absent' && idb !== 'absent' && same(ida, idb)
  if (equal === true) return 'equal'
  const inside = idb !== 'absent' && chainHas(dirname(ra), rb, idb)
  if (inside === true) return 'inside'
  const contains = ida !== 'absent' && chainHas(dirname(rb), ra, ida)
  if (contains === true) return 'contains'
  return equal || inside || contains ? 'unknown' : 'none'
}

/**
 * 要护住的路径:
 *  · strict:谁都不许和它沾边(相同 / 在它里面 / 盖住它)—— 默认那台的 home、userData、工作区、别的 Unit 的文件夹;
 *  · cover:只是不许相同或盖住它(家目录本身:Unit 当然放在家目录里面,但不能就是家目录、也不能是它的上级);
 *  · legacyParents:旧的开发版缺省父目录(~/.forsion-dev/units)。在它**里面**的路径对「包含它的 strict 根」网开一面
 *    (老的开发版 Unit 照样能开、能清自己的数据);默认那台清数据时另有一道「名册里的 Unit 在要删的路径里就整个不删」兜着。
 */
export interface PathGuard { strict: readonly string[]; cover: readonly string[]; legacyParents?: readonly string[] }

/** p 和要护住的路径冲突 → 回冲突的那条(说不准也算冲突);不冲突 → null。 */
export function guardConflict(p: string, g: PathGuard): string | null {
  for (const root of g.strict) {
    const rel = pathRelation(p, root)
    if (rel === 'none') continue
    if (rel === 'inside' && (g.legacyParents ?? []).some((l) => {
      const inLegacy = pathRelation(p, l)
      const legacyUnderRoot = pathRelation(l, root)
      return inLegacy === 'inside' && (legacyUnderRoot === 'inside' || legacyUnderRoot === 'equal')
    })) continue
    return root
  }
  for (const root of g.cover) {
    const rel = pathRelation(p, root)
    if (rel === 'equal' || rel === 'contains' || rel === 'unknown') return root
  }
  return null
}

/** Does root touch any reserved root (equal / inside / contains / alias)? 'unknown' counts as overlap. */
export function overlapsReserved(root: string, reserved: readonly string[]): boolean {
  return reserved.some((r) => pathRelation(root, r) !== 'none')
}

/** Same shape and validation as Extend src/core/directoryIdentity.ts. */
export interface DirectoryIdentity { dev: number; ino: number; birthtimeMs?: number; volumeId?: string }
/** A reserved root as registry Q stores it: the path and, when known, its directory identity. */
export interface ReservedRoot { root: string; identity?: DirectoryIdentity }

/** Could `current` be the directory a reservation recorded? Without a volume id the device number must match too.
 *  With one (dev numbers change across reboots and it cannot be read here) inode + birth time decide. A false hit refuses
 *  a registration, stops an old sync row from running, or leaves a row out of the retirement facts. Both sides stay JS numbers: the saved one was already rounded when written, so a bigint read
 *  here would never match a large ID. */
function mayBeReservedDirectory(saved: DirectoryIdentity, current: { dev: number; ino: number; birthtimeMs: number }): boolean {
  return saved.ino === current.ino
    && (saved.birthtimeMs === undefined || saved.birthtimeMs === current.birthtimeMs)
    && (saved.volumeId !== undefined || saved.dev === current.dev)
}

/** A displaced identity can be below any candidate parent. Until located, no entry root can be cleared. */
export function hasUnlocatedReservation(reserved: readonly ReservedRoot[]): boolean {
  return reserved.some(({root, identity}) => {
    if (!identity) return false
    try {
      const current = statSync(root)
      return !current.isDirectory() || !mayBeReservedDirectory(identity, current)
    } catch { return true }
  })
}

/**
 * Is `root` (or a directory it sits in) a reserved directory by identity, whatever path it has now (moved, renamed, aliased)?
 * Missing roots can still match a live ancestor. 'unknown' = no match found, but the path or one of its levels is unreadable.
 */
export function reservedDirectoryMatch(root: string, reserved: readonly ReservedRoot[]): 'same' | 'none' | 'unknown' {
  const saved = reserved.map((r) => r.identity).filter((v): v is DirectoryIdentity => v !== undefined)
  if (!saved.length) return 'none'
  const physical = realPathLoose(root)
  if (!physical) return 'unknown'
  let unsure = false
  for (let cur = physical; ; cur = dirname(cur)) {
    let st: Stats | undefined
    try { st = statSync(cur, { throwIfNoEntry: false }) } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') unsure = true
    }
    if (st && saved.some((id) => mayBeReservedDirectory(id, st))) return 'same'
    if (dirname(cur) === cur) return unsure ? 'unknown' : 'none'
  }
}

/** For admission and the old engine mask: what cannot be read counts as a match (fail closed). */
export function sameReservedDirectory(root: string, reserved: readonly ReservedRoot[]): boolean {
  return reservedDirectoryMatch(root, reserved) !== 'none'
}
