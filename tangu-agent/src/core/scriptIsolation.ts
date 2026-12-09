/**
 * 多账号模式(core/accountScope.ts)下插件脚本换成单独的系统用户跑。services/pluginScripts.ts 按这里的规矩开关账号文件夹;
 * 账号打开时(开户 / 淘汰后重开)的收口在 adapters/standalone/multiAccountSqliteHost.ts 的 dbFor。
 *
 * 开关:真实环境变量 `TANGU_SCRIPT_ISOLATION`,宿主在部署里放了设备凭据之类脚本不许读的东西时设成 `required`。
 *  - 没设 / 空 = 关:行为照旧(开发机、CI)。
 *  - `required`:脚本一律以 `TANGU_SCRIPT_UID` / `TANGU_SCRIPT_GID`(缺省都是 65534)跑;引擎换不了用户(不是 Linux、不是 root、
 *    缺下面几项能力)就拒绝跑脚本,绝不以引擎自己的身份跑。
 *  - 其余值:当配置错误,同样拒绝(不当成关)。uid / gid 不是 1–2147483647 的整数也拒绝。
 *  每次跑脚本现读,改了不用重启。
 *
 * required 时引擎要有的 Linux 能力:CAP_SETUID / CAP_SETGID(换用户)、CAP_CHOWN(把临时目录交给脚本用户、把文件夹的组改成脚本组)、
 * CAP_KILL(超时 / 中止时结束脚本用户的进程)、CAP_DAC_OVERRIDE(脚本建的 0700 目录和 0600 文件,引擎照样要能量临时目录、删临时目录、
 * 扫链接、让 Agent 读写)。脚本进程本身换用户时能力全清。
 *
 * 一次运行(services/pluginScripts.ts,在「一次一个」的队列里):
 *  1. 结束脚本用户名下所有残留进程(脚本用户是专用的:上一次脚本脱离进程组的子孙进程不许活到下一个账号打开时)。
 *  2. 本进程第一次跑:把 accounts/ 下每个账号文件夹顶层收成 0700(上次引擎跑到一半退出、没收回的)。
 *  3. 临时目录(刚建的那次)交给脚本用户,0700;`.scratch` 本身 0711(只能穿过、看不到别的运行)。
 *  4. 开账号文件夹:删掉脚本上次占进来的 `state.db*` 名字,账号库 `state.db*` 收成 0600;其余条目组改成脚本组、目录 g+rwx、文件 g+rw(去掉 setuid / setgid),
 *     顶层的 `state.db*` 和 `.scratch` 不碰;最后才把顶层改成「组 = 脚本组、01770」(组可进可写,粘滞位让脚本删不了、改不了名
 *     不是它自己的条目,比如账号库)。
 *     遍历一律 lstat、不跟随软链,改属主 / 权限用 O_NOFOLLOW 打开后的 fd(打开的必须还是 lstat 看到的那个);链接数 >1 的文件不碰
 *     (别人放个硬链接就能让 root 去改凭据文件的权限)。遍历时顶层还是 0700、脚本用户的进程已经清光,没人能在里面调包。
 *  5. 跑完(finally):顶层收回 0700、属主是引擎自己;再清一遍脚本用户的进程。收不回的记下来,下一次跑脚本前先收,收不回就拒绝跑。
 * 同一时刻只有一个账号对脚本用户开着(脚本整个引擎一次一个)。
 *
 * 部署要求:脚本用户得能穿过引擎根目录与它的上级(o+x),读得到插件包(目录 o+rx、文件 o+r);这个 uid 不能给别的服务用
 * 引擎根和 accounts/ 只给它「穿过」,根里别的东西对组和其他人全关(closeEngineLevelPaths:宿主启动时、每次跑脚本前)。
 * (每次跑脚本前后都会结束它名下的所有进程)。
 * ⚠️ 残余:所有账号共用一个脚本用户,/tmp 这类谁都能写的地方仍是两次运行之间的通道(脚本在一个账号里读到的东西可以留到下一个账号的运行里)。
 */
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmdirSync, type Stats, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { accountHome, engineRoot, isValidAccountId } from './accountScope.js';

export const SCRIPT_ISOLATION_ENV = 'TANGU_SCRIPT_ISOLATION';
export const SCRIPT_UID_ENV = 'TANGU_SCRIPT_UID';
export const SCRIPT_GID_ENV = 'TANGU_SCRIPT_GID';
export const DEFAULT_SCRIPT_ID = 65534;
/** spawn 的 uid / gid 只收 int32。 */
const MAX_ID = 2_147_483_647;

