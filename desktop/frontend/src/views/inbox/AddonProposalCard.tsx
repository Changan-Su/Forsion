/**
 * 收件箱的「拓展提议」卡(插件拓展第 3 期 C5,2026-12-11):服务端发来的提议信(thread kind = addon-proposal,
 * services/addonProposals.ts)在正文下面挂一张卡 —— 谁提的、给哪个插件、拓展名、挂在哪几处、提议人的话,醒目地标「未经平台审核」。
 *
 *   · 作者那封(event = created):推荐 / 做进下一版 / 婉拒(婉拒要回一句话)直接打 respond;「不再收此人的提议」打 proposal-blocks
 *     (做完给一个「撤销」);「在商店里看」。
 *   · 提议人那几封(推荐 / 计划 / 婉拒 / 并入):只读,说作者怎么回的,加「在商店里看」。
 *   · 状态以服务端此刻的为准(挂上时 GET 一次;信里的是发信那一刻的)。
 *   · 按钮只认鉴权后的详情(Codex 12-12):详情 GET 成功之前、拿不到、或读不到本机登录的账号 → 只读(「在商店里看」照旧);
 *     respond / 屏蔽用详情里的提议 id、父条目、提议人,角色 = 详情里的提议人是不是本机登录的账号;卡上的人名、插件名、拓展、
 *     挂接、提议人的话也按详情画。信里的 thread 只在详情回来之前用来画。
 *   · 详情记下发 GET 那一刻的账号(GET 前后各读一次,中间换了号就再拉);点按钮那一刻再读一次账号,和它不是同一个 → 不发请求,
 *     卡回到只读、重新拉详情(C5 复核:GET 用 A 的登录发出、回来时已切到 B,不能拿 A 的详情 + B 的身份放开操作)。
 *
 * 降级:没有云端接缝(网页 / 手机)、「插件拓展」开关关着、服务端的拓展开关关着(/features 不报 market_addons,或接口回 404
 * market_addon_disabled)→ 不挂卡,信照普通消息显示(标题和正文是服务端写好的,自己读得通)。
 * 卡从不取包、不装、不跑提议的代码:想试试 = 去商店的投稿页,那里在沙箱里试(openProposalInStore)。
 * 重启后照样有:卡是按信的 thread 画的,不靠一次性的挂载。
 */
import { useEffect, useState } from 'react'
import { Ban, ExternalLink, Puzzle, ShieldAlert, ThumbsUp, CalendarClock, X } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { addonsEnabled } from '../../amadeus/plugins/addons/flag'
import { marketAddonsSupported } from '../../services/marketAddons'
import type { InboxMessage } from '../../services/backendService'
import {
  ADDON_PROPOSAL_NOTE_MAX, addonProposalOf, currentAccount, fetchProposal, isSignedInAs, proposalRole, respondProposal, setProposalBlock,
  type AddonProposalAction, type AddonProposalStatus, type AddonProposalThread, type ProposalCall, type ProposalDetail, type ReportedHook, type SignedInAccount,
} from '../../services/addonProposals'
import './addonProposal.css'

