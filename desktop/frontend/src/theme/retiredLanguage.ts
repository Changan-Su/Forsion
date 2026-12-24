/**
 * 退役的内置设计语言 → 接手它的语言。启动时一次性换过去(migrateRetiredLanguages),在任何启动解析器读外观键之前跑
 * (registry 的 resolveInitial* 与 spaceAppearanceStore 的首读都先调它;同步、幂等)。全局语言是 forsion_theme_lang,
 * 各 Space 单独设的是 forsion_space_appearance.<id>.lang,两处都换。
 *
 * **Genesis Glass(genesis-glass)** → Genesis 2.0。mac 原生侧栏玻璃与浓度滑杆由 Genesis 2.0 接手。
 * - 配色两轴不动:Glass 本来就跟随用户的配色。
 * - Glass 把明暗锁成跟随系统(colorScheme: system),Genesis 2.0 不锁:清掉派生的 forsion_theme_forced_scheme 提示
 *   (否则首帧和 store 不一致);用户**从没存过**明暗偏好的补成 system,照旧跟随系统;存过的(哪怕和缺省一样)不动。
 * - Glass 的滑杆值(theme.genesis-glass.--gl-*)**不搬**:两套材质叠法不同、缺省差很远(侧栏 58 vs 30、浮层 72 vs 86),
 *   回到缺省时键是删掉的,搬绝对值会把用户「比缺省更透」的意思搬反。旧键原样留着(几字节、无人读;装回旧版仍认得)。
 * - 只做一次,做完落 RETIRED_FLAG:以后装了一个 id 恰好叫 genesis-glass 的磁盘主题并选中它,不会每次启动被切走。
 *
 * **Genesis 1.0(lovable)** → Genesis 2.0。
 * - 两根颜色轴都还是经典 cream 的,一起换成 genesis2:cream 是 1.0 自带的配色,只换语言的话深色下几乎看不出变化。
 *   存储里分不出「没选过配色」和「自己选了经典」,两种人都会换;经典配色仍可以在设置里选回来。
 * - 任何一根轴挑过别的颜色 = 用户自己的配色,两根都不动。明暗偏好不动。
 * - **不落标记,每次启动都看一遍**:lovable 是保留 id(electron/themes.ts 的 isValidThemeId),磁盘主题用不了它,存着就一定是旧值。
 *   装回旧版又升上来、从还没升级的另一份 Forsion 带外观过来(unitSwitch.storeUnitLook)都靠这一点接住。
 *
 * 语言最后写,Glass 的标记在它的写入全部完成之后才落:中途读写抛错,下次启动重来。
 * 首帧脚本(desktop / web / mobile 三份 index.html)按同样的规则只管「首帧别闪」,写回只在这里做。改规则要四处一起改。
 */
import { SPACE_APPEARANCE_PREFIX } from '../../../shared/spaceAppearance'

const GLASS = 'genesis-glass'
const GENESIS_1 = 'lovable'
export const RETIRED_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({ [GLASS]: 'genesis-2', [GENESIS_1]: 'genesis-2' })
export const RETIRED_FLAG = 'forsion_theme_retired_v1'
/** 换到带配色的语言之前那份配色(languagePalette.ts 读写;缺省落进 Genesis 2.0 时 registry 也种一份经典配色)。 */
export const PALETTE_STASH_KEY = 'forsion_theme_palette_before_lang'

/** 退役 id 的接手语言;不是退役 id 返回 undefined。 */
export function retiredLanguageTarget(id: string | null | undefined): string | undefined {
  return typeof id === 'string' && Object.hasOwn(RETIRED_LANGUAGES, id) ? RETIRED_LANGUAGES[id] : undefined
}

