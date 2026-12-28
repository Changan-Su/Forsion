// @vitest-environment happy-dom
/**
 * 模型选择器统一(12-18,方案 A)的防回归:
 *  · 各选择器表面(药丸面板、ModelSelect、资料页字段、群聊临时 Agent、/model 菜单、子会话芯片)渲染出来的文字 / title / aria-label 里
 *    都不能出现云端托管路由 ID `pr-` + 哈希;
 *  · 资料页模型字段:遵守「模型选择」隐藏偏好(当前值被隐藏时仍显示并补在最上面)、锁住的能看不能选、自定义 ID。
 * 菜单 portal 到 document.body,断言查整个 body,不只查挂载点。
 */
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { setLocaleGlobal, translate } from '../i18n'
import { resetUpgradeTiersForTest } from '../services/upgradeTier'
import { saveModelPickerPreferences } from '../modelPickerPreferences'
import { useApp } from '../stores/appStore'
import { installNativeSheetPresenter, type NativeSheetPayload } from '@lcl/engine'
import { installModelPickerPresenter, type ModelPickerRequest } from './modelPickerHost'
import { ModelPill, type ModelPillGroup } from './ModelPill'
import { ModelSelect } from './ModelSelect'
import { GroupChatSetup } from './GroupChatSetup'
import { ProfileModelField } from '../views/profileControls'
import { ModelChip } from '../views/chat2/ChildSessions'
import { modelNameById, modelSlashRows, publicModelName } from './modelDisplayName'
import type { ModelInfo } from '../types'

const HASH = (c: string) => `pr-${c.repeat(32)}`
const PR_HASH = /pr-[a-f0-9]{32,}/i
const NAMED = HASH('a') // 有名字的云端模型
const NAME_IS_HASH = HASH('b') // 目录把不透明路由填进了 name
const NO_NAME = HASH('c') // 名字为空
const RETIRED = HASH('d') // 目录里已经没有了(下架 / 换了 ID)
const PRICEY = HASH('e') // 当前会员档用不了
const CATALOG: ModelInfo[] = [
  { id: NAMED, name: 'GPT 6.2 SOL', provider: 'forsion', source: 'forsion', multiplier: 1, groupName: 'GPT' },
  { id: NAME_IS_HASH, name: NAME_IS_HASH, provider: 'forsion', source: 'forsion', multiplier: 0.5, groupName: 'xAI' },
  { id: NO_NAME, name: '', provider: 'forsion', source: 'forsion', multiplier: 2, groupName: 'xAI' },
  { id: PRICEY, name: 'Claude Opus 5.5', provider: 'forsion', source: 'forsion', multiplier: 3, groupName: 'Anthropic' },
  { id: 'codex/gpt-5.6-luna', name: 'gpt-5.6-luna', provider: 'codex', source: 'direct' },
] as ModelInfo[]

const t = (k: string, v?: Record<string, string | number>) => translate(k, v)
let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  resetUpgradeTiersForTest()
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  window.tangu = {
    accountQuota: vi.fn().mockResolvedValue({ status: 200, json: { dailyLimit: 100, weeklyLimit: 100, modelMultiplierCap: 2.5 } }),
    openPayCenter: vi.fn().mockResolvedValue({ ok: true }),
  } as any
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  document.body.innerHTML = ''
  saveModelPickerPreferences({ groups: [], assignments: {}, hidden: [] })
  delete window.tangu
  vi.unstubAllGlobals()
})

/** 整个 body 里给人看的东西:文字 + title + aria-label + placeholder。 */
const surfaceText = (): string => {
  const attrs = [...document.body.querySelectorAll('[title], [aria-label], [placeholder]')]
    .flatMap((el) => ['title', 'aria-label', 'placeholder'].map((a) => el.getAttribute(a) || ''))
  return `${document.body.textContent}\n${attrs.join('\n')}`
}
const render = async (el: ReturnType<typeof createElement>) => { await act(async () => { root.render(el) }); await tick() }
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await tick() }
const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('.composer-menu .menu-item')]
const rowNamed = (name: string) => menuItems().find((b) => (b.querySelector('.model-lock-name > span') || b.querySelector('.grow'))?.textContent === name)

