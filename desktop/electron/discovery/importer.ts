/**
 * 发现的 MCP 导入 config.json 的 mcp 段(技能归引擎 services/externalImport):
 * **enabled:false 默认停用**(绝不自动运行外来命令),同名加 -imported 后缀避免覆盖用户已有;用户在 MCP 页显式启用。
 *
 * 写盘只走 lockedUpdateJson,和引擎写这一段(tangu-agent core/config.ts updateSection)是同一把跨进程锁、同一套备份与原子落位。
 * mcp.json 是还没有 mcp 段时的旧真源(引擎 mcp/config.ts 同样回落读它):这里只读不写。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { lockedUpdateJson } from '../configWrite'
import { scanAll } from './index'
import { isReservedMcpServerName } from '../../shared/mcpNames'

/** 主进程抛给界面的原因码(frontend/src/ipcError.ts 译成 zh/en),形状 `code: <路径>`;抛出时什么都没写。 */
export const MCP_CONFIG_UNREADABLE = 'mcp-config-unreadable'
export const MCP_CONFIG_CORRUPT = 'mcp-config-corrupt'

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 旧 mcp.json 整份。只有「不存在」才是空配置;读不了、解析不了、不是对象都抛 —— 当空往下写,用户原有的 server 就没了。 */
function readLegacy(file: string): Record<string, unknown> {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(`${MCP_CONFIG_UNREADABLE}: ${file}`)
  }
  let doc: unknown
  try { doc = JSON.parse(raw) } catch { /* 下面按不是对象抛 */ }
  if (!isObject(doc)) throw new Error(`${MCP_CONFIG_CORRUPT}: ${file}`)
  return doc
}

/** reserved = 名字落在设备 MCP 保留命名空间(dev / dev_*,shared/mcpNames.ts)而被拒的,界面据此提示改名后手动添加。
 *  configFile / legacyFile 由调用方给(main.ts;测试指向临时目录)。main.ts 里要排 configQueue。 */
export async function importMcp(
  names: string[],
  { configFile, legacyFile, home = homedir(), env = process.env }: { configFile: string; legacyFile: string; home?: string; env?: NodeJS.ProcessEnv },
): Promise<{ imported: string[]; reserved: string[] }> {
  const wanted = new Set(names)
  const reserved: string[] = []
  const picked = (await scanAll(home, env)).mcpServers.filter((mcp) => {
    if (!wanted.delete(mcp.name)) return false // 没勾;或跨生态同名,只取先扫到的
    if (!isReservedMcpServerName(mcp.name)) return true
    reserved.push(mcp.name) // 冒充设备工具命名空间:不导
    return false
  })
  const imported: string[] = []
  if (!picked.length) return { imported, reserved }
  await lockedUpdateJson(configFile, (config) => {
    const fromLegacy = config.mcp === undefined
    const base = fromLegacy ? readLegacy(legacyFile) : config.mcp
    const servers = isObject(base) ? (base.mcpServers === undefined ? {} : base.mcpServers) : undefined // 没写 = 没有 server;写了别的形状(含 null)= 读不懂
    if (!isObject(servers)) throw new Error(`${MCP_CONFIG_CORRUPT}: ${fromLegacy ? legacyFile : configFile}`)
    const taken = new Set(Object.keys(servers))
    const added = picked.map((mcp) => {
      let key = mcp.name
      for (let n = 1; taken.has(key); n++) key = `${mcp.name}-imported${n > 1 ? `-${n}` : ''}` // 同名避让,不覆盖用户已有
      taken.add(key)
      imported.push(key)
      return [key, { ...mcp.config, enabled: false }] as const // 默认停用:绝不自动运行外来命令
    })
    return { ...config, mcp: { ...base, mcpServers: { ...servers, ...Object.fromEntries(added) } } }
  })
  return { imported, reserved }
}
