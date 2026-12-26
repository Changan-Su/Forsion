/**
 * MCP 配置:~/.tangu/mcp.json。schema 字段兼容 .claude.json / codex / hermes 的 mcp 配置,
 * 便于跨生态导入(desktop discovery 复制时基本零转换):
 *   { "mcpServers": { "<name>": { command?, args?, env?, url?, transport?, headers?, timeoutMs?, enabled?, tools? } } }
 * 类型推断(同 Agents-Manager):有 command → stdio;有 url → transport 显式 sse 否则 streamable-http。
 *
 * **加载语义(prompt 缓存纪律)**:mcp.json 的 server 集在**每个 run 内**冻结——manager 启动连一次,
 * 配置变更在活动 run 全部结束后由 manager.reloadConfig 接入,也可重启加载。
 * 绝不在 run 中途增删工具,否则同会话 defs 漂移打爆前缀缓存。插件自带的 server(pluginServers.ts)随插件
 * 启停在 run 之间增删 —— toolsForRun 每 run 取一次快照,与 tools/list_changed 同一条「只对之后的 run 生效」。
 */
import { readFileSync } from 'node:fs';
import { configFile, mcpConfigFile } from '../core/tanguHome.js';
import { getRawSection } from '../core/config.js';
import { validateMcpEntry, validateMcpName } from '../contracts/mcpConfig.js';
import { sanitizePart } from './toolBridge.js';

export interface McpServerConfig {
  /** stdio:子进程命令(如 npx);与 url 二选一。 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** http/sse:远端端点。 */
  url?: string;
  transport?: 'stdio' | 'http' | 'sse';
  headers?: Record<string, string>;
  /** 单次工具调用的硬时限,server 报进度也不延长。不设 = 60s 没有结果也没有进度才超时,一直报进度最多等 30min。 */
  timeoutMs?: number;
  /** false=配置保留但不连接(导入的外来配置默认 false,用户显式启用)。缺省 true。 */
  enabled?: boolean;
  /** 远端 server 要预注册 OAuth client 时写(oauth.ts);其余靠 DCR,不用写。 */
  oauth?: { clientId?: string; scopes?: string[] };
  /** 连接器目录 id(宿主从商店连上时写):alwaysAsk 只认带这个标记的条目(mcp/connectors.ts)。 */
  connector?: string;
  /** 按远端工具名收紧:off 不下发、调用也拒;ask 每次都问。改它不重连(manager.reloadConfig 原地换)。 */
  tools?: Record<string, 'ask' | 'off'>;
  /** stdio 子进程的工作目录。只由插件自带的 server 设(= 插件目录,见 pluginServers.ts);mcp.json 里写了也照用。 */
  cwd?: string;
  /** false = 工具定义每次请求整份下发。缺省(含 true)按需加载:系统提示的「Additional Tools」目录每个工具一行,
   *  模型用 load_tools 装上再调 —— 一个连接器的工具定义动辄几十 KB,不用也每次请求都重读(11-06 取证)。 */
  deferLoading?: boolean;
}

export interface McpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

export function inferTransport(cfg: McpServerConfig): 'stdio' | 'http' | 'sse' {
  if (cfg.transport === 'sse') return 'sse';
  if (cfg.transport === 'http') return 'http';
  if (cfg.transport === 'stdio') return 'stdio';
  if (cfg.command) return 'stdio';
  return 'http'; // url 默认 Streamable HTTP(SSE 须显式声明)
}

/**
 * 设备 MCP 的保留命名空间(方案 2026-09-26 §4.6-3):`mcp__dev_<alias>__<tool>` 是引擎注入的设备工具,
 * mcp.json 里的第三方 server 不得占用。按**桥接后**的形态判、不分大小写:`dev.x` / `DEV x` 经 sanitizePart
 * 都会桥成 `mcp__dev_x__…`;恰好叫 `dev` 的 server 桥成 `mcp__dev__…`,同样落进 `mcp__dev_*` 规则的前缀。
 */
