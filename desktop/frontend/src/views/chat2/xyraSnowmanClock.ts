// Xyra 堆雪人：像素画（xyraSnowmanArt.ts）的类型、帧推进和出场条件。都是纯函数；画布与定时器在 XyraSnowman.tsx。
import { XyraFan } from './xyraSnowmanArt'

/** 每格一个色号；PAL 里为 null 的色号是透明。 */
interface Art {
  W: number
  H: number
  /** 一轮的帧数。 */
  TL: number
  /** 减少动态效果时停在这一帧：雪人已堆好。 */
  STILL: number
  PAL: Record<string, string | null>
  render(frame: number, opt: { ledge?: number; sf?: number; still?: boolean }): string[]
}

export const ART: Art = XyraFan
export const FRAME_MS = 80
export const XYRA_SLUG = 'xyra'

/** frame = 剧情帧，snow = 飘雪帧。分开计数：有草稿时剧情往回绕，雪不能跟着跳。 */
export interface Clock { frame: number; snow: number }

/** 输入框有字时，在「堆完站在旁边」那一段里循环，不散场重来；清空后接着往下走。
 *  HOLD_END 与往回 HOLD_SPAN 帧的画面除飘雪外能接上。 */
export const HOLD_END = 330
export const HOLD_SPAN = 100
export function nextClock(c: Clock, hasDraft: boolean): Clock {
  let frame = c.frame + 1
  if (hasDraft && frame >= HOLD_END && frame < HOLD_END + 10) frame -= HOLD_SPAN
  return { frame: frame % ART.TL, snow: (c.snow + 1) % ART.TL }
}

const RGB = new Map(Object.entries(ART.PAL).flatMap(([k, hex]) => {
  if (!hex) return []
  const n = parseInt(hex.slice(1), 16)
  return [[k, [n >> 16, (n >> 8) & 255, n & 255]] as const]
}))

/** 把一帧写进 RGBA 缓冲（长度 W*H*4）。 */
export function paint(out: Uint8ClampedArray, c: Clock, still: boolean): void {
  const cells = ART.render(still ? ART.STILL : c.frame, { ledge: 1, sf: c.snow, still })
  for (let i = 0; i < cells.length; i++) {
    const rgb = RGB.get(cells[i])
    out[i * 4] = rgb ? rgb[0] : 0
    out[i * 4 + 1] = rgb ? rgb[1] : 0
    out[i * 4 + 2] = rgb ? rgb[2] : 0
    out[i * 4 + 3] = rgb ? 255 : 0
  }
}

/** 只陪 Xyra 自己的空白单聊。小窗、子会话面板、私聊、编码工作室、画布、群聊 / 团队、外部引擎，
 *  以及插件自带空会话卡的模式都不出场。 */
export function snowmanOn(o: {
  slug: string
  empty: boolean
  mini: boolean
  child: boolean
  dm: boolean
  studio: boolean
  canvas: boolean
  modeCard: boolean
  cfg: { teamSlug?: unknown; groupChat?: unknown; teamMember?: unknown; soloEngineId?: unknown; engineId?: unknown }
}): boolean {
  if (o.slug !== XYRA_SLUG || !o.empty) return false
  if (o.mini || o.child || o.dm || o.studio || o.canvas || o.modeCard) return false
  const c = o.cfg
  return !c.teamSlug && !c.groupChat && !c.teamMember && !c.soloEngineId && !c.engineId
}