describe('名字规则', () => {
  it('云端名字为空 / 本身是 pr- 哈希 → 不显示;目录外的 pr- 哈希 = 已下架;直连 provider/id 取后半', () => {
    expect(publicModelName(CATALOG[1])).toBe('')
    expect(publicModelName(CATALOG[2])).toBe('')
    expect(modelNameById(NAME_IS_HASH, CATALOG, t)).toBe('未命名模型 1')
    expect(modelNameById(NO_NAME, CATALOG, t)).toBe('未命名模型 2')
    expect(modelNameById(RETIRED, CATALOG, t)).toBe('已下架的模型')
    expect(modelNameById('custom/my-model', CATALOG, t)).toBe('custom/my-model')
  })

  it('/model 斜杠菜单:说明是「来源 · 分组」、倍率靠右,不写 ID;搜索照样匹配完整 ID', () => {
    const rows = modelSlashRows(CATALOG, '', NAMED, t)
    expect(rows[0]).toMatchObject({ id: NAMED, cmd: '● GPT 6.2 SOL', desc: 'Forsion 云端 · GPT', badge: '1.00x' })
    expect(rows.find((r) => r.id === 'codex/gpt-5.6-luna')).toMatchObject({ desc: '本地 · codex' })
    expect(JSON.stringify(rows.map(({ cmd, desc, badge }) => ({ cmd, desc, badge })))).not.toMatch(PR_HASH)
    expect(modelSlashRows(CATALOG, NO_NAME, null, t).map((r) => r.id)).toEqual([NO_NAME])
    // 偏好里隐藏的不列(当前那个照列,粘贴完整 ID 仍能搜到)
    expect(modelSlashRows(CATALOG, '', null, t, { hidden: [NAMED] }).map((r) => r.id)).not.toContain(NAMED)
    expect(modelSlashRows(CATALOG, '', NAMED, t, { hidden: [NAMED] }).map((r) => r.id)).toContain(NAMED)
    expect(modelSlashRows(CATALOG, NAMED, null, t, { hidden: [NAMED] }).map((r) => r.id)).toEqual([NAMED])
  })

  it('目录还没到时查不到不等于下架:pr- 哈希写「未知模型」', () => {
    expect(modelNameById(RETIRED, [], t)).toBe('未知模型')
    expect(modelNameById(RETIRED, undefined, t)).toBe('未知模型')
    expect(modelNameById('custom/x', [], t)).toBe('custom/x')
  })
})

