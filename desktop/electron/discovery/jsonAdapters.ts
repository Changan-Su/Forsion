/**
 * 用户级 MCP 配置是一份 JSON 的几家,路径和键名照它们自己的读法(参照 DeepSeek Harness client-ui-connectors 的导入适配器):
 * - Kimi Code:$KIMI_CODE_HOME(缺省 ~/.kimi-code)/mcp.json 的 mcpServers,类型写在 transport
 * - ZCode:~/.zcode/cli/config.json 的 mcp.servers,类型写在 type
 * - Antigravity:~/.gemini/config/mcp_config.json 的 mcpServers,旧版在 ~/.gemini/antigravity/(两处都读,按名去重,先到先得);
 *   远端地址可以写成 serverUrl
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { DiscoveredMcp, DiscoveredMcpConfig, DiscoveryResult, Ecosystem } from './types'
import { asStringArray, asStringRecord } from './scanUtil'

type Table = Record<string, unknown>
const isTable = (v: unknown): v is Table => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** 各家写的类型 → Tangu transport;没写按 command / url 推断,认不出的(undefined)整条跳过。 */
const TRANSPORTS: Record<string, DiscoveredMcpConfig['transport']> = { stdio: 'stdio', http: 'http', remote: 'http', streamableHttp: 'http', 'streamable-http': 'http', sse: 'sse' }

function toConfig(def: Table, type: unknown, url = text(def.url)): DiscoveredMcpConfig | null {
  const command = text(def.command)
  const transport = type === undefined ? (command ? 'stdio' : 'http') : TRANSPORTS[String(type)]
  if (transport === 'stdio') return command ? { command, args: asStringArray(def.args), cwd: text(def.cwd), env: asStringRecord(def.env), transport } : null
  return transport && url ? { url, transport, headers: asStringRecord(def.headers) } : null
}

function scan(ecosystem: Ecosystem, files: string[], tableOf: (doc: Table) => unknown, convert: (def: Table) => DiscoveredMcpConfig | null): DiscoveryResult {
  const found = new Map<string, DiscoveredMcp>()
  for (const file of files) {
    let table: unknown
    try { table = tableOf(JSON.parse(readFileSync(file, 'utf8'))) } catch { continue } // 没装 / 空文件(Antigravity 自己建的)/ 坏 JSON 不阻断
    if (!isTable(table)) continue
    for (const [name, def] of Object.entries(table)) {
      const config = isTable(def) && !found.has(name) ? convert(def) : null
      if (config) found.set(name, { ecosystem, name, config })
    }
  }
  return { mcpServers: [...found.values()] }
}

export function scanKimiCode(home = homedir(), env: NodeJS.ProcessEnv = process.env): DiscoveryResult {
  const root = env.KIMI_CODE_HOME?.trim() || join(home, '.kimi-code')
  // executor / environment_id 不是 local 的命令不在这台电脑上跑,导过来也起不来
  const local = (def: Table): boolean => [def.executor, def.environment_id].every((x) => x === undefined || x === 'local')
  return scan('kimi-code', [join(root, 'mcp.json')], (doc) => doc.mcpServers, (def) => (local(def) ? toConfig(def, def.transport) : null))
}

export function scanZCode(home = homedir()): DiscoveryResult {
  return scan('zcode', [join(home, '.zcode', 'cli', 'config.json')], (doc) => (doc.mcp as Table | undefined)?.servers, (def) => toConfig(def, def.type))
}

export function scanAntigravity(home = homedir()): DiscoveryResult {
  const files = ['config', 'antigravity'].map((d) => join(home, '.gemini', d, 'mcp_config.json'))
  return scan('antigravity', files, (doc) => doc.mcpServers, (def) => toConfig(def, undefined, text(def.url) ?? text(def.serverUrl)))
}
