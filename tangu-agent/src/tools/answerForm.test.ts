import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../core/types.js'
import { ANSWER_FORM_CAPABILITY, answerFormFor, answerTurnSignalFor, type AnswerTurn } from './builtin/answerForm.js'
import { sketchTurnSignalFor } from './builtin/sketch.js'

const defaults = { visuals: 'auto', nativeUi: true, computed: true, data: true, html: true } as const
const turn = (message: string, changes: Partial<AnswerTurn> = {}): AnswerTurn => ({ ...defaults, message, ...changes })
const caps = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1']
const signal = (message: string, changes?: Partial<AnswerTurn>) => answerTurnSignalFor(turn(message, changes), [...caps, ANSWER_FORM_CAPABILITY])
const uiState = [{ callId: 'c1', documentId: 'study' }]
const historyOf = (name: string, result: string): ChatMessage[] => [
  { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: result },
  { role: 'assistant', content: 'Done.' },
]

describe('deterministic answer forms', () => {
  it.each([
    ['改成表格就行', 'format'],
    ['不要卡片', 'format'],
    ['只要文字，帮我做个本周计划', 'format'],
    ['比较这三台笔记本，简短回答。', 'format'],
    ['画个图？算了，不要画，比较一下就好', 'format'],
    ['Make a packing checklist. No cards please.', 'format'],
    ['Show the comparison as a Markdown table.', 'format'],
    ['Keep it short. Make a study plan.', 'format'],
    ['请用一句话解释一下流程图', 'format'],
    ['翻译成英文', 'language'],
    ['把「明天上午十点开会」翻译成英文。', 'language'],
    ['这个词什么意思', 'language'],
    ['「边际效用」是什么意思？', 'language'],
    ['把这句话改写得自然一些：画个流程图，列一份清单。', 'language'],
    ['Translate into French: Draw a diagram and make a checklist.', 'language'],
    ['What does “trade-off” mean?', 'language'],
    ['Rewrite this: compare the laptops using a chart.', 'language'],
    ['TCP 三次握手里的第三次是做什么的？', 'reading'],
    ['给我讲讲比较优势这个概念', 'reading'],
    ['Explain the difference between a checklist and a plan.', 'reading'],
    ['What is a flowchart?', 'reading'],
    ['修复 compare.ts 里的 compare 函数', 'reading'],
    ['法国首都是哪座城市？', 'reading'],
    ['Who wrote Hamlet?', 'reading'],
    ['这份清单还有几项？', 'reading'],
    ['给我解释一下这个流程图', 'reading'],
    ['How many checklist items remain?', 'reading'],
    ['Who invented the calculator?', 'reading'],
    ['Please explain the animation.', 'reading'],
    ['不用给卡片，帮我比较这三款手机', 'format'],
    ['帮我看看这段文字。', 'default'],
    ['```js\ncompare(1, 2) // draw a diagram\n```', 'format'],
  ])('text precedence: %s', (q, reason) => {
    expect(answerFormFor(turn(q, { uiState }))).toEqual({ form: 'text', reason })
    const note = signal(q, { uiState })!
    expect(note.kind).not.toBe('explicit')
    expect(note.section).toContain('Answer in text this turn.')
    expect(note.section).toContain('Do not call any card tool.')
  })

  it.each([
    ['帮我做个本周计划', 'native', 'plan'],
    ['列个旅行打包清单，我要逐项勾掉', 'native', 'plan'],
    ['Plan my moving week as a checklist I can tick off.', 'native', 'plan'],
    ['Give me a weekly study plan.', 'native', 'plan'],
    ['比较这三台笔记本', 'native', 'compare'],
    ['Compare these three laptops and explain the trade-offs.', 'native', 'compare'],
    ['MacBook Air 和 Pro 怎么选？主要写代码。', 'native', 'compare'],
    ['按参数重算月供', 'native', 'compute'],
    ['我想试着改贷款本金、年利率和期数，立即比较月供和总利息。', 'native', 'compute'],
    ['Build a mortgage calculator with adjustable inputs.', 'native', 'compute'],
    ['画一张折线图显示每月的用电量', 'native', 'data'],
    ['帮我画个图表看看这几个月的开销', 'native', 'data'],
    ['每月存 2000、年化 3%，画一下 10 年里累计金额怎么涨，我想调每月存多少', 'native', 'data'],
    ['我想自己调调金额和年限看看', 'native', 'compute'],
    ['做一组单词闪卡', 'native', 'card'],
    ['Explain with a diagram how the planets orbit.', 'html', 'custom'],
    ['Show a timeline of these events.', 'native', 'data'],
    ['画个太阳系运行示意', 'html', 'custom'],
    ['用动画演示月相变化', 'html', 'custom'],
    ['做一个弹簧振子的仿真，带两个滑块', 'html', 'custom'],
    ['Create a custom visualization of the network.', 'html', 'custom'],
    ['Draw a diagram explaining a binary tree.', 'html', 'custom'],
    ['Animate the phases of the moon.', 'html', 'custom'],
    ['Simulate orbits, with a slider for speed.', 'html', 'custom'],
    ['Show a pie chart of the shares.', 'html', 'custom'],
  ])('selects one view: %s', (q, form, reason) => {
    expect(answerFormFor(turn(q))).toEqual({ form, reason })
    const note = signal(q)!.section
    expect(note.match(/\bintelligent_ui(?:_html)?\b/g)).toEqual([form === 'native' ? 'intelligent_ui' : 'intelligent_ui_html'])
    expect(note).not.toContain(q)
  })

  it('keeps disabled surfaces closed and less restricted to explicit requests', () => {
    expect(signal('画个流程图', { visuals: 'off' })).toBeUndefined()
    expect(signal('Make a checklist', { nativeUi: false, html: false })).toBeUndefined()
    expect(answerFormFor(turn('比较这三台笔记本', { visuals: 'less' }))).toEqual({ form: 'text', reason: 'less' })
    expect(signal('Draw a diagram of DNA', { visuals: 'less' })?.section).toContain('intelligent_ui_html')
    expect(signal('做一张复习计划卡片', { visuals: 'less' })?.section).toContain('Call intelligent_ui.')
  })

  it('never names a missing tool or assumes native data support', () => {
    expect(signal('画个太阳系运行示意', { html: false })?.section).toContain('unavailable on this device')
    expect(signal('画个太阳系运行示意', { html: false })?.section).not.toContain('intelligent_ui_html')
    expect(signal('帮我做个本周计划', { html: false })?.section).toContain('Call intelligent_ui.')
    expect(answerFormFor(turn('Show a bar chart', { data: false })).form).toBe('html')
    expect(answerFormFor(turn('做个计算器', { computed: false, html: false })).form).toBe('text')
    expect(answerFormFor(turn('购物清单', { nativeUi: false })).form).toBe('text')
  })

  it.each(['接着安排剩下的复习，明天只有20分钟。', '第二天改到周末', '只剩两天了，重排一下', 'Continue with the remaining items.', 'Update it for two people instead.'])('revises a matching changed card: %s', q => {
    expect(answerFormFor(turn(q, { uiState }))).toEqual({ form: 'native', reason: 'revise' })
    expect(signal(q, { uiState })?.section).toContain('latest values and stable IDs')
    expect(signal(q, { uiState })?.section).not.toContain('study')
  })

  it('does not turn a change of subject or explicit format override into a revision', () => {
    expect(answerFormFor(turn('改成表格就行', { uiState })).form).toBe('text')
    expect(answerFormFor(turn('第二项什么意思？', { uiState })).form).toBe('text')
    expect(answerFormFor(turn('现在帮我画个太阳系示意图', { uiState })).form).toBe('html')
    expect(answerFormFor(turn('继续')).form).toBe('text')
  })

  it('uses only confirmed prior cards, and only for the same task', () => {
    const history = historyOf('sketch', 'HTML card accepted and sent to the conversation.')
    const revise = (history: ChatMessage[]) => answerFormFor(turn('Change it to blue', { history }))
    expect(revise(history)).toEqual({ form: 'html', reason: 'revise' })
    expect(revise(historyOf('intelligent_ui', 'Intelligent UI rendered: Plan (3 blocks).'))).toEqual({ form: 'native', reason: 'revise' })
    expect(revise(historyOf('sketch', 'Error: rejected')).form).toBe('text')
    expect(revise(historyOf('other', 'HTML card accepted')).form).toBe('text')
    const native = historyOf('intelligent_ui', 'Intelligent UI rendered: Plan')
    native[0].tool_calls![0].id = native[1].tool_call_id = 'c2'
    expect(revise([...history, ...native]).form).toBe('text')
    expect(revise([...history, { role: 'user', content: 'Another topic' }, { role: 'assistant', content: 'OK' }]).form).toBe('text')
    expect(answerFormFor(turn('Who wrote Hamlet?', { history })).form).toBe('text')
  })
})

describe('capability handshake and delivery check', () => {
  it.each(['不要卡片', 'Draw a chart', '给我学习计划', '改成表格就行', '比较这三台笔记本', '画个太阳系运行示意'])('preserves the full old signal until opted in: %s', message => {
    const t = turn(message, { uiState })
    expect(answerTurnSignalFor(t, caps)).toEqual(sketchTurnSignalFor(message, 'auto', true, true, true, true))
    expect(answerTurnSignalFor(t)).toEqual(answerTurnSignalFor(t, caps))
    const section = signal(message, { uiState })!.section
    expect(section.match(/^## .+$/gm)).toEqual(['## Answer form for this turn'])
  })

  it('keeps explicit delivery checks but never promotes a new heuristic to a serial nudge', () => {
    expect(signal('Draw a diagram of a tree')?.kind).toBe('explicit')
    for (const q of ['帮我做个本周计划', '比较这三台笔记本', '画个太阳系运行示意', 'Translate: draw a diagram.']) {
      expect(signal(q)?.kind).not.toBe('explicit')
    }
  })
})
