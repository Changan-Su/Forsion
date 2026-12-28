/** 插件 id → 记忆条目行尾记号里的来源值(`from=p.<sha256 前 12 位>`),见 contracts/modeProvenance.ts。 */
import { createHash } from 'node:crypto';
import { markWithPluginSource, PLUGIN_SOURCE_PREFIX } from '../contracts/modeProvenance.js';

export function pluginSourceTag(pluginId: string): string {
  return PLUGIN_SOURCE_PREFIX + createHash('sha256').update(pluginId).digest('hex').slice(0, 12);
}

/** 给插件模式写的一条事实打上这个插件的来源。 */
export function markPluginFact(fact: string, pluginId: string): string {
  return markWithPluginSource(fact, pluginSourceTag(pluginId));
}
