// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Leaf } from '@lcl/engine'
import { createWidgetSession, WidgetSession, useCardNavigation } from './widgetSession'
import { useCalendarNav } from '../amadeus/store/calendarNavStore'
import HomeCard from './HomeDashboardCard'
import { briefSource, hasBriefSource } from './briefSource'
import { publishedBrief } from './AgentBrief'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const actions = vi.hoisted(() => ({ ask: vi.fn(), write: vi.fn(), open: vi.fn(), enabled: true }))
vi.mock('@lcl/engine', () => ({
  beginReturnTrip: vi.fn(),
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
const roster = vi.hoisted(() => ({
  enabled: ['muse'], agents: [{slug: 'reporter', name: 'Reporter'}, {slug: 'helper', name: 'Helper'}],
  account: 'test', cfg: {}, manage: vi.fn(), change: () => {}, followed: 'brief', fail: false,
}))
vi.mock('../services/engine/targets', () => ({homeTarget: () => ({via: 'local'})}))
vi.mock('../stores/appStore', () => {
  const getState = () => ({ authInfo: {accountId: roster.account}, cfg: roster.cfg })
  return {useApp: Object.assign((select: (s: unknown) => unknown) => select(getState()), {getState})}
})
vi.mock('../agentName', () => ({agentName: (a?: {name: string}) => a?.name}))
vi.mock('./agentProfileNav', () => ({openSuperCenter: roster.manage, openAgentProfile: roster.manage}))
vi.mock('../services/backendService', () => ({
  onSuperChange: (update: () => void) => { roster.change = update; return () => {} },
  readAgents: async () => roster.agents,
  superFlags: async () => { if (roster.fail) throw Error('offline'); return {enabled: roster.enabled} },
  superSettings: async (_: unknown, slug: string) => ({enabled: true, entries: [
    {from: slug, to: ['peer'], kind: 'post', text: 'private', at: 9},
    {from: slug, to: [], kind: 'post', text: 'published', at: 1},
  ]}),
  homeMaintenance: async (_: unknown, op: {action: string}) => op.action === 'list' ? {agent: ['one']} :
    {followed: roster.followed, cards: [{id: 'draft', text: 'private'}, {id: 'brief', text: 'active update'}]},
}))
vi.mock('../stores/homeCatalog', () => ({ useHomeAgentDefs: () => roster.agents, useHomeAgentAvatars: () => ({ muse: 'blob:local-muse' }) }))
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
  it('respects opt-outs and never switches an explicit choice to another author', async () => {
    expect(briefSource(['muse', 'helper'], null)).toBe('muse')
    expect(briefSource(['helper'], null)).toBe('helper')
    expect(briefSource(['helper', 'reporter'], null)).toBeUndefined()
    expect(briefSource(['helper'], 'muse')).toBeUndefined()
    expect(await hasBriefSource(false)).toBe(false)
    roster.enabled = []
    expect(await hasBriefSource(true)).toBe(false)
    roster.enabled = ['removed']
    expect(await hasBriefSource(true)).toBe(false)
    roster.enabled = ['reporter']
    expect(await hasBriefSource(false)).toBe(true)
    roster.fail = true
    await expect(hasBriefSource(true)).rejects.toThrow('offline')
    roster.fail = false
    roster.enabled = ['muse']
  })
  it('keeps a per-card choice when its source goes offline and excludes private updates', async () => {
    roster.enabled = ['reporter']
    const el = document.createElement('div'), root = createRoot(el)
    const render = (id: string) => act(async () => root.render(<HomeCard kind="brief" leaf={{ id } as Leaf} params={{briefFull: true}}/>))
    const update = async (...slugs: string[]) => { roster.enabled = slugs; await act(async () => roster.change()) }
    try {
      await render('one')
      expect(el.textContent).toContain('published')
      expect(el.textContent).not.toContain('active update')
      expect(el.textContent).not.toContain('private')
      await update('reporter','helper')
      expect(el.textContent).toContain('brief.choose')
      const choice = el.querySelector('select')!
      await act(async () => { choice.value = 'helper'; choice.dispatchEvent(new Event('change',{bubbles:true})) })
      expect(el.querySelector('header')?.textContent).toContain('Helper')
      await update('reporter')
      expect(el.textContent).toContain('brief.unavailable')
      expect(el.textContent).not.toContain('published')
      await render('two')
      expect(el.querySelector('header')?.textContent).toContain('Reporter')
      await render('one')
      await update('helper', 'reporter')
      expect(el.querySelector('header')?.textContent).toContain('Helper')
      await render('two')
      await update()
      expect(el.textContent).toContain('brief.none')
      roster.followed = ''
      expect(await publishedBrief('reporter', () => true)).toBe('published')
      await expect(publishedBrief('helper', () => false)).rejects.toThrow()
    } finally {
      roster.enabled = ['muse']
      roster.followed = 'brief'
      localStorage.clear()
      await act(async () => root.unmount())
    }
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
