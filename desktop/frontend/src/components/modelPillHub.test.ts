// @vitest-environment happy-dom
/** 手机上模型药丸点开的合并菜单(ModelPill 的 hub):行、选项页、选中后的落点、原生呈现不了时的回落。 */
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_MENU_MAX_ITEMS, installNativeSheetPresenter, type NativeSheetPayload } from '@lcl/engine'
import { setLocaleGlobal } from '../i18n'
import { installModelPickerPresenter, type ModelPickerRequest } from './modelPickerHost'
import { ModelPill, type ModelPillGroup } from './ModelPill'

const model = (id: string, name: string) => ({ id, name, provider: 'test', source: 'direct' as const })
const GROUPS = [{ label: 'Test', options: [model('a', 'Model A'), model('b', 'Model B')] }] as ModelPillGroup[]
let el: HTMLDivElement
let root: Root
let off: () => void
let seen: NativeSheetPayload[]
let answer: unknown
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] }) // the web menu's edge nudge asks for it
  seen = []; answer = null
  off = installNativeSheetPresenter(async (payload) => { seen.push(payload); if (answer === 'refuse') throw new Error('no host'); return answer })
  el = document.createElement('div'); document.body.append(el); root = createRoot(el)
})
afterEach(async () => { await act(async () => { root.unmount() }); el.remove(); off(); vi.unstubAllGlobals() })

const mount = async (over: Partial<ComponentProps<typeof ModelPill>> = {}) => {
  const fn = { onSelect: vi.fn(), onThinkingChange: vi.fn(), runMode: vi.fn(), runApproval: vi.fn(), onUnavailable: vi.fn() }
  await act(async () => {
    root.render(createElement(ModelPill, {
      modelId: 'a', groups: GROUPS, thinkingLevel: 'medium', onSelect: fn.onSelect, onThinkingChange: fn.onThinkingChange, icon: null,
      // Composer2 的 hub 形状(B2):模式一项 + 审批一项,审批不在模式那一页里
      hub: { title: 'Hub', back: 'Back', onUnavailable: fn.onUnavailable, extra: () => [
        { id: 'mode', label: 'Mode', detail: 'Now', children: [{ items: [{ id: 'plan-mode', label: 'Plan', checked: false, run: fn.runMode }] }] },
        { id: 'approval', label: 'Approval', detail: 'Full access', danger: true, children: [{ title: 'Team note', items: [
          { id: 'approval:readonly', label: 'Ask', detail: 'Ask first', run: fn.runApproval },
          { id: 'approval:full-auto', label: 'Full access', checked: true, danger: true, run: fn.runApproval },
        ] }] },
      ] },
      ...over,
    }))
  })
  return fn
}
const tap = () => act(async () => { (el.querySelector('.model-pill-btn') as HTMLButtonElement).click() })
const rows = () => { const p = seen.at(-1)!; return p.kind === 'menu' ? p.sections.flatMap((s) => s.items) : [] }

