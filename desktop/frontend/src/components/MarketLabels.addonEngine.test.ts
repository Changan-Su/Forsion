/** 安装卡上「带引擎代码」那一行读的商店事实:touches.engine(服务端从要放出去的那份包读);别的形状一律当没说。 */
import { describe, expect, it } from 'vitest'
import { addonEngineOf } from './MarketLabels'

describe('addonEngineOf', () => {
  it('reads tools / skills from touches.engine', () => {
    expect(addonEngineOf({ touches: { code: true, engine: { tools: true, skills: false } } })).toEqual({ tools: true, skills: false })
    expect(addonEngineOf({ touches: { code: false, engine: { tools: false, skills: true } } })).toEqual({ tools: false, skills: true })
  })
  it('nothing said, nothing brought, or a bad shape = no line', () => {
    for (const card of [null, undefined, {}, { touches: null }, { touches: { code: true } }, { touches: { code: true, engine: { tools: false, skills: false } } },
      { touches: { engine: 'yes' } }, { touches: { engine: { tools: 'true', skills: 1 } } }, { touches: { engine: { tools: true, skills: 'x' } } }, { touches: { engine: { tools: true } } }]) expect(addonEngineOf(card)).toBeNull()
  })
})
