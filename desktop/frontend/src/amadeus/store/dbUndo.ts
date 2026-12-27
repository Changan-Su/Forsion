/** 多维表的撤销记录:每张表一叠,只在内存里,切库就清。
 *
 *  只有用户在界面上动的手才经这里;问卷答案并入、自动化、插件和别的设备的改动都不经过,所以按 ⌘Z 永远不会把它们退掉。
 *  撤销和重做都再走一次 `mutate`,和普通改动一样排队、存盘、冲突后重放;改回哪几处的规矩见 shared/amadeus/db/undo.ts。 */
import { applyUndo, diffDb, isUndoable, type UndoPatch, type UndoResult } from '@amadeus-shared/db/undo'
import type { DbFile } from '@amadeus-shared/db/schema'
import { useDbStore } from './dbStore'

export interface UndoCount { done: number; skipped: number }
/** 一次操作里的一处。不在表文件里的改动(笔记视图写的是笔记属性)自己给 run。 */
type Part = { ref: string; patch: UndoPatch } | { run: (dir: 'undo' | 'redo') => UndoCount }
export interface UndoEntry { /** 给提示条用的话,如「删除 2 行」。 */ label?: string; parts: Part[] }

const LIMIT = 100
const stacks = new Map<string, { undo: UndoEntry[]; redo: UndoEntry[] }>()
let open: { key: string; entry: UndoEntry } | null = null
let quiet = false

const keyOf = (ref: string): string => useDbStore.getState().entries[ref]?.identity ?? ref
const stackOf = (key: string): { undo: UndoEntry[]; redo: UndoEntry[] } => {
  if (!stacks.has(key)) stacks.set(key, { undo: [], redo: [] })
  return stacks.get(key)!
}
function push(ref: string, part: Part, label?: string): void {
  if (open) { open.entry.parts.push(part); open.entry.label ??= label; return }
  const s = stackOf(keyOf(ref))
  s.undo.push({ label, parts: [part] })
  if (s.undo.length > LIMIT) s.undo.shift()
  s.redo = []
}

/** 改表并记下来。on = 从哪张表的界面上动的手(撤销记在它名下);改关联时写的是另一张表,两个就不一样。 */
export function mutateWithUndo(ref: string, fn: (d: DbFile) => DbFile, opts: { on?: string; label?: string } = {}): void {
  let first: { before: DbFile; after: DbFile } | undefined
  // mutate 当场就跑一次 fn;之后冲突重放再跑的不看,撤销要改回去的是用户当时看到的那几处
  useDbStore.getState().mutate(ref, (d) => { const after = fn(d); first ??= { before: d, after }; return after })
  if (quiet || !first || first.before === first.after) return
  const patch = diffDb(first.before, first.after)
  // 记身份不记路径:文件挪走以后,原来的路径上可能是另一张表
  if (isUndoable(patch)) push(opts.on ?? ref, { ref: keyOf(ref), patch }, opts.label)
}
/** 照常写,但不进撤销记录。给不是「编辑」的改动用:交一份问卷、把老问卷的题目清单写死、连笔记一起改的属性名。只包同步的部分。 */
export function withoutUndo(act: () => void): void {
  const was = quiet
  quiet = true
  try { act() } finally { quiet = was }
}
/** 清掉这张表的记录。给退不了的改动用(改笔记属性名会改写整个文件夹的笔记):不清的话,紧接着的 ⌘Z 退掉的是它前面那一步。 */
export const forgetUndo = (ref: string): void => { stacks.delete(keyOf(ref)) }
/** 不落在表文件里的改动。run 返回真改回去几处、跳过几处。 */
export const recordUndo = (on: string, run: (dir: 'undo' | 'redo') => UndoCount, label?: string): void => push(on, { run }, label)

/** 一次操作里改了好几处(粘贴一片、批量改、删行连带摘关联):合成一步。只包同步的部分。 */
export function undoGroup(on: string, label: string | undefined, act: () => void): void {
  if (open) { act(); return }
  const group = (open = { key: keyOf(on), entry: { label, parts: [] as Part[] } })
  try { act() } finally {
    open = null
    if (group.entry.parts.length) {
      const s = stackOf(group.key)
      s.undo.push(group.entry)
      if (s.undo.length > LIMIT) s.undo.shift()
      s.redo = []
    }
  }
}

type Undone = UndoCount & { label?: string }
function run(s: { undo: UndoEntry[]; redo: UndoEntry[] }, entry: UndoEntry, dir: 'undo' | 'redo'): Undone {
  const sum = { done: 0, skipped: 0 }, back: Part[] = []
  try {
    for (const part of dir === 'undo' ? [...entry.parts].reverse() : entry.parts) {
      let n: UndoCount
      if ('run' in part) { n = part.run(dir); if (n.done) back.push(part) }
      else {
        let first: UndoResult | undefined
        useDbStore.getState().mutate(part.ref, (d) => { const r = applyUndo(d, part.patch, dir); first ??= r; return r.db })
        n = first ?? { done: 0, skipped: part.patch.length } // 表已经关掉或删了
        if (first?.done) back.push({ ref: part.ref, patch: first.applied })
      }
      sum.done += n.done; sum.skipped += n.skipped
    }
  } catch (e) {
    // 表正在改名,这会儿写不了:这一步放回去,已经退掉的几处再走一次会自己跳过
    s[dir].push(entry)
    throw e
  }
  // 反方向只留真改回去的几处:跳过的那些已经是别人的内容,重做不能去动
  if (back.length) s[dir === 'undo' ? 'redo' : 'undo'].push({ label: entry.label, parts: dir === 'undo' ? back.reverse() : back })
  return { ...sum, label: entry.label }
}
const step = (ref: string, dir: 'undo' | 'redo'): Undone | null => {
  const s = stacks.get(keyOf(ref)), entry = s?.[dir].pop()
  return s && entry ? run(s, entry, dir) : null
}
/** 撤销这张表上最近的一步;没有可撤的返回 null。 */
export const undoDb = (ref: string): Undone | null => step(ref, 'undo')
export const redoDb = (ref: string): Undone | null => step(ref, 'redo')
/** 刚记下的那一步,留给提示条上的「撤销」。 */
export const lastUndo = (ref: string): UndoEntry | undefined => stacks.get(keyOf(ref))?.undo.at(-1)
/** 只撤这一步(提示条上的「撤销」):它后面又改了别的,那些不动。已经撤过就不动。 */
export function undoEntry(ref: string, entry: UndoEntry): Undone | null {
  const s = stacks.get(keyOf(ref)), i = s ? s.undo.indexOf(entry) : -1
  if (!s || i < 0) return null
  s.undo.splice(i, 1)
  return run(s, entry, 'undo')
}

// 切库:同名的表是另一张
useDbStore.subscribe((s, p) => { if (s.gen !== p.gen) stacks.clear() })
