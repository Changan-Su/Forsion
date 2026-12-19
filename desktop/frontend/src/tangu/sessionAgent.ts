import { DEFAULT_AGENT_SLUG, type AgentConfig } from '../types'

type SessionAgentCfg = Pick<AgentConfig, 'agentSlug' | 'pluginOwner'> | null | undefined

/** 这场会话由哪个 Agent 跑(界面口径,气泡盖章 / 伴随形象 / 引擎判断共用)。必须和引擎一致:
 *  - 显式选了 → 它;
 *  - 插件任务会话(pluginOwner)没指定 → 插件每轮把 agentSlug 写成 null,引擎按内置默认 xyra 跑、回答也记在 xyra 名下
 *    (tangu-agent services/agentActivation.ts),这里不能按用户改过的缺省 Agent 报,否则进行中的气泡和历史气泡是两个人;
 *  - 其余(普通会话 / 草稿 / 配置还没读到)→ 用户缺省 Agent(发送时 tanguSlice 会把它钉进会话)。 */
export function sessionAgentSlug(cfg: SessionAgentCfg, defaultAgentSlug: string): string {
  if (cfg?.agentSlug) return cfg.agentSlug
  return cfg?.pluginOwner ? DEFAULT_AGENT_SLUG : defaultAgentSlug
}

/** 发送 / 通话前要不要把用户缺省 Agent 钉进会话:没选过的普通会话才钉;插件任务会话归插件管,不钉(钉了这一轮就真换成缺省 Agent 来答)。 */
export function pinsDefaultAgent(cfg: SessionAgentCfg): boolean {
  return !cfg?.agentSlug && !cfg?.pluginOwner
}
