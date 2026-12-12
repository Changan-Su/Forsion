/**
 * 卡三 §7(D7,12-09):「我的资料」交给新同步的 Human 库之后,宿主记下最低能跟上的 Forsion Extend 版本,
 * 之后按这次实际装载、验签通过的 Extend 版本放闸:低于它(或这次没装上 Extend)时,
 * - 给旧的账号级内容同步的 contentSync.roots() 回空(只去掉 human 根不够:Extend 会退到 prefix '' 的工作区根,在工作区里拉出 human/… 再写同一份云端文件;
 *   没有根就 Content root unavailable,什么都写不了);
 * - 拒绝旧的 claim / changed(它们会改写引擎里 human 那一位);
 * - 拒绝按根认领(ownership.set)把 human 从新同步改回去。
 * 代价:降级后的老 Extend 旧同步整个不跑(它到这时只剩 human 一类)。发版说明要写最低可回退版本。
 *
 * 记录 = forsionHome/legacy-human-retired.json `{version:1, minExtend, at}`,设备级(human/ 是这台设备的一个文件夹,不分账号)。
 * 只升不降;读不出 = 按闸着处理(不知道最低版本 = 不放旧同步写)。写:临时文件 + fsync + rename + fsync 目录。
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cmpVersion } from '../../tangu-agent/src/contracts/lenientVersion'

export const LEGACY_HUMAN_RECORD = 'legacy-human-retired.json'
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

type Record = { minExtend: string; at: number }
/** null = 没有记录;'unreadable' = 有但读不懂。 */
function readRecord(file: string): Record | null | 'unreadable' {
  // 只有路径本身不存在才算没有记录:悬空的链接、不是普通文件,都算读不懂(按闸着处理,Codex 评审)
  try { if (!lstatSync(file).isFile()) return 'unreadable' } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : 'unreadable' }
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch { return 'unreadable' }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && v.version === 1 && typeof v.minExtend === 'string' && VERSION.test(v.minExtend) && Number.isSafeInteger(v.at)) return { minExtend: v.minExtend, at: v.at }
  } catch { /* 下面按读不懂 */ }
  return 'unreadable'
}
function durableWrite(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  const fd = openSync(temp, 'w', 0o600)
  try { writeSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temp, file)
  try { const dir = openSync(dirname(file), 'r'); try { fsyncSync(dir) } finally { closeSync(dir) } } catch { /* Windows 打不开目录:rename 已经落了 */ }
}

export interface LegacyHumanGate {
  /** 装载 Extend 时(验签通过、register 之前)记下这次实际装载的版本;没装上 = null。 */
  setLoadedExtend(version: string | null): void
  /** 新 Extend 发布 Human 库之前调。minExtend 不合法、高于这次装载的版本(把自己也闸住)、旧记录读不懂都抛;只升不降。 */
  retire(o: { minExtend: string }): Promise<void>
  /** true = 旧的账号级内容同步不许碰 human(有记录且这次装载的 Extend 低于最低版本 / 没装上;记录读不懂也算)。 */
  blocked(): boolean
}

export function createLegacyHumanGate(dir: () => string, now: () => number = Date.now): LegacyHumanGate {
  let loaded: string | null = null
  const file = (): string => join(dir(), LEGACY_HUMAN_RECORD)
  return {
    setLoadedExtend(version) { loaded = typeof version === 'string' && version ? version : null },
    async retire({ minExtend }) {
      if (typeof minExtend !== 'string' || !VERSION.test(minExtend)) throw Error('invalid_min_extend')
      if (loaded === null || cmpVersion(loaded, minExtend) < 0) throw Error('min_extend_above_loaded')
      const cur = readRecord(file())
      if (cur === 'unreadable') throw Error('legacy_human_record_unreadable')
      if (cur && cmpVersion(cur.minExtend, minExtend) >= 0) return
      durableWrite(file(), JSON.stringify({ version: 1, minExtend, at: now() }))
    },
    blocked() {
      const cur = readRecord(file())
      if (cur === null) return false
      if (cur === 'unreadable') return true
      return loaded === null || cmpVersion(loaded, cur.minExtend) < 0
    },
  }
}

/** 旧的账号级内容同步那几个口子套上闸(main.ts 用)。roots 闸着回空;claim / changed 闸着抛 extend_too_old,参数原样转过去。 */
export function gateLegacyContentSync<T, C extends (...a: any[]) => Promise<void>, H extends (...a: any[]) => Promise<void>>(
  gate: Pick<LegacyHumanGate, 'blocked'>, readConfig: () => Promise<T>,
  roots: (config: T) => Array<{ prefix: string; root: string }>, legacy: { claim: C; changed: H },
): { roots(): Promise<Array<{ prefix: string; root: string }>>; claim: C; changed: H } {
  const shut = (): void => { if (gate.blocked()) throw Error('extend_too_old') }
  return {
    async roots() {
      if (gate.blocked()) return []
      const config = await readConfig()
      // 等配置时版本闸可能已关。复核后同步建目录并返回,中间不再让出执行权。
      return gate.blocked() ? [] : roots(config)
    },
    claim: (async (...a: Parameters<C>) => { shut(); return legacy.claim(...a) }) as C,
    changed: (async (...a: Parameters<H>) => { shut(); return legacy.changed(...a) }) as H,
  }
}
