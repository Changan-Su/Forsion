/**
 * 「加入或新建公司…」(头像面板):填邀请码加入,或新建一个。登录的人都有。
 * 商业版自己的加入 / 新建对话框在插件里;个人这边不装商业版的人没有别的入口,所以宿主也有一份,接口是同一套(/org)。
 * 加入成功后,主进程会给这个组织建好它自己的 Unit(electron/orgUnits.ts);这里等它出现在名册里,再给「切过去」。
 */
import React, { useEffect, useId, useState } from 'react'
import { Building2, KeyRound } from 'lucide-react'
import { DialogOverlay } from '@amadeus/components/DialogOverlay'
import { cloudApiBaseOf } from '../services/engine/cloudBase'
import { registerMessages, translate, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { switchToUnit, useLocalUnits } from './localUnits'

registerMessages({
  'org.join.row': { zh: '加入或新建公司…', en: 'Join or create an organization…' },
  'org.join.title': { zh: '加入或新建公司', en: 'Join or create an organization' },
  'org.join.modeJoin': { zh: '加入公司', en: 'Join' },
  'org.join.modeJoinSub': { zh: '用管理员给的邀请码', en: 'With an invite code from an admin' },
  'org.join.modeCreate': { zh: '新建公司', en: 'Create' },
  'org.join.modeCreateSub': { zh: '自己当所有者，再邀请同事', en: 'You own it and invite colleagues' },
  'org.join.code': { zh: '邀请码', en: 'Invite code' },
  'org.join.codePlaceholder': { zh: '向管理员要一个邀请码', en: 'Ask an admin for a code' },
  'org.join.join': { zh: '加入', en: 'Join' },
  'org.join.name': { zh: '公司名', en: 'Organization name' },
  'org.join.namePlaceholder': { zh: '比如：星河工作室', en: 'e.g. Galaxy Studio' },
  'org.join.plan': { zh: '套餐', en: 'Plan' },
  'org.join.planLine': { zh: '每人每月 {price} · 至少 {min} 人', en: '{price} per person per month · at least {min} people' },
  'org.join.trial': { zh: '可以先试用 {days} 天，到期前再决定要不要付费。', en: 'Try it for {days} days and decide before it ends.' },
  'org.join.pay': { zh: '选一档，创建后到付款页开通。', en: 'Pick a plan and continue to the payment page.' },
  'org.join.closed': { zh: '现在还不能自己新建公司。有邀请码的话可以直接加入。', en: 'Creating an organization is not open yet. If you have an invite code, you can join now.' },
  'org.join.create': { zh: '新建', en: 'Create' },
  'org.join.toPay': { zh: '去付款页', en: 'Continue to payment' },
  'org.join.paying': { zh: '付款页已在浏览器里打开。付完款回到这里，公司会自己出现在头像面板里。', en: 'The payment page is open in your browser. When you come back after paying, the organization appears in the account panel.' },
  'org.join.preparing': { zh: '已加入「{name}」，正在准备…', en: 'Joined "{name}". Getting it ready…' },
  'org.join.ready': { zh: '「{name}」准备好了。它有自己的 Agent、笔记和设置，和个人分开放。', en: '"{name}" is ready. It keeps its own agents, notes and settings, separate from Personal.' },
  'org.join.slow': { zh: '还没准备好。准备好以后会出现在头像面板里。', en: "It isn't ready yet. It will appear in the account panel when it is." },
  'org.join.go': { zh: '切过去', en: 'Switch to it' },
  'org.join.later': { zh: '先不切', en: 'Not now' },
  'org.join.loading': { zh: '正在读取…', en: 'Loading…' },
  'org.join.loadFailed': { zh: '没能读到套餐，请稍后再试。', en: "Couldn't load the plans. Try again later." },
  'org.join.err.invalid': { zh: '邀请码无效或已过期。', en: 'This invite code is invalid or has expired.' },
  'org.join.err.full': { zh: '席位满了，请管理员加席位。', en: 'All seats are taken. Ask an admin to add more.' },
  'org.join.err.inactive': { zh: '这个公司现在不能加入新成员。', en: "This organization can't add members right now." },
  'org.join.err.trialUsed': { zh: '这个账号已经试用过一次了。', en: 'This account has already used its trial.' },
  'org.join.err.failed': { zh: '没做成，请再试一次。', en: 'That did not work. Try again.' },
})

/** 邀请码的样子;不对就不发请求(server 只回一句通用的 400)。 */
const CODE_RE = /^[A-Z0-9]{8,24}$/
interface Plan { tier: string; name: { zh?: string; en?: string }; currency?: string; seatPriceMonthly: number; minSeats: number; trialDays: number }
interface OrgState { launched: boolean; canTrial: boolean; plans: Plan[]; orgs: Array<{ id: string }> }
const isPlan = (p: unknown): p is Plan => {
  const x = p as Partial<Plan> | null
  return !!x && typeof x.tier === 'string' && !!x.name && typeof x.seatPriceMonthly === 'number' && typeof x.minSeats === 'number'
}

type Reply = { ok: true; json: Record<string, unknown> } | { ok: false; error: string }
async function call(path: string, method = 'GET', body?: unknown): Promise<Reply> {
  const r = await window.tangu?.cloudFetch?.({ path, method, ...(body ? { body } : {}) }).catch(() => null)
  if (r && r.status >= 200 && r.status < 300 && r.json && typeof r.json === 'object') return { ok: true, json: r.json as Record<string, unknown> }
  return { ok: false, error: typeof r?.json?.error === 'string' ? r.json.error : '' }
}
const ERRORS: Record<string, string> = {
  invite_invalid: 'org.join.err.invalid', invalid: 'org.join.err.invalid', seats_full: 'org.join.err.full', org_inactive: 'org.join.err.inactive',
  trial_used: 'org.join.err.trialUsed', not_launched: 'org.join.closed',
}
const orgOf = (json: Record<string, unknown>): { id: string; name: string } | null => {
  const o = json.org as { id?: unknown; name?: unknown } | undefined
  return typeof o?.id === 'string' ? { id: o.id, name: typeof o.name === 'string' ? o.name : '' } : null
}
/** 付款页只认链接里的一次性交接码,不带令牌;金额由付款页自己向服务端报价。 */
async function openPay(tier: string, name: string): Promise<boolean> {
  const base = cloudApiBaseOf(useApp.getState().desktopConfig).replace(/\/api$/, '')
  if (!base) return false
  const r = await call('/auth/handoff', 'POST')
  const code = r.ok ? r.json.code : null
  if (typeof code !== 'string') return false
  try { await window.tangu!.openExternal!(`${base}/pay?${new URLSearchParams({ business: 'create', tier, name, code })}`); return true } catch { return false }
}

const READY_MS = 25_000

export function OrgJoinDialog({ onClose, toast }: { onClose: () => void; toast: (text: string, error?: boolean) => void }): React.ReactElement {
  const { t, locale } = useI18n()
  const titleId = useId()
  const fieldId = useId()
  const [mode, setMode] = useState<'join' | 'create'>('join')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [tier, setTier] = useState('')
  const [state, setState] = useState<OrgState | 'loading' | 'failed'>('loading')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  /** 加入 / 新建成了:等它的 Unit。 */
  const [joined, setJoined] = useState<{ id: string; name: string } | null>(null)
  const [paying, setPaying] = useState(false)
  const [slow, setSlow] = useState(false)
  const unit = useLocalUnits((s) => (joined ? s.snapshot?.units.find((u) => u.org?.id === joined.id && (u.state === 'running' || u.state === 'stopped')) : undefined))

  useEffect(() => {
    let live = true
    void call('/org/me').then((r) => {
      if (!live) return
      if (!r.ok || !Array.isArray(r.json.orgs)) { setState('failed'); return }
      const plans = Array.isArray(r.json.plans) ? r.json.plans.filter(isPlan) : []
      setState({ launched: r.json.launched === true, canTrial: r.json.canTrial === true, plans, orgs: r.json.orgs as Array<{ id: string }> })
      setTier(plans[0]?.tier ?? '')
    })
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (!joined || unit) return
    const timer = setTimeout(() => setSlow(true), READY_MS)
    return () => clearTimeout(timer)
  }, [joined, unit])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const known = typeof state === 'object' ? state : null
  const plan = known?.plans.find((p) => p.tier === tier)
  const open = !!known?.launched && known.plans.length > 0
  const trial = !!known?.canTrial && !!plan?.trialDays
  const fail = (e: string): void => setErr(t(ERRORS[e] ?? 'org.join.err.failed'))

  const join = async (): Promise<void> => {
    const value = code.trim().toUpperCase()
    if (busy || !value) return
    if (!CODE_RE.test(value)) { fail('invalid'); return }
    setBusy(true)
    const r = await call('/org/join', 'POST', { code: value })
    setBusy(false)
    if (r.ok) { const org = orgOf(r.json); if (org) setJoined(org); else onClose(); return }
    // 已经在里面(也可能是上一次成了、回包丢了):它本来就在面板里
    if (r.error === 'already_member') { onClose(); toast(translate('org.join.slow')); return }
    fail(r.error)
  }
  const create = async (): Promise<void> => {
    const value = name.trim()
    if (busy || !value || !open) return
    setBusy(true)
    if (!trial) {
      const ok = await openPay(tier, value)
      setBusy(false)
      if (ok) setPaying(true); else fail('')
      return
    }
    const timeZone = ((): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '' } catch { return '' } })()
    const r = await call('/org', 'POST', { name: value, tier, ...(timeZone ? { timeZone } : {}) })
    setBusy(false)
    const org = r.ok ? orgOf(r.json) : null
    if (org) setJoined(org); else fail(r.ok ? '' : r.error)
  }
  const go = async (): Promise<void> => {
    if (!unit) return
    onClose()
    const error = await switchToUnit(unit.id)
    if (error) toast(translate('unit.local.openFailed', { name: unit.name, error }), true)
  }
  const price = (p: Plan): string => {
    try { return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { style: 'currency', currency: p.currency ?? 'CNY', maximumFractionDigits: 2 }).format(p.seatPriceMonthly) } catch { return String(p.seatPriceMonthly) }
  }
  const pick = (m: 'join' | 'create'): void => { setMode(m); setErr('') }

  const shell = (children: React.ReactNode): React.ReactElement => (
    <DialogOverlay onMouseDown={onClose}>
      <div className="dialog lu-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} data-org-dialog={joined ? 'joined' : paying ? 'paying' : mode} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-title" id={titleId}>{t('org.join.title')}</div>
        {children}
      </div>
    </DialogOverlay>
  )
  if (joined) {
    return shell(<>
      <div className="dialog-msg" role="status">{unit ? t('org.join.ready', { name: joined.name }) : slow ? t('org.join.slow') : t('org.join.preparing', { name: joined.name })}</div>
      <div className="dialog-actions">
        <button type="button" className="dialog-btn" onClick={onClose}>{t(unit ? 'org.join.later' : 'common.close')}</button>
        {unit && <button type="button" className="dialog-btn" data-primary data-org="go" autoFocus onClick={() => void go()}>{t('org.join.go')}</button>}
      </div>
    </>)
  }
  if (paying) {
    return shell(<>
      <div className="dialog-msg" role="status">{t('org.join.paying')}</div>
      <div className="dialog-actions"><button type="button" className="dialog-btn" data-primary autoFocus onClick={onClose}>{t('common.close')}</button></div>
    </>)
  }
  const field = (o: { id: string; label: string; value: string; max: number; placeholder: string; set: (v: string) => void; enter: () => void }): React.ReactElement => (
    <div className="lu-field">
      <label className="lu-label" htmlFor={fieldId}>{o.label}</label>
      <input
        key={o.id} id={fieldId} className="dialog-input" data-org={o.id} autoFocus autoComplete="off" value={o.value} maxLength={o.max} placeholder={o.placeholder}
        aria-invalid={err ? true : undefined} aria-describedby={err ? `${fieldId}-err` : undefined}
        onChange={(e) => { o.set(e.target.value); setErr('') }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); o.enter() } }}
      />
      {err && <div className="lu-err" id={`${fieldId}-err`} role="alert">{err}</div>}
    </div>
  )
  return shell(<>
    <div className="lu-modes" role="radiogroup" aria-label={t('org.join.title')}>
      <button type="button" role="radio" className="lu-mode" data-org-mode="join" aria-checked={mode === 'join'} onClick={() => pick('join')}>
        <KeyRound size={15} />
        <span className="lu-mode-text"><span className="lu-mode-title">{t('org.join.modeJoin')}</span><span className="lu-mode-sub">{t('org.join.modeJoinSub')}</span></span>
      </button>
      <button type="button" role="radio" className="lu-mode" data-org-mode="create" aria-checked={mode === 'create'} onClick={() => pick('create')}>
        <Building2 size={15} />
        <span className="lu-mode-text"><span className="lu-mode-title">{t('org.join.modeCreate')}</span><span className="lu-mode-sub">{t('org.join.modeCreateSub')}</span></span>
      </button>
    </div>
    {mode === 'join' && field({ id: 'code', label: t('org.join.code'), value: code, max: 24, placeholder: t('org.join.codePlaceholder'), set: setCode, enter: () => void join() })}
    {mode === 'create' && !open && <div className="dialog-msg lu-hint" role="status">{t(state === 'loading' ? 'org.join.loading' : state === 'failed' ? 'org.join.loadFailed' : 'org.join.closed')}</div>}
    {mode === 'create' && open && <>
      {field({ id: 'name', label: t('org.join.name'), value: name, max: 60, placeholder: t('org.join.namePlaceholder'), set: setName, enter: () => void create() })}
      <div className="lu-field">
        <span className="lu-label">{t('org.join.plan')}</span>
        <div className="lu-modes" role="radiogroup" aria-label={t('org.join.plan')}>
          {known!.plans.map((p) => (
            <button key={p.tier} type="button" role="radio" className="lu-mode" data-org-tier={p.tier} aria-checked={p.tier === tier} onClick={() => setTier(p.tier)}>
              <span className="lu-mode-text">
                <span className="lu-mode-title">{(locale === 'zh' ? p.name.zh : p.name.en) || p.tier}</span>
                <span className="lu-mode-sub">{t('org.join.planLine', { price: price(p), min: String(p.minSeats) })}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="dialog-msg lu-hint">{trial ? t('org.join.trial', { days: String(plan!.trialDays) }) : t('org.join.pay')}</div>
    </>}
    <div className="dialog-actions">
      <button type="button" className="dialog-btn" onClick={onClose}>{t('amdlg.cancel')}</button>
      {mode === 'join'
        ? <button type="button" className="dialog-btn" data-primary data-org="join" disabled={busy || !code.trim()} onClick={() => void join()}>{t('org.join.join')}</button>
        : open && <button type="button" className="dialog-btn" data-primary data-org="create" disabled={busy || !name.trim()} onClick={() => void create()}>{t(trial ? 'org.join.create' : 'org.join.toPay')}</button>}
    </div>
  </>)
}
