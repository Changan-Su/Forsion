import type { RowStatus } from '../../../../../tangu-agent/src/contracts/sessionStatus'

/** Only blocking approvals and inquiries count. A conversational question can light the dot. */
export function activityBadge(mail: number, waits: ReadonlyMap<string, { n: number }>,
  statuses: ReadonlyMap<string, RowStatus>, dm: Record<string, { unread: boolean }>, hasTasks = false) {
  let count = 0
  for (const wait of waits.values()) count += wait.n
  const dot = !count && (hasTasks || mail > 0 || Object.values(dm).some(d => d.unread)
    || [...statuses.values()].some(v => v === 'done' || v === 'wait'))
  return { count, dot }
}
