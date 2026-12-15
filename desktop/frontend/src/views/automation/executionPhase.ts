import type { AutomationExecutionInfo } from '../../types'
import { registerMessages } from '../../i18n'

registerMessages({
  'delivery.unverified': { zh: '运行结束，交付未核实', en: 'Run ended, delivery unverified' },
  'delivery.unknown': { zh: '执行状态未知', en: 'Execution status unknown' },
})

export function executionPhase(r: AutomationExecutionInfo): string {
  const phases = r.steps.filter(s => s.type === 'agent_run' && !s.observed).map(s => s.executionStatus)
  if (!phases.length || r.status !== 'done') return r.status
  if (phases.some(p => p === 'failed' || p === 'interrupted' || p === 'aborted')) return 'failed'
  if (phases.includes('running')) return 'running'
  if (phases.includes('queued')) return 'queued'
  return phases.every(p => p === 'done') ? 'unverified' : 'unknown'
}
