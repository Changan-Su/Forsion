import { create } from 'zustand'
import { holdPageRelease } from '../../../../../tangu-agent/src/contracts/pageRelease'
import { useApp } from '../../stores/appStore'
import { appendToDraft } from './composerDrafts'

/** 提问卡自由输入行里还没发出去的字,按提问 id 存在卡片外:换卡、切会话会重新挂载卡片,字不能跟着走。
 *  提问没被这张卡答掉就结束(停止、过期、run 收尾、别处先答)时,问题和这些字接到提问所属会话的草稿末尾。
 *  只在内存里、每个窗口各一份,所以只有打过字的窗口会搬。 */
interface Held {
  sessionId: string
  question: string
  text: string
  /** 这张卡最近一次发出的答案。送达了但回执丢失时,靠它认出「已答」的那一条是自己答的。 */
  sent?: string
  /** 正在等回执:结果没定之前不搬。 */
  sending?: boolean
}

const useHeld = create<Record<string, Held>>(() => ({}))
holdPageRelease(() => Object.values(useHeld.getState()).some((h) => h.sending || !!h.text.trim()))

/** 消息整条不在了也可能只是历史正在重新载入、稍后由回放补回来,等这么久仍不在才算结束。 */
const MISSING_MS = 5000
const missing = new Map<string, ReturnType<typeof setTimeout>>()

const drop = (id: string): void => {
  clearTimeout(missing.get(id)); missing.delete(id)
  useHeld.setState((all) => { const { [id]: _gone, ...rest } = all; return rest }, true)
}

/** 这条提问现在的样子;会话的消息不在内存里 = undefined(不知道),消息在而提问不在 = null。
 *  回放会给同一条提问再挂一份待答的,所以有一份待答就算待答。 */
function lookup(id: string, sessionId: string) {
  const list = useApp.getState().messagesBySession[sessionId]
  if (!list) return undefined
  const all = list.flatMap((m) => m.inquiries?.filter((q) => q.inquiryId === id) ?? [])
  return all.find((q) => q.status === 'pending') ?? all[0] ?? null
}

function check(id: string, waited = false): void {
  const h = useHeld.getState()[id]
  if (!h || h.sending) return
  const req = lookup(id, h.sessionId)
  if (req === null && !useApp.getState().runningBySession[h.sessionId]) {
    if (!waited) {
      if (!missing.has(id)) missing.set(id, setTimeout(() => { missing.delete(id); check(id, true) }, MISSING_MS))
      return
    }
  } else {
    clearTimeout(missing.get(id)); missing.delete(id)
    if (!req || req.status === 'pending') return
  }
  drop(id) // 先删再写草稿:写草稿会触发订阅,不能再搬一次
  if (!h.text.trim() || (req?.status === 'answered' && h.sent !== undefined && req.answer === h.sent)) return
  appendToDraft(h.sessionId, `${h.question}\n${h.text}`)
}

let watching = false
function watch(): void {
  if (watching) return
  watching = true
  useApp.subscribe((cur, prev) => {
    if (cur.messagesBySession === prev.messagesBySession && cur.runningBySession === prev.runningBySession) return
    // 流式输出时每个 token 都会走到这里:只查消息或运行状态真变了的会话
    for (const [id, { sessionId: sid }] of Object.entries(useHeld.getState())) {
      if (cur.messagesBySession[sid] !== prev.messagesBySession[sid] || cur.runningBySession[sid] !== prev.runningBySession[sid]) check(id)
    }
  })
}

export const useInquiryText = (id: string): string => useHeld((all) => all[id]?.text ?? '')

export function setInquiryText(sessionId: string, req: { inquiryId: string; question: string }, text: string): void {
  const now = lookup(req.inquiryId, sessionId)
  if (now && now.status !== 'pending') return // 卡在放退场时补进来的输入(输入法收尾):已经搬过了
  if (!text) { drop(req.inquiryId); return }
  watch()
  useHeld.setState((all) => ({ [req.inquiryId]: { ...all[req.inquiryId], sessionId, question: req.question, text } }))
}

/** 从这张卡发出回答:送达就不再留字;没送达、或引擎说提问已经结束('gone'),字还在。 */
export async function sendInquiryAnswer<T>(id: string, answer: string, send: () => T | Promise<T>): Promise<T> {
  const mark = (patch: Partial<Held>): void => useHeld.setState((all) => (all[id] ? { [id]: { ...all[id], ...patch } } : {}))
  mark({ sent: answer, sending: true })
  try {
    const r = await send()
    if (r === ('gone' as unknown)) mark({ sent: undefined }) // 引擎明确没收:别处答了一模一样的话也不能当成自己答的
    else if (r !== false) drop(id)
    return r
  } finally {
    mark({ sending: false })
    check(id)
  }
}
