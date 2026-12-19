// 插件模式的界面半:只收数据(来件的访问器不读、方法不调用),冻结;同一个包的几个名字共用卡片前缀。
import { describe, it, expect } from 'vitest'
import { chatModeRender, parseChatModeRender, registerChatModeRender } from './chatModes'

describe('registerChatModeRender', () => {
  it('界面插件 id A + 引擎插件 id B:模式 plugin:B/m 上的卡 plugin:A:x 留着', () => {
    const off = registerChatModeRender(['ui-a', 'eng-b'], { id: 'm', surround: { rail: { cards: ['plugin:ui-a:x', 'plugin:other:y', 'summary'] } }, empty: { card: 'plugin:ui-a:x' } })
    const r = chatModeRender('plugin:eng-b/m')
    expect(r?.surround?.rail?.cards).toEqual(['plugin:ui-a:x', 'summary'])
    expect(r?.empty).toEqual({ card: 'plugin:ui-a:x' })
    expect(chatModeRender('plugin:ui-a/m')?.surround?.rail?.cards).toEqual(['plugin:ui-a:x', 'summary'])
    off()
    expect(chatModeRender('plugin:eng-b/m')).toBeUndefined()
  })
  it('访问器不读、方法不调用;结果冻结,之后改来件不影响;terms 必须是函数本身', () => {
    let touched = 0
    const terms = async () => []
    const def: any = { id: 'm', process: 'folded', terms, prose: ['steps'] }
    Object.defineProperty(def, 'icon', { enumerable: true, get: () => { touched++; return 'book' } })
    def.prose.filter = () => { touched++; return [] }
    const [item] = parseChatModeRender(['p'], def)
    expect(touched).toBe(0)
    expect(item.icon).toBeUndefined()
    expect(item.prose).toEqual(['steps'])
    expect(item.terms).toBe(terms)
    expect(Object.isFrozen(item)).toBe(true)
    def.process = 'inline'
    expect(item.process).toBe('folded')
    const getterTerms: any = { id: 'm' }
    Object.defineProperty(getterTerms, 'terms', { get: () => { touched++; return terms } })
    expect(parseChatModeRender(['p'], getterTerms)[0].terms).toBeUndefined()
    expect(touched).toBe(0)
  })
})
