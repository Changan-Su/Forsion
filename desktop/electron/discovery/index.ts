/**
 * 跨生态 MCP 发现入口:六家并行扫描,单个失败不阻断(目录不存在 = 空结果)。
 */
import { homedir } from 'node:os'
import type { DiscoveryResult } from './types'
import { scanClaude } from './claudeAdapter'
import { scanCodex } from './codexAdapter'
import { scanHermes } from './hermesAdapter'
import { scanAntigravity, scanKimiCode, scanZCode } from './jsonAdapters'

export type { DiscoveredMcp, DiscoveredMcpConfig, DiscoveryResult, Ecosystem } from './types'
export { importMcp } from './importer'

export async function scanAll(home = homedir(), env: NodeJS.ProcessEnv = process.env): Promise<DiscoveryResult> {
  const settled = await Promise.allSettled([
    Promise.resolve().then(() => scanClaude(home, env)),
    Promise.resolve().then(() => scanCodex(home, env)),
    Promise.resolve().then(() => scanHermes(home)),
    Promise.resolve().then(() => scanKimiCode(home, env)),
    Promise.resolve().then(() => scanZCode(home)),
    Promise.resolve().then(() => scanAntigravity(home)),
  ])
  const merged: DiscoveryResult = { mcpServers: [] }
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue // 单生态崩了照常返回其余
    merged.mcpServers.push(...r.value.mcpServers)
  }
  return merged
}