registerMessages({
  'inbox.addonProposal.title': { zh: '拓展提议', en: 'Add-on proposal' },
  'inbox.addonProposal.unreviewed': { zh: '未经平台审核', en: 'Not reviewed by Forsion' },
  'inbox.addonProposal.who': { zh: '「{who}」给「{plugin}」提了一个拓展', en: '{who} proposed an add-on for “{plugin}”' },
  'inbox.addonProposal.addon': { zh: '拓展：{name}', en: 'Add-on: {name}' },
  'inbox.addonProposal.adapter': { zh: '适配两个插件', en: 'Adapts two plugins' },
  'inbox.addonProposal.hooks': { zh: '挂在哪里', en: 'Where it hooks in' },
  'inbox.addonProposal.hooksExtends': { zh: '叠在 {ids} 上', en: 'Sits on {ids}' },
  'inbox.addonProposal.hooksCommands': { zh: '改写命令 {ids}', en: 'Changes commands {ids}' },
  'inbox.addonProposal.hooksMore': { zh: '{ids} 等 {n} 个', en: '{ids} and {n} more' },
  'inbox.addonProposal.hooksReported': { zh: '提议人自述 {n} 处（未核实）', en: '{n} reported by the proposer (not verified)' },
  'inbox.addonProposal.hooksCode': { zh: '代码里登记的挂接，要在沙箱里试了才看得到。', en: 'Hooks registered in code only show up when you try it in the sandbox.' },
  'inbox.addonProposal.tryHint': { zh: '想试试：到商店的投稿页在沙箱里试。收件箱里不会运行它。', en: 'To try it, use the sandbox on the Store’s submissions page. Nothing runs from the inbox.' },
  'inbox.addonProposal.status.open': { zh: '等作者回复', en: 'Waiting for the author' },
  'inbox.addonProposal.status.recommended': { zh: '作者推荐', en: 'Recommended by the author' },
  'inbox.addonProposal.status.planned': { zh: '打算做进下一版', en: 'Planned for the next version' },
  'inbox.addonProposal.status.declined': { zh: '已婉拒', en: 'Declined' },
  'inbox.addonProposal.status.withdrawn': { zh: '已撤回', en: 'Withdrawn' },
  'inbox.addonProposal.status.absorbed': { zh: '已做进原版', en: 'Built into the original' },
  'inbox.addonProposal.recommend': { zh: '推荐', en: 'Recommend' },
  'inbox.addonProposal.plan': { zh: '做进下一版', en: 'Plan for next version' },
  'inbox.addonProposal.decline': { zh: '婉拒…', en: 'Decline…' },
  'inbox.addonProposal.declineSend': { zh: '婉拒', en: 'Decline' },
  'inbox.addonProposal.declineNote': { zh: '回一句话（提议人看得到）', en: 'A short note (the proposer sees it)' },
  'inbox.addonProposal.cancel': { zh: '取消', en: 'Cancel' },
  'inbox.addonProposal.viewInStore': { zh: '在商店里看', en: 'View in Store' },
  'inbox.addonProposal.block': { zh: '不再收此人的提议', en: 'Stop proposals from this person' },
  'inbox.addonProposal.blocked': { zh: '已不再收「{who}」给这个插件的提议。', en: 'You won’t get proposals for this plugin from {who} anymore.' },
  'inbox.addonProposal.unblock': { zh: '撤销', en: 'Undo' },
  'inbox.addonProposal.authorNote': { zh: '作者的话：{note}', en: 'Note from the author: {note}' },
  'inbox.addonProposal.proposer.open': { zh: '作者还没回复。', en: 'The author hasn’t answered yet.' },
  'inbox.addonProposal.proposer.recommended': { zh: '作者推荐了它。', en: 'The author recommended it.' },
  'inbox.addonProposal.proposer.planned': { zh: '作者打算把它做进下一版。', en: 'The author plans to build it into the next version.' },
  'inbox.addonProposal.proposer.declined': { zh: '作者婉拒了。', en: 'The author declined it.' },
  'inbox.addonProposal.proposer.withdrawn': { zh: '你撤回了这条提议。', en: 'You withdrew this proposal.' },
  'inbox.addonProposal.proposer.absorbed': { zh: '已经做进了「{plugin}」的新版。', en: 'It is now built into a new version of “{plugin}”.' },
  'inbox.addonProposal.proposer.absorbedAt': { zh: '已经做进了「{plugin}」{version} 版。', en: 'It is now built into “{plugin}” version {version}.' },
  'inbox.addonProposal.author.withdrawn': { zh: '提议人已撤回，不用再回复。', en: 'The proposer withdrew it; there is nothing to answer.' },
  'inbox.addonProposal.author.absorbed': { zh: '已经做进原版，不用再回复。', en: 'It is already built into the original; there is nothing to answer.' },
  'inbox.addonProposal.loadFail': { zh: '没取到这条提议此刻的状态，下面是发信时的；先不能在这里回复。', en: 'Couldn’t load where this proposal stands now. This shows it as of this message, and you can’t reply from here yet.' },
  'inbox.addonProposal.noAccount': { zh: '读不出本机登录的是哪个账号，先不能在这里回复。', en: 'Couldn’t tell which account is signed in here, so you can’t reply from here yet.' },
  'inbox.addonProposal.fail': { zh: '没成功：{e}', en: 'That didn’t go through: {e}' },
  'inbox.addonProposal.noStore': { zh: '这台设备打不开商店的投稿页。', en: 'This device can’t open the Store’s submissions page.' },
})

