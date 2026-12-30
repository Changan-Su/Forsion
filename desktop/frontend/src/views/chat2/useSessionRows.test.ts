// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useApp } from '../../stores/appStore'
import { useSessionAttention, useSoloStatus } from '../../stores/attentionStore'
import { useDmTopics } from './dm'
import '../../tangu/store/standalone'
import type { SessionRecord, UiMessage } from '../../types'
import { useBtw } from './btwStore'
import { ForkBlock, ForkScope } from './ChildSessions'
import { modeRenderOf, useModeTerms, useSessionModeId } from './useModeRender'
import { useSessionCwd } from './WebCards'
import type { SidebarPaneProps } from './SidebarPane'

const initial = useApp.getState()
const btw = useBtw.getState()
let root: ReturnType<typeof createRoot>, host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(host = document.createElement('div'))
  useBtw.setState({ saved: { active: [] } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  useBtw.setState(btw, true)
  useApp.setState(initial, true)
  vi.unstubAllGlobals()
})

it('shares session lookups between messages and keeps archived paths out of file cards', async () => {
  let reads = 0
  const other = { get id() { reads++; return 'other' } } as SessionRecord
  const row = { id: 'active', mode: 'team', project_path: '/a' } as SessionRecord
  function Message() {
    return h('div', null, useSessionModeId('active'), useSessionCwd('active'))
  }
  useApp.setState({ sessions: [other, row, { ...row, project_path: '/duplicate' }] })
  await act(async () => root.render(Array.from({ length: 12 }, (_, key) => h(Message, { key }))))
  expect(host.textContent).toBe('team/a'.repeat(12))
  reads = 0
  await act(async () => useApp.setState({ runningBySession: { other: 'run' } }))
  expect(reads).toBe(0)
  await act(async () => useApp.setState({ sessions: [other], archivedSessions: [row] }))
  expect(host.textContent).toBe('team'.repeat(12))
  await act(async () => useApp.setState({ sessions: [{ ...row, mode: 'direct', project_path: '/b' }] }))
  expect(host.textContent).toBe('direct/b'.repeat(12))
})

it('unrelated term lookups do not redraw ordinary messages or other plugin sessions', async () => {
  const renders = { a: 0, b: 0, ordinary: 0 }
  const plugin = { ...modeRenderOf('task'), prose: new Set(['terms']), terms: async (sid: string) => [{ term: sid }] }
  function Message({ id }: { id: keyof typeof renders }) {
    renders[id]++
    const terms = useModeTerms(id === 'ordinary' ? null : id, plugin, 0)
    return terms?.[0]?.term ?? '-'
  }
  const a = h(Message, { key: 'a', id: 'a' })
  const ordinary = h(Message, { key: 'ordinary', id: 'ordinary' })
  await act(async () => root.render([a, ordinary]))
  await act(async () => root.render([a, ordinary, h(Message, { key: 'b', id: 'b' })]))
  expect(host.textContent).toBe('a-b')
  expect(renders).toEqual({ a: 2, ordinary: 1, b: 2 })
})

it('empty fork blocks skip background messages but show new branches in creation order', async () => {
  let reads = 0
  const background = { get approvals() { reads++; return [] } } as unknown as UiMessage
  useApp.setState({ runningBySession: { other: 'run' }, messagesBySession: { other: [background] } })
  const view = (hideBranches: boolean) => h(ForkScope.Provider, { value: { inline: true, hideBranches } },
    h(ForkBlock, { sessionId: 'active', messageId: 'm', childIds: [] }))
  await act(async () => root.render(view(false)))
  expect(reads).toBe(0)
  const branch = (id: string) => ({ id, title: id, fork_message_id: 'm', created_at: id }) as SessionRecord
  await act(async () => useApp.setState({ sessions: [branch('b'), branch('a')], runningBySession: { a: '1', b: '2' } }))
  expect(Array.from(host.querySelectorAll('[data-branch-session]'), el => el.getAttribute('data-branch-session'))).toEqual(['a', 'b'])
  await act(async () => root.render(view(true)))
  expect(host.childElementCount).toBe(0)
  await act(async () => root.render(view(false)))
  expect(host.querySelector('[data-forks="2"]')).toBeTruthy()
  await act(async () => useApp.setState({ sessions: [] }))
  expect(host.childElementCount).toBe(0)
})