/** 给模型 / 用户看的英文原因(services/pluginScripts.ts 转成 PluginScriptError)。 */
export class ScriptIsolationError extends Error {
  constructor(message: string) { super(message); this.name = 'ScriptIsolationError'; }
}

export interface ScriptUser { uid: number; gid: number }

export type ScriptIsolationMode = 'off' | 'required' | 'invalid';
export function scriptIsolationMode(): ScriptIsolationMode {
  const v = process.env[SCRIPT_ISOLATION_ENV];
  if (v === undefined || v === '') return 'off';
  return v === 'required' ? 'required' : 'invalid';
}

function parseId(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return DEFAULT_SCRIPT_ID;
  const n = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= MAX_ID)) throw new ScriptIsolationError(`Plugin scripts are disabled: ${name} must be a whole number from 1 to ${MAX_ID} (never 0).`);
  return n;
}

// ── 这台机器能不能换用户(测试可以替换)────────────────────────────────────────────────────────
const CAPS: ReadonlyArray<[string, number]> = [['CAP_CHOWN', 0], ['CAP_DAC_OVERRIDE', 1], ['CAP_KILL', 5], ['CAP_SETGID', 6], ['CAP_SETUID', 7]];

export interface ScriptIsolationHost {
  /** 引擎以 root 跑。 */
  root(): boolean;
  /** 为什么换不了用户;能换 → null。 */
  cannotSwitch(): string | null;
  /** 结束这个 uid 名下的全部进程;结束不完就抛。 */
  reap(uid: number): void;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** /proc/<pid>/status 里的状态和真实 / 有效 / 保存的 uid;认不出来 → null(调用方当「不知道」,不当「不是它」)。 */
export function parseProcStatus(text: string): { state: string; uids: number[] } | null {
  const state = /^State:\s*(\S)/m.exec(text)?.[1];
  const ids = /^Uid:\s*(\d+)\s+(\d+)\s+(\d+)/m.exec(text);
  if (!state || !ids) return null;
  return { state, uids: [Number(ids[1]), Number(ids[2]), Number(ids[3])] };
}

const CAP_SYS_PTRACE = 19;

/**
 * /proc 能不能看到所有进程:/proc 挂了 hidepid(别的用户的进程看不见),引擎又没有 CAP_SYS_PTRACE,扫 /proc 就可能漏掉
 * 还活着的脚本进程 → 返回原因(调用方拒跑);看得见 → null。mountinfo 里找不到 /proc 的 proc 挂载也当看不见。
 * mountinfo 一行:`<id> <parent> <maj:min> <root> <挂载点> <挂载选项> [可选字段…] - <类型> <来源> <超级块选项>`。
 */
export function processVisibilityProblem(mountinfo: string, capEff: bigint): string | null {
  let found = false;
  let hidden = false;
  for (const line of mountinfo.split('\n')) {
    const [left, right] = line.split(' - ');
    if (!left || right === undefined) continue;
    const l = left.split(' ');
    const r = right.split(' ');
    if (l[4] !== '/proc' || r[0] !== 'proc') continue;
    found = true;
    for (const opt of `${l[5] ?? ''},${r[2] ?? ''}`.split(',')) {
      const m = /^hidepid=(.+)$/.exec(opt.trim());
      if (m && m[1] !== '0' && m[1] !== 'off') hidden = true;
    }
  }
  if (!found) return 'the engine cannot find the /proc mount to check for leftover script processes';
  if (hidden && !(capEff & (1n << BigInt(CAP_SYS_PTRACE)))) {
    return '/proc is mounted with hidepid and the engine lacks CAP_SYS_PTRACE, so it cannot see every leftover script process';
  }
  return null;
}

function readCapEff(): bigint | null {
  try {
    const m = /^CapEff:\s*([0-9a-f]+)/im.exec(readFileSync('/proc/self/status', 'utf8'));
    return m ? BigInt(`0x${m[1]}`) : null;
  } catch { return null; }
}

/** 引擎在这台机器上看不看得到所有进程(见 processVisibilityProblem);读不出 mountinfo / 能力 → 当看不到。 */
function procVisibilityProblem(): string | null {
  const eff = readCapEff();
  if (eff === null) return 'the engine cannot read its own capabilities';
  let mountinfo: string;
  try { mountinfo = readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return 'the engine cannot read /proc/self/mountinfo'; }
  return processVisibilityProblem(mountinfo, eff);
}

const gone = (e: unknown): boolean => ['ENOENT', 'ESRCH'].includes(String((e as NodeJS.ErrnoException)?.code));

/** 这个进程(线程组)还有没有活着的线程:组长是僵尸、别的线程还在跑也算活着。 */
function groupAlive(pid: string, leaderState: string): boolean {
  if (leaderState !== 'Z' && leaderState !== 'X') return true;
  let tids: string[];
  try { tids = readdirSync(`/proc/${pid}/task`); } catch (e) { if (gone(e)) return false; throw e; }
  for (const tid of tids) {
    let text: string;
    try { text = readFileSync(`/proc/${pid}/task/${tid}/status`, 'utf8'); } catch (e) { if (gone(e)) continue; throw e; }
    const st = parseProcStatus(text);
    if (!st) throw new ScriptIsolationError(`cannot read the state of process ${pid}`);
    if (st.state !== 'Z' && st.state !== 'X') return true;
  }
  return false;
}

/**
 * 扫 /proc,真实 / 有效 / 保存的 uid 有一个是它就 SIGKILL,扫到一个都没有为止(进程刚 fork 出来的下一轮再杀)。只剩僵尸的不算。
 * 读不出 / 认不出某个进程的状态 → 抛(不当成「没有」:root 这一侧的遍历靠这一步保证没人能在账号文件夹里调包)。
 */
function reapUid(uid: number): void {
  if (uid === 0 || uid === process.getuid?.()) throw new ScriptIsolationError('refusing to end processes of the engine\'s own user');
  const hidden = procVisibilityProblem();
  if (hidden) throw new ScriptIsolationError(hidden);
  for (let round = 0; round < 50; round++) {
    let alive = 0;
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
      let text: string;
      try { text = readFileSync(`/proc/${name}/status`, 'utf8'); } catch (e) { if (gone(e)) continue; throw e; }
      const st = parseProcStatus(text);
      if (!st) throw new ScriptIsolationError(`cannot read the owner of process ${name}`);
      if (!st.uids.includes(uid) || !groupAlive(name, st.state)) continue;
      alive++;
      try { process.kill(Number(name), 'SIGKILL'); } catch { /* 已经没了 */ }
    }
    if (!alive) return;
    sleepSync(20);
  }
  throw new ScriptIsolationError(`processes of the script user (uid ${uid}) are still running`);
}

