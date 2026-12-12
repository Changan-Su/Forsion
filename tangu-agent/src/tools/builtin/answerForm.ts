import type { ChatMessage } from '../../core/types.js'
import type { UIStateSeen } from '../../contracts/intelligentUiSnapshot.js'
import { isHtmlCardTool, SKETCH_CODE_FOCUS_RE, sketchRequestText, sketchTurnSignalFor, type SketchTurnSignal, type VisualsPref } from './sketch.js'

export const ANSWER_FORM_CAPABILITY = 'intelligent-ui-form.v1'

/** The booleans are the run's actual tool gates, including platform and preset restrictions. */
export interface AnswerTurn {
  message: string
  visuals: VisualsPref
  nativeUi: boolean
  computed: boolean
  data: boolean
  html: boolean
  uiState?: readonly UIStateSeen[]
  history?: readonly ChatMessage[]
}

export type AnswerForm =
  | { form: 'text'; reason: 'disabled' | 'format' | 'language' | 'reading' | 'less' | 'unavailable' | 'default' }
  | { form: 'native'; reason: 'revise' | 'plan' | 'compare' | 'compute' | 'data' | 'card' }
  | { form: 'html'; reason: 'revise' | 'custom' | 'data' | 'compute' }

const NO_CARD = /(?:不要|不用|无需|别|不需要|不想要)(?:给我?|生成|做|用|出|加|任何|带|显示)*(?:卡片?|图|可视化|交互)/
const TEXT_FORMAT = /一句话|(?:只|仅|纯)(?:要|用|需要|给我?|输出|返回)?(?:纯?文[字本]|表格|答案)|(?:改成|换成|做成|转成|用|以|给我)(?:一张?|一个)?(?:Markdown\s*)?(?:表格|纯文本|纯文字|JSON|CSV)|(?:简短|简洁|简要)(?:解释|地|点|些|回答|说明|说|就行|即可|[。！？，,!?]|$)/i
const TEXT_ONLY_EN = /\b(?:no (?:more )?cards?|without (?:a |any )?cards?|(?:do not|don't|don’t) (?:use|make|show|create|add) (?:a |any )?cards?|plain text|(?:only|just) (?:give me |use )?(?:a |the )?(?:text|prose|table|answer)|(?:markdown|prose|table|json|csv)[ -]only|(?:as|into|to|in) (?:a )?(?:markdown )?table|one sentence|briefly|(?:short|brief|concise) answer|keep (?:it|this) (?:short|brief|concise))\b/i
const LANGUAGE = /翻译|译成|译为|改写|润色|校对|释义|什么意思|含义是什么|怎么说|如何翻成|\b(?:translat(?:e|ion)|rewrite|rephrase|paraphrase|proofread|define|definition of|what does .{1,60} mean)\b/i
const FACT = /(?:是|在)(?:哪年|几月|谁|哪[一部个座天])|(?:还剩|一共|共有|有)(?:多少|几[项个条])|\b(?:who (?:is|was|wrote|made|invented)|when (?:did|was)|where is|how many .{0,28}(?:are|were|is|remain))\b/i
const READING = /什么是|是什么|是做什么的|为什么|讲解|解释|讲[讲下]|讲一下|讲概念|概括|总结|摘要|推导|教材|页码|(?:区别|差异)(?:是什么|在哪)|\b(?:explain|what (?:is|are)|why (?:do|does|is|are)|how (?:do|does) .{1,50} work|summari[sz]e|deriv(?:e|ation)|page number)\b/i
const CHANGE = /接着|继续|续排|再排|剩下|余下|没做完|重排|重新安排|重算|再算|改了|再加|删掉|移到|挪到|改成|改为|改到|换成|调整|更新|修改|改一下|细化|缩短|延长|减到|加到|调到|只[有剩能]|那.{0,20}呢|上一张|上一版|上次的|\b(?:revise|reschedule|update|rework|recalculate|change (?:it|that|the|this|my)|modify|adjust|replace|extend|continue|remaining|unfinished|what if|instead|add .{1,30} to (?:it|that|the (?:card|plan)))\b/i
const CUSTOM = /示意|流程图|架构图|关系图|时序图|思维导图|动画|仿真|模拟器|自定义可视化|散点图|饼图|热力图|雷达图|甘特图|环形图|桑基图|HTML\s*卡|\b(?:diagrams?|flowcharts?|wireframes?|mockups?|animat(?:e|ed|ions?)|simulat(?:e|ion|or)|custom visuali[sz]ation|scatter plots?|pie charts?|heatmaps?|radar charts?|gantt charts?|donut charts?|sankey|html cards?)\b/i
const DATA = /(?:条形|柱状|折线|柱形)图|时间线|画.{0,22}(?:曲线|怎么涨|趋势)|\b(?:(?:bar|line) (?:chart|graph)s?|timelines?)\b/i
const COMPUTE = /计算器|滑块|实时计算|(?:自己|我想)调.{0,20}(?:看|多少)|(?:调|改|拖|换|按).{0,24}(?:参数|重算|重新计算|即时|立即|看变化)|(?:调节|调整|输入).{0,24}(?:联动|刷新|结果)|\b(?:calculator|sliders?|recalculate|recomput(?:e|ing)|adjustable|vary (?:the )?inputs?)\b/i
const PLAN = /清单|逐项勾|逐个勾|做完一步再看下一步|一项项勾|能勾|勾选|勾掉|行程|日程|安排一下|(?:做|排|列|制定|规划|拟|给|要|安排).{0,32}(?:计划|安排)|(?:本周|每周|一周|学习|复习|备考|健身|旅行)计划|\b(?:checklists?|(?:tick|check) .{0,20}off|(?:packing|shopping|to-?do) list|itinerary|schedule|plan (?:a|an|my|our|the)|(?:make|build|create|give|study|weekly|meal|workout|travel|trip)\b.{0,28}\bplan)\b/i
const COMPARE = /对比|比较(?!忙|好|难|大|小|多|少|贵|便宜|喜欢)|取舍|怎么选|如何选|选哪|买哪|哪个更|哪台更|优缺点|\b(?:compare|comparison|versus|vs|trade-?offs?|pros and cons|which (?:one|should|is better|would you))\b/i
const EXPLICIT_VIEW = /(?:画|绘制).{0,24}示意|(?:做|画|给我|用|生成|来|展示|演示).{0,30}(?:卡片?|动画|仿真|模拟器|滑块|计算器|可视化|交互式)|\b(?:draw|show|make|create|render|use|build|give me)\b.{0,40}\b(?:cards?|animations?|simulation|calculator|slider|interactive|graph)\b|\b(?:animate|simulate)\b/i

/** Only reuse a successful card from the preceding answer. A rejected call, an unrelated
 * tool printing a similar result, or a card before a topic change is not a revision target. */
function previousCard(history: readonly ChatMessage[] = []): 'native' | 'html' | undefined {
  const results = new Map<string, string>()
  const forms = new Set<'native' | 'html'>()
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role === 'user') break
    if (m.role === 'tool' && m.tool_call_id && typeof m.content === 'string') results.set(m.tool_call_id, m.content)
    if (m.role !== 'assistant') continue
    for (const call of m.tool_calls ?? []) {
      const result = results.get(call.id) ?? ''
      if (call.function.name === 'intelligent_ui' && result.startsWith('Intelligent UI rendered:')) forms.add('native')
      if (isHtmlCardTool(call.function.name) && result.startsWith('HTML card accepted')) forms.add('html')
    }
  }
  // A mixed answer without a state receipt does not identify which view to change.
  if (forms.size === 1) return forms.values().next().value
}