it('checks pending prompts once for a store update and only redraws relevant badges', async () => {
  let reads = 0, disabled = 0
  const background = { get approvals() { reads++; return undefined } } as unknown as UiMessage
  useApp.setState({ runningBySession: { job: 'run' }, messagesBySession: { job: [background] } })
  function Badge() {
    return String(useSessionAttention().get('job')?.n ?? 0)
  }
  function Inactive() {
    useDmTopics(null)
    useSoloStatus(false)
    disabled++
    return null
  }
  await act(async () => root.render([h(Inactive, { key: 'off' }), ...[1, 2, 3].map(key => h(Badge, { key }))]))
  reads = 0
  await act(async () => useApp.setState({ sessions: [] }))
  expect(reads).toBe(1)
  const prompt = { approvals: [{ status: 'pending' }] } as unknown as UiMessage
  await act(async () => useApp.setState({ messagesBySession: { job: [prompt] } }))
  expect(host.textContent).toBe('111')
  await act(async () => useApp.setState({ runningBySession: {} }))
  expect(host.textContent).toBe('000')
  expect(disabled).toBe(1)
})

it('shares sidebar lookups while keeping archived sources and the first matching project alias', async () => {
  const polling = vi.spyOn(await import('./processStore'), 'useProcessPolling').mockImplementation(() => {})
  try {
    const { SidebarPane } = await import('./SidebarPane')
    let reads = 0, aliasReads = 0
    const archived = (title: string) => [
      { get id() { reads++; return 'unrelated' } }, { id: 'parent', title },
    ] as SessionRecord[]
    const sessions = Array.from({ length: 20 }, (_, i) => ({
      id: String(i), project_path: 'old', title: String(i), parent_session_id: i < 4 ? 'parent' : null,
    } as SessionRecord))
    const props: Partial<SidebarPaneProps> = {
      flat: true, sessions, runningIds: new Set(), unreadIds: new Set(),
      allSessions: [...sessions, { id: 'parent', title: 'duplicate' } as SessionRecord],
      workspaces: [
        { kind: 'local', key: 'new', name: 'New', path: 'new', system: true, get sessionKeys() { aliasReads++; return ['old'] } },
        { kind: 'local', key: 'old', name: 'Old', path: 'old', system: true },
      ],
      onSelect: vi.fn(), onEnterWorkspace: vi.fn(), archivedSessions: archived('original'),
    }
    const show = (activeId: string) => act(async () => root.render(h(SidebarPane, { ...props, activeId } as SidebarPaneProps)))
    await show('4')
    expect(host.querySelectorAll('[data-sel-id]')).toHaveLength(20)
    expect(host.querySelector('.t2s-branch-source')?.textContent).toContain('original')
    expect(reads).toBe(1)
    await act(async () => host.querySelector<HTMLElement>('[data-sel-id="6"]')!.click())
    await show('6')
    expect(props.onSelect).toHaveBeenCalledWith('6', undefined)
    expect(props.onEnterWorkspace).toHaveBeenCalledWith('new')
    expect(host.querySelector('.active')?.getAttribute('data-sel-id')).toBe('6')
    expect([reads, aliasReads, polling.mock.calls.length]).toEqual([1, 1, 20])
    props.archivedSessions = archived('renamed')
    await show('6')
    expect(host.querySelector('.t2s-branch-path button')?.textContent).toBe('renamed')
    expect(reads).toBe(2)
    props.sessions = sessions.slice(4)
    props.archivedSessions = archived('unused')
    await show('6')
    expect(reads).toBe(2)
  } finally { polling.mockRestore() }
})

