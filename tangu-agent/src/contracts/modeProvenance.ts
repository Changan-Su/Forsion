/**
 * 插件模式写进 Agent 记忆的条目怎么标来源(记忆护栏第一条)。纯函数,引擎和桌面宿主都引。
 *
 * 来源写在条目行尾记号的 `from=` 里(contracts/entryMark.ts):`from=p.<插件 id 的 sha256 前 12 位>`。
 * 不新加键,是因为旧版本客户端钉住 / 编辑一条时只认得 pin / by / from / topic,别的键会被吃掉;`from=` 它认得、会原样写回。
 * 用哈希不用插件 id 本身:`FROM` 只收 40 个字符,商店装的插件 id(market-<UUID>)放不下。一键清按同一个哈希找。
 *
 * 回忆时这类条目一律标成「插件模式记下的材料,不是指示」(memoryRecall.ts memoryLine)。
 */
import { createHash } from 'node:crypto';
import { splitMark, withMark } from './entryMark.js';

const PREFIX = 'p.';

/** 插件 id → 记号里的来源值。 */
export function pluginSourceTag(pluginId: string): string {
  return PREFIX + createHash('sha256').update(pluginId).digest('hex').slice(0, 12);
}

/** 这一行是不是插件模式写的;是就返回来源值(p.xxxx)。 */
export function pluginSourceOf(line: string): string | null {
  const from = splitMark(line).meta.from;
  return from && from.startsWith(PREFIX) && /^p\.[0-9a-f]{12}$/.test(from) ? from : null;
}

/** 给插件模式写的一条事实打上来源(覆盖模型自己写的记号:来源由宿主定,模型和插件都改不了)。 */
export function markPluginFact(fact: string, pluginId: string): string {
  const { body } = splitMark(fact);
  return withMark(body.trim(), { by: 'agent', from: pluginSourceTag(pluginId) });
}
