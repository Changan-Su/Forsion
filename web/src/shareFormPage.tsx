/**
 * 问卷的公开填写页(/share/<token>,meta.kind = 'form')。不加载应用,免登录;问卷要求登录时才读登录状态、才带身份。
 *
 * 没提交的内容存在这台浏览器里,关掉再打开还在;要求登录的问卷按账号分开存。浏览器不让存时只留在页面里。提交钥匙 = 草稿的 key + 答案的指纹:提交后断网、再点一次,服务端认得出是同一份;
 * 改过内容再交就是另一把钥匙,不会被当成重复的丢掉。
 *
 * 页面记着内容是用哪个账号取的。别的标签页换了号,先遮住,重新取;发送前也再核一次。
 *
 * 主人打开「填写人能看自己的回答」时,登录过的人先看到自己交过的那份(view.mine),能改的点「修改」。改到一半的内容另存一份草稿,按回答编号分开。
 */
import React, { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { CircleCheck, Lock, PenLine } from 'lucide-react'
import '@/styles/base.css'
import '@/theme/skins.css'
import { formatDate, formatDateTime } from '@/format/time'
import { LocaleProvider, registerMessages, useI18n } from '@/i18n'
import { AnimatedCollapse } from '@lcl/components/Collapse'
import { answersOf, FormControl, openFills } from '@amadeus/blocks/database/FormControl'
import { draftStore, editDraftKey, hiddenOf, labelsOf, newDraftKey, settle, type Draft, type LeftText } from '@amadeus/blocks/database/formDrafts'
import { changesOf, distinct, editProblems, editQuestions, leftover, ownQuestions, saveProblem, touchedOf, type OwnResponse, type Raw } from '@amadeus/blocks/database/ownResponse'
import { checkAnswers, fingerprint, shownIds, type AnswerProblem, type FormQuestion, type PublicForm } from '@amadeus-shared/db/formView'
import type { CellValue } from '@amadeus-shared/db/schema'

registerMessages({
  'shareform.loading': { zh: '加载中…', en: 'Loading…' },
  'shareform.loadFailed': { zh: '没有加载出来', en: 'This form did not load' },
  'shareform.gone': { zh: '分享不存在或已撤销', en: 'This share does not exist or has been revoked' },
  'shareform.retry': { zh: '再试一次', en: 'Try again' },
  'shareform.closed': { zh: '已经停止收集', en: 'No longer accepting responses' },
  'shareform.closedHint': { zh: '想补交的话，请联系发给你链接的人。', en: 'If you still want to respond, contact the person who sent you the link.' },
  'shareform.closesAt': { zh: '{at} 截止', en: 'Closes {at}' },
  'shareform.login': { zh: '登录后才能填写', en: 'Sign in to fill in this form' },
  'shareform.loginHint': { zh: '提交时会带上你的 Forsion 账号名。', en: 'Your Forsion account name is sent with your response.' },
  'shareform.noSignIn': { zh: '这个网站没有开放登录，在这里填不了。请联系发给你链接的人。', en: 'This site does not offer sign-in, so you cannot fill in the form here. Contact the person who sent you the link.' },
  'shareform.signIn': { zh: '登录', en: 'Sign in' },
  'shareform.as': { zh: '以「{name}」的身份提交', en: 'Submitting as {name}' },
  'shareform.answered': { zh: '你已经填过了', en: 'You already responded' },
  'shareform.answeredHint': { zh: '这份问卷每人只能填一次。', en: 'This form accepts one response per person.' },
  'shareform.empty': { zh: '这份问卷还没有题目', en: 'This form has no questions yet' },
  'shareform.submit': { zh: '提交', en: 'Submit' },
  'shareform.submitting': { zh: '提交中…', en: 'Submitting…' },
  'shareform.done': { zh: '已收到，谢谢', en: 'Got it, thank you' },
  'shareform.again': { zh: '再填一份', en: 'Submit another response' },
  'shareform.own': { zh: '这是你交的回答', en: 'This is your response' },
  'shareform.ownUntil': { zh: '{at} 提交。提交后 30 天内能看，到 {until} 为止。', en: 'Submitted {at}. You can view it for 30 days, until {until}.' },
  'shareform.ownLeft': { zh: '你交的内容还能看到 {until}。', en: 'You can still view what you submitted until {until}.' },
  'shareform.ownPick': { zh: '你交过 {n} 份，现在看的是', en: 'You submitted {n} responses. Choose one to view:' },
  'shareform.ownPickMax': { zh: '这里有你最近 {n} 份，现在看的是', en: 'Your {n} most recent responses. Choose one to view:' },
  'shareform.ownPickLatest': { zh: '{at} 提交（最近一份）', en: 'Submitted {at} (latest)' },
  'shareform.ownPickAt': { zh: '{at} 提交', en: 'Submitted {at}' },
  'shareform.ownShow': { zh: '看我填的', en: 'View my response' },
  'shareform.ownSignIn': { zh: '登录后看自己填的', en: 'Sign in to view your response' },
  'shareform.none': { zh: '没有填', en: 'Not answered' },
  'shareform.edit': { zh: '修改', en: 'Edit' },
  'shareform.editMore': { zh: '继续修改', en: 'Continue editing' },
  'shareform.editPending': { zh: '上次改的内容还没保存。', en: 'Your last changes are not saved yet.' },
  'shareform.editing': { zh: '正在修改你的回答', en: 'Editing your response' },
  'shareform.save': { zh: '保存修改', en: 'Save changes' },
  'shareform.saving': { zh: '保存中…', en: 'Saving…' },
  'shareform.saved': { zh: '改好了', en: 'Changes saved' },
  'shareform.cancel': { zh: '取消', en: 'Cancel' },
  'shareform.cancelAsk': { zh: '改的内容还没保存，不要了吗？', en: 'Your changes are not saved. Discard them?' },
  'shareform.cancelYes': { zh: '不要了', en: 'Discard' },
  'shareform.cancelNo': { zh: '接着改', en: 'Keep editing' },
  'shareform.stale': { zh: '这份回答在别处改过了', en: 'This response was edited somewhere else' },
  'shareform.staleHint': { zh: '你没动的题已经换成最新的，你写的还在。', en: 'Questions you did not touch now show the latest answers. What you wrote is still here.' },
  'shareform.staleShow': { zh: '看最新的', en: 'View the latest' },
  'shareform.staleKeep': { zh: '用我写的覆盖', en: 'Replace with mine' },
  'shareform.locked': { zh: '这份回答已经不能修改', en: 'This response can no longer be edited' },
  'shareform.editClosed': { zh: '问卷现在不接受修改', en: 'This form is not accepting edits right now' },
  'shareform.expired': { zh: '提交已经超过 30 天', en: 'This response is more than 30 days old' },
  'shareform.expiredHint': { zh: '过了 30 天就不能再看、再改了。', en: 'Responses can be viewed and edited for 30 days.' },
  'shareform.ownGone': { zh: '看不到这份回答了', en: 'This response is no longer available' },
  'shareform.ownGoneHint': { zh: '可能是分享撤销了，或者问卷的主人不再开放查看。', en: 'The share may have been revoked, or the owner may have turned off viewing.' },
  'shareform.back': { zh: '回到问卷', en: 'Back to the form' },
  'shareform.left': { zh: '没有存上的内容', en: 'Not saved' },
  'shareform.leftHint': { zh: '文字可以选中复制。', en: 'You can select and copy the text.' },
  'shareform.leftSaved': { zh: '你交上去的内容', en: 'What you submitted' },
  'shareform.leftOther': { zh: '已经不在问卷里的题', en: 'A question no longer in this form' },
  'shareform.leftDrop': { zh: '不用留了', en: 'Discard' },
  'shareform.editOffline': { zh: '不确定有没有保存上，请再点一次保存。改的内容还在。', en: 'We could not confirm that your changes were saved. They are still here, so save again.' },
  'shareform.editBusy': { zh: '保存太频繁，过几分钟再试。改的内容还在。', en: 'Too many attempts. Try again in a few minutes. Your changes are still here.' },
  'shareform.editLarge': { zh: '内容太多，删短一些再保存。', en: 'There is too much text. Shorten your answers and save again.' },
  'shareform.editChanged': { zh: '问卷刚改过，看一下再保存。你改的内容还在。', en: 'This form was just changed. Check it before saving. Your changes are still here.' },
  'shareform.fix': { zh: '还有 {n} 题需要看一下', en: '{n} questions need another look' },
  'shareform.fix1': { zh: '还有 1 题需要看一下', en: '1 question needs another look' },
  'shareform.changed': { zh: '问卷刚改过，请看一下再提交。填的内容还在。', en: 'This form was just changed. Check it before submitting. Your answers are still here.' },
  'shareform.nothing': { zh: '至少填一题再提交', en: 'Answer at least one question first' },
  'shareform.p.required': { zh: '这题必填', en: 'This question is required' },
  'shareform.p.number': { zh: '这里要填数字', en: 'Enter a number' },
  'shareform.p.url': { zh: '这里要填网址', en: 'Enter a web address' },
  'shareform.p.type': { zh: '格式不对', en: 'This answer is not in the right format' },
  'shareform.p.long': { zh: '太长了，请缩短一些', en: 'This answer is too long' },
  'shareform.p.option': { zh: '这个选项已经没有了，请重新选', en: 'That option is no longer available. Choose again' },
  'shareform.e.offline': { zh: '没有发出去。填的内容还在，请再点一次提交。', en: 'Your response was not sent. Your answers are still here, so submit again.' },
  'shareform.e.busy': { zh: '提交太频繁，过几分钟再试。填的内容还在。', en: 'Too many submissions. Try again in a few minutes. Your answers are still here.' },
  'shareform.e.large': { zh: '内容太多，删短一些再提交。', en: 'There is too much text. Shorten your answers and submit again.' },
  'shareform.privacy': { zh: '填写的内容会交给这份问卷的主人。不要填密码和验证码。', en: 'Your answers go to the owner of this form. Do not enter passwords or verification codes.' },
  'shareform.report': { zh: '举报', en: 'Report' },
  'shareform.reportTitle': { zh: '举报这份问卷', en: 'Report this form' },
  'shareform.r.scam': { zh: '诈骗或冒充', en: 'Scam or impersonation' },
  'shareform.r.sensitive': { zh: '索要密码或隐私信息', en: 'Asks for passwords or private information' },
  'shareform.r.spam': { zh: '垃圾广告', en: 'Spam' },
  'shareform.r.other': { zh: '其他', en: 'Other' },
  'shareform.reportDetail': { zh: '补充说明（可选）', en: 'Details (optional)' },
  'shareform.reportSend': { zh: '提交举报', en: 'Send report' },
  'shareform.reportCancel': { zh: '取消', en: 'Cancel' },
  'shareform.reported': { zh: '举报已收到', en: 'Report received' },
  'shareform.reportFailed': { zh: '没有发出去，请再试一次', en: 'Your report was not sent. Try again' },
})

/** 问卷要求登录时才取:取的过程会读登录状态、收下登录回跳带来的凭据。 */
export interface ShareFormAccount {
  getToken(): string
  request(url: string, init?: RequestInit): Promise<Response>
  /** 去登录,登录完回到这一页。 */
  signIn(): void
}
interface View {
  state: 'open' | 'closed'; login: boolean; once: boolean; closesAt?: string; answered?: boolean
  /** 登录的人叫什么、账号编号。旧服务端不给编号。 */
  me?: string; uid?: string
  /** 没登录时才有:登录后能看自己交过的。 */
  viewOwn?: boolean
  /** 自己交过的,新的在前。没登录、主人没打开时没有这个键。 */
  mine?: OwnResponse[]
  form: Pick<PublicForm, 'title' | 'intro'> & Partial<PublicForm>
}
/** 现在是谁:要登录的问卷才分。没登录 = undefined。 */
const whoIs = (v: View): string | undefined => (v.login && v.me !== undefined ? v.uid ?? `@${v.me}` : undefined)
/** 现在在做哪件事。缺省 = 交过就看自己的,没交过就填。 */
type Mode = { at: 'own'; id?: string; /** 刚从修改页回来:光标落到最上面那条状态。 */ land?: boolean } | { at: 'edit'; id: string } | { at: 'fill' }
type LeftItems = Array<ReturnType<typeof leftover>[number] & { answers: Raw }>
/** 改不了、看不了的原因。left = 他写了但没存上的。 */
interface Notice { why: 'saved' | 'locked' | 'closed' | 'expired' | 'gone'; id: string; left?: LeftItems }
type Load = { kind: 'loading' } | { kind: 'failed' } | { kind: 'gone' } | { kind: 'ok'; view: View }

const PAGE_CSS = `
body { margin: 0; }
.shf { height: calc(100vh / var(--uiz, 1)); height: calc(100dvh / var(--uiz, 1)); overflow-y: auto; box-sizing: border-box; padding: 56px 20px 40px; background: var(--bg); color: var(--text); font: var(--ui-font-body) / 1.5 var(--font-ui); --fq-pad: 9px; }
.shf-page { width: min(600px, 100%); margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
.shf h1 { margin: 0; font-size: 26px; line-height: 1.3; font-weight: 650; overflow-wrap: anywhere; }
.shf-intro { margin: 6px 0 0; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.shf-meta { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 8px 0 0; color: var(--text-muted); font-size: var(--ui-font-meta); }
/* 题与题的间隔算在每道题里面:收起一道题时,间隔跟着一起收 */
.shf-qs { min-width: 0; margin: 0 0 -24px; padding: 0; border: 0; }
.shf-q { display: flex; flex-direction: column; gap: 7px; padding-bottom: 24px; }
.shf-label { font-size: var(--ui-font-heading, 15px); font-weight: 600; overflow-wrap: anywhere; }
.shf-label i { margin-left: 4px; color: var(--danger); font-style: normal; }
.shf-desc { margin-top: -4px; color: var(--text-muted); font-size: var(--ui-font-meta); white-space: pre-wrap; overflow-wrap: anywhere; }
.shf-q[data-bad] .fq-input:not(.fq-fill) { box-shadow: inset 0 0 0 1px var(--danger); }
.shf-bad { color: var(--danger); font-size: var(--ui-font-meta); }
.shf-foot { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.shf-btn { min-width: 120px; padding: 10px 26px; border: 0; border-radius: var(--radius-md); background: var(--action-fill); color: var(--on-action); font: 600 var(--ui-font-body) var(--font-ui); cursor: pointer; transition: background-color var(--duration-fast); }
.shf-btn:hover:not(:disabled) { background: var(--action-fill-hover, var(--action-fill)); }
.shf-btn:disabled { opacity: .6; cursor: default; }
.shf-btn[data-soft] { background: var(--overlay-light); color: var(--text); font-weight: 500; }
.shf-btn[data-soft]:hover:not(:disabled) { background: var(--overlay-medium); }
.shf-note { margin: 0; color: var(--text-muted); font-size: var(--ui-font-meta); }
.shf-link { padding: 0; border: 0; background: none; color: var(--signal); font: inherit; cursor: pointer; }
.shf-link:hover, .shf-link:focus-visible { text-decoration: underline; text-underline-offset: 2px; }
.shf-state { padding-top: 14vh; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; animation: shf-in var(--duration-slow) var(--ease-surface); }
.shf-state > svg { color: var(--text-muted); }
.shf-state[data-ok] > svg { color: var(--accent-ink); }
.shf-state p { margin: 0; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.shf-state .shf-btn { margin-top: 8px; }
@keyframes shf-in { from { opacity: 0; transform: translateY(6px); } }
.shf-report { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; width: 100%; }
.shf-report .fq-tiles { width: 100%; }
.shf-row { display: flex; gap: 8px; }
.shf-bar { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border-radius: var(--radius-md); background: var(--overlay-light); }
.shf-bar > svg { flex: none; color: var(--text-muted); }
.shf-bar[data-ok] > svg { color: var(--accent-ink); }
.shf-bar > div { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 2px 12px; align-items: baseline; }
.shf-bar b { font-weight: 600; }
.shf-bar span { color: var(--text-muted); font-size: var(--ui-font-meta); }
.shf-btn[data-small] { flex: none; min-width: 0; padding: 7px 16px; }
.shf-own { animation: shf-in var(--duration-slow) var(--ease-surface); }
.shf-own .fq-tiles { grid-template-columns: 1fr; }
.shf-own textarea.fq-input { max-height: none; }
.shf-own .shf-none { color: var(--text-muted); }
.shf-pick { display: flex; flex-direction: column; gap: 7px; }
/* 光标是页面放上去的,用来让读屏念出来 */
.shf-bar:focus, .shf-state:focus { outline: none; }
.shf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.shf-ask { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.shf-ask p { margin: -6px 0 0; color: var(--text-muted); }
@media (max-width: 640px) {
  .shf-row { width: 100%; }
  .shf-row > .shf-btn { flex: 1; min-width: 0; padding-inline: 12px; }
  .shf-ask { width: 100%; }
  .shf { padding: 28px 18px 32px; --fq-pad: 12px; --fq-text: 16px; }
  .shf h1 { font-size: 23px; }
  .shf .fq-tiles { grid-template-columns: 1fr; gap: 8px; }
  .shf-foot > .shf-btn { width: 100%; }
}
`

const newKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''))
const drafts = draftStore()
/** 放不回问卷的几段字,排成题目给他复制。 */
const textItems = (left: LeftText[], other: string): LeftItems => left.map((x, i) => ({ q: { id: `old-${i}`, label: x.label || other, type: 'text' }, empty: false, answers: { [`old-${i}`]: x.text } }))
/** 这份回答改到一半、还没存上的内容。 */
function pendingOf(key: string, form: PublicForm, own: OwnResponse): { had: Draft | null; answers: Raw; left: LeftText[] } {
  const had = drafts.read(key)
  return had ? { had, ...settle(editQuestions(form.questions, own.cells), own.cells, had, own.rev) } : { had, answers: {}, left: [] }
}
const leftOf = (questions: FormQuestion[], cells: Raw, changes: Raw): LeftItems => leftover(questions, cells, changes as Record<string, CellValue | null>).map((x) => ({ ...x, answers: { ...cells, ...changes } }))
const one = (mine: unknown, id: string): OwnResponse | undefined => ([mine].flat() as Array<OwnResponse | undefined>).find((m) => m?.id === id)
/** 这道题自己的编号,加上它后面要填空的那几格。 */
const idsOf = (q: FormQuestion): string[] => [q.id, ...(q.fill ?? []).map((f) => f.id)]
const defaultsOf = (qs: FormQuestion[]): Record<string, CellValue> => Object.fromEntries(qs.flatMap((q) => (q.value === undefined ? [] : [[q.id, q.value]])))