it('redraws just the switched rows and keeps other rows interactive with current callbacks and status', async () => {
  const polling = vi.spyOn(await import('./processStore'), 'useProcessPolling').mockImplementation(() => {})
  const row = vi.spyOn(await import('../../components/SidebarRow'), 'SidebarRow')
  const tree = vi.spyOn(await import('./sessionTree'), 'nestSessions')
  try {
    const { SidebarPane } = await import('./SidebarPane')
    const sessions = ['a', 'b', 'c', 'child'].map((id) => ({
      id, title: id, project_path: '/p', parent_session_id: id === 'child' ? 'c' : null,
    } as SessionRecord))
    const props = {
      sessions, archivedSessions: [], runningIds: new Set(), unreadIds: new Set(), onSelect: vi.fn(),
      workspaces: [{ kind: 'local', key: '/p', name: 'Project', path: '/p', system: true }],
    } as unknown as SidebarPaneProps
    const show = (activeId: string) => act(async () => root.render(h(SidebarPane, { ...props, activeId })))
    const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click())
    await show('a')
    expect(row).toHaveBeenCalledTimes(4)
    row.mockClear()
    tree.mockClear()
    props.onSelect = vi.fn()
    await show('b')
    expect(row.mock.calls.map(([r]) => r.selId)).toEqual(['a', 'b'])
    expect(tree).not.toHaveBeenCalled()
    await click('[data-sel-id="c"]')
    expect(props.onSelect).toHaveBeenCalledWith('c', undefined)
    props.attentionIds = new Map([['child', { n: 2, localOnly: false }]])
    await show('c')
    expect(host.querySelector('[data-sel-id="child"] [data-attention="2"]')).toBeTruthy()
    await click('[data-sel-id="c"] .t2s-kids')
    expect(host.querySelector('[data-sel-id="c"] .wait')).toBeTruthy()
    await click('[data-sel-id="c"] .t2s-lead-chev')
    expect(host.querySelector('[data-sel-id="child"] [data-attention="2"]')).toBeTruthy()
  } finally {
    localStorage.removeItem('forsion_tangu_collapsed_parents')
    polling.mockRestore()
    row.mockRestore()
    tree.mockRestore()
  }
})

it('keeps unchanged row times across switches and refreshes on local day and locale changes', async () => {
  const polling = vi.spyOn(await import('./processStore'), 'useProcessPolling').mockImplementation(() => {})
  const time = vi.spyOn(await import('../../format/time'), 'formatRowTime')
  const { setLocaleGlobal } = await import('../../i18n')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 4, 8, 23, 59).getTime())
  try {
    const { SidebarPane } = await import('./SidebarPane')
    const props = {
      flat: true, archivedSessions: [], runningIds: new Set(), unreadIds: new Set(),
      sessions: ['a', 'b', 'c'].map((id) => ({ id, project_path: '/p', updated_at: '2026-05-08T14:35:00' })),
      workspaces: [{ kind: 'local', key: '/p', name: 'Project', path: '/p', system: true }],
    } as unknown as SidebarPaneProps
    const show = (activeId: string) => act(async () => root.render(h(SidebarPane, { ...props, activeId })))
    const unchanged = () => host.querySelector('[data-sel-id="c"] .t2s-srow-time')?.textContent
    await show('a')
    expect(unchanged()).toBe('14:35')
    time.mockClear()
    await show('b')
    expect(time).toHaveBeenCalledTimes(2)
    clock.mockReturnValue(new Date(2026, 4, 9, 0, 1).getTime())
    await show('b')
    expect(unchanged()).toBe('昨天')
    setLocaleGlobal('en')
    await show('b')
    expect(unchanged()).toBe('yesterday')
  } finally {
    clock.mockRestore()
    setLocaleGlobal('zh')
    time.mockRestore()
    polling.mockRestore()
  }
})
