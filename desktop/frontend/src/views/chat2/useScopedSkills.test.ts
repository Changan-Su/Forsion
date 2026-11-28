/** 输入框 `/` 的项目技能清单(11-28):按「目标 + 会话 / 项目」认,晚到的、别的项目的那份不拿来用,拉不到回全局清单。 */
import { describe, expect, it } from 'vitest'
import type { SkillInfo } from '../../types'
import { skillsListPath } from '../../services/backendService'
import { pickScopedSkills, scopedSkillsKey } from './useScopedSkills'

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