describe('各选择器表面不出现 pr- 哈希', () => {
  it('输入框药丸:模型面板的行和悬停提示', async () => {
    const groups: ModelPillGroup[] = [{ key: 'f', label: 'GPT', source: 'forsion', options: CATALOG.filter((m) => m.source === 'forsion').map((m) => ({ ...m, description: `${m.provider} · ${m.id}` })) }]
    await render(createElement(ModelPill, { modelId: NO_NAME, groups, onSelect: vi.fn(), modelsResponse: { models: CATALOG, directProviders: [], defaultModelId: NAMED } } as ComponentProps<typeof ModelPill>))
    await click(host.querySelector('.model-pill-btn'))
    await click(document.querySelector('[data-pane-trigger="model"]'))
    expect(document.querySelectorAll('.cm-sub .model-menu-option').length).toBe(4)
    expect(surfaceText()).not.toMatch(PR_HASH)
  })

  it('ModelSelect:按钮、菜单、跟随项(默认模型不在目录里)都不露;当前值下架 → 「已下架的模型」+ 重新选提示', async () => {
    await render(createElement(ModelSelect, { models: CATALOG, value: RETIRED, onChange: vi.fn(), cloudDefaultId: HASH('f') }))
    const btn = host.querySelector<HTMLButtonElement>('.model-select-btn')!
    expect(btn.textContent).toContain('已下架的模型')
    expect(btn.classList.contains('is-retired')).toBe(true)
    await click(btn)
    expect(document.querySelector('.model-select-retired')?.textContent).toBe('这个模型已经下架，请重新选一个。')
    expect(rowNamed('未命名模型 1')).toBeTruthy()
    expect(surfaceText()).not.toMatch(PR_HASH)
  })

  it('资料页模型字段', async () => {
    await render(createElement(ProfileModelField, { field: 'model', label: '模型', models: CATALOG, value: NAME_IS_HASH, onChange: vi.fn(), followModelId: NO_NAME }))
    await click(host.querySelector('.profile-model-trigger'))
    expect(menuItems().length).toBeGreaterThan(4)
    expect(surfaceText()).not.toMatch(PR_HASH)
  })

  it('群聊临时 Agent:模型不再是原生下拉,换成 ModelSelect', async () => {
    await render(createElement(GroupChatSetup, { agents: [], models: CATALOG, initialAgents: [], active: false, onConfirm: vi.fn(), onDisable: vi.fn(), onClose: vi.fn() }))
    await click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('新建临时 Agent')))
    expect([...document.querySelectorAll('select option')].some((o) => (o as HTMLOptionElement).value === NAMED)).toBe(false)
    const trigger = document.querySelector('.model-select-btn')
    expect(trigger?.textContent).toBe('跟随会话模型')
    await click(trigger)
    // 群聊设置自带 z-index 1000 的遮罩,菜单要挂进它里面(不然 --z-menu 的菜单开在遮罩后面点不到)
    expect(document.querySelector('[data-menu-host] .model-select-menu')).not.toBeNull()
    expect(rowNamed('GPT 6.2 SOL')).toBeTruthy()
    expect(surfaceText()).not.toMatch(PR_HASH)
  })

  it('子会话模型芯片:目录里查不到的 pr- 哈希写「已下架的模型」,title 不放 ID', async () => {
    useApp.setState({ modelsResp: { models: CATALOG, directProviders: [], defaultModelId: NAMED } } as any)
    await render(createElement('div', null, createElement(ModelChip, { model: RETIRED }), createElement(ModelChip, { model: NO_NAME }), createElement(ModelChip, { model: NAMED })))
    expect(host.textContent).toBe('已下架的模型未命名模型 2GPT 6.2 SOL')
    expect([...host.querySelectorAll('[title]')].map((e) => e.getAttribute('title')).join(' ')).not.toMatch(PR_HASH)
  })
})

