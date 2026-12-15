import { SETTINGS_SYNC_SHADOW } from '../contracts/forsionAccount.js';
import { settingsAccountDir } from './settingsAccountPartition.js';
/** Account-scoped agent files. Network I/O never holds the synchronous local write lock. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { deps } from '../seams/runtime.js';
import { agentsDir, humanDir, isUserMdTemplate, tanguHome, userMdFile } from '../core/tanguHome.js';
import { phoneMode } from '../core/phoneMode.js';
import { HUMAN_SYNC_FILES, mirrorLegacyHuman } from '../agents/humanFolder.js';
import { mergePortrait } from '../agents/humanPortrait.js';
import { getDeviceId } from '../core/deviceId.js';
import { getAgent, listAgents, parseAgentConfig, trashAgent, resolveMemorySlug, type NormalAgentDef } from '../agents/agentRegistry.js';
import { diff3Merge } from 'node-diff3';
import { splitLogBlocks, mergeBlocks, mergeLogHeaders } from './memorySync.js';
import { migrateScheduleFile } from './agentSchedule.js';
import { parseSyncShadow, type SyncShadowEntry } from '../contracts/agentSyncShadow.js';
import { agentSlugLocalOnly, isReadableSettingsDb, isSettingsContentPath, logText, mergeAgentSyncContent, mergeSettingsDb, neverConflictCopy, serializeTombstones, SETTINGS_MAX_BYTES, type AgentMergeDeps } from '../contracts/agentSyncRules.js';
import { AgentFileConflictError, type AgentFilesBrain, type AgentFileMeta, type AgentFileContent } from '../seams/cloudBrain.js';
import { personaCloudHolds } from '../agents/personaCloud.js';
import { AGENT_SYNC_SEALED, agentSyncDefault, agentSyncPermission, agentSyncIdentity, agentSyncScope, captureAgentSyncDefault, captureAgentSyncPermission, agentSyncOperationSignal, agentSyncConsentSignal, agentSyncDefaultSignal, pendingAgentRemovals, clearAgentRemoval, contentSyncOwnership } from './cloudSyncAccount.js';
import { agentSyncDir, assertSyncPath, atomicSyncWrite, conflictCopyName, isConflictCopyPath, isSettingsPath, isWidgetDataPath, readSyncBytes, validSyncPath, validSyncSlug } from './agentSyncPaths.js';
import { ledger } from './telemetryLedger.js';
import { createLocalMemoryStore } from '../adapters/standalone/localMemoryBrain.js';
import { createMemoryRepository, withMemoryDirectoryLock, type MemoryTombstone } from './memoryRepository.js';
import { isUntouchedCalendarSeed } from '../contracts/dbRowMerge.js';
import { expirePhoneHumanOriginals, savePhoneHumanOriginals, type Original } from './phoneHumanRecovery.js';
import { ensureHumanWriteLedger, issueHumanWriteTicket, markHumanWriteLedgerComplete, settleHumanWriteTickets, type HumanWriteOp } from './humanWriteTickets.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_INLINE_BASE = 1024 * 1024;
const TOMBSTONES = '.memory-tombstones.json';
const TEXT_EXTS = new Set(['.md', '.toml', '.txt', '.json', '.yaml', '.yml', '.csv', '.html', '.xml', '.js', '.ts', '.py']);
const sha256 = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex');
type Guard = () => void;
type Category = 'DEF' | 'MEM';
const categoryOf = (p: string): Category => p === 'MEMORY.md' || p === TOMBSTONES || p.startsWith('LOG/') ? 'MEM' : 'DEF';
/** 影子一条的形状(base / pending 的意思)见 contracts/agentSyncShadow.ts;pending 的用法见 reconcileFile 的 unsure。 */
type PrevEntry = SyncShadowEntry;
interface PrevState { files: Record<string, PrevEntry> }
const emptyResult = (): AgentFileSyncResult => ({ ok: true, agents: 0, pushed: 0, pulled: 0, deleted: 0, skipped: 0, conflicts: 0 });
function fail(result: AgentFileSyncResult, e: unknown): void {
  result.ok = false;
  const message = e instanceof Error ? e.message : String(e);
  result.error = result.error ? `${result.error}; ${message}` : message;
}
function readPrev(dir: string, scope: string, root = agentsDir()): PrevRead {
  return readPrevFile(root, join(dir, `.cloudsync-${scope}.json`));
}
/** 同步影子(`.cloudsync-<账号>.json`、设置分区的 `.cloudsync-settings.json`)读出来的样子(12-09,和 human/.legacy-mirror.json 同一口径)。
 *  只有文件确实不存在(ENOENT)才是「还没同步过」= 空。读出错、零字节、不是合法 UTF-8、JSON 坏了、形状不对都是「不知道」:
 *  原来当成空,没有基线就按第一次见面合(一边删掉的行从另一边并回来),persist() 再把坏的那份盖掉。
 *  现在调用方这个槽这一轮整个不同步、不写回、不动坏文件,记一笔(结果的 unreadable,经 /agent/sync/status 看得到),下一轮再试。
 *  怎么判读得懂在 contracts/agentSyncShadow.ts(桌面宿主读同一份影子给新同步时用同一个判断)。 */
