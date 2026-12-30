/**
 * 个人(默认那台)的运行记录:组织那份据此知道个人没开着,切过去时马上拉起,不用先等它应。
 * 放在默认那台的 userData(名册旁边)。无 Electron 依赖,vitest 直测。
 *
 * 只有两种情形算「没开着」:记录写明已经退出,或者记录里的进程不在了。没有记录、读不出、写坏了、
 * 进程号还活着(哪怕已经被别的程序占用)都当在跑,先等它应。
 * 判错也起不了第二份:新起的进程拿不到单实例锁,会把参数交给已在跑的那份再退出。
 */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pidAlive, writeAtomicSync } from './localUnits'

const FILE = 'owner-run.json'
const read = (dir: string): { pid?: unknown; exited?: unknown } | null => {
  try { return JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as { pid?: unknown } | null } catch { return null }
}
const write = (dir: string, record: object): void => writeAtomicSync(join(dir, FILE), JSON.stringify(record), undefined, 0o600)

/** 拿到单实例锁以后调。写不进就删掉上一次的:没有记录 = 不知道,旧的「已退出」却会骗人。 */
export function markOwnerRunning(dir: string, pid = process.pid): void {
  try { write(dir, { pid }) } catch { try { rmSync(join(dir, FILE), { force: true }) } catch { /* 旧记录可能留下:那就多起一次,拿不到锁的那份会退出 */ } }
}
/** 进程退出时调(同步)。记录已经是别的进程的就不动。 */
export function markOwnerExited(dir: string, pid = process.pid): void {
  if (read(dir)?.pid !== pid) return
  try { write(dir, { pid, exited: true }) } catch { /* 留着原来的:进程没了照样判得出 */ }
}
export function ownerStopped(dir: string, alive: (pid: number) => boolean = pidAlive): boolean {
  const r = read(dir)
  if (typeof r?.pid !== 'number' || !Number.isSafeInteger(r.pid) || r.pid <= 0) return false
  return r.exited === true || !alive(r.pid)
}
