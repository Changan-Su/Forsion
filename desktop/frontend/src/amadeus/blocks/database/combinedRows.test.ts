import { describe, expect, it, vi } from 'vitest'
import { renameDbMetadata } from '@amadeus-shared/db/renameMetadata'
import { parseDb, serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import type { PluginCalendarSnapshot, PluginContext, PluginDatabase } from '../../plugins/types'
import { basePair, collectRows, type Inputs } from './combinedRows'
import { registerFeed, useDatabaseCore } from '../../plugins/databaseCore'

const file: DbFile = {
  version: 2, name: 'Work', columns: [{ id: 'name', name: 'Name', type: 'text' }],
  rows: [], views: [{ id: 'a', type: 'combined', name: 'Overview', combined: basePair }],
}
const db: PluginDatabase = {
  path: 'work.db', kind: 'table', name: 'Work', columns: [],
  rows: [{ id: 'one', cells: { due: '2026-12-14T11:00', done: false }, name: 'Same' }],
}
const calendar = {
  members: [{ path: db.path, dateCol: 'due', checkboxCol: 'done' }], hidden: [], ready: true,
  overlays: [], icsSubscriptions: [], defaultPath: null, colors: {},
} satisfies PluginCalendarSnapshot
const input: Inputs = { databases: [db], calendar, notesReady: true, ready: true, notes: [], feeds: new Map() }
const setCell = vi.fn(() => true)
const ctx = { databases: { setCell } } as unknown as PluginContext
const run = (sources: string[], data = input) => collectRows({ ...basePair, sources }, data, ctx, db.path, db, vi.fn(), () => false)

describe('combined database views', () => {
  it('round-trips configuration and rejects empty or invalid layouts', () => {
    const raw = serializeDb(file)
    expect(JSON.parse(raw).version).toBe(3)
    expect(JSON.parse(serializeDb({ ...file, views: [] })).version).toBe(2)
    expect(parseDb(raw)).toMatchObject({ ok: true, data: { views: file.views } })
    for (const patch of [{ sources: [] }, { left: 'not-a-layout' }]) {
      expect(parseDb(JSON.stringify({ ...file, views: [{ ...file.views![0], combined: { ...basePair, ...patch } }] })).ok).toBe(false)
    }
  })
  it('renames only database references, preserving row strings, unrelated keys and plugin IDs', () => {
    const sources = ['db:old.db', 'plugin:example:old', 'db:b.db']
    const raw = JSON.stringify({ ...file, views: [{ ...file.views![0], combined: { ...basePair, sources } }],
      rows: [{ id: 'r', cells: { name: 'db:old.db' } }], other: { sources } })
    const next = renameDbMetadata(raw, path => path === 'old.db' ? 'new.db' : path)
    expect(next).toBe(raw.replace('"sources":["db:old.db"', '"sources":["db:new.db"'))
    expect(renameDbMetadata(raw, path => path)).toBe(raw)
  })
  it('coalesces by original identity, guards writeback and preserves the time', () => {
    const { items, duplicates } = run(['self', 'tasks', 'calendar'])
    expect(items).toHaveLength(1)
    expect(duplicates).toBe(2)
    expect(items[0].via).toEqual(['tasks', 'calendar', 'self'])
    expect(run(['calendar']).items[0].source).toBe('calendar')
    expect(items[0].toggle?.()).toBe(true)
    expect(setCell).toHaveBeenCalledExactlyOnceWith(db.path, 'one', 'done', true, { value: false })
    items[0].move?.('2026-12-15')
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'due', '2026-12-15T11:00', { value: '2026-12-14T11:00' })
  })
  it('keeps equal titles from different origins separate and never writes to a provider', () => {
    const key = 'plugin:review:cards'
    const feeds = new Map([[key, [{ id: 'one', title: 'Same', date: '2026-12-14' }]]])
    const result = run(['self', key], { ...input, feeds })
    expect(result.items).toHaveLength(2)
    expect(result.items[1].toggle).toBeUndefined()
    expect(result.items[1].move).toBeUndefined()
    expect(run([key]).unavailable.has(key)).toBe(true)
    expect(run([key], { ...input, feeds: new Map([[key, []]]) }).unavailable.size).toBe(0)
  })
  it('counts a single note once across different folder views and retains both filters', () => {
    const databases = ['a.db', 'b.db'].map(path => ({ ...db, kind: 'notes' as const, path }))
    const result = run(['db:a.db', 'db:b.db'], { ...input, databases })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].via).toEqual(['db:a.db', 'db:b.db'])
    expect(result.duplicates).toBe(1)
  })
  it('retains read-only overlays, excludes other vaults and agents and respects calendar visibility', () => {
    const overlays = (['ics', 'agent', 'otherVault'] as const).map(origin => ({
      ...db, origin, path: origin, columns: [{ id: 'due', name: 'Date', type: 'date', base: 'date' as const }],
    }))
    const result = run(['calendar'], { ...input, calendar: { ...calendar, overlays, hidden: [db.path] } })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].key).toContain('ics')
    expect(result.items[0].move).toBeUndefined()
    expect(result.items[0].toggle).toBeUndefined()
    expect(run(['tasks'], { ...input, calendar: { ...calendar, myCalendar: 'unknown' } }).unavailable.has('tasks')).toBe(true)
  })
  it('rejects stale note locations and coalesces a scheduled note task', () => {
    const note = { id: 'a.md:1', path: 'a.md', checked: false, isTask: true, text: 'One', due: '2026-12-14', heading: '', title: 'A', tags: [] }
    const { items } = run(['tasks', 'calendar'], { ...input, databases: [], notes: [note] })
    const loading = run(['tasks'], { ...input, notes: [note], notesReady: false })
    expect(loading.items.map(item => item.title)).toEqual(['Same'])
    expect(loading.unavailable.has('tasks')).toBe(true)
    const task = items.find(row => row.title === 'One')!
    expect(task.via).toEqual(['tasks', 'calendar'])
    expect(task.toggle?.()).toBe(false)
    expect(task.move?.('2026-12-15')).toBe(false)
  })
  it('honors disabled plugins, duplicate registration and disposal', () => {
    const feed = { id: 'cards', title: 'Cards', subscribe: () => () => {} }
    const off = registerFeed('demo', feed)
    expect(() => registerFeed('demo', feed)).toThrow()
    off()
    expect(useDatabaseCore.getState().feeds.size).toBe(0)
  })
})
