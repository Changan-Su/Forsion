// 插件模式的界面半:只收数据(来件的访问器不读、方法不调用),冻结;同一个包的几个名字共用卡片前缀。
import { describe, it, expect } from 'vitest'
import { chatModeRender, parseChatModeRender, registerChatModeRender } from './chatModes'

describe('registerChatModeRender', () => {
  it('composer.make:按写的顺序,只收图片和视频,不重复;不认识的当没写', () => {
    const make = (v: unknown) => parseChatModeRender('studio', { id: 'm', composer: { make: v } })[0].composer
    expect(make(['picture', 'video'])).toEqual({ make: ['picture', 'video'] })
    expect(make(['video', 'video', 'sound', 'picture'])).toEqual({ make: ['video', 'picture'] })
    for (const v of ['picture', [], ['sound'], true]) expect(make(v)).toEqual({})
  })
  it('composer.ticket、surround.side:只收认得的写法,视图拼成本插件自己的', () => {
    const one = (def: object, owner?: string) => parseChatModeRender(['studio', 'eng'], { id: 'm', ...def }, owner)[0]
    expect(one({ composer: { ticket: 'above' }, surround: { side: { view: 'bench' } } }, 'market-1234')).toMatchObject({ composer: { ticket: 'above' }, surround: { side: { view: 'plugin:market-1234:bench' } } })
    expect(one({ surround: { side: { view: 'bench' } } }).surround).toEqual({ side: { view: 'plugin:studio:bench' } })
    expect(one({ composer: { ticket: 'view' } }).composer).toEqual({ ticket: 'view' })
    const desk = (d: unknown) => one({ surround: { desk: d, side: { view: 'bench' } } }, 'market-1234').surround
    expect(desk({ canvas: true, storyboard: 'bench', other: 1 })).toEqual({ desk: { canvas: true, storyboard: 'plugin:market-1234:bench' } }) // 有 desk 就不看 side
    expect(desk({ canvas: true })).toEqual({ desk: { canvas: true } })
    expect(desk({ canvas: true, storyboard: 'plugin:other:bench' })).toEqual({ desk: { canvas: true } })
    for (const d of [{}, { canvas: 'yes' }, { storyboard: '../x' }, true]) expect(desk(d)).toEqual({ side: { view: 'plugin:market-1234:bench' } })
    for (const ticket of ['below', true, 1]) expect(one({ composer: { ticket } }).composer).toEqual({})
    for (const side of ['bench', {}, { view: 1 }, { view: '' }, { view: 'plugin:other:bench' }, { view: '../x' }]) expect(one({ surround: { side } }).surround).toEqual({})
  })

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
  it('商店身份 market-… 下(owners 里没有包 id),声明写包名 plugin:forsion-study:progress 改写成生效 id,和 registerCard 登记的对上', () => {
    const owners = ['market-1234', 'market-1234', 'study']
    const def = { id: 'study', surround: { head: { kind: 'subject', card: 'plugin:forsion-study:subject' }, rail: { cards: ['plugin:forsion-study:progress', 'summary', 'plugin:other:x'] } }, empty: { card: 'plugin:study:start' } }
    const off = registerChatModeRender(owners, def, 'market-1234')
    const r = chatModeRender('plugin:study/study')
    expect(r?.surround?.head).toEqual({ kind: 'subject', card: 'plugin:market-1234:subject' })
    // 别的前缀也改写成本插件:声明只能指向自己登记的卡
    expect(r?.surround?.rail?.cards).toEqual(['plugin:market-1234:progress', 'summary', 'plugin:market-1234:x'])
    expect(r?.empty).toEqual({ card: 'plugin:market-1234:start' })
    off()
    expect(parseChatModeRender(owners, def)[0].surround?.rail?.cards).toEqual(['summary'])
  })
})
