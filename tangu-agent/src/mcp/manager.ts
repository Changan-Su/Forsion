import { assertHostSpawnAllowed } from '../core/hostSpawn.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
/**
 * MCP 管理器(仅 standalone/TUI 组装;deps().mcp 可选——microserver/worker 不构造,云端零影响):
 *   - 进程启动时连接 ~/.tangu/mcp.json 启用的 server(stdio / Streamable HTTP / SSE),并行、单个最多 30s
 *   - listTools 缓存按 (server, tool) 字典序 → 工具 defs 字节级稳定(prompt 缓存纪律)
 *   - server 发 tools/list_changed → 后台刷新缓存,但**只对新 run 生效**(toolsForRun 每 run 取一次快照)
 *   - 断线自愈(方案 2026-09-26 §3.3 M3):只认 client 的 onclose(stdio 子进程退出 / 显式关闭)——
 *     transport 的 onerror 多是良性事件(SSE GET 流重试、405 等),绝不据此重建连接。断线 / 启动没连上的
 *     server 进后台重试(退避 5s 起翻倍、封顶 5min),连上后进入**下一个** run 的快照,在飞 run 的工具集不动。
 *     有状态 Streamable HTTP server 重启后旧 session 回 404(规范要求客户端重新 initialize):这是调用结果,
 *     不是 onerror —— 就地重连并重发一次(404 说明 server 没处理这条请求)。
 *   - 跨 server 撞名(M4)按**配置**判归属,不按「此刻连上了谁」:server 名消毒后相同 → 启动时整个拒绝后到者(名字典序);
 *     列完工具才撞上的桥接名(截断 / `a`+`b__c` 对 `a__b`+`c`)→ 进程级归属表,先认领者永久持有,别的 server 永远拿不到 ——
 *     否则前者一掉线,同一个桥接名就在下个 run 指向另一个 server,会话级「始终允许」(按裸工具名)随之串过去
 *   - 名字占用设备 MCP 保留命名空间(`dev_*` / `dev`)的 server 不连接,如实列成 error(方案 §4.6-3)
 *   - 结果与**错误**都是第三方内容:McpError 的 message、HTTP 错误响应正文同样进不可信围栏(M6)
 *   - callTool 带超时:缺省 60s 内既没结果也没进度才判超时,一直报进度最多等 30min;配置写了 timeoutMs 就是硬时限,不续;
 *     超时会通知 server 取消,但它可能仍在执行,回给模型的话要写明重试前先确认
 *   - stdio server 的 stderr 一直读着,启动失败时把末尾一小段(遮掉配置里的值)放进 status.serverOutput(stdioTransport.ts)
 *   - dispose 关闭全部连接(stdio 杀子进程)并撤掉重试定时器,process.on('exit') 兜底
 *   - 远端 server 回 401(刷新也救不回)→ 「待登录」:不后台重试、不懒重连(免得反复打对方的授权服务器),
 *     调用时回一句让用户去设置里登录;登录成功只重连这一个 server,新工具从下一个 run 起出现(oauth.ts)
 *   - 连接器(mcp.json 带 `connector`,connectors.ts):地址模板里的 `{userKey}` 连接时才换成本机 Key,没 Key = 待登录(填 Key);
 *     报错 / 日志 / 回给模型的文本先把 Key 换回模板。目录 alwaysAsk 里的工具经 setMcpApprovalLookup 进「每次都问」
 */
import { CatalogClient } from './toolPages.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { TailingStdioTransport, hideConfigured } from './stdioTransport.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { sameOriginFetch } from './sameOriginFetch.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadRawMcpServers, readMcpServersForReload, enabledServers, inferTransport, isReservedServerName, RESERVED_SERVER_ERROR, type McpServerConfig } from './config.js';
import { bridgeTool, contentToResult, restoreParamNames, fenceMcpText, sanitizePart, type LoadedMcpTool, type McpImage } from './toolBridge.js';
import { toolSubprocessEnv } from '../sandbox/credentialEnv.js';
import { withBearer, loginServer, forgetServer, hasTokens, serverKey, loadUserKey, saveUserKey, type AuthHint } from './oauth.js';
import { isUserKeyUrl, fillUserKey, redactKey, connectorToolAlwaysAsk, setMcpApprovalLookup } from './connectors.js';

const DEFAULT_CALL_TIMEOUT_MS = 60_000; // 多久没有结果、也没有进度就判超时
const CALL_TOTAL_TIMEOUT_MS = 30 * 60_000; // server 一直报进度时的总上限
const CONNECT_TIMEOUT_MS = 30_000;
const RESULT_CAP_CHARS = 50_000;
const ERROR_CAP_CHARS = 500; // 错误信息:server 可控 + 可能回显 headers/env(凭证防漏),截短
const RECONNECT_COOLDOWN_MS = 15_000; // 懒重连冷却:死 server 不会每次调用都重连
const RETRY_BASE_MS = 5_000; // 后台重试退避起点,逐次翻倍
const RETRY_MAX_MS = 300_000; // 退避封顶
const DISPOSE_WAIT_MS = 5_000; // dispose 等在飞连接收尾的上限(SDK stdio close 自带 2s 优雅退出 + 2s SIGTERM)
const STABLE_MS = 60_000; // 连上后撑过这么久再断,才把退避清零(连上即崩的 server 不会 5s 一次地无限拉起)

export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  status: 'connected' | 'connecting' | 'error' | 'disabled' | 'needs-login' | 'logging-in';
  toolCount: number;
  /** 远端 server 在本机存着 OAuth 令牌 / Key(设置页据此显示「断开」)。 */
  signedIn?: boolean;
  /** 地址里有 `{userKey}`:待登录时要用户填 Key,不走 OAuth。 */
  auth?: 'user-key';
  /** 连接器目录 id(mcp.json 的 `connector` 标记)。 */
  connector?: string;
  error?: string;
  /** 本地 server 启动失败前打印的最后一小段(已遮密钥)。第三方内容:给模型看要圈进不可信围栏。 */
  serverOutput?: string;
  /** 插件自带的 server:来自哪个引擎插件(用户 mcp.json 里的没有这个字段)。 */
  origin?: { pluginId: string; pluginName: string };
}

export interface McpManagerOptions {
  /** Host run barrier; configuration changes may close stdio processes and must wait until idle. */
  canReload?: () => boolean;
  /** 先监听的宿主允许启动中取快照。只有首轮为已选的连接共用这段等待时间。 */
  firstRunWaitMs?: number;
  reconnectCooldownMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  callTotalTimeoutMs?: number;
}

export interface McpCallResult {
  /** 已圈进不可信围栏的文本(或引擎自己的 `Error: …` 说明)。 */
  text: string;
  isError: boolean;
  /** server 返回的图片(由调用方经 collectImage 回灌)。 */
  images?: McpImage[];
}