type AccountSource = () => Promise<ShareFormAccount | null>

function App({ token, base, account }: { token: string; base: string; account: AccountSource }): React.ReactElement {
  const { t } = useI18n()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [done, setDone] = useState<{ thanks: string } | null>(null)
  const [mode, setMode] = useState<Mode>({ at: 'own' })
  const [notice, setNotice] = useState<Notice | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [changed, setChanged] = useState(false)
  const who = useRef<ShareFormAccount | null>(null)
  /** 屏幕上的内容是用哪份凭据、哪个账号取的。 */
  const held = useRef<{ token: string; id: string | undefined }>({ token: '', id: undefined })
  /** 正在核对账号:内容先遮着。 */
  const [covered, setCovered] = useState(false)
  const checking = useRef<Promise<boolean> | null>(null)
  /** 取一遍现在的内容。取的途中又换了凭据就重取。 */
  const current = async (): Promise<{ view: View; token: string }> => {
    for (;;) {
      const token = who.current?.getToken() ?? ''
      // 登录过期:停在「登录后才能填写」,不算没加载出来
      const view = await getView(base, token ? who.current : null).catch((e) => { if (token && e.status === 401) return getView(base); throw e })
      if ((who.current?.getToken() ?? '') === token) return { view, token }
    }
  }
  const apply = ({ view, token }: { view: View; token: string }): void => {
    const id = whoIs(view)
    if (id !== held.current.id) go({ at: 'own' })
    held.current = { token, id }
    setLoad({ kind: 'ok', view })
  }
  const failed = (e: unknown): void => setLoad({ kind: (e as { status?: number }).status === 404 ? 'gone' : 'failed' })
  /** quiet = 取不到就留着现在的。 */
  const fetchView = async (quiet = false): Promise<void> => {
    try {
      let got = await current()
      if (!got.view.login) dropToken()
      else if (!who.current) {
        who.current = await account()
        if (who.current?.getToken()) got = await current()
      }
      apply(got)
    } catch (e) { if (!quiet) failed(e) }
  }
  /** 还是不是取这份内容的那个账号。换了凭据就遮住重新取:同一个人接着用,换了人就换成他的。 */
  const sameAccount = (): Promise<boolean> => {
    if (!who.current || who.current.getToken() === held.current.token) return Promise.resolve(true)
    checking.current ??= (async () => {
      setCovered(true)
      try {
        const got = await current(), same = held.current.id !== undefined && whoIs(got.view) === held.current.id
        if (same) held.current.token = got.token; else apply(got)
        return same
      } catch (e) { failed(e); return false } finally { checking.current = null; setCovered(false) }
    })()
    return checking.current
  }
  useEffect(() => { void fetchView() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const check = (): void => { if (document.visibilityState === 'visible') void sameAccount() }
    const other = (): void => { void sameAccount() }
    window.addEventListener('storage', other)
    document.addEventListener('visibilitychange', check)
    return () => { window.removeEventListener('storage', other); document.removeEventListener('visibilitychange', check) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const go = (next: Mode, why: Notice | null = null): void => { setChanged(false); setDone(null); setNotice(why); setMode(next) }
  const again = (next: Mode): void => { go(next); setLoad({ kind: 'loading' }); void fetchView() }
  const patch = (f: (v: View) => Partial<View>): void => setLoad((l) => (l.kind === 'ok' ? { kind: 'ok', view: { ...l.view, ...f(l.view) } } : l))
  const putMine = (mine: OwnResponse): void => patch((v) => ({ mine: v.mine?.map((m) => (m.id === mine.id ? mine : m)) }))
  useEffect(() => { scroller.current?.scrollTo(0, 0) }, [mode.at, notice, done])
  const title = load.kind === 'ok' ? load.view.form.title : ''
  useEffect(() => { if (title) document.title = `${title} · Forsion` }, [title])

  let body: React.ReactElement
  if (load.kind === 'loading') body = <p className="shf-note">{t('shareform.loading')}</p>
  else if (load.kind === 'gone') body = <StatePage title={t('shareform.gone')} />
  else if (load.kind === 'failed') body = <StatePage title={t('shareform.loadFailed')}><button className="shf-btn" data-soft="" onClick={() => { setLoad({ kind: 'loading' }); void fetchView() }}>{t('shareform.retry')}</button></StatePage>
  else {
    const { view } = load, mine = view.mine ?? [], id = whoIs(view)
    const editing = mode.at === 'edit' ? mine.find((m) => m.id === mode.id && m.editable) : undefined
    const showOwn = mine.length > 0 && <button type="button" className="shf-btn" data-soft="" onClick={() => go({ at: 'own' })}>{t('shareform.ownShow')}</button>
    if (notice?.why === 'expired' || notice?.why === 'gone') {
      const gone = notice.why === 'gone'
      body = (
        <div className="shf-page">
          <StatePage land heading={view.form.title} title={t(gone ? 'shareform.ownGone' : 'shareform.expired')} hint={t(gone ? 'shareform.ownGoneHint' : 'shareform.expiredHint')}>
            <button className="shf-btn" data-soft="" onClick={() => again({ at: 'own' })}>{t('shareform.back')}</button>
          </StatePage>
          {!!notice.left?.length && <Leftover items={notice.left} />}
        </div>
      )
    } else if (done) {
      body = (
        <StatePage ok heading={view.form.title} title={done.thanks || t('shareform.done')}>
          <div className="shf-row">
            {showOwn}
            {!(view.login && view.once) && <button className="shf-btn" data-soft="" onClick={() => again({ at: 'fill' })}>{t('shareform.again')}</button>}
          </div>
        </StatePage>
      )
    } else if (editing) {
      body = <Fill key={`${editing.id} ${view.form.rev}`} draftKey={editDraftKey(token, id ?? '', editing.id)} base={base} view={view} who={who.current} sameAccount={sameAccount} changed={changed}
        edit={{
          own: editing,
          onFresh: putMine,
          onRefetch: () => { setChanged(true); void fetchView() },
          onBack: () => go({ at: 'own', id: editing.id, land: true }),
          onSaved: (now) => { go({ at: 'own', id: editing.id, land: true }, { why: 'saved', id: editing.id }); if (now) putMine(now); else void fetchView() },
          onForm: (form, now) => { setChanged(true); patch((v) => ({ form, mine: now ? v.mine?.map((m) => (m.id === now.id ? now : m)) : v.mine })) },
          onEnded: (why, left, stopped) => {
            // 关了修改、停了收集,每一份都改不了;主人删掉那一行只影响这一份
            patch((v) => ({ ...(stopped ? { state: 'closed' as const } : {}), mine: v.mine?.map((m) => (why === 'closed' || m.id === editing.id ? { ...m, editable: false } : m)) }))
            go({ at: 'own', id: editing.id, land: true }, { why, id: editing.id, left })
            // 他也许在别处改过:「你交上去的内容」要是服务端现在的
            if (why === 'locked' || why === 'closed') void fetchView(true)
          },
        }} />
    } else if (mine.length && mode.at !== 'fill') {
      const own = mine.find((m) => m.id === (mode as { id?: string }).id) ?? mine[0]
      body = <Own draftKey={editDraftKey(token, id ?? '', own.id)} land={mode.at === 'own' && mode.land} view={view} own={own} notice={notice?.id === own.id ? notice : null} onPick={(id) => go({ at: 'own', id })} onEdit={() => go({ at: 'edit', id: own.id })}
        onAgain={view.state === 'open' && !view.once ? () => go({ at: 'fill' }) : undefined} />
    } else if (view.state === 'closed') body = <StatePage heading={view.form.title} title={t('shareform.closed')} hint={t('shareform.closedHint')}>
      {showOwn}
      {id === undefined && view.viewOwn && who.current && <button className="shf-btn" data-soft="" onClick={() => who.current?.signIn()}>{t('shareform.ownSignIn')}</button>}
    </StatePage>
    else if (view.login && view.me === undefined) {
      body = <StatePage heading={view.form.title} intro={view.form.intro} title={t('shareform.login')} hint={t(who.current ? 'shareform.loginHint' : 'shareform.noSignIn')}>{who.current && <button className="shf-btn" onClick={() => who.current?.signIn()}>{t('shareform.signIn')}</button>}</StatePage>
    } else if (view.answered) body = <StatePage ok heading={view.form.title} title={t('shareform.answered')} hint={t('shareform.answeredHint')} />
    else {
      body = <Fill key={view.form.rev} draftKey={newDraftKey(token, id)} base={base} view={view} who={view.login ? who.current : null} sameAccount={sameAccount} changed={changed} onOwn={mine.length ? () => go({ at: 'own' }) : undefined}
        onDone={(d) => { go({ at: 'own' }); setDone(d); if (d.mine) patch(() => ({ mine: d.mine })) }}
        onStale={(p) => {
          if (p) patch(() => p); else setChanged(true)
          if (p?.answered) setMode({ at: 'own' }) // 在别处交过了:重新取一遍,看得到那一份
          if (!p || p.answered) void fetchView()
        }} />
    }
  }
  // 换了账号整页重来:上一个人写到一半的不留在屏幕上
  const person = load.kind === 'ok' ? whoIs(load.view) ?? '' : ''
  return <div className="shf" ref={scroller}><main className="shf-page">
    {covered && <p className="shf-note">{t('shareform.loading')}</p>}
    <div className="shf-page" key={person} style={covered ? { display: 'none' } : undefined}>{body}</div>{load.kind === 'ok' && <Foot base={base} />}</main></div>
}

/** 换到这一页时光标落到状态上,读屏接着念,键盘从这里往下走。 */
function useLand(land: boolean | undefined): React.RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => { if (land) ref.current?.focus({ preventScroll: true }) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return ref
}

function StatePage({ title, hint, heading, intro, ok, land, children }: { title: string; hint?: string; heading?: string; intro?: string; ok?: boolean; land?: boolean; children?: React.ReactNode }): React.ReactElement {
  const at = useLand(land)
  return (
    <>
      {heading && <header><h1>{heading}</h1>{intro && <p className="shf-intro">{intro}</p>}</header>}
      <section className="shf-state" ref={at} tabIndex={-1} data-status="" data-ok={ok || undefined} role="status" style={heading ? { paddingTop: 0 } : undefined}>
        {ok ? <CircleCheck size={26} aria-hidden /> : <Lock size={22} aria-hidden />}
        <b>{title}</b>
        {hint && <p>{hint}</p>}
        {children}
      </section>
    </>
  )
}

/** 一道题:题目、说明、填写控件、报错。看自己的回答和填写是同一套。idBase:同一页会出现两遍的题编号要分开。 */
function Question({ q, answers, empty, idBase = 'q', wrong, bad, onChange, readOnly }: {
  q: FormQuestion; answers: Raw; empty?: boolean; idBase?: string; wrong?: string | false; bad?: Record<string, AnswerProblem>; onChange?: (id: string, v: CellValue | undefined) => void; readOnly?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const id = `${idBase}-${q.id}`, hint = [q.desc && `${id}-desc`, wrong && `${id}-bad`].filter(Boolean).join(' ')
  return (
    <div className="shf-q" data-q={q.id} data-bad={bad?.[q.id] ? '' : undefined}>
      <span className="shf-label" id={id}>{q.label}{q.required && <><i aria-hidden>*</i>{q.type === 'multiselect' && <span className="shf-sr"> {t('dbq.required')}</span>}</>}</span>
      {q.desc && <span className="shf-desc" id={`${id}-desc`}>{q.desc}</span>}
      {empty ? <div className="fq-input shf-none">{t('shareform.none')}</div>
        : <FormControl q={q} value={answers[q.id] ?? undefined} labelId={id} hintId={hint || undefined} bad={!!bad?.[q.id]} readOnly={readOnly} onChange={(v) => onChange?.(q.id, v)} fills={answers} onFill={onChange} badFills={bad} />}
      {wrong && <span className="shf-bad" id={`${id}-bad`}>{wrong}</span>}
    </div>
  )
}

function Header({ form, children }: { form: View['form']; children?: React.ReactNode }): React.ReactElement {
  return <header><h1>{form.title}</h1>{form.intro && <p className="shf-intro">{form.intro}</p>}{children}</header>
}

/** 他写了但没存上的。只列动过的题。 */
function Leftover({ items, onDrop }: { items: LeftItems; onDrop?: () => void }): React.ReactElement {
  const { t } = useI18n()
  return (
    <section className="shf-page shf-own" aria-label={t('shareform.left')} data-left="">
      <div className="shf-bar"><div><b>{t('shareform.left')}</b><span>{t('shareform.leftHint')}</span></div>{onDrop && <button type="button" className="shf-btn" data-soft="" data-small="" onClick={onDrop}>{t('shareform.leftDrop')}</button>}</div>
      <div className="shf-qs">{items.map(({ q, empty, answers }) => <Question key={q.id} q={q} empty={empty} answers={answers} idBase="left" readOnly />)}</div>
    </section>
  )
}

/** 服务端最多给这么多份。 */
const OWN_MAX = 20
interface OwnProps {
  draftKey: string; view: View; own: OwnResponse; notice: Notice | null; land?: boolean; onPick: (id: string) => void; onEdit: () => void; onAgain?: () => void
}
/** 自己交过的,只读。换一份看时选择器不重建,光标留在上面。 */
function Own(props: OwnProps): React.ReactElement {
  const { t } = useI18n()
  const { view, own, onPick, onAgain } = props, mine = view.mine!
  const labels = distinct(mine.map((m, i) => t(i ? 'shareform.ownPickAt' : 'shareform.ownPickLatest', { at: formatDateTime(m.submittedAt) })))
  return (
    <div className="shf-page">
      <Header form={view.form} />
      {mine.length > 1 && <label className="shf-pick"><span className="shf-note">{t(mine.length >= OWN_MAX ? 'shareform.ownPickMax' : 'shareform.ownPick', { n: mine.length })}</span>
        <select className="fq-input" value={own.id} onChange={(e) => onPick(e.target.value)}>{mine.map((m, i) => <option key={m.id} value={m.id}>{labels[i]}</option>)}</select></label>}
      <OwnOne key={own.id} {...props} />
      {onAgain && <div className="shf-foot"><button className="shf-btn" data-soft="" onClick={onAgain}>{t('shareform.again')}</button></div>}
    </div>
  )
}
function OwnOne({ draftKey, view, own, notice, land, onEdit }: OwnProps): React.ReactElement {
  const { t } = useI18n()
  const questions = (view.form as PublicForm).questions
  const [pending, setPending] = useState(() => pendingOf(draftKey, view.form as PublicForm, own))
  const has = Object.keys(pending.answers).length > 0, stop = notice?.why === 'locked' || notice?.why === 'closed', canEdit = own.editable && !stop
  // 存上了但没收到回执的,和服务端现在的一样:没有要接着改的
  useEffect(() => { if (pending.had && !has && !pending.left.length) drafts.drop(draftKey) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [dropped, setDropped] = useState(false)
  const until = formatDate(own.until), at = useLand(land)
  const texts = textItems(pending.left, t('shareform.leftOther'))
  // 还能接着改的,改到一半的内容在修改页里;这里只列放不回问卷的
  const left = dropped ? [] : canEdit ? texts : notice?.left ?? [...leftOf(questions, own.cells, pending.answers), ...texts]
  const drop = (): void => {
    if (canEdit && has) { if (drafts.mine(draftKey)) drafts.write(draftKey, { ...pending.had!, left: [], answers: pending.answers }) } else drafts.drop(draftKey)
    setPending({ ...pending, left: [], ...(canEdit ? {} : { answers: {} }) })
    setDropped(true)
  }
  const Icon = stop ? Lock : CircleCheck
  return (
    <>
      <section className="shf-bar" ref={at} tabIndex={-1} data-status="" data-ok={notice?.why === 'saved' || undefined}>
        <Icon size={18} aria-hidden />
        <div role="status">
          <b>{t(notice?.why === 'saved' ? 'shareform.saved' : notice?.why === 'locked' ? 'shareform.locked' : notice?.why === 'closed' ? 'shareform.editClosed' : 'shareform.own')}</b>
          <span>{stop ? t('shareform.ownLeft', { until }) : t('shareform.ownUntil', { at: formatDateTime(own.submittedAt), until })}</span>
          {has && canEdit && <span>{t('shareform.editPending')}</span>}
        </div>
        {canEdit && <button className="shf-btn" data-soft="" data-small="" onClick={onEdit}>{t(has ? 'shareform.editMore' : 'shareform.edit')}</button>}
      </section>
      {left.length > 0 && <Leftover items={left} onDrop={drop} />}
      {left.length > 0 && <div className="shf-bar"><b>{t('shareform.leftSaved')}</b></div>}
      <div className="shf-qs shf-own">{ownQuestions(questions, own.cells).map(({ q, empty }) => <Question key={q.id} q={q} empty={empty} answers={own.cells} readOnly />)}</div>
    </>
  )
}

/** 修改自己交过的一份。没有 = 填新的。 */
interface Edit {
  own: OwnResponse
  /** 别处改过:换上服务端现在的那份,表单留着。 */
  onFresh: (mine: OwnResponse) => void
  /** 问卷和回答都重新取一遍。 */
  onRefetch: () => void
  /** 不存,回去看。 */
  onBack: () => void
  /** 存上了。null = 回执没读出来。 */
  onSaved: (mine: OwnResponse | null) => void
  /** 题目改过了。 */
  onForm: (form: PublicForm, mine: OwnResponse | undefined) => void
  /** 改不了了。stopped = 整份问卷停收。 */
  onEnded: (why: 'locked' | 'closed' | 'expired' | 'gone', left: LeftItems, stopped: boolean) => void
}

type FillProps = {
  draftKey: string; base: string; view: View; who: ShareFormAccount | null; changed: boolean
  /** 发送前核一次账号。不是同一个就不发,页面已经换成现在这个账号的。 */
  sameAccount: () => Promise<boolean>
} & ({ edit: Edit } | {
  edit?: undefined; onDone: (d: { thanks: string; mine?: OwnResponse[] }) => void; onStale: (patch?: Partial<View>) => void
  /** 交过别的:回去看。 */
  onOwn?: () => void
})
function Fill(props: FillProps): React.ReactElement {
  const { draftKey: key, base, view, who, sameAccount, changed, edit } = props, onOwn = edit ? undefined : props.onOwn
  const { t } = useI18n()
  const form = view.form as PublicForm
  /** 改的时候拿来比的那一份:比出改了哪几题,交上去也按它的版本。 */
  const [origin, setOrigin] = useState(edit?.own)
  const cells: Raw = origin?.cells ?? {}
  const questions = edit ? editQuestions(form.questions, cells) : form.questions
  /** 套上草稿。别处把他改过的格子也改了 = 先问过再覆盖,这时草稿留着原来的版本,刷新以后还问。 */
  const open = (had: Draft | null, own: OwnResponse | undefined): { draft: Draft; clash: boolean } => {
    const qs = own ? editQuestions(form.questions, own.cells) : form.questions, start: Raw = own ? own.cells : defaultsOf(qs), names = labelsOf(qs)
    if (!had) return { draft: { key: own ? 'edit' : newKey(), answers: start, labels: {} }, clash: false }
    const { answers, left, clash } = settle(qs, start, had, own?.rev)
    const touched = Object.keys(answers).filter((id) => (had.labels ? Object.hasOwn(had.labels, id) : answers[id] !== start[id]))
    return { draft: { key: had.key, answers: { ...start, ...answers }, labels: Object.fromEntries(touched.map((id) => [id, names[id]])), left, ...(clash ? { rev: had.rev, was: had.was } : {}) }, clash }
  }
  /** 存着的样子。修改只存动过的格子:没动的下次照那时最新的来。 */
  const stored = (d: Draft): Draft => {
    if (!edit) return { ...d, hid: hiddenOf(questions, d.answers, Object.keys(d.labels ?? {})) }
    const answers = touchedOf(questions, cells, d.answers), ids = Object.keys(answers), names = labelsOf(questions)
    return {
      key: 'edit', answers, labels: Object.fromEntries(ids.map((id) => [id, names[id]])), hid: hiddenOf(questions, d.answers, ids), left: d.left,
      rev: d.rev ?? origin!.rev, was: Object.fromEntries(ids.map((id) => [id, (d.was && Object.hasOwn(d.was, id) ? d.was[id] : cells[id]) ?? null])),
    }
  }
  const [first] = useState(() => open(drafts.read(key), edit?.own))
  const [draft, setDraft] = useState(first.draft)
  const [stale, setStale] = useState(first.clash)
  const [asking, setAsking] = useState(false)
  const left = draft.left ?? []
  /** 写的内容交上去了或者不要了。放不回问卷的那几段还留着,等他点「不用留了」;别的标签页写的不动。 */
  const settled = (): void => { if (left.length && drafts.mine(key)) drafts.write(key, { key: edit ? 'edit' : newKey(), answers: {}, labels: {}, left }); else drafts.drop(key) }
  const save = (d: Draft): void => { const keep = stored(d); if (edit && !Object.keys(keep.answers).length && !keep.left?.length) drafts.drop(key); else drafts.write(key, keep) }
  const dropLeft = (): void => { const next = { ...draft, left: [] }; setDraft(next); if (drafts.mine(key)) save(next) }
  /** 换了账号,这一份已经不在屏幕上:回执只用来收草稿。 */
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [bad, setBad] = useState<Record<string, AnswerProblem>>({})
  const [error, setError] = useState<string | null>(changed ? t(edit ? 'shareform.editChanged' : 'shareform.changed') : null)
  const [busy, setBusy] = useState(false)
  const page = useRef<HTMLFormElement>(null)
  const set = (id: string, v: CellValue | undefined): void => {
    if (busy) return // 发出去的就是屏幕上这份,结果没回来之前不能改
    const next = { ...draft, answers: { ...draft.answers, [id]: v ?? null }, labels: { ...draft.labels, [id]: labelsOf(questions)[id] } }
    setDraft(next); setError(null); setAsking(false)
    save(next)
    if (bad[id]) setBad(({ [id]: _drop, ...rest }) => rest)
  }
  const show = (problems: Record<string, AnswerProblem>): void => {
    setBad(problems)
    const wrong = questions.filter((q) => idsOf(q).some((id) => problems[id])), first = wrong[0]
    if (!first) { setError(t('shareform.nothing')); return }
    const n = wrong.length
    setError(n === 1 ? t('shareform.fix1') : t('shareform.fix', { n }))
    const el = page.current?.querySelector<HTMLElement>(`[data-q="${CSS.escape(first.id)}"]`)
    el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    // 题目本身没问题,是后面的填空没写:光标落到那一格
    const box = problems[first.id] ? undefined : first.fill?.find((f) => problems[f.id])
    el?.querySelector<HTMLElement>(box ? `[data-fill="${CSS.escape(box.id)}"]` : 'input, textarea, select')?.focus({ preventScroll: true })
  }
  const cancel = (): void => { if (Object.keys(stored(draft).answers).length) setAsking(true); else discard() }
  const discard = (): void => { settled(); edit!.onBack() }
  const saveEdit = async (own: OwnResponse, { onFresh, onRefetch, onSaved, onForm, onEnded }: Edit): Promise<void> => {
    const changes = changesOf(questions, cells, draft.answers)
    if (!Object.keys(changes).length) { discard(); return }
    const problems = editProblems(form.questions, cells, draft.answers)
    if (Object.keys(problems).length) { show(problems); return }
    const sent = stored(draft)
    setBusy(true); setError(null); setAsking(false)
    try {
      if (!await sameAccount()) return
      const r = await send(who, `${base}/responses/${encodeURIComponent(own.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: own.rev, rev: form.rev, changes }) })
      // 回执读不出来也算存上了,重新取一遍
      if (r.ok) { const now = await r.json().then((x) => one(x?.mine, own.id), () => undefined); settled(); if (alive.current) onSaved(now ?? null); return }
      const err = await r.json().catch(() => ({})) as { code?: string; state?: string; problems?: Record<string, AnswerProblem>; mine?: unknown; form?: PublicForm }
      if (!alive.current) return
      const why = saveProblem(r.status, err.code), now = one(err.mine, own.id)
      flushSync(() => setBusy(false))
      if (why === 'invalid') {
        const live = new Set(answersOf(questions, draft.answers).asked)
        if (Object.keys(err.problems ?? {}).every((id) => live.has(id))) show(err.problems ?? {})
        else { setError(t('shareform.editChanged')); onRefetch() }
      } else if (why === 'changed') {
        setError(t('shareform.editChanged'))
        if (err.form?.questions) onForm(err.form, now); else onRefetch()
      } else if (why === 'stale' && now) {
        // 没动的题换成最新的:屏幕上看到的就是覆盖以后存下的
        setOrigin(now); setDraft({ ...open(sent, now).draft, rev: sent.rev, was: sent.was }); setBad({}); setStale(true); onFresh(now)
      } else if (why === 'login' || why === 'stale') onRefetch()
      else if (why === 'locked' || why === 'closed' || why === 'expired' || why === 'gone') onEnded(why, [...leftOf(questions, cells, sent.answers), ...textItems(left, t('shareform.leftOther'))], !!err.state && err.state !== 'open')
      else setError(t(why === 'busy' ? 'shareform.editBusy' : why === 'large' ? 'shareform.editLarge' : 'shareform.editOffline'))
    } catch { setError(t('shareform.editOffline')) } finally { setBusy(false) }
  }
  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    if (props.edit) { await saveEdit(origin!, props.edit); return }
    const { onDone, onStale } = props
    const { asked, answers } = answersOf(form.questions, draft.answers)
    const check = checkAnswers(form.questions, answers)
    if (!check.ok) { show(check.problems); return }
    if (!Object.keys(check.cells).length) { show({}); return }
    if (drafts.mine(key)) save(draft) // 只用缺省值、一题没动过的也要记下钥匙
    setBusy(true); setError(null)
    try {
      if (!await sameAccount()) return
      const r = await send(who, `${base}/responses`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: `${draft.key}-${fingerprint(JSON.stringify(answers))}`, rev: form.rev, asked, answers }),
      })
      // 收下了就算交上,回执读不出来也一样:说「没有发出去」会让人再交一遍
      if (r.ok) { settled(); if (alive.current) onDone(await r.json().then((x) => ({ thanks: String(x?.thanks ?? ''), ...(Array.isArray(x?.mine) ? { mine: x.mine as OwnResponse[] } : {}) }), () => ({ thanks: '' }))); return }
      const err = await r.json().catch(() => ({})) as { code?: string; problems?: Record<string, AnswerProblem> }
      if (!alive.current) return
      flushSync(() => setBusy(false)) // 先放开输入框,下面才能把光标落进去
      if (err.code === 'INVALID') {
        // 说有错的那题这里没有、或者收着看不到:两边的题目对不上,重新取一遍
        const live = shownIds(form.questions, draft.answers), seen = new Set(form.questions.flatMap((q) => (live.has(q.id) ? [q.id, ...openFills(q, draft.answers[q.id]).map((f) => f.id)] : [])))
        if (Object.keys(err.problems ?? {}).every((id) => seen.has(id))) show(err.problems ?? {})
        else { setError(t('shareform.changed')); onStale() }
      }
      else if (err.code === 'CLOSED') onStale({ state: 'closed' })
      else if (err.code === 'ALREADY') onStale({ answered: true })
      else if (err.code === 'LOGIN_REQUIRED' || r.status === 401 || r.status === 404) onStale()
      else setError(t(r.status === 429 ? 'shareform.e.busy' : r.status === 413 ? 'shareform.e.large' : 'shareform.e.offline'))
    } catch { setError(t('shareform.e.offline')) } finally { setBusy(false) }
  }
  const problemText = (q: FormQuestion, p: AnswerProblem): string => t(`shareform.p.${p === 'type' && (q.type === 'number' || q.type === 'url') ? q.type : p}`)
  const shown = shownIds(questions, draft.answers)
  return (
    <form className="shf-page" ref={page} onSubmit={(e) => void submit(e)} noValidate
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault() }}>
      <Header form={form}>
        {(view.closesAt || (view.me !== undefined && !edit) || onOwn) && <p className="shf-meta">
          {view.closesAt && <span>{t('shareform.closesAt', { at: formatDateTime(view.closesAt) })}</span>}
          {view.me !== undefined && !edit && <span>{t('shareform.as', { name: view.me })}</span>}
          {onOwn && <button type="button" className="shf-link" disabled={busy} onClick={onOwn}>{t('shareform.ownShow')}</button>}
        </p>}
      </Header>
      {edit && <section className="shf-bar" data-status=""><PenLine size={18} aria-hidden /><div><b>{t('shareform.editing')}</b><span>{t('shareform.ownPickAt', { at: formatDateTime(edit.own.submittedAt) })}</span></div></section>}
      {left.length > 0 && <Leftover items={textItems(left, t('shareform.leftOther'))} onDrop={busy ? undefined : dropLeft} />}
      {!questions.length && <p className="shf-note">{t('shareform.empty')}</p>}
      <fieldset className="shf-qs" disabled={busy}>{questions.map((q) => {
        const short = openFills(q, draft.answers[q.id]).find((f) => bad[f.id])
        const wrong = bad[q.id] ? problemText(q, bad[q.id]) : short && t(bad[short.id] === 'required' ? 'dbq.fillMissing' : `shareform.p.${bad[short.id]}`)
        const body = <Question q={q} answers={draft.answers} wrong={wrong} bad={bad} onChange={set} />
        return q.when ? <AnimatedCollapse key={q.id} open={shown.has(q.id)}>{body}</AnimatedCollapse> : <Fragment key={q.id}>{body}</Fragment>
      })}</fieldset>
      {(questions.length > 0 || edit) && <div className="shf-foot">
        {edit && !questions.length ? <button className="shf-btn" type="button" data-soft="" onClick={cancel}>{t('shareform.cancel')}</button>
          : !edit ? <button className="shf-btn" type="submit" disabled={busy}>{busy ? t('shareform.submitting') : form.submitText || t('shareform.submit')}</button>
          : stale ? (
            <div className="shf-ask" role="alert"><b>{t('shareform.stale')}</b><p>{t('shareform.staleHint')}</p>
              <div className="shf-row">
                <button className="shf-btn" type="submit" disabled={busy}>{t(busy ? 'shareform.saving' : 'shareform.staleKeep')}</button>
                <button className="shf-btn" type="button" data-soft="" disabled={busy} onClick={edit.onBack}>{t('shareform.staleShow')}</button>
              </div></div>
          ) : asking ? (
            <div className="shf-ask" role="alert"><b>{t('shareform.cancelAsk')}</b>
              <div className="shf-row">
                <button className="shf-btn" type="button" data-soft="" autoFocus onClick={() => setAsking(false)}>{t('shareform.cancelNo')}</button>
                <button className="shf-btn" type="button" data-soft="" onClick={discard}>{t('shareform.cancelYes')}</button>
              </div></div>
          ) : (
            <div className="shf-row">
              <button className="shf-btn" type="submit" disabled={busy}>{t(busy ? 'shareform.saving' : 'shareform.save')}</button>
              <button className="shf-btn" type="button" data-soft="" disabled={busy} onClick={cancel}>{t('shareform.cancel')}</button>
            </div>
          )}
        {error && <span className="shf-bad" role="alert">{error}</span>}
      </div>}
    </form>
  )
}

const REASONS = ['scam', 'sensitive', 'spam', 'other'] as const
function Foot({ base }: { base: string }): React.ReactElement {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>()
  const [detail, setDetail] = useState('')
  const [sent, setSent] = useState<'busy' | 'ok' | 'failed' | null>(null)
  if (sent === 'ok') return <p className="shf-note" role="status">{t('shareform.reported')}</p>
  if (!open) return <p className="shf-note">{t('shareform.privacy')} <button className="shf-link" onClick={() => setOpen(true)}>{t('shareform.report')}</button></p>
  const labels = REASONS.map((r) => t(`shareform.r.${r}`))
  const send = (): void => {
    setSent('busy')
    fetch(`${base}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: REASONS[labels.indexOf(reason!)], detail }) })
      .then((r) => setSent(r.ok ? 'ok' : 'failed'), () => setSent('failed'))
  }
  return (
    <section className="shf-report">
      <b id="report-title">{t('shareform.reportTitle')}</b>
      <FormControl q={{ id: 'reason', label: '', type: 'select', options: labels, layout: 'tiles' }} value={reason} labelId="report-title" onChange={(v) => setReason(v as string | undefined)} />
      <textarea className="fq-input" rows={2} maxLength={1000} value={detail} placeholder={t('shareform.reportDetail')} aria-label={t('shareform.reportDetail')} onChange={(e) => setDetail(e.target.value)} />
      <div className="shf-row">
        <button className="shf-btn" data-soft="" disabled={!reason || sent === 'busy'} onClick={send}>{t('shareform.reportSend')}</button>
        <button className="shf-btn" data-soft="" onClick={() => { setOpen(false); setSent(null) }}>{t('shareform.reportCancel')}</button>
      </div>
      {sent === 'failed' && <span className="shf-bad" role="alert">{t('shareform.reportFailed')}</span>}
    </section>
  )
}

const send = (who: ShareFormAccount | null, url: string, init: RequestInit = {}): Promise<Response> =>
  who ? who.request(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${who.getToken()}` } }) : fetch(url, init)

/** 不要求登录的问卷用不上回跳带来的凭据:从地址栏去掉,别跟着链接转发出去。 */
function dropToken(): void {
  const u = new URL(location.href)
  if (!u.searchParams.has('token')) return
  u.searchParams.delete('token')
  history.replaceState(null, '', u.toString())
}

async function getView(base: string, who: ShareFormAccount | null = null): Promise<View> {
  const r = await send(who, `${base}/view`)
  if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status })
  return await r.json() as View
}

export function mountShareFormPage(props: { token: string; base: string; account: AccountSource }): void {
  const style = document.createElement('style')
  style.textContent = PAGE_CSS
  document.head.appendChild(style)
  const el = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))
  createRoot(el).render(<LocaleProvider><App {...props} /></LocaleProvider>)
}
