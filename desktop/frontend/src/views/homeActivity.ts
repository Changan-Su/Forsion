import type { SuperSettings } from '../services/backendService'

// Keep private activity, drafts, peer posts and room messages out of the dashboard.
// Never persist runtime data in templates, linked cards or backups.
export function homeActivity(slug: string, data: SuperSettings) {
  if (!data.enabled) return null
  const entries = data.entries
    .filter((e) => e.from === slug && !e.roomId && !e.to.length && (e.kind === 'post' || e.kind === 'dispatched'))
    .sort((a, b) => b.at - a.at)
    .slice(0, 3)
    .map(({ id, at, text }) => ({ id, at, text: text.slice(0, 240) }))
  const goal = data.goal
  return {
    question: goal?.question,
    progress: goal?.sources.length ? [Math.min(goal.cursor, goal.sources.length), goal.sources.length] : undefined,
    entries,
  }
}