const EXTEND_ID = 'forsion-extend'
const SUBMISSION_VIEW = 'submission'
const LIST_MAX = 4

/** 「在商店里看」落到哪:Extend 的投稿页(设置 › Forsion 云端 › 投稿;作者在那里点进插件看「收到的提议」,提议人看「我提的提议」,
 *  试用也在那里走沙箱);没有那一页(旧包 / 没装 Extend)→ 网页账户中心的投稿分区。都没有 = null。 */
export function openProposalInStore(): 'submission' | 'account' | null {
  const ps = usePluginStore.getState()
  if (ps.activeIds.includes(EXTEND_ID) && ps.settingsViews.some((v) => v.pluginId === EXTEND_ID && v.item.id === SUBMISSION_VIEW)) {
    useApp.getState().openSettings(`forsion/fx:${EXTEND_ID}:${SUBMISSION_VIEW}` as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0])
    return 'submission'
  }
  if (window.tangu?.openAccountCenter) { void window.tangu.openAccountCenter('submission'); return 'account' }
  return null
}

/** 这台、此刻挂不挂提议卡:有云端接缝、「插件拓展」开着、服务端报 market_addons。undefined = 还在问服务端。 */
function useProposalCardsOn(): boolean | undefined {
  const local = typeof window !== 'undefined' && !!window.tangu?.cloudFetch && addonsEnabled()
  const [server, setServer] = useState<boolean | undefined>(local ? undefined : false)
  useEffect(() => {
    if (!local) return
    let live = true
    void marketAddonsSupported().then((on) => { if (live) setServer(on) }, () => { if (live) setServer(false) })
    return () => { live = false }
  }, [local])
  return local ? server : false
}

export function AddonProposalCard({ msg }: { msg: InboxMessage }) {
  const thread = addonProposalOf(msg)
  if (!thread) return null
  return <GatedProposalCard key={`${msg.id}|${thread.proposalId}`} thread={thread} />
}

/** 只有提议信才去问服务端开没开(别的信不打 /features)。 */
function GatedProposalCard({ thread }: { thread: AddonProposalThread }) {
  const on = useProposalCardsOn()
  return on ? <ProposalCard thread={thread} /> : null
}

const showList = (ids: string[], t: (k: string, v?: Record<string, unknown>) => string): string => {
  const head = ids.slice(0, LIST_MAX).join(', ')
  return ids.length > LIST_MAX ? t('inbox.addonProposal.hooksMore', { ids: head, n: ids.length }) : head
}

/** 自述的一处挂接:有 id / name / title / kind 的挑出来说,否则前两个字段。 */
const hookLabel = (h: ReportedHook): string => {
  const pick = ['kind', 'type', 'id', 'name', 'title', 'where', 'command', 'view', 'event'].filter((k) => typeof h[k] === 'string' && h[k])
  const keys = pick.length ? pick.slice(0, 3) : Object.keys(h).slice(0, 2)
  return keys.map((k) => { const v = h[k]; return Array.isArray(v) ? v.join(' ') : String(v) }).join(' · ').slice(0, 120)
}

