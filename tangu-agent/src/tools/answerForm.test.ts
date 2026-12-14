import { describe, expect, it } from 'vitest'
import { autoResumeMarker, turnResumeMarker } from '../contracts/turnResume.js'
import type { ChatMessage } from '../core/types.js'
import { ANSWER_FORM_CAPABILITY, answerFormFor, answerTurnSignalFor, steeringFormFor, type AnswerTurn } from './builtin/answerForm.js'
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

const mainSignal = (t: AnswerTurn) => sketchTurnSignalFor(t.message, t.visuals, t.nativeUi, t.computed, t.html, t.data)
const studyHistory = (callId = 'c1', documentId = 'study'): ChatMessage[] => [
  { role: 'assistant', content: '', tool_calls: [{ id: callId, type: 'function', function: {
    name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify({ id: documentId }) }),
  } }] },
  { role: 'tool', tool_call_id: callId, content: 'Intelligent UI rendered: Study (1 blocks).' },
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
    ['法国首都是哪座城市？', 'reading'],
    ['Who wrote Hamlet?', 'reading'],
    ['这份清单还有几项？', 'reading'],
    ['How many checklist items remain?', 'reading'],
    ['Who invented the calculator?', 'reading'],
    ['Please explain the animation.', 'reading'],
    ['不用给卡片，帮我比较这三款手机', 'format'],
  ])('text precedence: %s', (q, reason) => {
    expect(answerFormFor(turn(q, { uiState }))).toEqual({ form: 'text', reason })
    const note = signal(q, { uiState })!
    expect(note.kind).not.toBe('explicit')
    expect(note.section).toContain('Answer in text this turn.')
    expect(note.section).toContain('Do not call any card tool.')
  })

  it.each([
    '帮我做个本周计划',
    '列个旅行打包清单，我要逐项勾掉',
    'Plan my moving week as a checklist I can tick off.',
    'Give me a weekly study plan.',
    '比较这三台笔记本',
    'Compare these three laptops and explain the trade-offs.',
    'MacBook Air 和 Pro 怎么选？主要写代码。',
    '按参数重算月供',
    '我想试着改贷款本金、年利率和期数，立即比较月供和总利息。',
    'Build a mortgage calculator with adjustable inputs.',
    '画一张折线图显示每月的用电量',
    '帮我画个图表看看这几个月的开销',
    '每月存 2000、年化 3%，画一下 10 年里累计金额怎么涨，我想调每月存多少',
    '我想自己调调金额和年限看看',
    '做一组单词闪卡',
    'Explain with a diagram how the planets orbit.',
    'Show a timeline of these events.',
    '画个太阳系运行示意',
    '用动画演示月相变化',
    '做一个弹簧振子的仿真，带两个滑块',
    'Create a custom visualization of the network.',
    'Draw a diagram explaining a binary tree.',
    'Animate the phases of the moon.',
    'Simulate orbits, with a slider for speed.',
    'Show a pie chart of the shares.',
    '修复 compare.ts 里的 compare 函数',
    '给我解释一下这个流程图',
    '请用一句话解释一下流程图',
    '```js\ncompare(1, 2) // draw a diagram\n```',
  ])('retains main selection without choosing a tool: %s', message => {
    expect(signal(message)).toEqual(mainSignal(turn(message)))
  })

  it('keeps disabled surfaces closed and respects the original less gate', () => {
    expect(signal('画个流程图', { visuals: 'off' })).toBeUndefined()
    expect(signal('Make a checklist', { nativeUi: false, html: false })).toBeUndefined()
    for (const message of ['比较这三台笔记本', 'Draw a diagram of DNA', '做一张复习计划卡片']) {
      const t = turn(message, { visuals: 'less' })
      expect(signal(message, t)).toEqual(mainSignal(t))
    }
  })

  it('honors the requested format instead of inheriting a previous answer', () => {
    const t = { uiState, history: studyHistory() }
    expect(answerFormFor(turn('改成表格就行', t)).form).toBe('text')
    expect(answerFormFor(turn('第二项什么意思？', t)).form).toBe('text')
    for (const message of ['现在帮我画个太阳系示意图', '第二天改到周末', '继续', 'Continue with the remaining items.']) {
      expect(signal(message, t)).toEqual(mainSignal(turn(message)))
    }
  })

  it('does not select an ambiguous, unconfirmed or unreported card', () => {
    const message = '重新安排这份清单'
    const old = mainSignal(turn(message))
    const failed = studyHistory()
    failed[1].content = 'Error: rejected'
    const html = historyOf('sketch', 'HTML card accepted and sent to the conversation.')
    for (const history of [failed, [...studyHistory(), ...studyHistory('c2')], [...studyHistory(), ...html]]) {
      expect(signal(message, { history, uiState })).toEqual(old)
    }
    expect(signal(message, { history: studyHistory() })).toEqual(old)
  })
})

