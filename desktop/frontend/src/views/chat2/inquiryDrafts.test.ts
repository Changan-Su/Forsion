// @vitest-environment happy-dom
/** 提问卡里打了一半的字:真 store + 真卡片堆,提问一结束字就该在它那个会话的草稿末尾。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { InquiryRequest, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { useApp } from '../../stores/appStore'
import { INQUIRY_SKIPPED_ANSWER, pendingPromptsOf } from './approvalQueue'
import { bindDraftRecall, setDraftField, useComposerDrafts } from './composerDrafts'

const { ApprovalTray } = await import('./ApprovalTray')

type Sent = boolean | 'gone'
let host: HTMLDivElement
let root: Root
let onAnswer: ReturnType<typeof vi.fn<(m: string, id: string, a: string) => Promise<Sent>>>

const ask = (id: string, over: Partial<InquiryRequest> = {}): InquiryRequest =>
  ({ inquiryId: id, runId: 'r', question: `Question ${id}`, options: ['yes', 'no'], status: 'pending', ...over })
const msg = (inquiries: InquiryRequest[]): UiMessage => ({ id: 'm', role: 'assistant', content: '', status: 'streaming', timestamp: 1, inquiries })
const put = (sid: string, ...inquiries: InquiryRequest[]) => useApp.setState((s) => ({ messagesBySession: { ...s.messagesBySession, [sid]: [msg(inquiries)] } }))
const draftOf = (sid: string) => useComposerDrafts.getState()[sid]?.text ?? ''

function View({ sid }: { sid: string }) {
  const items = pendingPromptsOf(useApp((s) => s.messagesBySession[sid]))
  return React.createElement(ApprovalTray, { key: sid, sessionId: sid, items, onAnswer, onDecide: vi.fn() })
}
const show = (sid: string) => act(async () => root.render(React.createElement(View, { sid })))
const settle = (sid: string, ...q: InquiryRequest[]) => act(async () => put(sid, ...q))
const field = () => host.querySelector<HTMLInputElement>('.cr-free input')!
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text)
  field().dispatchEvent(new Event('input', { bubbles: true }))
})
const click = (sel: string) => act(async () => { host.querySelector<HTMLElement>(sel)!.click() })
const armed = () => act(async () => { vi.advanceTimersByTime(400) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onAnswer = vi.fn(async () => true as Sent)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useApp.setState({ messagesBySession: {}, runningBySession: {} })
  useComposerDrafts.setState({}, true)
  vi.unstubAllGlobals(); vi.useRealTimers()
})

it.each([
  ['停止 / 超时 / run 结束', { status: 'expired' as const }],
  ['别处先答', { status: 'answered' as const, answer: 'no' }],
])('%s:问题和已打的字进草稿,只搬一次', async (_name, end) => {
  put('A', ask('e1')); await show('A')
  await type('half an ans')
  expect(draftOf('A')).toBe('')
  await settle('A', ask('e1', end))
  expect(draftOf('A')).toBe('Question e1\nhalf an ans')
  await settle('A', ask('e1', end)) // 同一条提问的消息再更新一次
  expect(draftOf('A')).toBe('Question e1\nhalf an ans')
})

it('已有草稿一字不动,只在后面追加;召回历史消息时追加到召回前的草稿', async () => {
  setDraftField('A', 'text', '  my draft\n')
  put('A', ask('d1')); await show('A')
  await type('typed')
  await settle('A', ask('d1', { status: 'expired' }))
  expect(draftOf('A')).toBe('  my draft\n\n\nQuestion d1\ntyped')

  put('A', ask('d2')); await show('A')
  await type('again')
  setDraftField('A', 'text', 'recalled message')
  const off = bindDraftRecall('A', () => setDraftField('A', 'text', 'stash'))
  await settle('A', ask('d2', { status: 'expired' }))
  off()
  expect(draftOf('A')).toBe('stash\n\nQuestion d2\nagain')
})

it('没打字、只有空白、打了又删光:什么都不搬', async () => {
  put('A', ask('b1'), ask('b2')); await show('A')
  await type('   ')
  await click('[data-dir="next"]')
  await type('x'); await type('')
  await settle('A', ask('b1', { status: 'expired' }), ask('b2', { status: 'expired' }))
  expect(draftOf('A')).toBe('')
})

it('切到另一张、切会话再回来:字还在卡里,不进草稿;在别的会话里时结束,进原会话的草稿', async () => {
  put('A', ask('s1'), ask('s2')); put('B', ask('s3')); await show('A')
  await type('one')
  await click('[data-dir="next"]')
  expect(field().value).toBe('')
  await click('[data-dir="prev"]')
  expect(field().value).toBe('one')
  await show('B')
  expect(field().value).toBe('')
  await show('A')
  expect(field().value).toBe('one')
  expect(useComposerDrafts.getState()).toEqual({})
  await show('B')
  await settle('A', ask('s1', { status: 'expired' }), ask('s2'))
  expect(draftOf('A')).toBe('Question s1\none')
  expect(draftOf('B')).toBe('')
})

it('自己答了不搬:发打的字、点选项都算;结果事件先于回执到也一样', async () => {
  put('A', ask('o1')); await show('A'); await type('mine'); await armed()
  let ok!: (v: Sent) => void
  onAnswer.mockImplementationOnce(() => new Promise((r) => { ok = r }))
  await click('.cr-go')
  expect(onAnswer).toHaveBeenCalledWith('m', 'o1', 'mine')
  await settle('A', ask('o1', { status: 'answered', answer: 'mine' }))
  await act(async () => ok(true))
  expect(draftOf('A')).toBe('')

  await settle('A', ask('o2')); await type('unused'); await armed()
  await click('[data-choice="o0"]')
  await settle('A', ask('o2', { status: 'answered', answer: 'yes' }))
  expect(draftOf('A')).toBe('')
})

it('跳过不占数字键;只收固定选项的确认和计划审阅没有跳过', async () => {
  put('A', ask('n1')); await show('A'); await armed()
  const key = (k: string) => act(async () => { host.querySelector('.inquiry-choices')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
  await key('4')
  expect(onAnswer).not.toHaveBeenCalled()
  expect(host.querySelector('[data-choice="skip"]')).not.toBeNull()
  await settle('A', ask('n2', { allowFreeText: false }))
  expect(host.querySelector('.inquiry-choices')).not.toBeNull()
  expect(host.querySelector('[data-choice="skip"]')).toBeNull()
  await settle('A', ask('n3', { kind: 'plan' }))
  expect(host.querySelector('[data-choice="skip"]')).toBeNull()
})

it('跳过:发出约定的整句,卡片离开;打了一半的字没发出去,接到草稿末尾', async () => {
  put('A', ask('k1')); await show('A'); await type('half'); await armed()
  await click('[data-choice="skip"]')
  expect(onAnswer).toHaveBeenCalledWith('m', 'k1', INQUIRY_SKIPPED_ANSWER)
  await settle('A', ask('k1', { status: 'answered', answer: INQUIRY_SKIPPED_ANSWER }))
  expect(draftOf('A')).toBe('Question k1\nhalf')
})

it('发送失败:字还在卡里;提问随后过期才搬', async () => {
  put('A', ask('f1')); await show('A'); await type('retry me'); await armed()
  onAnswer.mockResolvedValueOnce(false)
  await click('.cr-go')
  expect(field().value).toBe('retry me')
  expect(draftOf('A')).toBe('')
  await settle('A', ask('f1', { status: 'expired' }))
  expect(draftOf('A')).toBe('Question f1\nretry me')
})

it('发出时提问已经结束(410):没被接受的字进草稿;回执丢了但答案其实送到了:不搬', async () => {
  put('A', ask('g1')); await show('A'); await type('too late'); await armed()
  onAnswer.mockImplementationOnce(async () => { put('A', ask('g1', { status: 'expired' })); return 'gone' })
  await click('.cr-go')
  expect(draftOf('A')).toBe('Question g1\ntoo late')

  useComposerDrafts.setState({}, true)
  await settle('A', ask('g3')); await type('same'); await armed()
  onAnswer.mockImplementationOnce(async () => { put('A', ask('g3', { status: 'answered', answer: 'same' })); return 'gone' })
  await click('.cr-go')
  expect(draftOf('A'), '别处先答了同样的话,这张卡的没被收下').toBe('Question g3\nsame')

  useComposerDrafts.setState({}, true)
  await settle('A', ask('g2')); await type('landed'); await armed()
  onAnswer.mockRejectedValueOnce(new Error('timeout'))
  await click('.cr-go')
  await settle('A', ask('g2', { status: 'answered', answer: 'landed' }))
  expect(draftOf('A')).toBe('')
})

it('回放把同一条提问又挂上一份待答的:还没结束,每一份都结束了才搬', async () => {
  put('A', ask('r1')); await show('A'); await type('keep')
  await settle('A', ask('r1', { status: 'expired' }), ask('r1'))
  expect(draftOf('A')).toBe('')
  expect(field().value).toBe('keep')
  await settle('A', ask('r1', { status: 'expired' }), ask('r1', { status: 'expired' }))
  expect(draftOf('A')).toBe('Question r1\nkeep')
})

it('消息整条没了:run 还在跑或很快又出现都不搬,停了且一直没回来才搬', async () => {
  put('A', ask('v1')); await show('A'); await type('kept')
  useApp.setState({ runningBySession: { A: 'r' } })
  await settle('A')
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(draftOf('A')).toBe('')
  await act(async () => useApp.setState({ runningBySession: {} }))
  await act(async () => { vi.advanceTimersByTime(1_000) })
  await settle('A', ask('v1')) // 历史重新载入后回放把它带回来
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(draftOf('A')).toBe('')
  expect(field().value).toBe('kept')
  await settle('A')
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(draftOf('A')).toBe('Question v1\nkept')
})

it('会话的消息被移出内存:先留着;重新载入后提问已经不在,才搬', async () => {
  put('A', ask('l1')); put('B', ask('l2')); await show('A'); await type('parked')
  await show('B')
  await act(async () => useApp.setState((s) => { const { A: _a, ...rest } = s.messagesBySession; return { messagesBySession: rest } }))
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(draftOf('A')).toBe('')
  await settle('A')
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(draftOf('A')).toBe('Question l1\nparked')
})
