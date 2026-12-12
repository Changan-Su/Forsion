// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createHash } from 'node:crypto'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as calendarSettings from '../amadeus/store/calendarConfigStore'
import { calendarMirrorKey, useCalendarConfig } from '../amadeus/store/calendarConfigStore'
import { HUMAN_CAL } from '../amadeus/store/humanCalendarIo'
import { usePageStore } from '../amadeus/store/pageStore'
import { useApp } from '../stores/appStore'
import '../tangu/store/standalone'
import { startRun } from '../services/agentRunService'
import * as runsService from '../services/agentRunService'
import { homeTarget, installEngineHost } from '../services/engine/targets'
import * as targets from '../services/engine/targets'
import { probeTodoAdd, useTodoAddSupport, type TodoRequest } from '../services/todoAdd'
import { HostLocaleProvider } from '../i18n'
import { IntelligentUi } from './IntelligentUi'
import { intelligentDocumentOf } from './intelligentUiStream'
import { addTodos, probeTodos, todoRowId } from './intelligentUiCommands'
import { fmtStamp, startOfDay } from '../views/calendar/dateUtils'

const endpoint = '/agent/human/CALENDAR.db/todo-add'
const KEY = /^[0-9a-f]{64}$/ // server KEY
const support = { v: 1, commands: ['todo.add'], targets: ['human'], ready: true }
const actions = 'intelligent-ui-actions.v1'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const success = (body: TodoRequest) => ({ status: 'success', added: body.items.length, kept: 0, rowIds: body.items.map(i => i.rowId) })
const source = { sessionId: 's', callId: 'call', documentId: 'plan', checklistId: 'tasks' }
const doc = {
  version: 1, id: 'plan', title: 'Plan', inputs: [], resources: [],
  blocks: [
    { kind: 'checklist', id: 'tasks', items: [
      { id: 'one', itemKey: 'group', label: 'Read', quantity: { value: 2, unit: 'pages' } },
      { id: 'two', label: 'Write' },
    ] },
    { kind: 'actions', id: 'save', items: [{ kind: 'command', id: 'add', label: 'Add', command: 'todo.add', checklist: 'tasks' }] },
  ],
}
const event = (d: unknown) => ({ id: 'call', name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(d) }), done: true, result: 'Rendered' })
const cardIdentity = JSON.stringify(['s', 'call', 'plan', JSON.stringify(intelligentDocumentOf(event(doc), false).doc)])
const identity = JSON.stringify([cardIdentity, 'tasks'])
const items = [
  { id: JSON.stringify(['tasks', 'group', 'pages']), itemId: 'one', label: 'Read 2 pages' },
  { id: JSON.stringify(['tasks', 'two', null]), itemId: 'two', label: 'Write' },
]
const input = { source, identity, items }
const calls: { method: string; url: string }[] = []
const posts: TodoRequest[] = []
const runs: string[][] = []
let capability: () => Response | Promise<Response>, lookup: () => Response | Promise<Response>, submit: (body: TodoRequest) => Response
let host: HTMLDivElement, root: Root
const button = () => host.querySelector<HTMLButtonElement>('.iui-actions button')!
const line = () => host.querySelector('.iui-action-result')?.textContent
const render = async (d: unknown = doc) => act(async () => root.render(createElement(HostLocaleProvider, {
  children: createElement(IntelligentUi, { event: event(d), actionScope: 's', live: false }),
})))
const press = () => act(async () => button().click())
async function until(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++) await act(async () => { await new Promise(r => setTimeout(r, 5)) })
  expect(condition()).toBe(true)
}
function platform(mobile: boolean) {
  Object.assign(window, { tangu: mobile ? { mobile: true } : { cloudWeb: true } })
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  calls.length = posts.length = runs.length = 0
  capability = () => json(support)
  lookup = () => json({ status: 'none' }, 404)
  submit = body => json(success(body))
  platform(false)
  const cfg = { backendUrl: 'https://example.test/api', token: '', modelId: 'model' }
  installEngineHost({ cfg: () => cfg, desktopConfig: () => null })
  useTodoAddSupport.setState(useTodoAddSupport.getInitialState(), true)
  usePageStore.setState({ vaultRoot: 'cloud://Notes', vaultSide: 'cloud', vaultRestoreFailed: false })
  useCalendarConfig.setState({ byVault: {} })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(cfg.backendUrl.length)
    calls.push({ method: init.method!, url: path })
    if (path === '/agent/runs') {
      runs.push(JSON.parse(String(init.body)).client_capabilities)
      return json({ runId: 'r' })
    }
    if (path === endpoint + '/capabilities') return capability()
    if (path === endpoint && init.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push(body)
      return submit(body)
    }
    if (init.method === 'GET' && path.startsWith(endpoint + '/')) return lookup()
    throw new Error('Unexpected request')
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  Reflect.deleteProperty(window, 'tangu')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each(['web', 'mobile'])('%s cloud calendar capability', client => {
  it.each([
    ['supported', () => json(support), 'ready'],
    ['absent', () => json({}, 404), 'absent'],
    ['server error', () => json(support, 500), 'unknown'],
    ['offline', () => { throw new Error('Offline') }, 'unknown'],
    ['malformed', () => new Response('{'), 'unknown'],
    ['no command', () => json({ ...support, commands: [] }), 'unknown'],
    ['not ready', () => json({ ...support, ready: false }), 'unknown'],
    ['wrong target', () => json({ ...support, targets: [] }), 'unknown'],
  ] as const)('gates the run and real card button together when %s', async (_label, response, status) => {
    platform(client === 'mobile')
    capability = response
    await probeTodoAdd()
    await startRun(homeTarget(), { sessionId: 's', message: 'Hello' })
    expect(runs[0].includes(actions)).toBe(status === 'ready')
    expect(runs[0]).toContain('intelligent-ui-form.v1')
    expect(runs[0]).not.toContain('widget.v1')
    expect(await probeTodoAdd('s')).toBe(status)
    await render()
    if (status === 'ready') await until(() => !button().disabled && calls.length === 3)
    expect(button().disabled).toBe(status !== 'ready')
    expect(calls.filter(c => c.url.endsWith('/capabilities'))).toEqual([{ method: 'GET', url: endpoint + '/capabilities' }])
    if (status !== 'ready') {
      expect(await addTodos(input)).toMatchObject({ status: 'error' })
      expect(calls).toHaveLength(2)
    }
    expect(posts).toHaveLength(0)
  })
  it('accepts two independent identical sends while discovery is pending', async () => {
    platform(client === 'mobile')
    let answer: ((response: Response) => void) | undefined
    capability = () => new Promise(resolve => { answer = resolve })
    vi.spyOn(runsService, 'testConnection').mockResolvedValue({ ok: true, message: 'ok' })
    const initial = useApp.getState()
    useApp.setState({ activeId: 's', messagesBySession: { s: [] }, runningBySession: {}, subscribeRun: vi.fn(), toast: vi.fn(),
      setActiveId: vi.fn(), refreshSessions: vi.fn(async () => []), refreshAgents: vi.fn(), refreshCloudProjects: vi.fn(),
      refreshSpecialEnabled: vi.fn(), refreshTeams: vi.fn() })
    await useApp.getState().connectOnce(initial.cfg)
    const send = () => useApp.getState().send('Hello', [])
    const both = Promise.all([send(), send()])
    try {
      expect(calls.filter(c => c.url.endsWith('/capabilities'))).toHaveLength(1)
      await until(() => runs.length > 0)
      expect(runs).toHaveLength(2)
      expect(runs.every(caps => !caps.includes(actions))).toBe(true)
    } finally {
      answer?.(json(support))
      if (answer) await probeTodoAdd('s')
      await both
      useApp.setState(initial, true)
    }
    expect(await both).toEqual([true, true])
    expect(runs).toHaveLength(2)
    await startRun(homeTarget(), { sessionId: 's', message: 'Next' })
    expect(runs[2]).toContain(actions)
  })
  it('blocks while restoring a vault and then honors the restored star', async () => {
    platform(client === 'mobile')
    usePageStore.setState({ vaultRoot: null, vaultRestoreFailed: false })
    await render()
    await until(() => useTodoAddSupport.getState().status === 'ready')
    expect(button().disabled).toBe(true)
    expect(await addTodos(input)).toMatchObject({ status: 'error', reason: 'unavailable' })
    await act(async () => {
      useCalendarConfig.setState({ byVault: { '/Notes': { colors: {}, hidden: [], members: {}, defaultDbPath: 'Work.db' } } })
      usePageStore.setState({ vaultRoot: '/Notes' })
    })
    await until(() => !!line()?.includes('星标'))
    expect(button().disabled).toBe(true)
    expect(posts).toHaveLength(0)
  })
  it('disables a card, explains the other star and rechecks it in the executor', async () => {
    const mobile = client === 'mobile'
    platform(mobile)
    const vault = mobile ? '/Notes' : 'cloud://Notes'
    usePageStore.setState({ vaultRoot: vault, vaultSide: mobile ? 'local' : 'cloud' })
    const star = (path: string) => useCalendarConfig.setState({ byVault: { [vault]: { colors: {}, hidden: [], defaultDbPath: path, members: {} } } })
    star('Work.db')
    await render()
    await until(() => !!line())
    expect(button().disabled).toBe(true)
    expect(line()).toContain('星标')
    expect(await addTodos(input)).toEqual({ status: 'error', reason: 'starred' })
    expect(posts).toHaveLength(0)
    await act(async () => star(HUMAN_CAL))
    await until(() => !button().disabled && calls.length === 2)
    expect(line()).toBeFalsy()
  })
})

describe('cloud todo.add', () => {
  it('checks the star again after preparing the request and before posting', async () => {
    const star = vi.spyOn(calendarSettings, 'readCalendarStar').mockResolvedValueOnce(null).mockResolvedValueOnce('Work.db')
    expect(await addTodos(input)).toEqual({ status: 'error', reason: 'starred' })
    expect(star).toHaveBeenCalledTimes(2)
    expect(posts).toHaveLength(0)
    expect(localStorage.length).toBe(0)
  })
  it('reads a cold account mirror without activating calendar sync and never treats a failed read as no star', async () => {
    vi.spyOn(targets, 'accountStorageId').mockReturnValue('account')
    const vault = 'cloud://Notes'
    const owner = createHash('sha256').update('account').digest('hex').slice(0, 32)
    const key = calendarMirrorKey(owner, vault)
    const cfg = { colors: {}, hidden: [], members: {}, defaultDbPath: 'Work.db', owner }
    localStorage.setItem(key, JSON.stringify({ [vault]: cfg }))
    expect(await addTodos(input)).toEqual({ status: 'error', reason: 'starred' })
    localStorage.setItem(key, '{')
    expect(await addTodos(input)).toEqual({ status: 'error', reason: 'unavailable' })
    expect(localStorage.getItem(key)).toBe('{')
    expect(calls).toEqual([{ method: 'GET', url: endpoint + '/capabilities' }])
  })
  it('does not probe the cloud command on a desktop or projected device', async () => {
    for (const tangu of [{}, { cloudWeb: true, unitPage: true }]) {
      Object.assign(window, { tangu })
      await startRun(homeTarget(), { sessionId: 's', message: 'Hello' })
      expect(await probeTodoAdd('s')).toBe('unknown')
    }
    expect(runs[0]).toContain(actions)
    expect(runs[1]).not.toContain(actions)
    expect(calls.map(c => c.url)).toEqual(['/agent/runs', '/agent/runs'])
  })
  it('sends the source ids and the desktop row ids, a local day and no target or labels, then replays by GET alone', async () => {
    await render()
    await until(() => calls.length === 2 && !button().disabled)
    expect(calls.every(c => c.method === 'GET')).toBe(true)
    expect(localStorage.length).toBe(0)
    await press()
    await until(() => !!line()?.includes('已加进'))
    const body = posts[0]
    expect(body.idempotencyKey).toMatch(KEY)
    const rows = await Promise.all(items.map(async i => ({ itemId: i.itemId, rowId: await todoRowId(identity, i.id) })))
    expect(body).toEqual({ ...source, v: 1, idempotencyKey: body.idempotencyKey, day: fmtStamp(startOfDay(new Date()), true),
      items: rows.sort((a, b) => a.rowId < b.rowId ? -1 : 1) })
    expect(calls[1].url).toBe(endpoint + '/' + body.idempotencyKey)
    expect(line()).toContain('我的日历')
    await act(async () => root.render(null))
    lookup = () => json({ status: 'done', result: success(body) })
    const before = calls.length
    await render()
    await until(() => !!line()?.includes('2 条待办'))
    expect(calls.slice(before)).toEqual([{ method: 'GET', url: endpoint + '/' + body.idempotencyKey }])
    expect(posts).toHaveLength(1)
  })
  it('canonicalizes item order in both the key and body and separates dates, cards and row sets', async () => {
    const dated = { ...input, date: '2026-12-25' }
    await addTodos(dated)
    await addTodos({ ...dated, items: [...items].reverse() })
    await addTodos({ ...dated, date: '2026-12-26' })
    await addTodos({ ...dated, identity: 'other' })
    await addTodos({ ...dated, items: [items[0]] })
    expect(posts[0]).toEqual(posts[1])
    expect(posts[0].day).toBe('2026-12-25')
    expect(new Set(posts.map(p => p.idempotencyKey))).toHaveLength(4)
    expect(posts.every(p => KEY.test(p.idempotencyKey))).toBe(true)
  })
  it.each(['unknown', '500', 'timeout', 'bad JSON'])('checks once with the same key after %s and preserves it on retry across midnight', async mode => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 12, 23, 59))
    submit = () => {
      if (mode === 'timeout') throw new DOMException('Timed out', 'TimeoutError')
      if (mode === 'bad JSON') return new Response('{')
      return json({ status: 'unknown' }, mode === '500' ? 500 : 200)
    }
    lookup = () => json({ status: 'pending' })
    expect(await addTodos(input)).toMatchObject({ status: 'unknown' })
    expect(posts).toHaveLength(1)
    const first = posts[0]
    expect(first.day).toBe('2026-12-12')
    expect(calls.slice(1)).toEqual([{ method: 'POST', url: endpoint }, { method: 'GET', url: endpoint + '/' + first.idempotencyKey }])
    vi.setSystemTime(new Date(2026, 11, 13, 0, 1))
    expect(await probeTodos({ ...input, itemIds: [] })).toEqual({ status: 'unknown', receiptKey: first.idempotencyKey })
    expect(calls.at(-1)?.url).toBe(endpoint + '/' + first.idempotencyKey)
    lookup = () => json({ status: 'done', result: success(first) })
    expect(await addTodos(input)).toMatchObject({ status: 'success', added: 2 })
    expect(posts).toEqual([first, first])
    expect(calls.at(-1)?.url).toBe(endpoint + '/' + first.idempotencyKey)
  })
  it('shows pending after a lost answer, reopens without POST and checks again without saving', async () => {
    await render()
    await until(() => calls.length === 2 && !button().disabled)
    submit = () => json({ status: 'unknown' }, 500)
    lookup = () => json({ status: 'pending' })
    await press()
    await until(() => !!line()?.includes('上一次结果还不确定'))
    await act(async () => root.render(null))
    await render()
    await until(() => !!line()?.includes('上一次结果还不确定'))
    lookup = () => json({ status: 'done', result: success(posts[0]) })
    await act(async () => host.querySelector<HTMLButtonElement>('.iui-action-result button')!.click())
    await until(() => !!line()?.includes('2 条待办'))
    expect(posts).toHaveLength(1)
    expect(calls.slice(3)).toEqual(Array(3).fill({ method: 'GET', url: endpoint + '/' + posts[0].idempotencyKey }))
  })
  it('keeps the original request locked after timeout and 404 none, including a delayed replay', async () => {
    submit = () => { throw new DOMException('Timed out', 'TimeoutError') }
    await render()
    await until(() => !button().disabled)
    await press()
    await until(() => !!line()?.includes('上一次结果还不确定'))
    await act(async () => host.querySelector<HTMLButtonElement>('.iui-action-result button')!.click())
    await until(() => !!line()?.includes('上一次结果还不确定'))
    expect(line()).not.toContain('没有存上')
    await act(async () => root.render(null))
    let answer!: (response: Response) => void
    lookup = () => new Promise(resolve => { answer = resolve })
    await render()
    await until(() => !!answer)
    expect(button().disabled).toBe(true)
    await press()
    expect(posts).toHaveLength(1)
    answer(json({ status: 'none' }, 404))
    await until(() => !!line()?.includes('上一次结果还不确定'))
    lookup = () => json({ status: 'none' }, 404)
    const first = posts[0]
    const checkbox = host.querySelector<HTMLInputElement>('.iui-checklist input')!
    await act(async () => checkbox.click())
    await press()
    await until(() => !!line()?.includes('上一次结果还不确定'))
    expect(posts).toHaveLength(1)
    await act(async () => checkbox.click())
    expect(await addTodos({ ...input, items: items.slice(1) })).toEqual({ status: 'unknown', receiptKey: first.idempotencyKey })
    expect(posts).toHaveLength(1)
    submit = body => json(success(body))
    await press()
    await until(() => !!line()?.includes('已加进'))
    expect(posts).toEqual([first, first])
  })
  it('retains the last key of a legacy receipt when the server has no record yet', async () => {
    submit = () => json({ status: 'none' }, 404)
    expect(await addTodos(input)).toMatchObject({ status: 'unknown' })
    const key = Object.keys(localStorage).find(k => k.startsWith('forsion_iui_todo_cloud:'))!
    const record = JSON.parse(localStorage.getItem(key)!)
    expect(record.pending).toEqual(posts[0])
    delete record.pending
    localStorage.setItem(key, JSON.stringify(record))
    expect(await probeTodos({ ...input, itemIds: [] })).toEqual({ status: 'unknown', receiptKey: record.last })
    expect(await addTodos({ ...input, items: items.slice(1) })).toEqual({ status: 'unknown', receiptKey: record.last })
    expect(posts).toHaveLength(1)
  })
  it('blocks changed selections from another button until the pending key is confirmed', async () => {
    submit = () => json({ status: 'unknown' })
    lookup = () => json({ status: 'unknown' })
    const first = await addTodos(input)
    if (first.status !== 'unknown' || !first.receiptKey) throw new Error('Expected an uncertain write')
    const receiptKey = first.receiptKey
    const other = { ...input, items: items.slice(1) }
    expect(await addTodos({ ...other, receiptKey })).toEqual(first)
    expect(posts).toHaveLength(1)
    submit = body => json(success(body))
    expect(await addTodos(other)).toEqual(first)
    expect(posts).toHaveLength(1)
    lookup = () => json({ status: 'done', result: success(posts[0]) })
    expect(await probeTodos({ ...input, itemIds: [], receiptKey })).toMatchObject({ status: 'found', found: 2 })
    expect(calls.at(-1)).toEqual({ method: 'GET', url: endpoint + '/' + receiptKey })
    await addTodos(other)
    expect(posts[1].idempotencyKey).not.toBe(receiptKey)
  })
  it('does not claim success for a wrong receipt and surfaces the stored error on replay', async () => {
    submit = body => json({ ...success(body), rowIds: ['wrong', 'other'] })
    lookup = () => json({ status: 'none' }, 404)
    expect(await addTodos(input)).toMatchObject({ status: 'unknown' })
    lookup = () => json({ status: 'error', result: { status: 'error', reason: 'no-target', error: 'IUI_NO_TARGET' } })
    await render()
    await until(() => !!line())
    expect(line()).toContain('没有能写入待办的日历')
    expect(posts).toHaveLength(1)
    submit = body => json(success(body))
    await act(async () => host.querySelector<HTMLInputElement>('.iui-checklist input')!.click())
    await press()
    await until(() => posts.length === 2)
    expect(posts[1].items).toHaveLength(1)
    expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey)
    await until(() => !!line()?.includes('已加进'))
  })
  it.each([429, 503, 409, 422])('keeps an earlier timeout locked when the same-key retry returns %i', async code => {
    submit = () => { throw new DOMException('Timed out', 'TimeoutError') }
    expect(await addTodos(input)).toMatchObject({ status: 'unknown' })
    const first = posts[0]
    submit = () => json({ error: code === 422 ? 'IUI_NO_TARGET' : 'BUSY' }, code)
    expect(await addTodos(input)).toMatchObject({ status: 'error' })
    const changed = { ...input, items: items.slice(1) }
    expect(await addTodos(changed)).toEqual({ status: 'unknown', receiptKey: first.idempotencyKey })
    expect(posts).toEqual([first, first])
    lookup = () => json({ status: 'done', result: success(first) })
    expect(await probeTodos({ ...changed, itemIds: [] })).toMatchObject({ status: 'found', found: 2 })
    expect(calls.at(-1)?.url).toBe(endpoint + '/' + first.idempotencyKey)
    submit = body => json(success(body))
    expect(await addTodos(changed)).toMatchObject({ status: 'success' })
    expect(posts[2].idempotencyKey).not.toBe(first.idempotencyKey)
  })
  it.each(['automatic', 'manual'] as const)('unlocks on a terminal failure from the original key during %s lookup', async mode => {
    submit = () => { throw new TypeError('Offline') }
    const failed = () => json({ status: 'error', result: { status: 'error', reason: 'failed', error: 'HUMAN_CALENDAR_TOO_LARGE' } })
    if (mode === 'automatic') lookup = failed
    const initial = await addTodos(input)
    const key = posts[0].idempotencyKey
    const changed = { ...input, items: items.slice(1) }
    if (mode === 'manual') {
      expect(initial).toEqual({ status: 'unknown', receiptKey: key })
      lookup = failed
      expect(await probeTodos({ ...changed, itemIds: [], receiptKey: key })).toEqual({ status: 'error', reason: 'too-large' })
    } else {
      expect(initial).toEqual({ status: 'error', reason: 'too-large' })
    }
    expect(calls.at(-1)).toEqual({ method: 'GET', url: endpoint + '/' + key })
    submit = body => json(success(body))
    expect(await addTodos(changed)).toMatchObject({ status: 'success', added: 1 })
    expect(posts[1].idempotencyKey).not.toBe(key)
  })
  it('does not release the current selection for an older key or a mismatched success receipt', async () => {
    await addTodos(input)
    const first = posts[0]
    const changed = { ...input, items: items.slice(1) }
    submit = () => json({ status: 'unknown' })
    lookup = () => json({ status: 'done', result: success(first) })
    expect(await addTodos(changed)).toMatchObject({ status: 'unknown' })
    const pending = { status: 'unknown', receiptKey: posts[1].idempotencyKey }
    expect(await probeTodos({ ...changed, itemIds: [] })).toEqual(pending)
    lookup = () => json({ status: 'error', result: { status: 'no-target' } })
    expect(await probeTodos({ ...input, itemIds: [], receiptKey: first.idempotencyKey })).toEqual({ status: 'error', reason: 'no-target' })
    expect(await addTodos(input)).toEqual(pending)
    expect(posts).toHaveLength(2)
  })
  it.each([
    [400, 'IUI_INVALID_REQUEST', 'invalid'], [404, 'IUI_CALL_NOT_FOUND', 'not-found'], [409, 'IDEMPOTENCY_CONFLICT', 'conflict'],
    [413, 'HUMAN_CALENDAR_TOO_LARGE', 'too-large'], [422, 'IUI_CALL_AMBIGUOUS', 'ambiguous'], [422, 'IUI_NO_TARGET', 'no-target'],
    [403, 'FORBIDDEN', 'denied'], [429, 'RATE_LIMITED', 'busy'], [503, 'BUSY', 'busy'],
  ] as const)('reports %s %s without automatic retries', async (code, error, reason) => {
    submit = () => json({ error }, code)
    expect(await addTodos(input)).toEqual({ status: 'error', reason })
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST'])
    expect(await addTodos({ ...input, items: items.slice(1) })).toEqual({ status: 'unknown', receiptKey: posts[0].idempotencyKey })
    submit = body => json(success(body))
    expect(await addTodos(input)).toMatchObject({ status: 'success' })
    expect(posts[1]).toEqual(posts[0])
  })
  it('does not choose a source id for a merged checklist row', async () => {
    const first = doc.blocks[0].items[0]
    await render({ ...doc, blocks: [{ ...doc.blocks[0], items: [first, { ...first, id: 'other' }] }, doc.blocks[1]] })
    await until(() => !!line())
    expect(button().disabled).toBe(true)
    expect(line()).toContain('合并')
    expect(posts).toHaveLength(0)
  })
  it('refuses to replace a damaged local receipt', async () => {
    await addTodos(input)
    const key = Object.keys(localStorage).find(k => k.startsWith('forsion_iui_todo_cloud:'))!
    localStorage.setItem(key, '{')
    expect(await addTodos(input)).toMatchObject({ status: 'error', reason: 'unavailable' })
    expect(localStorage.getItem(key)).toBe('{')
    expect(posts).toHaveLength(1)
  })
})
