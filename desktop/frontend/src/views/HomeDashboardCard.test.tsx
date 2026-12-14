// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Leaf } from '@lcl/engine'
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
