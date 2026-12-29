/** 改问卷设置的纯函数:填空、出现条件。问卷编辑页(formEditorLogic.ts)和引擎的改表工具共用。
 *  都是 `(表) => 表`,在存盘队列里重放也成立;没变化时原样返回同一个引用。 */
import { formColumns, pruneWhen, whenOf } from './formView.js'
import { viewsOf, type DbFile, type DbFormFill, type DbFormWhen, type DbView } from './types.js'

export const mapView = (d: DbFile, viewId: string, fn: (v: DbView) => DbView): DbFile => ({ ...d, views: viewsOf(d).map((v) => (v.id === viewId ? fn(v) : v)) })

// 关掉最后一个填空以后 fills 写成 {},不去掉键:问卷发布着时,键不在会被当成丢了,用服务端留的那份补回来。
/** fill = undefined 是关掉。只动问卷里这一条,旁边那一列和里面的字留着。 */
const putFill = (d: DbFile, viewId: string, colId: string, option: string, change: (f: DbFormFill) => DbFormFill | undefined): DbFile => {
  const now = viewsOf(d).find((v) => v.id === viewId)?.form?.fills?.[colId]
  if (!now || !Object.hasOwn(now, option)) return d
  return mapView(d, viewId, (v) => {
    const { [option]: was, ...rest } = now, fill = change(was), mine = fill ? { ...now, [option]: fill } : rest
    const { [colId]: _mine, ...others } = v.form!.fills!
    return { ...v, form: { ...v.form, fills: Object.keys(mine).length ? { ...v.form!.fills, [colId]: mine } : others } }
  })
}
export const closeFill = (d: DbFile, viewId: string, colId: string, option: string): DbFile => putFill(d, viewId, colId, option, () => undefined)
export const requireFill = (d: DbFile, viewId: string, colId: string, option: string, on: boolean): DbFile =>
  putFill(d, viewId, colId, option, (f) => ({ col: f.col, ...(on ? {} : { optional: true }) }))

/** 设条件。null 或一项都没选 = 去掉,这题变成一直显示。 */
export function setWhen(d: DbFile, viewId: string, colId: string, when: DbFormWhen | null): DbFile {
  return mapView(d, viewId, (v) => {
    const { [colId]: _was, ...rest } = v.form?.when ?? {}
    return { ...v, form: { ...v.form, when: when?.in.length ? { ...rest, [colId]: when } : rest } }
  })
}
/** 一次改动弄坏了条件(看的题移走、排到后面、换了题型):只去掉这次弄坏的那几条,撤销时一起回来。
 *  lost = 因此变成一直显示、还在问卷里的题。改动之前就不成立的条件留着:多半是在表格里换过列类型,换回来还能用。 */
export function settleWhen(before: DbFile, after: DbFile, viewId: string): { db: DbFile; lost: string[] } {
  const a = viewsOf(before).find((v) => v.id === viewId), b = viewsOf(after).find((v) => v.id === viewId)
  const broken = !a || !b ? [] : Object.keys(a.form?.when ?? {}).filter((id) => whenOf(formColumns(before), a, id) && !whenOf(formColumns(after), b, id))
  if (!b || !broken.length) return { db: after, lost: [] }
  return { db: mapView(after, viewId, (v) => pruneWhen(formColumns(after), v, broken).view), lost: broken.filter((id) => b.form?.fields?.includes(id)) }
}
