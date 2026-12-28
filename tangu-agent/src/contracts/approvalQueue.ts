import type { ApprovalRequest, InquiryRequest, UiMessage } from './clientTypes.js'

/** 输入框上方托盘里的一项 —— 等你拍板的东西:权限审批、Agent 的提问、计划审阅。
 *  都仍挂在各自的消息上(持久化回放 / 兑现 / turn_boundary 的 keep 都钉在那),托盘只是视图。
 *  id = approvalId / inquiryId(前缀 apv_ / inq_ 不同,放一起也不撞)。 */
export type TrayItem = {
  id: string
  /** 挂在哪条消息上(兑现按它找审批 / 询问,410 时按它置灰)。 */
  messageId: string
  /** 团队成员的请求落在成员占位气泡上:托盘据此标出是谁在等你。 */
  agentName?: string
} & (
  | { kind: 'approval'; req: ApprovalRequest }
  | { kind: 'inquiry'; req: InquiryRequest }
  | { kind: 'plan'; req: InquiryRequest; plan: string }
)

/** 计划卡该配对哪个询问:同一条消息里 kind='plan' 的,**待答的优先**,否则取最后一条。
 *  打回→重交会让同一条助手消息累积多个 kind='plan' 询问(第一条已答),而 planProposal 已被换成新一版
 *  —— 取第一条 = 新计划配旧回执(卡上写着「已打回」却摆着新计划),取待答的才对得上。
 *  没配上(重载后的历史、或 plan 事件缺失)就只渲染计划正文,询问按通用问答兜底。 */
export function pickPlanInquiry(msg: Pick<UiMessage, 'planProposal' | 'inquiries'>): InquiryRequest | undefined {
  if (!msg.planProposal) return undefined
  const plans = (msg.inquiries || []).filter((q) => q.kind === 'plan')
  return plans.find((q) => q.status === 'pending') || plans[plans.length - 1]
}

/** 会话里全部等你拍板的东西,按出现顺序(最早的在前)。托盘与灵动岛同源:它们不止挂在最后一条消息上
 *  (run 往后跑会切出新段,团队成员各挂各的占位气泡),只看末条会漏。 */
export function pendingPromptsOf(list: UiMessage[] | undefined): TrayItem[] {
  const out: TrayItem[] = []
  for (const m of list || []) {
    // 只给团队成员(占位气泡带 work)标名字:普通会话每张都写一遍当前 Agent 是噪音
    const who = m.work && m.agentName ? { agentName: m.agentName } : {}
    for (const req of m.approvals || []) {
      if (req.status === 'pending') out.push({ kind: 'approval', id: req.approvalId, messageId: m.id, req, ...who })
    }
    const planInq = pickPlanInquiry(m)
    for (const req of m.inquiries || []) {
      if (req.status !== 'pending') continue
      if (req === planInq && m.planProposal) out.push({ kind: 'plan', id: req.inquiryId, messageId: m.id, req, plan: m.planProposal, ...who })
      else out.push({ kind: 'inquiry', id: req.inquiryId, messageId: m.id, req, ...who })
    }
  }
  return out
}

/** 挂起调用的结局回灌行(引擎 agentLoop.APPROVAL_UPDATE_OPEN 开头的 user 行):给模型看的,对人渲染成一行结局。 */
export const APPROVAL_UPDATE_OPEN = '<approval_update>'

/** 挂起询问的答案回灌行(引擎 agentLoop.INQUIRY_UPDATE_OPEN 开头的 user 行,10-23):对人渲染成一行「你答了…」。 */
export const INQUIRY_UPDATE_OPEN = '<inquiry_update>'

/** 用户在提问卡上点「跳过」时回传的整句答复:客户端发出,引擎逐字认出后原样交给模型(不贴「User answered」),两边共用这一份。
 *  旧引擎会当成普通回答转给模型(加「User answered: 」、回灌行标 answered),所以句子本身要说得清楚。
 *  整句会存进对话历史,改字会让旧记录认不出「已跳过」。 */
export const INQUIRY_SKIPPED_ANSWER =
  '[Skipped] The user chose to skip this question. This is neither an answer nor permission. Do not ask it again. ' +
  'Pick the most sensible option yourself, carry on with the task, and tell the user what you chose. ' +
  'The exception is anything destructive, irreversible or needing explicit permission: leave that undone and say so.'