function legacySignal(t: AnswerTurn) {
  return sketchTurnSignalFor(t.message, t.visuals, t.nativeUi, t.computed, t.html, t.data)
}

/** No model, I/O, or durable state. Only the current request is matched, never text inside a card. */
export function answerFormFor(t: AnswerTurn, legacy: SketchTurnSignal | null = legacySignal(t) ?? null): AnswerForm {
  if (t.visuals === 'off' || (!t.nativeUi && !t.html)) return { form: 'text', reason: 'disabled' }
  const text = sketchRequestText(t.message)
  if (!text || NO_CARD.test(text) || TEXT_FORMAT.test(text) || TEXT_ONLY_EN.test(text)) return { form: 'text', reason: 'format' }
  if (LANGUAGE.test(text)) return { form: 'text', reason: 'language' }

  const draw = /画(?:个|一|出)|绘制|用.{0,10}(?:图|动画)来|\b(?:draw|(?:with|using) a diagram)\b/i.test(text)
  const explicit = legacy?.kind === 'explicit' || EXPLICIT_VIEW.test(text) || (draw && CUSTOM.test(text))
  if (t.visuals === 'less' && !explicit) return { form: 'text', reason: 'less' }
  if (FACT.test(text) && !explicit) return { form: 'text', reason: 'reading' }
  const comparing = /^(?:please )?(?:compare\b|(?:请|帮我)?(?:对比|比较))/i.test(text)
  const readFirst = /^(?:请|帮我|给我|请给我)?(?:讲解|解释|讲讲|什么是)|^(?:please )?(?:explain|what is)\b/i.test(text)
  if (readFirst && !draw) return { form: 'text', reason: 'reading' }
  if (!explicit && ((READING.test(text) && !comparing) || (SKETCH_CODE_FOCUS_RE.test(text) && legacy?.kind !== 'actionable'))) {
    return { form: 'text', reason: 'reading' }
  }

  const unavailable = { form: 'text', reason: 'unavailable' } as const
  const custom = CUSTOM.test(text)
  if (CHANGE.test(text)) {
    const prior = t.uiState?.length ? 'native' : previousCard(t.history)
    if (prior === 'native' && !custom && t.nativeUi) return { form: 'native', reason: 'revise' }
    if (prior === 'html' && t.html) return { form: 'html', reason: 'revise' }
  }
  if (custom) return t.html ? { form: 'html', reason: 'custom' } : unavailable
  if (DATA.test(text) || (explicit && /图表|\bcharts?\b/i.test(text))) {
    if (t.nativeUi && t.computed && t.data) return { form: 'native', reason: 'data' }
    return t.html ? { form: 'html', reason: 'data' } : unavailable
  }
  if (COMPUTE.test(text)) {
    if (t.nativeUi && t.computed) return { form: 'native', reason: 'compute' }
    return t.html ? { form: 'html', reason: 'compute' } : unavailable
  }
  if (PLAN.test(text)) return t.nativeUi ? { form: 'native', reason: 'plan' } : unavailable
  if (COMPARE.test(text)) return t.nativeUi ? { form: 'native', reason: 'compare' } : unavailable
  if (/闪卡|测验卡|切换.{0,15}(?:立即|即时)|\b(?:flashcards?|interactive quiz)\b/i.test(text)) {
    return t.nativeUi && t.computed ? { form: 'native', reason: 'card' } : unavailable
  }
  if (explicit && /卡片?|\bcards?\b/i.test(text)) return t.nativeUi ? { form: 'native', reason: 'card' } : unavailable
  if (explicit) return t.html ? { form: 'html', reason: 'custom' } : unavailable
  return { form: 'text', reason: 'default' }
}

