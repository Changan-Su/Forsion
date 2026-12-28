/**
 * 会话这一轮由哪个 Agent 跑(界面口径)要和引擎一致(2026-12-19):插件任务会话不带 agentSlug 时引擎用内置默认 xyra
 * (tangu-agent services/agentActivation.ts),界面不能按用户改过的缺省 Agent 盖章,也不能在发送时把缺省 Agent 钉进去。
 */
import { describe, expect, it } from 'vitest'
import { pinsDefaultAgent, sessionAgentSlug } from '../../../../tangu-agent/src/contracts/sessionAgent'

describe('sessionAgentSlug', () => {
  it('显式选了 → 它', () => {
    expect(sessionAgentSlug({ agentSlug: 'muse' }, 'xyra-personal')).toBe('muse')
    expect(sessionAgentSlug({ agentSlug: 'muse', pluginOwner: 'computer-use' }, 'xyra-personal')).toBe('muse')
  })
  it('插件任务没选(null / 缺键)→ 引擎内置默认 xyra,不是用户缺省', () => {
    expect(sessionAgentSlug({ pluginOwner: 'computer-use', agentSlug: null as never }, 'xyra-personal')).toBe('xyra')
    expect(sessionAgentSlug({ pluginOwner: 'computer-use' }, 'xyra-personal')).toBe('xyra')
  })
  it('普通会话 / 草稿 / 配置还没读到 → 用户缺省', () => {
    expect(sessionAgentSlug({}, 'xyra-personal')).toBe('xyra-personal')
    expect(sessionAgentSlug(undefined, 'xyra-personal')).toBe('xyra-personal')
  })
})

describe('pinsDefaultAgent', () => {
  it('普通会话没选 → 发送时钉缺省;选过 / 插件任务 → 不钉', () => {
    expect(pinsDefaultAgent({})).toBe(true)
    expect(pinsDefaultAgent({ agentSlug: 'muse' })).toBe(false)
    expect(pinsDefaultAgent({ pluginOwner: 'computer-use' })).toBe(false)
  })
})