/** 单独设了 `from` 的 Space 该写回什么。先读齐、不写:读本身抛错由调用方整段中止,不当成「这条没有」。 */
function spaceRewrites(from: string, rewrite: (raw: Record<string, unknown>) => Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(SPACE_APPEARANCE_PREFIX)) continue
    const text = localStorage.getItem(key)
    let raw: unknown
    try { raw = JSON.parse(text || 'null') } catch { continue } // 内容坏了(不是读失败):不知道原意,原样留着
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as { lang?: unknown }).lang !== from) continue
    out.push([key, JSON.stringify({ ...rewrite(raw as Record<string, unknown>), lang: RETIRED_LANGUAGES[from] })])
  }
  return out
}

function migrateGlass(): void {
  if (localStorage.getItem(RETIRED_FLAG) === '1') return
  const active = localStorage.getItem('forsion_theme_lang') === GLASS
  const spaces = spaceRewrites(GLASS, (raw) => raw)
  if (active) {
    // 语言最后写:先写语言的话,中途失败重来时会跳过补偏好。
    if (localStorage.getItem('forsion_theme_pref') === null) localStorage.setItem('forsion_theme_pref', 'system')
    localStorage.removeItem('forsion_theme_forced_scheme')
    localStorage.setItem('forsion_theme_lang', RETIRED_LANGUAGES[GLASS])
  }
  for (const [key, value] of spaces) localStorage.setItem(key, value)
  localStorage.setItem(RETIRED_FLAG, '1')
}

function migrateGenesis1(): void {
  if (localStorage.getItem('forsion_theme_lang') === GENESIS_1) {
    const skinRaw = localStorage.getItem('forsion_theme_skin')
    const skin = skinRaw || 'cream'
    const bg = localStorage.getItem('forsion_theme_bg') || skin
    if (skin === 'cream' && bg === 'cream') {
      localStorage.setItem(PALETTE_STASH_KEY, JSON.stringify({ skin, bg })) // 同手动换语言:以后换到别的语言时还原成经典
      localStorage.setItem('forsion_theme_skin', 'genesis2')
      try { localStorage.setItem('forsion_theme_bg', 'genesis2') } catch (e) {
        // 两根轴要么都换要么都不换:只换了一根的话,下次启动看着像用户自己挑过颜色,就不会再补了
        if (skinRaw === null) localStorage.removeItem('forsion_theme_skin')
        else localStorage.setItem('forsion_theme_skin', skinRaw)
        throw e
      }
    }
    localStorage.setItem('forsion_theme_lang', RETIRED_LANGUAGES[GENESIS_1])
  }
  // Space 的覆盖是稀疏的,没写的那根轴跟随全局。两根轴实际看到的都是经典配色时,才把写了的换成 genesis2。
  const globalSkin = localStorage.getItem('forsion_theme_skin') || 'cream'
  const followsClassic = [globalSkin, localStorage.getItem('forsion_theme_bg') || globalSkin].map((v) => v === 'cream' || v === 'genesis2')
  const spaces = spaceRewrites(GENESIS_1, (raw) => {
    const axes = [raw.skin, raw.bg]
    if (axes.every((v) => v === undefined) || !axes.every((v, i) => (v === undefined ? followsClassic[i] : v === 'cream'))) return raw
    return { ...raw, ...(raw.skin ? { skin: 'genesis2' } : {}), ...(raw.bg ? { bg: 'genesis2' } : {}) }
  })
  for (const [key, value] of spaces) {
    const now = JSON.parse(value) as { skin?: string; bg?: string }
    if (now.skin === 'genesis2' && now.bg === 'genesis2') {
      localStorage.setItem(`${PALETTE_STASH_KEY}.${key.slice(SPACE_APPEARANCE_PREFIX.length)}`, JSON.stringify({ skin: 'cream', bg: 'cream' }))
    }
    localStorage.setItem(key, value)
  }
}

export function migrateRetiredLanguages(): void {
  // 各自兜底:一段失败不拦另一段。无存储 / 配额满时不落标记,下次启动重来。
  try { migrateGlass() } catch { /* 见上 */ }
  try { migrateGenesis1() } catch { /* 见上 */ }
}
