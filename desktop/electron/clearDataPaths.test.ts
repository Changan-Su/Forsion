import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearDataPaths, clearRefusedTextKey, verifyClearTarget, type ClearDataInput, type ClearTarget, type RegisteredUnit } from './clearDataPaths'
import { dirIdentity } from './dirIdentity'
import { LOCAL_UNIT_MARKER } from '../shared/localUnits'

const files = ['tangu-desktop-config.json', 'amadeus-config.json', 'remote-sessions.json']

let T = ''
let H = ''
beforeEach(() => {
  T = realpathSync.native(mkdtempSync(join(tmpdir(), 'forsion-cleardata-')))
  H = join(T, 'home')
  mkdirSync(H)
})
afterEach(() => { rmSync(T, { recursive: true, force: true }) })

const mkUnit = (dir: string): string => { for (const s of ['home', 'app-data', 'Forsion']) mkdirSync(join(dir, s), { recursive: true }); return dir }
/** 名册里的条目,id 按次序给;mark 写出对应的标记文件。 */
const reg = (...paths: string[]): RegisteredUnit[] => paths.map((path, n) => ({ id: unitId(n), path }))
const unitId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const mark = (dir: string, id: string): string => {
  writeFileSync(join(dir, LOCAL_UNIT_MARKER), JSON.stringify({ schema: 1, id, name: 'Sample', icon: '', channel: 'stable', createdAt: 1 }))
  return dir
}
const folder = (dir: string, extra: Partial<ClearDataInput> = {}): ClearDataInput => ({
  role: 'folder', tangu: true, desktop: true, home: H, desktopFiles: files, folderDir: dir, folderIdentity: dirIdentity(dir),
  envTanguHome: join(H, '.forsion'), forsionHome: join(H, '.forsion'), workspace: join(H, 'Forsion'), userData: join(dir, 'app-data'),
  units: [], protectedRoots: [join(T, 'Application Support', 'Forsion')], ...extra,
})

/** 按路径替换 stat / lstat 给出的目录编号(Error = 这条读不出),用重新加载的模块跑 run。数字版 stat 照真实系统那样舍入。 */
async function withFileIds(ids: Map<string, bigint | Error>, run: (rules: typeof import('./clearDataPaths')) => void): Promise<void> {
  vi.resetModules()
  vi.doMock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>()
    const read = (key: 'statSync' | 'lstatSync') => (path: string, opts?: { bigint?: boolean }) => {
      const id = ids.get(path)
      if (id instanceof Error) throw id
      const st = fs[key](path, opts)
      return !st || id === undefined ? st : Object.assign(st, { ino: opts?.bigint ? id : Number(id) })
    }
    return { ...fs, statSync: read('statSync'), lstatSync: read('lstatSync') }
  })
  try { run(await import('./clearDataPaths')) } finally {
    vi.doUnmock('node:fs')
    vi.resetModules()
  }
}
const denied = (): Error => Object.assign(new Error('denied'), { code: 'EACCES' })

