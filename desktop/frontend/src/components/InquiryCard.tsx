/**
 * 询问卡(ask_user / exit_plan_mode):问题 + 选项按钮 + 自由输入;answered/expired 显示灰态。
 * 视觉对齐 ApprovalCard(边框卡片,token CSS)。待答时在输入框上方的托盘里;对话流里只留已答 / 过期的记录。
 */
import React, { useContext, useState } from 'react'
import { CircleHelp, CheckSquare, Square, SquareDot, Loader2, ClipboardList, ChevronDown, ChevronUp } from 'lucide-react'
import { CardTop, ChoiceDeck, ChoiceRows, type Choice } from './ChoiceRows'
import type { InquiryRequest, TodoItem } from '../../../../tangu-agent/src/contracts/clientTypes'
import { INQUIRY_SKIPPED_ANSWER } from '../../../../tangu-agent/src/contracts/approvalQueue'
import { Markdown } from './Markdown'
import { useI18n, registerMessages } from '../i18n'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { useEnterMotion } from './AnimatedUI'
import { setInquiryText, useInquiryText } from '../views/chat2/inquiryDrafts'

registerMessages({
  'plan.approveGo': { zh: '批准并开始执行', en: 'Approve & start' },
  'plan.approveEditedGo': { zh: '按我改的批准并执行', en: 'Approve my edits & start' },
  'plan.approveManual': { zh: '批准，手动开始', en: 'Approve, start manually' },
  'plan.edit': { zh: '编辑计划', en: 'Edit plan' },
  'plan.sendBack': { zh: '打回', en: 'Request changes' },
  'plan.reject': { zh: '拒绝', en: 'Reject' },
  'plan.sendBackPh': { zh: '打回：写下要改的地方…', en: 'Send back: what should change…' },
  'plan.manualHint': { zh: '退出计划模式，先不动手', en: 'Leave plan mode without starting' },
  'plan.rejectHint': { zh: '保持计划模式', en: 'Stay in plan mode' },
  'plan.q': { zh: '计划写好了，接下来怎么做？', en: 'The plan is ready. What next?' },
  'plan.why': { zh: '正文见上方计划卡', en: 'Full text in the plan card above' },
  'plan.doneApproved': { zh: '已批准', en: 'Approved' },
  'plan.doneRevised': { zh: '已批准（按你修订的版本）', en: 'Approved (your revised version)' },
  'plan.doneRejected': { zh: '已打回：{answer}', en: 'Sent back: {answer}' },
  'plan.pointer': { zh: '等你拍板 · 在对话最下面', en: 'Waiting for your decision · at the end of the chat' },
  'inquiry.todoNow': { zh: '正在：{text}', en: 'Now: {text}' },
  'inquiry.todoStopped': { zh: '已停止 · {text}', en: 'Stopped · {text}' },
  'inquiry.todoAllDone': { zh: '全部完成', en: 'All done' },
  'inquiry.todoFold': { zh: '收起任务清单', en: 'Collapse task list' },
})

