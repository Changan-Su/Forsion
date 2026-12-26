/**
 * standalone 形态的共享装配:host(嵌入式 PGlite / 外部 PG)、brain(httpBrain / multiBrain)、
 * 沙箱探测。被 standalone/main.ts(server 前端)与 cli/main.ts(终端前端)共用,杜绝漂移。
 */
import { localHostCredential } from '../core/phoneMode.js';
import { hostSpawnDenied } from '../core/hostSpawn.js';
import { execFile } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { query } from '../core/db.js';
import { configFile, providersFile as homeProvidersFile, pgdataDir, stateDbPath } from '../core/tanguHome.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import type { HostServices } from '../seams/hostServices.js';
import type { CloudBrainServices } from '../seams/cloudBrain.js';
import { createLocalHost } from '../adapters/standalone/localHost.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { createEmbeddedHost } from '../adapters/standalone/embeddedHost.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createModelTicketHttpBrain } from './modelTickets.js';
import { cloudCredential } from './tokenFile.js';
import { managedAmadeusCredential } from './credStore.js';
import { createMultiBrain } from '../adapters/standalone/multiBrain.js';
import { withOutboundMasking } from '../llm/outboundMask.js';
import { withPluginModelProviders } from '../llm/pluginModels.js';
import { createLocalAssets } from '../adapters/standalone/localAssetsBrain.js';
import { createLocalMemoryBrain } from '../adapters/standalone/localMemoryBrain.js';
import { setSyncSources } from '../services/memorySyncService.js';
import { installForsionGit } from '../services/forsionGit.js';
import { installGithubGit } from '../services/githubGit.js';
import { createProviderRegistry, type DirectProvider } from '../llm/providerRegistry.js';
import { readSubscriptionProviders } from '../llm/providerOAuth.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { getRawSection } from '../core/config.js';
import type { StandaloneConfig } from './config.js';
import { setCloudTokenSource } from '../services/cloudAccount.js';

function readProvidersJson(path: string, label: string, warnMissing: boolean, strict = false): DirectProvider[] {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.providers) ? parsed.providers : null;
    if (!arr) {
      if (strict) throw new Error('Invalid provider list');
      console.warn(`[tangu] ${label} 既不是数组也不是 { providers: [...] },已忽略: ${path}`);
      return [];
    }
    return arr;
  } catch {
    if (strict) throw new Error('Cannot read provider list');
    if (warnMissing) console.warn(`[tangu] 读取 ${label} 失败,已忽略`);
    return []; // home providers.json 不存在是常态,静默
  }
}

/** config.json 的 providers 段优先;缺失回落 legacy ~/.tangu/providers.json(过渡/单测)。 */
function configProviders(): DirectProvider[] {
  const sec = getRawSection('providers');
  if (sec !== undefined) return Array.isArray(sec) ? sec : [];
  return readProvidersJson(homeProvidersFile(), '~/.tangu/providers.json', false);
}

// Desktop writes the section even when the last provider is deleted. A missing section is
// therefore a failed reload. Reading here must not restore a backup or consult a legacy file.
function savedProviders(): DirectProvider[] {
  let list: unknown;
  try { list = JSON.parse(readFileSync(configFile(), 'utf8'))?.providers; }
  catch { throw new Error('Cannot read provider list'); }
  if (!Array.isArray(list)) throw new Error('Missing provider list');
  return list;
}

function validRoute(p: DirectProvider): boolean {
  if (typeof p?.providerId !== 'string' || !p.providerId.trim() || p.providerId.includes('/') ||
      typeof p.baseUrl !== 'string' || !/^https?:\/\//i.test(p.baseUrl) ||
      (p.protocol !== undefined && !['openai', 'openai-responses', 'anthropic-messages', 'grok-build'].includes(p.protocol)) ||
      (p.apiKey !== undefined && typeof p.apiKey !== 'string') ||
      (p.accountId !== undefined && typeof p.accountId !== 'string')) return false;
  try {
    const url = new URL(p.baseUrl.replace(/\/+$/, ''));
    if (!url.hostname || url.username || url.password) return false;
  } catch { return false; }
  return [p.modelIds, p.imageModelIds, p.videoModelIds, p.ttsModelIds, p.noVisionModelIds]
    .every(ids => ids === undefined || (Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.trim()))) &&
    [p.fastTiers, p.ultrafastTiers].every(tiers => tiers === undefined || (tiers && typeof tiers === 'object' &&
      !Array.isArray(tiers) && Object.values(tiers).every(value => typeof value === 'string')));
}

/**
 * 合并直连 provider 各来源,优先级(同 providerId 先到先得):
 *   CLI/env inline > --providers-file > config.json providers 段(desktop Providers 页写入)> OAuth 登录派生。
 * 显式配置永远压过订阅登录。重读和回退启动都要求能读到已保存的列表。
 */