/** 按引擎写死的行头 `[answered|no answer] ask_user (call id) — 问题`,其后到收尾那一句之间是交给模型的结果
 *  (`User answered: …` / 系统说明,答案可以有多行)。 */
export function parseInquiryUpdate(text: string): Array<{ answered: boolean; callId: string; question: string; answer: string }> {
  return [...text.matchAll(/^\[(answered|no answer)\] ask_user \(call ([^)]*)\) — (.*)\n([\s\S]*?)\n(?:That call's result above now holds this\.|\(That call is no longer in your context window\.\))$/gm)]
    .map((m) => { const answer = m[4].replace(/^User answered: /, ''); return { answered: m[1] === 'answered' && answer !== INQUIRY_SKIPPED_ANSWER, callId: m[2], question: m[3], answer } })
}

/** 被移交进后台的命令的结局行(引擎 services/steerHandoff.ts 写的 user 行):前台 run_bash 跑着时用户插话,或到了时限还没跑完 → 命令移交进
 *  后台进程表,它结束后这一行交回模型。对人渲染成每条命令一行「后台命令已结束 / 到点停了」。行里只有引擎的判定,不带命令输出。 */
export const BACKGROUND_UPDATE_OPEN = '<background_update>'
export const BACKGROUND_UPDATE_CLOSE = '</background_update>'
/** 开头标记后面那句。压缩按它认出引擎写的行(compactionSources),落库的旧行也靠它认,已有的句子只增不改。 */
export const BACKGROUND_UPDATE_HEADERS = {
  steer: 'Commands that were moved to the background when the user sent a message have ended:',
  any: 'Commands that were moved to the background have ended:',
} as const

export interface BackgroundOutcome {
  status: 'finished' | 'failed' | 'timed_out' | 'stopped'
  processId: string
  callId: string
  command: string
  /** finished 才有;没有退出码(被信号停)= null。 */
  exitCode: number | null
}

/** 按引擎写死的行头 `[status] process <id> (run_bash call <id>): <命令>` + 下一行说明取出每一条。
 *  调用号可能自带括号(OpenAI 兼容通道原样保留供应商的 id,如 `vendor(42)`):非贪婪匹配到第一个「): 」。 */
export function parseBackgroundUpdate(text: string): BackgroundOutcome[] {
  return [...text.matchAll(/^\[(finished|failed|timed_out|stopped)\] process (\S+) \(run_bash call (.*?)\): (.*)\n(.*)$/gm)]
    .map((m) => {
      const code = m[1] === 'finished' ? m[5].match(/exited with code (-?\d+)/) : null
      return { status: m[1] as BackgroundOutcome['status'], processId: m[2], callId: m[3], command: m[4], exitCode: code ? Number(code[1]) : null }
    })
}

export interface ApprovalOutcome {
  status: 'approved' | 'rejected' | 'failed'
  name: string
  callId: string
  preview: string
}

/** 按引擎写死的行头 `[status] tool (call id) — preview` 取出每一张的结局。回灌里只有引擎自己写的字(工具输出放回了
 *  原工具消息,不进这一行),所以行头伪造不出来。 */
export function parseApprovalUpdate(text: string): ApprovalOutcome[] {
  return [...text.matchAll(/^\[(approved|rejected|failed)\] (\S+) \(call ([^)]*)\) — (.*)$/gm)]
    .map((m) => ({ status: m[1] as ApprovalOutcome['status'], name: m[2], callId: m[3], preview: m[4] }))
}

/** 结局行里的一张(callId = 工具调用 id)对应的审批(approval_request.toolCallId;挂起的审批拍板时 run 往往已切到后面的段,
 *  所以翻全会话)。结局行据它的 answeredBy 写「在哪答的」(M1B)—— 这份信息只在渲染层,不进给模型看的 <approval_update> 正文。
 *  多张同 callId(旧事件没有 toolCallId 的不算)取最后一张。 */
export function approvalForCall(list: UiMessage[] | undefined, callId: string): ApprovalRequest | undefined {
  if (!callId) return undefined
  let hit: ApprovalRequest | undefined
  for (const m of list || []) for (const a of m.approvals || []) if (a.toolCallId === callId) hit = a
  return hit
}
