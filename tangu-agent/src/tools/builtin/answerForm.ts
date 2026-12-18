import type { ChatMessage } from '../../core/types.js'
import type { UIStateSeen } from '../../contracts/intelligentUiSnapshot.js'
import { isContinuationRow } from '../../contracts/turnResume.js'
import { changingConditions, isHtmlCardTool, SKETCH_OPTOUT_RE, sketchRequestText, sketchTurnSignalFor, type SketchTurnSignal, type VisualsPref } from './sketch.js'

export const ANSWER_FORM_CAPABILITY = 'intelligent-ui-form.v1'

/** The booleans are the run's actual tool gates, including platform and preset restrictions. */
export interface AnswerTurn {
  message: string
  machine?: boolean
  visuals: VisualsPref
  nativeUi: boolean
  computed: boolean
  data: boolean
  html: boolean
  /** intelligent-ui-layers.v1; only read where html is false. */
  layers?: boolean
  uiState?: readonly UIStateSeen[]
  history?: readonly ChatMessage[]
}

// A main decision delegates both the wording and the delivery guard to sketchTurnSignalFor.
export type AnswerForm =
  | { form: 'main'; reason: 'default' | 'delivery' | 'machine' | 'disabled' }
  | { form: 'text'; reason: 'format' | 'language' | 'reading' }
  | { form: 'native'; reason: 'revise' }

const NO_CARD = /(?:不要|不用|无需|别|不需要|不想要)(?:给我?|生成|做|用|出|加|任何|带|显示)*(?:卡片?|图|可视化)/
const TEXT_FORMAT = /一句话|(?:只|仅|纯)(?:要|用|需要|给我?|输出|返回)?(?:纯?文[字本]|表格|答案)|(?:改成|换成|做成|转成|用|以|给我)(?:一张?|一个)?(?:Markdown\s*)?(?:表格|纯文本|纯文字|JSON|CSV)|(?:简短|简洁|简要)(?:解释|地|点|些|回答|说明|说|就行|即可|[。！？，,!?]|$)/i
const NO_CARD_EN = /\b(?:no (?:more )?cards?|without (?:a |any )?cards?|(?:do not|don't|don’t) (?:use|make|show|create|add) (?:a |any )?cards?)\b/i
const TEXT_ONLY_EN = /\b(?:plain text|(?:only|just) (?:give me |use )?(?:a |the )?(?:text|prose|table|answer)|(?:markdown|prose|table|json|csv)[ -]only|(?:as|into|to|in) (?:a )?(?:markdown )?table|one sentence|briefly|(?:short|brief|concise) answer|keep (?:it|this) (?:short|brief|concise))\b/i
const LANGUAGE = /^(?:请|帮我|请帮我)?(?:翻译|改写|润色|校对|释义)|把.{1,80}(?:翻译|改写|润色|校对)|译成|译为|什么意思|含义是什么|怎么说|如何翻成|^(?:(?:please|can you|could you) )?(?:translate|rewrite|rephrase|paraphrase|proofread|define)\b|\b(?:translation of|definition of|what does .{1,60} mean)\b/i
const FACT = /(?:是|在)(?:哪年|几月|谁|哪[一部个座天])|(?:还剩|一共|共有|有)(?:多少|几[项个条])|\b(?:who (?:is|was|wrote|made|invented)|when (?:did|was)|where is|how many .{0,28}(?:are|were|is|remain))\b/i
const READING = /^(?:请|帮我|请帮我|给我|请给我)?(?:什么是|为什么|讲解|解释|讲[讲下]|讲一下|讲概念|概括|总结|推导)|是什么|是做什么的|(?:区别|差异)在哪|^(?:please )?(?:explain|what (?:is|are)|why (?:do|does|is|are)|how (?:do|does) .{1,50} work|summari[sz]e|derive)\b/i

// These requests can include reading or brevity cues. Leave the choice of renderer to the
// existing prompt, including when the client has no way to draw the requested view.
const DELIVERABLE = /小组件|(?:附|配|加|插入).{0,16}图|(?:做|生成|给我|用|画|绘制|展示|演示|加|附|配|放|出|来).{0,32}(?:卡片|原生卡|交互卡|图卡|张卡|动画|示意|仿真|模拟器|计算器|滑块|可视化)|\b(?:widgets?|animate|simulate|(?:with|alongside|using|in|as|draw|show|make|create|build|include|add|render)\b.{0,32}\b(?:cards?|diagrams?|animations?|simulations?|calculators?|sliders?|(?:flow)?charts?|graphs?|visuali[sz]ations?))\b/i
const CHANGE = /接着|继续|续排|重排|重新安排|剩下|未完成|调整|更新|修改|上一张|上一版|\b(?:revise|reschedule|update|rework|adjust|continue|remaining|unfinished)\b/i

function machineRow(message: string): boolean {
  const text = message.trimStart()
  return isContinuationRow(text) || /^<(?:approval_update|inquiry_update|background_update|child_sessions_update|session_message|stream_resume|length_resume)>/.test(text)
}

/** Only the immediately preceding answer is eligible. A receipt alone may refer to a much
 * older edit. Require one successful card and verify both IDs against the original call. */
function matchesPreviousCard(history: readonly ChatMessage[], state: readonly UIStateSeen[]): boolean {
  if (!state.length) return false
  const results = new Map<string, string>()
  let matched = false
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role === 'user') break
    if (m.role === 'tool' && m.tool_call_id && typeof m.content === 'string') results.set(m.tool_call_id, m.content)
    if (m.role !== 'assistant') continue
    for (const call of m.tool_calls ?? []) {
      const result = results.get(call.id)
      if (isHtmlCardTool(call.function.name) && result?.startsWith('HTML card accepted')) return false
      if (call.function.name !== 'intelligent_ui' || !result?.startsWith('Intelligent UI rendered:')) continue
      if (matched) return false
      try {
        const args = JSON.parse(call.function.arguments)
        const id = JSON.parse(args.document).id
        if (!state.some(s => s.callId === call.id && s.documentId === id)) return false
        matched = true
      } catch { return false }
    }
  }
  return matched
}