interface ServerEntry {
  name: string;
  cfg: McpServerConfig;
  transport: 'stdio' | 'http' | 'sse';
  client: Client | null;
  refresh?: object;
  tools: LoadedMcpTool[];
  status: McpServerStatus['status'];
  error?: string;
  serverOutput?: string;
  lastReconnectAt?: number; // 最近一次连接尝试时刻(懒重连冷却用;后台重试也记)
  connecting: Promise<void> | null; // 在飞的连接(后台重试与懒重连共用一次)
  pendingClient: Client | null; // 正在 initialize 的 client(dispose 要能关掉它,否则留下 stdio 子进程)
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryAttempt: number;
  connectedAt: number;
  configError: boolean; // 缺 command/url、保留名、server 名撞名之类的确定性错误:不连接、不重试
  needsLogin: boolean; // 401 且刷新救不回:不连接、不重试,等用户登录
  authHint?: AuthHint;
  loginUrl?: string; // 登录进行中:授权页地址(再点一次登录 = 重新打开它)
  userKey?: string; // 本次连接填进地址的 Key:只用来连接和脱敏,不出这个对象
  /** 桥接名 → 它在本进程里指过的远端工具名(只增):alwaysAsk 按这份判,工具列表变了旧快照照样拦得住。 */
  boundRemote: Map<string, Set<string>>;
  origin?: McpServerStatus['origin'];
}

const ABORTED: McpCallResult = { text: 'Error: MCP call aborted (the run was stopped).', isError: true };
const needsLoginResult = (name: string, key = false): McpCallResult => ({
  text: key
    ? `Error: MCP server "${name}" needs the user's key. Ask the user to open Settings → MCP servers and enter the key for "${name}". Do not retry this tool until they have.`
    : `Error: MCP server "${name}" needs the user to sign in again. Ask the user to open Settings → MCP servers and click Sign in next to "${name}". Do not retry this tool until they have.`,
  isError: true,
});

type CallTimeout = 'configured' | 'idle' | 'total';
function timeoutResult(kind: CallTimeout, ms: number, sawProgress: boolean): McpCallResult {
  const t = `${ms / 1000} seconds`;
  const why = kind === 'configured' ? `no result within the timeoutMs configured for this server (${t})`
    : kind === 'total' ? `the server kept reporting progress but did not finish within the total limit of ${t}`
      : sawProgress ? `the server stopped reporting progress and sent no result for ${t}`
        : `no result or progress from the server for ${t}`;
  return {
    text: `Error: MCP call timed out: ${why}. A cancellation was sent, but the operation may still be running or may already have completed on the server. Before retrying, check whether it took effect, so that it is not submitted twice.`,
    isError: true,
  };
}

