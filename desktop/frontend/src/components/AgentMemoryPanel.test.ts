// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMemoryPanel } from './AgentMemoryPanel'
import * as api from '../services/backendService'
import type { AgentMemorySnapshot } from '../services/backendService'
import { homeTarget, installEngineHost } from '../services/engine/targets'

vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string, p?: { name?: string }) => (key === 'agentMemory.pluginSource' ? `${key}:${p?.name}` : key) }) }))
vi.mock('../services/backendService', () => ({
  getAgentMemorySnapshot: vi.fn(), putAgentMemory: vi.fn(), mutateAgentMemoryEntry: vi.fn(), listAgentMemoryRevisions: vi.fn(), restoreAgentMemory: vi.fn(),
  getAgentMemoryDream: vi.fn(), configureAgentMemoryDream: vi.fn(), startAgentMemoryDream: vi.fn(), cancelAgentMemoryDream: vi.fn(),
  forgetAgentMemorySource: vi.fn(),
}))
// 遗忘理由行(FeedbackReasons)只在勾「附上原文」/ 发原文时读 store;真 store 会把 syncSetup → pluginStore 整条链拉进来,这里只给它要的两样
// 插件 store 只给显示名:真 store 会拉进整条插件依赖链
vi.mock('../amadeus/plugins/pluginStore', () => {
  const state = { plugins: [{ id: 'forsion-study', name: '学习', nameEn: 'Study' }] }
  return { usePluginStore: (pick: (s: typeof state) => unknown) => pick(state) }
})
// useApp 既当 hook 用(面板读 pluginModes 给插件来源认名字),也用 getState
vi.mock('../stores/appStore', () => {
  const state = { authInfo: null, toast: () => {}, pluginModes: [{ id: 'plugin:forsion-study/tutor', plugin: 'forsion-study', mode: 'tutor', name: { zh: '导师', en: 'Tutor' } }], refreshPluginModes: async () => {} }
  return { useApp: Object.assign((pick: (s: typeof state) => unknown) => pick(state), { getState: () => state }) }
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const snapshot = (content = 'Agent A fact', version = 'v1'): AgentMemorySnapshot => ({ version, content, updatedAt: 1000, tombstones: [],
  entries: [{ id: 'fact-1', content, source: { kind: 'explicit', messageId: 'source-1' }, evidenceIds: ['source-1'], createdAt: 1000, updatedAt: 1000 }] })
const dream = { config: { enabled: false, modelId: '', timeoutMs: 60_000, maxOutputTokens: 4096, intervalHours: 6 }, status: { state: 'idle' as const, running: false }, candidates: 0 }
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  vi.mocked(api.getAgentMemorySnapshot).mockResolvedValue(snapshot())
  vi.mocked(api.getAgentMemoryDream).mockResolvedValue(dream)
  vi.mocked(api.listAgentMemoryRevisions).mockResolvedValue([])
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const cfg = { backendUrl: 'http://backend-a', token: 'account-a' } as any
// P1-K6 S3:面板的请求走 homeTarget()(活目标现读宿主 cfg)—— 宿主 cfg 就是渲染时传进来的那份(生产里两者同源:store.cfg)
let hostCfg = cfg
installEngineHost({ cfg: () => hostCfg, desktopConfig: () => null })
async function render(slug = 'alpha', config = cfg) {
  hostCfg = config
  await act(async () => root.render(React.createElement(AgentMemoryPanel, { slug, cfg: config })))
}
/** 某次服务调用实际带出去的令牌(目标的鉴权头现读)。 */
async function tokenOf(target: unknown): Promise<string> {
  expect(target).toBe(homeTarget())
  return ((await (target as ReturnType<typeof homeTarget>).headers()).Authorization || '').replace(/^Bearer /, '')
}
function button(key: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((element) => element.textContent?.trim() === key)
  expect(found, `missing ${key}`).toBeTruthy(); return found!
}
async function click(key: string) { await act(async () => button(key).click()) }
async function setText(label: string, value: string) {
  const textarea = host.querySelector(`textarea[aria-label="${label}"]`) as HTMLTextAreaElement
  expect(textarea).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
describe('Agent memory management', () => {
  it('discloses explicit shared-default scope and the non-erasure meaning of forgetting', async () => {
    await act(async () => root.render(React.createElement(AgentMemoryPanel, { slug: 'alpha', cfg, shareDefaultMemory: true })))
    expect(host.textContent).toContain('agentMemory.sharedHint')
    expect(host.textContent).not.toContain('agentMemory.dreamHint')
    expect(host.textContent).toContain('agentMemory.forgetHint')
  })
  it('late responses from a previous Agent/backend/account cannot paint or enable writes in the new identity', async () => {
    const old = deferred<AgentMemorySnapshot>()
    vi.mocked(api.getAgentMemorySnapshot).mockReturnValueOnce(old.promise)
    await render()
    await render('beta', { ...cfg, backendUrl: 'http://backend-b', token: 'account-b' })
    expect(host.querySelector('[data-agent-slug="beta"]')).toBeTruthy()
    await act(async () => old.resolve(snapshot('OLD_ACCOUNT_SECRET')))
    expect(host.textContent).not.toContain('OLD_ACCOUNT_SECRET')
    await click('agentMemory.forget')
    await click('reason.memorySkip')
    const call = vi.mocked(api.mutateAgentMemoryEntry).mock.calls.at(-1)!
    expect(await tokenOf(call[0])).toBe('account-b')
    expect(call.slice(1)).toEqual(['beta', { action: 'forget', id: 'fact-1', expectedVersion: 'v1' }])
  })
  it('plugin sources: counts come from the engine (details too), cloud hides the button, partial and shared-memory replies are told apart', async () => {
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValueOnce({ ...snapshot(), pluginSources: { 'p.0123456789ab': 3 } })
    vi.mocked(api.forgetAgentMemorySource).mockResolvedValueOnce({ ...snapshot(), removed: 2, failed: 1, candidates: 0, pluginSources: {} })
    await render()
    expect(host.querySelector('[data-plugin-source="p.0123456789ab"]')).toBeTruthy()
    await click('agentMemory.pluginSourceClear')
    expect(vi.mocked(api.forgetAgentMemorySource).mock.calls.at(-1)!.slice(1)).toEqual(['alpha', 'p.0123456789ab'])
    expect(host.querySelector('[role="status"]')?.textContent).toBe('agentMemory.pluginSourcePartial')
    expect(host.querySelector('[data-plugin-source]')).toBeNull()
    // 409 SHARED_MEMORY 给它自己的文案,不说成「别处刚改过」
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValueOnce({ ...snapshot('x', 'v2'), pluginSources: { 'p.0123456789ab': 1 } })
    vi.mocked(api.forgetAgentMemorySource).mockRejectedValueOnce(Object.assign(new Error('shared'), { status: 409, code: 'SHARED_MEMORY' }))
    await render('beta')
    await click('agentMemory.pluginSourceClear')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('agentMemory.pluginSourceShared')
    // 云端快照不给清理按钮
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValueOnce({ ...snapshot('y', 'v3'), cloud: true, pluginSources: { 'p.0123456789ab': 1 } })
    await render('gamma')
    expect(host.querySelector('[data-plugin-source]')).toBeNull()
  })
  it('plugin sources: the title is the plugin display name, and the clear row survives an edit reply', async () => {
    const { createHash } = await import('node:crypto')
    const study = 'p.' + createHash('sha256').update('forsion-study').digest('hex').slice(0, 12)
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValueOnce({ ...snapshot(), pluginSources: { [study]: 2 } })
    vi.mocked(api.mutateAgentMemoryEntry).mockResolvedValueOnce({ ...snapshot('', 'v2'), entries: [], pluginSources: { [study]: 2 } })
    await render()
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(host.querySelector(`[data-plugin-source="${study}"] span`)?.textContent).toBe('agentMemory.pluginSource:学习')
    await click('agentMemory.forget')
    await click('reason.memorySkip')
    expect(host.querySelector(`[data-plugin-source="${study}"]`)).toBeTruthy()
  })
  it('cloud (web / phone) edits the synced memory; no Dream error, no version history', async () => {
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValueOnce({ ...snapshot('Likes tea', '3:h3'), cloud: true })
    vi.mocked(api.getAgentMemoryDream).mockRejectedValueOnce(new Error('Local Agent memory maintenance is unavailable on this backend'))
    vi.mocked(api.mutateAgentMemoryEntry).mockResolvedValueOnce({ ...snapshot('', '4:h4'), entries: [], cloud: true })
    await render()
    expect(host.textContent).toContain('Likes tea')
    expect(host.textContent).toContain('agentMemory.cloudHint')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).not.toContain('agentMemory.revisions')
    expect(host.querySelector('textarea[aria-label="agentMemory.document"]')).toBeTruthy()
    await click('agentMemory.forget')
    await click('reason.memorySkip')
    expect(vi.mocked(api.mutateAgentMemoryEntry).mock.calls.at(-1)!.slice(1)).toEqual(['alpha', { action: 'forget', id: 'fact-1', expectedVersion: '3:h3' }])
  })
  it('read failures are visible and never become editable empty memory', async () => {
    vi.mocked(api.getAgentMemorySnapshot).mockRejectedValueOnce(new Error('EIO: storage unavailable'))
    await render()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('EIO')
    expect(host.querySelector('textarea[aria-label="agentMemory.document"]')).toBeNull()
    expect(api.putAgentMemory).not.toHaveBeenCalled()
    await click('agentMemory.reload')
    expect(host.querySelector('textarea[aria-label="agentMemory.document"]')).toBeTruthy()
  })
  it('a 409 preserves the raw draft and its original version; refresh exposes the newer version without replacing it', async () => {
    vi.mocked(api.putAgentMemory).mockRejectedValue(new Error('409: Memory changed since it was read'))
    await render()
    await setText('agentMemory.document', 'MY_UNSAVED_DRAFT')
    // The raw editor's save button is the last save button when no entry is being edited.
    const saves = [...host.querySelectorAll('button')].filter((element) => element.textContent === 'common.save')
    await act(async () => saves.at(-1)!.click())
    const put = vi.mocked(api.putAgentMemory).mock.calls.at(-1)!
    expect(await tokenOf(put[0])).toBe('account-a')
    expect(put.slice(1)).toEqual(['alpha', 'MY_UNSAVED_DRAFT', 'v1'])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('409')
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValue(snapshot('NEW_SERVER_FACT', 'v2'))
    await click('agentMemory.reload')
    expect((host.querySelector('textarea[aria-label="agentMemory.document"]') as HTMLTextAreaElement).value).toBe('MY_UNSAVED_DRAFT')
    expect(host.textContent).toContain('agentMemory.changed')
  })
  it('rapid duplicate forget clicks issue one versioned write, and a failed write is never shown as saved', async () => {
    const write = deferred<AgentMemorySnapshot>()
    vi.mocked(api.mutateAgentMemoryEntry).mockReturnValue(write.promise)
    await render()
    // 遗忘先开理由行,真正发写的是「直接遗忘」:连点它只发一次
    await click('agentMemory.forget')
    const forget = button('reason.memorySkip')
    await act(async () => { forget.click(); forget.click() })
    expect(api.mutateAgentMemoryEntry).toHaveBeenCalledTimes(1)
    expect(forget.disabled).toBe(true)
    await act(async () => write.reject(new Error('409 conflict')))
    expect(host.textContent).not.toContain('agentMemory.saved')
    expect(host.textContent).toContain('409 conflict')
  })
})

describe('applies-to labels (11-06)', () => {
  const tagged = (): AgentMemorySnapshot => {
    const lines = ['写论文用 LaTeX', '[MacBook Pro] TeX Live 2026', '[Windows] Fluent 截断路径']
    return { version: 'v1', content: lines.join('\n'), updatedAt: 1000, tombstones: [], deviceTags: { self: 'MacBook Pro', os: 'macOS', others: ['Windows desktop'] },
      entries: lines.map((content, i) => ({ id: `f${i}`, content, source: { kind: 'explicit' }, evidenceIds: [], createdAt: 1000, updatedAt: 1000 })) }
  }
  it('shows a small label before tagged entries, edits only the text, and sends the chosen scope on add', async () => {
    vi.mocked(api.getAgentMemorySnapshot).mockResolvedValue(tagged())
    vi.mocked(api.mutateAgentMemoryEntry).mockResolvedValue(tagged())
    await render()
    const chips = [...host.querySelectorAll('.device-scope-chip')].map((c) => [c.textContent, c.getAttribute('data-scope')])
    expect(chips).toEqual([['MacBook Pro', 'self'], ['Windows', 'other']])
    expect(host.querySelector('[data-memory-entry-id="f1"] p')?.textContent).toBe('MacBook ProTeX Live 2026')
    // 编辑框里只有正文:保存时引擎沿用原标签
    const edit = [...host.querySelectorAll('[data-memory-entry-id="f1"] button')].find((b) => b.textContent === 'agentMemory.edit') as HTMLButtonElement
    await act(async () => edit.click())
    expect((host.querySelector('[data-memory-entry-id="f1"] textarea') as HTMLTextAreaElement).value).toBe('TeX Live 2026')
    await click('common.cancel')
    const select = host.querySelector('select.device-scope-select') as HTMLSelectElement
    expect([...select.options].map((o) => o.value)).toEqual(['all', 'this-computer', 'this-os'])
    await act(async () => { select.value = 'this-computer'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await setText('agentMemory.fact', '模板在笔记库')
    await click('agentMemory.add')
    expect(vi.mocked(api.mutateAgentMemoryEntry).mock.calls.at(-1)![2]).toEqual({ action: 'add', fact: '模板在笔记库', expectedVersion: 'v1', appliesTo: 'this-computer' })
  })
  it('has no scope menu where there is no computer (cloud copy / old engine)', async () => {
    await render()
    expect(host.querySelector('select.device-scope-select')).toBeNull()
  })
})
