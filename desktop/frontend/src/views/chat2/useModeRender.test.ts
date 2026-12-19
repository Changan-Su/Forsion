import { describe, expect, it } from 'vitest'
import { modeRenderOf, railPluginCards } from './useModeRender'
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

  it('head / empty 点名的卡不进小结栏(哪个会话都不进)', () => {
    for (const mode of ['task', 'direct', 'plugin:study/learn']) {
      const keys = railPluginCards(list, mode, [study]).map((e) => e.key)
      expect(keys).not.toContain('plugin:study:subject')
      expect(keys).not.toContain('plugin:study:today')
    }
  })
  it('rail 点名的卡只在该模式会话里出;没被点名的照旧哪里都出', () => {
    expect(railPluginCards(list, 'plugin:study/learn', [study]).map((e) => e.key)).toEqual(['plugin:study:review', 'plugin:other:x'])
    expect(railPluginCards(list, 'task', [study]).map((e) => e.key)).toEqual(['plugin:other:x'])
  })
  it('没有任何模式声明:原样', () => {
    expect(railPluginCards(list, 'task', [])).toEqual(list)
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
