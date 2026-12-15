import { registerMessages, translationValues } from '../i18n'

registerMessages({
  'agent.builtin.arioso': {
    zh: '记得你的偏好，理解你的想法。从日常琐事到长远计划，陪你理清思绪，把想做的事一步步变成现实。',
    en: 'From everyday errands to long-term plans, I help you think things through and follow through on what matters to you.',
  },
  'agent.builtin.aria': {
    zh: '听懂那些尚未说清的感受，捕捉一闪而过的灵感。陪你聊天、写作、想象，找到自己的表达。',
    en: 'Bring a passing thought or a feeling you can’t quite name. We can talk it through, play with ideas and find words that sound like you.',
  },
  'agent.builtin.recita': {
    zh: '拆解复杂的问题，发现被忽略的前提。与你推敲观点、权衡得失，在不确定中找到值得采取的行动。',
    en: 'I test assumptions, weigh tradeoffs and help you decide what to do next when the evidence is incomplete.',
  },
  'agent.builtin.coding': {
    zh: '从需求到可运行的网页应用，支持实时预览与验证修复',
    en: 'Build and refine working web apps with a project brief, live preview, Forsion AI, and verified repairs',
  },
  'agent.builtin.muse': {
    zh: '在你忙碌时留意未完成的事，串联散落的线索，提前做好准备，在合适的时候带来新的发现。',
    en: 'I follow up on loose ends, connect clues across your work and quietly prepare what you might need next.',
  },
  // 自带的 DSH(11-14,DSH 融合第 2 步):en 与引擎 DSH_AGENT_PRESET.description 逐字一致
  'agent.builtin.dsh': {
    zh: '跑在这台电脑装的 DeepSeek Harness 上',
    en: 'Runs on DeepSeek Harness installed on this computer',
  },
})

const keys: Record<string, string> = {
  xyra: 'agent.builtin.arioso', aria: 'agent.builtin.aria', recita: 'agent.builtin.recita',
  coding: 'agent.builtin.coding', muse: 'agent.builtin.muse',
}

/** 内置 agent(引擎按 slug 认,不能改文件夹名)。 */
export const isStockAgent = (slug: string): boolean => Object.hasOwn(keys, slug)

/** Translate only stock copy at render time; user-authored descriptions stay verbatim. */
/** 只翻描述、不算「内置」的:自带的 DSH 和普通 Agent 一样能改 ID、能删。 */
const descriptionKeys: Record<string, string> = { ...keys, dsh: 'agent.builtin.dsh' }

export function agentDescription(agent: { slug: string; description: string }, t: (key: string) => string): string {
  const key = descriptionKeys[agent.slug]
  return key && translationValues(key).includes(agent.description) ? t(key) : agent.description
}
