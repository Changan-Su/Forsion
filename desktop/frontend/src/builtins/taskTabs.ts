import { create } from 'zustand'
import type { BrowserControlEvent } from '../../../shared/browserControl'

type TaskTab = { id: string; leafId: string; owner: string; origin: string; run?: string; title?: string; handoff: boolean }
export const useTaskTabs = create<{ tabs: ReadonlyMap<string, TaskTab> }>(() => ({ tabs: new Map() }))

/** The result text can be abbreviated or missing on retries. Keep the main
 * process's actual task tab until a new observation, resume or close. */
export function updateTaskTab(event: BrowserControlEvent, run?: string, leafId?: string): void {
  const { id, owner, origin, phase } = event
  const tabs = new Map(useTaskTabs.getState().tabs)
  const old = tabs.get(id)
  if (phase !== 'open' && old?.owner !== owner) return
  if (phase === 'closed') tabs.delete(id)
  else {
    const leaf = phase === 'open' ? leafId : old?.leafId
    if (!leaf) return
    const binding = phase === 'resume' ? old?.run : run ?? old?.run
    // Exactly one current tab for a given turn. A closed tab never falls back
    // to another page. Keep other leaves so they can be observed again later.
    for (const [key, other] of tabs) {
      if (binding && key !== id && other.owner === owner && other.run === binding) {
        tabs.set(key, { ...other, run: undefined, title: undefined })
      }
    }
    tabs.set(id, { id, leafId: leaf, owner, origin, run: binding,
      handoff: phase === 'handoff', title: phase === 'observed' ? event.title : undefined })
  }
  useTaskTabs.setState({ tabs })
}

export function taskTabFor(tabs: ReadonlyMap<string, TaskTab>, owner: string, run?: string) {
  if (run) for (const tab of tabs.values()) if (tab.owner === owner && tab.run === run) return tab
}