/** 等 p 落定,或 signal 先触发(返回 true = 被中止)。p 自己不因中止而取消(共享的后台连接照常走完)。 */
async function waitOrAbort(p: Promise<unknown>, signal?: AbortSignal): Promise<boolean> {
  const settled = p.then(() => false, () => false);
  if (!signal) return settled;
  if (signal.aborted) return true;
  let onAbort!: () => void;
  const aborted = new Promise<boolean>((resolve) => {
    onAbort = () => resolve(true);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([settled, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export interface McpManager {
  /** 工具权限立即生效，空闲时才替换服务。先监听的启动期只等配置生效，其他时候还等旧连接关闭、新连接列完工具。 */
  reloadConfig(): Promise<void>;
  /** 进程共用一次等待。首个可使用 MCP 的轮次即使没有在连的服务也会用掉它。中止时正常返回，不取消连接。 */
  waitForStartup?(enabledServerNames: string[] | undefined, signal: AbortSignal): Promise<void>;
  /** 每轮按服务名取一次快照。启动中任何查询（含设置页）都会按服务名字典序永久认领无冲突的桥接名。
   * includeOff 只供设置页列出已关闭的工具，不能用于下发。 */
  toolsForRun(enabledServerNames?: string[], opts?: { includeOff?: boolean }): Map<string, LoadedMcpTool>;
  callTool(bridged: LoadedMcpTool, args: Record<string, any>, signal?: AbortSignal): Promise<McpCallResult>;
  listStatus(): McpServerStatus[];
  /** 连接(启动时调用一次;失败的 server 记错误不阻断其他,转后台重试)。 */
  start(): Promise<void>;
  /** 插件自带的 server(pluginServers.ts):在 run 之间加进来并开始连接。与已有 server 撞名的记成 error、不连。
   *  start() 之前调用的排队,等 mcp.json 的 server 都登记完再加(用户的先占名)。 */
  addServers(origin: { id: string; name: string }, servers: Record<string, McpServerConfig>): void;
  /** 关掉并移出某插件的全部 server(stdio 杀子进程)。桥接名的归属不释放:同一插件再启用时原样认领回来。 */
  removeServers(pluginId: string): Promise<void>;
  /** 这个 server 名此刻归谁(拓展的 MCP 只在名字没人占时才加,见 pluginServers):undefined = 没人;'' = 用户 mcp.json;
   *  否则是插件 id(含消毒后撞同一个 `mcp__<名>__` 前缀的那个)。还没 start(用户配置没登记完)、保留名 → null(拿不准)。 */
  serverNameHolder?(name: string): string | null | undefined;
  /** 交互登录 mcp.json 里的远端 server。返回授权页地址(宿主开浏览器);刷新就成了 = 不带 url。之后在后台等回调、换令牌、重连。 */
  login(name: string): Promise<{ url?: string }>;
  /** 断开:删掉本机令牌,置「待登录」。 */
  logout(name: string): Promise<void>;
  /** 设置里「测试连接」:按这份(还没保存的)配置连一次、列工具后断开,不影响已登记的 server。 */
  probe(cfg: McpServerConfig): Promise<{ ok: true; tools: string[] } | { ok: false; error: string; needsLogin?: boolean }>;
  /** 「用户自带 Key」型:存 Key(本机 connector-auth.json)并重连。返回重连后的状态。 */
  setKey(name: string, key: string): Promise<{ status: McpServerStatus['status']; error?: string }>;
  dispose(): Promise<void>;
}

/**
 * 有状态 Streamable HTTP 的 session 失效(会重发,所以只认「分发工具之前就拒掉」的形态):
 *   - 404:规范口径(未知 Mcp-Session-Id 必须回 404);
 *   - 400 只认 SDK 两处分发前拒绝的**原样 JSON-RPC 错误体**(id:null、文案逐字):单 transport server 重启后的
 *     「Bad Request: Server not initialized」(webStandardStreamableHttp.validateSession)与 SDK 示例 server 的
 *     「Bad Request: No valid session ID provided」。正文里只是「含这句话」不算。
 *   其余 400 一律交还调用方 —— 可能是工具已执行后才报的错,重发就是重复副作用。
 */
const PRE_DISPATCH_400 = new Set(['Bad Request: Server not initialized', 'Bad Request: No valid session ID provided']);
export function sessionGone(e: unknown, hadSession: boolean): boolean {
  if (!hadSession || !(e instanceof StreamableHTTPError)) return false;
  if (e.code === 404) return true;
  if (e.code !== 400) return false;
  const i = e.message.indexOf('{'); // SDK:`Streamable HTTP error: Error POSTing to endpoint: <响应正文>`
  if (i < 0) return false;
  try {
    const body = JSON.parse(e.message.slice(i));
    return body?.jsonrpc === '2.0' && body.id === null && body.error?.code === -32000 && PRE_DISPATCH_400.has(body.error?.message);
  } catch {
    return false;
  }
}

const SECRET_NAME = /token|secret|passw|api[-_]?key|access[-_]?key|private[-_]?key|auth|credential|cookie|session/i;
/** 开关 / 数字这类值:名字像密钥也不遮,遮了会把正常结果里的 true、8080 一起改掉 */
const PLAIN_VALUE = /^(?:true|false|yes|no|on|off|\d{1,6})$/i;
/**
 * 配置里的密钥值按值遮掉(D30):名字像密钥的 env 与 header(Authorization / Cookie / X-Api-Key……),
 * header 再拆出去掉 Bearer / Basic 前缀的那段和 Cookie 里每个值。服务器把令牌回显进结果或报错时,
 * 不带 sk- / Bearer 特征的裸令牌出站规则认不出,这里先遮。Content-Type 这类普通 header 不动。
 */
export function redactSecrets(text: string, cfg: Pick<McpServerConfig, 'env' | 'headers'>): string {
  const values = new Set<string>();
  for (const [k, v] of Object.entries(cfg.env ?? {})) if (typeof v === 'string' && SECRET_NAME.test(k)) values.add(v);
  for (const [k, v] of Object.entries(cfg.headers ?? {})) {
    if (typeof v !== 'string' || !SECRET_NAME.test(k)) continue;
    values.add(v);
    values.add(v.replace(/^(?:bearer|basic|token)\s+/i, ''));
    for (const pair of v.split(';')) values.add(pair.slice(pair.indexOf('=') + 1).trim());
  }
  for (const v of [...values].filter((v) => v.length >= 3 && !PLAIN_VALUE.test(v)).sort((a, b) => b.length - a.length)) text = text.split(v).join('<redacted>');
  return text;
}

export function createMcpManager(configFile?: string, opts: McpManagerOptions = {}): McpManager {
  const servers: ServerEntry[] = [];
  let exitHook: (() => void) | undefined;
  let disposed = false;
  const reconnectCooldownMs = opts.reconnectCooldownMs ?? RECONNECT_COOLDOWN_MS;
  const retryBaseMs = opts.retryBaseMs ?? RETRY_BASE_MS;
  const retryMaxMs = opts.retryMaxMs ?? RETRY_MAX_MS;
  const connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const callTimeoutMs = opts.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const callTotalTimeoutMs = opts.callTotalTimeoutMs ?? CALL_TOTAL_TIMEOUT_MS;
  const warnedCollisions = new Set<string>();
  /** 桥接名 → 持有它的 server(进程级,只增不改):先认领者永久持有,掉线也不让位。 */
  const owner = new Map<string, string>();
  /** 用户配置登记完即可接插件和设置变更。首批连接全部落定后才解除工具名冲突保护。 */
  let starting = false;
  let started = false;
  let firstRunWaitMs = 0;
  let configSnapshot = '';
  let reloading: Promise<void> | null = null;
  const snapshotEntries = new WeakMap<LoadedMcpTool, ServerEntry>();
  /** 消毒后的 server 名 → 先到的 server(start 与插件 addServers 共用;插件 server 移出后不让位,同名再加回来照认)。 */
  const bySanitized = new Map<string, string>();
  /**
   * server 名 → 归属('' = 用户 mcp.json,否则插件 id;进程级,只增不改)。插件停用后名字不让给别的插件:
   * 旧 run 的工具快照按 server 名派发,换了主人就会把 A 的调用(连同 A 在本会话里攒下的审批)打到 B。
   * 用户配置里关着的 server 也占名(start 时整份登记),插件拿不走。
   */
  const nameOwner = new Map<string, string>();
  /** removeServers 里还没关完的 server:dispose 要等它们,否则停用后马上退出会留下 stdio 子进程。 */
  const closing = new Set<Promise<void>>();
  /** 在飞的「测试连接」:dispose 一并关掉。 */
  const probing = new Set<Client>();
  /** start() 之前就到的插件 server:等 mcp.json 的登记完再加。 */
  const queued: Array<[{ id: string; name: string }, Record<string, McpServerConfig>]> = [];
  /** 在飞的交互登录:dispose 时放掉回环端口。 */
  const logins = new AbortController();
  /** 报错 / 日志 / 结果里的 Key 换回 `{userKey}`,配置里的密钥值按值遮掉(D30)。 */
  const red = (entry: ServerEntry, text: string): string => redactSecrets(redactKey(text, entry.userKey), entry.cfg);
  /** 连接失败的报错:先按更严的口径遮(变量名不像密钥的也遮),再截短。 */
  const redStart = (entry: ServerEntry, e: any): string => hideConfigured(red(entry, String(e?.message || e)), entry.cfg).slice(0, ERROR_CAP_CHARS);
  // 连接器目录的 alwaysAsk:桥接名 → 持有它的 mcp.json 条目 → 目录缓存。认领时才有 remoteName,所以由这里答、不在审批侧反推。
  const unregisterApproval = setMcpApprovalLookup((bridged) => {
    const serverName = owner.get(bridged);
    const entry = serverName === undefined ? undefined : servers.find((s) => s.name === serverName && !s.origin);
    if (!entry) return undefined;
    const remotes = entry.boundRemote.get(bridged);
    // 用户按工具设的「每次都问」:任一指过的远端名被设了就算(只收紧);目录的 alwaysAsk 照样在下面兜着
    if (remotes && [...remotes].some((r) => entry.cfg.tools?.[r] === 'ask')) return 'always';
    if (!entry.cfg.connector) return undefined;
    return connectorToolAlwaysAsk(entry.cfg.connector, remotes) ? 'always' : undefined;
  });

  function newEntry(name: string, c: McpServerConfig, origin?: ServerEntry['origin']): ServerEntry {
    const entry: ServerEntry = {
      name, cfg: c, transport: inferTransport(c), client: null, tools: [], status: 'connecting',
      connecting: null, pendingClient: null, retryTimer: null, retryAttempt: 0, connectedAt: 0, configError: false, needsLogin: false, boundRemote: new Map(),
      ...(origin ? { origin } : {}),
    };
    let rejected: string | undefined;
    const who = origin?.pluginId ?? '';
    const held = nameOwner.get(name);
    if (isReservedServerName(name)) rejected = RESERVED_SERVER_ERROR;
    else if (servers.some((s) => s.name === name)) rejected = `a server named "${name}" already exists`;
    else if (held !== undefined && held !== who) rejected = held ? `the name "${name}" belongs to plugin ${held} for this process` : `a server named "${name}" is in your MCP config`;
    else {
      nameOwner.set(name, who);
      const key = sanitizePart(name);
      const first = bySanitized.get(key);
      if (first === undefined) bySanitized.set(key, name);
      else if (first !== name) rejected = `its tool names would collide with server "${first}" (both bridge to "mcp__${key}__*"); rename one of them`;
    }
    servers.push(entry);
    if (rejected) {
      entry.status = 'error';
      entry.error = rejected;
      entry.configError = true;
      console.warn(`[mcp] server "${name}" not started: ${rejected}.`);
    }
    return entry;
  }

  function ensureExitHook(): void {
    if (exitHook || !servers.some((s) => s.transport === 'stdio')) return;
    exitHook = () => {
      for (const s of servers) void (s.client ?? s.pendingClient)?.close().catch(() => {});
    };
    process.on('exit', exitHook);
  }

  async function closeEntry(s: ServerEntry): Promise<void> {
    clearRetry(s);
    s.configError = true; // 在飞的连接失败后也别再排重试
    const clients = new Set([s.client, s.pendingClient]);
    s.client = null;
    await Promise.all([...clients].map((c) => c?.close().catch(() => {})));
    await s.connecting?.catch(() => {});
  }

  function retire(s: ServerEntry): Promise<void> {
    const done = closeEntry(s);
    closing.add(done);
    void done.then(() => closing.delete(done));
    return done;
  }

  // 凭据和脱敏值随连接实例走。旧连接的迟到响应、401 和旧快照都不能操作替换后的连接。
  function replaceKeyEntries(url: string): ServerEntry[] {
    const key = serverKey(url);
    const fresh: ServerEntry[] = [];
    for (const [i, old] of servers.entries()) {
      if (old.origin || old.configError || !old.cfg.url || !isUserKeyUrl(old.cfg.url) || serverKey(old.cfg.url) !== key) continue;
      void retire(old);
      const next: ServerEntry = {
        name: old.name, cfg: old.cfg, transport: old.transport, boundRemote: old.boundRemote,
        status: 'needs-login', needsLogin: true, configError: false, tools: [], client: null,
        connecting: null, pendingClient: null, retryTimer: null, retryAttempt: 0, connectedAt: 0,
      };
      servers[i] = next;
      fresh.push(next);
    }
    return fresh;
  }

  function warnCollision(key: string, msg: string): void {
    if (warnedCollisions.has(key)) return;
    warnedCollisions.add(key);
    console.warn(msg);
  }

  /** 认领本 server 当前工具的桥接名;已被别的 server 持有的名字拒绝并告警(toolsForRun 只给持有者)。 */
  function claimTools(entry: ServerEntry, pendingPrefixes?: string[]): void {
    for (const t of entry.tools) {
      const o = owner.get(t.name);
      if (o === undefined) {
        // 排在前面的连接可能给出同名工具。长名称截断或加去重尾号时,前缀自身也可能被截掉。
        if (pendingPrefixes?.some((prefix) => t.name.startsWith(prefix)
          || (t.name.length === 64 && prefix.startsWith(t.name.replace(/_\d+$/, ''))))) continue;
        owner.set(t.name, entry.name);
      } else if (o !== entry.name) {
        warnCollision(`${t.name}\u0000${entry.name}`, `[mcp] tool name collision: ${entry.name}/${t.remoteName} bridges to ${t.name}, which server "${o}" already owns; rejected for this process. Rename one of the servers.`);
      }
    }
  }

  function buildTransport(entry: ServerEntry): TailingStdioTransport | StreamableHTTPClientTransport | SSEClientTransport {
    const cfg = entry.cfg;
    const t = inferTransport(cfg);
    if (t === 'stdio') {
      if (!cfg.command) throw new Error('stdio server 缺 command');
      assertHostSpawnAllowed('mcp stdio server'); // 多账号模式不起宿主子进程(core/hostSpawn.ts)
      return new TailingStdioTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        // 子进程只继承显式 env + PATH/HOME 基本面(对齐 hermes 的 env 白名单思路)。
        // 合成**之后**再剥引擎凭据(契约 C2,P0 第三轮 E10):清单的 env 想把 TANGU_TOKEN / TANGU_LOCAL_TOKEN 加回来也不行。
        env: toolSubprocessEnv({
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          ...(cfg.env ?? {}),
        }) as Record<string, string>,
        ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      }, cfg);
    }
    if (!cfg.url) throw new Error(`${t} server 缺 url`);
    const keyed = isUserKeyUrl(cfg.url);
    const url = new URL(keyed ? fillUserKey(cfg.url, entry.userKey ?? '') : cfg.url);
    // 任何一处 401(初始化、列工具、调用、后台流)都走完整的「待登录」:关连接、停重试、设置页出登录按钮
    const onAuthRequired = (hint: AuthHint) => { entry.authHint = hint; markNeedsLogin(entry); };
    const base = sameOriginFetch(url);
    // Key 型的 401 = Key 不对:同样置「待登录」(重填 Key),但不走 OAuth(不然会对这类服务跑动态登记)
    const fetch: typeof globalThis.fetch = keyed
      ? async (input, init) => { const res = await base(input, init); if (res.status === 401) onAuthRequired({}); return res; }
      : withBearer(base, cfg.url, cfg.oauth, onAuthRequired);
    const opts = { fetch, requestInit: { headers: cfg.headers } };
    return t === 'sse' ? new SSEClientTransport(url, opts) : new StreamableHTTPClientTransport(url, opts);
  }

  async function refreshTools(entry: ServerEntry): Promise<void> {
    const client = entry.client;
    if (!client) return;
    const refresh = entry.refresh = {};
    try {
      const r = await client.listTools({}, { timeout: connectTimeoutMs });
      if (entry.client !== client || refresh !== entry.refresh) return;
      entry.error = undefined;
      const used = new Set<string>(); // server 内去重(跨 server 撞名在 toolsForRun 处理)
      const tools: LoadedMcpTool[] = [];
      // (server, tool) 字典序 → defs 顺序确定性
      const sorted = [...(r.tools ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const t of sorted) {
        const bridged = bridgeTool(entry.name, t as any, used);
        if (!bridged) continue;
        // 工具描述 / 参数 schema 也是喂给模型的:server 回显了带 Key 的地址也要换回模板
        if (entry.userKey) bridged.definition = JSON.parse(red(entry, JSON.stringify(bridged.definition)));
        let seen = entry.boundRemote.get(bridged.name);
        if (!seen) entry.boundRemote.set(bridged.name, (seen = new Set()));
        seen.add(bridged.remoteName);
        tools.push(bridged);
      }
      entry.tools = tools;
      if (started && !starting) claimTools(entry);
    } catch (e: any) {
      if (entry.client !== client || refresh !== entry.refresh) return;
      entry.error = red(entry, String(e?.message || e)).slice(0, ERROR_CAP_CHARS);
      console.warn(`[mcp] ${entry.name}: listTools 失败:`, entry.error);
    }
  }

  function clearRetry(entry: ServerEntry): void {
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }

  function scheduleRetry(entry: ServerEntry): void {
    if (disposed || entry.configError || entry.needsLogin || entry.retryTimer) return;
    const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(entry.retryAttempt, 20));
    entry.retryAttempt++;
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      void connect(entry);
    }, delay);
    entry.retryTimer.unref?.();
  }

  /** client 的 onclose:只认当前那个 client(旧连接 / 连接失败时我们自己关掉的 client 不算)。 */
  function onClientClosed(entry: ServerEntry, client: Client): void {
    if (disposed || entry.client !== client) return;
    entry.client = null;
    entry.status = 'error';
    entry.error = 'connection closed';
    if (Date.now() - entry.connectedAt >= STABLE_MS) entry.retryAttempt = 0;
    console.warn(`[mcp] ${entry.name}: 连接已断开,转后台重连`);
    scheduleRetry(entry);
  }

  /** 调用中途令牌失效:关掉这条连接(先摘掉 client,onclose 就不会排重连),等用户登录。 */
  function markNeedsLogin(entry: ServerEntry): void {
    entry.needsLogin = true;
    entry.status = 'needs-login';
    entry.error = undefined;
    const c = entry.client;
    entry.client = null;
    void c?.close().catch(() => {});
  }

  // 初始连接可能已经被换掉。以当前这一批为准，不能由旧连接结束的时刻决定名字归属。
  function finishStartup(): void {
    if (!started || disposed || (starting && servers.some(s => !s.origin && s.connecting))) return;
    starting = false;
    for (const s of servers) if (s.status === 'connected') claimTools(s);
  }

  function connect(entry: ServerEntry, previous?: Promise<void>): Promise<void> {
    if (!entry.connecting) {
      const ready = previous ? previous.then(() => doConnect(entry)) : doConnect(entry);
      entry.connecting = ready.finally(() => {
        entry.connecting = null;
        if (starting) finishStartup();
      });
    }
    return entry.connecting;
  }

  async function doConnect(entry: ServerEntry): Promise<void> {
    if (disposed || entry.configError) return;
    clearRetry(entry);
    const stale = entry.client;
    entry.client = null;
    if (stale) await stale.close().catch(() => {}); // entry.client 已换掉 → 它的 onclose 不会再触发重连
    if (disposed || entry.configError) return;
    if (entry.transport !== 'stdio' && isUserKeyUrl(entry.cfg.url)) {
      entry.userKey = loadUserKey(entry.cfg.url!);
      if (!entry.userKey) { entry.needsLogin = true; entry.status = 'needs-login'; entry.error = undefined; return; }
    }
    entry.status = 'connecting';
    entry.serverOutput = undefined;
    entry.lastReconnectAt = Date.now(); // 懒重连冷却按「最近一次尝试」算,后台尝试也算
    let client: Client | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let transport: ReturnType<typeof buildTransport> | undefined;
    const output = async (): Promise<string | undefined> => (transport instanceof TailingStdioTransport && await transport.tail()) || undefined;
    try {
      if (isHostSandboxRestricted()) throw new Error('MCP servers are unavailable while the local sandbox is enabled');
      try {
        transport = buildTransport(entry);
      } catch (e) {
        entry.configError = true;
        throw e;
      }
      const c = new CatalogClient({ name: 'tangu-agent', version: '1.0.0' });
      client = c;
      entry.pendingClient = c;
      c.onclose = () => onClientClosed(entry, c);
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`connect 超时(${connectTimeoutMs / 1000}s)`)), connectTimeoutMs);
        timer.unref?.();
      });
      await Promise.race([c.connect(transport), timeout]);
      if (disposed || entry.configError || entry.needsLogin) throw new Error('disposed');
      entry.client = c;
      entry.connectedAt = Date.now();
      // 工具列表变更通知:后台刷新(只影响之后开始的 run——toolsForRun 每 run 取快照)
      c.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (entry.client === c) await refreshTools(entry);
      });
      await refreshTools(entry);
      if (entry.client !== c) { // 列工具期间就断了:onClientClosed 已记错误并排好重试
        const text = await output();
        entry.serverOutput = text;
        if (text && !disposed) console.warn(`[mcp] ${entry.name}: server output:\n${text}`);
        return;
      }
      if (transport instanceof TailingStdioTransport) transport.forget();
      entry.status = 'connected';
      console.log(`[mcp] ${entry.name}(${entry.transport}) 已连接,${entry.tools.length} 个工具`);
    } catch (e: any) {
      const text = await output();
      entry.serverOutput = text;
      entry.status = entry.needsLogin ? 'needs-login' : 'error';
      entry.error = entry.needsLogin ? undefined : redStart(entry, e);
      entry.client = null;
      // 超时 / 失败的 client 要关掉:否则超时后才起来的 stdio 子进程成了孤儿
      if (client) await client.close().catch(() => {});
      if (!disposed && entry.needsLogin) console.warn(`[mcp] ${entry.name}: 需要登录`);
      else if (!disposed) {
        console.warn(`[mcp] ${entry.name} 连接失败:`, text ? `${entry.error}\n${text}` : entry.error);
        scheduleRetry(entry);
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (client && entry.pendingClient === client) entry.pendingClient = null;
    }
  }

  const api: McpManager = {
    async probe(cfg) {
      // 只连一次、列完工具就关:不登记名字、不认领桥接名、不排重试,运行中的 server 一概不碰(D29)
      if (disposed) return { ok: false, error: 'disposed' };
      // 不走 newEntry:那里会登记名字归属和 servers 列表
      const entry: ServerEntry = {
        name: '(probe)', cfg, transport: inferTransport(cfg), client: null, tools: [], status: 'connecting',
        connecting: null, pendingClient: null, retryTimer: null, retryAttempt: 0, connectedAt: 0, configError: false, needsLogin: false, boundRemote: new Map(),
      };
      if (entry.transport !== 'stdio' && isUserKeyUrl(cfg.url)) {
        entry.userKey = loadUserKey(cfg.url!);
        if (!entry.userKey) return { ok: false, needsLogin: true, error: 'needs-key' };
      }
      let client: Client | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let transport: ReturnType<typeof buildTransport> | undefined;
      try {
        if (isHostSandboxRestricted()) throw new Error('MCP servers are unavailable while the local sandbox is enabled');
        const c = new CatalogClient({ name: 'tangu-agent', version: '1.0.0' });
        client = c;
        probing.add(c); // dispose 要能关掉它,否则引擎退出时留下 stdio 子进程
        const timeout = new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`connect timed out (${connectTimeoutMs / 1000}s)`)), connectTimeoutMs);
          timer.unref?.();
        });
        const listed = await Promise.race([(async () => { await c.connect(transport = buildTransport(entry)); return c.listTools({}, { timeout: connectTimeoutMs }); })(), timeout]);
        if (entry.needsLogin) return { ok: false, needsLogin: true, error: 'needs-login' };
        return { ok: true, tools: (listed.tools ?? []).map((t) => t.name).sort() };
      } catch (e: any) {
        if (entry.needsLogin) return { ok: false, needsLogin: true, error: 'needs-login' };
        const text = transport instanceof TailingStdioTransport ? await transport.tail() : '';
        return { ok: false, error: [redStart(entry, e), text].filter(Boolean).join('\n') };
      } finally {
        if (timer) clearTimeout(timer);
        if (client) probing.delete(client);
        await client?.close().catch(() => {});
      }
    },
    async start() {
      // 磁盘视图:保留名的 server 也列出来(error + 原因),用户在 MCP 设置里看得到它为什么没起来
      const raw = loadRawMcpServers(configFile);
      configSnapshot = JSON.stringify(raw);
      for (const name of Object.keys(raw)) if (!isReservedServerName(name)) nameOwner.set(name, ''); // 关着的也占名
      for (const [name, c] of enabledServers({ mcpServers: raw })) newEntry(name, c);
      firstRunWaitMs = opts.firstRunWaitMs ?? 0;
      starting = firstRunWaitMs > 0;
      if (starting) ensureExitHook();
      await Promise.all(servers.filter((s) => !s.configError).map((s) => connect(s)));
      if (disposed) return;
      started = true;
      finishStartup();
      ensureExitHook();
      for (const [origin, more] of queued.splice(0)) api.addServers(origin, more);
    },

    async waitForStartup(enabled, signal) {
      if (disposed || signal.aborted || firstRunWaitMs <= 0 || enabled?.length === 0) return;
      const budget = firstRunWaitMs;
      firstRunWaitMs = 0;
      const pending = servers.flatMap((s) => s.status === 'connecting' && s.connecting && (!enabled || enabled.includes(s.name)) ? [s.connecting] : []);
      if (!pending.length) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, budget); });
      try { await waitOrAbort(Promise.race([Promise.allSettled(pending), deadline]), signal); }
      finally { clearTimeout(timer); }
    },

    reloadConfig() {
      if (reloading) return reloading;
      if (disposed || (!started && !starting)) return Promise.resolve();
      const raw = readMcpServersForReload(configFile);
      if (!raw) return Promise.resolve();
      // 按工具的限制不等空闲:有 run 在跑也立刻换上(关 = 这一刻起调用就拒;ask 下一次调用就问)。只换 tools,不动连接
      for (const s of servers) {
        if (!s.origin && raw[s.name] && JSON.stringify(raw[s.name].tools) !== JSON.stringify(s.cfg.tools)) s.cfg = { ...s.cfg, tools: raw[s.name].tools };
      }
      if (opts.canReload && !opts.canReload()) return Promise.resolve();
      const fingerprint = JSON.stringify(raw);
      if (fingerprint === configSnapshot) return Promise.resolve();
      configSnapshot = fingerprint;
      // 只改了按工具设置(tools)的不算变:原地换 cfg,不断线重连(登录态、在跑的连接都留着)
      const sansTools = (c: McpServerConfig): string => JSON.stringify({ ...c, tools: undefined });
      const gone = servers.filter(s => !s.origin && (!raw[s.name] || raw[s.name].enabled === false || sansTools(raw[s.name]) !== sansTools(s.cfg)));
      for (const s of servers) if (!s.origin && raw[s.name] && !gone.includes(s)) s.cfg = raw[s.name];
      const added = Object.entries(raw).filter(([name, c]) => c.enabled !== false && !servers.some(s => !s.origin && s.name === name && !gone.includes(s)));
      // Remove before awaiting close. A stale run snapshot must fail, never dispatch to a replacement endpoint.
      for (const s of gone) { servers.splice(servers.indexOf(s), 1); s.configError = true; }
      // 连接器的地址被目录改了(同名、同标记、换了地址):旧地址的令牌 / Key 作废,不留在本机
      // ponytail: 引擎没在跑时发生的改动看不见,旧记录留到用户断开 / 重新登录;要补就让宿主对账时一并记下旧地址
      for (const s of gone) if (!s.origin && s.cfg.connector && s.cfg.url && raw[s.name]?.connector === s.cfg.connector && raw[s.name]?.url && raw[s.name].url !== s.cfg.url) forgetServer(s.cfg.url);
      if (starting || firstRunWaitMs > 0) {
        // 设置页和对话都可能先来重载。同步换代后只让同名服务等自己的旧进程退出。
        const retired = new Map(gone.map(s => [s.name, retire(s)]));
        for (const name of Object.keys(raw)) if (!isReservedServerName(name) && !nameOwner.has(name)) nameOwner.set(name, '');
        if (added.length) starting = true;
        for (const [name, cfg] of added) {
          const entry = newEntry(name, cfg);
          if (entry.configError) continue;
          void connect(entry, retired.get(name));
        }
        servers.sort((a, b) => a.origin || b.origin ? Number(!!a.origin) - Number(!!b.origin) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        if (starting) finishStartup();
        ensureExitHook();
        return Promise.resolve();
      }
      reloading = (async () => {
        await Promise.all(gone.map(closeEntry));
        if (disposed) return;
        for (const name of Object.keys(raw)) if (!isReservedServerName(name) && !nameOwner.has(name)) nameOwner.set(name, '');
        const entries = added.map(([name, c]) => newEntry(name, c));
        ensureExitHook();
        await Promise.all(entries.filter(s => !s.configError).map(s => connect(s)));
      })().finally(() => { reloading = null; });
      return reloading;
    },

    addServers(origin, more) {
      if (disposed) return;
      if (!started && !starting) { queued.push([origin, more]); return; }
      const o = { pluginId: origin.id, pluginName: origin.name };
      const added = Object.keys(more).sort().map((name) => newEntry(name, more[name], o));
      ensureExitHook();
      for (const s of added) if (!s.configError) void connect(s);
    },

    serverNameHolder(name) {
      if ((!started && !starting) || disposed || isReservedServerName(name)) return null;
      const held = nameOwner.get(name);
      if (held !== undefined) return held;
      const first = bySanitized.get(sanitizePart(name));
      if (first !== undefined && first !== name) return nameOwner.get(first) ?? null;
      return undefined;
    },

    async removeServers(pluginId) {
      const gone = servers.filter((s) => s.origin?.pluginId === pluginId);
      if (!gone.length) return;
      for (let i = servers.length - 1; i >= 0; i--) if (servers[i].origin?.pluginId === pluginId) servers.splice(i, 1);
      const p = Promise.all(gone.map(closeEntry)).then(() => {});
      closing.add(p);
      try { await p; } finally { closing.delete(p); }
    },

    toolsForRun(enabledServerNames?: string[], opts?: { includeOff?: boolean }) {
      // 先按启动时的服务名字典序认领，再过滤本轮名单。持有者掉线或被过滤掉时，工具不能改指别的服务。
      const out = new Map<string, LoadedMcpTool>();
      const pendingPrefixes: string[] | undefined = starting ? [] : undefined;
      for (const s of servers) {
        if (s.status === 'connecting') pendingPrefixes?.push(`mcp__${sanitizePart(s.name)}__`);
        if (s.status !== 'connected') continue;
        if (pendingPrefixes) claimTools(s, pendingPrefixes);
        if (enabledServerNames && !enabledServerNames.includes(s.name)) continue;
        for (const t of s.tools) {
          if (owner.get(t.name) !== s.name) continue;
          if (!opts?.includeOff && s.cfg.tools?.[t.remoteName] === 'off') continue; // 用户在连接器设置里关掉的:Agent 看不到
          // 配置 deferLoading:false → 本 run 快照里的这一份标成常驻(副本也要登记归属,callTool 按对象认 server)
          const v: LoadedMcpTool = s.cfg.deferLoading === false ? { ...t, deferLoading: false } : t;
          snapshotEntries.set(v, s); out.set(t.name, v);
        }
      }
      return out;
    },

    async callTool(bridged, args, signal) {
      if (isHostSandboxRestricted()) return { text: 'Error: MCP is unavailable while the local sandbox is enabled', isError: true };
      const bound = snapshotEntries.get(bridged);
      const entry = bound ?? servers.find((s) => s.name === bridged.serverName);
      if (bound && !servers.includes(bound)) return { text: 'Error: MCP settings changed. Start a new run to use the new configuration.', isError: true };
      if (!entry) return { text: `Error: MCP server "${bridged.serverName}" is not configured`, isError: true };
      if (signal?.aborted) return ABORTED;
      // run 开始后才被关掉的工具:快照里还有,调用这一刻照样拒(关 = 立刻生效,不等下一轮);等完重连再查一次
      const turnedOff = () => entry.cfg.tools?.[bridged.remoteName] === 'off';
      const offResult = { text: `Error: the user turned off the MCP tool "${bridged.remoteName}" in settings`, isError: true };
      if (turnedOff()) return offResult;
      if (entry.needsLogin) return needsLoginResult(entry.name, isUserKeyUrl(entry.cfg.url));
      // 懒重连:server 断线 / 初次没连上时,调用前按冷却(15s)尝试重连一次(后台重试正在连就搭它的车)——
      // 避免「server 挂了不重连、工具一直 hang 到 timeout」。冷却防对死 server 每调必连。
      // 等连接要跟 run 的中止赛跑:连接最长 30s,用户停掉 run 不该陪着等(连接本身照常在后台走完)。
      if (entry.status !== 'connected' || !entry.client) {
        const now = Date.now();
        const pending = entry.connecting ?? (!entry.configError && now - (entry.lastReconnectAt || 0) >= reconnectCooldownMs ? connect(entry) : null);
        if (pending && await waitOrAbort(pending, signal)) return ABORTED;
        if (entry.needsLogin) return needsLoginResult(entry.name, isUserKeyUrl(entry.cfg.url));
        if (entry.status !== 'connected' || !entry.client) {
          return { text: `Error: MCP server "${bridged.serverName}" is not connected`, isError: true };
        }
      }
      if (turnedOff()) return offResult;
      const configuredMs = entry.cfg.timeoutMs && entry.cfg.timeoutMs > 0 ? entry.cfg.timeoutMs : undefined;
      let timedOut: McpCallResult | undefined;
      // 自己计时而不用 SDK 的 resetTimeoutOnProgress / maxTotalTimeout:SDK 只在收到进度时才看总上限,
      // 到了总上限也不通知 server 取消;而且它的超时错误与 server 自己回的 -32001 分不开。
      const invoke = async (c: Client) => {
        const deadline = new AbortController();
        const timers = new Map<CallTimeout, ReturnType<typeof setTimeout>>();
        let sawProgress = false;
        const arm = (kind: CallTimeout, ms: number): void => {
          clearTimeout(timers.get(kind));
          timers.set(kind, setTimeout(() => { timedOut = timeoutResult(kind, ms, sawProgress); deadline.abort('timed out'); }, ms));
        };
        if (configuredMs) arm('configured', configuredMs);
        else { arm('idle', callTimeoutMs); arm('total', callTotalTimeoutMs); }
        try {
          return await c.callTool(
            { name: bridged.remoteName, arguments: restoreParamNames(args, bridged.paramNames) },
            undefined,
            {
              timeout: 2_147_483_647, // setTimeout 的上限:时限由上面的计时器管
              signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
              ...(configuredMs ? {} : { onprogress: () => { if (!deadline.signal.aborted) { sawProgress = true; arm('idle', callTimeoutMs); } } }),
            },
          );
        } finally {
          for (const t of timers.values()) clearTimeout(t);
        }
      };
      try {
        const client = entry.client;
        const hadSession = entry.transport === 'http' && !!client.transport?.sessionId;
        let result;
        try {
          result = await invoke(client);
        } catch (e) {
          if (!sessionGone(e, hadSession)) throw e;
          console.warn(`[mcp] ${entry.name}: session 已失效(server 重启?),重新 initialize 后重发一次`);
          // 只重建「撞上 404 的那个」client:并发的另一次调用可能已经换上新 session,别把它关掉再建一遍
          const pending = entry.client === client ? connect(entry) : entry.connecting; // doConnect 先关掉旧 client(不会触发 onclose 重连)
          if (pending && await waitOrAbort(pending, signal)) return ABORTED;
          if (entry.status !== 'connected' || !entry.client) throw e;
          result = await invoke(entry.client);
        }
        const r = contentToResult(result);
        return { text: fenceMcpText(entry.name, red(entry, r.text), RESULT_CAP_CHARS), isError: r.isError, images: r.images };
      } catch (e: any) {
        if (signal?.aborted) return ABORTED;
        if (entry.needsLogin) { markNeedsLogin(entry); return needsLoginResult(entry.name, isUserKeyUrl(entry.cfg.url)); }
        if (timedOut) return timedOut;
        // 错误信息是 server 可控的(McpError 的 message、StreamableHTTPError 里的 HTTP 响应正文)→ 与结果同一道不可信围栏;
        // 引擎自己的那句说明留在围栏外。截到 ERROR_CAP_CHARS 兼顾凭证防漏(错误信息可能回显 headers/env)。
        const fenced = fenceMcpText(entry.name, red(entry, String(e?.message || e || '')), ERROR_CAP_CHARS);
        return { text: `Error: MCP call failed.${fenced ? `\n${fenced}` : ''}`, isError: true };
      }
    },

    login(name) {
      const entry = servers.find((s) => s.name === name && !s.origin);
      if (!entry || entry.transport === 'stdio' || !entry.cfg.url || entry.configError) return Promise.reject(new Error(`"${name}" is not a remote MCP server in your MCP config`));
      if (isUserKeyUrl(entry.cfg.url)) return Promise.reject(new Error(`"${name}" uses a key instead of a sign-in. Enter the key in Settings → MCP servers.`));
      if (entry.loginUrl) return Promise.resolve({ url: entry.loginUrl }); // 登录进行中:重开授权页
      const url = entry.cfg.url;
      return new Promise((resolve, reject) => {
        entry.status = 'logging-in';
        entry.error = undefined;
        loginServer(url, entry.cfg.oauth, entry.authHint, (u) => { entry.loginUrl = u; resolve({ url: u }); }, logins.signal)
          .then(async () => {
            entry.loginUrl = undefined;
            resolve({});
            // 令牌按 URL 存:同一地址的条目都放出来重连(等回调期间配置改了,换上来的新条目也算)
            const key = serverKey(url);
            const same = servers.filter((s) => !s.origin && s.cfg.url && s.needsLogin && serverKey(s.cfg.url) === key);
            for (const s of same) { s.needsLogin = false; s.authHint = undefined; s.retryAttempt = 0; }
            if (servers.includes(entry) && !same.includes(entry) && entry.status === 'logging-in') entry.status = entry.client ? 'connected' : 'error';
            await Promise.all(same.map((s) => connect(s)));
          })
          .catch((e: any) => {
            entry.loginUrl = undefined;
            if (servers.includes(entry) && entry.status === 'logging-in') {
              entry.status = entry.client ? 'connected' : 'needs-login';
              entry.error = String(e?.message || e).slice(0, ERROR_CAP_CHARS);
            }
            reject(e);
          });
      });
    },

    async logout(name) {
      const entry = servers.find((s) => s.name === name && !s.origin);
      if (!entry) {
        // 停用的条目不在运行表里:按保存的配置删令牌 / Key(不然断开后配置删了、凭据还在)
        const saved = loadRawMcpServers(configFile)[name];
        if (!saved?.url || nameOwner.get(name)) throw new Error(`"${name}" is not a remote MCP server in your MCP config`);
        forgetServer(saved.url);
        if (isUserKeyUrl(saved.url)) replaceKeyEntries(saved.url);
        return;
      }
      if (!entry.cfg.url) throw new Error(`"${name}" is not a remote MCP server in your MCP config`);
      forgetServer(entry.cfg.url);
      if (isUserKeyUrl(entry.cfg.url)) {
        replaceKeyEntries(entry.cfg.url);
        return;
      }
      clearRetry(entry);
      markNeedsLogin(entry);
      entry.userKey = undefined;
    },

    async setKey(name, key) {
      const entry = servers.find((s) => s.name === name && !s.origin);
      if (!entry || entry.transport === 'stdio' || !isUserKeyUrl(entry.cfg.url) || entry.configError) throw new Error(`"${name}" does not take a key`);
      const k = typeof key === 'string' ? key.trim() : '';
      if (!k || k.length > 2048 || /[\u0000-\u001f\u007f]/.test(k)) throw new Error('Enter a valid key');
      saveUserKey(entry.cfg.url!, k);
      // Key 按地址模板存:同一模板的条目一起放出来重连
      const same = replaceKeyEntries(entry.cfg.url!);
      const current = same.find(s => s.name === name)!;
      await Promise.all(same.map((s) => { s.needsLogin = false; return connect(s); }));
      if (!servers.includes(current)) throw new Error('MCP settings changed');
      return { status: current.status, ...(current.error ? { error: current.error } : {}) };
    },

    listStatus() {
      return servers.map((s) => ({
        name: s.name,
        transport: s.transport,
        status: s.status,
        toolCount: s.tools.length,
        error: s.error,
        ...(s.status === 'error' && s.serverOutput ? { serverOutput: s.serverOutput } : {}),
        ...(s.cfg.url && s.transport !== 'stdio' && (isUserKeyUrl(s.cfg.url) ? !!loadUserKey(s.cfg.url) : hasTokens(s.cfg.url)) ? { signedIn: true } : {}),
        ...(s.transport !== 'stdio' && isUserKeyUrl(s.cfg.url) ? { auth: 'user-key' as const } : {}),
        ...(!s.origin && s.cfg.connector ? { connector: s.cfg.connector } : {}),
        ...(s.origin ? { origin: s.origin } : {}),
      }));
    },

    async dispose() {
      disposed = true;
      logins.abort();
      unregisterApproval();
      for (const s of servers) clearRetry(s);
      // 在飞的 initialize 一并关掉(connect 随之失败),再等它们收尾 —— 返回时不留子进程、不再起新连接
      await Promise.all([...servers.flatMap((s) => [s.client, s.pendingClient]), ...probing].map((c) => c?.close().catch(() => {})));
      // 等收尾有上限:SSE 流开了却迟迟不发 endpoint 时,close 不会让 SDK 的 start() 结束,干等会拖满连接超时。
      // 超时后照样返回 —— 迟到的连接在 doConnect 里见 disposed 自己关掉。
      let cap: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...servers.map((s) => s.connecting?.catch(() => {})), ...closing]),
        new Promise<void>((resolve) => { cap = setTimeout(resolve, DISPOSE_WAIT_MS); cap.unref?.(); }),
      ]);
      if (cap) clearTimeout(cap);
      if (exitHook) process.off('exit', exitHook);
      servers.length = 0;
    },
  };
  return api;
}
