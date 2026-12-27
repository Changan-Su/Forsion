import { forsionAccountIdForUser, forsionTokenUserId, settingsAccountKeyOf } from '../contracts/forsionAccount.js';
import { createHash } from 'node:crypto';
import { agentSyncDir, atomicSyncWrite, assertSyncPath, readSyncBytes } from './agentSyncPaths.js';
import { join } from 'node:path';
import { closeSync, fsyncSync, openSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { withMemoryDirectoryLock } from './memoryRepository.js';
import type { AgentFilesBrain } from '../seams/cloudBrain.js';
import { agentsDir, DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { contentOwnsOf, humanCutoverFence, withContentOwns, withLegacyContentOwner, type AccountSyncDefault, type ContentOwns, type HumanCutoverFence } from '../contracts/contentSyncOwner.js';

/**
 * Agents(及记忆)同步先封住(AGENT_SYNC_SEALED,开关本身在 contracts/agentSyncSeal.ts,桌面界面共用;2026-11-27 智库同步统一方案第 0 步)。
 * 封法:入口锁住、不再跑;用户存下的选择一个字不改;云端已有的那份不删;放开时改成 false 即原样恢复。
 * 在**动作层**封,不伪造读数:agentSyncPermission / agentSyncDefault 照实返回存着的值 ——
 * human/(「我的资料」与默认日历)的同意来自总闸或某个 Agent 的 shared,它照常同步,读数一假日历就停更。
 * 封着时:不推不拉任何 Agent 文件夹、不发现云端 Agent、不执行本机删 Agent 记下的云端删除(记录留着)、
 * 默认 Agent 记忆的旧全局同步不跑、总闸不能改(409)、保存 Agent 不写 cloudSync。
 * 引擎里一律从这里引(测试按模块打桩放开)。
 */
export { AGENT_SYNC_SEALED } from '../contracts/agentSyncSeal.js';

interface AgentSyncIdentity { account: string; scope: string; settingsKey?: string }
const identities = new WeakMap<AgentFilesBrain, () => AgentSyncIdentity | null>();

function cloudIdentity(origin: string, userId: string): AgentSyncIdentity {
  let normalized = origin.replace(/\/+$/, '');
  try {
    const url = new URL(origin);
    normalized = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch { /* custom adapter identifier */ }
  return {
    account: `${normalized}::${userId}`,
    scope: createHash('sha256').update(JSON.stringify([normalized, userId])).digest('hex'),
  };
}

export function cloudAccountScope(origin: string, userId: string): string {
  return cloudIdentity(origin, userId).scope;
}

/** The standalone host user is usually "local". Its cloud identity must follow the actual JWT. */
export function registerAgentSyncIdentity(cloud: AgentFilesBrain, origin: string, token: string | (() => string)): void {
  identities.set(cloud, () => {
    try {
      const current = typeof token === 'function' ? token() : token;
      const userId = forsionTokenUserId(current);
      if (userId === null) return null;
      const identity = cloudIdentity(origin, userId);
      const account = forsionAccountIdForUser(origin, userId);
      if (account) identity.settingsKey = settingsAccountKeyOf(createHash('sha256').update(account, 'utf8').digest());
      return identity;
    } catch { return null; }
  });
}

/**
 * 宿主说这份引擎不参加按账号的同步(桌面里组织的 Unit;它和个人那份登着同一个账号,一同步两份就在云端合到一起)。
 * 身份回 null = 和没登录一样:Agent 文件、「我的资料」、记忆的同步都从这里拿身份,拿不到就不推不拉。模型、额度等不看它,照常用。
 * 每次现读环境变量,不缓存。本机按账号分的设置目录不是同步,认账号走 settingsAccountKey,不受它管。
 */
export const accountSyncOff = (): boolean => process.env.FORSION_ACCOUNT_SYNC === 'off';

export function agentSyncIdentity(cloud: AgentFilesBrain | undefined, userId: string): AgentSyncIdentity | null {
  return accountSyncOff() ? null : signedInIdentity(cloud, userId);
}

function signedInIdentity(cloud: AgentFilesBrain | undefined, userId: string): AgentSyncIdentity | null {
  if (!cloud) return null;
  const resolve = identities.get(cloud);
  return resolve ? resolve() : userId ? cloudIdentity('local-adapter', userId) : null;
}

/** 本机 human/Settings/<账号>/ 用哪一格。只认本机目录,不同步的那份也要它(日历的显示设置存在这里)。 */
export const settingsAccountKey = (cloud: AgentFilesBrain | undefined, userId: string): string | undefined => signedInIdentity(cloud, userId)?.settingsKey;

export function agentSyncScope(cloud: AgentFilesBrain | undefined, userId: string): string | null {
  return agentSyncIdentity(cloud, userId)?.scope ?? null;
}

// follow = 「跟着账号总闸」:总闸关的时候,单独开过的 Agent 改记成这个(不抹 revision,只增)
interface Permission { enabled: boolean; shared: boolean; revision?: number; follow?: boolean }
interface PermissionFile { accounts: Record<string, Permission> }
const permissionFile = (slug: string): string => assertSyncPath(agentsDir(), join(agentSyncDir(slug), '.cloudsync-accounts.json'));

function readPermissions(slug: string): PermissionFile {
  try {
    const data = JSON.parse(readSyncBytes(agentsDir(), permissionFile(slug))?.toString('utf8') ?? '{}');
    return { accounts: data.accounts && typeof data.accounts === 'object' ? data.accounts : {} };
  } catch { return { accounts: {} }; }
}

/**
 * 账号级总闸(2026-10-20 云同步开启方案 A + B 卡片):用户在首登卡片 / 引导 / 蓬洲云「同步」页对「Agents 与记忆」点的那一下,
 * 按云账号记在 agents/.cloudsync-default.json。没点过 = null(旧行为:只认每个 Agent 自己的同意)。
 * 开 = 没单独设过的 Agent 都算同意,默认 Agent 的记忆也共享(Brain 记忆同步要 enabled && shared);
 * 关 = 全停:单独开过的改记成 follow(跟着总闸),单独关过的照旧关;之后在 Agent 设置里单独再开的照开(不会开了又弹回去),
 *      总闸再开时 follow 的跟着回来。
 * All writers share agents/.memory.lock with desktop offline ownership and handover.
 */
type AccountDefault = AccountSyncDefault;
const defaultFile = (): string => assertSyncPath(agentsDir(), join(agentsDir(), '.cloudsync-default.json'));
function readDefaults(): Record<string, AccountDefault> {
  try {
    const data = JSON.parse(readSyncBytes(agentsDir(), defaultFile())?.toString('utf8') ?? '{}');
    return data.accounts && typeof data.accounts === 'object' ? data.accounts : {};
  } catch { return {}; }
}
/** 总闸读数(human/ 的同意):「我的资料」归新同步(contentOwns.human)时读作 false,旧通道不碰 human/。 */
/** 严格读:没有文件 = {};读不了 / 坏了就抛(读失败 ≠ 没人管:两位记号拿去核对和改写时不能把「不知道」当成「都归引擎」)。 */
function readDefaultsStrict(): Record<string, AccountDefault> {
  const raw = readSyncBytes(agentsDir(), defaultFile());
  if (raw === null) return {};
  const data = JSON.parse(raw.toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data.accounts !== undefined && (typeof data.accounts !== 'object' || data.accounts === null || Array.isArray(data.accounts)))) throw new Error('content sync owner file is malformed');
  // 每个账号的 owner 字段形状也要对:contentOwns.human 写成 "true" 之类读成 false 会让引擎以为 human/ 归自己(两个写者)
  const bool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
  for (const e of Object.values(data.accounts ?? {}) as unknown[]) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('content sync owner file is malformed');
    const x = e as { contentOwns?: unknown; owner?: unknown };
    if (x.owner !== undefined && typeof x.owner !== 'string') throw new Error('content sync owner file is malformed');
    if (x.contentOwns !== undefined) {
      const o = x.contentOwns as { human?: unknown; agents?: unknown } | null;
      if (!o || typeof o !== 'object' || Array.isArray(o) || !bool(o.human) || !bool(o.agents)) throw new Error('content sync owner file is malformed');
    }
  }
  return data.accounts ?? {};
}
export function agentSyncDefault(scope: string | null): boolean | null {
  if (!scope) return null;
  const d = readDefaults()[scope];
  if (contentOwnsOf(d).human) return false;
  return typeof d?.enabled === 'boolean' ? d.enabled : null;
}
/** 这个账号两位的当前值(契约 contracts/contentSyncOwner.ts);没有记录 = 两位都归引擎。 */
export function contentSyncOwnership(scope: string): ContentOwns {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  return contentOwnsOf(readDefaultsStrict()[scope]);
}
/** Strict owner bits plus the entry revision (cutover handover CAS): an unreadable file throws, a missing entry reads as revision 0. */
export function contentSyncOwnerState(scope: string): ContentOwns & { revision: number } {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  return ownerState(readDefaultsStrict()[scope]);
}
function ownerState(entry: AccountDefault | undefined) {
  if (entry?.revision !== undefined && (typeof entry.revision !== 'number' || !Number.isSafeInteger(entry.revision) || entry.revision < 0)) throw new Error('content sync owner file is malformed');
  return { ...contentOwnsOf(entry), revision: entry?.revision ?? 0 };
}

/** Called under the same directory lock as the handover intent. A release records a fence without changing either bit or revision. */
export function claimHumanCutover(scope: string, expectedRevision: number, fence: HumanCutoverFence): boolean {
  return withMemoryDirectoryLock(agentsDir(), () => {
    const accounts = readDefaultsStrict();
    const entry = accounts[scope];
    const owner = ownerState(entry);
    const prior = humanCutoverFence(entry);
    if (!(owner.human && prior?.txId === fence.txId && prior.mode === fence.mode)) {
      if (owner.revision !== expectedRevision || prior || (fence.mode === 'release' && !owner.human)) return false;
      accounts[scope] = { ...(fence.mode === 'flip' ? withContentOwns(entry, { human: true }) : entry), humanCutover: fence };
      atomicSyncWrite(agentsDir(), defaultFile(), JSON.stringify({ accounts }, null, 2));
    }
    try {
      const dir = openSync(agentsDir(), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch (e) { if (process.platform !== 'win32') throw e; }
    return true;
  });
}
export function readHumanCutoverFence(scope: string): HumanCutoverFence | undefined {
  const entry = readDefaultsStrict()[scope];
  return contentOwnsOf(entry).human ? humanCutoverFence(entry) : undefined;
}
/** 只改给的那一位或两位(智库同步第 2 步:human 单独交接、单独读回)。
 *  abort:false(卡三交接 human 给 Human 库,§6.2 D1):不中止在途的同步请求,让它们自然结束 —— 中止的请求服务端照样可能收下,
 *  结果反而不明。revision 照样 +1:在途那一轮下一次 guard() 就抛(总闸那份同意比 revision、按 Agent 的 human 共享在 owner 位翻了时读作关),不再发新请求。 */
export function setContentSyncOwnership(scope: string, patch: Partial<ContentOwns>, opts: { abort?: boolean } = {}): void {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  withMemoryDirectoryLock(agentsDir(), () => {
    const accounts = readDefaultsStrict();
    accounts[scope] = withContentOwns(accounts[scope], patch);
    atomicSyncWrite(agentsDir(), defaultFile(), JSON.stringify({ accounts }, null, 2));
  });
  if (opts.abort !== false) invalidateAgentSyncOperations();
}
/** Exclusive ownership prevents legacy per-agent discovery from bypassing folder rules.
 *  老接口(旧 claim):两位一起改,落盘形状和第 2 步之前一字不差(开 = 只有 owner:'content',关 = 都不写;见 withLegacyContentOwner)。
 *  读用严格读:总闸文件读不了就抛、不写(不拿一份空的盖掉别的账号)。 */
export function setContentSyncOwner(scope:string,enabled:boolean):void {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  withMemoryDirectoryLock(agentsDir(), () => {
    const accounts = readDefaultsStrict();
    accounts[scope] = withLegacyContentOwner(accounts[scope], enabled);
    atomicSyncWrite(agentsDir(), defaultFile(), JSON.stringify({ accounts }, null, 2));
  }); invalidateAgentSyncOperations();
}
export function setAgentSyncDefault(scope: string, enabled: boolean): void {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  const owns = contentOwnsOf(readDefaults()[scope]);
  if(owns.human||owns.agents)throw new Error('Folder rules own content sync; manage it in Penzor Cloud.');
  if (!enabled) {
    // 先把单独开着的改成跟着总闸,再落总闸:中途崩了,重点一次「关」就补齐
    let dirs: import('node:fs').Dirent[] = [];
    try { dirs = readdirSync(agentsDir(), { withFileTypes: true }); } catch { /* 还没有 agents 目录 */ }
    for (const e of dirs) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const slug = e.name;
      let dir: string;
      try { dir = agentSyncDir(slug); } catch { continue; } // 名字不是合法 Agent 目录就跳过
      let changed = false;
      // 锁 / 写失败照样抛:关不干净就不能报「关好了」(总闸也不落),让用户再点一次
      withMemoryDirectoryLock(dir, () => {
        const data = readPermissions(slug);
        const cur = data.accounts[scope];
        if (!cur?.enabled || cur.follow) return;
        // 只把 enabled 交给总闸;shared 原样留着,总闸再开时不改变它共不共享记忆
        data.accounts[scope] = { enabled: false, shared: cur.shared === true, follow: true, revision: (cur.revision ?? 0) + 1 };
        atomicSyncWrite(agentsDir(), permissionFile(slug), JSON.stringify(data, null, 2));
        changed = true;
      });
      if (changed) { const key = consentKey(slug, scope); consentControllers.get(key)?.abort(new Error('agent sync consent changed')); consentControllers.delete(key); }
    }
  }
  withMemoryDirectoryLock(agentsDir(), () => {
    const accounts = readDefaultsStrict();
    const owns = contentOwnsOf(accounts[scope]);
    if (owns.human || owns.agents || humanCutoverFence(accounts[scope])?.mode === 'release') {
      throw new Error('Folder rules own content sync; manage it in Penzor Cloud.');
    }
    accounts[scope] = { enabled, revision: (accounts[scope]?.revision ?? 0) + 1 };
    atomicSyncWrite(agentsDir(), defaultFile(), JSON.stringify({ accounts }, null, 2));
  });
  // 总闸一动,这个账号下所有在途的同意都作废(capture 比的是 revision,两份都只增,和也只增)
  for (const [key, c] of consentControllers) if (key.endsWith(`:${scope}`)) { c.abort(new Error('agent sync consent changed')); consentControllers.delete(key); }
}

/** 总闸开着这一刻的同意(human/ 上云用):总闸再被点一下(关或重开)就作废,和 captureAgentSyncPermission 同一个口径。 */
export function captureAgentSyncDefault(scope: string): () => void {
  const initial = readDefaults()[scope];
  if (initial?.enabled !== true) throw new Error('agent sync consent required');
  return () => {
    const current = readDefaults()[scope];
    if (current?.enabled !== true || current.revision !== initial.revision) throw new Error('agent sync consent changed');
  };
}

/** Legacy cloud_sync=true has no owner and cannot authorize a newly selected cloud account.
 *  area:这份同意拿去做什么。'agents'(缺省)= 同步这个 Agent 的文件夹,新同步管 Agents 时读作关;
 *  'human' = 凭这个 Agent 的 shared 同步「我的资料」,只看 human 那一位(第 2 步:Agents 归新同步、human 仍归引擎的机器,
 *  靠某个 Agent 的 shared 授权同步 human/ 的那一类不能因此停掉)。 */
export function agentSyncPermission(slug: string, scope: string | null, area: 'agents' | 'human' = 'agents'): Permission {
  if (!scope) return { enabled: false, shared: false };
  const permission = readPermissions(slug).accounts[scope];
  // human/ 拿这份同意去写:总闸文件读不了 / 坏了(不是没有)= 不知道 human 归谁 = 不共享、停写,别当成「没人管」照旧同步
  // (human 归新同步时,那份读不出来的 contentOwns 正是拦住旧通道的那一位)。agents 区照第 2 步之前的宽松读(Agents 同步第 0 步起封着)。
  let master: AccountDefault | undefined;
  if (area === 'human') { try { master = readDefaultsStrict()[scope]; } catch { return { enabled: false, shared: false }; } }
  else master = readDefaults()[scope];
  const owns = contentOwnsOf(master);
  if (area === 'human' ? owns.human : owns.agents) return { enabled: false, shared: false, revision: master?.revision };
  const revision = (permission?.revision ?? 0) + (master?.revision ?? 0);
  if (permission?.follow) return master?.enabled === true ? { enabled: true, shared: permission.shared === true, revision } : { enabled: false, shared: false, revision };
  if (permission) return { enabled: permission.enabled === true, shared: permission.shared === true, revision };
  if (master?.enabled === true) return { enabled: true, shared: slug === DEFAULT_AGENT_SLUG, revision };
  return { enabled: false, shared: false, revision };
}

const consentControllers = new Map<string, AbortController>();
const consentKey = (slug: string, scope: string): string => `${agentSyncDir(slug)}:${scope}`;
/** 只凭总闸同意的在途同步(human/)用:总闸一动(setAgentSyncDefault 中止所有 `…:<scope>` 键)就取消请求,不只是回包后判失败。 */
export function agentSyncDefaultSignal(scope: string): AbortSignal {
  const key = `default:${scope}`;
  let controller = consentControllers.get(key);
  if (!controller) { controller = new AbortController(); consentControllers.set(key, controller); }
  return controller.signal;
}
export function agentSyncConsentSignal(slug: string, scope: string): AbortSignal {
  const key = consentKey(slug, scope);
  let controller = consentControllers.get(key);
  if (!controller) { controller = new AbortController(); consentControllers.set(key, controller); }
  return controller.signal;
}
export function setAgentSyncPermission(slug: string, scope: string, enabled: boolean, shared = false): void {
  withMemoryDirectoryLock(agentSyncDir(slug), () => {
    const data = readPermissions(slug);
    if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
    data.accounts[scope] = { enabled, shared: enabled && shared, revision: (data.accounts[scope]?.revision ?? 0) + 1 };
    atomicSyncWrite(agentsDir(), permissionFile(slug), JSON.stringify(data, null, 2));
  });
  const key = consentKey(slug, scope);
  consentControllers.get(key)?.abort(new Error('agent sync consent changed'));
  consentControllers.delete(key);
}

let sourceController = new AbortController();
/** Source replacement revokes every in-flight operation, including fire-and-forget post-run sync. */
export function invalidateAgentSyncOperations(): void {
  sourceController.abort(new Error('cloud account/source changed'));
  sourceController = new AbortController();
}
export function agentSyncOperationSignal(signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, sourceController.signal]) : sourceController.signal;
}
/** A captured consent revision cannot become valid again after revoke + re-enable. */
export function captureAgentSyncPermission(slug: string, scope: string, shared = false, area: 'agents' | 'human' = 'agents'): () => void {
  const initial = agentSyncPermission(slug, scope, area);
  if (!initial.enabled || (shared && !initial.shared)) throw new Error('agent sync consent required');
  return () => {
    const current = agentSyncPermission(slug, scope, area);
    if (!current.enabled || (shared && !current.shared) || current.revision !== initial.revision) throw new Error('agent sync consent changed');
    agentSyncDir(slug);
  };
}