const realHost: ScriptIsolationHost = {
  root: () => typeof process.geteuid === 'function' && process.geteuid() === 0,
  cannotSwitch: () => {
    if (process.platform !== 'linux') return 'running scripts as a separate user is supported only on Linux hosts';
    if (!realHost.root()) return 'the engine is not running as root';
    const eff = readCapEff();
    if (eff === null) return 'the engine cannot read its own capabilities';
    const missing = CAPS.filter(([, bit]) => !(eff & (1n << BigInt(bit)))).map(([n]) => n);
    if (missing.length) return `the engine lacks ${missing.join(', ')}`;
    return procVisibilityProblem();
  },
  reap: reapUid,
};
let host: ScriptIsolationHost = realHost;

/** 测试用:替换「是不是 root / 能不能换用户 / 怎么清进程」;传 null 复原。 */
export function setScriptIsolationHostForTest(over: Partial<ScriptIsolationHost> | null): void {
  host = over ? { ...realHost, ...over } : realHost;
}

/**
 * 这次跑脚本要不要换用户、换成谁:关 → null;required 且换得了 → 脚本用户;其余抛 ScriptIsolationError(英文,说清为什么不跑)。
 */
export function resolveScriptUser(): ScriptUser | null {
  const mode = scriptIsolationMode();
  if (mode === 'off') return null;
  if (mode === 'invalid') throw new ScriptIsolationError(`Plugin scripts are disabled: ${SCRIPT_ISOLATION_ENV} must be "required" or unset.`);
  const user = { uid: parseId(SCRIPT_UID_ENV), gid: parseId(SCRIPT_GID_ENV) };
  const why = host.cannotSwitch();
  if (why) throw new ScriptIsolationError(`Plugin scripts are disabled on this engine: they must run as a separate system user, but ${why}.`);
  return user;
}

export function reapScriptUser(user: ScriptUser): void {
  host.reap(user.uid);
}

// ── 改属主 / 权限:只经 O_NOFOLLOW 打开的 fd ────────────────────────────────────────────────────
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;
const MAX_ENTRIES = 500_000;
const TOP_CLOSED = 0o700;
/** 组可进可写;粘滞位:组里的人删不了、改不了名不是自己的条目(state.db*、.scratch 都是引擎的)。 */
const TOP_OPEN = 0o1770;
const SPECIAL_BITS = 0o6000;

