/** 填写人事后看、改自己交的那份问卷答案。纯逻辑,不碰存储;服务端用的是同步过去的拷贝。 */
import type { CellValue, DbColumn } from './schema'

/** 交的时候选项还叫旧名字:换成现在的。旧名字又被重新加成了选项,就照原样。
 *  口径和 formView.ts 并表时的 nowNamed 一样(那边没有导出),同目录的单测拿两边的结果对着比。 */
export function optionNow<T extends CellValue | undefined>(c: Pick<DbColumn, 'type' | 'options' | 'optionWas'>, v: T): T | CellValue {
  const { optionWas: was } = c
  if (!was || (c.type !== 'select' && c.type !== 'multiselect')) return v
  const one = (s: string): string => (c.options?.includes(s) || !Object.hasOwn(was, s) ? s : was[s])
  return Array.isArray(v) ? [...new Set(v.map(one))] : typeof v === 'string' ? one(v) : v
}
