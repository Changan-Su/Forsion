/** 派子代理那一步写什么:名字(点名的 Agent / 模型给起的名 / 任务第一行)+ 它用的模型和思考档。
 *  跑完看回报里那一行(contracts/delegateReceipt.ts),还在跑看实时的子代理条目。老引擎两处都没有 → 不画。 */
import React from 'react'
import { readDelegateRanOn } from '../../../../tangu-agent/src/contracts/delegateReceipt'
import type { ThinkingLevel, ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { agentName } from '../agentName'
import { useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { catalogStatusOf, modelNameById } from './ModelPill'
import { thinkingLabel } from './thinkingLabel'

export function delegateTarget(a: Record<string, unknown>): string {
  const slug = String(a.agentSlug ?? '').trim()
  const def = slug ? useApp.getState().agentDefs.find((x) => x.slug === slug) : undefined
  return (def ? agentName(def) : slug) || String(a.name ?? '').trim() || String(a.task ?? '').trim().split('\n')[0]
}

/** 「Kimi K3 · Low」。模型名照公共规则(查不到时的说法也一样)。 */
export function RanOnChip({ model, thinking }: { model: string; thinking?: ThinkingLevel }) {
  const { t } = useI18n()
  const name = useApp((s) => modelNameById(model, s.modelsResp?.models, t, undefined, catalogStatusOf(s.modelsResp, s.modelsFailed)))
  const text = thinking ? `${name} · ${thinkingLabel(thinking, t)}` : name
  return <span className="t2-model-chip" data-model={model} title={text}><span>{text}</span></span>
}

export function DelegateModel({ ev }: { ev: ToolEvent }) {
  const said = readDelegateRanOn(ev.result)
  // 选择器回一个串:没变就不重渲染
  const live = useApp((s) => { if (said) return ''; for (const list of Object.values(s.subChatsBySession)) { const c = list.find((x) => x.toolCallId === ev.id && x.model); if (c) return `${c.model}\n${c.thinking || ''}` } return '' })
  const [liveModel, liveThinking] = live.split('\n')
  const ran = said ?? (liveModel ? { model: liveModel, thinking: (liveThinking || undefined) as ThinkingLevel | undefined } : undefined)
  return ran ? <RanOnChip {...ran} /> : null
}
