// @vitest-environment happy-dom
/** 任务卡:底行一颗模型药丸 + 一排按钮 + 卡顶 ✕。
 *  落点:能开子会话才给「开始」,子会话里 / 没本机引擎回落「新会话」;收件箱先问卡有按钮;
 *  挂着跨过 7 天,点的那一下不执行、定格成已过期。
 *  模型:药丸上写的 = 交给落点的那张卡上写的(具体 id);认不出的名字不发原串;改过的只算这一张。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const resolveModelName = vi.fn()
vi.mock('../../services/backendService', async (orig) => ({ ...(await orig() as object), resolveModelName: (...a: unknown[]) => resolveModelName(...a), getSessionCardMarks: async () => ({}), postMuseFeedback: async () => ({}), postSessionCardMarks: async () => ({}) }))

const { TaskCards, TASK_CARD_TTL_MS, taskPickKey } = await import('./TaskCards')
const { ChoiceDeck } = await import('../../components/ChoiceRows')
const { taskModelOf, useTaskPicks } = await import('./taskModel')
const { runTaskCard } = await import('./taskLanding')
const { useApp } = await import('../../stores/appStore')
await import('../../tangu/store/standalone')
const { translate } = await import('../../i18n')

let n = 0
/** 每张卡标题不同:处理记录按内容记,上一条用例点过的不能把这一条也定格了。 */
const card = (over: Record<string, unknown> = {}) => ({ title: `T${++n}`, prompt: 'p', ...over }) as any
function mount(props: Record<string, unknown>, deck?: Record<string, unknown>): HTMLDivElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const el = createElement(TaskCards as any, { tasks: [card()], ownerId: `m${Math.random()}`, onTask: () => true, ...props })
  act(() => createRoot(host).render(deck ? createElement(ChoiceDeck.Provider, { value: deck as any }, el) : el))
  return host
}
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.t2-taskcard-choices .cr-row')]
const labels = (host: HTMLElement): string[] => rows(host).map((b) => (b.querySelector('.cr-label')?.textContent || '').trim())
const land = async (host: HTMLElement, l: string) => { await act(async () => { host.querySelector<HTMLButtonElement>(`[data-task-landing="${l}"]`)!.click() }); await settle() }
const pill = (host: HTMLElement) => host.querySelector<HTMLElement>('.t2-taskcard-model')!
/** 等于用户在第一张卡的药丸里改了一次。 */
const changePick = (ownerId: string, c: any, v: Record<string, unknown>): void => { act(() => useTaskPicks.setState({ [taskPickKey(ownerId, 0, c)]: v } as any)) }
const M = (id: string, name: string) => ({ id, name, provider: 'forsion', source: 'forsion', modelType: 'llm', thinkingLevels: ['off', 'low', 'medium', 'high', 'max'] })

beforeEach(() => {
  ;(window as any).tangu = { backendStatus: () => {} }
  resolveModelName.mockReset().mockImplementation(async (_t: unknown, name: string) => (name === 'kimi' ? { id: 'pr-kimi', name: 'Kimi K3' } : name === 'gpt' ? { reason: 'ambiguous', candidates: ['A', 'B'] } : { reason: 'unknown' }))
  useTaskPicks.setState({}, true)
  useApp.setState({
    sessions: [{ id: 'S1', title: 'p', model_id: 'pr-main', agent_config: { thinkingLevel: 'high' } }, { id: 'S2', title: 'c', parent_session_id: 'S1', model_id: 'pr-main' }] as any,
    configBySession: {}, modelsResp: { models: [M('pr-main', 'GPT 6 Luna'), M('pr-kimi', 'Kimi K3'), M('pr-ds', 'DS 4.1 Flash')], defaultModelId: 'pr-ds', directProviders: [], childThinking: true } as any,
  })
})

