// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { sessionActions, sessionSections } from './sessionMenu'
import { businessSections } from '../../components/CtxMenuButtons'

const t = (key: string, vars?: Record<string, unknown>) => key + (vars?.n ?? '')
const noop = () => {}
const actions = { count: 1, archived: false, openTab: noop, icon: noop, rename: noop, archive: noop, remove: noop }

describe('business object menus', () => {
  it('keeps app-specific actions outside edit and permanent deletion last', () => {
    const items = sessionActions(t, { ...actions, archived: true })
    items.push({ id: 'engine', label: 'engine', run: noop })
    expect(sessionSections(items).map(s => s.items.map(i => i.id))).toEqual([
      ['open-new-tab'], ['set-icon', 'rename'], ['unarchive'], ['engine'], ['delete'],
    ])
    expect(items.find(item => item.id === 'delete')?.danger).toBe(true)
  })

  it('omits single actions in a batch, and never permits deletion without both capabilities', () => {
    const archive = vi.fn()
    const batch = sessionActions(t, { ...actions, count: 3, archive })
    expect(batch.map(i => i.label)).toEqual(['sidebar.archiveN3'])
    batch[0].run?.()
    expect(archive).toHaveBeenCalledTimes(1)
    expect(sessionActions(t, { ...actions, archived: true, count: 2, remove: undefined }).map(i => i.id)).toEqual(['unarchive'])
  })

  it('omits empty sections and keeps destructive commands separate even when explicitly grouped', () => {
    const items = [{ id: 'remove', label: 'Remove', danger: true }, { id: 'pin', label: 'Pin' }]
    expect(businessSections(items, ['open'], ['pin', 'remove']).map(s => s.items.map(i => i.id))).toEqual([['pin'], ['remove']])
  })
})