export function loadProviders(cfg: StandaloneConfig, reload = false): DirectProvider[] {
  const explicit: DirectProvider[] = [
    ...cfg.providers,
    ...(cfg.providersFile ? readProvidersJson(cfg.providersFile, 'providers-file', true, reload) : []),
    ...(reload ? savedProviders() : configProviders()),
  ];
  // Only the subscription loader can pair a renewable credential with its official endpoint.
  const merged = explicit.map(p => p?.oauth ? { ...p, oauth: false } : p)
    .concat(reload ? readSubscriptionProviders() : cfg.oauthProviders ?? []);
  const seen = new Set<string>();
  return merged.filter((p) => {
    if (reload && !validRoute(p)) throw new Error('Invalid provider configuration');
    if (!p?.providerId || !p?.baseUrl) return false;
    if (seen.has(p.providerId)) return false;
    seen.add(p.providerId);
    return true;
  });
}

function dockerAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    if (hostSpawnDenied('docker probe')) { resolve(false); return; }
    const p = execFile('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, windowsHide: true }, (err) => resolve(!err));
    p.on('error', () => resolve(false));
  });
}

export async function resolveSandboxMode(cfg: StandaloneConfig): Promise<'docker' | 'none'> {
  if (cfg.sandbox === 'docker') return 'docker';
  if (cfg.sandbox === 'none') return 'none';
  const ok = await dockerAvailable(); // auto
  if (!ok) console.warn('[tangu] 未检测到 docker → 沙箱禁用(run_python/pip_install 不可用)。');
  return ok ? 'docker' : 'none';
}

/**
 * 装配 host:配了 --db → 外部 Postgres(localHost);否则 → 嵌入式 **SQLite/WAL**(零安装,落 state.db)。
 * TUI/standalone/desktop 三端默认同指 ~/.tangu/state.db,WAL 一写多读 → 本地会话/run 跨前端共享。
 * 返回 host + 跑「base schema」的函数 + 存储描述。(回退:env TANGU_EMBED=pglite 走旧 PGlite,不共享。)
 */
export async function setupHost(
  cfg: StandaloneConfig,
): Promise<{ host: HostServices; runBaseSchema: () => Promise<void>; storage: string }> {
  if (cfg.databaseUrl) {
    const { host, pool } = createLocalHost({ databaseUrl: cfg.databaseUrl, localToken: localHostCredential(cfg), userId: cfg.userId });
    return { host, runBaseSchema: async () => { await pool.query(STANDALONE_SCHEMA); }, storage: '外部 Postgres' };
  }
  const inMemory = cfg.dataDir === 'memory';
  // 回退闸:TANGU_EMBED=pglite 仍走旧 PGlite(单进程,不与他端共享),用于排障/回滚。
  if (process.env.TANGU_EMBED === 'pglite') {
    const dataDir = inMemory ? undefined : (cfg.dataDir || pgdataDir());
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    const { host, db } = await createEmbeddedHost({ dataDir, localToken: localHostCredential(cfg), userId: cfg.userId });
    return { host, runBaseSchema: async () => { await db.exec(STANDALONE_SCHEMA); }, storage: inMemory ? 'PGlite(内存)' : `PGlite(${dataDir})` };
  }
  // 默认:原生 SQLite(WAL)。dataDir 是文件路径('memory'=内存库);三端默认同指 ~/.tangu/state.db。
  const dbPath = inMemory ? 'memory' : (cfg.dataDir || stateDbPath());
  const { host, db } = createSqliteHost({ dataDir: dbPath, localToken: localHostCredential(cfg), userId: cfg.userId });
  return {
    host,
    runBaseSchema: async () => { db.exec(toSqliteDDL(STANDALONE_SCHEMA)); },
    storage: inMemory ? 'SQLite(内存)' : `SQLite(${dbPath})`,
  };
}

/**
 * brain:有直连 provider 则 multiBrain(本地命中走直连,其余委托 Forsion);否则纯 httpBrain。
 * 再叠两层本地 overlay:
 *   - assets:包内置 skills/ + ~/.tangu/skills/ 磁盘技能(`local:` 前缀,面板/use_skill 自动可见)。
 *   - memory:**本地优先**记忆/日志(~/.tangu/memory/),运行时不打网络;与 Forsion Brain 的同步由
 *     out-of-band 的 memorySync 服务负责(见 services/memorySync.ts),不在热路径。
 * httpBrain 仍构造(供同步服务调用云端 memory/log 端点),但不再是运行时 memory 来源。
 */
