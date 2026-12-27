import type { AutomationExecutionInfo } from '../../types'
import { registerMessages } from '../../i18n'

registerMessages({
  'delivery.finished': { zh: '运行已结束', en: 'Run finished' },
  'delivery.reply': { zh: 'Agent 回复', en: 'Agent reply' },
  'delivery.empty': { zh: '暂无可显示的回复', en: 'No reply to display' },
  'delivery.loading': { zh: '正在读取回复…', en: 'Loading reply…' },
  'delivery.failed': { zh: '无法读取本次回复', en: 'Could not load this reply' },
  'delivery.retry': { zh: '重新读取', en: 'Reload reply' },
  'delivery.review': { zh: '任务可能未完成，请核对结果。', en: 'The task may be incomplete. Check the result.' },
  'delivery.truncated': { zh: '回复过长，仅显示开头部分。', en: 'Only the beginning of this long reply is shown.' },
  'delivery.unknown': { zh: '执行状态未知', en: 'Execution status unknown' },
})

export function executionPhase(r: AutomationExecutionInfo): string {
  const phases = r.steps.filter(s => s.type === 'agent_run' && !s.observed).map(s => s.executionStatus)
  if (!phases.length || r.status !== 'done') return r.status
  if (phases.some(p => p === 'failed' || p === 'interrupted' || p === 'aborted')) return 'failed'
  if (phases.includes('running')) return 'running'
  if (phases.includes('queued')) return 'queued'
  return phases.every(p => p === 'done') ? 'finished' : 'unknown'
}
