/**
 * 设计语言自带配色(manifest.palette,12-11 Genesis 2.0 起)。
 *
 * 颜色仍只在配色轴(skins.css 的 [data-skin] / [data-bg]),语言 CSS 不声明颜色(DESIGN §1)。
 * 这里只做「选语言时顺手切配色」这一个用户动作:
 * - 换到带配色的语言:两轴切成它的配色;切之前的两轴存起来(本来就是它就不存)。
 * - 从带配色的语言换走:两轴若仍是那套配色,还原成存下的;用户期间自己换过配色,就不动、存的作废。
 * 只在用户显式换语言的路径里调(themeStore.setLang / setTheme、Space 外观面板),启动 / 跨窗同步不调。
 */
import { bundleLanguagePalette, hasSkin, PALETTE_STASH_KEY } from './registry'

const STASH_KEY = PALETTE_STASH_KEY

/** 语言自带的配色 id。**只认内置语言**(有 cssUrl 的 bundle 项):这个字段暂不对主题作者开放,
 *  磁盘 / 商店主题写了也当没写(要开放时同步插件手册、内置 skill 与生态指南)。不认识的 id 与 custom 一律当没写。
 *  缺省语言 Genesis 2.0(12-12 起)的全新配置也按它落配色,见 registry.resolveInitialSkin。 */
export function languagePalette(lang: string | undefined): string | undefined {
  return lang ? bundleLanguagePalette(lang) : undefined
}

function readStash(): { skin: string; bg: string } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(STASH_KEY) || 'null') as { skin?: unknown; bg?: unknown } | null
    if (raw && typeof raw.skin === 'string' && typeof raw.bg === 'string' && hasSkin(raw.skin) && hasSkin(raw.bg)) {
      return { skin: raw.skin, bg: raw.bg }
    }
  } catch { /* 读不出 = 不知道,不还原 */ }
  return null
}
function writeStash(v: { skin: string; bg: string } | null): void {
  try {
    if (v) localStorage.setItem(STASH_KEY, JSON.stringify(v))
    else localStorage.removeItem(STASH_KEY)
  } catch { /* private mode */ }
}

/** 全局:换语言时两轴该落到哪。prev === next 时原样返回。 */
export function paletteForLanguageSwitch(prev: string, next: string, skin: string, bg: string): { skin: string; bg: string } {
  if (prev === next) return { skin, bg }
  const from = languagePalette(prev)
  const to = languagePalette(next)
  const onFrom = !!from && skin === from && bg === from
  if (to) {
    // 从另一套带配色的语言直接换过来:原先存的那份才是用户自己的配色,保留它
    if (!onFrom && !(skin === to && bg === to)) writeStash({ skin, bg })
    return { skin: to, bg: to }
  }
  if (onFrom) {
    const saved = readStash()
    writeStash(null)
    return saved ?? { skin, bg }
  }
  if (from && skin === from) {
    const saved = readStash()
    if (saved?.bg === bg) {
      writeStash(null)
      return saved
    }
  }
  if (from) writeStash(null) // 期间用户自己换过配色:按用户的来,存的作废
  return { skin, bg }
}

/** Space 外观:覆盖是稀疏的,换到带配色的语言就把两轴一起覆盖,原先的覆盖(可能是「跟随全局」)按 Space 存一份;
 *  换走时两轴仍是那套就还原成存下的,没存过就清回跟随全局。 */
export function spacePaletteForLanguageSwitch(
  spaceId: string, prevLang: string | undefined, nextLang: string | undefined, skin: string | undefined, bg: string | undefined,
): { skin: string | undefined; bg: string | undefined } {
  if (prevLang === nextLang) return { skin, bg }
  const key = `${STASH_KEY}.${spaceId}`
  const from = languagePalette(prevLang)
  const to = languagePalette(nextLang)
  const onFrom = !!from && skin === from && bg === from
  const write = (v: { skin: string | null; bg: string | null } | null): void => {
    try { if (v) localStorage.setItem(key, JSON.stringify(v)); else localStorage.removeItem(key) } catch { /* private mode */ }
  }
  if (to) {
    if (!onFrom && !(skin === to && bg === to)) write({ skin: skin ?? null, bg: bg ?? null })
    return { skin: to, bg: to }
  }
  if (onFrom) {
    let saved: { skin: string | undefined; bg: string | undefined } = { skin: undefined, bg: undefined }
    try {
      const raw = JSON.parse(localStorage.getItem(key) || 'null') as { skin?: unknown; bg?: unknown } | null
      const pick = (v: unknown): string | undefined => (typeof v === 'string' && hasSkin(v) ? v : undefined)
      if (raw) saved = { skin: pick(raw.skin), bg: pick(raw.bg) }
    } catch { /* 读不出:清回跟随全局 */ }
    write(null)
    return saved
  }
  if (from) write(null)
  return { skin, bg }
}