describe('capability handshake and delivery check', () => {
  it.each(['不要卡片', 'Draw a chart', '给我学习计划', '改成表格就行', '比较这三台笔记本', '画个太阳系运行示意'])('preserves the full old signal until opted in: %s', message => {
    const t = turn(message, { uiState })
    expect(answerTurnSignalFor(t, caps)).toEqual(sketchTurnSignalFor(message, 'auto', true, true, true, true))
    expect(answerTurnSignalFor(t)).toEqual(answerTurnSignalFor(t, caps))
    expect(answerTurnSignalFor(t, [...caps, 'intelligent-ui-form.v2'])).toEqual(mainSignal(t))
  })

  it('keeps explicit delivery checks but never promotes a new heuristic to a serial nudge', () => {
    expect(signal('Draw a diagram of a tree')?.kind).toBe('explicit')
    for (const q of ['帮我做个本周计划', '比较这三台笔记本', '画个太阳系运行示意', 'Translate: draw a diagram.']) {
      expect(signal(q)?.kind).not.toBe('explicit')
    }
  })
})

describe('B1 regressions relative to main', () => {
  it.each([
    turnResumeMarker('error'), turnResumeMarker('stopped'), autoResumeMarker('engine_restart'),
    '<turn_interrupted>\nExplain briefly', '<approval_update>\nNo cards', '<inquiry_update>\nTranslate this',
    '<background_update>\nWhat is a plan?', '<child_sessions_update>\nReply briefly.',
  ])('P1.1 preserves the machine row signal %#', message => {
    expect(signal(message)).toEqual(mainSignal(turn(message)))
  })

  it.each([
    '画一张折线图,不用交互', '画一张折线图，不用交互', '用流程图展示', '请解释 TCP 三次握手，用流程图展示过程',
    '解释日食，做一张交互卡片', 'Explain the process with a diagram.', 'Explain tides and create an animation.',
    '简短回答，附一张图', '解释一下，配一张示意图', '讲解概念并给我一张原生卡',
    'Explain it alongside a flowchart.', 'Briefly explain, then include a graph.',
    'Draw a line chart without controls.', 'Explain this in a card.', 'Make a widget and briefly explain it.',
  ])('P1.2 explicit deliverables retain the exact main note: %s', message => {
    expect(signal(message)).toEqual(mainSignal(turn(message)))
  })

  it.each(['画一张图看过去六个月开销', '画一张图，看看过去六个月的开销', '画一张流程图说明 TCP'])('P1.3 mobile data and diagram fallback: %s', message => {
    const phone = { html: false }
    expect(signal(message, phone)).toEqual(mainSignal(turn(message, phone)))
    expect(signal(message, phone)?.section).not.toContain('intelligent_ui_html')
  })

  it.each([
    '帮我做个小组件，记这次东京旅行的账，能看总数', '做个小组件', '逐渐调节两个齿轮的轴间距会怎样',
    '逐渐调节两个齿轮的轴间距，会怎样？', 'What happens as I rotate a polarized filter?',
    '帮我看看这段文字。', '说说看', '继续', 'The sky is blue.', '帮我做个本周计划', '比较这三台笔记本',
    '画个太阳系运行示意', '按参数重算月供', 'Build a mortgage calculator with adjustable inputs.',
  ])('P1.4 main fallback: %s', message => {
    expect(signal(message)).toEqual(mainSignal(turn(message)))
  })

  it.each(['更新翻译模块', '帮我制定一个翻译计划', 'Create a translation checklist.', 'Build a rewrite tool.'])(
    'leaves language terms used as topics to main: %s', message => {
      expect(signal(message)).toEqual(mainSignal(turn(message)))
    },
  )

  it('P1.5 an older checklist cannot take over an HTML revision', () => {
    const history = historyOf('sketch', 'HTML card accepted and sent to the conversation.')
    const message = 'Change it to blue'
    expect(signal(message, { history, uiState })).toEqual(mainSignal(turn(message)))
  })

  it.each([
    ['unknown call', studyHistory('other')],
    ['unknown document', studyHistory('c1', 'other')],
    ['unreadable arguments', historyOf('intelligent_ui', 'Intelligent UI rendered: Study (1 blocks).')],
    ['another turn', [...studyHistory(), { role: 'user', content: 'New topic' }, { role: 'assistant', content: 'Okay.' }]],
    ['missing history', []],
  ] as const)('P1.5 no revision with %s', (_label, history) => {
    const message = '接着安排剩下的复习，明天只有20分钟。'
    expect(signal(message, { history, uiState })).toEqual(mainSignal(turn(message)))
  })

  it('P1.5 only extends the main note for the matching card', () => {
    const message = '接着安排剩下的复习，明天只有20分钟。'
    const note = signal(message, { history: studyHistory(), uiState })!
    expect(note.kind).toBe(mainSignal(turn(message))!.kind)
    expect(note.section).toContain(mainSignal(turn(message))!.section)
    expect(note.section).toContain('latest values and stable IDs')
  })
})

describe('ordered user steers', () => {
  it('ignores trailing details and machine rows after an explicit request', () => {
    const select = (...lines: string[]) => steeringFormFor(lines.map(content => ({ content })), defaults)?.signal
    const visual = '改主意了，画一张流程图'
    expect(select('只要文字', visual, '加个标题', '<approval_update>只要文字')).toEqual(mainSignal(turn(visual)))
    expect(select(visual, '改成表格就行', '加个标题')).toEqual(signal('改成表格就行'))
    expect(steeringFormFor([{ content: '只要文字', machine: true }, { content: autoResumeMarker('crash') }], defaults)).toBeUndefined()
  })
})
