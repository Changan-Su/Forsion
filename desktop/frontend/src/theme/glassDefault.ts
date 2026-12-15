/**
 * 全局「毛玻璃」开关(data-glass)的取值规则 —— index.html 的首帧脚本照抄同一条,改这里要一起改(glassDefault.test.ts 钉住)。
 *
 * - 用户存过 'on' / 'off' 就照用户的,哪怕和缺省一样(默认值不覆盖用户设过的值)。
 * - 没存过、存了认不出的值、或读不到(读失败 ≠ 用户选了关)→ 按平台缺省:
 *   Windows 桌面关,其余开(2026-12-11 用户定:Windows 上毛玻璃不好用)。
 *   只认 Electron 报的 'win32';网页 / 手机 / Linux / mac 照旧缺省开。
 */
export type GlassPref = 'on' | 'off'

export function glassDefaultFor(platform: string | undefined): boolean {
  return platform !== 'win32'
}

export function resolveGlass(stored: string | null | undefined, platform: string | undefined): boolean {
  if (stored === 'off') return false
  if (stored === 'on') return true
  return glassDefaultFor(platform)
}

/** 当前窗口的宿主平台(Electron preload 给的 process.platform);网页 / 无 preload 为 undefined。 */
export function hostPlatform(): string | undefined {
  try { return window.tangu?.platform } catch { return undefined }
}
