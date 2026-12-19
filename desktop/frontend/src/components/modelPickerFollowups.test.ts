// @vitest-environment happy-dom
/**
 * 模型选择器统一(#1432)评审遗留的防回归:
 *  · 默认模型被会员档位锁住时,「跟随默认」那一行同样锁;
 *  · 目录三态(加载中 / 空 / 读失败、云端没拉到):读失败不当空,不报「已下架」;
 *  · 「未命名模型 n」的编号不随入口先筛过目录而变。
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { setLocaleGlobal, translate } from '../i18n'
import { resetUpgradeTiersForTest } from '../services/upgradeTier'
import { useApp } from '../stores/appStore'
import { ModelSelect } from './ModelSelect'
import { ProfileModelField } from '../views/profileControls'
import { DefaultModelsPage } from './DefaultModelsPage'
import { catalogStatusOf, isRetiredModelId, modelNameById } from './modelDisplayName'
import type { ModelInfo } from '../types'

const HASH = (c: string) => `pr-${c.repeat(32)}`
const PR_HASH = /pr-[a-f0-9]{32,}/i
const NAMED = HASH('a')
const NAME_IS_HASH = HASH('b')
const NO_NAME = HASH('c')
const RETIRED = HASH('d')
const PRICEY = HASH('e') // 倍率 3,上限 2.5 → 锁
const DIRECT = 'codex/gpt-5.6-luna'
const CATALOG: ModelInfo[] = [
  { id: NAMED, name: 'GPT 6.2 SOL', provider: 'forsion', source: 'forsion', multiplier: 1, groupName: 'GPT' },
  { id: NAME_IS_HASH, name: NAME_IS_HASH, provider: 'forsion', source: 'forsion', multiplier: 0.5, groupName: 'xAI', modelType: 'image' },
  { id: NO_NAME, name: '', provider: 'forsion', source: 'forsion', multiplier: 2, groupName: 'xAI' },
  { id: PRICEY, name: 'Claude Opus 5.5', provider: 'forsion', source: 'forsion', multiplier: 3, groupName: 'Anthropic' },
  { id: DIRECT, name: 'gpt-5.6-luna', provider: 'codex', source: 'direct' },
] as ModelInfo[]
const DIRECT_ONLY = CATALOG.filter((m) => m.source === 'direct')

const t = (k: string, v?: Record<string, string | number>) => translate(k, v)
let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const render = async (el: ReturnType<typeof createElement>) => { await act(async () => { root.render(el) }); await tick() }
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await tick() }
const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('.composer-menu .menu-item')]
const menuText = () => document.querySelector('.model-select-menu')?.textContent || ''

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
  useApp.setState({ modelsResp: null, modelsFailed: false })
  delete window.tangu
  vi.unstubAllGlobals()
})

describe('默认模型被锁 → 「跟随默认」那一行也锁', () => {
  it('能看见、不能选:点了在行下说明,不改值;方向键照样能走到(aria-disabled 而不是 disabled)', async () => {
    const onChange = vi.fn()
    await render(createElement(ModelSelect, { models: CATALOG, value: NAMED, onChange, cloudDefaultId: PRICEY }))
    await click(host.querySelector('.model-select-btn'))
    const follow = menuItems().find((b) => b.textContent?.includes('跟随云端默认'))!
    expect(follow.classList.contains('is-locked')).toBe(true)
    expect(follow.getAttribute('aria-disabled')).toBe('true')
    expect(follow.disabled).toBe(false)
    expect(follow.textContent).toContain('升级后可用')
    await click(follow)
    expect(onChange).not.toHaveBeenCalled()
    expect(document.querySelector('.cm-lock-tip')?.textContent).toContain('当前会员档位不能使用 Claude Opus 5.5')
    await click(follow)
    expect(document.querySelector('.cm-lock-tip')).toBeNull()
  })

  it('默认没锁 / 默认是谁不知道:照常能选回跟随', async () => {
    const onChange = vi.fn()
    await render(createElement(ModelSelect, { models: CATALOG, value: NAMED, onChange, cloudDefaultId: NO_NAME }))
    await click(host.querySelector('.model-select-btn'))
    const follow = menuItems().find((b) => b.textContent?.includes('跟随云端默认'))!
    expect(follow.classList.contains('is-locked')).toBe(false)
    await click(follow)
    expect(onChange).toHaveBeenCalledWith('')
    onChange.mockClear()
    await render(createElement(ModelSelect, { models: CATALOG, value: NAMED, onChange, cloudDefaultId: HASH('f') }))
    await click(host.querySelector('.model-select-btn'))
    await click(menuItems().find((b) => b.textContent?.includes('跟随云端默认')))
    expect(onChange).toHaveBeenCalledWith('')
  })
})

describe('目录状态:读失败 ≠ 空,不报「已下架」', () => {
  it('catalogStatusOf:没响应 = 加载中 / 读失败;云端 error = cloudError;老引擎不带 forsion = 读到了', () => {
    expect(catalogStatusOf(null)).toBe('loading')
    expect(catalogStatusOf(null, true)).toBe('failed')
    expect(catalogStatusOf({ forsion: { status: 'error', detail: 'x' } })).toBe('cloudError')
    expect(catalogStatusOf({ forsion: { status: 'empty', detail: null } })).toBe('ready')
    expect(catalogStatusOf({})).toBe('ready')
  })

  it('名字规则:只有 ready 时目录外的 pr- 哈希才是「已下架」', () => {
    expect(modelNameById(RETIRED, DIRECT_ONLY, t)).toBe('已下架的模型') // 不给状态 = 旧规则(有模型 = 读到了)
    expect(modelNameById(RETIRED, DIRECT_ONLY, t, undefined, 'cloudError')).toBe('未知模型')
    expect(modelNameById(RETIRED, [], t, undefined, 'failed')).toBe('未知模型')
    expect(modelNameById(RETIRED, [], t, undefined, 'ready')).toBe('已下架的模型') // 真读到了一个空目录
    expect(isRetiredModelId(RETIRED, DIRECT_ONLY, 'cloudError')).toBe(false)
    expect(isRetiredModelId(RETIRED, DIRECT_ONLY, 'ready')).toBe(true)
  })

  it('云端没拉到、直连的还在:当前的 pr- 值写「未知模型」、不标下架,菜单说明云端没读到;点它不重存;粘贴目录外的 pr- 哈希仍不给写', async () => {
    const onChange = vi.fn()
    await render(createElement(ModelSelect, { models: DIRECT_ONLY, value: RETIRED, onChange, catalogStatus: 'cloudError', allowCustomId: true }))
    const btn = host.querySelector<HTMLButtonElement>('.model-select-btn')!
    expect(btn.textContent).toBe('未知模型')
    expect(btn.classList.contains('is-retired')).toBe(false)
    await click(btn)
    expect(document.querySelector('.model-select-retired')).toBeNull()
    expect(menuText()).toContain('云端模型没读到，当前的选择保持不变。')
    const current = menuItems().find((b) => b.getAttribute('aria-current') === 'true')!
    expect(current.textContent).toBe('未知模型') // 当前项打勾占住,不是「跟随默认」
    await click(current)
    expect(onChange).not.toHaveBeenCalled()
    await click(btn)
    const input = document.querySelector<HTMLInputElement>('.model-select-menu input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, HASH('9'))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await tick()
    expect(menuText()).not.toContain('使用模型 ID')
    expect(menuText()).not.toContain('暂无') // 云端没读到 ≠ 空
    const attrs = [...document.body.querySelectorAll('[title], [aria-label]')].map((el) => `${el.getAttribute('title') || ''} ${el.getAttribute('aria-label') || ''}`).join(' ')
    expect(`${document.body.textContent} ${attrs}`).not.toMatch(PR_HASH)
  })

  it('三种空菜单分开说:加载中 / 读失败 / 真的空', async () => {
    for (const [status, text] of [['loading', '正在读取模型…'], ['failed', '模型列表没读到，当前的选择保持不变。'], ['ready', translate('model.empty')]] as const) {
      await render(createElement(ModelSelect, { models: [], value: '', onChange: vi.fn(), catalogStatus: status }))
      await click(host.querySelector('.model-select-btn'))
      expect(menuText()).toContain(text)
      await click(host.querySelector('.model-select-btn'))
    }
  })

  it('资料页字段读焦点目录的状态:请求失败过 → 不报下架、说没读到', async () => {
    useApp.setState({ modelsResp: null, modelsFailed: true })
    await render(createElement(ProfileModelField, { field: 'model', label: '模型', models: [], value: RETIRED, onChange: vi.fn() }))
    const trigger = host.querySelector<HTMLButtonElement>('.profile-model-trigger')!
    expect(trigger.textContent).toBe('未知模型')
    expect(trigger.classList.contains('is-retired')).toBe(false)
    await click(trigger)
    expect(menuText()).toContain('模型列表没读到')
  })
})

describe('「未命名模型 n」的编号不随入口先筛过目录而变', () => {
  it('只列聊天模型的入口(项目设置 / 成员调档 / 设置页)按完整目录编号,和药丸对得上', async () => {
    const full = modelNameById(NO_NAME, CATALOG, t)
    expect(full).toBe('未命名模型 2')
    const llms = CATALOG.filter((m) => (m.modelType || 'llm') === 'llm')
    expect(modelNameById(NO_NAME, llms, t)).toBe('未命名模型 1') // 不传完整目录就会错位 —— 所以要 namingCatalog
    await render(createElement(ProfileModelField, { field: 'model', label: '模型', models: llms, namingCatalog: CATALOG, value: NO_NAME, onChange: vi.fn() }))
    expect(host.querySelector('.profile-model-trigger')!.textContent).toBe(full)
    await render(createElement(ModelSelect, { models: llms, namingCatalog: CATALOG, value: NO_NAME, onChange: vi.fn() }))
    await click(host.querySelector('.model-select-btn'))
    expect(menuItems().some((b) => b.textContent?.startsWith(full))).toBe(true)
  })
})

describe('设置页「全部恢复默认」不绕过锁', () => {
  it('聊天槽的云端默认被锁:全部恢复时聊天槽保持原值,其他槽照常清', async () => {
    const onChat = vi.fn()
    const setConfig = vi.fn(async () => ({}))
    Object.assign(window.tangu!, { setConfig, asrLocalStatus: async () => ({ ready: false }) })
    const stored = { backgroundModelId: NAMED }
    await render(createElement(DefaultModelsPage, {
      chatModelId: NAMED, imageModelId: '', realtimeSignedIn: false, stored, providers: [], subscriptionIds: [],
      onStored: vi.fn(), onChat, onImage: vi.fn(), onOpen: vi.fn(), onRefresh: vi.fn(), loading: false,
      models: { models: CATALOG, defaultModelId: PRICEY, backgroundModelId: NO_NAME, directProviders: [], forsion: { status: 'ok', detail: null } },
    } as any))
    await tick()
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === '全部恢复跟随'))
    expect(onChat).toHaveBeenCalledWith(NAMED)
    expect(setConfig).toHaveBeenCalledWith(expect.objectContaining({ backgroundModelId: '' }))
  })
})
