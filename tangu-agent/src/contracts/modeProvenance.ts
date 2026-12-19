/**
 * 插件模式写进 Agent 记忆的条目怎么标来源。纯函数,引擎和桌面宿主都引。
 *
 * 来源写在条目行尾记号的 `from=` 里(contracts/entryMark.ts):`from=p.<插件 id 的 sha256 前 12 位>`。
 * 不新加键:只识别 pin / by / from / topic 四个键的旧客户端钉住 / 编辑一条时会丢掉别的键,`from=` 会原样保留。
 * 用哈希不用插件 id 本身:`from=` 的值最多 40 个字符,商店装的插件 id(market-<UUID>)放不下。一键清按同一个哈希找。
 * 来源是条目身份的一部分(entryMark.ts memoryIdentityKey):同一句话来自普通记忆和来自插件是两条。
 *
 * 回忆时这类条目标成「由某个插件记下的材料」(memoryRecall.ts pluginMaterialLabel)。
 */
import { createHash } from 'node:crypto';
import { pluginSourceOfLine, stripAllMarks, withMark } from './entryMark.js';

const PREFIX = 'p.';

/** 插件 id → 记号里的来源值。 */
export function pluginSourceTag(pluginId: string): string {
  return PREFIX + createHash('sha256').update(pluginId).digest('hex').slice(0, 12);
}

/** 这一行是不是插件模式写的;是就返回来源值(p.xxxx)。 */
export function pluginSourceOf(line: string): string | null {
  return pluginSourceOfLine(line);
}

/** 给插件模式写的一条事实打上来源(覆盖模型自己写的记号:来源由宿主定,模型和插件都改不了)。 */
export function markPluginFact(fact: string, pluginId: string): string {
  return withMark(stripAllMarks(fact).trim(), { by: 'agent', from: pluginSourceTag(pluginId) });
}

/** 整段记忆原文去掉插件记下的行:Muse 周期简报、代批这类把记忆当「用户的长期记忆 / 已知偏好」交给模型的路不收插件材料。 */
export function withoutPluginLines(text: string): string {
  return text.split('\n').filter((line) => !pluginSourceOfLine(line)).join('\n');
}
