/**
 * 引擎自身版本(package.json;「引擎桌面同版发」)。供后台 run 的 client 标签(`muse/<ver>` / `automation/<ver>`)
 * 与 /health 共用;读失败回 '0'。dist/core/ 与 src/core/ 到 package.json 的相对深度相同。
 */
import { readFileSync } from 'node:fs';
import { BUILTIN_AGENT_SLUGS } from '../contracts/agentHealth.js';

let cached: string | null = null;
export function engineVersion(): string {
  if (cached !== null) return cached;
  try {
    cached = String(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '0');
  } catch {
    cached = '0';
  }
  return cached;
}

/** 后台 run 的 client 标签(routes/runs.ts CLIENT_TAG_RE 白名单同款形状)。 */
export function backgroundClientTag(kind: 'muse' | 'automation'): string {
  return `${kind}/${engineVersion().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32) || '0'}`;
}

/**
 * 托管请求体里的 `backgroundAgent`:后台用量是哪个 agent 的。只由 httpBrain 写,直连 / 插件模型的请求不经过它。
 * 内置 agent 报 slug;自建的和认不出的一律报 `custom`。slug 重名时是不是随包那一位,由调用方先判(agentRegistry.isShippedAgent)。
 * 这里只管统计字段和请求元数据:agent 的名字、人设和 slug 仍会作为提示词内容发给模型。
 * super 回合显式传 slug;其余带 `muse/` 标签的调用都属于卜算子,缺省报 `muse`。自动化和用户 run 没有这个字段。
 */
export function hostedBackgroundAgent(client: unknown, slug?: string): string | undefined {
  if (typeof client !== 'string' || !client.startsWith('muse/')) return undefined;
  if (slug === undefined) return 'muse';
  return (BUILTIN_AGENT_SLUGS as readonly string[]).includes(slug) ? slug : 'custom';
}
