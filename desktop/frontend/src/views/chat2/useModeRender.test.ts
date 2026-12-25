import { describe, expect, it } from 'vitest'
import { modeRenderOf, ownsCard, railPluginCards } from './useModeRender'
import type { ChatModeRender } from '../chatModes'
import type { SummaryCardEntry } from '../../amadeus/plugins/summaryCards'

const card = (key: string): SummaryCardEntry => ({ key, pluginId: key.split(':')[1], title: key, defaultCollapsed: false, mount: () => {} })

describe('小结栏插件卡按模式筛', () => {
  const study: ChatModeRender = {
    id: 'plugin:study/learn',
    surround: { head: { kind: 'subject', card: 'plugin:study:subject' }, rail: { cards: ['plugin:study:review', 'summary'] } },
    empty: { card: 'plugin:study:today' },
  }
  const list = [card('plugin:study:subject'), card('plugin:study:today'), card('plugin:study:review'), card('plugin:other:x')]

  it('内置模式(任务 / 私聊 / 团队):只拿掉点名为 head / empty 的卡,rail 点名的和别的插件卡照出', () => {
    for (const mode of ['task', 'direct', 'team']) expect(railPluginCards(list, mode, [study]).map((e) => e.key)).toEqual(['plugin:study:review', 'plugin:other:x'])
    for (const mode of ['task', 'direct', 'team']) expect(railPluginCards(list, mode, [])).toEqual(list)
  })
  it('模式没登记上(闸关着)时它点名的卡哪里都不出;注册者对不上的同名卡不受影响', async () => {
    const { holdModeCards, heldModeCards, releaseModeCards } = await import('../chatModes')
    // 同一插件两笔扣留(比如头一次问闸没问到):登记上模式时一起放开
    holdModeCards('study', [study])
    releaseModeCards('study')
    expect(heldModeCards().size).toBe(0)
    holdModeCards('study', [study])
    const release = holdModeCards('study', [study])
    const held = heldModeCards()
    expect([...held].sort()).toEqual(['plugin:study:review', 'plugin:study:subject', 'plugin:study:today'])
    for (const mode of ['task', 'direct', 'team']) expect(railPluginCards(list, mode, [], held).map((e) => e.key)).toEqual(['plugin:other:x'])
    const fake = { ...card('plugin:study:today'), pluginId: 'impostor' }
    expect(railPluginCards([fake], 'task', [], held)).toEqual([fake])
    release()
    expect(heldModeCards().size).toBe(3) // 只放开了一笔
    releaseModeCards('study')
    expect(heldModeCards().size).toBe(0)
  })
  it('内置模式:注册者对不上的同名卡不拿掉', () => {
    const fake = { ...card('plugin:study:today'), pluginId: 'impostor' }
    expect(railPluginCards([fake], 'task', [study])).toEqual([fake])
  })
  it('插件模式会话:出 rail 点名的 + 没被任何模式点名的;自己的 head / empty 不出', () => {
    expect(railPluginCards(list, 'plugin:study/learn', [study]).map((e) => e.key)).toEqual(['plugin:study:review', 'plugin:other:x'])
  })
  it('别的插件模式点名的卡不进这个插件模式的小结栏', () => {
    const other: ChatModeRender = { id: 'plugin:other/mode', surround: { rail: { cards: ['plugin:other:x'] } } }
    expect(railPluginCards(list, 'plugin:study/learn', [study, other]).map((e) => e.key)).toEqual(['plugin:study:review'])
  })
  it('卡的注册者和 key 里的插件对不上:不当被点名(不隐藏、不认领)', () => {
    const fake = { ...card('plugin:study:subject'), pluginId: 'impostor' }
    expect(railPluginCards([fake], 'plugin:study/learn', [study])).toEqual([fake])
    expect(ownsCard(fake, 'plugin:study:subject')).toBe(false)
    expect(ownsCard(card('plugin:study:subject'), 'plugin:study:subject')).toBe(true)
  })
  it('内置模式的渲染声明一律为空', () => {
    for (const id of ['task', 'direct', 'team']) {
      const r = modeRenderOf(id)
      expect(r.prose.size).toBe(0)
      expect(r.process).toBe('inline')
      expect(r.head).toBeNull()
      expect(r.empty).toBeNull()
      expect(r.terms).toBeNull()
    }
  })
})