/** 原生端会显示的字符串:除了回传用的 id / value / searchText(只拿来搜,不上屏),全部收集。 */
const shownStrings = (x: unknown, key = ''): string[] => {
  if (typeof x === 'string') return ['id', 'value', 'searchText', 'requestId'].includes(key) ? [] : [x]
  if (Array.isArray(x)) return x.flatMap((v) => shownStrings(v, key))
  if (x && typeof x === 'object') return Object.entries(x).flatMap(([k, v]) => typeof v === 'function' ? [] : shownStrings(v, k))
  return []
}
describe('手机原生呈现(半屏选择器 / 合并菜单)不出现 pr- 哈希', () => {
  // 当前值、辅助模型槽都是目录里已经没有的 pr- 哈希;目录里还有一个没名字的云端模型
  const pill = (over: Partial<ComponentProps<typeof ModelPill>> = {}) => createElement(ModelPill, {
    modelId: RETIRED, groups: [{ key: 'f', label: 'GPT', source: 'forsion', options: CATALOG.filter((m) => m.source === 'forsion').map((m) => ({ ...m, description: `${m.provider} · ${m.id}` })) }],
    onSelect: vi.fn(), onThinkingChange: vi.fn(), thinkingLevel: 'medium', onDefaultModelChange: vi.fn(), defaultModelIds: { backgroundModelId: RETIRED, imageModelId: NO_NAME },
    modelsResponse: { models: CATALOG, directProviders: [], defaultModelId: NAMED, backgroundModelId: NAMED, visionModelId: RETIRED }, icon: null, ...over,
  } as ComponentProps<typeof ModelPill>)

  it('半屏选择器:每个字段带当前值的显示名;下架的当前值写「已下架的模型」;退场文案随请求给原生端', async () => {
    const present = vi.fn(async (_r: ModelPickerRequest) => null)
    const dispose = installModelPickerPresenter(present)
    try {
      await render(pill())
      await click(host.querySelector('.model-pill-btn'))
      const request = present.mock.calls[0][0]
      const shown = shownStrings(request)
      expect(shown.length).toBeGreaterThan(10)
      for (const text of shown) expect(text).not.toMatch(PR_HASH)
      expect(request.labels.retired).toBe('已下架的模型')
      const byId = Object.fromEntries(request.fields.map((f) => [f.id, f]))
      expect(byId.model).toMatchObject({ value: RETIRED, valueLabel: '已下架的模型' })
      expect(byId.backgroundModelId).toMatchObject({ value: RETIRED, valueLabel: '已下架的模型' })
      expect(byId.backgroundModelId.groups[0].options[0].label).toBe('跟随云端默认 · GPT 6.2 SOL')
      expect(byId.imageModelId.valueLabel).toMatch(/^未命名模型/)
      expect(byId.visionModelId.valueLabel).toBe('跟随云端默认')
      expect(byId.thinking.valueLabel).toBeTruthy()
    } finally { dispose() }
  })

  it('合并菜单:各字段那一行的当前值、选项、页脚都不露', async () => {
    const seen: NativeSheetPayload[] = []
    const off = installNativeSheetPresenter(async (payload) => { seen.push(payload); return null })
    try {
      await render(pill({ hub: { title: 'Hub', back: 'Back', extra: () => [] }, footnote: 'note' }))
      await click(host.querySelector('.model-pill-btn'))
      expect(seen.length).toBe(1)
      const shown = shownStrings(seen[0])
      expect(shown.length).toBeGreaterThan(10)
      for (const text of shown) expect(text).not.toMatch(PR_HASH)
      const rows = seen[0].kind === 'menu' ? seen[0].sections.flatMap((s) => s.items) : []
      expect(rows.find((r) => r.id === 'field:backgroundModelId')?.detail).toBe('已下架的模型')
      // 搜索仍按完整 ID 匹配(searchText 不上屏)
      expect(rows.find((r) => r.id === 'field:model')!.children!.flatMap((s) => s.items).some((i) => i.searchText === NO_NAME)).toBe(true)
    } finally { off() }
  })
})

