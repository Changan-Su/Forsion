/**
 * 「插件拓展」开关(2026-12-05,插件二次拓展第 1 期第 1 步)的主进程那一份。
 *
 * 真源 = 主进程配置 `pluginAddonsEnabled`(设置 › 插件 › 已安装插件)，桌面缺省开。这里存的是**本次启动时**读到的值，
 * 运行中拨开关不改它：插件装载器、商店更新器和每个窗口的渲染层必须看同一个值，
 * 而渲染层在第一个插件起来之前就要同步拿到它。启动时定一次 = 主进程、主窗、设置浮窗、之后新开的窗口全都一致;
 * 拨了开关重启 Forsion 才生效(设置页那一行写明)。
 *
 * 读不到配置、或这行还没跑到 → 关(fail closed:关着时拓展包按接口不兼容处理,代码一行不读)。
 */
let bootValue = false

/** 启动时调一次(main.ts 读完配置那一处)。只认字面量 true。 */
export function initPluginAddons(value: unknown): void {
  bootValue = value === true
}

/** 本次启动「插件拓展」开着吗。 */
export function pluginAddonsEnabled(): boolean {
  return bootValue
}

/**
 * 「拓展带自己的工具和技能」(插件二次拓展第 5 期,拓展的引擎那一半)宿主侧开关:主进程配置 `pluginAddonEngineEnabled`,
 * **缺省关**(翻缺省要另行决定,不在这一步)。和上面一样只在启动时读一次;只在「插件拓展」也开着时才算开。
 * 开着时:拓展包可以带 `tangu-plugins/` 与 `skills/`(`agents/` 照拒),主窗口把在跑的这类拓展的目录名点名给引擎。
 * 关着时:三处门禁和以前逐字相同,主窗口最多发一次空名单清掉上次留下的。
 * 读不到配置 → 关。
 */
let engineBootValue = false

/** 启动时调一次(紧跟 initPluginAddons)。只认字面量 true。 */
export function initPluginAddonEngine(value: unknown): void {
  engineBootValue = value === true
}

/** 本次启动拓展的引擎那一半放不放行(= 两个开关都开着)。 */
export function pluginAddonEngineEnabled(): boolean {
  return bootValue && engineBootValue
}

export const ADDON_FEATURE_KEYS = [
  'pluginAddonPointsEnabled', 'pluginAddonPointSuggestionsEnabled', 'pluginAddonReplaceEnabled', 'pluginAddonDeepEnabled',
] as const
export type AddonFeatures = Record<typeof ADDON_FEATURE_KEYS[number], boolean>

/**
 * 桌面缺省值:一个布尔偏好读出来算什么。`shell` 读不到(undefined)→ 关,不拿缺省顶替;没写过这个键 → 缺省;
 * 写过的只认字面量 true,用户关掉的保持关着。
 */
export function preferenceOr(shell: Readonly<Record<string, unknown>> | undefined, key: string, fallback: boolean): boolean {
  if (!shell) return false
  return shell[key] === undefined ? fallback : shell[key] === true
}

/**
 * 四项里只有稳定位置(`pluginAddonPointsEnabled`)在桌面缺省开,缺省值由 main.ts 的 loadConfig 经 preferenceOr 补;
 * 这里只认字面量 true,没写就是关。
 * Stored preferences stay independent, so turning a prerequisite off never overwrites a choice.
 */
export function readAddonFeatures(config?: Partial<AddonFeatures> | null): AddonFeatures {
  return {
    pluginAddonPointsEnabled: config?.pluginAddonPointsEnabled === true,
    pluginAddonPointSuggestionsEnabled: config?.pluginAddonPointSuggestionsEnabled === true,
    pluginAddonReplaceEnabled: config?.pluginAddonReplaceEnabled === true,
    pluginAddonDeepEnabled: config?.pluginAddonDeepEnabled === true,
  }
}

let features = readAddonFeatures()
export function initPluginAddonFeatures(config: Partial<AddonFeatures> | null): void {
  features = readAddonFeatures(config)
}
export const pluginAddonPointsEnabled = (): boolean => bootValue && features.pluginAddonPointsEnabled
export const pluginAddonPointSuggestionsEnabled = (): boolean => pluginAddonPointsEnabled() && features.pluginAddonPointSuggestionsEnabled
export const pluginAddonReplaceEnabled = (): boolean => bootValue && features.pluginAddonReplaceEnabled
export const pluginAddonDeepEnabled = (): boolean => bootValue && features.pluginAddonDeepEnabled

/** Only enabled features travel to the add-on sandbox. */
export function sandboxAddonFeatures(): Partial<AddonFeatures> {
  return {
    ...(pluginAddonPointsEnabled() && { pluginAddonPointsEnabled: true }),
    ...(pluginAddonPointSuggestionsEnabled() && { pluginAddonPointSuggestionsEnabled: true }),
    ...(pluginAddonReplaceEnabled() && { pluginAddonReplaceEnabled: true }),
    ...(pluginAddonDeepEnabled() && { pluginAddonDeepEnabled: true }),
  }
}