export const InquiryCard: React.FC<{
  req: InquiryRequest
  /** 提问所属的会话。给了它,打了一半的字就存在卡片外,提问被撤回时接到这个会话的草稿末尾(inquiryDrafts)。 */
  sessionId?: string
  onAnswer: (answer: string) => void
}> = ({ req, sessionId, onAnswer }) => {
  const { t } = useI18n()
  const typed = useInquiryText(req.inquiryId)
  const deck = useContext(ChoiceDeck)
  const pending = req.status === 'pending'
  // 审批与选择卡观感 A(12-19):选项是同宽的编号行,接着是自由输入(同一个编号,回车发出)。
  // 借 Comma 的键盘作答照旧:按数字直接选,在选项上直接打字 = 跳进输入行;键位提示常显(触屏不显示)。
  const choices: Choice[] = req.options.map((opt, i) => ({ id: `o${i}`, label: opt, onPick: () => onAnswer(opt) }))
  choices.push({ id: 'free', input: { placeholder: req.options.length ? t('inquiry.placeholderOrFree') : t('inquiry.placeholderAnswer'), onSubmit: (text) => onAnswer(text), ...(sessionId ? { text: typed, onText: (text: string) => setInquiryText(sessionId, req, text) } : {}) } })
  // 「跳过」不占数字键:在卡上直接打数字作答时不能误触。计划审阅和只收固定选项的确认(在线库的删除 / 写回)没有这一行。
  if (req.kind !== 'plan' && req.allowFreeText !== false) choices.push({ id: 'skip', noKey: true, label: t('inquiry.skip'), hint: t('inquiry.skipHint'), onPick: () => onAnswer(INQUIRY_SKIPPED_ANSWER) })
  return (
    <div className={`inquiry-card${pending ? '' : ' resolved'}`}>
      {pending && !deck.inDeck && <CardTop kind={t('deck.kind.inquiry')} />}
      {pending ? (
        <>
          <div className="cr-q inquiry-q-text">{req.question}</div>
          <ChoiceRows choices={choices} keys="always" autoFocus className="inquiry-choices" />
        </>
      ) : (
        <>
          <div className="inquiry-q">
            <CircleHelp size={14} />
            {req.question}
          </div>
          <div className="inquiry-resolved">
            {req.status === 'answered' && req.answer === INQUIRY_SKIPPED_ANSWER ? t('inquiry.skipped') : req.status === 'answered' ? t('inquiry.answered', { answer: req.answer ?? '' }) : t('inquiry.expired')}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * 计划审阅的回传约定 —— **与引擎 tangu-agent/src/tools/builtin/interaction.ts 逐字一致**。
 * 引擎按这些字面量判批准/自动开始(改字面 = 批准会被当成打回),故 planWire.test.ts 钉住两侧不漂移。
 */
export const PLAN_APPROVE_AUTO = '批准,自动开始执行'
export const PLAN_APPROVE_MANUAL = '批准,退出计划模式(手动开始)'
export const PLAN_REJECT = '拒绝,保持计划模式'
/** 「编辑后批准」:批准选项 + 本标记 + 修订后的计划全文(inquiry 通道只有一个字符串)。 */
export const PLAN_REVISION_MARK = '\n<<<REVISED_PLAN>>>\n'

/**
 * 头部是否算「批准」—— **必须与引擎 parsePlanAnswer 同规则**(逐字命中选项,或单词式自由批准)。
 * 用 startsWith 会把「批准前先补上回滚方案」这类反对意见标成「已批准」,而引擎那边已按打回处理
 * —— 界面说一套引擎做一套,正是 P2 要消灭的那类错位。planWire.test.ts 钉住两侧不漂移。
 */
const FREE_APPROVE_RE = /^(批准|同意|approve|approved|ok|yes|y)[!！。.]?$/i
export function isPlanApproveHead(head: string): boolean {
  const h = head.trim()
  return h === PLAN_APPROVE_AUTO || h === PLAN_APPROVE_MANUAL || FREE_APPROVE_RE.test(h)
}

/** 从已兑现的答案里拆出「头部选项 / 修订全文」,免得把整份计划塞进「你回答了…」那行。 */
function splitPlanAnswer(answer: string): { head: string; revised?: string } {
  const i = answer.indexOf(PLAN_REVISION_MARK)
  if (i < 0) return { head: answer.trim() }
  return { head: answer.slice(0, i).trim(), revised: answer.slice(i + PLAN_REVISION_MARK.length).trim() }
}

/**
 * 计划卡(P2):计划模式下 agent 提交的实施计划(plan 事件)。正文是要读的内容,留在对话流里;
 * 拍板(批准 / 手动开始 / 编辑后批准 / 打回 / 拒绝)在输入框上方的托盘里(PlanDecision)。
 * 待决时卡上只留一行指路;已兑现显示裁决,按修订版执行的就展示那一版。
 */
export const PlanCard: React.FC<{ plan: string; req?: InquiryRequest }> = ({ plan, req }) => {
  const { t } = useI18n()
  const answered = req?.status === 'answered' ? splitPlanAnswer(req.answer || '') : null
  // 已按修订版执行 → 卡里展示的就该是那一版(它才是正在执行的东西)。
  const body = answered?.revised || plan
  return (
    <div className="plan-card">
      <div className="tg-card-title">
        📋 {t('inquiry.planProposal')}
        {answered && (
          <span className="plan-verdict">
            {isPlanApproveHead(answered.head)
              ? answered.revised ? t('plan.doneRevised') : t('plan.doneApproved')
              : t('plan.doneRejected', { answer: answered.head.slice(0, 60) })}
          </span>
        )}
        {req?.status === 'expired' && <span className="plan-verdict">{t('inquiry.expired')}</span>}
      </div>
      {/* anchorPrefix 故意不传:计划标题不该混进这条消息的浮动目录。 */}
      <div className="plan-body"><Markdown content={body} /></div>
      {req?.status === 'pending' && (
        <div className="t2-dim t2-apv-pointer" data-plan-pointer={req.inquiryId}>
          <ClipboardList size={12} /> {t('plan.pointer')}
        </div>
      )}
    </div>
  )
}

/**
 * 计划的拍板区(托盘里,见 views/chat2/ApprovalTray):批准(自动 / 手动开始)、编辑后批准、打回(带反馈)、拒绝。
 * 回传的字面量与引擎 parsePlanAnswer 逐字对齐(见上方常量,planWire.test.ts 钉住)。
 */
export const PlanDecision: React.FC<{
  plan: string
  req: InquiryRequest
  /** 已送出、等回执(锁在托盘层,卡片切走再切回也不丢);没送达时托盘会解锁。 */
  busy?: boolean
  onAnswer: (answer: string) => void
}> = ({ plan, req, busy, onAnswer }) => {
  const { t } = useI18n()
  const deck = useContext(ChoiceDeck)
  const [draft, setDraft] = useState(plan)
  const [editing, setEditing] = useState(false)
  const pending = req.status === 'pending' && !busy
  const answer = (a: string): void => { if (pending) onAnswer(a) }
  const approve = (auto: boolean): void => {
    if (!pending) return
    const head = auto ? PLAN_APPROVE_AUTO : PLAN_APPROVE_MANUAL
    const revised = editing && draft.trim() && draft !== plan ? draft.trim() : ''
    answer(revised ? `${head}${PLAN_REVISION_MARK}${revised}` : head)
  }
  // 审批与选择卡观感 A(12-19):五个键收成编号行(键名沿用),「打回」变成输入行,拒绝不染红。回传字面量照旧(planWire.test.ts)。
  const choices: Choice[] = [
    { id: 'go', label: editing && draft !== plan ? t('plan.approveEditedGo') : t('plan.approveGo'), onPick: () => approve(true) },
    { id: 'manual', label: t('plan.approveManual'), hint: t('plan.manualHint'), onPick: () => approve(false) },
    { id: 'edit', label: editing ? t('common.cancel') : t('plan.edit'), onPick: () => { setEditing((v) => !v); setDraft(plan) } },
    { id: 'back', input: { placeholder: t('plan.sendBackPh'), onSubmit: (text) => answer(text) } },
    { id: 'reject', label: t('plan.reject'), hint: t('plan.rejectHint'), onPick: () => answer(PLAN_REJECT) },
  ]
  return (
    <div className="plan-decision" data-plan-decision={req.inquiryId}>
      {!deck.inDeck && <CardTop kind={t('deck.kind.plan')} why={t('plan.why')} />}
      <div className="cr-q plan-decision-q">{t('plan.q')}</div>
      {editing && (
        <textarea
          className="approval-edit plan-edit"
          data-motion="enter"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          autoFocus
        />
      )}
      <ChoiceRows choices={choices} keys="always" busy={!pending} className="plan-choices" />
    </div>
  )
}

/** 任务清单(todo 事件;对齐 Claude TodoWrite 的实时显示)。 */
/** live = 这份清单所在的 run 还在跑:只有这时「进行中」才转圈;停了 / 出错 / 后面的轮次里,停在进行中的那项画成静态的点。 */
/** stopped = 清单所在那段真被打断 / 出错:只有这时折叠条才说「已停止」。同一 run 被 steer 切出的旧段是 done、run 还在跑,不带状态词,只写当时那一项。 */
/** folded:收成一行(进度 + 当前那项),点开才是整张清单 —— 对话末尾那份、以及流里更早的几份都这样画(方案「待确认卡片」B)。 */
export const TodoList: React.FC<{ todos: TodoItem[]; live?: boolean; stopped?: boolean; folded?: boolean }> = ({ todos, live = false, stopped = false, folded = false }) => {
  const { t: tr } = useI18n()
  const [open, setOpen] = useState(false)
  const [motion, touch] = useEnterMotion() // 挂上 / 恢复时直接出现,点开 / 收起换出来的那一版淡入上来
  const toggle = (next: boolean) => { touch(); setOpen(next) }
  const done = todos.filter((t) => t.status === 'completed').length
  if (folded && !open) {
    const cur = todos.find((t) => t.status === 'in_progress') ?? todos.find((t) => t.status === 'pending')
    return (
      <button type="button" className="todo-strip" aria-expanded={false} onClick={() => toggle(true)} data-todo-strip={live ? 'live' : 'idle'} data-motion={motion}>
        {live && cur ? <Loader2 size={13} className="spin" /> : cur ? <SquareDot size={13} /> : <CheckSquare size={13} />}
        <b>{tr('inquiry.todoList')} {done}/{todos.length}</b>
        <span className="todo-strip-bar"><i style={{ width: `${Math.round((done / todos.length) * 100)}%` }} /></span>
        <span className="todo-strip-text">{!cur ? tr('inquiry.todoAllDone') : live || stopped ? tr(live ? 'inquiry.todoNow' : 'inquiry.todoStopped', { text: cur.content }) : cur.content}</span>
        <ChevronUp size={13} className="todo-strip-chev" />
      </button>
    )
  }
  return (
    <div className="todo-card" data-motion={motion}>
      <div className="tg-card-title">
        ✓ {tr('inquiry.todoList')} <span className="tg-count">({done}/{todos.length})</span>
        {folded && <button type="button" className="todo-fold" aria-expanded title={tr('inquiry.todoFold')} aria-label={tr('inquiry.todoFold')} onClick={() => toggle(false)}><ChevronDown size={13} /></button>}
      </div>
      <div className="todo-rows">
        {todos.map((t, i) => (
          <div key={i} className={`todo-row ${t.status}`}>
            <span className={`todo-mark ${t.status}`}>
              {t.status === 'completed' ? (
                <CheckSquare size={14} />
              ) : t.status === 'in_progress' ? (
                live ? <Loader2 size={14} className="spin" /> : <SquareDot size={14} />
              ) : (
                <Square size={14} />
              )}
            </span>
            <span className="todo-text">{t.content}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