describe('model key as one native menu (phone)', () => {
  it('lists model, thinking effort and the caller\'s rows, each with its current value and a page of choices', async () => {
    await mount()
    await tap()
    expect(rows().map((r) => r.id)).toEqual(['field:model', 'field:thinking', 'mode', 'approval'])
    expect([rows()[0].detail, !!rows()[1].detail, rows()[2].detail, rows()[3].detail]).toEqual(['Model A', true, 'Now', 'Full access']) // (the effort's label lives in another module's messages)
    const models = rows()[0].children!.flatMap((s) => s.items)
    expect(models.map((m) => [m.id, m.label, !!m.checked])).toEqual([['model:0:0', 'Model A', true], ['model:0:1', 'Model B', false]])
    expect(rows()[0].search).toBeTruthy()
    expect(el.querySelector('.composer-menu--model')).toBeNull() // the web menu stays shut
    expect(el.querySelector('.model-pill-btn svg.lucide-bot')).toBeNull()
  })
  it('approval is its own first-level row (B2): red when full access, two levels deep, team note on its page', async () => {
    await mount()
    await tap()
    const approval = rows().find((r) => r.id === 'approval')!
    expect(approval.danger).toBe(true)
    const page = approval.children!
    expect(page[0].title).toBe('Team note')
    expect(page.flatMap((s) => s.items).map((i) => [i.id, !!i.checked, !!i.children])).toEqual([['approval:readonly', false, false], ['approval:full-auto', true, false]])
    const mode = rows().find((r) => r.id === 'mode')!.children!.flatMap((s) => s.items)
    expect(mode.some((i) => i.id.startsWith('approval'))).toBe(false)
  })
  it('keeps hosted routing IDs for selection and shows only valid rates, first, in the sheet', async () => {
    const id = 'pr-' + 'a'.repeat(64)
    const hosted = { id, name: 'Hosted', source: 'forsion' as const, description: `external · ${id}` }
    const fn = await mount({ groups: [{ label: 'Test', options: [
      { ...hosted, multiplier: 0.3 },
      { ...hosted, id: 'tagged', multiplier: 2, tags: [{ text: 'new', color: 'blue' }] },
      { ...hosted, id: 'zero', multiplier: 0 },
      { ...hosted, id: 'missing' },
      { ...hosted, id: 'negative', multiplier: -1 },
      { ...hosted, id: 'invalid', multiplier: NaN },
      { ...model('a', 'Direct'), description: 'Custom connection', multiplier: 3 },
    ] }] })
    answer = { id: 'model:0:0' }
    await tap()
    const choices = rows()[0].children!.flatMap(s => s.items)
    expect(choices[0].searchText).toBe(id)
    expect(choices.map(m => m.detail)).toEqual(['0.30x', '2.00x · new', '0.00x', undefined, undefined, undefined, 'Custom connection'])
    expect(fn.onSelect).toHaveBeenCalledWith(id)
  })
  it('distinguishes unnamed entries without showing routing keys in the button or menu', async () => {
    const id = 'pr-' + 'b'.repeat(64)
    const hosted = { id, name: id, source: 'forsion' as const, multiplier: 0.2 }
    const fn = await mount({ modelId: id, groups: [{ label: 'Test', options: [
      hosted, { ...hosted, id: 'missing', name: '  ' }, { ...hosted, id: 'gpt-6', name: 'gpt-6' },
    ] }] })
    expect(el.querySelector('.model-pill-btn')?.getAttribute('aria-label')).toContain('未命名模型 1')
    answer = { id: 'model:0:1' }
    await tap()
    expect(rows()[0].detail).toBe('未命名模型 1')
    const items = rows()[0].children!.flatMap(s => s.items)
    expect(items.map(m => m.label)).toEqual(['未命名模型 1', '未命名模型 2', 'gpt-6'])
    expect(items[0]).toMatchObject({ searchText: id, detail: '0.20x' })
    expect(fn.onSelect).toHaveBeenCalledWith('missing')
  })
  it('omits direct diagnostics but preserves the channel in custom groups and the full key for selection', async () => {
    const code = 'pr-' + 'c'.repeat(48)
    const direct = { ...model('test/my-model', 'my-model'), description: 'test · test/my-model' }
    const fn = await mount({ groups: [
      { label: 'test', options: [direct, model('test/' + code, code)] },
      { label: 'Favorites', options: [{ ...model('test/b', 'B'), description: 'test · test/b' }] },
    ] })
    answer = { id: 'model:0:0' }
    await tap()
    const items = rows()[0].children!.flatMap(s => s.items)
    expect(items.map(m => m.label)).toEqual(['my-model', code, 'B'])
    expect(items.map(m => m.detail)).toEqual([undefined, undefined, 'test'])
    expect(items[0].searchText).toBe(direct.id)
    expect(fn.onSelect).toHaveBeenCalledWith(direct.id)
  })
  it('keeps the hosted rate separate and returns the model ID through the dedicated fallback picker', async () => {
    const hosted = { id: 'pr-test', name: 'Hosted', source: 'forsion' as const, description: 'external · pr-test', multiplier: 1.2 }
    const present = vi.fn(async (_request: ModelPickerRequest) => ({ model: hosted.id }))
    const dispose = installModelPickerPresenter(present)
    try {
      const fn = await mount({ groups: [{ label: 'Test', options: [model('a', 'Direct'), hosted] }], onThinkingChange: undefined })
      answer = 'refuse'
      await tap()
      const request = present.mock.calls[0][0]
      expect(request.theme).toMatchObject({ accentInk: request.theme.accent, surface: expect.stringMatching(/^#[0-9a-f]{8}$/i) })
      const choice = request.fields[0].groups[0].options[1]
      expect(choice).toMatchObject({ value: hosted.id, label: hosted.name, badge: '1.20x' })
      expect(choice.detail).toBeUndefined()
      expect(fn.onSelect).toHaveBeenCalledWith(hosted.id)
    } finally { dispose() }
  })
  it('a pick goes to the same callbacks as the picker; the caller\'s row runs its own handler', async () => {
    const fn = await mount()
    answer = { id: 'model:0:1' }; await tap()
    expect(fn.onSelect).toHaveBeenCalledWith('b')
    answer = { id: 'thinking:0:0' }; await tap()
    expect(fn.onThinkingChange).toHaveBeenCalledTimes(1)
    answer = { id: 'plan-mode' }; await tap()
    expect(fn.runMode).toHaveBeenCalledTimes(1)
    answer = { id: 'approval:readonly' }; await tap()
    expect(fn.runApproval).toHaveBeenCalledTimes(1)
    expect(fn.onUnavailable).not.toHaveBeenCalled()
  })
  it('a second tap before the first is answered withdraws the first: its late answer is not applied', async () => {
    const fn = await mount()
    const pending: Array<{ signal: AbortSignal; answer: (v: unknown) => void }> = []
    off(); off = installNativeSheetPresenter((_p, signal) => new Promise((resolve) => { pending.push({ signal, answer: resolve }) }))
    await tap(); await tap()
    expect(pending.map((p) => p.signal.aborted)).toEqual([true, false])
    await act(async () => { pending[0].answer({ id: 'model:0:1' }) })
    expect(fn.onSelect).not.toHaveBeenCalled()
    await act(async () => { pending[1].answer(null) })
    expect(fn.onUnavailable).not.toHaveBeenCalled()
  })
  it('a host that cannot present it, or a catalog over the native limit, reports "unavailable" instead of dead-ending', async () => {
    const fn = await mount()
    answer = 'refuse'; await tap()
    expect(fn.onUnavailable).toHaveBeenCalledTimes(1)
    expect(el.querySelector('.composer-menu--model')).not.toBeNull() // the same tap goes on to the picker / web menu
    await tap() // (closes it)
    const many = [{ label: 'Test', options: Array.from({ length: NATIVE_MENU_MAX_ITEMS + 1 }, (_, i) => model(`m${i}`, `M ${i}`)) }] as ModelPillGroup[]
    const big = await mount({ groups: many, modelId: 'm0' })
    seen = []; answer = null; await tap()
    expect(seen).toEqual([]) // never sent: it would be refused whole
    expect(big.onUnavailable).toHaveBeenCalledTimes(1)
    expect(el.querySelector('.composer-menu--model')).not.toBeNull() // this tap falls through to the picker / web menu
  })

  it('Fast: a row only for models whose catalog lists it; picking it reaches onFastChange', async () => {
    const onFastChange = vi.fn()
    await mount({ fastTier: '2x speed, increased usage', onFastChange })
    await tap()
    expect(rows().map((r) => r.id)).toEqual(['field:model', 'field:thinking', 'field:speed', 'mode', 'approval'])
    expect(rows()[2].detail).toBe('标准')
    expect(rows()[2].children!.flatMap((x) => x.items).map((o) => o.detail)).toEqual([undefined, '约 2 倍速度，额度消耗更快'])
    answer = { id: 'speed:0:1' }; await tap()
    expect(onFastChange).toHaveBeenCalledWith(true)
  })
})

describe('Fast row in the desktop menu', () => {
  it('shows the catalog speed, toggles through onFastChange, and tags the pill while on', async () => {
    off(); off = () => {} // no native host: the web menu opens
    const onFastChange = vi.fn()
    await mount({ hub: undefined, fastTier: '1.5x speed', fast: false, onFastChange })
    await tap()
    const row = el.querySelector('.cm-fast-row') as HTMLButtonElement
    expect(row.getAttribute('aria-checked')).toBe('false')
    expect(row.textContent).toContain('约 1.5 倍速度')
    await act(async () => { row.click() })
    expect(onFastChange).toHaveBeenCalledWith(true)
    await mount({ hub: undefined, fastTier: '1.5x speed', fast: true, onFastChange })
    expect(el.querySelector('.model-pill-btn')!.textContent).toContain('快速')
    await mount({ hub: undefined, fast: true, onFastChange }) // the model has no Fast tier: no row, no tag
    expect(el.querySelector('.cm-fast-row')).toBeNull()
    expect(el.querySelector('.model-pill-btn')!.textContent).not.toContain('快速')
  })
})

it('warns on a hosted prompt-only model in the phone menu', async () => {
  await mount({ groups: [{ label: 'Cloud', options: [{ id: 'a', name: 'Model A', source: 'forsion', thinkingMode: 'prefix', thinkingLevels: ['off', 'low', 'high'] }] }] })
  await tap()
  expect(rows().find(r => r.id === 'field:thinking')?.label).toBe('仅提示词')
})
