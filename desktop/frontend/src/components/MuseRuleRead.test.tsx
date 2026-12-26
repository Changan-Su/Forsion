// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MuseTriggerInfo } from '../types'
import { translate as t } from '../i18n'
import '../views/agentProfileMessages'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const api = { rules: vi.fn(), preview: vi.fn(), remove: vi.fn() }
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected request')))
afterAll(() => { vi.unstubAllGlobals() })
const backend = await import('../services/backendService')
vi.mock('../views/automation/AutomationBuilder', () => ({
  AutomationBuilder: ({ editing }: { editing?: MuseTriggerInfo }) => <div data-editing={editing?.id}>{editing?.desc}</div>,
}))

const { MuseView } = await import('./MuseView')
const { AgentSchedulePanel } = await import('./AgentSchedulePanel')
const { AgentUninstallDialog } = await import('./UninstallDialog')
const { ButtonBlock } = await import('../amadeus/blocks/button/ButtonBlock')
const { installAmadeusAutomationBridge, AutomationBuilderHost } = await import('../amadeusAutomation')
const { useApp } = await import('../stores/appStore')
const { useAutomation } = await import('../stores/automationStore')
const { automationListSource: source } = await import('../views/automation/automationListSource')
const targets = await import('../services/engine/targets')
const delegated = await import('../services/delegatedAdmin')
const cfg = useApp.getState().cfg
const rule = { id: 'w-notes', desc: 'Notes', enabled: true, cond: { type: 'daily_at', time: '08:30' }, cooldownHours: 0, createdAt: '2026-01-01', lastFiredAt: null }
const failed = Object.assign(new Error('Read failed'), { status: 500 })
const switchAccount = () => useApp.setState({ authInfo: { loggedIn: true, accountId: 'other', cloudUrl: '', username: null, tokenSource: null } })
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.spyOn(backend, 'getMuseTriggers').mockImplementation(api.rules)
  vi.spyOn(backend, 'agentUninstallPreview').mockImplementation(api.preview)
  vi.spyOn(backend, 'getMuseStatus').mockResolvedValue({ enabled: true, running: false, lastCycleAt: null, sessionId: null } as never)
  vi.spyOn(backend, 'getSpecialConfig').mockResolvedValue({ config: null } as never)
  for (const key of ['getMuseTodos', 'getAgentSchedules', 'getMuseRounds', 'listMuseApprovals', 'getAutomationSessions', 'getAutomationActions', 'getMuseAutomationSuggestions', 'listMuseCards'] as const) {
    vi.spyOn(backend, key).mockResolvedValue([])
  }
  api.rules.mockReset().mockResolvedValue([rule])
  api.preview.mockReset().mockRejectedValue(failed)
  api.remove.mockReset().mockResolvedValue({})
  useApp.setState({ cfg, authInfo: null, agentDefs: [], removeAgent: api.remove })
  useAutomation.setState(useAutomation.getInitialState())
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  expect(fetch).not.toHaveBeenCalled()
})
const click = async (el: HTMLElement) => { await act(async () => el.click()) }
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)
const showUninstall = async (slug = 'work') => {
  await act(async () => root.render(<AgentUninstallDialog slug={slug} onClose={() => {}} />))
}
const preview = {
  slug: 'work', name: 'Work', blocked: null, size: 100, chats: 2, cloud: true,
  teams: [{ slug: 'team', name: 'Team', dissolve: true }], automations: [rule],
}

