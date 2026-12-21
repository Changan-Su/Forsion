import { readAgents, superFlags } from '../services/backendService'
import type { NormalAgentDef } from '../types'
import { homeTarget } from '../services/engine/targets'

// A stored choice survives a disabled agent. Never silently present another author's work.
export function briefSource(slugs: string[], choice: string | null) {
  if (choice !== null) return slugs.includes(choice) ? choice : undefined
  if (slugs.includes('muse')) return 'muse'
  return slugs.length === 1 ? slugs[0] : undefined
}

export function briefAuthors(enabled: string[], muse: boolean, agents: NormalAgentDef[]) {
  return enabled.filter(slug => slug === 'muse' ? muse :
    agents.some(a => a.slug === slug && !a.disabled && !a.standInOf && !a.engine))
}

export async function hasBriefSource(muse: boolean) {
  const target = homeTarget()
  if (target.via !== 'local') return false
  const { enabled } = await superFlags(target)
  if (!Array.isArray(enabled) || !enabled.every(slug => typeof slug === 'string' && slug)) throw Error('Unavailable')
  if (muse && enabled.includes('muse')) return true
  if (!enabled.some(slug => slug !== 'muse')) return false
  return briefAuthors(enabled, muse, await readAgents(target)).length > 0
}