export const RESERVED_SERVER_PREFIX = 'dev_';
const RESERVED_BRIDGED_PREFIX = `mcp__${RESERVED_SERVER_PREFIX}`;
export function isReservedServerName(name: string): boolean {
  return `mcp__${sanitizePart(name)}__`.toLowerCase().startsWith(RESERVED_BRIDGED_PREFIX);
}
export const RESERVED_SERVER_ERROR = `the server name is reserved for device MCP (names that bridge to "${RESERVED_BRIDGED_PREFIX}*"); rename it`;

const warnedReserved = new Set<string>();
/**
 * 运行时视图:占用保留命名空间的 server **跳过并告警**(fail closed),不改名 —— 改名会让导入判重失效
 * (每导一次多一份)、序号让 server 身份随删改漂移。只影响内存视图,磁盘原样:读改写一律走 rawMcpServersFrom。
 */
function withoutReserved(servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = Object.create(null); // 无原型:键名 `__proto__` / `constructor` 不串味
  for (const n of Object.keys(servers)) {
    if (!isReservedServerName(n)) { out[n] = servers[n]; continue; }
    if (!warnedReserved.has(n)) {
      warnedReserved.add(n);
      console.warn(`[mcp] server "${n}" skipped: ${RESERVED_SERVER_ERROR}.`);
    }
  }
  return out;
}

function legacyRawServers(file: string): Record<string, McpServerConfig> {
  try {
    const servers = JSON.parse(readFileSync(file, 'utf8'))?.mcpServers;
    return servers && typeof servers === 'object' ? servers : {};
  } catch {
    return {}; // 不存在/坏 JSON → 空配置(坏 JSON 由 desktop 编辑器另行提示)
  }
}

/** 磁盘视图(不跳过任何 server):mcp 段原始值 → servers(段缺失回落 ~/.tangu/mcp.json);读改写 / 判重用这份。 */
export function rawMcpServersFrom(sec: any): Record<string, McpServerConfig> {
  if (sec !== undefined) {
    const servers = sec?.mcpServers;
    return servers && typeof servers === 'object' ? servers : {};
  }
  return legacyRawServers(mcpConfigFile());
}
/** 磁盘视图:显式传 file → 读该文件;否则 config.json 的 mcp 段优先。manager 用它把保留名如实列成 error。 */
export function loadRawMcpServers(file?: string): Record<string, McpServerConfig> {
  return file ? legacyRawServers(file) : rawMcpServersFrom(getRawSection('mcp'));
}

/** 重载只接受可读的服务表。没有配置来源或读不完整时，保留连接及其工具权限。 */
export function readMcpServersForReload(file?: string): McpConfig['mcpServers'] | null {
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  try {
    let section: unknown;
    if (!file) {
      try {
        const config = JSON.parse(readFileSync(configFile(), 'utf8'));
        if (!object(config)) return null;
        section = config.mcp;
      } catch (e: any) {
        if (e?.code !== 'ENOENT') return null;
      }
    }
    if (section === undefined) section = JSON.parse(readFileSync(file ?? mcpConfigFile(), 'utf8'));
    if (!object(section)) return null;
    const servers = section.mcpServers;
    if (servers === undefined && !Object.keys(section).length) return {};
    if (!object(servers)) return null;
    for (const [name, entry] of Object.entries(servers)) {
      validateMcpName(name);
      validateMcpEntry(entry, name);
    }
    return servers as McpConfig['mcpServers'];
  } catch { return null; }
}

/** 运行时视图(保留名已跳过):显式传 file → 读该文件(explicit/单测);否则 config.json 的 mcp 段优先,缺失回落 ~/.tangu/mcp.json。 */
export function loadMcpConfig(file?: string): McpConfig {
  return { mcpServers: withoutReserved(loadRawMcpServers(file)) };
}
/** mcp 段原始值 → 运行时视图(保留名已跳过)。⚠️ 别拿它做读改写:写回会把保留名的 server 从磁盘上抹掉。 */
export function mcpConfigFrom(sec: any): McpConfig {
  return { mcpServers: withoutReserved(rawMcpServersFrom(sec)) };
}

/** 启用的 server 名单(连接顺序按名字典序——确定性,保证工具 defs 字节级稳定)。 */
export function enabledServers(cfg: McpConfig): Array<[string, McpServerConfig]> {
  return Object.entries(cfg.mcpServers)
    .filter(([, c]) => c && c.enabled !== false)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
