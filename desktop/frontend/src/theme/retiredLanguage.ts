/**
 * 退役的内置设计语言 → 接手它的语言。2026-12-11 用户定:Genesis Glass(genesis-glass)退役,
 * mac 原生侧栏玻璃与浓度滑杆由 Genesis 2.0(genesis-2)接手。
 *
 * 一次性迁移(migrateRetiredLanguages),在任何启动解析器读外观键之前跑(registry 的 resolveInitial* 与
 * spaceAppearanceStore 的首读都先调它;同步、幂等,做完一次之后只剩一次 getItem):
 * - 全局语言 forsion_theme_lang 是退役 id 的 → 换成接手的 id。
 * - 各 Space 单独设了退役语言的(forsion_space_appearance.<id>.lang)→ 只改 lang,稀疏的 skin / bg 覆盖原样留着。
 * - **配色两轴不动**:apply() 每次启动都会把 skin / bg 写回存储,「从没选过配色」和「选了经典 cream」在存储里分不出来,
 *   按「默认值不覆盖用户设过的值」一律保留(Glass 本来就跟随用户的配色,升级后观感颜色不变)。
 *   也不走 paletteForLanguageSwitch:那是用户手动换语言的路径,会强切 genesis2 配色并写 stash。
 * - Glass 把明暗锁成跟随系统(colorScheme: system),Genesis 2.0 不锁:清掉派生的 forsion_theme_forced_scheme 提示
 *   (否则首帧和 store 不一致);用户**从没存过**明暗偏好的补成 system,照旧跟随系统;存过的(哪怕和缺省一样)不动。
 * - Glass 的滑杆值(theme.genesis-glass.--gl-*)**不搬**:两套材质叠法不同、缺省差很远(侧栏 58 vs 30、浮层 72 vs 86),
 *   回到缺省时键是删掉的,搬绝对值会把用户「比缺省更透」的意思搬反。旧键原样留着(几字节、无人读;装回旧版仍认得)。
 * - 标记 forsion_theme_retired_v1 在全部写完之后才落:中途读写抛错就不落,下次启动整段重来(写入都是幂等的)。
 *   落了标记之后,哪怕用户以后装了一个 id 恰好叫 genesis-glass 的磁盘主题并选中它,也不会每次启动被切走。
 *
 * 首帧脚本(desktop / web / mobile 三份 index.html)按同一张表只管「首帧别闪」,写回只在这里做。改表要四处一起改。
 */
import { SPACE_APPEARANCE_PREFIX } from '../../../shared/spaceAppearance'

export const RETIRED_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({ 'genesis-glass': 'genesis-2' })
export const RETIRED_FLAG = 'forsion_theme_retired_v1'

/** 退役 id 的接手语言;不是退役 id 返回 undefined。 */
export function retiredLanguageTarget(id: string | null | undefined): string | undefined {
  return typeof id === 'string' && Object.hasOwn(RETIRED_LANGUAGES, id) ? RETIRED_LANGUAGES[id] : undefined
}

export function migrateRetiredLanguages(): void {
  try {
    if (localStorage.getItem(RETIRED_FLAG) === '1') return
    // 先读齐再写:读的过程中抛错就整段不动、不落标记。
    const target = retiredLanguageTarget(localStorage.getItem('forsion_theme_lang'))
    const spaceWrites: Array<[string, string]> = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(SPACE_APPEARANCE_PREFIX)) continue
      const text = localStorage.getItem(key) // 读本身抛错 = 整段中止、不落标记(外层 catch),不当成「这条没有」
      let raw: unknown
      try { raw = JSON.parse(text || 'null') } catch { continue } // 内容坏了(不是读失败):不知道原意,原样留着
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const to = retiredLanguageTarget((raw as { lang?: unknown }).lang as string)
      if (to) spaceWrites.push([key, JSON.stringify({ ...(raw as Record<string, unknown>), lang: to })])
    }
    if (target) {
      // 语言最后写:前面任一步抛错,下次启动看到的仍是退役 id,整段重来(先写语言的话,重来时会跳过补偏好)。
      if (localStorage.getItem('forsion_theme_pref') === null) localStorage.setItem('forsion_theme_pref', 'system')
      localStorage.removeItem('forsion_theme_forced_scheme')
      localStorage.setItem('forsion_theme_lang', target)
    }
    for (const [key, value] of spaceWrites) localStorage.setItem(key, value)
    localStorage.setItem(RETIRED_FLAG, '1')
  } catch { /* 无存储 / 配额满:不落标记,下次启动重来 */ }
}
