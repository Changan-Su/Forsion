/** 「格子照常写、视图配置只在本地」:从聊天的表格卡点「打开原表」时表停在一组没存的条件上,
 *  问卷结果页点一条横条时表只列那几行,两处都这样。视图(筛选 / 排序 / 列序 / 列宽 / 新建视图…)全部归本地,行和列照常写回文件。
 *  保证方式不是逐个手势去挡,而是在唯一写口 m() 把一次改动拆成两半:交给文件的那一半,views 一律还原成文件自己的。 */
import { viewsOf, type DbFile, type DbView } from '@amadeus-shared/db/schema'

export type DbEdit = (d: DbFile) => DbFile

/** 没存的那一份视图的保留 id;文件里不该出现它。 */
export const DRAFT_VIEW_ID = '__draft'

/** 本地视图带上自己的列序和列宽:不带的话,拖列序 / 拖列宽会写到全表共用的 columns 上,也就写进了文件。 */
export const localView = (d: DbFile, v: DbView): DbView => ({
  ...v,
  order: v.order ?? d.columns.map((c) => c.id),
  widths: v.widths ?? Object.fromEntries(d.columns.filter((c) => c.width !== undefined).map((c) => [c.id, c.width as number])),
})

/** 文件里的视图变了(别处新建 / 删除 / 改了)→ 本地没动过的跟着文件走,动过的留本地;文件里删掉的也拿掉。 */
export function mergeLocalViews(d: DbFile, local: DbView[], touched: ReadonlySet<string>): DbView[] {
  const file = new Map(viewsOf(d).map((v) => [v.id, v]))
  const kept = local
    .filter((v) => file.has(v.id) || touched.has(v.id) || v.id === DRAFT_VIEW_ID)
    .map((v) => (touched.has(v.id) || !file.has(v.id) ? v : localView(d, file.get(v.id)!)))
  const have = new Set(local.map((v) => v.id))
  // touched 里而 local 里没有 = 在这处本地删掉的,别又冒出来
  return [...kept, ...[...file.values()].filter((v) => !have.has(v.id) && !touched.has(v.id)).map((v) => localView(d, v))]
}

/** 一次改动 → 文件那一半。改动按本地视图算(拖列序这类手势按「视图有没有自己的列序」决定写哪边),
 *  算完把 views 换回 d 自己的。除视图外什么都没变就原样返回 d。冲突重放时 d 是重读后的文件,照样成立。 */
export function fileHalf(edit: DbEdit, local: DbView[]): DbEdit {
  return (d) => {
    // 每份都补上自己的列序 / 列宽再算:刚新建的、手势按下那一刻还没补的,少了这两项就会写到共用的 columns 上
    const next = edit({ ...d, views: local.map((v) => localView(d, v)) })
    const a = next as unknown as Record<string, unknown>
    const b = d as unknown as Record<string, unknown>
    // version 只随视图格式升(组合视图),单它变不算改了表
    const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => k !== 'views' && k !== 'version' && a[k] !== b[k])
    if (!changed) return d
    const out: DbFile = { ...next }
    if (d.views === undefined) delete out.views
    else out.views = d.views
    return out
  }
}