const engineIds = (): ScriptUser => ({ uid: process.getuid!(), gid: process.getgid!() });
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;
const isDbFile = (name: string): boolean => name.startsWith('state.db');

/** 不跟链打开 p,确认还是 lstat 看到的那一个(同设备、同 inode、同类型),把 fd 交给 fn;换了人 / 打不开就抛。 */
function withEntry(p: string, seen: Stats, fn: (fd: number, st: Stats) => void): void {
  const fd = openSync(p, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (seen.isDirectory() ? O_DIRECTORY : 0));
  try {
    const st = fstatSync(fd);
    if (st.dev !== seen.dev || st.ino !== seen.ino || st.isDirectory() !== seen.isDirectory() || st.isFile() !== seen.isFile()) {
      throw new Error(`${p} changed while it was being prepared`);
    }
    fn(fd, st);
  } finally {
    closeSync(fd);
  }
}

function setOwnerMode(fd: number, st: Stats, uid: number, gid: number, mode: number): void {
  if (st.uid !== uid || st.gid !== gid) fchownSync(fd, uid, gid); // 先改属主(会清 setuid 位),再定权限
  if ((st.mode & 0o7777) !== mode || st.uid !== uid || st.gid !== gid) fchmodSync(fd, mode);
}

/** 目录 p(不是软链)改成「属主 = 引擎、组 = gid、mode」。不存在 → false;不是目录 → 抛。 */
function setDir(p: string, gid: number, mode: number): boolean {
  let seen: Stats;
  try { seen = lstatSync(p); } catch (e) { if (codeOf(e) === 'ENOENT') return false; throw e; }
  if (!seen.isDirectory()) throw new Error(`${p} is not a directory`);
  const me = engineIds();
  withEntry(p, seen, (fd, st) => setOwnerMode(fd, st, me.uid, gid, mode));
  return true;
}

/**
 * 顶层 state.db* 里脚本放进来的东西:删掉。运行期间顶层组可写,粘滞位只护得住已有的名字 —— 脚本可以抢先占一个还没有的库旁文件名
 * (比如放个 state.db-journal 软链 / 目录),等 SQLite 以 root 去开。只删属主是脚本用户的条目(lstat 看,软链只删链接本身);
 * 属主是引擎或别人的一律不碰(哪怕是目录、名字不是 -wal / -shm / -journal),state.db 本身也不碰。脚本用户的目录往里删时同样只删它的东西,
 * 里面有别人的条目就把那一支留着。只在脚本队列里、脚本用户的进程已清光、顶层已关上时调(开账号文件夹之前、跑完)。
 */
export function dropForeignDbEntries(home: string, scriptUid: number): void {
  let names: string[];
  try { names = readdirSync(home); } catch (e) { if (codeOf(e) === 'ENOENT') return; throw e; }
  for (const name of names) {
    if (!isDbFile(name) || name === 'state.db') continue;
    const p = join(home, name);
    if (removeOwnedBy(p, scriptUid)) console.warn(`[tangu] multi-account: removed ${p}, which a plugin script created`);
  }
}

/** 删掉 p(不跟链):只删属主是 uid 的;目录先删里面属于它的,删空了才删目录。全删掉 → true。 */
function removeOwnedBy(p: string, uid: number): boolean {
  let seen: Stats;
  try { seen = lstatSync(p); } catch (e) { if (codeOf(e) === 'ENOENT') return true; throw e; }
  if (seen.uid !== uid) return false;
  if (seen.isDirectory()) {
    let all = true;
    for (const n of readdirSync(p)) if (!removeOwnedBy(join(p, n), uid)) all = false;
    if (!all) return false;
    rmdirSync(p);
    return true;
  }
  unlinkSync(p);
  return true;
}

/** 账号库文件(顶层 state.db* 里的普通文件)收成 0600、属主是引擎。有别的硬链接 → 抛。 */
function secureDbFiles(home: string): void {
  const me = engineIds();
  for (const name of readdirSync(home)) {
    if (!isDbFile(name)) continue;
    const p = join(home, name);
    let seen: Stats;
    try { seen = lstatSync(p); } catch { continue; }
    if (!seen.isFile()) continue;
    if (seen.nlink > 1) throw new Error(`${p} has other hard links`);
    withEntry(p, seen, (fd, st) => setOwnerMode(fd, st, me.uid, me.gid, 0o600));
  }
}