describe('app:clearData 要删的路径', () => {
  it('distinguishes adjacent 64-bit directory IDs and refuses a changed cleanup target', async () => {
    const dir = mkUnit(join(H, 'Sample'))
    const target = join(dir, 'home')
    const protectedDir = join(dir, 'app-data')
    const input = folder(dir, { protectedRoots: [protectedDir] })
    const base = 2n ** 54n
    const ids = new Map<string, bigint | Error>([[target, base], [protectedDir, base + 1n]])
    expect(Number(base)).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
    expect(Number(base)).toBe(Number(base + 1n))
    expect(Number(base)).toBe(Number(base + 2n))
    await withFileIds(ids, (rules) => {
      const plan = rules.clearDataPaths(input)
      expect(plan.refused).toEqual([])
      expect(rules.verifyClearTarget(plan.targets[0], input)).toBe('rmdir')
      ids.set(target, base + 2n)
      expect(rules.verifyClearTarget(plan.targets[0], input)).toBe('changed')
      ids.set(target, base + 1n)
      expect(rules.clearDataPaths(input).refused).toContainEqual({ path: target, reason: 'overlap', with: protectedDir })
    })
  })

  it('distinguishes adjacent 64-bit IDs of parent directories in both directions', async () => {
    const dir = mkUnit(join(H, 'Sample'))
    const target = join(dir, 'home')
    const mount = join(T, 'mount')
    const protectedDir = join(mount, 'data')
    mkdirSync(protectedDir, { recursive: true })
    const input = folder(dir, { protectedRoots: [protectedDir] })
    const refusal = { path: target, reason: 'overlap', with: protectedDir }
    const base = 2n ** 54n
    // [one directory, a parent of the other]: the target contains the protected directory, then sits inside it.
    for (const [self, parent] of [[target, mount], [protectedDir, H]]) {
      const ids = new Map<string, bigint | Error>([[self, base], [parent, base + 1n]])
      await withFileIds(ids, (rules) => {
        expect(rules.clearDataPaths(input).refused).toEqual([])
        ids.set(parent, base)
        expect(rules.clearDataPaths(input).refused).toContainEqual(refusal)
      })
    }
  })

  it('要护住的目录或它的上级读不到编号 → 当成沾边,不当成不相干', async () => {
    const dir = mkUnit(join(H, 'Sample'))
    const target = join(dir, 'home')
    const protectedDir = join(T, 'mount', 'data')
    mkdirSync(protectedDir, { recursive: true })
    const input = folder(dir, { protectedRoots: [protectedDir] })
    const refusal = { path: target, reason: 'overlap', with: protectedDir }
    const ids = new Map<string, bigint | Error>()
    await withFileIds(ids, (rules) => {
      const plan = rules.clearDataPaths(input)
      expect(plan.refused).toEqual([])
      for (const [path, id] of [[protectedDir, denied()], [join(T, 'mount'), denied()], [protectedDir, 0n], [join(T, 'mount'), 0n]] as const) {
        ids.clear()
        ids.set(path, id)
        expect(rules.clearDataPaths(input)).toMatchObject({ remove: [], refused: expect.arrayContaining([refusal]) })
        expect(rules.verifyClearTarget(plan.targets[0], input)).toBe('changed')
      }
      // 默认那台:名册里的 Unit 读不到编号,也不删
      const home = join(H, '.forsion')
      mkdirSync(home)
      ids.clear()
      ids.set(dir, denied())
      expect(rules.clearDataPaths({ ...input, role: 'owner', forsionHome: home, units: reg(dir) }).refused).toContainEqual({ path: home, reason: 'unverifiable', with: dir })
    })
  })

  it('两台 Unit 共用的上级读不到编号(如 exFAT 盘的根)→ 不影响清除;其中一台自己读不到 → 不删', async () => {
    const units = join(T, 'Units')
    const dir = mkUnit(join(units, 'A'))
    const other = mkUnit(join(units, 'B'))
    const input = folder(dir, { units: reg(other) })
    const ids = new Map<string, bigint | Error>()
    await withFileIds(ids, (rules) => {
      for (const id of [0n, denied()]) {
        ids.clear()
        ids.set(T, id) // 盖住两台 Unit 和家目录
        const plan = rules.clearDataPaths(input)
        expect(plan.refused).toEqual([])
        expect(rules.verifyClearTarget(plan.targets[0], input)).toBe('rmdir')
        ids.set(other, id)
        expect(rules.clearDataPaths(input).refused).toContainEqual({ path: join(dir, 'home'), reason: 'overlap', with: other })
      }
    })
  })

  it('要删的目录没有编号(ino 为 0)、或启动时没读到文件夹身份 → 不删', async () => {
    const dir = mkUnit(join(H, 'Sample'))
    const target = join(dir, 'home')
    const input = folder(dir)
    const ids = new Map<string, bigint | Error>()
    await withFileIds(ids, (rules) => {
      const plan = rules.clearDataPaths(input)
      expect(rules.verifyClearTarget(plan.targets[0], input)).toBe('rmdir')
      ids.set(target, 0n)
      expect(rules.clearDataPaths(input)).toMatchObject({ remove: [], refused: [{ path: target, reason: 'unverifiable' }] })
      expect(rules.verifyClearTarget({ ...plan.targets[0], id: { dev: plan.targets[0].id!.dev, ino: 0 } }, input)).toBe('changed')
      // 计划时还没有、删之前才建出来的目录:没有编号也不删(名册为空,没有沾边核对兜着)
      const home = join(H, '.forsion')
      const owner: ClearDataInput = { ...input, role: 'owner', forsionHome: home, envTanguHome: undefined }
      const absent = rules.clearDataPaths(owner).targets[0]
      expect(absent).toMatchObject({ path: home, kind: 'absent' })
      mkdirSync(home)
      expect(rules.verifyClearTarget(absent, owner)).toBe('rmdir')
      ids.set(home, 0n)
      expect(rules.verifyClearTarget(absent, owner)).toBe('changed')
    })
    expect(clearDataPaths({ ...input, folderIdentity: null })).toMatchObject({ remove: [], refused: [{ path: dir, reason: 'unverifiable' }] })
  })

  it('默认那台:引擎 home + 工作区 + ~/.tangu、~/Tangu 软链 + 三份壳层文件', () => {
    const forsionHome = join(H, '.forsion')
    const workspace = join(H, 'Forsion')
    const userData = join(T, 'ud')
    expect(clearDataPaths({ home: H, desktopFiles: files, tangu: true, desktop: true, role: 'owner', forsionHome, workspace, userData, units: [] })).toMatchObject({
      remove: [forsionHome, workspace, join(H, '.tangu'), join(H, 'Tangu'), ...files.map((file) => join(userData, file))],
      refused: [],
    })
    // 显式 TANGU_HOME=…/tangu:只删它本身,不删推导出的父目录
    expect(clearDataPaths({ home: H, desktopFiles: files, tangu: true, role: 'owner', envTanguHome: '/data/tangu', forsionHome: '/data', workspace: `${H}/Forsion`, userData: '/ud', units: [] }).remove[0]).toBe('/data/tangu')
  })

  it('默认那台:名册里的 Unit 在要删的路径里(旧的开发版位置 ~/.forsion-dev/units)→ 一条都不删;名册读不出 → 也不删', () => {
    const legacy = mkUnit(join(H, '.forsion-dev', 'units', 'Old'))
    const owner: ClearDataInput = { home: H, desktopFiles: files, tangu: true, desktop: true, role: 'owner', forsionHome: join(H, '.forsion-dev'), workspace: join(H, 'Forsion-Dev'), userData: '/ud', units: reg(legacy) }
    const r = clearDataPaths(owner)
    expect(r.remove).toEqual([]) // 连桌面那半也不删
    expect(r.refused).toEqual([{ path: join(H, '.forsion-dev'), reason: 'unit_inside', with: legacy }])
    // 软链别名:Unit 文件夹登记的是软链,真身在要删的工作区里
    const elsewhere = mkUnit(join(H, 'Forsion-Dev', 'Hidden'))
    symlinkSync(elsewhere, join(T, 'alias'))
    expect(clearDataPaths({ ...owner, units: reg(join(T, 'alias')) }).refused[0]).toMatchObject({ path: join(H, 'Forsion-Dev'), reason: 'unit_inside' })
    expect(clearDataPaths({ ...owner, units: null })).toMatchObject({ remove: [], refused: [{ path: join(H, '.forsion-dev'), reason: 'registry_unreadable' }] })
    // 新的缺省位置 ~/.forsion-dev-units 不在里面:照常删
    const fresh = mkUnit(join(H, '.forsion-dev-units', 'New'))
    expect(clearDataPaths({ ...owner, units: reg(fresh) }).refused).toEqual([])
  })

  it('插件沙箱:只删自己的 home 与工作区,不碰整机的兼容软链', () => {
    const r = clearDataPaths({ home: H, desktopFiles: files, tangu: true, role: 'sandbox', envTanguHome: '/sbx/home', forsionHome: '/sbx/home', workspace: '/sbx/workspace', userData: '/sbx/ud' })
    expect(r.remove).toEqual(['/sbx/home', '/sbx/workspace'])
  })

  it('文件夹 Unit:只删本文件夹下的 home/ 与 Forsion/(不看环境变量),桌面那半删本文件夹 app-data 里的壳层文件', () => {
    const dir = mkUnit(join(H, 'Forsion Units', 'A'))
    const r = clearDataPaths(folder(dir))
    expect(r).toMatchObject({
      remove: [join(dir, 'home'), join(dir, 'Forsion'), ...files.map((file) => join(dir, 'app-data', file))],
      refused: [],
    })
    expect(verifyClearTarget(r.targets[0], folder(dir))).toBe('rmdir')
    expect(verifyClearTarget(r.targets[2], folder(dir))).toBe('gone') // 壳层文件本来就没有
  })

  it('软链别名:~/Forsion 指进 Unit 文件夹里,清这台 Unit 不能顺手删掉默认那台的工作区', () => {
    const dir = mkUnit(join(T, 'data', 'U'))
    symlinkSync(join(dir, 'Forsion'), join(H, 'Forsion')) // 默认工作区就是这台 Unit 的 Forsion/
    const r = clearDataPaths(folder(dir))
    expect(r.remove).toEqual([])
    expect(r.refused).toEqual([{ path: join(dir, 'Forsion'), reason: 'overlap', with: join(H, 'Forsion') }])
  })

  it('子目录是软链 / 文件夹被换掉(换成软链或另一个目录)→ 不删', () => {
    const dir = mkUnit(join(H, 'Forsion Units', 'B'))
    const input = folder(dir)
    rmSync(join(dir, 'home'), { recursive: true })
    mkdirSync(join(H, '.forsion'))
    symlinkSync(join(H, '.forsion'), join(dir, 'home'))
    expect(clearDataPaths(input).refused).toEqual([{ path: join(dir, 'home'), reason: 'link' }])
    // 核对之后文件夹被挪走、原地换成指向别处的软链:删之前再核一次就拦下
    const dir2 = mkUnit(join(H, 'Forsion Units', 'C'))
    const in2 = folder(dir2)
    const t2 = clearDataPaths(in2).targets.find((t) => t.path === join(dir2, 'Forsion'))!
    expect(verifyClearTarget(t2, in2)).toBe('rmdir')
    renameSync(dir2, join(T, 'C-moved'))
    symlinkSync(mkUnit(join(T, 'victim')), dir2)
    expect(verifyClearTarget(t2, in2)).toBe('changed') // 跟着软链进去的是另一个目录(身份不对)
    expect(clearDataPaths(in2).refused[0]).toMatchObject({ path: dir2, reason: 'link' })
    // 换成另一个真目录(身份不对)
    rmSync(dir2)
    mkUnit(dir2)
    expect(clearDataPaths(in2).refused[0]).toMatchObject({ path: dir2, reason: 'moved' })
  })

  it('文件夹在默认那台的数据目录里 / 就是家目录的上级 / 碰到别的 Unit / 名册读不出 → 一条都不删', () => {
    const inside = mkUnit(join(H, '.forsion', 'units', 'A'))
    expect(clearDataPaths(folder(inside)).refused.map((r) => r.reason)).toEqual(['overlap', 'overlap'])
    // 文件夹 = 家目录的父目录(home/ 子目录正好就是家目录)
    mkdirSync(join(T, 'Forsion'))
    mkdirSync(join(T, 'app-data'))
    const top = clearDataPaths(folder(T))
    expect(top.remove).toEqual([])
    expect(top.refused).toContainEqual(expect.objectContaining({ path: H, reason: 'overlap' }))
    // 别的 Unit 的文件夹在本 Unit 的 Forsion/ 里
    const host = mkUnit(join(H, 'Forsion Units', 'Host'))
    const nested = mkUnit(join(host, 'Forsion', 'Nested'))
    expect(clearDataPaths(folder(host, { units: reg(nested) })).refused).toEqual([{ path: join(host, 'Forsion'), reason: 'overlap', with: nested }])
    expect(clearDataPaths(folder(host, { units: null })).refused[0].reason).toBe('registry_unreadable')
    expect(clearDataPaths({ ...folder(host), folderDir: undefined }).remove).toEqual([])
  })

  it('旧的开发版位置 ~/.forsion-dev/units 里的老 Unit:照样能清自己的数据', () => {
    const legacy = mkUnit(join(H, '.forsion-dev', 'units', 'Old'))
    expect(clearDataPaths(folder(legacy)).refused).toEqual([])
  })

  it('默认那台照常清:先删 ~/.forsion,兼容软链 ~/.tangu 跟着悬空 —— 照样只删链接、往下删完,不算清理不完整', () => {
    mkdirSync(join(H, '.forsion', 'tangu'), { recursive: true })
    mkdirSync(join(H, 'Forsion', 'Amadeus'), { recursive: true })
    symlinkSync(join(H, '.forsion', 'tangu'), join(H, '.tangu'))
    const outside = join(T, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'x')
    symlinkSync(outside, join(H, 'Tangu')) // 兼容软链指到别处:只删链接,不跟进去
    const ud = join(T, 'ud')
    mkdirSync(ud)
    writeFileSync(join(ud, files[0]), '{}')
    const unit = mkUnit(join(H, 'Forsion Units', 'A')) // 名册里一台不沾边的 Unit
    const input: ClearDataInput = { home: H, desktopFiles: files, tangu: true, desktop: true, role: 'owner', forsionHome: join(H, '.forsion'), workspace: join(H, 'Forsion'), userData: ud, units: reg(unit) }
    const plan = clearDataPaths(input)
    expect(plan.refused).toEqual([])
    expect(plan.targets.map((t) => t.kind)).toEqual(['dir', 'dir', 'link', 'link', 'file', 'absent', 'absent'])
    const results: string[] = []
    for (const t of plan.targets) { // main.ts 的删法:一条一条,删前只核这一条
      const v = verifyClearTarget(t, input)
      results.push(v)
      if (v === 'rmdir') rmSync(t.path, { recursive: true, force: true })
      else if (v === 'unlink') rmSync(t.path, { force: true })
    }
    expect(results).toEqual(['rmdir', 'rmdir', 'unlink', 'unlink', 'unlink', 'gone', 'gone'])
    for (const p of [join(H, '.forsion'), join(H, 'Forsion'), join(ud, files[0])]) expect(existsSync(p)).toBe(false)
    for (const p of [join(H, '.tangu'), join(H, 'Tangu')]) expect(() => lstatSync(p)).toThrow() // 链接本身没了
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true) // 链接指向的东西原样在
    expect(existsSync(unit)).toBe(true)
    // 一开始就悬空的兼容软链(用户手动删过 ~/.forsion)也不挡清理
    symlinkSync(join(H, '.forsion', 'tangu'), join(H, '.tangu'))
    expect(clearDataPaths(input).refused).toEqual([])
  })

  it('删之前目录被换掉(另一个目录 / 换成软链)、或名册变得读不出 → changed(不删,算清理不完整)', () => {
    mkdirSync(join(H, '.forsion'))
    const input: ClearDataInput = { home: H, desktopFiles: files, tangu: true, role: 'owner', forsionHome: join(H, '.forsion'), workspace: join(H, 'Forsion'), userData: '/ud', units: [] }
    const t = clearDataPaths(input).targets[0] as ClearTarget
    expect(verifyClearTarget(t, { ...input, units: null })).toBe('changed')
    // 换成另一个目录:先挪走原目录再在原地新建,两者同时存在,inode 必然不同(Linux 上删完立刻新建常复用同一个 inode 号)
    renameSync(join(H, '.forsion'), join(H, '.forsion-old'))
    mkdirSync(join(H, '.forsion'))
    expect(verifyClearTarget(t, input)).toBe('changed')
    rmSync(join(H, '.forsion'), { recursive: true })
    symlinkSync(join(T), join(H, '.forsion'))
    expect(verifyClearTarget(t, input)).toBe('changed')
    // 计划时还没有、删之前建出来了(工作区):按身份再核一次沾边,不沾边才删
    const w = clearDataPaths(input).targets.find((x) => x.path === join(H, 'Forsion'))!
    expect(w.kind).toBe('absent')
    const inside = mkUnit(join(H, 'Forsion', 'U'))
    expect(verifyClearTarget(w, input)).toBe('rmdir')
    expect(verifyClearTarget(w, { ...input, units: reg(inside) })).toBe('changed')
  })

  /** 默认那台只清数据那一半;home / 工作区是真目录。 */
  const ownerInput = (extra: Partial<ClearDataInput> = {}): ClearDataInput => {
    for (const d of ['.forsion', 'Forsion']) mkdirSync(join(H, d), { recursive: true })
    return { home: H, desktopFiles: files, tangu: true, role: 'owner', forsionHome: join(H, '.forsion'), workspace: join(H, 'Forsion'), userData: join(T, 'ud'), units: [], ...extra }
  }
  /** 绕过计划,直接核某个目录:计划漏拦时删之前也要拦得住。 */
  const verifyDir = (path: string, i: ClearDataInput): string => verifyClearTarget({ path, kind: 'dir', id: dirIdentity(path)!, scope: 'owner' }, i)

  it('默认那台:TANGU_HOME 或工作区就是家目录 / 家目录的上级(含软链别名)→ 一条都不删', () => {
    symlinkSync(T, join(T, 'loop'))
    const cases: Array<[string, Partial<ClearDataInput>]> = [
      [H, { envTanguHome: H }],
      [T, { envTanguHome: T }],
      [join(T, 'loop', 'home'), { envTanguHome: join(T, 'loop', 'home') }],
      [H, { workspace: H }],
    ]
    for (const [path, extra] of cases) {
      const input = ownerInput(extra)
      const plan = clearDataPaths(input)
      expect(plan.remove).toEqual([])
      expect(plan.refused).toContainEqual({ path, reason: 'user_folder', with: H })
      expect(verifyDir(path, input)).toBe('changed')
    }
    // 家目录里面的目录照常
    const inside = ownerInput({ envTanguHome: join(H, '.forsion', 'tangu') })
    mkdirSync(inside.envTanguHome!)
    expect(clearDataPaths(inside).refused).toEqual([])
    expect(verifyDir(inside.envTanguHome!, inside)).toBe('rmdir')
  })

  it('默认那台:TANGU_HOME 就是系统的「文稿」这类目录、或盖住它 → 不删;在它里面的照常删,解不开的系统目录不挡清除', () => {
    const documents = join(H, 'Documents')
    mkdirSync(join(documents, 'data', 'tangu'), { recursive: true })
    symlinkSync(join(T, 'unplugged'), join(H, 'Downloads')) // 指向没插的外接盘
    const userFolders = [documents, join(H, 'Downloads')]
    const at = (envTanguHome: string): ClearDataInput => ownerInput({ envTanguHome, userFolders })
    expect(clearDataPaths(at(documents))).toMatchObject({ remove: [], refused: [{ path: documents, reason: 'user_folder', with: documents }] })
    expect(verifyDir(documents, at(documents))).toBe('changed')
    const library = join(H, 'Library')
    mkdirSync(join(library, 'Application Support'), { recursive: true })
    const above = ownerInput({ envTanguHome: library, userFolders: [join(library, 'Application Support')] })
    expect(clearDataPaths(above).refused).toEqual([{ path: library, reason: 'user_folder', with: join(library, 'Application Support') }])
    expect(verifyDir(library, above)).toBe('changed')
    const own = join(documents, 'data', 'tangu')
    expect(clearDataPaths(at(own)).refused).toEqual([])
    expect(verifyDir(own, at(own))).toBe('rmdir')
  })

  it('默认那台:Unit 被挪进工作区(名册里的旧路径不在了、或那里换成了别的 Unit / 没有标记的目录)→ 不删', () => {
    const units = reg(join(H, 'Forsion Units', 'A'))
    const input = ownerInput({ units })
    const moved = mark(mkUnit(join(H, 'Forsion', '.hidden', 'A')), unitId(0))
    const refused = [{ path: join(H, 'Forsion'), reason: 'unit_inside', with: moved }]
    const expectRefused = (): void => {
      expect(clearDataPaths(input)).toEqual({ remove: [], targets: [], refused })
      expect(verifyDir(join(H, 'Forsion'), input)).toBe('changed')
    }
    expectRefused()
    const old = mkUnit(units[0].path)
    expectRefused()
    mark(old, unitId(7))
    expectRefused()
    writeFileSync(join(old, LOCAL_UNIT_MARKER), '') // 登记处的标记读不出:不知道它还是不是那台
    expectRefused()
    // 原处还是它:工作区里那份是拷贝,按登记的路径算
    mark(old, unitId(0))
    expect(clearDataPaths(input).refused).toEqual([])
  })

  it('默认那台:计划之后 Unit 才被挪进来 → 删之前再核时拦下', () => {
    const at = mark(mkUnit(join(H, 'Forsion Units', 'A')), unitId(0))
    const input = ownerInput({ units: reg(at) })
    const workspace = clearDataPaths(input).targets.find((t) => t.path === input.workspace)!
    expect(verifyClearTarget(workspace, input)).toBe('rmdir')
    renameSync(at, join(H, 'Forsion', 'A'))
    expect(verifyClearTarget(workspace, input)).toBe('changed')
    // 计划时工作区还不存在,之后才建出来
    renameSync(join(H, 'Forsion'), join(T, 'aside'))
    const absent = clearDataPaths(input).targets.find((t) => t.path === input.workspace)!
    expect(absent.kind).toBe('absent')
    renameSync(join(T, 'aside'), join(H, 'Forsion'))
    expect(verifyClearTarget(absent, input)).toBe('changed')
  })

  it('默认那台:要删的目录就在挪走的 Unit 里面 → 不删', () => {
    const moved = mark(mkUnit(join(H, 'Elsewhere', 'A')), unitId(0))
    const home = join(moved, 'home')
    const input = ownerInput({ envTanguHome: home, units: reg(join(H, 'Forsion Units', 'A')) })
    expect(clearDataPaths(input).refused).toEqual([{ path: home, reason: 'unit_inside', with: moved }])
  })

  it('用户已经删掉的 Unit 不挡清除;工作区里没登记的 Unit、指向别处的软链也不算', () => {
    const input = ownerInput({ units: reg(join(H, 'Forsion Units', 'Gone')) })
    mark(mkUnit(join(H, 'Forsion', 'Unlisted')), unitId(5))
    symlinkSync(mark(mkUnit(join(T, 'far')), unitId(0)), join(H, 'Forsion', 'link')) // rm 只删链接,不跟进去
    expect(clearDataPaths(input).refused).toEqual([])
    expect(verifyDir(join(H, 'Forsion'), input)).toBe('rmdir')
  })

  it('登记的路径在要删的目录里、但 Unit 已经删掉,或在没插的外接盘上 → 不挡清除;路径本身是悬空软链 → 说不准,不删', () => {
    symlinkSync(join(T, 'unplugged'), join(H, 'Forsion Units'))
    const at = (path: string): ClearDataInput => ownerInput({ units: reg(path) })
    for (const path of [join(H, '.forsion', 'units', 'Gone'), join(H, 'Forsion Units', 'A')]) {
      expect(clearDataPaths(at(path)).refused).toEqual([])
      expect(verifyDir(join(H, 'Forsion'), at(path))).toBe('rmdir')
      expect(clearDataPaths(folder(mkUnit(join(T, 'Host')), { units: reg(path) })).refused).toEqual([])
    }
    expect(clearDataPaths(at(join(H, 'Forsion Units'))).refused).toContainEqual({ path: join(H, 'Forsion'), reason: 'unverifiable', with: join(H, 'Forsion Units') })
  })

  it('列目录时把真目录报成链接(Windows 上云盘的占位目录)→ 照样进去找', async () => {
    const cloud = join(H, 'Forsion', 'Cloud')
    const input = ownerInput({ units: reg(join(H, 'Forsion Units', 'A')) })
    const moved = mark(mkUnit(join(cloud, 'A')), unitId(0))
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs')>()
      const readdirSync = (path: string, opts: { withFileTypes: true }) => fs.readdirSync(path, opts).map((e) =>
        join(path, e.name) === cloud ? Object.assign(e, { isDirectory: () => false, isSymbolicLink: () => true }) : e)
      return { ...fs, readdirSync }
    })
    try {
      const rules = await import('./clearDataPaths')
      expect(rules.clearDataPaths(input).refused).toEqual([{ path: join(H, 'Forsion'), reason: 'unit_inside', with: moved }])
    } finally { vi.doUnmock('node:fs'); vi.resetModules() }
  })

  it('拒绝时的说明按原因给', () => {
    const key = (...reasons: Array<'user_folder' | 'unit_inside' | 'unverifiable'>): string => clearRefusedTextKey(reasons.map((reason) => ({ path: '/x', reason })))
    expect(key('unit_inside', 'user_folder')).toBe('main.localUnits.clearRefusedUserFolder')
    expect(key('unverifiable', 'unit_inside')).toBe('main.localUnits.clearRefusedUnit')
    expect(key('unverifiable')).toBe('main.localUnits.clearRefused')
  })

  it('有 Unit 下落不明时,要删的目录里有读不出的标记或读不出的子目录 → 说不准,不删;Unit 都在原处就不用找', () => {
    const gone = ownerInput({ units: reg(join(H, 'Forsion Units', 'A')) })
    const here = ownerInput({ units: reg(mark(mkUnit(join(H, 'Forsion Units', 'B')), unitId(0))) })
    const broken = join(H, 'Forsion', 'Broken')
    mkdirSync(broken)
    writeFileSync(join(broken, LOCAL_UNIT_MARKER), '')
    expect(clearDataPaths(gone).refused).toEqual([{ path: join(H, 'Forsion'), reason: 'unverifiable', with: broken }])
    expect(clearDataPaths(here).refused).toEqual([])
    rmSync(broken, { recursive: true })
    if (process.platform === 'win32' || process.getuid?.() === 0) return // 权限位拦不住
    const locked = join(H, 'Forsion', 'Locked')
    mkdirSync(locked)
    chmodSync(locked, 0)
    try {
      expect(clearDataPaths(gone).refused).toEqual([{ path: join(H, 'Forsion'), reason: 'unverifiable', with: locked }])
      expect(clearDataPaths(here).refused).toEqual([])
    } finally { chmodSync(locked, 0o700) }
  })

  it('文件夹 Unit 清自己的数据:别的 Unit 被挪进它的 Forsion/ → 不删', () => {
    const dir = mark(mkUnit(join(H, 'Forsion Units', 'Host')), unitId(9))
    const input = folder(dir, { units: reg(join(H, 'Forsion Units', 'A')) })
    writeFileSync(join(dir, LOCAL_UNIT_MARKER), '') // 自己的标记坏了不影响清自己
    expect(clearDataPaths(input).refused).toEqual([])
    const workspace = clearDataPaths(input).targets.find((t) => t.path === join(dir, 'Forsion'))!
    const moved = mark(mkUnit(join(dir, 'Forsion', 'A')), unitId(0))
    expect(clearDataPaths(input).refused).toEqual([{ path: join(dir, 'Forsion'), reason: 'unit_inside', with: moved }])
    expect(verifyClearTarget(workspace, input)).toBe('changed')
  })

  it('什么都不勾 = 什么都不删', () => {
    expect(clearDataPaths({ home: H, desktopFiles: files, tangu: false, desktop: false, role: 'owner', forsionHome: '/a', workspace: '/b', userData: '/c', units: [] })).toEqual({ remove: [], targets: [], refused: [] })
  })
})
