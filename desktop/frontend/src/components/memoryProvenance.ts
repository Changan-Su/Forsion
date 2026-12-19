/**
 * 记忆条目的插件来源:插件模式写的条目行尾记号里是 `from=p.<插件 id 的 sha256 前 12 位>`。
 * 解析规则直接用引擎那一份(contracts/entryMark.ts pluginSourceOfLine:取记号里最后一个有效的 from),界面和一键清认的是同一个来源。
 */
export { pluginSourceOfLine } from '../../../../tangu-agent/src/contracts/entryMark'

/** 插件 id → 来源值。用来把来源认回插件(认不出就显示来源值本身,停用 / 卸载的几个插件之间也分得开)。 */
export async function pluginSourceTag(pluginId: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pluginId))
  return 'p.' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12)
}