/**
 * 账号打开时(开户、淘汰后重开):root 跑时把账号文件夹顶层收成 0700、属主是引擎,账号库文件收成 0600。
 * 覆盖改动前建的文件夹,也覆盖脚本跑到一半引擎退出、没来得及收回的。不是 root → 什么都不做。
 * 失败:开关开着(或值不对)时抛(这次打开失败,不带着开着的文件夹往下走);关着只记一条警告。
 */
export function lockAccountHome(id: string): void {
  if (!host.root()) return;
  try {
    const home = accountHome(id);
    if (setDir(home, engineIds().gid, TOP_CLOSED)) secureDbFiles(home);
  } catch (e) {
    const msg = `multi-account: cannot close the folder of account ${id} to plugin scripts: ${(e as Error)?.message || e}`;
    if (scriptIsolationMode() !== 'off') throw new Error(msg);
    console.warn(`[tangu] ${msg}`);
  }
}

/** 引擎根里必须是普通文件的名字:这里出现软链 → 拒绝(SQLite / dotenv 会跟着它走)。 */
const PRIVATE_FILES = /^(?:session-owners\.db(?:-.+)?|\.env)$/;

/**
 * 引擎根(core/accountScope.ts 头注释那份清单)在脚本换用户跑时的样子:脚本用户要穿过引擎根和 accounts/ 才能进自己的账号文件夹,
 * 所以这两层对组和其他人只留「穿过」(去掉读写、补上 x —— umask 077 建出来的 0700 也能穿过),根里其余的一切
 * (session-owners.db*、.env、account-state/、.host-backup/、单人模式留下的 state.db…)对组和其他人全关。
 * 宿主启动时(打开 session-owners.db 之前和之后各一次)、每次跑脚本之前调。只改权限、不改属主;按 O_NOFOLLOW 打开的 fd 改,
 * 不跟随软链(PRIVATE_FILES 名下是软链 → 抛),有别的硬链接的文件 → 抛。TANGU_HOME 本身是软链(管理员指到别处)是支持的:按真实路径收。
 * 隔离关着(没有单独的脚本用户)或 Windows:什么都不做。开着时失败就抛(启动失败 / 这次不跑脚本),不带着能被列出的根往下走。
 */
export function closeEngineLevelPaths(root: string = engineRoot()): void {
  if (process.platform === 'win32' || scriptIsolationMode() === 'off') return;
  try {
    const top = realpathSync(root);
    mkdirSync(join(top, 'accounts'), { recursive: true, mode: 0o711 });
    for (const dir of [top, join(top, 'accounts')]) {
      const seen = lstatSync(dir);
      if (!seen.isDirectory()) throw new Error(`${dir} is not a directory`);
      withEntry(dir, seen, (fd, st) => { const mode = st.mode & 0o7777, next = (mode & ~0o066) | 0o001; if (next !== mode) fchmodSync(fd, next); });
    }
    for (const name of readdirSync(top)) {
      if (name === 'accounts') continue;
      const p = join(top, name);
      let seen: Stats;
      try { seen = lstatSync(p); } catch (e) { if (codeOf(e) === 'ENOENT') continue; throw e; }
      if (seen.isSymbolicLink()) { if (PRIVATE_FILES.test(name)) throw new Error(`${p} is a link`); continue; }
      if (!seen.isFile() && !seen.isDirectory()) continue;
      if (seen.isFile() && seen.nlink > 1) throw new Error(`${p} has other hard links`);
      withEntry(p, seen, (fd, st) => { const mode = st.mode & 0o7777; if (mode & 0o077) fchmodSync(fd, mode & ~0o077); });
    }
  } catch (e) {
    throw new Error(`multi-account: cannot close the engine folder to plugin scripts: ${(e as Error)?.message || e}`);
  }
}

