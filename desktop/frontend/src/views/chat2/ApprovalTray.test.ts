// @vitest-environment happy-dom
/**
 * 托盘(10-23 起是对话末尾的卡片堆)的三条行为(评审 09-27):
 *  ① 展开项钉住 —— 插到它前面的新条目(并行团队里排在前面的成员晚来的审批 / 提问)只垫到后面,
 *     不把正在看的这项顶掉(草稿会丢,冷却过后还会点到顶上来的那张);它离开列表才回落到最早那项。
 *  ② 同一项不送第二次(第二次必然 410);没送达(返回 false)才解锁重试。锁在托盘层,卡片重挂不丢。
 *  ③ 换卡冷却:展开项一换,冷却期内的提交一律不送(鼠标、键盘都算)。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { TrayItem } from './approvalQueue'

const { ApprovalTray, DeckPill } = await import('./ApprovalTray')

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers() })

const ask = (id: string, messageId: string, question: string): TrayItem =>
  ({ kind: 'inquiry', id, messageId, req: { inquiryId: id, runId: 'r', question, options: ['yes', 'no'], status: 'pending' } })
const apv = (id: string, messageId: string, preview: string): TrayItem =>
  ({ kind: 'approval', id, messageId, req: { approvalId: id, runId: 'r', name: 'run_bash', preview, status: 'pending' } })

const render = (items: TrayItem[], onAnswer = vi.fn(), onDecide = vi.fn()) =>
  act(async () => root.render(React.createElement(ApprovalTray, { items, onAnswer, onDecide })))
const body = () => host.querySelector<HTMLElement>('.t2c-apv-body')!
const optionBtn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.inquiry-choices .cr-row')].find((b) => b.querySelector('.cr-label')?.textContent === label)!
const kind = () => host.querySelector('.t2c-apv-top .cr-top-kind')?.textContent

it('① 展开项钉住:更早的消息后来插进一条,它只垫到后面;展开项离开后才回落到最早那项', async () => {
  const b = ask('q-b', 'm-b', 'Question from B')
  const a = apv('a-a', 'm-a', '$ from A')
  await render([b])
  expect(body().dataset.trayMsg).toBe('m-b')
  await render([a, b]) // A 的消息排在前面(并行团队里先激活的成员),它的审批晚到
  expect(body().dataset.trayMsg, '正在看的提问被新插进来的审批顶掉了').toBe('m-b')
  expect(host.querySelector('.inquiry-q-text')?.textContent).toContain('Question from B')
  expect(kind(), '顶行写眼前这件的事由(A 细节 1),不再另起「等你处理 · n · 还有…」一行').toBe('提问')
  expect(host.querySelector('.t2c-apv-more')).toBeNull()
  expect(host.querySelector('.t2c-apv-n')?.textContent).toBe('2 / 2')
  expect(host.querySelector('.t2c-apv')?.getAttribute('data-peek')).toBe('1')
  await render([a]) // B 答完离开托盘 → 回落到最早那项
  expect(body().dataset.trayMsg).toBe('m-a')
})

it('①b 顶行「事由 · 为什么」+ 翻页,不露工具名,没有折叠(A 细节 1)', async () => {
  await render([apv('a1', 'm1', '$ one'), apv('a2', 'm1', '$ two'), apv('a3', 'm1', '$ three')])
  expect(kind()).toBe('运行命令')
  expect(host.querySelector('.t2c-apv-top')?.textContent).not.toContain('run_bash')
  expect(host.querySelector('.t2c-apv-head'), '折叠去掉了').toBeNull()
  expect(host.querySelector('.t2c-apv-n')?.textContent).toBe('1 / 3')
})

it('② 同一项连点只送一次;没送达(返回 false)才解锁,可以重试', async () => {
  let resolveFirst!: (ok: boolean) => void
  const onAnswer = vi.fn()
    .mockImplementationOnce(() => new Promise<boolean>((r) => { resolveFirst = r }))
    .mockImplementation(() => Promise.resolve(true))
  vi.useFakeTimers()
  await render([ask('q1', 'm1', 'Pick one')], onAnswer)
  await act(async () => { vi.advanceTimersByTime(400) }) // 过了换卡冷却
  await act(async () => { optionBtn('yes').click(); optionBtn('yes').click() })
  expect(onAnswer).toHaveBeenCalledTimes(1)
  expect(body().classList.contains('is-sent')).toBe(true)
  await act(async () => { resolveFirst(false) }) // 没送达
  expect(body().classList.contains('is-sent')).toBe(false)
  await act(async () => { optionBtn('no').click() })
  expect(onAnswer).toHaveBeenCalledTimes(2)
  expect(onAnswer.mock.calls[1]).toEqual(['m1', 'q1', 'no'])
})

it('③ 换卡冷却:点 › 换卡后,冷却内的点击不送(JS 层拦,键盘回车同样拦),ARM_MS 后才送', async () => {
  const onAnswer = vi.fn(() => Promise.resolve(true))
  vi.useFakeTimers()
  await render([ask('q1', 'm1', 'First'), ask('q2', 'm2', 'Second')], onAnswer)
  await act(async () => { vi.advanceTimersByTime(400) })
  expect(body().classList.contains('is-arming')).toBe(false)
  await act(async () => { host.querySelector<HTMLButtonElement>('.t2c-apv-nav[data-dir="next"]')!.click() })
  expect(body().dataset.trayMsg).toBe('m2')
  expect(body().classList.contains('is-arming')).toBe(true)
  // happy-dom 的 click() 不看 CSS pointer-events:这里拦住的只能是 submit 里的冷却判断
  await act(async () => { optionBtn('yes').click() })
  expect(onAnswer, '冷却期内的点击被送出去了').not.toHaveBeenCalled()
  // 数字键直选(A 细节 5)同样挡:ChoiceRows 读 ChoiceDeck.armed
  await act(async () => { optionBtn('yes').dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })) })
  expect(onAnswer, '冷却期内按数字键被送出去了').not.toHaveBeenCalled()
  await act(async () => { vi.advanceTimersByTime(400) })
  expect(body().classList.contains('is-arming')).toBe(false)
  await act(async () => { optionBtn('yes').click() })
  expect(onAnswer).toHaveBeenCalledWith('m2', 'q2', 'yes')
})

it('④ 任务卡垫底且不挡路:停在任务卡上时来了审批,换到审批', async () => {
  const task = { kind: 'task', id: 'task:m0:0', messageId: 'm0', doneKey: 's:x', card: { title: 'Later', prompt: 'do it' } } as const
  await render([task as never])
  expect(body().dataset.trayKind).toBe('task')
  expect(kind()).toBe('任务卡')
  await render([apv('a1', 'm1', '$ make'), task as never])
  expect(body().dataset.trayKind, '审批来了还停在任务卡上').toBe('approval')
})

it('⑤ 卡片堆挪位置(画布模式切换 = 重挂)后,已送出的那项照样锁着(Codex 10-23)', async () => {
  const onAnswer = vi.fn(() => new Promise<boolean>(() => {})) // 一直没回执
  vi.useFakeTimers()
  const q = ask('q1', 'm1', 'Pick one')
  await act(async () => root.render(React.createElement(ApprovalTray, { items: [q], onAnswer, onDecide: vi.fn(), sessionId: 's-lock' })))
  await act(async () => { vi.advanceTimersByTime(400) })
  await act(async () => { optionBtn('yes').click() })
  await act(async () => root.unmount())
  root = createRoot(host)
  await act(async () => root.render(React.createElement(ApprovalTray, { items: [q], onAnswer, onDecide: vi.fn(), sessionId: 's-lock' })))
  await act(async () => { vi.advanceTimersByTime(400) })
  await act(async () => { optionBtn('yes').click() })
  expect(onAnswer).toHaveBeenCalledTimes(1)
})

it('⑥ 回执只给本端送达的:答完离开、下一张顶上来时顶上一行「已回答 · …」;在别处答掉离开的不写', async () => {
  const onAnswer = vi.fn(() => Promise.resolve(true))
  vi.useFakeTimers()
  const q1 = ask('q1', 'm1', 'First'); const q2 = ask('q2', 'm2', 'Second'); const q3 = ask('q3', 'm3', 'Third')
  await render([q1, q2, q3], onAnswer)
  expect(host.querySelector('[data-deck-receipt]')).toBeNull()
  await act(async () => { vi.advanceTimersByTime(400) })
  await act(async () => { optionBtn('yes').click() })
  expect(onAnswer).toHaveBeenCalledTimes(1)
  expect(host.querySelector('.inquiry-choices [data-choice="o0"]')?.classList.contains('is-chosen'), '选中那行留下').toBe(true)
  await render([q2, q3], onAnswer) // 引擎收下,它离开
  expect(body().dataset.trayMsg).toBe('m2')
  expect(host.querySelector('[data-deck-receipt]')?.textContent).toBe('已回答 · yes')
  expect(host.querySelector('.inquiry-choices .is-chosen'), '下一张不带上一张的选中').toBeNull()
  await render([q3], onAnswer) // q2 在别处被答掉
  expect(host.querySelector('[data-deck-receipt]'), '别处答掉的不能写成本端的回执').toBeNull()
})

it('⑦ 翻走再翻回同一张也要重新冷却;按住不放的数字 / 带 Shift 的回车不算一次决定(Codex 12-19)', async () => {
  const onAnswer = vi.fn(() => Promise.resolve(true))
  vi.useFakeTimers()
  await render([ask('q1', 'm1', 'First'), ask('q2', 'm2', 'Second')], onAnswer)
  await act(async () => { vi.advanceTimersByTime(400) }) // q1 已过冷却
  await act(async () => { host.querySelector<HTMLButtonElement>('.t2c-apv-nav[data-dir="next"]')!.click() })
  await act(async () => { vi.advanceTimersByTime(100) })
  await act(async () => { host.querySelector<HTMLButtonElement>('.t2c-apv-nav[data-dir="prev"]')!.click() })
  expect(body().dataset.trayMsg).toBe('m1')
  expect(body().classList.contains('is-arming'), '翻回来的 q1 直接能点').toBe(true)
  await act(async () => { optionBtn('yes').click() })
  expect(onAnswer, '翻回来冷却内送出去了').not.toHaveBeenCalled()
  await act(async () => { vi.advanceTimersByTime(400) })
  const key = (init: KeyboardEventInit) => act(async () => { optionBtn('yes').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) })
  await key({ key: '1', repeat: true })
  expect(onAnswer, '按住不放的重复按键答了题').not.toHaveBeenCalled()
  const ev = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
  await act(async () => { optionBtn('yes').dispatchEvent(ev) })
  expect(ev.defaultPrevented, 'Shift+回车在按钮上要连浏览器自带的激活一起取消').toBe(true)
  await key({ key: '1' })
  expect(onAnswer).toHaveBeenCalledWith('m1', 'q1', 'yes')
})

it('⑧ 引擎回 410(别处先答 / 过期):卡离开,但不写「已回答」回执', async () => {
  const onAnswer = vi.fn(() => Promise.resolve('gone' as const))
  vi.useFakeTimers()
  const q1 = ask('q1', 'm1', 'First'); const q2 = ask('q2', 'm2', 'Second')
  await render([q1, q2], onAnswer as never)
  await act(async () => { vi.advanceTimersByTime(400) })
  await act(async () => { optionBtn('yes').click() })
  await render([q2], onAnswer as never)
  expect(host.querySelector('[data-deck-receipt]'), '没被接受的决定写成了回执').toBeNull()
})

it('⑨ 最后一张退场途中又来一张:卡位撤掉退场的 inert,新卡能点(Codex 12-19)', async () => {
  const q1 = ask('q1', 'm1', 'First')
  await act(async () => root.render(React.createElement(ApprovalTray, { items: [q1], onAnswer: vi.fn(), onDecide: vi.fn(), leaving: true })))
  const slot = host.querySelector<HTMLElement>('.t2c-apv-slot')!
  expect(slot.inert).toBe(true)
  await act(async () => root.render(React.createElement(ApprovalTray, { items: [ask('q2', 'm2', 'Second')], onAnswer: vi.fn(), onDecide: vi.fn(), leaving: false })))
  expect(host.querySelector<HTMLElement>('.t2c-apv-slot')!.inert, '新卡继承了退场的 inert').toBe(false)
})

it('④ engine notice (DSH waiting in the workbench): the sentence in the UI language, and the plugin\'s menu item as its button', async () => {
  const { registerEngineHarness } = await import('../../amadeus/plugins/engineHarness')
  const run = vi.fn()
  const reg = registerEngineHarness('dsh2forsion', { engineId: 'dsh', sessionActions: [{ id: 'open-in-workbench', label: { zh: '在 DSH 工作台里打开', en: 'Open in the DSH workbench' }, run }] }, () => true)
  try {
    const notice = { id: 'dsh-approval-A1', text: { zh: 'DSH 在工作台里等你批准', en: 'DSH is waiting for your approval in the workbench' }, action: { id: 'open-in-workbench', label: { zh: '打开工作台', en: 'Open the workbench' } } }
    const item = { kind: 'notice' as const, id: 'notice:dsh-approval-A1', messageId: '', notice, engineId: 'dsh', agentSlug: 'dsh-agent' }
    await act(async () => root.render(React.createElement(ApprovalTray, { items: [item], sessionId: 's1', onAnswer: vi.fn(), onDecide: vi.fn() })))
    expect(kind()).toBe('等你批准')
    expect(host.querySelector('[data-engine-notice]')?.textContent).toContain('DSH 在工作台里等你批准')
    const btn = host.querySelector<HTMLButtonElement>('[data-engine-notice-action="open-in-workbench"]')!
    expect(btn.textContent).toBe('打开工作台')
    await act(async () => btn.click())
    expect(run).toHaveBeenCalledWith({ sessionId: 's1', agentSlug: 'dsh-agent' })
    // 插件没登记这一项(网页 / 手机、插件停用):只有那句话
    await act(async () => root.render(React.createElement(ApprovalTray, { items: [{ ...item, engineId: 'other' }], sessionId: 's1', onAnswer: vi.fn(), onDecide: vi.fn() })))
    expect(host.querySelector('[data-engine-notice-action]')).toBeNull()
    expect(host.querySelector('[data-engine-notice]')?.textContent).toContain('DSH 在工作台里等你批准')
  } finally { reg.dispose() }
})

it('待处理卡片重新露出就收起提示，草稿伸缩和滚动都按当前可视范围判断', async () => {
  const stream = document.createElement('div')
  stream.innerHTML = '<div class="t2-stream-inner"><div data-pending-deck><div class="t2c-apv"></div></div></div>'
  const deck = stream.querySelector('.t2c-apv')!
  const composer = document.createElement('div')
  const row = document.createElement('div')
  row.className = 't2-deckpill-row'
  const input = document.createElement('div')
  composer.append(row, input)
  const pill = () => host.querySelector('[data-deck-pill]')
  let cardTop = 510
  let composerTop = 480
  stream.getBoundingClientRect = () => new DOMRect(0, 30, 800, 740)
  deck.getBoundingClientRect = () => new DOMRect(0, cardTop, 700, 138)
  const edge = () => composerTop - (pill() ? 40 : 0)
  composer.getBoundingClientRect = () => new DOMRect(0, edge(), 800, 770 - edge())
  row.getBoundingClientRect = () => new DOMRect(0, edge() + 8, 800, pill() ? 28 : 0)
  input.getBoundingClientRect = () => new DOMRect(0, composerTop + 8, 800, 100)
  const observed = new Set<Element>()
  let notify!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { notify = cb }
    observe(el: Element) { observed.add(el) }
    disconnect() { observed.clear() }
  })
  await act(async () => root.render(React.createElement(DeckPill, {
    rootRef: { current: stream }, composerRef: { current: composer }, count: 1, onClick: vi.fn(),
  })))
  expect(observed.has(composer)).toBe(true)
  expect(pill()).toBeTruthy()
  composerTop = 660 // 收起多行草稿；没有 scroll，也没有增减待办
  await act(async () => notify())
  expect(pill()).toBeNull()
  cardTop = 720
  await act(async () => { stream.dispatchEvent(new Event('scroll')) })
  expect(pill()).toBeTruthy()
  cardTop = 640 // 卡片刚好落在提示行里，不能让提示挡住原本能露出的卡片
  await act(async () => { stream.dispatchEvent(new Event('scroll')) })
  expect(pill()).toBeNull()
  cardTop = 662
  await act(async () => notify())
  expect(pill()).toBeTruthy()
  cardTop -= 4
  await act(async () => { deck.dispatchEvent(new Event('animationend')) })
  expect(pill()).toBeNull()
  await act(async () => root.render(null))
  expect(observed.size).toBe(0)
})

it('④ 私聊里子会话的审批:标出是哪个话题在等,批准按子会话兑现(12-19 用户选 B)', async () => {
  vi.useFakeTimers()
  const onDecide = vi.fn(() => Promise.resolve(true))
  const onDecideIn = vi.fn(() => Promise.resolve(true))
  const item = { kind: 'child-approval' as const, id: 'apv-k', messageId: 'km1', childId: 'kid-1', childTitle: '整理报销',
    req: { approvalId: 'apv-k', runId: 'kr', name: 'run_bash', preview: '$ ls', status: 'pending' as const } }
  await act(async () => root.render(React.createElement(ApprovalTray, { items: [item], onAnswer: vi.fn(), onDecide, onDecideIn, sessionId: 'dm-1' })))
  // 12-19 观感 A:哪个话题在等写在顶行「事由 · 为什么」的后半句
  expect(host.querySelector('.t2c-apv-top [data-child-approval="kid-1"]')?.textContent).toContain('「整理报销」要你批准')
  expect(kind()).toBe('运行命令')
  await act(async () => { vi.advanceTimersByTime(400) }) // 换卡冷却
  await act(async () => { host.querySelector<HTMLButtonElement>('.approval-choices [data-choice="approve"]')!.click() })
  expect(onDecideIn).toHaveBeenCalledWith('kid-1', 'km1', 'apv-k', 'approve', undefined)
  expect(onDecide).not.toHaveBeenCalled()
})