/**
 * 界面 / 工具删掉的 Agent(10-28):目录连同影子、授权一起没了,下次同步会把云端那份当成「别的设备新建的」整份拉回来。
 * 删之前按账号记一笔 `agents/.cloudsync-deleted/<slug>/<账号>`,同步先把这个账号云端那份删掉(删除胜,和网页删 Agent 一样)再做别的。
 * 只记这时还开着同步的账号(有影子的,加上授权 / 总闸里出现过的 —— 第一次上传还没落影子时就删,也得记上):关了同步的 Agent,云端那份不归本机管。
 * 直接在访达里删文件夹不记,照旧拉回(没有 ≠ 删了)。返回「撤销」:本地没删成时调用,只撤这一次新记的。
 */
const REMOVED_DIR = '.cloudsync-deleted';
const removedDir = (slug: string): string => { agentSyncDir(slug); return assertSyncPath(agentsDir(), join(agentsDir(), REMOVED_DIR, slug)); };
export const AGENT_SYNC_SHADOW_RE = /^\.cloudsync-([a-f0-9]{64})\.json$/;
/** 这个 Agent 现在同步到哪些账号(授权、主开关缺省、已有影子三处取并集,再按授权判)。卸载确认框的「云端副本」那行也看它。 */
export function agentSyncedScopes(slug: string): string[] {
  const scopes = new Set([...Object.keys(readPermissions(slug).accounts), ...Object.keys(readDefaults())]);
  try { for (const name of readdirSync(agentSyncDir(slug))) { const m = AGENT_SYNC_SHADOW_RE.exec(name); if (m) scopes.add(m[1]); } } catch { /* 目录已经没了 */ }
  return [...scopes].filter((scope) => /^[a-f0-9]{64}$/.test(scope) && agentSyncPermission(slug, scope).enabled);
}
export function recordAgentRemoval(slug: string): () => void {
  const added: string[] = [];
  for (const scope of agentSyncedScopes(slug)) {
    const file = join(removedDir(slug), scope);
    if (readSyncBytes(agentsDir(), file) === null) added.push(scope);
    atomicSyncWrite(agentsDir(), file, String(Date.now()));
  }
  return () => { for (const scope of added) clearAgentRemoval(slug, scope); };
}
export function pendingAgentRemovals(scope: string): string[] {
  let slugs: string[];
  try { slugs = readdirSync(assertSyncPath(agentsDir(), join(agentsDir(), REMOVED_DIR))); } catch { return []; }
  return slugs.filter((slug) => { try { return readSyncBytes(agentsDir(), join(removedDir(slug), scope)) !== null; } catch { return false; } });
}
export function clearAgentRemoval(slug: string, scope: string): void {
  const dir = removedDir(slug);
  rmSync(join(dir, scope), { force: true });
  try { rmdirSync(dir); } catch { /* 还有别的账号没删完 */ }
}
/** 从回收站恢复后:撤掉删除记录(不然下轮同步把云端再删一遍),丢掉影子(影子记着「这些文件同步过」,云端却是删除标记,
 *  会被判成别处删了)。授权 .cloudsync-accounts.json 留着:恢复 = 照原样接着同步,下轮整份重新上传。 */
export function forgetAgentRemoval(slug: string): void {
  rmSync(removedDir(slug), { recursive: true, force: true });
  try { for (const name of readdirSync(agentSyncDir(slug))) if (AGENT_SYNC_SHADOW_RE.test(name)) rmSync(join(agentSyncDir(slug), name), { force: true }); } catch { /* 没有影子 */ }
}
