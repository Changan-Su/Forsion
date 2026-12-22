import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ART, HOLD_END, HOLD_SPAN, nextClock, paint, snowmanOn, type Clock } from './xyraSnowmanClock'

describe('画面', () => {
  it('整轮 + 静止帧的摘要不变(有意改画面时更新这里)', () => {
    const h = createHash('sha256')
    for (let f = 0; f < ART.TL; f++) h.update(ART.render(f, { ledge: 1, sf: f, still: false }).join(''))
    h.update(ART.render(ART.STILL, { ledge: 1, sf: 0, still: true }).join(''))
    expect(h.digest('hex').slice(0, 16)).toBe('e8076a8ca87d60b0')
  })
  it('每个色号都在 PAL 里:漏一个就会画成透明的洞', () => {
    const seen = new Set<string>()
    for (let f = 0; f < ART.TL; f++) {
      const cells = ART.render(f, { ledge: 1, sf: f })
      expect(cells.length).toBe(ART.W * ART.H)
      for (const c of cells) seen.add(c)
    }
    expect([...seen].filter((c) => !(c in ART.PAL))).toEqual([])
  })
  it('写进缓冲:有色的格不透明,空格把上一帧擦掉', () => {
    const out = new Uint8ClampedArray(ART.W * ART.H * 4).fill(9)
    const clock: Clock = { frame: 200, snow: 7 }
    paint(out, clock, false)
    ART.render(200, { ledge: 1, sf: 7, still: false }).forEach((c, i) => {
      const hex = ART.PAL[c]
      const px = [...out.subarray(i * 4, i * 4 + 4)]
      if (!hex) { if (px.some(Boolean)) throw new Error(`格 ${i} 没擦掉`); return }
      const want = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)).concat(255)
      if (px.join() !== want.join()) throw new Error(`格 ${i} 颜色不对`)
    })
  })
})

describe('帧推进', () => {
  const run = (c: Clock, n: number, draft: boolean): Clock => { for (let i = 0; i < n; i++) c = nextClock(c, draft); return c }
  it('没有草稿:一轮回到开头', () => {
    expect(run({ frame: 0, snow: 0 }, ART.TL, false)).toEqual({ frame: 0, snow: 0 })
  })
  it('有草稿:一直停在堆完那一段,雪照常往前;清空后走到头', () => {
    let c: Clock = { frame: 0, snow: 0 }
    for (let i = 0; i < ART.TL * 3; i++) {
      c = nextClock(c, true)
      expect(c.frame).toBeLessThan(HOLD_END)
      if (i > HOLD_END) expect(c.frame).toBeGreaterThanOrEqual(HOLD_END - HOLD_SPAN)
    }
    expect(c.snow).toBe(0)
    expect(run(c, ART.TL - c.frame, false).frame).toBe(0)
  })
  it('散场途中才打字:这一轮走完再停', () => {
    expect(nextClock({ frame: HOLD_END + 20, snow: 0 }, true).frame).toBe(HOLD_END + 21)
  })
  it('往回绕的接缝:除飘雪外画面相同', () => {
    const at = (f: number): string => ART.render(f, { ledge: 1, sf: 0 }).join('')
    expect(at(HOLD_END)).toBe(at(HOLD_END - HOLD_SPAN))
  })
})

describe('出场条件', () => {
  const base = { slug: 'xyra', empty: true, mini: false, child: false, dm: false, studio: false, canvas: false, modeCard: false, cfg: {} }
  it('Xyra 的空白单聊才出场', () => {
    expect(snowmanOn(base)).toBe(true)
    expect(snowmanOn({ ...base, slug: 'other' })).toBe(false)
    expect(snowmanOn({ ...base, empty: false })).toBe(false)
  })
  it.each(['mini', 'child', 'dm', 'studio', 'canvas', 'modeCard'] as const)('%s 不出场', (k) => {
    expect(snowmanOn({ ...base, [k]: true })).toBe(false)
  })
  it.each(['teamSlug', 'groupChat', 'teamMember', 'soloEngineId', 'engineId'])('会话配置带 %s 不出场', (k) => {
    expect(snowmanOn({ ...base, cfg: { [k]: 'x' } })).toBe(false)
  })
})
