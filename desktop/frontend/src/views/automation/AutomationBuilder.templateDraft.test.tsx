// @vitest-environment happy-dom
/**
 * 返修 15:要过目的模板草稿进构建器,用户什么都不改直接保存 → 发给引擎的规则内容和草稿一字不差
 * (没写冷却就不送,让引擎取缺省;库原样带回;origin 原样带回)。否则引擎会把「原样保存」记成用户改过。
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { MuseTriggerUpsert, PluginTemplateDraft } from '../../types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const h = vi.hoisted(() => ({ saved: [] as unknown[] }))
const store = vi.hoisted(() => {
  const state = { actionsCatalog: [], bump: () => {}, closeBuilder: () => {}, select: () => {}, setLeaveGuard: () => {}, leaveGuard: null }
  return Object.assign((sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state), { getState: () => state, setState: () => {} })
})
vi.mock('../../services/backendService', () => ({
  getTriggerSources: async () => [],
  saveMuseTrigger: vi.fn(async (_t: unknown, input: MuseTriggerUpsert) => { h.saved.push(input); return { ...input, id: 'w-new001' } }),
}))
vi.mock('../../services/engine/targets', () => ({ homeTarget: () => ({ key: 'home' }) }))
vi.mock('../../stores/homeCatalog', () => ({ useHomeAgentDefs: () => [{ slug: 'helper', name: 'Helper' }] }))
vi.mock('../../stores/automationStore', () => ({ useAutomation: store }))
vi.mock('../../stores/appStore', () => ({ useApp: Object.assign((sel?: (s: object) => unknown) => (sel ? sel({}) : {}), { getState: () => ({ toast: () => {} }) }) }))
vi.mock('../../achievements/store', () => ({ track: () => {} }))
vi.mock('../../amadeus/plugins/pluginStore', () => ({ listPluginAutomationEvents: () => [] }))
vi.mock('../../amadeus/store/pageStore', () => ({ usePageStore: Object.assign((sel: (s: object) => unknown) => sel({ files: ['Shop/Orders.db'] }), { getState: () => ({ files: ['Shop/Orders.db'] }) }) }))
vi.mock('../../amadeus/store/dbStore', () => ({ useDbStore: Object.assign((sel: (s: object) => unknown) => sel({ entries: {} }), { getState: () => ({ entries: {}, load: async () => {} }) }) }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: async () => {} }))
vi.mock('../../i18n', () => ({ useI18n: () => ({ t: (k: string) => k, locale: 'en' }), currentLocale: () => 'en', registerMessages: () => {}, translate: (k: string) => k }))
vi.mock('../../agentName', () => ({ agentName: (d: { name?: string; slug?: string }) => d?.name ?? d?.slug ?? '' }))
vi.mock('../../components/CapabilityMenu', () => ({ CapabilityMenu: () => null }))
vi.mock('../../components/SelectField', () => ({ SelectField: () => null }))
vi.mock('./AutomationExtension', () => ({ AutomationExtension: () => null }))
vi.mock('./MuseSuggestions', () => ({ SuggestionNote: () => null }))
vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }))
vi.mock('./TemplateField', () => ({ TemplateField: () => null }))

const { AutomationBuilder } = await import('./AutomationBuilder')
const { upsertToDraft } = await import('./lib')

/** 规则内容那几项(去掉 undefined;only / max_per_day 的 null = 「清空」,新建时等于没有,见引擎 parseOnlyInput):
 *  原样保存前后要相等。 */
const content = (u: MuseTriggerUpsert) => JSON.parse(JSON.stringify({
  desc: u.desc, cond_type: u.cond_type, path: u.path, vault: u.vault, event: u.event, interval: u.interval, time: u.time,
  column_id: u.column_id, column_ids: u.column_ids, equals: u.equals, where: u.where,
  actions: u.actions, prompt: u.prompt, agent_slug: u.agent_slug, cooldown_hours: u.cooldown_hours,
  only: u.only ?? undefined, max_per_day: u.max_per_day ?? undefined,
}))

