// 多维表拖拽重排的纯逻辑(几何/DOM 全在 DatabaseEmbed 里,这里只管数组怎么动)。
// 单独成文件是为了能不开浏览器就把「拖到自己身上」「拖到末尾」这些边角钉死。
// moveRow 只要求元素有 id,**行与列共用同一份**(列就是 db.columns 这个数组的顺序)。

// 数组怎么动在共用的那份里(tangu-agent/src/contracts/db/columnOps.ts),引擎的改表工具用同一份。
import type { HasId } from '@amadeus-shared/db/columnOps'
export { moveColumn, moveRow, type HasId } from '@amadeus-shared/db/columnOps'

/** 鼠标落在行的上半还是下半 → 插到它之前还是之后。 */
export const dropAfter = (clientY: number, rect: { top: number; height: number }): boolean =>
  clientY > rect.top + rect.height / 2

/** 鼠标落在列的左半还是右半 → 插到它之前还是之后(列拖拽用;与 dropAfter 同款,换成横轴)。 */
export const dropAfterX = (clientX: number, rect: { left: number; width: number }): boolean =>
  clientX > rect.left + rect.width / 2

/**
 * 两个数组的 id 序列是否逐字相同。
 * ⚠️ 不能只比引用:`moveRow` 只在「拖到自己身上 / id 不存在」时返回原引用;把一项摘出来又插回**原位**
 * (例:把 a 拖到紧邻的 b 之前)返回的是**内容相同的新数组**。调用方拿它判「这一手其实没动」——
 * 判不出来就会白排一个 pendingOp,而 pendingOps 会在 CAS 冲突后重放到别人刚写的新数据上,
 * 一次视觉空操作到那时就成了真改动(Codex 评审抓的)。
 */
export const sameOrder = (a: HasId[], b: HasId[]): boolean =>
  a.length === b.length && a.every((x, i) => x.id === b[i].id)
