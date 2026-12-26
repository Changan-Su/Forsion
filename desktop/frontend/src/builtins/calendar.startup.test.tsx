// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ViewProps } from '@lcl/engine'
import type { DbFile } from '@amadeus-shared/db/schema'

const io = vi.hoisted(() => ({
  read: vi.fn(), write: vi.fn(), humanWrite: vi.fn(), humanRead: vi.fn(), empty: [],
}))
vi.mock('../amadeus/store/humanCalendarIo', () => ({
  HUMAN_CAL: 'human://CALENDAR.db', humanCalLegacy: () => null,
  readHumanCal: io.humanRead, writeHumanCalCas: io.humanWrite,
}))
vi.mock('../amadeusPlugins', () => ({ ensureAmadeusReady() {} }))
vi.mock('../amadeus/store/calendarColors', () => ({ useStableCalendarColors() {} }))
vi.mock('../stores/agentScheduleStore', async original => ({
  ...await original<object>(), useAgentCalDbs: () => io.empty, useAgentSchedulePolling() {},
}))
vi.mock('../stores/otherVaultCalStore', async original => ({ ...await original<object>(), useOtherVaultCalDbs: () => io.empty }))
vi.mock('../stores/icsCalendarStore', async original => ({ ...await original<object>(), useIcsCalDbs: () => io.empty }))
vi.mock('../amadeus/store/mdMarkStore', async original => ({ ...await original<object>(), useMdMarks: () => io.empty, useMdCalDbs: () => io.empty }))
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
vi.stubGlobal('amadeus', { readDatabase: io.read, writeDatabaseCas: io.write })
const { usePageStore } = await import('../amadeus/store/pageStore')
const { useDbStore } = await import('../amadeus/store/dbStore')
const { useCalendarConfig, calendarSettingsSync } = await import('../amadeus/store/calendarConfigStore')
const { useCalendarNav } = await import('../amadeus/store/calendarNavStore')
const { calendarScope } = await import('../views/calendar/eventActions')
const { installCalendarViews } = await import('./calendar')
const { getView } = await import('@lcl/engine')
await Promise.all([import('../views/CalendarView'), import('../views/TodoListView'), import('../views/CalendarConfigView')])

function table(path: string) {
  const data: DbFile = {
    name: path, version: 1, columns: [
      { id: 'name', name: 'Name', type: 'text' }, { id: 'date', name: 'Date', type: 'calendarDate' },
      { id: 'done', name: 'Done', type: 'checkbox' },
    ], rows: [{ id: 'row', cells: { name: path + ' task' } }],
  }
  return { status: 'ok', path, data, version: 'v1' }
}

it.each(['corrupt', 'ok'])('keeps other calendars available without redirecting new items when Work.db is %s', async result => {
  vi.clearAllMocks()
  const vaultRoot = 'cloud://' + result
  const files = ['Work.db', 'Notes.db']
  const member = { dateCol: 'date', checkboxCol: 'done' }
  let finish!: (value: unknown) => void
  io.read.mockImplementation(async (path: string) => path === 'Work.db'
    ? new Promise(resolve => { finish = resolve }) : table(path))
  io.humanRead.mockResolvedValue(table('human://CALENDAR.db'))
  io.write.mockResolvedValue({ ok: true, version: 'v2' })
  usePageStore.setState({ vaultRoot: null, files: [], onlineVaultOpening: new Promise(() => {}) })
  installCalendarViews()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const view = (type: string) => getView(type)!.factory({ leaf: { id: type, loc: 'main' }, params: { view: 'all' } } as ViewProps)
  const quickAdd = () => host.querySelector<HTMLInputElement>('.amx-todo-addinput')
  const event = (dbPath: string | null) => act(async () => {
    const nav = useCalendarNav.getState()
    nav.setDraft({ scope: calendarScope(), title: 'Meeting', day: '2026-12-01', endDay: '2026-12-01', startMin: null, endMin: 0, dbPath })
    nav.draftApi!.commit()
  })
  const blocked = async () => {
    expect(host.querySelector('.amx-cal-bar')).toBeTruthy()
    expect(quickAdd()).toBeNull()
    await event(null)
    await useDbStore.getState().flushAll()
    expect(io.write).not.toHaveBeenCalled()
    expect(io.humanWrite).not.toHaveBeenCalled()
    expect(useCalendarNav.getState().draft?.title).toBe('Meeting')
  }
  try {
    await act(async () => root.render(<>{view('calendar')}{view('todo-list')}{view('calendar-config')}</>))
    expect(io.read).not.toHaveBeenCalled()
    expect(io.humanRead).not.toHaveBeenCalled()
    expect(io.write).not.toHaveBeenCalled()
    expect(io.humanWrite).not.toHaveBeenCalled()
    await calendarSettingsSync.tick(vaultRoot)
    useCalendarConfig.setState({ byVault: { [vaultRoot]: {
      defaultDbPath: 'Work.db', colors: {}, hidden: [], migrated: true,
      members: { 'Notes.db': member, 'Work.db': member },
    } } })
    await act(async () => usePageStore.setState({ vaultRoot, files, filesPendingFor: null, onlineVaultOpening: undefined }))
    expect(useDbStore.getState().entries['human://CALENDAR.db']?.status).toBe('ok')
    expect(useDbStore.getState().entries['Work.db']?.status).toBe('loading')
    expect(quickAdd()).toBeNull()
    if (result === 'ok') {
      await blocked()
      await act(async () => useCalendarNav.getState().draftApi!.cancel())
    }
    await act(async () => finish(result === 'ok' ? table('Work.db') : { status: 'corrupt', path: 'Work.db', message: 'invalid' }))
    expect(host.querySelector('.amx-cal-bar')).toBeTruthy()
    expect(host.querySelector('.amx-calcfg')?.textContent).toContain('Notes.db')
    expect(host.textContent).toContain('Notes.db task')
    expect(io.read.mock.calls.filter(([path]) => path === 'Work.db')).toHaveLength(1)
    if (result === 'corrupt') {
      await blocked()
      const row = [...host.querySelectorAll('.amx-calcfg-row')].find(el => el.textContent?.includes('Notes.db'))!
      await act(async () => row.querySelector<HTMLButtonElement>('.amx-calcfg-more')!.click())
      const choose = [...document.querySelectorAll<HTMLButtonElement>('.amx-db-opt')].find(b => b.textContent === '设为默认日历')!
      await act(async () => choose.click())
    }
    const dest = result === 'ok' ? 'Work.db' : 'Notes.db'
    expect(useCalendarConfig.getState().byVault[vaultRoot].defaultDbPath).toBe(dest)
    await event(null)
    const input = quickAdd()!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Read')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await act(async () => { await useDbStore.getState().flushAll() })
    expect(io.write.mock.calls.length).toBeGreaterThan(0)
    expect(io.write.mock.calls.every(([path]) => path === dest)).toBe(true)
    expect(io.write.mock.calls.at(-1)![1].rows.map((row: DbFile['rows'][number]) => row.cells.name)).toEqual([dest + ' task', 'Meeting', 'Read'])
    expect(io.humanWrite).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    usePageStore.setState({ vaultRoot: null, files: [], onlineVaultOpening: undefined })
  }
})