async function saveUnchanged(draft: PluginTemplateDraft): Promise<MuseTriggerUpsert> {
  h.saved = []
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const template = { draft, pluginName: 'Demo shop', templateName: draft.desc ?? '', nonce: 1 }
  await act(async () => root.render(<AutomationBuilder template={template} draft={upsertToDraft(draft)} onSaved={() => {}} />))
  const btn = container.querySelector<HTMLButtonElement>('[data-auto-builder-save]')
  expect(btn, 'save button').toBeTruthy()
  expect(btn!.disabled, 'save enabled').toBe(false)
  await act(async () => { btn!.click() })
  await act(async () => root.unmount())
  container.remove()
  expect(h.saved).toHaveLength(1)
  return h.saved[0] as MuseTriggerUpsert
}

describe('★ 返修 15:模板草稿原样保存 = 内容不变', () => {
  const origin = { kind: 'plugin-template' as const, plugin: 'demo-shop', key: 'watch', rev: 'abcdef012345', params: { table: 'Shop/Orders.db' }, vault: '/vault' }

  it('多维表触发 + agent_run、模板没写冷却:原样保存后规则内容等于草稿(冷却不送、库带回),origin 原样', async () => {
    const draft: PluginTemplateDraft = {
      desc: 'Review new orders', cond_type: 'db_changed', path: 'Shop/Orders.db', event: 'row_added', vault: '/vault',
      actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'Look at {{row.name}}' }], enabled: true, origin,
    }
    const sent = await saveUnchanged(draft)
    expect(content(sent)).toEqual(content(draft))
    expect(sent.cooldown_hours).toBeUndefined()
    expect(sent.origin).toEqual(origin)
    expect(sent.enabled).toBe(true)
  })

  it('每隔一段时间 + 通知:原样保存后规则内容等于草稿', async () => {
    const draft: PluginTemplateDraft = {
      desc: 'Check stock', cond_type: 'every', interval: '2h', vault: '/vault',
      actions: [{ type: 'notify', title: 'Check stock', body: 'Below 5' }], enabled: true, origin: { ...origin, key: 'restock' },
    }
    const sent = await saveUnchanged(draft)
    // every 不绑库:构建器不送 vault,库由 origin.vault 带着(引擎存的那一刻核对)
    expect(content(sent)).toEqual(content({ ...draft, vault: undefined }))
    expect(sent.origin?.kind === 'plugin-template' ? sent.origin.vault : undefined).toBe('/vault')
  })
})

describe('商店草稿(第 3 步):还留着参数位就挡保存', () => {
  const origin = { kind: 'market' as const, itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345', paramTypes: { topic: 'text' } }
  async function mount(draft: PluginTemplateDraft): Promise<{ btn: HTMLButtonElement; text: string; done: () => Promise<void> }> {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const template = { draft, pluginName: '', templateName: 'Daily brief', nonce: 2, market: { itemId: 'item-0001', itemName: 'Daily brief', params: [{ key: 'topic', name: 'Topic' }] } }
    await act(async () => root.render(<AutomationBuilder template={template} draft={upsertToDraft(draft)} onSaved={() => {}} />))
    return { btn: container.querySelector<HTMLButtonElement>('[data-auto-builder-save]')!, text: container.textContent ?? '', done: async () => { await act(async () => root.unmount()); container.remove() } }
  }

  it('提示词里留着 {{param.topic}} → 保存不可点,说明写出要填的项', async () => {
    const m = await mount({ desc: 'Daily brief', cond_type: 'every', interval: '1d', actions: [{ type: 'notify', title: 'Brief about {{param.topic}}' }], enabled: true, origin })
    expect(m.btn.disabled).toBe(true)
    expect(m.text).toContain('automation.market.unfilled')
    await m.done()
  })

  it('填好了的商店草稿照常能存,origin 原样带上', async () => {
    h.saved = []
    const m = await mount({ desc: 'Daily brief', cond_type: 'every', interval: '1d', actions: [{ type: 'notify', title: 'Brief about the team' }], enabled: true, origin })
    expect(m.btn.disabled).toBe(false)
    await act(async () => { m.btn.click() })
    expect((h.saved[0] as MuseTriggerUpsert).origin).toEqual(origin)
    await m.done()
  })
})
