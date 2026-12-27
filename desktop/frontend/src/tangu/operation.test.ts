import { describe, expect, it } from 'vitest'
import { LIVE_VIEW, packDeskMap, unpackDeskMap } from '../stores/deskPlan'
import { taskTabFor, updateTaskTab, useTaskTabs } from '../builtins/taskTabs'
import type { UiMessage } from '../types'
import { isAutoLiveView, lastActivity, previewFrame } from './operation'

describe('inline operation preview', () => {
  it('only consumes the unnamed, automatic, single live view', () => {
    const view = { type: 'view', view: LIVE_VIEW }
    const auto = { views: [view], size: 'half' }
    expect(isAutoLiveView(auto)).toBe(true)
    for (const other of [
      { size: 'wide' }, { note: 'details' }, { views: [] }, { views: [view, view] },
      { views: [{ ...view, name: 'Camera' }] }, { views: [{ ...view, params: {} }] },
      { views: [{ ...view, view: 'plugin:other:live' }] },
    ]) expect(isAutoLiveView({ ...auto, ...other })).toBe(false)
    expect(isAutoLiveView(auto, { toolEvents: [{ name: 'desk_present', done: false }] } as UiMessage)).toBe(false)
  })

  it('retires only uncustomized old live snapshots and preserves new explicit ones', () => {
    const item = { key: `view:${LIVE_VIEW}@42:0`, path: '', name: 'Controlled window', at: 42, view: { type: LIVE_VIEW } }
    const desk = { mode: 'open', size: 'half', items: [item] } as const
    const restore = (patch: object) => unpackDeskMap(JSON.stringify({ s: { ...desk, ...patch } })).s
    expect(restore({}).items).toEqual([])
    expect(restore({}).mode).toBeUndefined()
    for (const other of [{ userResized: true }, { items: [{ ...item, pin: true }] }, { items: [{ ...item, name: 'Mine' }] },
      { items: [item, { ...item, key: 'another' }] }]) expect(restore(other).mode).toBe('open')
    expect(unpackDeskMap(packDeskMap({ s: { ...desk, items: [item] } })).s).toEqual(desk)
  })

  it('keeps a single current source through unrelated tools', () => {
    const events = ['act_ui', 'computer_use_browser', 'read_file'].map(name => ({ id: name, name, done: true }))
    expect(lastActivity(events)).toBe(events[1])
    expect(lastActivity([])).toBeUndefined()
  })

  it('drops missing, inactive and foreign frames on both native image paths', () => {
    const frame = { active: true, runId: 'r', jpegBase64: 'abc' }
    expect(previewFrame(frame, 'r')?.src).toBe('data:image/jpeg;base64,abc')
    expect(previewFrame({ active: true, runId: 'r', pngBase64: 'xyz' }, 'r')?.src).toBe('data:image/png;base64,xyz')
    for (const patch of [{ active: false }, { turnActive: false }, { runId: undefined }, { runId: 'other' }, { jpegBase64: '' }]) {
      expect(previewFrame({ ...frame, ...patch }, 'r')).toBeUndefined()
    }
  })

  it('keeps the trusted task tab through truncated output, handoff and failed retries', () => {
    const tab = { id: 't', owner: 's', origin: 'https://example.com' }
    const current = () => taskTabFor(useTaskTabs.getState().tabs, 's', 'run')
    updateTaskTab({ ...tab, phase: 'open' }, 'run', 'leaf')
    updateTaskTab({ ...tab, phase: 'observed', title: 'Listing' }, 'run')
    expect(current()?.title).toBe('Listing')
    expect(taskTabFor(useTaskTabs.getState().tabs, 's', 'other')).toBeUndefined()
    expect(taskTabFor(useTaskTabs.getState().tabs, 'other', 'run')).toBeUndefined()
    updateTaskTab({ ...tab, phase: 'handoff', owner: 'other' }, 'run')
    expect(current()?.handoff).toBe(false)
    updateTaskTab({ ...tab, phase: 'handoff' }, 'run')
    expect(current()).toMatchObject({ leafId: 'leaf', handoff: true, title: undefined })
    updateTaskTab({ ...tab, phase: 'resume' })
    expect(current()?.handoff).toBe(false)
    updateTaskTab({ ...tab, phase: 'closed' })
    expect(current()).toBeUndefined()
  })

  it('does not fall back to a previous task tab on close', () => {
    const a = { id: 'a', owner: 's', origin: 'https://example.com' }
    const b = { ...a, id: 'b' }
    updateTaskTab({ ...a, phase: 'open' }, 'run', 'leaf-a')
    updateTaskTab({ ...b, phase: 'open' }, 'run', 'leaf-b')
    updateTaskTab({ ...b, phase: 'closed' })
    expect(taskTabFor(useTaskTabs.getState().tabs, 's', 'run')).toBeUndefined()
    updateTaskTab({ ...a, phase: 'closed' })
  })
})
