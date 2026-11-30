/** 输入框 `/` 的项目技能清单(11-28):按「目标 + 会话 / 项目」认,晚到的、别的项目的那份不拿来用,拉不到回全局清单。 */
import { describe, expect, it } from 'vitest'
import type { SkillInfo } from '../../types'
import { skillsListPath } from '../../services/backendService'
import { pickScopedSkills, pinWithScope, prunePinsForScope, scopedSkillsKey, skillPinScope } from './useScopedSkills'

const skill = (id: string) => ({ id, name: id, description: '' }) as SkillInfo
const HOME = { key: 'home' } as const
const UNIT = { key: 'unit:abc' } as const

describe('scopedSkillsKey', () => {
  it('没有目标或没有项目 = null(直接用全局清单)', () => {
    expect(scopedSkillsKey(null, { sessionId: 's1' })).toBeNull()
    expect(scopedSkillsKey(HOME, null)).toBeNull()
    expect(scopedSkillsKey(HOME, {})).toBeNull()
  })
  it('会话优先于项目路径;不同目标 / 会话 / 项目各是各的 key', () => {
    expect(scopedSkillsKey(HOME, { sessionId: 's1' })).toBe('home|s:s1')
    // 会话搬家后目录变了 → key 变了 → 重拉
    expect(scopedSkillsKey(HOME, { sessionId: 's1', projectPath: '/p' })).toBe('home|s:s1|p:/p')
    expect(scopedSkillsKey(HOME, { sessionId: 's1', projectPath: '/moved' })).not.toBe(scopedSkillsKey(HOME, { sessionId: 's1', projectPath: '/p' }))
    expect(scopedSkillsKey(HOME, { projectPath: '/p' })).toBe('home|p:/p')
    const keys = new Set([
      scopedSkillsKey(HOME, { sessionId: 's1' }), scopedSkillsKey(HOME, { sessionId: 's2' }),
      scopedSkillsKey(UNIT, { sessionId: 's1' }), scopedSkillsKey(HOME, { projectPath: '/p' }), scopedSkillsKey(HOME, { projectPath: '/q' }),
    ])
    expect(keys.size).toBe(5)
  })
})

describe('pickScopedSkills', () => {
  const global = [skill('local:a')]
  const projA = [skill('local:a'), skill('local:proj-a')]
  it('拿到的是当前 key 的 → 用它', () => {
    expect(pickScopedSkills({ key: 'home|s:s1', skills: projA }, 'home|s:s1', global)).toBe(projA)
  })
  it('换了会话 / 项目(key 不一样)→ 回全局清单,不把上一个项目的技能带过去', () => {
    expect(pickScopedSkills({ key: 'home|s:s1', skills: projA }, 'home|s:s2', global)).toBe(global)
    expect(pickScopedSkills({ key: 'home|s:s1', skills: projA }, null, global)).toBe(global)
  })
  it('还没拉到 → 全局清单(可能是 null)', () => {
    expect(pickScopedSkills(null, 'home|s:s1', global)).toBe(global)
    expect(pickScopedSkills(null, 'home|s:s1', null)).toBeNull()
  })
})

describe('skillsListPath', () => {
  it('参数照旧 + sessionId / projectPath(二选一,会话优先),都做 URL 编码', () => {
    expect(skillsListPath()).toBe('/agent/skills')
    expect(skillsListPath('xyra')).toBe('/agent/skills?agentSlug=xyra')
    expect(skillsListPath(undefined, { sessionId: 's 1' })).toBe('/agent/skills?sessionId=s+1')
    expect(skillsListPath(undefined, { projectPath: '/Users/me/My Project' })).toBe('/agent/skills?projectPath=%2FUsers%2Fme%2FMy+Project')
    expect(skillsListPath('xyra', { sessionId: 's1', projectPath: '/p' })).toBe('/agent/skills?agentSlug=xyra&sessionId=s1')
  })
})

describe('钉选芯片跟着项目走', () => {
  const globalSkill = skill('local:global-one')
  const projSkill = { ...skill('local:proj-a'), project: true } as SkillInfo
  const A = skillPinScope('/work/a'), B = skillPinScope('/work/b')

  it('项目技能钉选时记下项目;全局技能不记;没有项目时也不记', () => {
    expect(pinWithScope(projSkill, A).pinScope).toBe('/work/a')
    expect(pinWithScope(globalSkill, A).pinScope).toBeUndefined()
    expect(pinWithScope(projSkill, null).pinScope).toBeUndefined()
    expect(skillPinScope('')).toBeNull()
    expect(skillPinScope(undefined)).toBeNull()
  })

  it('切到别的项目 / 不选项目:旧项目的芯片清掉,全局技能的芯片留着', () => {
    const pins = [pinWithScope(globalSkill, A), pinWithScope(projSkill, A)]
    expect(prunePinsForScope(pins, B).map((p) => p.id)).toEqual(['local:global-one'])
    expect(prunePinsForScope(pins, null).map((p) => p.id)).toEqual(['local:global-one'])
  })

  it('还在同一个项目 / 作用域未知(会话没加载出来)→ 原样返回同一个数组,不写草稿', () => {
    const pins = [pinWithScope(globalSkill, A), pinWithScope(projSkill, A)]
    expect(prunePinsForScope(pins, A)).toBe(pins)
    expect(prunePinsForScope(pins, undefined)).toBe(pins)
    // 只看芯片自己记的项目,不看清单:清单没拉回 / 拉失败都不影响
    expect(prunePinsForScope([projSkill], B)).toEqual([projSkill]) // 老草稿里没记项目的,不动
  })
})
