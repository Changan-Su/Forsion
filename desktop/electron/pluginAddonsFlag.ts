/**
 * 「插件拓展」开关(2026-12-05,插件二次拓展第 1 期第 1 步)的主进程那一份。
 *
 * 真源 = 主进程配置 `pluginAddonsEnabled`(设置 › 测试性功能),缺省关。这里存的是**本次启动时**读到的值,
 * 运行中拨开关不改它:插件装载器(列表门禁)和每个窗口的渲染层(命令登记处包不包一层)必须看同一个值,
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
