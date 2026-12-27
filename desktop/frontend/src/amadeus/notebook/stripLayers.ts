/** 上下滚动时挂着哪几块画布。只记账,不碰 React。
 *
 *  不变量:
 *  - 有且只有一块在管事(`front`),只有它收输入;换手途中多一块看不见的(`coming`),它报「画好了」那一刻两边一起换。
 *  - 写过东西的画布换下来以后先睡着(`asleep`),只为留住那一页的撤销历史;没写过的直接卸掉。
 *  - 任何时刻不超过三块:一块画布就是一份引擎和两张整屏画布,平板的内存放不下更多。 */
import type { BookView } from '@forsion/xuan/canvas'

export interface StripLayer {
  id: number
  file: string
  /** 从哪个画面开始;null = 按页摆好。叫醒睡着的画布时换一个新的。 */
  view: BookView | null
  state: 'front' | 'coming' | 'asleep'
  /** 是叫醒的,不是新挂的:不要它了就回去接着睡。 */
  woken?: boolean
  /** 上一次管事是第几次换手,越大越近。 */
  used: number
}

const MOST = 3

export const frontOf = (layers: readonly StripLayer[]): StripLayer | undefined => layers.find((l) => l.state === 'front')
export const comingOf = (layers: readonly StripLayer[]): StripLayer | undefined => layers.find((l) => l.state === 'coming')

function trim(layers: StripLayer[]): StripLayer[] {
  const oldest = layers.filter((l) => l.state === 'asleep').sort((a, b) => a.used - b.used)
  const extra = new Set(oldest.slice(0, Math.max(0, layers.length - MOST)))
  return layers.filter((l) => !extra.has(l))
}

/** 去 `file` 这一页。后来的一次顶掉还没换上来的,除非要的还是它;去的就是管事的那一页 = 在路上的不要了。 */
export function bringPage(layers: readonly StripLayer[], file: string, view: BookView | null, id: number): StripLayer[] {
  if (comingOf(layers)?.file === file) return layers as StripLayer[]
  const rest = layers.flatMap((l): StripLayer[] => (l.state !== 'coming' ? [l] : l.woken ? [{ ...l, state: 'asleep' }] : []))
  const front = frontOf(rest)
  if (!front) return [...rest.filter((l) => l.file !== file), { id, file, view, state: 'front', used: 0 }]
  if (front.file === file) return rest
  if (rest.some((l) => l.file === file)) return rest.map((l) => (l.file === file ? { ...l, state: 'coming', woken: true, view } : l))
  return trim([...rest, { id, file, view, state: 'coming', used: 0 }])
}

/** `id` 这块画好了。`keeps` = 换下来的那块要不要留着睡。不是在路上的那块报的不理:它已经被顶掉了。 */
export function settlePage(layers: readonly StripLayer[], id: number, keeps: (old: StripLayer) => boolean): StripLayer[] {
  if (comingOf(layers)?.id !== id) return layers as StripLayer[]
  const now = Math.max(0, ...layers.map((l) => l.used)) + 1
  return trim(layers.flatMap((l): StripLayer[] => {
    if (l.id === id) return [{ ...l, state: 'front', woken: undefined }]
    if (l.state !== 'front') return [l]
    return keeps(l) ? [{ ...l, state: 'asleep', used: now }] : []
  }))
}

/** 有的页不在目录里了。管事的那块留着,等 `at` 指到别的页上再换。 */
export function dropPages(layers: readonly StripLayer[], pages: readonly string[]): StripLayer[] {
  return layers.every((l) => l.state === 'front' || pages.includes(l.file)) ? layers as StripLayer[] : layers.filter((l) => l.state === 'front' || pages.includes(l.file))
}
