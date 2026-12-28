/**
 * 引擎旧同步跳过的槽(#1105 的 SyncRunResult.unreadable)说成人话:槽名 → 标签、去重、形状不对当没有、只挑「我的资料」那几个。
 */
import { afterEach, describe, expect, it } from 'vitest'
import '../i18n.generated'
import { setLocaleGlobal, translate } from '../i18n'
import { isHumanSlot, unreadableSlotLabel, unreadableSlots, unreadableText } from './legacyUnreadable'

afterEach(() => setLocaleGlobal('zh'))

describe('unreadableSlots', () => {
  it('不是数组 = 没有;只留非空字符串,按出现顺序去重', () => {
    expect(unreadableSlots(null)).toEqual([])
    expect(unreadableSlots(undefined)).toEqual([])
    expect(unreadableSlots({})).toEqual([])
    expect(unreadableSlots({ unreadable: 'human/' })).toEqual([])
    expect(unreadableSlots({ unreadable: { 0: 'human/' } })).toEqual([])
    expect(unreadableSlots({ unreadable: ['agents/a/', 'human/', 3, '', null, 'agents/a/', 'USER.md', 'human/'] })).toEqual(['agents/a/', 'human/', 'USER.md'])
  })
})

describe('isHumanSlot', () => {
  it('USER.md 与 human/ 下的槽算「我的资料」,Agent 的不算', () => {
    expect(['USER.md', 'human/', 'human/Settings/', 'human/.legacy-mirror.json'].every(isHumanSlot)).toBe(true)
    expect(['agents/x/', 'agents/human/', 'USER.md.bak', 'humans/'].some(isHumanSlot)).toBe(false)
  })
})

describe('unreadableSlotLabel / unreadableText', () => {
  it('每种槽的标签;认不得的原样', () => {
    expect(unreadableSlotLabel('USER.md', translate)).toBe('我的资料')
    expect(unreadableSlotLabel('human/', translate)).toBe('我的资料')
    expect(unreadableSlotLabel('human/Settings/', translate)).toBe('我的资料里的设置')
    expect(unreadableSlotLabel('human/.legacy-mirror.json', translate)).toBe('旧日历的镜像')
    expect(unreadableSlotLabel('agents/x/', translate)).toBe('Agent「x」')
    expect(unreadableSlotLabel('agents/x', translate)).toBe('Agent「x」')
    expect(unreadableSlotLabel('agents/x/y/', translate)).toBe('agents/x/y/')
    expect(unreadableSlotLabel('elsewhere', translate)).toBe('elsewhere')
  })
  it('整句:USER.md 和 human/ 同一个标签只写一次;没有槽回 null', () => {
    expect(unreadableText([], translate)).toBeNull()
    expect(unreadableText(['USER.md', 'human/', 'agents/x/'], translate)).toBe(translate('sync.unreadable.skipped', { what: '我的资料、Agent「x」' }))
    expect(unreadableText(['USER.md', 'human/', 'agents/x/'], translate)).toBe('这几处的同步记录读不懂，这一次没有同步：我的资料、Agent「x」。文件本身没动。')
  })
  it('英文界面:没有汉字,分隔符是逗号', () => {
    setLocaleGlobal('en')
    const text = unreadableText(['human/', 'human/Settings/', 'agents/x/'], translate)!
    expect(text).toContain('My profile, Settings in My profile, Agent "x"')
    expect(text).not.toMatch(/[一-鿿]/)
  })
})