describe('资料页模型字段(ProfileModelField = ModelSelect 的包装)', () => {
  const mount = async (over: Partial<ComponentProps<typeof ProfileModelField>> = {}) => {
    const onChange = vi.fn()
    await render(createElement(ProfileModelField, { field: 'model', label: '模型', models: CATALOG, value: '', onChange, ...over }))
    return onChange
  }
  const trigger = () => host.querySelector<HTMLButtonElement>('[data-profile-field="model"] .profile-model-trigger')!

  it('「跟随默认 · 模型名」;不知道缺省是谁时只写「跟随默认设置」', async () => {
    await mount({ followModelId: NAMED })
    expect(trigger().textContent).toBe('跟随默认 · GPT 6.2 SOL')
    await mount({ followModelId: undefined })
    expect(trigger().textContent).toBe('跟随默认设置')
  })

  it('遵守隐藏偏好;当前值被隐藏时按钮照常显示,菜单最上面补一行', async () => {
    saveModelPickerPreferences({ groups: [], assignments: {}, hidden: [NAMED, 'codex/gpt-5.6-luna'] })
    await mount({ value: NAMED })
    expect(trigger().textContent).toBe('GPT 6.2 SOL')
    await click(trigger())
    expect(rowNamed('gpt-5.6-luna')).toBeUndefined()
    const pinned = rowNamed('GPT 6.2 SOL')!
    expect(pinned.getAttribute('aria-current')).toBe('true')
    // 补的那一行排在分组标题前面
    const menu = document.querySelector('.model-select-menu')!
    expect(pinned.compareDocumentPosition(menu.querySelector('.menu-source')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('锁住的模型能看见、不能选:点了在行下说明;之前存过的锁住模型照样显示,不改存值', async () => {
    const onChange = await mount({ value: PRICEY })
    expect(trigger().textContent).toBe('Claude Opus 5.5')
    await click(trigger())
    const row = rowNamed('Claude Opus 5.5')!
    expect(row.classList.contains('is-locked')).toBe(true)
    expect(row.getAttribute('aria-disabled')).toBe('true')
    await click(row)
    expect(onChange).not.toHaveBeenCalled()
    expect(document.querySelector('.cm-lock-tip')?.textContent).toContain('当前会员档位不能使用 Claude Opus 5.5')
    await click(rowNamed('GPT 6.2 SOL'))
    expect(onChange).toHaveBeenCalledWith(NAMED)
  })

  it('自定义 ID:搜索框常驻,搜不到时「使用模型 ID：xxx」;当前值是自定义 ID 时按钮带小签、菜单最上面补一行打勾', async () => {
    const onChange = await mount({ value: 'custom/session-model' })
    expect(trigger().textContent).toBe('custom/session-model自定义 ID')
    await click(trigger())
    const search = document.querySelector<HTMLInputElement>('.model-select-menu input')!
    expect(search.getAttribute('aria-label')).toBe('搜索模型或输入模型 ID')
    expect(menuItems().find((b) => b.getAttribute('aria-current') === 'true')?.textContent).toContain('custom/session-model')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(search, 'other/model'); search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const use = menuItems().find((b) => b.textContent === '使用模型 ID：other/model')
    await click(use)
    expect(onChange).toHaveBeenCalledWith('other/model')
    // 粘贴完整的 pr- ID 照样能搜到那个模型(排查用),搜到的行仍然只写名字
    await click(trigger())
    const again = document.querySelector<HTMLInputElement>('.model-select-menu input')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(again, NAMED); again.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.querySelectorAll('.model-select-menu .model-menu-option')).toHaveLength(1)
    expect(rowNamed('GPT 6.2 SOL')).toBeTruthy()
  })

  const type = async (text: string) => {
    const input = document.querySelector<HTMLInputElement>('.model-select-menu input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return input
  }

  it('粘贴一个被隐藏、又锁住的模型的完整 ID:补出那一行(带锁),不给「使用模型 ID」绕过去;回车也不写', async () => {
    saveModelPickerPreferences({ groups: [], assignments: {}, hidden: [PRICEY] })
    const onChange = await mount({ value: NAMED })
    await click(trigger())
    const input = await type(PRICEY)
    const row = rowNamed('Claude Opus 5.5')!
    expect(row.classList.contains('is-locked')).toBe(true)
    expect(menuItems().some((b) => b.textContent?.startsWith('使用模型 ID'))).toBe(false)
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await click(row)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('目录里已经没有的 pr- 哈希不能当自定义 ID 重新写进去', async () => {
    await mount({ value: NAMED })
    await click(trigger())
    await type(RETIRED)
    expect(menuItems().some((b) => b.textContent?.startsWith('使用模型 ID'))).toBe(false)
    await type('custom/new-one')
    expect(menuItems().some((b) => b.textContent === '使用模型 ID：custom/new-one')).toBe(true)
  })

  it('键盘:Esc 收起回到触发器', async () => {
    await mount({ value: NAMED })
    trigger().focus()
    await act(async () => { trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    await tick()
    expect(document.querySelector('.model-select-menu')).not.toBeNull()
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('.model-select-menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })
})