it('本机卸载预览失败后文件恢复也不能确认，重试拿到完整清单后才能删', async () => {
  vi.spyOn(targets, 'homeKind').mockReturnValue('local')
  await showUninstall()
  api.preview.mockResolvedValue(preview)
  await showUninstall()
  expect(button(t('uninstall.delete'))).toBeUndefined()
  expect(document.body.textContent).not.toContain(t('uninstall.agent.msgCloud'))
  expect(document.body.textContent).toContain(t('uninstall.agent.previewFailed'))
  expect(api.remove).not.toHaveBeenCalled()
  await click(button(t('common.retry'))!)
  expect(api.preview).toHaveBeenCalledTimes(2)
  for (const label of ['Team', 'Notes', t('uninstall.agent.cloud'), t('uninstall.agent.deleteChats')]) expect(document.body.textContent).toContain(label)
  await click(button(t('uninstall.delete'))!)
  expect(api.remove).toHaveBeenCalledWith('work', { deleteChats: false })
})

it('换对象后旧清单失效，残缺的预览也不能确认', async () => {
  vi.spyOn(targets, 'homeKind').mockReturnValue('external')
  api.preview.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, slug: 'notes', size: undefined })
  await showUninstall()
  expect(button(t('uninstall.delete'))).toBeDefined()
  await showUninstall('notes')
  expect(button(t('uninstall.delete'))).toBeUndefined()
  expect(button(t('common.retry'))).toBeDefined()
})

it.each(['cloud', 'delegated'] as const)('%s 使用简化确认，不向本机查询清单', async (mode) => {
  vi.spyOn(targets, 'homeKind').mockReturnValue('cloud')
  vi.spyOn(targets, 'homeVia').mockReturnValue(mode === 'cloud' ? 'cloud' : 'unitPage')
  vi.spyOn(delegated, 'isDelegatedAdmin').mockReturnValue(mode === 'delegated')
  await showUninstall()
  expect(api.preview).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(t('uninstall.agent.msgCloud'))
  await click(button(t('uninstall.delete'))!)
  expect(api.remove).toHaveBeenCalledTimes(1)
})

it.each(['Muse', 'Agent'] as const)('%s 首次失败不报空，刷新失败保留同一账号的规则，换账号后不复用', async (panel) => {
  const show = async (running: boolean) => {
    await act(async () => root.render(panel === 'Muse'
      ? <MuseView cfg={{ ...cfg }} sessions={[]} onInjected={() => {}} />
      : <AgentSchedulePanel cfg={cfg} slug="muse" running={running} />))
  }
  const section = () => host.querySelector(panel === 'Muse' ? '[data-section="wake"]' : '.agent-schedule')!
  const empty = t(panel === 'Muse' ? 'musePanel.rulesEmpty' : 'agentProfile.scheduleEmptyMuse')
  api.rules.mockRejectedValueOnce(failed)
  await show(false)
  expect(section().textContent).not.toContain(empty)
  expect(section().textContent).toContain(t('automation.ux.loadError'))
  await show(true)
  expect(section().textContent).toContain(rule.desc)
  expect(section().textContent).not.toContain(t('automation.ux.loadError'))
  api.rules.mockRejectedValue(failed)
  await show(false)
  expect(section().textContent).toContain(rule.desc)
  expect(section().textContent).toContain(t('automation.ux.loadError'))
  await act(async () => { switchAccount() })
  expect(section().textContent).not.toContain(rule.desc)
  expect(section().textContent).toContain(t('automation.ux.loadError'))
})

it('自动化列表首次失败不记为已加载，重试成功后刷新失败保留规则、选中项和重试入口', async () => {
  const state = useAutomation.getState
  const rows = () => source.items({ group: 'rules' })
  api.rules.mockRejectedValueOnce(failed)
  await state().refresh(cfg)
  expect(state().loaded).toBe(false)
  expect(rows()[0].title).toBe(t('automation.ux.loadError'))
  expect(source.groups!().find((group) => group.key === 'rules')?.count).toBeUndefined()
  expect(source.itemMenu!(rows()[0])).toEqual([])
  await source.open(rows()[0])
  expect(rows().map((item) => item.title)).toEqual([rule.desc])
  state().setSel({ kind: 'trigger', triggerId: rule.id })
  api.rules.mockRejectedValue(failed)
  await state().refresh(cfg)
  expect(rows().map((item) => item.title)).toEqual([t('automation.ux.loadError'), rule.desc])
  expect(state().sel).toEqual({ kind: 'trigger', triggerId: rule.id })
  expect(rows()[0].key).not.toBe(source.activeKey!())
  await state().refresh({ ...cfg, token: 'other' })
  expect(rows().map((item) => item.title)).toEqual([t('automation.ux.loadError')])
  expect(state().loaded).toBe(false)
})