function mainSignal(t: AnswerTurn) {
  return sketchTurnSignalFor(t.message, t.visuals, t.nativeUi, t.computed, t.html, t.data, t.layers)
}

export function answerFormFor(t: AnswerTurn, main: SketchTurnSignal | null = mainSignal(t) ?? null): AnswerForm {
  if (t.machine || machineRow(t.message)) return { form: 'main', reason: 'machine' }
  if (t.visuals === 'off' || (!t.nativeUi && !t.html)) return { form: 'main', reason: 'disabled' }
  const text = sketchRequestText(t.message)
  // A quoted translation or rewrite target is data, even when it contains "draw a diagram".
  const source = /^(?:(?:请|帮我|请帮我)?(?:把这(?:句话|段话|段文字))?(?:翻译|改写|润色)|(?:please )?(?:translate|rewrite|rephrase)\b)[^:：]{0,24}[:：]/i.exec(text)
  if (source && !DELIVERABLE.test(source[0]) && !/图|卡片/.test(source[0])) return { form: 'text', reason: 'language' }
  const positive = text.replace(NO_CARD, '').replace(NO_CARD_EN, '')
  if (main?.kind === 'explicit' || DELIVERABLE.test(positive)) return { form: 'main', reason: 'delivery' }
  if (main?.kind === 'implicit' && changingConditions(text)) return { form: 'main', reason: 'default' }
  if (SKETCH_OPTOUT_RE.test(text) || positive !== text || TEXT_FORMAT.test(text) || TEXT_ONLY_EN.test(text)) {
    return { form: 'text', reason: 'format' }
  }
  if (LANGUAGE.test(text)) return { form: 'text', reason: 'language' }
  if (FACT.test(text) || READING.test(text)) return { form: 'text', reason: 'reading' }
  if (main?.kind === 'actionable' && t.nativeUi && CHANGE.test(text) && matchesPreviousCard(t.history ?? [], t.uiState ?? [])) {
    return { form: 'native', reason: 'revise' }
  }
  return { form: 'main', reason: 'default' }
}

const TEXT = '## Answer form for this turn\nAnswer in text this turn. Honor the requested text format. Do not call any card tool.'
const REVISION = 'If revising the matching card, keep its latest values and stable IDs and carry completed items forward as history.'

function applyForm(main: SketchTurnSignal | undefined, choice: AnswerForm): SketchTurnSignal | undefined {
  if (choice.form === 'text') return { kind: 'shape', section: TEXT }
  if (choice.form === 'native' && main) return { ...main, section: main.section + '\n' + REVISION }
  return main
}

export function answerTurnSignalFor(t: AnswerTurn, capabilities?: readonly string[]): SketchTurnSignal | undefined {
  if ((!t.nativeUi && !t.html) || t.visuals === 'off') return undefined
  const main = mainSignal(t)
  if (!capabilities?.includes(ANSWER_FORM_CAPABILITY)) return main
  return applyForm(main, answerFormFor(t, main ?? null))
}

/** Each steer is an independent instruction. A trailing detail does not cancel a previous
 * explicit format request. An all-machine batch leaves the guard and the active turn alone. */
export function steeringFormFor(messages: readonly { content: string; machine?: boolean }[], gates: Omit<AnswerTurn, 'message'>) {
  let latest: { signal: SketchTurnSignal | undefined } | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.machine || machineRow(m.content)) continue
    const t = { ...gates, message: m.content }
    const main = mainSignal(t)
    const choice = answerFormFor(t, main ?? null)
    const current = { signal: applyForm(main, choice) }
    if (choice.reason === 'delivery' || choice.reason === 'format') return current
    latest ??= current
  }
  return latest
}