describe('TaskCards 落点', () => {
  it('主会话给「开始」(唯一实心、数字 1),子会话里回落「新会话」', () => {
    const host = mount({ sessionId: 'S1' })
    expect(labels(host)).toEqual([translate('chat.task.start'), translate('chat.task.here'), translate('chat.task.museShort')])
    expect(rows(host).map((b) => b.classList.contains('is-primary'))).toEqual([true, false, false])
    expect(rows(host)[0].title).toContain('1')
    expect(host.querySelector('[data-task-landing="ignore"]')).toBeTruthy()
    const kid = labels(mount({ sessionId: 'S2' }))
    expect(kid).not.toContain(translate('chat.task.start'))
    expect(kid).toContain(translate('chat.task.askNew'))
  })
  it('追踪卡实心那颗是「交给 Muse」,药丸照样在', () => {
    const host = mount({ sessionId: 'S1', tasks: [card({ track: true })] })
    expect(labels(host)).toEqual([translate('chat.task.museShort'), translate('chat.task.start'), translate('chat.task.here')])
    expect(rows(host)[0].classList.contains('is-primary')).toBe(true)
    expect(pill(host)).toBeTruthy()
  })
  it('收件箱先问卡有「新会话」按钮,没有 ✕', () => {
    const host = mount({ noHere: true, tasks: [card({ ask: true })] })
    expect(labels(host)).toEqual([translate('chat.task.askNew')])
    expect(host.querySelector('[data-task-landing="ignore"]')).toBeNull()
  })
  it('挂着跨过 7 天:点了不执行,定格成已过期', async () => {
    const onTask = vi.fn()
    const now = Date.now()
    const host = mount({ sessionId: 'S1', createdAt: now - TASK_CARD_TTL_MS + 1000, onTask })
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000)
    await act(async () => { rows(host)[0].click() })
    expect(onTask).not.toHaveBeenCalled()
    expect(host.querySelector('.t2-taskcard')!.getAttribute('data-task-state')).toBe('expired')
    vi.restoreAllMocks()
  })
  it('✕ = 忽略,记成处理过', async () => {
    const onTask = vi.fn(() => true)
    const host = mount({ sessionId: 'S1', onTask })
    await land(host, 'ignore')
    expect(onTask).toHaveBeenCalledWith(expect.anything(), 'ignore')
    expect(host.querySelector('.t2-taskcard')!.getAttribute('data-task-state')).toBe('ignore')
  })
  it('卡片堆换卡冷却中:按钮、数字键、✕ 都不生效;过了冷却数字键 2 = 在这里做', async () => {
    const corner = document.createElement('span')
    document.body.appendChild(corner)
    const onTask = vi.fn(() => true)
    const cold = mount({ sessionId: 'S1', onTask }, { inDeck: true, armed: false, busy: false, corner })
    const key = (host: HTMLElement, k: string) => act(async () => { host.querySelector('.cr')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
    await act(async () => { rows(cold)[0].click(); corner.querySelector<HTMLButtonElement>('[data-task-landing="ignore"]')!.click() })
    await key(cold, '1'); await settle()
    expect(onTask).not.toHaveBeenCalled()
    const warm = mount({ sessionId: 'S1', onTask }, { inDeck: true, armed: true, busy: false, corner })
    await key(warm, '2'); await settle()
    expect(onTask).toHaveBeenCalledWith(expect.anything(), 'here')
  })
})

describe('TaskCards 模型药丸', () => {
  const started = async (tasks: any[], before?: (host: HTMLElement) => Promise<void> | void, props: Record<string, unknown> = {}) => {
    const onTask = vi.fn((_c: any, _l: string) => true)
    const host = mount({ sessionId: 'S1', tasks, onTask, ...props })
    await settle(); await before?.(host)
    const shown = { model: pill(host).dataset.taskModel, thinking: pill(host).dataset.taskThinking }
    await land(host, props.noHere ? 'new' : 'child')
    return { shown, sent: onTask.mock.calls[0]?.[0] }
  }
  it('没人指定:写当前会话的模型和思考档,照它发', async () => {
    const { shown, sent } = await started([card()])
    expect(shown).toEqual({ model: 'pr-main', thinking: 'high' })
    expect(sent).toMatchObject({ model: 'pr-main', thinking: 'high' })
  })
  it('AI 写的名字换成引擎认出的 id,连同它写的思考档', async () => {
    const { shown, sent } = await started([card({ model: 'kimi', thinking: 'low' })])
    expect(shown).toEqual({ model: 'pr-kimi', thinking: 'low' })
    expect(sent).toMatchObject({ model: 'pr-kimi', thinking: 'low' })
  })
  it.each(['gpt', 'nope'])('认不出 / 有歧义(%s):显示并发出当前会话的模型,不发原串', async (model) => {
    const { shown, sent } = await started([card({ model })])
    expect(shown.model).toBe('pr-main')
    expect(sent.model).toBe('pr-main')
  })
  it('引擎还没答就点「开始」、随后认不出:先不开始,说明原因;再点才开始', async () => {
    let answer!: (v: unknown) => void
    resolveModelName.mockImplementation(() => new Promise((r) => { answer = r }))
    const toast = vi.spyOn(useApp.getState(), 'toast')
    const onTask = vi.fn(() => true)
    const host = mount({ sessionId: 'S1', tasks: [card({ model: 'slowmodel' })], onTask })
    expect(pill(host).textContent).toContain('slowmodel')
    await land(host, 'child')
    await act(async () => { answer({ reason: 'unknown' }) }); await settle()
    expect(onTask).not.toHaveBeenCalled()
    expect(toast.mock.calls[0]?.[0]).toContain('slowmodel')
    await land(host, 'child')
    expect(onTask).toHaveBeenCalledTimes(1)
  })
  it('用户改过的:重挂还在,不影响下一张,也不改当前会话', async () => {
    const a = card({ model: 'kimi' })
    const ownerId = 'keep'
    mount({ sessionId: 'S1', tasks: [a], ownerId }); await settle()
    changePick(ownerId, a, { model: { id: 'pr-ds' }, thinking: 'max' })
    const { shown, sent } = await started([a], undefined, { ownerId })
    expect(shown).toEqual({ model: 'pr-ds', thinking: 'max' })
    expect(sent).toMatchObject({ model: 'pr-ds', thinking: 'max' })
    expect((await started([card()], undefined, { ownerId })).shown.model).toBe('pr-main')
    expect(useApp.getState().sessions[0].model_id).toBe('pr-main')
  })
  it('同名同任务书、只有模型不同的两张卡:改第一张不带到第二张', async () => {
    const a = card({ model: 'kimi' })
    const host = mount({ sessionId: 'S1', ownerId: 'twins', tasks: [a, { ...a, model: undefined }] }); await settle()
    changePick('twins', a, { model: { id: 'pr-ds' } })
    await settle()
    expect([...host.querySelectorAll<HTMLElement>('.t2-taskcard-model')].map((x) => x.dataset.taskModel)).toEqual(['pr-ds', 'pr-main'])
  })
  it('点了「开始」、等引擎那一下被撤回:不开始', async () => {
    let answer!: (v: unknown) => void
    resolveModelName.mockImplementation(() => new Promise((r) => { answer = r }))
    const onTask = vi.fn(() => true)
    const host = mount({ sessionId: 'S1', tasks: [card({ id: 'w1', model: 'slowkimi' })], onTask }); await settle()
    await land(host, 'child')
    await act(async () => {
      useApp.setState({ messagesBySession: { S1: [{ id: 'x', role: 'assistant', status: 'done', content: '```forsion-task\nwithdraw: w1\nreason: r\n```' }] as any } })
      answer({ id: 'pr-kimi', name: 'Kimi K3' })
    }); await settle()
    expect(onTask).not.toHaveBeenCalled()
    expect(host.querySelector('.t2-taskcard')!.getAttribute('data-task-state')).toBe('withdrawn')
    useApp.setState({ messagesBySession: {} })
  })
  it('焦点停在药丸上按 1:照样是「开始」', async () => {
    const onTask = vi.fn((_c: any, _l: string) => true)
    const host = mount({ sessionId: 'S1', onTask }); await settle()
    await act(async () => { pill(host).querySelector('.model-pill-btn')!.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })) })
    await settle()
    expect(onTask.mock.calls[0]?.[1]).toBe('child')
  })
  it('「新会话」:模型和思考档跟着这次发送走,不碰空白新对话的草稿', async () => {
    const send = vi.fn(async () => true)
    const old = useApp.getState().send
    useApp.setState({ send, newChatModel: 'pr-draft' } as any)
    await runTaskCard(card({ model: 'pr-kimi', thinking: 'low' }), 'new', null)
    expect((send.mock.calls[0] as unknown[])[8]).toEqual({ fresh: { model: 'pr-kimi', thinkingLevel: 'low' } })
    expect(useApp.getState().newChatModel).not.toBe('pr-kimi')
    useApp.setState({ send: old, newChatModel: null } as any)
  })
  it('「在这里做」不看药丸:原卡原样交出去', async () => {
    const onTask = vi.fn((_c: any, _l: string) => true)
    const c = card({ model: 'kimi' })
    const host = mount({ sessionId: 'S1', tasks: [c], onTask })
    await settle(); await land(host, 'here')
    expect(onTask.mock.calls[0]).toEqual([c, 'here'])
  })
  it('收件箱没有当前会话:默认模型;开着 Ultra、没点名思考档就不带档位', async () => {
    useApp.setState({ cfg: { ...useApp.getState().cfg, modelId: 'pr-kimi' }, desktopConfig: { lastThinkingLevel: 'max', lastUltra: true } as any })
    const { shown, sent } = await started([card()], undefined, { noHere: true, sessionId: undefined })
    expect(shown.model).toBe('pr-kimi')
    expect([sent.model, sent.thinking]).toEqual(['pr-kimi', undefined])
  })
  it('老引擎(不收思考档):药丸只写模型,也不发思考档', async () => {
    useApp.setState({ modelsResp: { ...useApp.getState().modelsResp!, childThinking: undefined } })
    const { shown, sent } = await started([card({ thinking: 'low' })])
    expect([shown.thinking, sent.thinking]).toEqual([undefined, undefined])
  })
  it('taskModelOf:没读到目录算「没确认成」,不说成没有这个模型', () => {
    const base = { modelId: 'b' }
    expect(taskModelOf({ model: 'x' }, undefined, { reason: 'catalog_error' }, base).problem).toBe('catalog_error')
    expect(taskModelOf({ model: 'x' }, undefined, null, base)).toMatchObject({ modelId: 'b', active: 'session', problem: 'unchecked' })
    expect(taskModelOf({ model: 'x' }, undefined, undefined, base).pending).toBe(true)
  })
})
