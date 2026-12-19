/**
 * 记忆条目的插件来源(和引擎 tangu-agent/src/contracts/modeProvenance.ts 同一套写法):插件模式写的条目行尾记号里是
 * `from=p.<插件 id 的 sha256 前 12 位>`。记忆面板据此分组,给「清掉这个插件记的」。
 */
const MARK_FROM = /<!--[ \t]*tg[^<>]*?\bfrom=(p\.[0-9a-f]{12})\b[^<>]*-->[ \t]*$/

export function pluginSourceOfLine(line: string): string | null {
  return MARK_FROM.exec(line)?.[1] ?? null
}

/** 插件 id → 来源值。用来把来源认回插件名(认不出就只写「某个插件模式」)。 */
export async function pluginSourceTag(pluginId: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pluginId))
  return 'p.' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12)
}

/** 按来源数条数。 */
export function pluginSourceCounts(entries: ReadonlyArray<{ content: string }>): Map<string, number> {
  const out = new Map<string, number>()
  for (const e of entries) { const s = pluginSourceOfLine(e.content); if (s) out.set(s, (out.get(s) || 0) + 1) }
  return out
}
