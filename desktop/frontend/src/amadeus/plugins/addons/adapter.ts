/**
 * 适配拓展:叠在两个插件上的拓展(插件拓展第 2 期第 5 步,2026-12-09;方案 11.3)。这里只放「谁是适配拓展、它的两个原插件
 * 各是谁、按原插件分开的记录用哪把 key」这几样小东西,control / data / samples / 设置页都从这里取,免得各写一份。
 *
 * · manifest `extends` 写两项(第三项照旧拒收,拓展的拓展照旧不做)。代码里 `ctx.bases.<包名>` 各是一份门面;
 *   只叠一个时 `ctx.base` 照旧(另有 `ctx.bases.<包名>`,和 `ctx.base` 是同一份)。
 * · 两边都装着、都开着才跑(两个原插件都进 requiresPlugins,pluginDeps.withExtendsDeps)。
 * · 按原插件分开记的东西(上次体检、汇总信待写的换版、数据格式的基线与放行):单原插件的拓展 key 和形状一个字节不变
 *   (还是拓展的运行身份);适配拓展记成 `<拓展>~<原插件运行身份>`。`~` 不会出现在插件 id(`[a-z0-9-]`)和
 *   商店的 `market-<UUID>` 里,所以切得回来。适配拓展以前一律拒收,没有旧记录要迁。
 */
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import type { PluginExtendsBase } from '@amadeus-shared/ipc'
import type { AmadeusPlugin } from '../types'

export const ADDON_PAIR_SEP = '~'

/** 叠在两个插件上(extends 写了两项)。 */
export function isAdapterAddon(p: Pick<AmadeusPlugin, 'extends'> | null | undefined): boolean {
  return (p?.extends?.length ?? 0) > 1
}

/** 按原插件分开记的那把 key:单原插件的拓展 = 拓展的运行身份(和以前一样);适配拓展 = `<拓展>~<原插件运行身份>`。 */
export function addonPairKey(addon: Pick<AmadeusPlugin, 'id' | 'extends'>, baseId: string): string {
  return isAdapterAddon(addon) ? `${addon.id}${ADDON_PAIR_SEP}${baseId}` : addon.id
}

/** 记录 key 里的拓展运行身份(单原插件的 key 原样)。 */
export function addonIdOfPairKey(key: string): string {
  const i = key.indexOf(ADDON_PAIR_SEP)
  return i < 0 ? key : key.slice(0, i)
}

/** extends 的每一项 → 此刻装着的那个原插件(按别名表对到运行身份;没装 / 对到自己 = undefined)。顺序同 extends。
 *  两项对到同一个运行身份(一项写包名、一项写同一份安装的 market-<UUID>)时后一项算没装:适配拓展要两个不同的插件都在才跑。 */
export function resolveAddonBases(p: Pick<AmadeusPlugin, 'id' | 'extends'>, plugins: readonly AmadeusPlugin[]): { ext: PluginExtendsBase; base: AmadeusPlugin | undefined }[] {
  if (!p.extends?.length) return []
  const index = pluginDependencyIndex(plugins)
  const seen = new Set<string>()
  return p.extends.map((ext) => {
    const base = index.get(ext.id)
    const ok = !!base && base.id !== p.id && !seen.has(base.id)
    if (ok) seen.add(base!.id)
    return { ext, base: ok ? base : undefined }
  })
}

/** 此刻装着的原插件(顺序同 extends;没装的不在里面)。 */
export function installedAddonBases(p: Pick<AmadeusPlugin, 'id' | 'extends'>, plugins: readonly AmadeusPlugin[]): AmadeusPlugin[] {
  return resolveAddonBases(p, plugins).flatMap((x) => (x.base ? [x.base] : []))
}

/** extends 里对到 `baseId`(运行身份)的那一项。 */
export function addonExtendsEntryFor(p: Pick<AmadeusPlugin, 'id' | 'extends'>, baseId: string, plugins: readonly AmadeusPlugin[]): PluginExtendsBase | undefined {
  return resolveAddonBases(p, plugins).find((x) => x.base?.id === baseId)?.ext
}
