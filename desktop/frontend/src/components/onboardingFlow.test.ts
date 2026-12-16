import { describe, expect, it, vi } from 'vitest'
import { FULL_GUIDE_BEFORE, STEP_SINCE, needsFullGuide, stepOrder, updateOrder, type Step } from './onboardingFlow'

import type { MarketCard } from '../types'
import { initialGoals, recommendable, suggestions } from './onboarding/recommendations'
import { recordAppearance } from './onboarding/appearanceUpgrade'

// Vitest omits the theme.css URLs required by the production registry.
vi.mock('../theme/registry', () => ({
  hasLanguage: (id: string) => ['genesis-2', 'soft'].includes(id),
  hasSkin: (id: string) => ['teal', 'cream', 'coral'].includes(id),
}))

describe('stepOrder', () => {
  it('桌面四屏:开始 → 外观 → 关于你 → 团队', () => {
    expect(stepOrder({ host: true })).toEqual(['start', 'theme', 'you', 'team'])
  })
  it('网页 / 手机只有外观', () => {
    expect(stepOrder({ host: false })).toEqual(['theme'])
  })
})

describe('needsFullGuide', () => {
  it('没有记录、或上次看引导早于 2.13.8 → 完整走一遍', () => {
    expect(needsFullGuide(null)).toBe(true)
    expect(needsFullGuide('2.13.7')).toBe(true)
    expect(needsFullGuide('2.12.0')).toBe(true)
  })
  it('2.13.8 及以后 → 只看新增的', () => {
    expect(needsFullGuide('2.13.8')).toBe(false)
    expect(needsFullGuide('2.13.8-beta.3')).toBe(true) // 预发版排在正式版之前
    expect(needsFullGuide('2.14.0')).toBe(false)
  })
})

describe('updateOrder', () => {
  const full = stepOrder({ host: true })
  it('关于你 / 团队和新引导同一版出现:2.13.8 及以后看过引导的人升级只看更新内容(不再看一遍)', () => {
    expect(updateOrder(full, '2.13.8')).toEqual(['welcome'])
    expect(updateOrder(full, '2.14.0')).toEqual(['welcome'])
  })
  it('以后新加的屏:记了版本才在短引导里出现,本机没有这一屏的内容就不列', () => {
    const later = (seen: string, available?: (s: Step) => boolean) => {
      const since = { ...STEP_SINCE }
      try { STEP_SINCE.team = '2.14.0'; return updateOrder(full, seen, available) } finally { Object.assign(STEP_SINCE, since) }
    }
    expect(later('2.13.9')).toEqual(['welcome', 'team'])
    expect(later('2.13.9', (s) => s !== 'team')).toEqual(['welcome'])
    expect(later('2.14.0')).toEqual(['welcome'])
  })
  it('开始和外观不进短引导', () => {
    expect(updateOrder(full, '2.0.0')).not.toContain('start')
    expect(updateOrder(full, '2.0.0')).not.toContain('theme')
  })
  it('STEP_SINCE 里引导自带的屏和完整引导的分界是同一个版本', () => {
    expect(STEP_SINCE.you).toBe(FULL_GUIDE_BEFORE)
    expect(STEP_SINCE.team).toBe(FULL_GUIDE_BEFORE)
  })
})

describe('desktop onboarding', () => {
  it('keeps account, appearance, profile and team, including without the market', () => {
    const desktop = { host: true, desktop: true }
    expect(stepOrder(desktop)).toEqual(['intro', 'start', 'theme', 'you', 'team'])
    expect(stepOrder({ ...desktop, market: true })).toEqual(['intro', 'start', 'theme', 'you', 'plugins', 'team'])
    expect(stepOrder({ ...desktop, host: false, market: true })).toEqual(['theme'])
  })

  it('does not overwrite the original appearance or retry after a restore', () => {
    const old = { lang: 'soft', skin: 'teal', bg: 'cream' }
    let snapshot: string | null = null
    const storage = { getItem: () => snapshot, setItem: (_key: string, value: string) => { snapshot = value } }
    expect(recordAppearance(old, true, storage)).toBe(true)
    expect(recordAppearance({ ...old, skin: 'coral' }, true, storage)).toBe(false)
    expect(JSON.parse(snapshot!)).toEqual(old)
    snapshot = null
    expect(recordAppearance({ ...old, lang: 'unknown' }, true, storage)).toBe(false)
    expect(snapshot).toBeNull()
    expect(recordAppearance(old, false, storage)).toBe(true)
    expect(snapshot).toBe('null')
    expect(recordAppearance(old, true, storage)).toBe(false)
    expect(recordAppearance(old, true, { getItem() { throw Error() } } as unknown as Storage)).toBe(false)
    expect(recordAppearance(old, true, { getItem: () => null, setItem() {} } as unknown as Storage)).toBe(false)
  })

  it('ranks new listings by the latest purpose, without duplicating items or exposing incompatible packages', () => {
    const card = (name: string) => ({ name, id: name, installSlug: name, type: 'amadeus-plugin', latestVersion: '1.0.0', downloads: 5 } as MarketCard)
    const list = ['Diary', 'Flashcards', 'Meeting', 'Writing', 'Paper'].map(card)
    expect(initialGoals(['study', 'research', 'code'])).toEqual(['study', 'work'])
    expect(suggestions(list, ['study', 'work'])[0].name).toBe('Meeting')
    expect(suggestions(list, ['work', 'study'])[0].name).toBe('Paper')
    expect(suggestions([list[0]], ['life', 'study'])).toEqual([list[0]])
    expect(recommendable(list[0], '2.15.0', 'macos')).toBe(true)
    for (const opt of [{ minAppVersion: '4.0.0' }, { platforms: ['android'] }, { tags: ['entitlement:pro'] }, { type: 'skill' }]) {
      expect(recommendable({ ...list[0], ...opt } as MarketCard, '2.15.0', 'macos')).toBe(false)
    }
  })
})