/** 两次读到的是不是同一个账号(都读不出来也算同一个:那样本来就只读)。 */
const sameAccount = (a: SignedInAccount | null, b: SignedInAccount | null): boolean =>
  (a?.accountId ?? null) === (b?.accountId ?? null) && (a?.cloudUrl ?? null) === (b?.cloudUrl ?? null)
/** 拉详情时账号一直在换:最多拉这么多次,还对不上就只读。 */
const LOAD_TRIES = 3

function ProposalCard({ thread }: { thread: AddonProposalThread }) {
  const { t, locale } = useI18n()
  /** 鉴权后的详情:按钮、角色、卡上画的都以它为准(Codex 12-12)。null = 还没回来 / 拿不到 → 只读。 */
  const [detail, setDetail] = useState<ProposalDetail | null>(null)
  /** 拉这份详情时本机登录的账号(GET 前后读到的同一个;null = 读不出来 → 只读)。 */
  const [me, setMe] = useState<SignedInAccount | null>(null)
  /** 点按钮时发现换了号:加一,重新拉详情。 */
  const [reload, setReload] = useState(0)
  const [now, setNow] = useState<{ status: AddonProposalStatus; note: string | null }>({ status: thread.status, note: thread.note })
  const [state, setState] = useState<'loading' | 'ready' | 'stale' | 'off'>('loading')
  const [busy, setBusy] = useState<AddonProposalAction | 'block' | 'unblock' | null>(null)
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [blocked, setBlocked] = useState(false)

  /** 详情对得上这封信说的那条提议才收(服务端回了别的 id = 不认)。 */
  const take = (d: ProposalDetail): boolean => {
    if (d.id !== thread.proposalId) return false
    setDetail(d)
    setNow({ status: d.status, note: d.statusNote })
    return true
  }
  useEffect(() => {
    let live = true
    void (async () => {
      for (let i = 0; i < LOAD_TRIES; i++) {
        // GET 前后各读一次账号:一样 = 这份详情就是用这个账号的登录拉的;中间换了号 = 说不准,再拉
        const before = await currentAccount()
        const r = await fetchProposal(thread.proposalId)
        const after = await currentAccount()
        if (!live) return
        if (!sameAccount(before, after)) continue
        setMe(after)
        if (r.ok) setState(take(r.value) ? 'ready' : 'stale')
        else setState(r.off ? 'off' : 'stale')
        return
      }
      if (live) { setMe(null); setState('ready') } // 账号一直在换:只读(说读不出登录的是哪个账号)
    })()
    return () => { live = false }
  }, [thread.proposalId, reload]) // eslint-disable-line react-hooks/exhaustive-deps -- take 只用 thread.proposalId

  if (state === 'off') return null // 服务端的拓展开关关着:信照普通消息显示

  /** 角色只按详情里的提议人和本机登录的账号判;判不出来 = null(只读)。 */
  const role: 'author' | 'proposer' | null = detail && me ? (isSignedInAs(me, detail.proposer.id) ? 'proposer' : 'author') : null
  /** 画哪一侧的说法:判出来的角色;判出来之前按信的 event(只影响说法,不给按钮)。 */
  const shownRole = role ?? proposalRole(thread)
  const canAct = role === 'author' && !!detail

  const failText = (r: Extract<ProposalCall<unknown>, { ok: false }>): string =>
    t('inbox.addonProposal.fail', { e: (locale === 'en' && r.detailEn) || r.detail || `HTTP ${r.status}` })

  /** 点按钮那一刻再读一次账号:还是拉详情时那一个才发;换了号 → 不发,卡回到只读、重新拉详情。 */
  const reloadAccount = () => {
    setDetail(null); setMe(null); setDeclining(false); setNote(''); setBlocked(false); setState('loading'); setReload((n) => n + 1)
  }
  const stillSameAccount = async (): Promise<boolean> => {
    const now = await currentAccount()
    if (now && me && sameAccount(now, me)) return true
    reloadAccount()
    return false
  }
  const respond = async (action: AddonProposalAction): Promise<void> => {
    if (!canAct || !detail) return
    setBusy(action); setErr('')
    try {
      if (!(await stillSameAccount())) return
      const r = await respondProposal(detail.id, action, action === 'decline' ? note : undefined, me?.accountId)
      if (r.ok) { take(r.value); setDeclining(false); setNote(''); setState('ready') }
      else {
        if (r.code === 'account_changed') return reloadAccount()
        if (r.off) { setState('off'); return }
        setErr(failText(r))
        // 409:提议人刚撤回 / 已经并入了 —— 拉一次此刻的状态,按钮跟着收
        if (r.status === 409) { const cur = await fetchProposal(detail.id); if (cur.ok) take(cur.value) }
      }
    } finally { setBusy(null) }
  }
  const block = async (on: boolean): Promise<void> => {
    if (!canAct || !detail) return
    setBusy(on ? 'block' : 'unblock'); setErr('')
    try {
      if (!(await stillSameAccount())) return
      const r = await setProposalBlock(detail.parentId, detail.proposer.id, on, me?.accountId)
      if (r.ok) setBlocked(r.value.blocked)
      else if (r.code === 'account_changed') reloadAccount()
      else if (r.off) setState('off')
      else setErr(failText(r))
    } finally { setBusy(null) }
  }
  const viewInStore = (): void => { if (!openProposalInStore()) setErr(t('inbox.addonProposal.noStore')) }

  // 画的内容:详情回来以后按详情(操作的就是看到的这一条),之前按信
  const shown = detail
    ? { who: detail.proposer.name, plugin: detail.parentName || detail.parentId, addon: detail.addon, hooks: detail.hooks, message: detail.message }
    : { who: thread.proposer.name, plugin: thread.parent.name || thread.parent.id, addon: thread.addon, hooks: thread.hooks, message: thread.message }
  const plugin = shown.plugin
  const ext = shown.hooks.declared?.extends.map((x) => x.id) ?? []
  const cmds = Object.keys(shown.hooks.declared?.overlay?.commands ?? {})
  const reported = shown.hooks.reported?.items ?? []
  const closed = now.status === 'withdrawn' || now.status === 'absorbed'

  return (
    <div className="t2-taskcard ibx-prop" data-addon-proposal={thread.proposalId} data-proposal-role={role ?? 'unverified'} data-proposal-status={now.status}>
      <div className="t2-taskcard-head">
        <Puzzle size={13} /> <b>{t('inbox.addonProposal.title')}</b>
        <span className="ibx-prop-unreviewed" data-proposal-unreviewed><ShieldAlert size={12} />{t('inbox.addonProposal.unreviewed')}</span>
        <span className={`t2-taskcard-tag ibx-prop-status st-${now.status}`}>{t(`inbox.addonProposal.status.${now.status}`)}</span>
      </div>
      <div className="ibx-prop-who">{t('inbox.addonProposal.who', { who: shown.who, plugin })}</div>
      <div className="ibx-prop-addon">
        <span>{t('inbox.addonProposal.addon', { name: shown.addon.name })}</span>
        {shown.addon.version && <span className="ibx-prop-ver">{shown.addon.version}</span>}
        {shown.addon.kind === 'adapter' && <span className="ibx-prop-ver">{t('inbox.addonProposal.adapter')}</span>}
      </div>
      <div className="ibx-prop-hooks" data-proposal-hooks>
        <span className="ibx-prop-label">{t('inbox.addonProposal.hooks')}</span>
        {ext.length > 0 && <span>{t('inbox.addonProposal.hooksExtends', { ids: showList(ext, t) })}</span>}
        {cmds.length > 0 && <span>{t('inbox.addonProposal.hooksCommands', { ids: showList(cmds, t) })}</span>}
        {reported.length > 0 && <span>{t('inbox.addonProposal.hooksReported', { n: reported.length })}</span>}
      </div>
      {reported.length > 0 && (
        <ul className="ibx-prop-reported">
          {reported.slice(0, 8).map((h, i) => <li key={i}>{hookLabel(h)}</li>)}
          {reported.length > 8 && <li>…</li>}
        </ul>
      )}
      <div className="t2-taskcard-note">{t('inbox.addonProposal.hooksCode')}</div>
      {shown.message && <blockquote className="ibx-prop-msg">{shown.message}</blockquote>}
      {state === 'stale' && <div className="t2-taskcard-note">{t('inbox.addonProposal.loadFail')}</div>}
      {state === 'ready' && !me && <div className="t2-taskcard-note">{t('inbox.addonProposal.noAccount')}</div>}
      {shownRole === 'proposer' && (
        <div className="ibx-prop-decision" data-proposal-decision>
          {now.status === 'absorbed'
            ? (thread.version ? t('inbox.addonProposal.proposer.absorbedAt', { plugin, version: thread.version }) : t('inbox.addonProposal.proposer.absorbed', { plugin }))
            : t(`inbox.addonProposal.proposer.${now.status}`)}
        </div>
      )}
      {shownRole === 'author' && closed && <div className="ibx-prop-decision">{t(`inbox.addonProposal.author.${now.status}`)}</div>}
      {now.note && <div className="ibx-prop-note">{t('inbox.addonProposal.authorNote', { note: now.note })}</div>}
      {canAct && !closed && declining && (
        <div className="ibx-prop-decline">
          <input
            className="ibx-prop-input" value={note} maxLength={ADDON_PROPOSAL_NOTE_MAX} placeholder={t('inbox.addonProposal.declineNote')} autoFocus
            onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && note.trim() && !busy) void respond('decline') }}
            data-proposal-note
          />
          <span className="t2-taskcard-actions">
            <button className="primary" disabled={!note.trim() || !!busy} onClick={() => void respond('decline')} data-proposal-action="decline-send">{t('inbox.addonProposal.declineSend')}</button>
            <button disabled={!!busy} onClick={() => { setDeclining(false); setNote('') }}><X size={12} />{t('inbox.addonProposal.cancel')}</button>
          </span>
        </div>
      )}
      <div className="t2-taskcard-actions">
        {canAct && !closed && !declining && <>
          <button className={now.status === 'recommended' ? 'is-current' : 'primary'} disabled={!!busy || now.status === 'recommended'} onClick={() => void respond('recommend')} data-proposal-action="recommend">
            <ThumbsUp size={12} />{t('inbox.addonProposal.recommend')}
          </button>
          <button className={now.status === 'planned' ? 'is-current' : ''} disabled={!!busy || now.status === 'planned'} onClick={() => void respond('plan')} data-proposal-action="plan">
            <CalendarClock size={12} />{t('inbox.addonProposal.plan')}
          </button>
          <button disabled={!!busy || now.status === 'declined'} onClick={() => { setDeclining(true); setErr('') }} data-proposal-action="decline">{t('inbox.addonProposal.decline')}</button>
        </>}
        <button onClick={viewInStore} data-proposal-action="store"><ExternalLink size={12} />{t('inbox.addonProposal.viewInStore')}</button>
        {canAct && !blocked && (
          <button disabled={!!busy} onClick={() => void block(true)} data-proposal-action="block"><Ban size={12} />{t('inbox.addonProposal.block')}</button>
        )}
      </div>
      {canAct && blocked && (
        <div className="ibx-prop-note" data-proposal-blocked>
          {t('inbox.addonProposal.blocked', { who: shown.who })}
          <button className="ibx-fb-link" disabled={!!busy} onClick={() => void block(false)} data-proposal-action="unblock">{t('inbox.addonProposal.unblock')}</button>
        </div>
      )}
      <div className="t2-taskcard-note">{t('inbox.addonProposal.tryHint')}</div>
      {err && <div className="ibx-prop-err" role="alert">{err}</div>}
    </div>
  )
}