type PrevRead = { ok: true; prev: PrevState } | { ok: false; reason: string };
function readPrevFile(root: string, file: string): PrevRead {
  let bytes: Buffer | null;
  try { bytes = readSyncBytes(root, file); } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
  const parsed = parseSyncShadow(bytes);
  return parsed.ok ? { ok: true, prev: { files: parsed.files } } : parsed;
}
/** 本机的同步记录读不懂:这个槽这一轮跳过(不算失败,ok / error 不动),记进结果、打一条日志。 */
function skipUnreadable(result: AgentFileSyncResult, what: string, reason?: string): void {
  if (!(result.unreadable ??= []).includes(what)) result.unreadable.push(what);
  if (reason !== undefined) console.warn(`[agent sync] skipped ${what}: its local sync state is unreadable (${reason}); nothing synced or written, retrying next time`);
}
function localFiles(dir: string, cats: Set<Category>): string[] {
  const out: string[] = [];
  const walk = (p: string, rel: string): void => {
    assertSyncPath(agentsDir(), p);
    if (!existsSync(p)) return;
    for (const entry of readdirSync(p, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      // Symlinks never participate, even if their target is currently inside this agent.
      if (entry.isDirectory() && (child === 'Library' || child.startsWith('Library/') || child === 'LOG' || child === 'WidgetData' || child.startsWith('WidgetData/'))) walk(join(p, entry.name), child);
      else if (entry.isFile() && validSyncPath(child) && !isConflictCopyPath(child) && child !== TOMBSTONES && cats.has(categoryOf(child))) out.push(child); // 冲突副本只留在生成它的那台,不上传
    }
  };
  walk(dir, '');
  return out;
}
/** human/WidgetData/<id>/data.db(Agent 文件夹里的走 localFiles)。 */
function humanWidgetFiles(root: string, dir: string): string[] {
  const base = assertSyncPath(root, join(dir, 'WidgetData'));
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `WidgetData/${e.name}/data.db`).filter((p) => isWidgetDataPath(p) && existsSync(join(dir, p)));
}
/** Scan only the captured account partition. Any failure other than ENOENT leaves the family alone. */
function humanSettingsFiles(root: string, dir: string): string[] {
  const base = assertSyncPath(root, dir);
  try {
    return readdirSync(base, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => `Settings/${e.name}`).filter(isSettingsPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
interface ShadowVer { seq: number; hash: string }
interface RemoteVer { seq: number; hash: string | null }
type Decision =
  | { kind: 'none' } | { kind: 'adopt' } | { kind: 'pull' }
  | { kind: 'push'; baseSeq: number } | { kind: 'pushCreate' } | { kind: 'pushDelete' }
  | { kind: 'deleteLocal' } | { kind: 'dropShadow' } | { kind: 'conflict' };

export function decide(local: string | null, shadow: ShadowVer | null, remote: RemoteVer | null): Decision {
  if (local === null && shadow === null && remote === null) return { kind: 'none' };
  if (remote === null) {
    if (local === null) return shadow ? { kind: 'dropShadow' } : { kind: 'none' };
    if (!shadow) return { kind: 'pushCreate' };
    return local === shadow.hash ? { kind: 'deleteLocal' } : { kind: 'pushCreate' }; // 本地未动=删除生效;改过=编辑胜删除
  }
  if (local === null) {
    if (!shadow) return { kind: 'pull' };
    return remote.seq === shadow.seq ? { kind: 'pushDelete' } : { kind: 'pull' }; // 服务端未动=本地删生效;动过=编辑胜删除
  }
  if (!shadow) return local === remote.hash ? { kind: 'adopt' } : { kind: 'conflict' };
  const localDirty = local !== shadow.hash;
  const remoteMoved = remote.seq !== shadow.seq;
  if (!localDirty && !remoteMoved) return { kind: 'none' };
  if (!localDirty) return { kind: 'pull' };
  if (!remoteMoved) return { kind: 'push', baseSeq: shadow.seq };
  return local === remote.hash ? { kind: 'adopt' } : { kind: 'conflict' };
}


export { conflictCopyName };

let phoneHumanSyncOverride: boolean | undefined;
let phoneHumanSyncRevocation = new AbortController();
let lastPhoneHumanSync = -Infinity;
let phoneHumanSyncIntervalMs = 60_000;

export function phoneHumanSyncEnabled(): boolean {
  const setting = process.env.TANGU_PHONE_HUMAN_SYNC;
  return phoneMode() && (phoneHumanSyncOverride ?? (setting === undefined || setting === '1'));
}

export function setPhoneHumanSync(on: boolean): void {
  if (!phoneMode() || on === phoneHumanSyncEnabled()) return;
  phoneHumanSyncOverride = on;
  if (!on) {
    phoneHumanSyncRevocation.abort(new Error('Phone human sync disabled'));
    phoneHumanSyncRevocation = new AbortController();
  }
}

export function updatePhoneHumanSyncInterval(seconds: unknown): void {
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    phoneHumanSyncIntervalMs = Math.min(2_147_483_647, Math.max(1_000, seconds * 1000));
  }
}

export function phoneHumanSyncInterval(): number { return phoneHumanSyncIntervalMs; }

export async function syncPhoneHumanWithinBudget(userId: string, caller?: AbortSignal, respectInterval = false): Promise<void> {
  if (!phoneHumanSyncEnabled() || caller?.aborted) return;
  if (respectInterval && performance.now() - lastPhoneHumanSync < phoneHumanSyncIntervalMs) return;
  const cloud = deps().brain.agentFiles;
  if (!cloud) return;
  const deadline = new AbortController();
  const signal = AbortSignal.any([deadline.signal, phoneHumanSyncRevocation.signal, ...(caller ? [caller] : [])]);
  const finished = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  const timer = setTimeout(() => deadline.abort(new Error('Phone human sync timed out')), 3000);
  try {
    await Promise.race([
      finished,
      runAgentFilesSync(cloud, userId, { signal }).then((result) => {
        if (!signal.aborted && !result.ok) console.warn('[phone human sync]', result.error);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export interface AgentFileSyncResult {
  ok: boolean; agents: number; pushed: number; pulled: number; deleted: number; skipped: number; conflicts: number; error?: string;
  /** 这一轮因为本机的同步记录读不懂而整个跳过的槽(12-09):'USER.md'、'human/'、'human/Settings/'、'agents/<slug>/',
   *  以及镜像记录 'human/.legacy-mirror.json'。不算失败,下一轮再试;记录一直坏就一直在这里。 */
  unreadable?: string[];
}
export interface AgentFileSyncOptions { /** Display/owning agent slug, never its resolved memory bucket. */ onlySlug?: string; signal?: AbortSignal; assertActive?: () => void }
const tails = new Map<string, Promise<void>>();
/** 卡三 §6.2 第 2 步(D1):human 槽里发出了写云请求(推送 / 删除)、影子还没落盘反映它的路径(human/…),按账号 scope 记。
 *  这一份正常走完、影子落盘就去掉。引擎重启后这张表是空的,交接还会看影子里的 pending:
 *  包括删除已落云、紧跟的 guard() 却因为交接抛了,影子还写着「有」的情况。 */
const humanWrites = new Map<string, Set<string>>();
const humanWritesOf = (scope: string): Set<string> => { let s = humanWrites.get(scope); if (!s) humanWrites.set(scope, s = new Set()); return s; };
/** 交接(POST /agent/sync/human-handover)用:等这个账号排着的同步轮次(含 human 槽那一轮)自然结束,不中止在途请求,最多等 waitMs;
 *  回到时还没跟上的路径。没等完(drained:false)时,还在路上的那几份也在里面(发请求前就记了)。同一批路径重试照样回。 */
export async function drainHumanSync(scope: string, waitMs: number): Promise<{ drained: boolean; uncertain: string[] }> {
  const tail = tails.get(scope);
  let drained = true;
  if (tail) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    drained = await Promise.race([tail.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, waitMs)); })]);
    clearTimeout(timer);
  }
  return { drained, uncertain: [...(humanWrites.get(scope) ?? [])].sort() };
}

/** One account's sync runs serialize; each file commit still checks current consent and local revision. */
export async function runAgentFilesSync(cloud: AgentFilesBrain, userId: string, opts: AgentFileSyncOptions = {}): Promise<AgentFileSyncResult> {
  const result = emptyResult();
  const identity = agentSyncIdentity(cloud, userId);
  const scope = identity?.scope;
  if (!scope) return { ...result, ok: false, error: 'cloud account identity unavailable' };
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const phone = phoneMode();
  const owned = (): boolean => contentSyncOwnership(scope).human === true;
  if (phone && !phoneHumanSyncEnabled()) return result;
  const signal = AbortSignal.any([
    agentSyncOperationSignal(opts.signal), controller.signal,
    ...(phone ? [phoneHumanSyncRevocation.signal] : []),
  ]);
  // slug null = 账号总闸那份同意
  const watch = (slug: string | null): void => {
    const consent = slug === null ? agentSyncDefaultSignal(scope) : agentSyncConsentSignal(slug, scope);
    const abort = (): void => controller.abort(consent.reason);
    consent.addEventListener('abort', abort, { once: true });
    cleanups.push(() => consent.removeEventListener('abort', abort));
    if (consent.aborted) abort();
  };
  const guard = (): void => {
    signal.throwIfAborted();
    opts.assertActive?.();
    if (agentSyncScope(cloud, userId) !== scope) throw new Error('cloud account changed');
    if (phone && owned()) throw new Error('Human sync belongs to the content sync channel');
  };
  const previous = tails.get(scope) ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>((resolve) => { release = resolve; });
  tails.set(scope, tail);
  try {
    await previous;
    if (phone && owned()) return result;
    guard();
    if (opts.onlySlug !== undefined && !validSyncSlug(opts.onlySlug)) throw new Error('invalid selected agent sync slug');
    await syncAccount(cloud, userId, scope, identity.settingsKey, opts.onlySlug, signal, guard, result, watch);
  } catch (e) { fail(result, e); }
  finally { cleanups.forEach((fn) => fn()); release(); if (tails.get(scope) === tail) tails.delete(scope); }
  return result;
}

async function syncAccount(cloud: AgentFilesBrain, userId: string, scope: string, settingsKey: string | undefined, onlySlug: string | undefined, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult, watch: (slug: string | null) => void): Promise<void> {
  if (phoneMode()) {
    lastPhoneHumanSync = performance.now();
    const manifest = await cloud.getManifest(userId, { signal });
    guard();
    const shared = new Map<string, AgentFileMeta[]>();
    for (const entry of manifest) {
      if (entry.slug !== '__user__' && entry.slug !== HUMAN_SLOT) continue;
      if (!Array.isArray(entry.files)) throw new Error('invalid cloud manifest files');
      shared.set(entry.slug, entry.files);
    }
    await syncSharedHuman(cloud, userId, scope, settingsKey, manifest, shared, signal, guard, result);
    return;
  }
  const selected = onlySlug ? await getAgent(onlySlug) : null;
  const locals = onlySlug ? (selected ? [selected] : []) : await listAgents(); guard();
  // Muse、Historian 临时目录只在本机(contracts/agentSyncRules.ts,两套同步同一条边界):同意开着也不同步
  const held = AGENT_SYNC_SEALED ? new Set<string>() : await personaCloudHolds();
  const agents = locals.filter((a) => !held.has(a.slug) && (!onlySlug || a.slug === onlySlug) && !agentSlugLocalOnly(a.slug) && agentSyncPermission(a.slug, scope).enabled);
  agents.forEach((a) => watch(a.slug));
  // Existing unconsented local agents incur no network request, including the run hot path.
  if (onlySlug && existsSync(agentSyncDir(onlySlug)) && !agentSyncPermission(onlySlug, scope).enabled) return;
  guard();
  const manifest = await cloud.getManifest(userId, { signal }); guard();
  const human = manifest.paths?.includes('human') === true;
  const agentCalendar = manifest.paths?.includes('agent-calendar') === true;
  const widgetData = manifest.paths?.includes('widget-data') === true;
  // 老账号存档(11-06,方案页 Agent设备隔离方案 round3「老账号:B」):云端的 Agent 数据进了存档、在线那份清空了。
  // 旧同步从此不碰任何 Agent —— 不删云端、不发现、不推不拉(云端没有 ≠ 别处删了,本机一个文件都不动);
  // 只同步 human/。想同步哪个 Agent,到同步页逐个开(新同步)。
  // Agents 同步封着(AGENT_SYNC_SEALED,11-27 智库同步统一方案第 0 步)走同一条路:Agent 一个不碰,本机删 Agent 的记录留着不执行;
  // human/ 的同意(下面 shared + 总闸)不经过这个开关,照存着的值收,不变宽不变窄。
  const archived = AGENT_SYNC_SEALED || manifest.agentArchive != null;
  const bySlug = new Map<string, AgentFileMeta[]>();
  for (const item of manifest) {
    if (item.slug !== '__user__' && item.slug !== HUMAN_SLOT && !validSyncSlug(item.slug)) { fail(result, new Error('invalid cloud manifest slug')); continue; }
    if (!Array.isArray(item.files)) { fail(result, new Error('invalid cloud manifest files')); continue; }
    bySlug.set(item.slug, item.files);
  }
  const known = new Set(agents.map((a) => a.slug));
  // 本机在界面上删掉的 Agent:先删云端那份(整份删,删除胜),不然下面的发现会当成别的设备新建的拉回来。
  // 不管本地又有没有同名目录都先删:删完又新建的那个没有影子,先清云端它才是 pushCreate,不会被旧的盖掉。
  // 没删干净(断网、CAS 撞上别的设备刚写的一份)就留着记录,这一轮不拉它、不同步它,下次再来。
  const removing = new Set<string>();
  for (const slug of archived ? [] : pendingAgentRemovals(scope)) {
    if (held.has(slug) || (onlySlug && slug !== onlySlug)) continue;
    try {
      for (const f of bySlug.get(slug) ?? []) {
        if (f.deleted || !validSyncPath(f.relPath)) continue;
        guard(); await cloud.deleteFile(userId, slug, f.relPath, Math.max(Date.now(), (f.mtimeMs ?? 0) + 1), getDeviceId(), typeof f.seq === 'number' ? f.seq : undefined, { signal }); guard(); // 老行没 seq 按 mtime 守:时间要压过它,别因为时钟偏差静默没删
        result.deleted++;
      }
      bySlug.delete(slug); clearAgentRemoval(slug, scope);
    } catch (e) { fail(result, e); guard(); removing.add(slug); known.add(slug); }
  }
  for (const [slug, files] of bySlug) {
    if (archived || held.has(slug) || !validSyncSlug(slug) || agentSlugLocalOnly(slug) || (onlySlug && slug !== onlySlug) || known.has(slug)) continue;
    const dir = agentSyncDir(slug);
    // 11-05 Agent 逐个选:云端有、本机没有的 Agent 不再自动建出来开同步(原来 config.toml 带 cloud_sync = true 或账号总闸开着就建,
    // 等于一台设备的选择替所有设备做了;每个 Agent 的许可存在它自己的目录里,本机没有目录就不可能是这台选的)。
    // 本机已有目录的照旧按许可(含总闸)走。
    if (!existsSync(dir) || !agentSyncPermission(slug, scope).enabled) continue;
    const consent = captureAgentSyncPermission(slug, scope);
    watch(slug);
    if (!files.some((f) => f.relPath === 'config.toml' && !f.deleted)) continue;
    guard();
    try {
      consent(); const config = await cloud.getFile(userId, slug, 'config.toml', { signal }); guard(); consent();
      if (!config || config.deleted || config.isBinary || !config.content) continue;
      verifyBytes(config, Buffer.from(config.content), contentPathOf(slug, 'config.toml'));
      const def = parseAgentConfig(slug, config.content, '');
      assertSyncPath(agentsDir(), dir); mkdirSync(agentsDir(), { recursive: true });
      agents.push(def); known.add(slug);
    } catch (e) { fail(result, e); guard(); }
  }
  result.agents = archived ? 0 : agents.length; // 封着 / 存档:一个 Agent 都没同步,别报「镜像了 N 个」
  const buckets = new Map<string, { cats: Set<Category>; guards: Guard[] }>();
  const add = (slug: string, cat: Category, consent: Guard): void => {
    const b = buckets.get(slug) ?? { cats: new Set<Category>(), guards: [] };
    b.cats.add(cat); b.guards.push(consent); buckets.set(slug, b);
  };
  const shared: Guard[] = [];
  for (const agent of agents) {
    const consent = captureAgentSyncPermission(agent.slug, scope);
    add(agent.slug, 'DEF', consent);
    const memSlug = resolveMemorySlug(agent);
    if (agentSlugLocalOnly(memSlug)) { /* 记忆桶落在只在本机的文件夹里:不同步 */ }
    else if (memSlug === agent.slug) add(memSlug, 'MEM', consent);
    else if (agentSyncPermission(agent.slug, scope).shared) add(memSlug, 'MEM', captureAgentSyncPermission(agent.slug, scope, true));
  }
  // human/ 的同意:某个 Agent 的 shared 也算,只看 human 那一位(智库同步第 2 步,契约 §3.7)。从 locals 里找,不从上面按 Agents 那一位滤过的 agents 找:
  // Agents 归新同步、human 仍归引擎的机器,上面那份是空的,凭某个 Agent 的 shared 同步「我的资料」的那一类不能跟着停。
  // 没有任何新同步所有权时,shared ⇒ enabled,和原来「从 agents 里找」是同一批。
  const inAgents = new Set(agents.map((a) => a.slug)), inLocals = new Set(locals.map((a) => a.slug));
  for (const agent of [...locals, ...agents.filter((a) => !inLocals.has(a.slug))]) {
    if ((onlySlug && agent.slug !== onlySlug) || agentSlugLocalOnly(agent.slug)) continue;
    if (!agentSyncPermission(agent.slug, scope, 'human').shared) continue;
    if (!inAgents.has(agent.slug)) watch(agent.slug);
    shared.push(captureAgentSyncPermission(agent.slug, scope, true, 'human'));
  }
  for (const [slug, bucket] of archived ? [] : buckets) {
    if (held.has(slug) || removing.has(slug)) continue;
    const check = (): void => { guard(); for (const consent of bucket.guards) consent(); agentSyncDir(slug); };
    check();
    await syncBucket(cloud, userId, slug, scope, bucket.cats, bySlug.get(slug) ?? [], { human, agentCalendar, widgetData }, signal, check, result);
  }
  // USER is an explicit shared-data opt-in, never an implicit private-agent pool.
  // 账号总闸(「Agents 与记忆」)开着也算:human/ 是用户自己的资料,不该因为默认 Agent 早先单独关过同步就一直不上云
  if (agentSyncDefault(scope) === true) { shared.push(captureAgentSyncDefault(scope)); watch(null); }
  if (shared.length) {
    const check = (): void => { guard(); shared.forEach((g) => g()); };
    await syncSharedHuman(cloud, userId, scope, settingsKey, manifest, bySlug, signal, check, result);
  }
}

async function syncSharedHuman(cloud: AgentFilesBrain, userId: string, scope: string, settingsKey: string | undefined,
  manifest: Awaited<ReturnType<AgentFilesBrain['getManifest']>>, bySlug: Map<string, AgentFileMeta[]>,
  signal: AbortSignal, check: Guard, result: AgentFileSyncResult): Promise<void> {
    const phone = phoneMode();
    const humanFolder = manifest.paths?.includes('human-folder') === true;
    const widgetData = manifest.paths?.includes('widget-data') === true;
    const settings = manifest.paths?.includes('settings') === true ? settingsKey : undefined;
    if (phone) {
      check();
      try { expirePhoneHumanOriginals(tanguHome(), check); }
      catch (error) { fail(result, error); }
    }
    const dir = dirname(userMdFile());
    const read = readPrev(dir, scope, dir);
    // USER.md 和 human/ 两槽靠镜像连着:一边的影子读不懂、另一边照常同步,这边没收到的删除会从镜像那头补回云端(比如 USER.md 跳过、
    // human/ 第一次见面取并集,把另一台删掉的行推回 __human__ —— Codex 复核)。任一份读不懂,这一轮 USER.md、两遍镜像、human/ 那几份一起不动;
    // human/Settings/ 不经镜像,照常
    const humanRead = humanFolder ? readPrevFile(tanguHome(), join(humanDir(), `.cloudsync-${scope}.json`)) : null;
    if (!read.ok) skipUnreadable(result, 'USER.md', read.reason);
    if (humanRead && !humanRead.ok) skipUnreadable(result, 'human/', humanRead.reason);
    const held = !read.ok || (humanRead !== null && !humanRead.ok);
    if (held) console.warn('[agent sync] holding USER.md, the legacy mirror and human/ together this round: one of their sync states is unreadable');
    const syncLegacyUser = async (): Promise<boolean> => {
      if (held) return false;
      const pulledBefore = result.pulled;
      const prev = read.prev;
      const persist = (): void => atomicSyncWrite(dir, join(dir, `.cloudsync-${scope}.json`), JSON.stringify(prev), check);
      try { await reconcileFile(cloud, userId, '__user__', dir, 'USER.md', bySlug.get('__user__')?.find((f) => f.relPath === 'USER.md'), prev, signal, check, result, dir, { merge: true, persist }); }
      catch (e) { fail(result, e); }
      check(); persist();
      return result.pulled !== pulledBefore;
    };
    // 旧位置(USER.md、默认笔记库的 Calendar.db)和 human/ 双向镜像:同步前一遍把旧设备的改动并进来再推,同步后一遍把拉下来的写回旧位置。
    // 服务端还不认 __human__ 时只镜像、不上云(方案页 ⑦:server 没部署时新版只做本地搬家)。
    // 服务端顺带回答「这个账号还有没有旧客户端在用 USER.md」:明确说没有才停 USER.md 那一对;没说(老服务端 / 查失败)照旧镜像
    const legacy = Array.isArray(manifest.legacy) ? { families: manifest.legacy, seenAt: manifest.legacySeenAt ?? null } : null;
    const liveHuman = bySlug.get(HUMAN_SLOT) ?? [];
    const authoritativeHuman = new Map<string, AgentFileMeta>();
    const mirror = async (): Promise<void> => {
      check();
      try {
        const r = await mirrorLegacyHuman({ legacy, ...(phone ? { assertActive: check, authoritativeHuman } : {}) });
        result.conflicts += r.conflicts;
        if (r.skipped) skipUnreadable(result, 'human/.legacy-mirror.json');
      }
      catch (e) { fail(result, e); }
    };
    const primaryRepaired = new Set<string>();
    const syncPrimary = async (): Promise<void> => {
      if (!humanFolder) return;
      try {
        await syncHumanSlot(cloud, userId, scope, liveHuman, { widgetData, settings, human: !held }, signal, check, result,
          phone ? (path) => primaryRepaired.add(path) : undefined);
      } catch (e) { fail(result, e); }
    };
    if (!phone) {
      await syncLegacyUser();
      if (!held) await mirror();
      await syncPrimary();
      if (!held && humanFolder) await mirror();
      return;
    }
    // The phone settles its primary files before updating legacy mirrors; a failed recovery leaves legacy files alone.
    await syncPrimary();
    if (held || !result.ok) return;
    const pulledLegacy = await syncLegacyUser();
    if (!result.ok) return;
    for (const file of liveHuman) {
      if (file.deleted || (file.relPath !== 'MEMORY.md' && file.relPath !== 'CALENDAR.db')) continue;
      if (!pulledLegacy || file.relPath === 'CALENDAR.db' || primaryRepaired.has(file.relPath)) {
        authoritativeHuman.set(file.relPath, file);
      }
    }
    await mirror();
}
const mib = (n: number): string => (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
/** where = 同步里的路径(contentPathOf:agents/<slug>/<文件>、human/<文件>),报错带上它:原来只说「超过上限」不说是哪个文件,
 *  引擎日志里每轮一句、用户和后台都找不到是哪一份(11-07)。from = 这份字节从哪来:云端拉的 / 本机要推的 / 合并出来的。
 *  路径写在双引号里(JSON.stringify):诊断数据带引擎日志时按引号整段遮,文件名带空格也不会留下半截。 */
function verifyBytes(file: { hash?: string | null }, bytes: Buffer, where: string, from: 'cloud' | 'local' | 'merged' = 'cloud'): void {
  if (bytes.length > MAX_FILE_BYTES) throw new Error(`${from} file exceeds sync limit (${mib(bytes.length)} MB > ${mib(MAX_FILE_BYTES)} MB): ${JSON.stringify(where)}`);
  if (file.hash != null && sha256(bytes) !== file.hash) throw new Error(`cloud file hash mismatch: ${JSON.stringify(where)}`);
}
/** 设置文件另有 256 KB 的上限(服务端在同步通道上也按它拒):这台要推上去的那份(本机的 / 合并出来的)超了,就在这里拦下 ——
 *  这一份不推、也不落合并结果,两边原样留着;不算这次同步失败(每轮都会遇到它,报错等于每轮刷一遍),只在同一份内容第一次遇到时记一行日志。 */
const oversizeLogged = new Set<string>();
function settingsTooLarge(where: string, bytes: Buffer, from: 'local' | 'merged'): boolean {
  if (!isSettingsContentPath(where) || bytes.length <= SETTINGS_MAX_BYTES) return false;
  const key = `${where}\0${sha256(bytes)}`;
  if (!oversizeLogged.has(key)) { oversizeLogged.add(key); console.warn(`[agent sync] ${from} settings file exceeds its limit (${Math.ceil(bytes.length / 1024)} KB > ${SETTINGS_MAX_BYTES / 1024} KB), kept on this device only: ${JSON.stringify(where)}`); }
  return true;
}
async function syncBucket(cloud: AgentFilesBrain, uid: string, slug: string, scope: string, cats: Set<Category>, manifest: AgentFileMeta[], families: { human: boolean; agentCalendar: boolean; widgetData: boolean }, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult): Promise<void> {
  const dir = agentSyncDir(slug);
  // 影子读不懂:这个 Agent 这一轮整个不动,连下面的日历改名也不做
  const read = readPrev(dir, scope);
  if (!read.ok) { skipUnreadable(result, `agents/${slug}/`, read.reason); return; }
  const prev = read.prev;
  // 先把 SCHEDULE.db 改名成 CALENDAR.db(和引擎读写日程时同一处):清单里才看得到它,也不会拉下别的设备那份后把本机旧名那份晾在一边
  if (cats.has('DEF')) { try { migrateScheduleFile(slug); } catch (e) { fail(result, e); return; } }
  // 别的设备删掉了这个 Agent(config.toml 成了墓碑、本机同步过它):整份挪进 agents/.removed/,不推不拉。
  // 删除胜:本机没推上去的改动留在 .removed 里能找回,不再拿它把 Agent 推回云端(10-28 Codex 复核)。
  if (cats.has('DEF') && prev.files['config.toml'] && manifest.some((f) => f.relPath === 'config.toml' && f.deleted)) {
    guard();
    if ((await trashAgent(slug, { record: false })).ok) { result.deleted++; return; }
  }
  const remote = new Map<string, AgentFileMeta>();
  for (const entry of manifest) {
    if (!validSyncPath(entry.relPath)) { fail(result, new Error(`invalid cloud path for ${slug}`)); continue; }
    if (isConflictCopyPath(entry.relPath)) continue; // 别的设备以前传上来的冲突副本:不拉、不删,留在那台处理
    if (cats.has(categoryOf(entry.relPath))) remote.set(entry.relPath, entry);
  }
  // Forgetting crosses devices before any old MEMORY projection can be imported.
  if (cats.has('MEM')) {
    try { await syncTombstones(cloud, uid, slug, dir, remote.get(TOMBSTONES), signal, guard, result); }
    catch (e) { fail(result, e); return; } // No memory import without a trustworthy tombstone pass.
  }
  const paths = new Set([...localFiles(dir, cats), ...remote.keys(), ...Object.keys(prev.files).filter((p) => validSyncPath(p) && !isConflictCopyPath(p) && cats.has(categoryOf(p)))]);
  paths.delete(TOMBSTONES);
  if (!families.human) paths.delete('HUMAN.md'); // 服务端还不认它:不推不拉不记影子,等它升级后照常首次同步
  if (!families.agentCalendar) paths.delete('CALENDAR.db'); // 同上(老服务端会 400)
  if (!families.widgetData) for (const p of paths) if (isWidgetDataPath(p)) paths.delete(p); // 同上:记录只留本机,等服务端声明了再按第一次见面合
  // 日历是可合并的文件:影子要能立刻落盘(推送前标 pending、处理完就落),和 human/ 槽位同一套,推上去却没记下基线就崩不会拿旧基线合并
  let saved = JSON.stringify(prev);
  const persist = (): void => {
    const next = JSON.stringify(prev);
    if (next !== saved) { withMemoryDirectoryLock(dir, () => atomicSyncWrite(agentsDir(), join(dir, `.cloudsync-${scope}.json`), next, guard)); saved = next; }
  };
  for (const p of paths) {
    guard();
    const rows = p === 'CALENDAR.db' || isWidgetDataPath(p);
    // 文本文件都记下基线原文,两边都改了按 contracts/agentSyncRules.ts 合(和新同步同一份规则):
    // 日历、小组件的记录按行 id;记忆按事实行;其余文本按行三方合并,合不拢才整份出冲突副本。二进制照旧整份。
    const text = rows || TEXT_EXTS.has(extname(p).toLowerCase());
    try {
      if (p.startsWith('LOG/')) await reconcileLog(cloud, uid, slug, dir, p, remote.get(p), signal, guard, result);
      // 影子逐份落盘只给日历 / 小组件 / 记忆(合并结果推上去却没记下基线就崩,会拿旧基线把别的设备恢复的行当成删了);其余文本攒到这个 Agent 结束一起落
      else await reconcileFile(cloud, uid, slug, dir, p, remote.get(p), prev, signal, guard, result, agentsDir(), rows ? { merge: true, text: true, persist } : p === 'MEMORY.md' ? { merge: true, persist } : text ? { merge: true } : {});
    } catch (e) { fail(result, e); guard(); }
    if (rows || p === 'MEMORY.md') { guard(); persist(); }
  }
  guard(); withMemoryDirectoryLock(dir, () => atomicSyncWrite(agentsDir(), join(dir, `.cloudsync-${scope}.json`), JSON.stringify(prev), guard));
}

async function syncTombstones(cloud: AgentFilesBrain, uid: string, slug: string, dir: string, meta: AgentFileMeta | undefined, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult): Promise<void> {
  const repo = createMemoryRepository(dir);
  // Missing manifest means no remote tombstones. Every newly forgotten local fact is still uploaded.
  for (let attempt = 0; attempt < 4; attempt++) {
    guard();
    const file = await cloud.getFile(uid, slug, TOMBSTONES, { signal });
    guard();
    let remote: MemoryTombstone[] = [];
    if (file && !file.deleted) {
      if (file.isBinary) throw new Error('invalid tombstone data');
      verifyBytes(file, Buffer.from(file.content ?? ''), contentPathOf(slug, TOMBSTONES));
      const parsed = JSON.parse(file.content ?? '');
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.tombstones)) throw new Error('invalid tombstone schema');
      remote = parsed.tombstones;
      repo.mergeTombstones(remote, signal);
    }
    guard(); const tombstones = repo.snapshot().tombstones;
    if (!tombstones.length) return;
    const content = serializeTombstones(tombstones);
    if (file?.content === content) return;
    if (file && !file.deleted && typeof file.seq !== 'number') throw new Error('cloud upgrade required for safe tombstone CAS');
    guard();
    try {
      await cloud.putFile(uid, slug, TOMBSTONES, { content, isBinary: false, size: Buffer.byteLength(content), mtimeMs: Date.now(), deviceId: getDeviceId(), baseSeq: file && !file.deleted ? file.seq : 0 }, { signal });
      guard(); result.pushed++; return;
    } catch (e) { if (!(e instanceof AgentFileConflictError)) throw e; }
  }
  throw new Error('tombstone sync still conflicting; retry required');
}

/** human 槽位:人的文件夹 human/ 整个上云(2026-10-20)。服务端声明认识 'human-folder' 才同步;老桌面端根本看不到这个槽位。 */
const HUMAN_SLOT = '__human__';
/** 云端搬家标记:第一台新版设备建好槽位时写一次(只建不改),值 = 布局版本。云端 / 网页据此知道该读 __human__ 还是 __user__。 */
const HUMAN_LAYOUT = '.layout';
/** plain:不走 agent 记忆仓库(human/MEMORY.md 是人的本子,不是 Agent 的记忆);merge:两边都改了先合并;text:.db 也按文本传。 */
interface ReconcileOptions { localFile?: string; plain?: boolean; merge?: boolean; text?: boolean; onRepair?: () => void; /** 把影子立刻落盘:merge 文件在推送 / 落合并结果之前要用 */ persist?: () => void; /** 写云请求发出之前叫一次(human 槽记下「发了、影子还没跟上」,交接时报给新同步);抛了就不发 */ issued?: (op: HumanWriteOp) => void }
/** 两边都改了怎么合:contracts/agentSyncRules.ts(新同步经桌面宿主调同一份)。画像合并只有引擎有,注入进去。 */
const MERGE_DEPS: AgentMergeDeps = { diff3: diff3Merge, portrait: mergePortrait };
/** 云端槽位 + 相对路径 → 规则用的内容路径(和新同步的路径一个样):agents/<slug>/x、human/x;USER.md 槽位就是 USER.md。 */
const contentPathOf = (slug: string, p: string): string => slug === HUMAN_SLOT ? `human/${p}` : slug === '__user__' ? p : `agents/${slug}/${p}`;
export { mergeFactLines } from '../contracts/agentSyncRules.js';

/** families.human = false:human/ 那几份(和搬家标记)这一轮不动(USER.md / human/ 有一份影子读不懂,见 syncAccount),设置分区照常。 */
async function syncHumanSlot(cloud: AgentFilesBrain, uid: string, scope: string, manifest: AgentFileMeta[], families: { widgetData: boolean; settings?: string; human: boolean }, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult, onRepair?: (path: string) => void): Promise<void> {
  const home = tanguHome(); const dir = humanDir();
  assertSyncPath(home, dir); mkdirSync(dir, { recursive: true }); assertSyncPath(home, dir);
  const remote = new Map(manifest.map((f) => [f.relPath, f]));
  const widgetFiles = (prev: PrevState): string[] => families.widgetData
    ? [...new Set([...humanWidgetFiles(home, dir), ...remote.keys(), ...Object.keys(prev.files)])].filter(isWidgetDataPath)
    : [];
  let clean = true; // every file of this round reconciled (no per-file failure)
  let ticketTrail = true; // the ledger was writable at the start of every pass of this round
  /** false = 影子读不懂,这一份整个没跑 */
  const syncFiles = async (what: string, shadow: string, files: (prev: PrevState) => string[], localFile?: (p: string) => string): Promise<boolean> => {
    const read = readPrevFile(home, shadow);
    if (!read.ok) { skipUnreadable(result, what, read.reason); return false; }
    const prev = read.prev;
    // Each file advances its own shadow before the next file can change.
    let saved = JSON.stringify(prev);
    const persist = (): void => {
      const next = JSON.stringify(prev);
      if (next !== saved) { withMemoryDirectoryLock(dir, () => atomicSyncWrite(home, shadow, next, guard)); saved = next; }
    };
    const writes = humanWritesOf(scope);
    // Durable tickets (cutover §C5): the ledger exists before any request of this round, so a later handover can tell
    // "no ticket-capable round yet" from "nothing in flight".
    // A ledger that cannot be written must not cost the round (default-off behavior stays): log, and leave the trail incomplete.
    try { ensureHumanWriteLedger(scope); }
    catch (e) { ticketTrail = false; console.warn('[agent sync] human write ledger not writable; this round leaves the ticket trail incomplete:', e instanceof Error ? e.message : String(e)); }
    for (const p of files(prev)) {
      guard();
      const key = `human/${p}`, before = prev.files[p];
      try { await reconcileFile(cloud, uid, HUMAN_SLOT, dir, p, remote.get(p), prev, signal, guard, result, home, { plain: true, merge: true, text: true, persist, localFile: localFile?.(p), onRepair: onRepair && (() => onRepair(p)), issued: (op) => { writes.add(key); issueHumanWriteTicket(scope, key, op); } }); }
      catch (e) { clean = false; fail(result, e); }
      guard(); persist();
      // record() replaces the entry, and a settled deletion removes it. A no-op leaves
      // the same entry in place, so a delayed request can still land after this round.
      if (prev.files[p] !== before && !prev.files[p]?.pending) { writes.delete(key); settleHumanWriteTickets(scope, key); }
    }
    return true;
  };
  const humanRan = families.human && await syncFiles('human/', join(dir, `.cloudsync-${scope}.json`), (prev) => [...HUMAN_SYNC_FILES, ...widgetFiles(prev)]);
  let settingsRan = true;
  if (families.settings) {
    const partition = settingsAccountDir(families.settings);
    // The shared human shadow predates account partitions. Its Settings entries cannot be a merge base here.
    settingsRan = await syncFiles('human/Settings/', join(partition, SETTINGS_SYNC_SHADOW), (prev) =>
      [...new Set([...humanSettingsFiles(home, partition), ...remote.keys(), ...Object.keys(prev.files)])].filter(isSettingsPath),
    (p) => join(partition, p.slice('Settings/'.length)));
  }
  // Only a clean full round (human/ and the Settings partition) completes the ticket trail; anything less keeps it incomplete.
  if (humanRan && settingsRan && clean && ticketTrail) {
    guard();
    try { markHumanWriteLedgerComplete(scope); }
    catch (e) { console.warn('[agent sync] could not mark the human write ledger complete; it stays incomplete:', e instanceof Error ? e.message : String(e)); }
  }
  // human/ 这一轮没跑(影子读不懂):搬家标记也不建,这一槽这一轮云端一个字节都不写
  if (!humanRan || remote.get(HUMAN_LAYOUT)?.deleted === false) return;
  guard();
  try { await cloud.putFile(uid, HUMAN_SLOT, HUMAN_LAYOUT, { content: '2\n', isBinary: false, size: 2, mtimeMs: Date.now(), deviceId: getDeviceId(), baseSeq: 0 }, { signal }); result.pushed++; }
  catch (e) { if (!(e instanceof AgentFileConflictError)) throw e; } // 别的设备先写了:标记只建不改
}

async function reconcileFile(cloud: AgentFilesBrain, uid: string, slug: string, dir: string, p: string, meta: AgentFileMeta | undefined, prev: PrevState, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult, root = agentsDir(), opts: ReconcileOptions = {}): Promise<void> {
  const abs = assertSyncPath(root, opts.localFile ?? join(dir, p));
  const memory = !opts.plain && p === 'MEMORY.md' ? createMemoryRepository(dir) : null;
  const initialMemory = memory?.snapshot();
  const initial = initialMemory ? Buffer.from(initialMemory.content) : readSyncBytes(root, abs);
  const hash = initial === null ? null : sha256(initial);
  const live = meta && !meta.deleted ? meta : undefined;
  const phoneHuman = phoneMode() && slug === HUMAN_SLOT;
  const phoneCoreFile = phoneHuman && HUMAN_SYNC_FILES.some((file) => file === p);
  const phoneProtected = phoneCoreFile || (phoneHuman && isSettingsPath(p));
  const phoneSeedAware = phoneCoreFile || (phoneMode() && slug === '__user__' && p === 'USER.md');
  const seed = (bytes: Buffer): boolean => {
    const text = bytes.toString('utf8');
    return !text.trim() || isUserMdTemplate(text) || (p === 'CALENDAR.db' && isUntouchedCalendarSeed(text));
  };
  const stored = prev.files[p];
  const pushes = stored?.pending?.push ?? [];
  // 上次推送 / 落盘没等到确认(pending):
  // - 云端 seq 没动 → 旧影子照用,但标记留着:断掉的请求可能还在服务端排着,晚些才落下(10-20 Codex 复核第三轮)
  // - seq 正好 +1、却不是这边推的任何一份 → 那一位被别的设备占了,这边从旧 seq 带 CAS 的推送再也落不下:撤标记照用
  // - 其余拿不准落没落成,当没有影子(第一次见面,取并集)
  if (pushes.length && stored!.seq !== undefined && live?.seq === stored!.seq + 1 && live.hash != null && !pushes.includes(live.hash)) delete stored!.pending;
  const pe = !stored?.pending || live?.seq === stored.seq ? stored : undefined;
  const modern = !live || (typeof live.seq === 'number' && live.hash != null);
  if ((phoneHuman || phoneSeedAware) && !modern) throw new Error(`cloud upgrade required for safe phone sync: ${p}`);
  let decision: Decision;
  // Both copies are gone even if the pending legacy entry lacks a comparable hash or seq.
  if (slug === HUMAN_SLOT && stored?.pending && initial === null && !live) decision = { kind: 'dropShadow' };
  else if (modern) decision = decide(hash, pe?.seq != null && pe.hash ? { seq: pe.seq, hash: pe.hash } : null, live ? { seq: live.seq!, hash: live.hash ?? null } : null);
  else if (initial === null) decision = { kind: 'pull' };
  else if (Math.floor(statSync(abs).mtimeMs) > live!.mtimeMs) decision = { kind: 'push', baseSeq: -1 };
  else if (Math.floor(statSync(abs).mtimeMs) < live!.mtimeMs) decision = { kind: 'conflict' };
  else decision = { kind: 'none' };
  const record = (seq: number | undefined, cloudHash: string | undefined, mtime?: number, base?: Buffer): void => {
    // 基线原文只记 1 MiB 以内的(影子文件每次整份重写);更大的没有基线,两边都改了照旧出副本
    prev.files[p] = { seq, hash: cloudHash, lastCloudMtimeMs: mtime, ...(opts.merge && base && base.length <= MAX_INLINE_BASE ? { base: base.toString('utf8') } : {}) };
  };
  // 推送 / 落盘之前先给这一份的影子标上 pending 并落盘(10-20 Codex 复核两轮):云端收下了却没等到回执(断网、崩溃),
  // 或者本地落了盘、影子没来得及记就崩,旧影子都会出错 —— 旧原文当基线,会把别的设备随后恢复的行当成「这边删了」;
  // 旧哈希还会让本机撤销回旧样子时被当成「没动」、被云端盖掉。下次见到 pending:云端 seq 没动就照用,动了按第一次见面取并集(只会多出行)。
  // 返回「撤掉标记」:云端明确拒了(CAS 冲突)/ 本地没落成,旧影子照样作数。
  const unsure = (pushing?: Buffer): (() => void) => {
    const entry = prev.files[p];
    if (!opts.merge || !opts.persist || !entry) return () => {};
    const fresh = !entry.pending, h = pushing ? sha256(pushing) : undefined;
    entry.pending = { push: [...(entry.pending?.push ?? []), ...(h ? [h] : [])] }; opts.persist();
    return () => {
      if (prev.files[p] !== entry || !entry.pending) return;
      const rest = [...(entry.pending.push ?? [])];
      if (h) rest.splice(rest.indexOf(h), 1); // 只撤这一次的;更早那次可能还在路上
      if (fresh && !rest.length) delete entry.pending; else entry.pending = { push: rest };
      opts.persist!();
    };
  };
  // 记下的原文只在和影子哈希对得上时才当合并基线(老版本写的影子没有原文;对不上就当第一次见面,按并集合)
  const base = opts.merge && pe?.base !== undefined && pe.hash === sha256(Buffer.from(pe.base)) ? pe.base : null;
  const assertUnchanged = (): void => {
    guard();
    const current = memory ? Buffer.from(memory.snapshot().content) : readSyncBytes(root, abs);
    if ((current === null ? null : sha256(current)) !== hash) throw new Error(`local file changed during sync: ${p}`);
  };
  let archivedAs = '';
  // 设置文件(human/Settings/)不出冲突副本:合并规则恒有确定的赢家;不经过合并的路(老服务端没有版本号)也一样,取云端那份
  const noCopy = neverConflictCopy(contentPathOf(slug, p));
  if ((noCopy || phoneProtected) && decision.kind === 'pushDelete') decision = { kind: 'pull' };
  if ((noCopy || phoneProtected) && decision.kind === 'deleteLocal') decision = { kind: 'pushCreate' };
  const archive = (): void => {
    if (!initial || noCopy) return;
    const now = new Date();
    let name = conflictCopyName(p, now);
    for (let n = 2; existsSync(join(dir, name)); n++) name = conflictCopyName(p, now, n);
    atomicSyncWrite(root, join(dir, name), initial, guard); result.conflicts++; archivedAs = name;
    if (slug === HUMAN_SLOT) ledger.inc('daily_human', 'syncConflictCopies');
  };
  const fetchRemote = async (): Promise<{ file: AgentFileContent; bytes: Buffer }> => {
    guard(); const file = await cloud.getFile(uid, slug, p, { signal }); guard();
    if (!file || file.deleted) throw new Error(`cloud file changed during sync: ${p}`);
    if ((phoneHuman || phoneSeedAware) && (!live || !Number.isSafeInteger(file.seq)
      || file.seq !== live.seq || !file.hash || file.hash !== live.hash)) {
      throw new Error(`cloud file revision changed during phone sync: ${p}`);
    }
    const bytes = file.isBinary ? Buffer.from(file.contentBase64 ?? '', 'base64') : Buffer.from(file.content ?? '');
    verifyBytes(file, bytes, contentPathOf(slug, p));
    return { file, bytes };
  };
  const pull = async (conflict: boolean, fetched?: { file: AgentFileContent; bytes: Buffer }): Promise<void> => {
    const { file, bytes } = fetched ?? await fetchRemote();
    const keepOld = unsure();
    try {
      withMemoryDirectoryLock(dir, () => {
        assertUnchanged();
        if (conflict) archive();
        if (memory) memory.commit({ expectedVersion: initialMemory!.version, content: bytes.toString('utf8'), source: { kind: 'sync' }, signal });
        else atomicSyncWrite(root, abs, bytes, guard);
        record(file.seq, sha256(bytes), file.mtimeMs, bytes);
      });
    } catch (e) { keepOld(); throw e; }
    result.pulled++;
    if (opts.onRepair && (initial === null || (phoneCoreFile && seed(initial)))) opts.onRepair();
    // 定义文件被云端覆盖必须留痕:别的设备/网页端存过 config.toml,本机就静默换了参数,09-13 排查时无从判断是谁写的。
    // Library 文件量大不记;config.toml 额外对比 max_iterations —— 最容易悄悄咬人的一个字段。
    if (p === 'config.toml' || p === 'SOUL.md' || p === 'HARNESS.md' || p === 'HUMAN.md') { // 明确白名单:Library 量大、USER.md(__user__)不在本条留痕范围
      let delta = '';
      if (p === 'config.toml') {
        const before = initial ? parseAgentConfig(slug, initial.toString('utf8'), '').maxIterations : null;
        const after = parseAgentConfig(slug, bytes.toString('utf8'), '').maxIterations;
        if (before !== after) delta = `;max_iterations ${before ?? '(未设)'} → ${after ?? '(未设)'}`;
      }
      console.log(`[agent sync] ${initial ? '已从云端拉取覆盖' : '已从云端拉取新文件'} ${slug}/${p}(seq ${file.seq ?? '-'}${archivedAs ? `,本地版本已存为 ${archivedAs}` : ''}${delta})`);
    }
  };
  // 设置文件的快进闸:读不懂的那份(断电后零字节、写了一半)不是「空」,不能照快进去盖读得懂的那份。
  // - 这台读不懂、正要推:云端没有就不推(留着,接口对它回 422);云端有就交给合并规则(读得懂的那份赢 = 云端修好这台)
  // - 正要拉、云端那份读不懂而这台读得懂:同样交给合并规则(这台那份留着,推上去修好云端)
  // 设置文件、云端那一行没有版本信息(旧元数据:没有 seq / hash,或取到的那份没有 seq):没法做带版本的上传。
  // 形状校验和合并照做(不看 modern),但结果只落本机、不往上推,也不记基线(拿不准),等下一轮;没有基线就按第一次见面合(并集、同一行云端赢)。
  // 云端读不懂 = 这台原样留着(这台没有就什么都不写);合出来和这台一样 = 不写。
  const legacySettings = async (fetched: { file: AgentFileContent; bytes: Buffer }): Promise<void> => {
    const theirs = fetched.bytes.toString('utf8');
    if (!isReadableSettingsDb(theirs)) { result.skipped++; return; }
    const out = initial ? Buffer.from(mergeSettingsDb(initial.toString('utf8'), null, theirs).content) : fetched.bytes;
    if (initial?.equals(out) || settingsTooLarge(contentPathOf(slug, p), out, 'merged')) { result.skipped++; return; }
    // 本机要换成这份了:原来的影子(基线)不再是这台的祖先,先作废并落盘再写 —— 留着它,等服务端有了版本号,
    // 会把这次没从云端带来的行当成「这台删了」推上去(Codex 返修复核 P1)。不装新的基线:按第一次见面合
    if (prev.files[p]) { delete prev.files[p]; opts.persist?.(); }
    withMemoryDirectoryLock(dir, () => { assertUnchanged(); atomicSyncWrite(root, abs, out, guard); });
    result.pulled++;
  };
  if (noCopy && live && !modern) return legacySettings(await fetchRemote());
  let prefetched: { file: AgentFileContent; bytes: Buffer } | undefined;
  if (phoneSeedAware && initial) {
    if (seed(initial)) {
      if (!live) { result.skipped++; return; }
      if (decision.kind !== 'none' && decision.kind !== 'adopt') {
        prefetched = await fetchRemote();
        if (seed(prefetched.bytes)) { result.skipped++; return; }
        decision = { kind: 'pull' };
      }
    } else if (!pe && live && decision.kind === 'conflict') {
      prefetched = await fetchRemote();
      if (seed(prefetched.bytes)) {
        if (typeof prefetched.file.seq !== 'number') throw new Error(`cloud upgrade required for safe human CAS: ${p}`);
        decision = { kind: 'push', baseSeq: prefetched.file.seq };
      }
    }
  }
  if (noCopy && initial) {
    const readable = (b: Buffer): boolean => isReadableSettingsDb(b.toString('utf8'));
    if (decision.kind === 'pushCreate' && !readable(initial)) { result.skipped++; return; }
    if (decision.kind === 'push' && !readable(initial)) decision = { kind: 'conflict' };
    else if (decision.kind === 'pull' && modern) {
      prefetched = await fetchRemote();
      if (typeof prefetched.file.seq !== 'number') return legacySettings(prefetched);
      if (!readable(prefetched.bytes) && readable(initial)) decision = { kind: 'conflict' };
    }
  }
  if (decision.kind === 'conflict' && opts.merge && modern && initial) {
    const fetched = prefetched ?? await fetchRemote();
    if (noCopy && typeof fetched.file.seq !== 'number') return legacySettings(fetched);
    // 设置文件:云端那行就算被标成二进制,字节照样按文本合(读不懂时规则里有定论),不落到「整份取云端」那条路
    const merged = fetched.file.isBinary && !noCopy ? null : mergeAgentSyncContent(contentPathOf(slug, p), initial.toString('utf8'), base, fetched.bytes.toString('utf8'), MERGE_DEPS);
    if (!merged) {
      if (phoneHuman && (base === null || p === 'CALENDAR.db') && !initial.equals(fetched.bytes)) {
        assertUnchanged();
        savePhoneHumanOriginals(root, p, base === null ? 'first-contact' : 'conflict',
          [{ side: 'local', bytes: initial }], fetched.file, guard);
        await pull(false, fetched);
      } else await pull(true, fetched);
      return;
    }
    let out = Buffer.from(merged.content);
    if (!out.equals(fetched.bytes) && settingsTooLarge(contentPathOf(slug, p), out, 'merged')) { result.skipped++; return; } // 并集超了上限:两边原样留着
    verifyBytes({}, out, contentPathOf(slug, p), 'merged');
    const keepOld = unsure(); // 落了合并结果、影子还没落盘就崩:下次不拿旧原文合
    try {
      withMemoryDirectoryLock(dir, () => {
        assertUnchanged();
        if (phoneHuman && base === null) {
          const entries: Original[] = [];
          if (!out.equals(initial)) entries.push({ side: 'local', bytes: initial });
          if (!out.equals(fetched.bytes)) entries.push({ side: 'cloud', bytes: fetched.bytes });
          savePhoneHumanOriginals(root, p, 'first-contact', entries, fetched.file, guard);
        } else if (phoneHuman && p === 'CALENDAR.db') {
          const entries: Original[] = [];
          if (!out.equals(initial)) entries.push({ side: 'local', bytes: initial });
          if (!out.equals(fetched.bytes)) entries.push({ side: 'cloud', bytes: fetched.bytes });
          savePhoneHumanOriginals(root, p, 'conflict', entries, fetched.file, guard);
        } else if (merged.conflict) archive();
        // 记忆走仓库提交(留版本、按墓碑滤掉已忘的事实);推上去的是实际落下的那份,不是滤之前的合并结果
        if (memory) out = Buffer.from(memory.commit({ expectedVersion: initialMemory!.version, content: merged.content, source: { kind: 'sync' }, signal }).content);
        else atomicSyncWrite(root, abs, out, guard);
        record(fetched.file.seq, sha256(fetched.bytes), fetched.file.mtimeMs, fetched.bytes); // 影子先记成云端那份:下面推失败,下次照常推合并结果
      });
    } catch (e) { keepOld(); throw e; }
    result.pulled++;
    if (out.equals(fetched.bytes)) return;
    guard();
    const current = memory ? Buffer.from(memory.snapshot().content) : readSyncBytes(root, abs);
    if (!current || !current.equals(out)) return; // 又被改了:下次同步再推
    const keepFetched = unsure(out);
    try {
      opts.issued?.('put'); const res = await cloud.putFile(uid, slug, p, { content: out.toString('utf8'), isBinary: false, size: out.length, mtimeMs: Date.now(), deviceId: getDeviceId(), baseSeq: fetched.file.seq! }, { signal });
      guard(); record(res.seq, sha256(out), res.mtimeMs, out); result.pushed++;
    } catch (e) {
      if (e instanceof AgentFileConflictError) { keepFetched(); throw new Error(`cloud file changed during sync: ${p}`); }
      throw e;
    }
    return;
  }
  if (decision.kind === 'pull' || decision.kind === 'conflict') { await pull(decision.kind === 'conflict', prefetched); return; }
  if (decision.kind === 'deleteLocal') {
    // Memory deletion is a revisioned commit; existing tombstones continue to suppress old facts.
    withMemoryDirectoryLock(dir, () => { assertUnchanged(); if (memory) memory.commit({ expectedVersion: initialMemory!.version, content: '', source: { kind: 'sync' }, signal }); else if (existsSync(abs)) unlinkSync(abs); });
    delete prev.files[p]; result.deleted++; return;
  }
  if (decision.kind === 'dropShadow') { delete prev.files[p]; return; }
  if (decision.kind === 'pushDelete') {
    guard();
    const keep = slug === HUMAN_SLOT ? unsure() : undefined;
    try {
      opts.issued?.('delete');
      await cloud.deleteFile(uid, slug, p, Date.now(), getDeviceId(), pe?.seq, { signal });
    } catch (e) {
      // Only a definite rejection rules out a late delete. A lost reply leaves pending on disk.
      if (e instanceof AgentFileConflictError) keep?.();
      throw e;
    }
    guard(); delete prev.files[p]; result.deleted++; return;
  }
  if (decision.kind === 'adopt') { record(live?.seq, live?.hash ?? undefined, live?.mtimeMs, initial ?? undefined); result.skipped++; return; }
  if (decision.kind === 'none') {
    // 两边都没动 = 本地这份就是基线;老版本留下的影子没记原文,这里补上
    if (opts.merge && modern && pe && initial && base === null && initial.length <= MAX_INLINE_BASE) pe.base = initial.toString('utf8');
    result.skipped++; return;
  }
  if (!initial) return;
  if (settingsTooLarge(contentPathOf(slug, p), initial, 'local')) { result.skipped++; return; }
  verifyBytes({}, initial, contentPathOf(slug, p), 'local'); guard(); assertUnchanged();
  if (phoneProtected && meta?.deleted) {
    savePhoneHumanOriginals(root, p, 'remote-tombstone', [{ side: 'local', bytes: initial }], meta, guard);
  }
  const isBinary = !opts.text && !TEXT_EXTS.has(extname(p).toLowerCase());
  const keep = unsure(initial);
  try {
    opts.issued?.('put'); const res = await cloud.putFile(uid, slug, p, { ...(isBinary ? { contentBase64: initial.toString('base64') } : { content: initial.toString('utf8') }), isBinary, size: initial.length, mtimeMs: Date.now(), deviceId: getDeviceId(), ...(decision.kind === 'pushCreate' ? { baseSeq: 0 } : decision.baseSeq >= 0 ? { baseSeq: decision.baseSeq } : {}) }, { signal });
    guard(); record(res.seq, sha256(initial), res.mtimeMs, initial); result.pushed++;
  } catch (e) {
    // A CAS collision never overwrites either side. Next sync reconciles the fresh cloud revision.
    if (e instanceof AgentFileConflictError) { keep(); throw new Error(`cloud file changed during sync: ${p}`); }
    throw e;
  }
}

/** 日志是只增不减的并集合并(块 + 页眉行),不是整份文件的后写者胜:
 *  - 本地没有云端缺的东西 → 原样采用云端那份、不推(各设备收敛到同一份文本,不因排版 / 同分钟顺序来回推)
 *  - 本地有云端缺的 → 合并后落本地(云端也有新东西时)并 CAS 推上去
 *  清单里的内容哈希与本地一致 = 两边逐字节相同,不取文件;老服务端的行没有 hash,照旧每次取。 */
async function reconcileLog(cloud: AgentFilesBrain, uid: string, slug: string, dir: string, p: string, meta: AgentFileMeta | undefined, signal: AbortSignal, guard: Guard, result: AgentFileSyncResult): Promise<void> {
  const store = createLocalMemoryStore(dir);
  const date = p.slice(4, -3);
  guard(); assertSyncPath(agentsDir(), join(dir, p));
  if (meta && !meta.deleted && meta.hash && meta.hash === sha256(store.readLogSnapshot!(date).content)) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    guard(); const file = await cloud.getFile(uid, slug, p, { signal }); guard();
    if (file?.isBinary) throw new Error('invalid binary log');
    const remoteContent = file && !file.deleted ? file.content ?? '' : '';
    if (file && !file.deleted) verifyBytes(file, Buffer.from(remoteContent), contentPathOf(slug, p));
    const remote = splitLogBlocks(remoteContent);
    let content = '';
    withMemoryDirectoryLock(dir, () => {
      guard(); assertSyncPath(agentsDir(), join(dir, p));
      const snapshot = store.readLogSnapshot!(date);
      const local = splitLogBlocks(snapshot.content);
      const merged = mergeBlocks(local.blocks, remote.blocks);
      const head = mergeLogHeaders(local.header, remote.header);
      const remoteAdds = merged.onlyInB.length > 0 || head.remoteAdds;
      if (!merged.onlyInA.length && !head.localAdds) {
        if (remoteContent && remoteContent !== snapshot.content) { store.writeLog(date, remoteContent, snapshot.version); if (remoteAdds) result.pulled++; }
      } else if (remoteAdds) {
        content = logText(head.header || `# ${date}`, merged.merged);
        // 并集可能比两边任何一份都大:超限就既不落盘也不上传(传上去之后别的设备每次同步都会在这个文件上失败)
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error(`merged log exceeds sync limit: ${JSON.stringify(contentPathOf(slug, p))}`);
        store.writeLog(date, content, snapshot.version); result.pulled++;
      } else content = snapshot.content;
    });
    if (!content || content === remoteContent) return;
    if (file && !file.deleted && typeof file.seq !== 'number') throw new Error('cloud upgrade required for safe log CAS');
    guard();
    try {
      await cloud.putFile(uid, slug, p, { content, isBinary: false, size: Buffer.byteLength(content), mtimeMs: Date.now(), deviceId: getDeviceId(), baseSeq: file && !file.deleted ? file.seq : 0 }, { signal });
      guard(); result.pushed++; return;
    } catch (e) { if (!(e instanceof AgentFileConflictError)) throw e; }
  }
  throw new Error('log sync still conflicting; retry required');
}

export function scheduleAgentFilesSync(userId: string, displayAgentSlug?: string): void {
  try {
    const d = deps();
    if (!d.brain.agentFiles) return;
    if (phoneMode()) {
      if (phoneHumanSyncEnabled()) void runAgentFilesSync(d.brain.agentFiles, userId).then((r) => { if (!r.ok) console.warn('[agent sync]', r.error); });
      return;
    }
    if (!d.profile.capabilities.hostExec || !displayAgentSlug) return;
    void runAgentFilesSync(d.brain.agentFiles, userId, { onlySlug: displayAgentSlug }).then((r) => { if (!r.ok) console.warn('[agent sync]', r.error); });
  } catch { /* runtime not assembled */ }
}
export interface PrepareAgentFilesResult { status: 'local' | 'hydrated' | 'skipped' | 'failed'; sync?: AgentFileSyncResult }
/** Existing local definition starts immediately. A first hydration waits for real cancellation/completion. */
export async function prepareAgentFilesForRun(cloud: AgentFilesBrain | undefined, userId: string, displayAgentSlug: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PrepareAgentFilesResult> {
  if (!validSyncSlug(displayAgentSlug)) return { status: 'failed', sync: { ...emptyResult(), ok: false, error: 'invalid selected agent' } };
  opts.signal?.throwIfAborted();
  const local = await getAgent(displayAgentSlug);
  opts.signal?.throwIfAborted();
  if (local) {
    if (cloud && agentSyncPermission(displayAgentSlug, agentSyncScope(cloud, userId)).enabled) {
      void runAgentFilesSync(cloud, userId, { onlySlug: displayAgentSlug, signal: opts.signal }).then((r) => { if (!r.ok) console.warn('[agent sync]', r.error); });
    }
    return { status: 'local' };
  }
  if (!cloud) return { status: 'failed', sync: { ...emptyResult(), ok: false, error: 'selected agent has no local snapshot or cloud source' } };
  const timeout = AbortSignal.timeout(Math.max(1, opts.timeoutMs ?? 15_000));
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const sync = await runAgentFilesSync(cloud, userId, { onlySlug: displayAgentSlug, signal });
  opts.signal?.throwIfAborted();
  return { status: sync.ok && await getAgent(displayAgentSlug) ? 'hydrated' : 'failed', sync };
}