/** 引擎级的私有文件(session-owners.db)在 SQLite 打开之前以 0600 建好:不是普通文件(软链…)/ 有别的硬链接 → 抛。隔离关着 / Windows:不管。 */
export function preparePrivateFile(p: string): void {
  if (process.platform === 'win32' || scriptIsolationMode() === 'off') return;
  const fd = openSync(p, constants.O_RDWR | constants.O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${p} is not a regular file`);
    if (st.nlink > 1) throw new Error(`${p} has other hard links`);
    if (st.mode & 0o077) fchmodSync(fd, st.mode & 0o7777 & ~0o077);
  } finally {
    closeSync(fd);
  }
}

/** accounts/ 下每个账号文件夹的顶层收成 0700(本进程第一次跑脚本前)。不是目录的条目跳过(那种账号也打不开)。失败就抛。 */
export function lockAllAccountHomes(): void {
  let names: string[];
  try { names = readdirSync(join(engineRoot(), 'accounts')); } catch (e) { if (codeOf(e) === 'ENOENT') return; throw e; }
  const gid = engineIds().gid;
  for (const id of names) {
    if (!isValidAccountId(id)) continue;
    const home = accountHome(id);
    try { if (!lstatSync(home).isDirectory()) continue; } catch (e) { if (codeOf(e) === 'ENOENT') continue; throw e; }
    setDir(home, gid, TOP_CLOSED);
  }
}

/** 这一轮的临时目录交给脚本用户(只在刚建出来、还没有脚本碰过的时候调):`.scratch` 0711 属引擎,各目录 0700 属脚本用户。 */
export function handScratchToScriptUser(scratchParent: string, dirs: string[], user: ScriptUser): void {
  setDir(scratchParent, engineIds().gid, 0o711);
  for (const d of dirs) {
    const seen = lstatSync(d);
    if (!seen.isDirectory()) throw new Error(`${d} is not a directory`);
    withEntry(d, seen, (fd, st) => setOwnerMode(fd, st, user.uid, user.gid, 0o700));
  }
}

/** 一个条目给脚本组开权限:组 = 脚本组,加 bits;文件去掉 setuid / setgid。打开后发现有了别的硬链接 → 不碰。 */
function grantEntry(p: string, seen: Stats, gid: number, bits: number): void {
  const special = seen.isFile() && (seen.mode & SPECIAL_BITS) !== 0;
  if (!special && seen.gid === gid && (seen.mode & bits) === bits) return; // 上次已经开过
  try {
    withEntry(p, seen, (fd, st) => {
      if (st.isFile() && st.nlink > 1) {
        if (special) throw new Error(`${p} has setuid / setgid bits and other hard links`);
        return;
      }
      const mode = st.isFile() ? (st.mode & 0o777) | bits : (st.mode & 0o7777) | bits;
      if (st.gid !== gid) fchownSync(fd, st.uid, gid);
      if ((st.mode & 0o7777) !== mode || st.gid !== gid) fchmodSync(fd, mode);
    });
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return; // 引擎的另一轮刚删掉
    if (special) throw e; // 去不掉 setuid / setgid 就不开
    console.warn(`[tangu] multi-account: could not open ${p} to plugin scripts: ${(e as Error)?.message || e}`);
  }
}

/**
 * 跑脚本前开这个账号的文件夹(文件头第 4 步)。scratchName = 顶层临时目录的名字(不碰)。
 * 先确认顶层是关着的(0700),组权限都改完了才开顶层:改的过程中脚本用户进不来。
 */
export function openAccountToScripts(home: string, user: ScriptUser, scratchName: string): void {
  setDir(home, engineIds().gid, TOP_CLOSED);
  dropForeignDbEntries(home, user.uid);
  secureDbFiles(home);
  let count = 0;
  const stack: Array<{ dir: string; top: boolean }> = [{ dir: home, top: true }];
  while (stack.length) {
    const { dir, top } = stack.pop()!;
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (++count > MAX_ENTRIES) throw new ScriptIsolationError('The account folder has too many files to open to plugin scripts.');
      if (top && (name === scratchName || isDbFile(name))) continue;
      const p = join(dir, name);
      let seen: Stats;
      try { seen = lstatSync(p); } catch { continue; }
      if (seen.isDirectory()) {
        if (seen.uid !== user.uid) grantEntry(p, seen, user.gid, 0o070);
        stack.push({ dir: p, top: false });
      } else if (seen.isFile()) {
        const special = (seen.mode & SPECIAL_BITS) !== 0;
        if (seen.nlink > 1) {
          if (special && seen.uid !== user.uid) throw new ScriptIsolationError(`Cannot open the account folder to plugin scripts: ${p} has setuid / setgid bits and other hard links.`);
          continue;
        }
        if (seen.uid !== user.uid) grantEntry(p, seen, user.gid, 0o060);
      }
      // 软链、设备、管道、套接字:不碰
    }
  }
  setDir(home, user.gid, TOP_OPEN);
}

/** 跑完关上:顶层收回 0700、属主 / 组都是引擎。失败就抛(调用方记下来,下次跑脚本前再收)。 */
export function closeAccountToScripts(home: string): void {
  setDir(home, engineIds().gid, TOP_CLOSED);
}