const TEXT = 'Answer in text this turn. Honor the requested text format. Do not call any card tool.'
const NOTES = {
  plan: 'Make the steps easy to check off.',
  compare: 'Compare the options on the same criteria and show the trade-offs.',
  compute: 'Let the user change inputs and recompute locally.',
  data: 'Use the native chart or timeline.',
  card: 'Use the requested native view.',
}

function formNote(choice: AnswerForm): string {
  if (choice.form === 'text') return choice.reason === 'unavailable'
    ? TEXT + ' Briefly explain that this view is unavailable on this device.' : TEXT
  if (choice.form === 'html') return choice.reason === 'revise'
    ? 'Call intelligent_ui_html with a revised version of the previous visual, keeping unchanged parts intact.'
    : 'Call intelligent_ui_html to show the requested visual directly.'
  return 'Call intelligent_ui. ' + (choice.reason === 'revise'
    ? 'Revise the matching card using its latest values and stable IDs. Keep completed items as history and list only remaining work.'
    : NOTES[choice.reason])
}

/** Replace just the volatile note. Only the old explicit signal can trigger the delivery check. */
export function answerTurnSignalFor(t: AnswerTurn, capabilities?: readonly string[]): SketchTurnSignal | undefined {
  if ((!t.nativeUi && !t.html) || t.visuals === 'off') return undefined
  const legacy = legacySignal(t)
  if (!capabilities?.includes(ANSWER_FORM_CAPABILITY)) return legacy
  const choice = answerFormFor(t, legacy ?? null)
  return {
    kind: choice.form === 'text' ? 'shape' : legacy?.kind ?? 'shape',
    section: '## Answer form for this turn\n' + formNote(choice),
  }
}
