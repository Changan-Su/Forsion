// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Leaf } from '@lcl/engine'
import { createWidgetSession, WidgetSession, useCardNavigation } from './widgetSession'
import { useCalendarNav } from '../amadeus/store/calendarNavStore'
import HomeCard from './HomeDashboardCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const actions = vi.hoisted(() => ({ ask: vi.fn(), write: vi.fn(), open: vi.fn(), enabled: true }))
vi.mock('@lcl/engine', () => ({
  getView: (type: string) => type === 'calendar' ? undefined : { icon: () => <i data-view={type}/> },
  useSpaceStore: (select: (state: unknown) => unknown) => select({ spaces: actions.enabled
    ? [{ id: 'muse', icon: () => <i data-muse=""/> }, { id: 'tangu', icon: () => <i data-tangu=""/> }] : [] }),
  useWorkspace: { getState: () => ({ openView: actions.open }) },
}))
vi.mock('@amadeus/api', () => ({}))
vi.mock('@amadeus/store/pageStore', () => ({ usePageStore: Object.assign(
  (select: (state: unknown) => unknown) => select({ vaultRoot: 'test' }), { getState: () => ({ createPage: actions.write }) }) }))
vi.mock('@amadeus/plugins/tanguSeam', () => ({ readTanguNewChat: () => ({}) }))
vi.mock('@amadeus/blocks/database/todoTitle', () => ({}))
vi.mock('../amadeusPrefs', () => ({}))
vi.mock('../recentViews', () => ({}))
vi.mock('../stores/agentScheduleStore', () => ({}))
vi.mock('../services/accountName', () => ({ watchAccountName: () => () => {} }))
vi.mock('../sessionNav', () => ({ openNewChat: actions.ask }))
vi.mock('../i18n', () => ({ registerMessages: vi.fn(), useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../format/time', () => ({ formatLongDate: () => 'Monday' }))
vi.mock('./DashboardCompactViews', () => ({}))
vi.mock('./calendar/dateUtils', () => ({}))
vi.mock('./homeContinue', () => ({}))
vi.mock('./openRecent', () => ({}))
vi.mock('../stores/homeCatalog', () => ({ useHomeAgentAvatars: () => ({ muse: 'blob:local-muse' }) }))
vi.mock('./museBrief/museBriefData', () => ({ useMuseSpaceView: () => ({ view: null }) }))
vi.mock('./museBrief/MuseBriefView', () => ({}))

describe('native home shortcuts', () => {
  it('keeps the selected day and draft local when calendar cards collapse or reopen', async () => {
    const a = createWidgetSession('calendar'), b = createWidgetSession('calendar')
    const day = '2026-12-14'
    a.day = new Date(2026, 11, 14)
    a.calendar!.getState().setDraft({ day, endDay: day, startMin: null, endMin: 0, title: 'Read', dbPath: 'Work.db' })
    const container = document.createElement('div')
    const root = createRoot(container)
    function Probe() {
      const nav = useCardNavigation()
      return <span>{nav(s => s.draft?.title ?? 'empty')}</span>
    }
    const render = (session: typeof a | null) => act(async () => root.render(
      <WidgetSession.Provider value={session}><Probe/></WidgetSession.Provider>))
    try {
      await render(a)
      expect(container.textContent).toBe('Read')
      await act(async () => root.render(null))
      await render(b)
      expect(container.textContent).toBe('empty')
      expect(b.day).toBeUndefined()
      b.calendar!.getState().setDraft(null)
      await render(null)
      expect(useCalendarNav.getState().draft).toBeNull()
      await render(a)
      expect(container.textContent).toBe('Read')
      expect(a.calendar!.getState().draft?.dbPath).toBe('Work.db')
      expect(a.day.getDate()).toBe(14)
    } finally { await act(async () => root.unmount()) }
  })
  it('reads the local agent avatar and localized name for the brief', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => root.render(<HomeCard kind="brief" leaf={{} as Leaf} params={{}}/>))
      expect(container.querySelector('[data-agent-avatar=muse] image')?.getAttribute('href')).toBe('blob:local-muse')
      expect(container.querySelector('header')?.textContent).toContain('space.muse')
    } finally { await act(async () => root.unmount()) }
  })
  it('uses the active Space and view icons, routes each action and hides an absent Agent', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const render = () => act(async () => root.render(<HomeCard kind="welcome" leaf={{} as Leaf} params={{}}/>))
    try {
      await render()
      const buttons = [...container.querySelectorAll('button')]
      expect(buttons.map(b => b.textContent)).toEqual(['homeCard.write', 'homeCard.add', 'homeCard.ask'])
      expect(buttons[1].querySelector('[data-view="todo-list"]')).toBeTruthy()
      expect(buttons[2].querySelector('[data-tangu]')).toBeTruthy()
      expect(container.querySelector('[data-muse]')).toBeNull()
      buttons.forEach(b => b.click())
      expect(actions.ask).toHaveBeenCalledOnce()
      expect(actions.write).toHaveBeenCalledOnce()
      expect(actions.open).toHaveBeenCalledWith('todo-list', {}, 'main', { newTab: true })
      actions.enabled = false
      await render()
      expect(container.textContent).not.toContain('homeCard.ask')
    } finally {
      actions.enabled = true
      await act(async () => root.unmount())
    }
  })
})
