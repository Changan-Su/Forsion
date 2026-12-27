import { create } from 'zustand'
import type { Destination } from './homeDestination'

export const useSelection = create<{ scope: string; value: Destination | null }>(() => ({ scope: '', value: null }))

// Leave the saved destination alone, even when the workspace is unmounted.
/** Follow the saved default again (or Daily planner when none is saved). */
export function returnToHome() {
  useSelection.setState({ scope: '', value: null })
}
