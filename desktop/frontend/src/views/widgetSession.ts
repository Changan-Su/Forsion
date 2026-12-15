import { createContext, useContext } from 'react'
import { createCalendarNav, useCalendarNav } from '../amadeus/store/calendarNavStore'

// Keep unsaved interactions on the card, never in Markdown or the global workspace.
export function createWidgetSession(target?: string) {
  return {
    target, draft: '', destination: null as string | null, day: undefined as Date | undefined,
    calendar: target === 'calendar' ? createCalendarNav(true) : undefined,
  }
}
export const WidgetSession = createContext<ReturnType<typeof createWidgetSession> | null>(null)
export const useCardNavigation = () => useContext(WidgetSession)?.calendar ?? useCalendarNav
