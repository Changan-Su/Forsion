/** 旧手机主页上用户放过的卡片(`space:<id>` / ribbon 项 id),记在本机。那一页已经没有了,只剩「应用」页用它排常用 Space
 *  (mobile phonePages 的 frequentSpaceIds)。只读不写:没存过、读不了、存的不是数组都是 null,盘上那份原样留着。 */
const KEY = 'forsion_home_cards_v1'

export function loadHomeCards(): string[] | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : null
  } catch { return null }
}
