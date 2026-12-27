/**
 * 问卷的公开填写页(/share/<token>,meta.kind = 'form')。不加载应用,免登录;问卷要求登录时才读登录状态、才带身份。
 *
 * 没提交的内容存在这台浏览器里,关掉再打开还在。提交钥匙 = 草稿的 key + 答案的指纹:提交后断网、再点一次,服务端认得出是同一份;
 * 改过内容再交就是另一把钥匙,不会被当成重复的丢掉。
 */
import React, { Fragment, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { CircleCheck, Lock } from 'lucide-react'
import '@/styles/base.css'
import '@/theme/skins.css'
import { formatDateTime } from '@/format/time'
import { LocaleProvider, registerMessages, useI18n } from '@/i18n'
import { AnimatedCollapse } from '@lcl/components/Collapse'
import { answersOf, FormControl, openFills } from '@amadeus/blocks/database/FormControl'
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
  state: 'open' | 'closed'; login: boolean; once: boolean; closesAt?: string; me?: string; answered?: boolean
  form: Pick<PublicForm, 'title' | 'intro'> & Partial<PublicForm>
}
/** 答案里的 null = 主动清空过,缺省值不再填回来。收起来的题、没选中的选项,写过的字也留着,提交时才挑。 */
interface Draft { key: string; answers: Record<string, CellValue> }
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
@media (max-width: 640px) {
  .shf { padding: 28px 18px 32px; --fq-pad: 12px; --fq-text: 16px; }
  .shf h1 { font-size: 23px; }
  .shf .fq-tiles { grid-template-columns: 1fr; gap: 8px; }
  .shf-foot > .shf-btn { width: 100%; }
}
`

const draftKey = (token: string): string => `forsion.form.draft:${token}`
const newKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''))
/** 浏览器不让存时留在页面里:题目改了重新取一遍,填的内容不丢。 */
let unsaved: Draft | null = null
function readDraft(token: string): Draft | null {
  if (unsaved) return unsaved
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(token)) ?? 'null') as Draft | null
    return d && typeof d.key === 'string' && d.answers && typeof d.answers === 'object' ? d : null
  } catch { return null }
}
const writeDraft = (token: string, d: Draft | null): void => {
  unsaved = null
  try { if (d) localStorage.setItem(draftKey(token), JSON.stringify(d)); else localStorage.removeItem(draftKey(token)) } catch { unsaved = d }
}
/** 交上去以后清草稿。另一个标签页可能已经在写下一份了:存着的不是刚交的这份就留着。 */
const dropDraft = (token: string, sent: Draft): void => { if (JSON.stringify(readDraft(token)) === JSON.stringify(sent)) writeDraft(token, null) }
/** 这道题自己的编号,加上它后面要填空的那几格。 */
const idsOf = (q: FormQuestion): string[] => [q.id, ...(q.fill ?? []).map((f) => f.id)]
const defaultsOf = (qs: FormQuestion[]): Record<string, CellValue> => Object.fromEntries(qs.flatMap((q) => (q.value === undefined ? [] : [[q.id, q.value]])))

/** 草稿里的值还适不适合这道题:题目换过类型或选项时,旧值显示不出来,却会卡住提交。 */
function fitting(q: FormQuestion, v: CellValue | undefined): CellValue | undefined {
  if (v === undefined || v === null) return v
  switch (q.type) {
    case 'checkbox': return typeof v === 'boolean' ? v : undefined
    case 'number': return typeof v === 'number' || typeof v === 'string' ? v : undefined
    case 'select': return typeof v === 'string' && q.options?.includes(v) ? v : undefined
    case 'multiselect': return Array.isArray(v) ? (v as string[]).filter((x) => q.options?.includes(x)) : undefined
    default: return typeof v === 'string' ? v : undefined
  }
}

type AccountSource = () => Promise<ShareFormAccount | null>

function App({ token, base, account }: { token: string; base: string; account: AccountSource }): React.ReactElement {
  const { t } = useI18n()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [done, setDone] = useState<{ thanks: string } | null>(null)
  const [changed, setChanged] = useState(false)
  const who = useRef<ShareFormAccount | null>(null)
  const fetchView = async (): Promise<void> => {
    try {
      let view = await getView(base)
      if (view.login) {
        who.current ??= await account()
        // 登录过期:停在「登录后才能填写」,不算没加载出来
        if (who.current?.getToken()) view = await getView(base, who.current).catch((e) => { if (e.status === 401) return view; throw e })
      } else dropToken()
      setLoad({ kind: 'ok', view })
    } catch (e) { setLoad({ kind: (e as { status?: number }).status === 404 ? 'gone' : 'failed' }) }
  }
  useEffect(() => { void fetchView() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const title = load.kind === 'ok' ? load.view.form.title : ''
  useEffect(() => { if (title) document.title = `${title} · Forsion` }, [title])

  let body: React.ReactElement
  if (load.kind === 'loading') body = <p className="shf-note">{t('shareform.loading')}</p>
  else if (load.kind === 'gone') body = <StatePage title={t('shareform.gone')} />
  else if (load.kind === 'failed') body = <StatePage title={t('shareform.loadFailed')}><button className="shf-btn" data-soft="" onClick={() => { setLoad({ kind: 'loading' }); void fetchView() }}>{t('shareform.retry')}</button></StatePage>
  else {
    const { view } = load
    if (done) {
      body = (
        <StatePage ok heading={view.form.title} title={done.thanks || t('shareform.done')}>
          {!(view.login && view.once) && <button className="shf-btn" data-soft="" onClick={() => { setDone(null); setLoad({ kind: 'loading' }); void fetchView() }}>{t('shareform.again')}</button>}
        </StatePage>
      )
    } else if (view.state === 'closed') body = <StatePage heading={view.form.title} title={t('shareform.closed')} hint={t('shareform.closedHint')} />
    else if (view.login && view.me === undefined) {
      body = <StatePage heading={view.form.title} intro={view.form.intro} title={t('shareform.login')} hint={t(who.current ? 'shareform.loginHint' : 'shareform.noSignIn')}>{who.current && <button className="shf-btn" onClick={() => who.current?.signIn()}>{t('shareform.signIn')}</button>}</StatePage>
    } else if (view.answered) body = <StatePage ok heading={view.form.title} title={t('shareform.answered')} hint={t('shareform.answeredHint')} />
    else {
      body = <Fill key={view.form.rev} token={token} base={base} view={view} who={view.login ? who.current : null} changed={changed} onDone={(d) => { setChanged(false); setDone(d) }}
        onStale={(patch) => { if (patch) setLoad({ kind: 'ok', view: { ...view, ...patch } }); else { setChanged(true); void fetchView() } }} />
    }
  }
  return <div className="shf"><main className="shf-page">{body}{load.kind === 'ok' && <Foot base={base} />}</main></div>
}

function StatePage({ title, hint, heading, intro, ok, children }: { title: string; hint?: string; heading?: string; intro?: string; ok?: boolean; children?: React.ReactNode }): React.ReactElement {
  return (
    <>
      {heading && <header><h1>{heading}</h1>{intro && <p className="shf-intro">{intro}</p>}</header>}
      <section className="shf-state" data-ok={ok || undefined} role="status" style={heading ? { paddingTop: 0 } : undefined}>
        {ok ? <CircleCheck size={26} aria-hidden /> : <Lock size={22} aria-hidden />}
        <b>{title}</b>
        {hint && <p>{hint}</p>}
        {children}
      </section>
    </>
  )
}

function Fill({ token, base, view, who, changed, onDone, onStale }: {
  token: string; base: string; view: View; who: ShareFormAccount | null; changed: boolean; onDone: (d: { thanks: string }) => void; onStale: (patch?: Partial<View>) => void
}): React.ReactElement {
  const { t } = useI18n()
  const form = view.form as PublicForm
  const [draft, setDraft] = useState<Draft>(() => {
    const had = readDraft(token)
    // 题目换过:草稿里还在、还对得上的题接着用
    const all = form.questions.flatMap((q) => [q, ...(q.fill ?? []).map((f): FormQuestion => ({ id: f.id, label: '', type: 'text' }))])
    const kept = Object.fromEntries(all.flatMap((q) => { const v = fitting(q, had?.answers[q.id]); return v === undefined ? [] : [[q.id, v]] }))
    return { key: had?.key ?? newKey(), answers: { ...defaultsOf(form.questions), ...kept } }
  })
  const [bad, setBad] = useState<Record<string, AnswerProblem>>({})
  const [error, setError] = useState<string | null>(changed ? t('shareform.changed') : null)
  const [busy, setBusy] = useState(false)
  const page = useRef<HTMLFormElement>(null)
  const set = (id: string, v: CellValue | undefined): void => {
    if (busy) return // 发出去的就是屏幕上这份,结果没回来之前不能改
    const next = { ...draft, answers: { ...draft.answers, [id]: v ?? null } }
    setDraft(next); writeDraft(token, next); setError(null)
    if (bad[id]) setBad(({ [id]: _drop, ...rest }) => rest)
  }
  const show = (problems: Record<string, AnswerProblem>): void => {
    setBad(problems)
    const wrong = form.questions.filter((q) => idsOf(q).some((id) => problems[id])), first = wrong[0]
    if (!first) { setError(t('shareform.nothing')); return }
    const n = wrong.length
    setError(n === 1 ? t('shareform.fix1') : t('shareform.fix', { n }))
    const el = page.current?.querySelector<HTMLElement>(`[data-q="${CSS.escape(first.id)}"]`)
    el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    // 题目本身没问题,是后面的填空没写:光标落到那一格
    const box = problems[first.id] ? undefined : first.fill?.find((f) => problems[f.id])
    el?.querySelector<HTMLElement>(box ? `[data-fill="${CSS.escape(box.id)}"]` : 'input, textarea, select')?.focus({ preventScroll: true })
  }
  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    const { asked, answers } = answersOf(form.questions, draft.answers)
    const check = checkAnswers(form.questions, answers)
    if (!check.ok) { show(check.problems); return }
    if (!Object.keys(check.cells).length) { show({}); return }
    writeDraft(token, draft) // 只用缺省值、一题没动过的也要记下钥匙
    setBusy(true); setError(null)
    try {
      const r = await send(who, `${base}/responses`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: `${draft.key}-${fingerprint(JSON.stringify(answers))}`, rev: form.rev, asked, answers }),
      })
      // 收下了就算交上,回执读不出来也一样:说「没有发出去」会让人再交一遍
      if (r.ok) { dropDraft(token, draft); onDone(await r.json().then((x) => ({ thanks: String(x?.thanks ?? '') }), () => ({ thanks: '' }))); return }
      const err = await r.json().catch(() => ({})) as { code?: string; problems?: Record<string, AnswerProblem> }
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
  const shown = shownIds(form.questions, draft.answers)
  return (
    <form className="shf-page" ref={page} onSubmit={(e) => void submit(e)} noValidate
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault() }}>
      <header>
        <h1>{form.title}</h1>
        {form.intro && <p className="shf-intro">{form.intro}</p>}
        {(view.closesAt || view.me !== undefined) && <p className="shf-meta">
          {view.closesAt && <span>{t('shareform.closesAt', { at: formatDateTime(view.closesAt) })}</span>}
          {view.me !== undefined && <span>{t('shareform.as', { name: view.me })}</span>}
        </p>}
      </header>
      {!form.questions.length && <p className="shf-note">{t('shareform.empty')}</p>}
      <fieldset className="shf-qs" disabled={busy}>{form.questions.map((q) => {
        const short = openFills(q, draft.answers[q.id]).find((f) => bad[f.id])
        const wrong = bad[q.id] ? problemText(q, bad[q.id]) : short && t(bad[short.id] === 'required' ? 'dbq.fillMissing' : `shareform.p.${bad[short.id]}`)
        const id = `q-${q.id}`, hint = [q.desc && `${id}-desc`, wrong && `${id}-bad`].filter(Boolean).join(' ')
        const body = (
          <div className="shf-q" data-q={q.id} data-bad={bad[q.id] ? '' : undefined}>
            <span className="shf-label" id={id}>{q.label}{q.required && <i aria-hidden>*</i>}</span>
            {q.desc && <span className="shf-desc" id={`${id}-desc`}>{q.desc}</span>}
            <FormControl q={q} value={draft.answers[q.id] ?? undefined} labelId={id} hintId={hint || undefined} bad={!!bad[q.id]} onChange={(v) => set(q.id, v)}
              fills={draft.answers} onFill={set} badFills={bad} />
            {wrong && <span className="shf-bad" id={`${id}-bad`}>{wrong}</span>}
          </div>
        )
        return q.when ? <AnimatedCollapse key={q.id} open={shown.has(q.id)}>{body}</AnimatedCollapse> : <Fragment key={q.id}>{body}</Fragment>
      })}</fieldset>
      {form.questions.length > 0 && <div className="shf-foot">
        <button className="shf-btn" type="submit" disabled={busy}>{busy ? t('shareform.submitting') : form.submitText || t('shareform.submit')}</button>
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
