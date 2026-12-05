/**
 * 「插件拓展」开关在渲染层的那一份(2026-12-05,插件二次拓展第 1 期第 1 步)。
 *
 * 值来自主进程本次启动时读到的配置(electron/pluginAddonsFlag.ts),经 preload 同步取一次后缓存:
 * 命令登记处要在第一个插件 setup 之前就知道包不包一层,而主进程那边运行中拨开关不改这个值(重启才生效),
 * 所以每个窗口、任何时刻读到的都和插件门禁用的是同一个值。
 *
 * 没有这座桥(网页版、手机、设备页、旧壳)= 关:这一层的每个调用点原样返回传进来的东西。
 */
let cached: boolean | undefined
let testOverride: boolean | undefined

/** 本次启动「插件拓展」开着吗。 */
export function addonsEnabled(): boolean {
  if (testOverride !== undefined) return testOverride
  if (cached === undefined) {
    try {
      cached = typeof window !== 'undefined' && window.tangu?.pluginAddonsEnabled?.() === true
    } catch {
      cached = false
    }
  }
  return cached
}

/** 只给测试用:强制开 / 关;传 undefined 撤掉强制、下次重新问桥。 */
export function setAddonsEnabledForTest(value: boolean | undefined): void {
  testOverride = value
  if (value === undefined) cached = undefined
}
