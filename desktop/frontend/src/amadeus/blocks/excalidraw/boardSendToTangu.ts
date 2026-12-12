/** 白板右键「发给 Tangu」(Xuan 的 onSendToAgent,菜单项与文案都在 Xuan 的 agentMenu.tsx)→ 侧栏对话的引用。
 *
 *  与笔记的「问 Tangu」同一条路(askTangu.ts / UnifiedPage):`readTangu()?.askInChat` 把引用挂到侧栏对话输入框上方,
 *  不发送、不动草稿;宿主没给 askInChat(纯 Amadeus 壳、台架、分享页)就不传 prop,Xuan 也就不出这一项。
 *  白板一般占着主区,所以走侧栏而不是 quoteInMainChat(那条会在主区开聊天、把白板盖住)。
 *
 *  引用形状(纯函数 boardSelectionQuote,无中英文案,模型与用户读同一份):
 *    [[<库相对路径>]]                        ← 首行锚点,聊天里点开即打开白板(ChatWikiLink 的白板分支);也是 board_read 的 path
 *    region {"x":…,"y":…,"width":…,"height":…} ← 选区外框,形状同 board_read 的 region 参数(宽高至少 1,那边拒 0)
 *    - <type> <id>: <可见文字>               ← 前 BOARD_QUOTE_ITEMS 个元素各一行(标签 / 文字 / frame 名,单行、截断);没字只写 type id
 *    ids ["…","…"]                          ← 其余元素只给 id(形状同 board_read 的 ids),整段不超上限、不截断半个 id
 *  模型据此 `board_read({ path, ids: [...] })` 读全文。 */
import { readTangu } from '../../plugins/tanguSeam'

/** 与 @forsion/xuan/canvas 的 BoardSelectionRef 同形(Xuan 0.2.0 起)。Genesis 钉的 npm 0.1.0 类型里还没有,先在这里镜像。 */
export interface BoardSelectionRef {
  elements: { id: string; type: string; text?: string }[]
  bounds: { x: number; y: number; width: number; height: number }
}

/** 同 askTangu.ts 的 ASK_QUOTE_MAX / quoteInMainChat 的上限(不从那边 import:会把编辑器的 outline 拖进白板这条路)。 */
const QUOTE_MAX = 20_000
/** 引用里最多列这么多个元素,其余只给个数(region 兜底)。 */
export const BOARD_QUOTE_ITEMS = 60
/** 每个元素的文字截到这么长(单行)。 */
const TEXT_MAX = 80

const oneLine = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX - 1)}…` : t
}

export function boardSelectionQuote(boardPath: string, ref: BoardSelectionRef): string {
  if (!boardPath || !ref.elements.length) return ''
  const { x, y, width, height } = ref.bounds
  const lines = [`[[${boardPath}]]`, `region ${JSON.stringify({ x, y, width: Math.max(1, width), height: Math.max(1, height) })}`]
  for (const el of ref.elements.slice(0, BOARD_QUOTE_ITEMS)) {
    const text = el.text ? oneLine(el.text) : ''
    lines.push(`- ${el.type} ${el.id}${text ? `: ${text}` : ''}`)
  }
  let out = lines.join('\n').slice(0, QUOTE_MAX)
  const rest: string[] = []
  let room = QUOTE_MAX - out.length - '\nids []'.length
  for (const el of ref.elements.slice(BOARD_QUOTE_ITEMS)) {
    const cost = JSON.stringify(el.id).length + (rest.length ? 1 : 0)
    if (cost > room) break
    rest.push(el.id)
    room -= cost
  }
  if (rest.length) out += `\nids ${JSON.stringify(rest)}`
  return out
}

/** 交给 Xuan 画布的 prop(JSX 展开)。只读 / 预览 / 没路径 / 宿主不给 askInChat → 空对象 = 不出菜单项。
 *  旧 Xuan(0.1.0)不认 onSendToAgent,原样忽略。 */
export function sendToTanguProps(boardPath: string, readOnly: boolean): { onSendToAgent?: (ref: BoardSelectionRef) => void } {
  if (readOnly || !boardPath || !readTangu()?.askInChat) return {}
  return {
    onSendToAgent: (ref) => {
      const quote = boardSelectionQuote(boardPath, ref)
      if (quote) readTangu()?.askInChat?.(quote)
    },
  }
}