it('自动化列表切换账号后丢弃旧请求的迟到结果', async () => {
  let finish!: (rows: unknown[]) => void
  api.rules.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const old = useAutomation.getState().refresh(cfg)
  switchAccount()
  api.rules.mockRejectedValue(failed)
  await useAutomation.getState().refresh(cfg)
  finish([rule])
  await old
  expect(useAutomation.getState().triggers).toEqual([])
  expect(useAutomation.getState().loaded).toBe(false)
})

it('打开单条规则失败时不显示空白草稿，重试只查询规则', async () => {
  const state = useAutomation.getState
  api.rules.mockRejectedValueOnce(failed)
  await state().openRule(rule.id)
  expect(state().rulesFailed).toBe(true)
  expect(state().builder).toBeNull()
  await state().openRule(rule.id)
  expect(state().rulesFailed).toBe(false)
  expect(state().builder).toEqual({ editingId: rule.id })
  expect(api.rules).toHaveBeenCalledTimes(2)
  expect(backend.getAgentSchedules).not.toHaveBeenCalled()
})

const showButton = async () => {
  installAmadeusAutomationBridge()
  const change = vi.fn()
  await act(async () => root.render(<><ButtonBlock spec={{ v: 1, label: 'Work', triggerId: rule.id }} onChange={change} /><AutomationBuilderHost /></>))
  await click(host.querySelector('.amx-btnblock-gear')!)
  return change
}

it('笔记按钮只在成功查无引用时显示缺失', async () => {
  api.rules.mockResolvedValue([])
  await showButton()
  expect(host.textContent).toContain(t('btnblock.missing'))
  expect(document.body.textContent).toContain(t('btnblock.noRule'))
})

it('笔记按钮查询期间切换账号，不把旧账号的空列表当成引用缺失', async () => {
  let finish!: (rows: unknown[]) => void
  api.rules.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await showButton()
  expect(document.body.textContent).not.toContain(t('btnblock.noRule'))
  await act(async () => { switchAccount(); finish([]) })
  expect(document.body.textContent).toContain(t('btnblock.readFailed'))
  expect(document.body.textContent).not.toContain(t('btnblock.missing'))
})

it('笔记按钮查询失败和编辑失败都不报缺失，保留未保存的名称，恢复后重试打开原规则', async () => {
  api.rules.mockRejectedValue(failed)
  const change = await showButton()
  expect(document.body.textContent).not.toContain(t('btnblock.missing'))
  expect(document.body.textContent).not.toContain(t('btnblock.noRule'))
  expect(document.body.textContent).toContain(t('btnblock.readFailed'))
  const input = document.querySelector<HTMLInputElement>('.amx-btnblock-fields input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Draft')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click(button(t('btnblock.editActions'))!)
  expect(document.querySelector<HTMLInputElement>('.amx-btnblock-fields input')?.value).toBe('Draft')
  expect(document.querySelector('.amx-btnblock-dialog')).toBeNull()
  expect(change).not.toHaveBeenCalled()
  api.rules.mockResolvedValue([{ ...rule, cond: { type: 'manual' } }])
  await click(button(t('btnblock.editActions'))!)
  expect(document.querySelector('.amx-btnblock-fields')).toBeNull()
  await vi.waitFor(() => expect(document.querySelector('[data-editing]')?.getAttribute('data-editing')).toBe(rule.id))
  expect(change).not.toHaveBeenCalled()
})