export function buildBrain(cfg: StandaloneConfig, opts: { managedByDesktop?: boolean; requireSavedProviders?: boolean } = {}): {
  brain: CloudBrainServices; providers: DirectProvider[]; readProviderBrain?: () => CloudBrainServices;
} {
  const credential = cloudCredential(cfg);
  const amadeusToken = opts.managedByDesktop && !cfg.tokenFile ? managedAmadeusCredential(cfg.cloudUrl, cfg.token) : undefined;
  const httpBrain = createHttpBrain({ cloudUrl: cfg.cloudUrl, token: credential, amadeusToken,
    desktopRouteFile: opts.managedByDesktop ? process.env.FORSION_DESKTOP_SERVICE_ROUTES : undefined });
  // 建 run 时记下当时的云端账号、恢复时核对(换了账号的不续、旧账号排队的不跑):services/cloudAccount.ts
  setCloudTokenSource(typeof credential === 'function' ? credential : () => credential);
  const providers = loadProviders(cfg, opts.managedByDesktop && opts.requireSavedProviders);
  const localMemory = createLocalMemoryBrain();
  const assets = createLocalAssets(httpBrain.assets);
  const forProviders = (list: DirectProvider[]): CloudBrainServices => {
    const base = withPluginModelProviders(list.length ? createMultiBrain(httpBrain, createProviderRegistry(list)) : httpBrain);
    // 发给模型前脱敏:包在出站唯一的口子上,直连 / 订阅 / Forsion 云端一视同仁(llm/outboundMask.ts)
    return { ...base, llm: withOutboundMasking(base.llm), assets, memory: localMemory };
  };
  const brain = forProviders(providers);
  // 同步源:云端 httpBrain(有 agentFiles 每-agent 镜像 + memory 旧全局端点)。每-agent 桶在 syncNow 内
  // 按 cloudSync + 固定 baseDir 解析,不再依赖单 store/ALS(根治「只同步 xyra」bug)。
  setSyncSources({ brain: httpBrain });
  // Forsion Git 的推拉凭据提供方(登记在 services/gitCredentials 的接缝上)。没配云端地址 / 没登录 → httpBrain 不挂 git 服务 →
  // 这里是卸掉:项目的推送 / 拉取照用户自己的 git 配置跑,与没有这项功能时一样。
  installForsionGit(httpBrain.git);
  // 绑定的 GitHub 账号:远端在 github.com 时用它推拉(同一个接缝上的另一个提供方)。没登录 / 云端没开绑定 → 照现状。
  installGithubGit(httpBrain.github);
  return { brain, providers, ...(opts.managedByDesktop ? { readProviderBrain: () => forProviders(loadProviders(cfg, true)) } : {}) };
}

/**
 * 多账号模式(standalone/multiAccount.ts)的底层 brain:只从 env / CLI 来(不读任何账号的 config.json、不读 auth.json、
 * 不接 OAuth 订阅),没有副作用(不装同步源、不装 git 凭据、不登记云端账号源)。**不包**脱敏 / 本地记忆 / 本地技能 ——
 * 那几层在 createMultiAccountApp 里包,测试注入的假 brain 走同一条路。
 * 发往 server 的请求不用进程凭据(TANGU_TOKEN / --token / 引擎 .env 一概不认),每次现取当前账号的模型票(standalone/modelTickets.ts)。
 */
export function buildMultiAccountBaseBrain(cfg: StandaloneConfig): CloudBrainServices {
  if (cfg.token || cfg.tokenFile) console.warn('[tangu] multi-account: the process cloud token is ignored; server model calls use each account\'s model ticket');
  const httpBrain = createModelTicketHttpBrain(cfg.cloudUrl);
  const seen = new Set<string>();
  const providers = [...cfg.providers, ...(cfg.providersFile ? readProvidersJson(cfg.providersFile, 'providers-file', true) : [])]
    .filter((p) => !!p?.providerId && !!p?.baseUrl && !seen.has(p.providerId) && !!seen.add(p.providerId));
  return providers.length ? createMultiBrain(httpBrain, createProviderRegistry(providers)) : httpBrain;
}

/**
 * 修复历史 mis-tag:runs.ts 曾硬编码 app_id='ai-studio',standalone 本地库经它自动建的会话/run
 * 被错误标记,TUI 的 /sessions(按 app_id='tangu' 过滤)看不见。幂等,一次跑完即静默。
 * ⚠️ 仅 standalone 本地库(PGlite / 用户自带 PG)调用——绝不可在共享云库(microserver/worker)上跑。
 * 须在 configureTangu + runMigration 之后调用(query 经 deps().host)。
 */
export async function fixLegacyAppIds(): Promise<void> {
  try {
    await query(`UPDATE chat_sessions SET app_id = 'tangu' WHERE app_id = 'ai-studio'`);
    await query(`UPDATE agent_runs SET app_id = 'tangu' WHERE app_id = 'ai-studio'`);
  } catch (e: any) {
    console.warn('[tangu] legacy app_id 修正失败(忽略):', e?.message || e);
  }
}
