/**
 * ① 开始:Forsion 账号 + 其他模型渠道,两边可以同时接(11-05 用户定:不是二选一)。
 * - 账号卡只在装了 Forsion Extend(桥键 forsionLogin)时出现:权益六样、登录按钮、登录后的同步勾(10-20:勾着的开、没勾的关、
 *   没看到不替你开;11-06 拿掉「Agents 与记忆」,新同步里它不起作用,换成一行指向 蓬洲云 › 同步 的说明;
 *   11-08 标 Beta、缺省关,勾的初值按现在开没开,读到之前不露),
 *   卡底「帮助改进 Forsion」开关 + ⓘ。没登录时开关灰着(只在登录后能开);登录那一刻详情自动弹一次 = 看过告知。
 * - 渠道卡:API Key(原来的「更多 Provider」点进去是同一张表,11-06 并进来)、订阅登录(authProviders 列出几家就几块)、本机模型;
 *   接上的那块打 ✓。凭证只在本机。
 */
import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Cloud, Cpu, ExternalLink, Image, Info, KeyRound, Languages, Loader2, LogIn, MessageCircle, Phone, Scale, ShieldCheck, Bug, Bot, Gauge, MousePointerClick, WifiOff } from 'lucide-react'
import { useI18n } from '../../i18n'
import { testProviderConnection } from '../../services/backendService'
import type { EngineTarget } from '../../services/engine/targets'
import { track } from '../../achievements/store'
import { FORSION_PRIVACY_URL } from '../../appCompliance'
import { SettingsSwitch } from '../SettingsPrimitives'
import { PROVIDER_PRESETS, presetProviderId } from '../providerPresets'
import { asTelemetryView, improveOnThisHost, readTelemetry, type TelemetryView } from '../OnboardingImprove'
import { getSync, refreshSync, subscribeSync, type SyncKind } from '../../services/syncSetup'
import { AGENT_SYNC_SEALED, PLUGIN_DATA_SYNC_SEALED } from '../../services/syncSeal'
import type { AuthStatusInfo, DirectProviderConfig } from '../../types'
import { usePopDismiss } from './usePopDismiss'

export const SUB_LABELS: Record<string, string> = { codex: 'Codex', xai: 'xAI' }
const SUB_HINTS: Record<string, string> = { codex: 'ob3.channels.sub.codex', xai: 'ob3.channels.sub.xai' }
const errText = (e: unknown): string => String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '')

export interface StartProps {
  welcomed?: boolean
  /** 现读主机连接(外壳给;登录 / 加渠道后 token 可能刚换过)。 */
  resolveTarget: () => Promise<EngineTarget>
  returning: boolean
  /** 登录后的同步勾;null = 还没读到现在的同步状态(读到之前不露勾,收尾时也不按它开关)。 */
  syncPick: Record<SyncKind, boolean> | null
  /** 读到的现状(收尾只动和它不一样的那几项);智库那项读到了才露勾。 */
  syncBase: SyncBase | null
  onSyncPick: (next: Record<SyncKind, boolean>) => void
  /** 读到现状时种一次:勾的初值 + 现状。 */
  onSyncSeed: (pick: Record<SyncKind, boolean>, base: SyncBase) => void
  /** 同步那三个勾真露出来过(没看到就不替用户开)。 */
  onSyncSeen: () => void
  onConnected: (connected: boolean) => void
  onSignedIn: (signedIn: boolean) => void
  onReconnect: () => void
  onBusyChange: (busy: boolean) => void
}

/** 读到的同步现状。notesShown = 智库同步的状态真读到了(读不到时快照会把它当成「关」,不能拿来当底)。
 *  sealed = 先封住、暂不同步的那几类(快照没有 = 没封):勾锁住,收尾不动它。 */
export interface SyncBase { notes: boolean; plugins: boolean; notesShown: boolean; sealed?: { agents: boolean; plugins: boolean } }

export function StartScreen(p: StartProps): React.ReactNode {
  const { t } = useI18n()
  const canForsion = !!window.tangu?.forsionLogin
  const [auth, setAuth] = useState<AuthStatusInfo | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [device, setDevice] = useState<{ url: string; userCode: string } | null>(null)
  const [msg, setMsg] = useState('')
  const [providers, setProviders] = useState<Array<{ id: string; loggedIn: boolean }>>([])
  const [providerBusy, setProviderBusy] = useState<string | null>(null)
  const [keyCount, setKeyCount] = useState(0)
  const [panel, setPanel] = useState<null | 'key' | 'local'>(null)
  const signedIn = !!auth?.loggedIn
  const subConnected = providers.some((x) => x.loggedIn)
  const connected = signedIn || subConnected || keyCount > 0

  const refresh = (): void => {
    void window.tangu?.authStatus?.().then((a: AuthStatusInfo) => setAuth(a)).catch(() => {})
    void window.tangu?.authProviders?.().then((list: Array<{ id: string; loggedIn: boolean }>) => setProviders(list || [])).catch(() => setProviders([]))
    void window.tangu?.listProviders?.().then((items: unknown[]) => setKeyCount(Array.isArray(items) ? items.length : 0)).catch(() => {})
  }
  useEffect(() => {
    refresh()
    const off = window.tangu?.onAuthDevice?.((info) => setDevice(info))
    return () => off?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const { onConnected, onSignedIn, onBusyChange } = p
  useEffect(() => { onConnected(connected) }, [connected, onConnected])
  useEffect(() => { onSignedIn(signedIn) }, [signedIn, onSignedIn])
  const busy = loggingIn || !!providerBusy
  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  // 同步勾(11-08 用户定:缺省关、标 Beta)。收尾是「勾着的开、没勾的关」,所以初值按现在的状态:已经开着的显示开
  // (不然点「开始使用」会把用户自己开的同步关掉);插件同步没人定过时也算「开」(没关掉的记号),按新缺省显示关。
  // 读到之前不露勾:读失败 ≠ 全关。初值只种一次(存在外壳里),回到这一屏不把用户勾过的冲掉。
  // 智库那一项:快照读不到 remoteSync 状态时 notes.available 为假、notes.on 也是假的「关」,这时不露那个勾(Codex 评审 P1)。
  const { syncPick, syncBase, onSyncPick, onSyncSeed } = p
  useEffect(() => {
    if (!signedIn || syncPick) return
    let done = false
    const seed = (): void => {
      const s = getSync()
      if (done || !s?.signedIn) return
      done = true
      onSyncSeed({ notes: s.notes.on, agents: s.agents.on, plugins: s.decided && s.plugins.on },
        { notes: s.notes.on, plugins: s.plugins.on, notesShown: s.notes.available, sealed: { agents: !!s.sealed?.agents, plugins: !!s.sealed?.plugins } })
    }
    const off = subscribeSync(seed)
    void refreshSync().then(seed, () => {})
    return () => { done = true; off() }
  }, [signedIn, syncPick, onSyncSeed])

  const login = async (): Promise<void> => {
    if (!window.tangu?.forsionLogin) return
    setLoggingIn(true); setMsg(''); setDevice(null)
    try {
      const cloudUrl = auth?.cloudUrl || ''
      await window.tangu.setConfig({ mode: 'managed', cloudUrl })
      if ((await window.tangu.forsionLogin(cloudUrl))?.ok === false) return // 用户自己关掉了登录框
      track('account.login')
      refresh()
      p.onReconnect()
    } catch (e) { setMsg(errText(e)) } finally { setLoggingIn(false); setDevice(null) }
  }
  const subLogin = async (id: string): Promise<void> => {
    if (!window.tangu?.providerLogin) return
    setProviderBusy(id); setMsg('')
    try {
      await window.tangu.setConfig({ mode: 'managed' })
      await window.tangu.providerLogin(id)
      refresh()
      p.onReconnect()
    } catch (e) { setMsg(errText(e)) } finally { setProviderBusy(null) }
  }
  const name = auth?.nickname || auth?.username || ''
  // 2026-11-27 智库同步统一方案第 0 步:Agents 与插件数据先封住。读到快照按快照,读到之前按这一版的缺省
  const sealed = syncBase?.sealed ?? { agents: AGENT_SYNC_SEALED, plugins: PLUGIN_DATA_SYNC_SEALED }

  // 接上了不再给整张卡描强调色边(11-08 用户:一进来两张卡都被粗线框住,太丑);状态看右上角的「已登录」和渠道块上的 ✓
  const accountCard = canForsion && <section className="ob3-card ob3-choice" data-ob-account="">
    <div className="ob3-choice-h"><Cloud size={20} aria-hidden="true" /><strong>{t('ob3.account.title')}</strong>
      {signedIn ? <em className="ob3-chip"><Check size={12} aria-hidden="true" />{t('ob3.account.signedIn')}</em> : <em>{t('ob3.account.recommended')}</em>}</div>
    {signedIn ? <>
      {name && <div className="ob3-muse-h" style={{ alignItems: 'center', gap: 10 }}><span className="ob3-ava" style={{ width: 28, height: 28, fontWeight: 600 }}>{name.slice(0, 1).toUpperCase()}</span><div><strong style={{ fontSize: 'inherit', fontWeight: 500 }}>{name}</strong></div></div>}
      <div className="ob3-sync" data-ob-sync=""><span className="ob3-note ob3-sync-h">{t('onboarding.connect.syncTitle')}<em className="ob3-beta">{t('ob3.sync.beta')}</em>
        <span>{t('ob3.sync.betaHint')}</span></span>
        {syncPick && <SyncSeen onSeen={p.onSyncSeen} />}
        {syncPick && ([['notes', 'onboarding.connect.sync.notes'], ['plugins', 'onboarding.connect.sync.plugins']] as const)
          .filter(([k]) => k !== 'notes' || (!!window.remoteSync && !!syncBase?.notesShown)).map(([k, label]) => k === 'plugins' && sealed.plugins
            // 锁住:勾灰着、不勾,写「暂不同步」(不是用户关的,以后会回来)
            ? <label key={k} className="ob3-sync-locked" data-ob-sync-sealed={k}><input type="checkbox" checked={false} disabled readOnly />{t(label)}<em>{t('sync.sealed')}</em></label>
            : <label key={k}><input type="checkbox" checked={syncPick[k]} onChange={(e) => onSyncPick({ ...syncPick, [k]: e.target.checked })} />{t(label)}</label>
          )}
        {/* 引导盖在最上面,这里只说去哪儿选,不做成点了没反应的链接 */}
        <span className="ob3-note" data-ob-sync-agents="">{t(sealed.agents || sealed.plugins ? 'ob3.sync.sealedWhere' : 'ob3.sync.agentsWhere')}</span></div>
    </> : <>
      <span className="ob3-sub">{t('ob3.account.lead')}</span>
      <ul className="ob3-perks">
        {([[MessageCircle, 'ob3.perk.chat'], [Image, 'ob3.perk.image'], [Languages, 'ob3.perk.translate'], [Phone, 'ob3.perk.voice'], [Scale, 'ob3.perk.decision'], [Cloud, 'ob3.perk.drive', 'ob3.perk.driveHint']] as const).map(([Icon, label, hint]) => (
          <li key={label}><Icon size={15} aria-hidden="true" /><span>{t(label)}{hint && <small>{t(hint)}</small>}</span></li>
        ))}
      </ul>
      <div className="ob3-fill" />
      <div className="ob3-actions"><button type="button" className="btn primary" disabled={loggingIn} onClick={() => void login()}>
        {loggingIn ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <LogIn size={14} aria-hidden="true" />}{t('onboarding.connect.signIn')}</button></div>
      {device && <div className="ob3-feedback">{t('onboarding.connect.browserNotOpened')} <a href={device.url} target="_blank" rel="noreferrer">{device.url} <ExternalLink size={10} aria-hidden="true" /></a>
        {device.userCode ? <> · {t('onboarding.connect.verifyCode')} <b>{device.userCode}</b></> : null}</div>}
    </>}
    {signedIn && <div className="ob3-fill" />}
    <ImproveRow signedIn={signedIn} />
  </section>

  const channelsCard = <section className="ob3-card ob3-choice" data-ob-channels="">
    <div className="ob3-choice-h"><KeyRound size={20} aria-hidden="true" /><strong>{t('ob3.channels.title')}</strong><em>{t('ob3.channels.many')}</em></div>
    {panel ? <KeyForm local={panel === 'local'} resolveTarget={p.resolveTarget} onDone={(saved) => { setPanel(null); if (saved) { refresh(); p.onReconnect() } }} /> : <>
      <span className="ob3-sub">{t('ob3.channels.lead')}</span>
      <div className="ob3-provs">
        <button type="button" className={`ob3-prov${keyCount > 0 ? ' on' : ''}`} data-channel="key" onClick={() => setPanel('key')}>
          <KeyRound size={15} aria-hidden="true" /><span><strong>{t('ob3.channels.apiKey')}</strong><small>{keyCount > 0 ? t('ob3.channels.added', { n: keyCount }) : t('ob3.channels.apiKeyHint')}</small></span>
          {keyCount > 0 ? <Check size={14} className="ob3-mark" aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button>
        {providers.map((pr) => <button key={pr.id} type="button" className={`ob3-prov${pr.loggedIn ? ' on' : ''}`} data-channel={pr.id} disabled={!!providerBusy || pr.loggedIn} onClick={() => void subLogin(pr.id)}>
          {providerBusy === pr.id ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <LogIn size={15} aria-hidden="true" />}
          <span><strong>{t('ob3.channels.login', { name: SUB_LABELS[pr.id] || pr.id })}</strong><small>{pr.loggedIn ? t('ob3.channels.connected') : t(SUB_HINTS[pr.id] || 'ob3.channels.subHint')}</small></span>
          {pr.loggedIn && <Check size={14} className="ob3-mark" aria-hidden="true" />}</button>)}
        <button type="button" className="ob3-prov" data-channel="local" onClick={() => setPanel('local')}><Cpu size={15} aria-hidden="true" /><span><strong>{t('ob3.channels.local')}</strong><small>{t('ob3.channels.localHint')}</small></span><ChevronRight size={14} aria-hidden="true" /></button>
      </div>
      <div className="ob3-fill" />
      <span className="ob3-note">{t('ob3.channels.none')}</span>
    </>}
  </section>

  return <div className={`ob3-col ${canForsion ? 'mid' : 'narrow'}`}>
    <div className="ob3-head">{!p.welcomed && <div className="ob3-brand" aria-hidden="true">Forsion is All You Need</div>}
      <h1 tabIndex={-1} data-ob-title="">{t(p.welcomed ? 'guide.connect' : p.returning ? 'ob3.start.titleBack' : 'ob3.start.title')}</h1>
      <p>{t(p.returning ? 'ob3.start.descBack' : canForsion ? 'ob3.start.desc' : 'ob3.start.descNoExt')}</p></div>
    {canForsion ? <div className="ob3-two">{accountCard}{channelsCard}</div> : channelsCard}
    {msg && <div className="ob3-feedback" role="status">{msg}</div>}
    {!canForsion && <div className="ob3-where"><WifiOff size={12} aria-hidden="true" />{t('ob3.channels.noExt')}</div>}
  </div>
}

/** 同步勾真露出来过(挂载那一下记一次),没看到就不替用户开关。 */
function SyncSeen({ onSeen }: { onSeen: () => void }): null {
  useEffect(() => { onSeen() }, [onSeen])
  return null
}

/**
 * 填 API Key / 本机模型共用的一张表,存的就是设置 › 模型里那一份。
 * API Key(11-06 第四轮):先选一家(设置里那份预设,胶囊一排),选中后只剩 Key 一格和「去哪拿 Key」;连接名、地址、白名单收进「高级」,
 * 选了哪家已经填好(连接名占用时顺延成 id-2,不悄悄盖掉已有的那条)。「自己填…」/ 本机模型展开全部字段。
 */
function KeyForm({ local, resolveTarget, onDone }: { local: boolean; resolveTarget: () => Promise<EngineTarget>; onDone: (saved: boolean) => void }): React.ReactNode {
  const { t } = useI18n()
  const [preset, setPreset] = useState(local ? '' : 'openai')
  const chosen = PROVIDER_PRESETS.find((x) => x.id === preset)
  const custom = local || !chosen
  /** 已有的连接:null = 还没读到。读到之前不许按预设保存(同名会被主进程整条替换,原来那条的 key 和设置就没了);
   *  读失败 ≠ 没有:照样不许按预设存,说明一句,「自己填…」(连接名自己写)仍能用。 */
  const [existing, setExisting] = useState<DirectProviderConfig[] | null>(null)
  const [listFailed, setListFailed] = useState(false)
  // null = 跟着预设走;在「高级」里改过才用手填的
  const [pidInput, setPidInput] = useState<string | null>(null)
  const [urlInput, setUrlInput] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [models, setModels] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    let live = true
    const failed = (): void => { if (live) setListFailed(true) }
    const list = window.tangu?.listProviders
    if (!list) failed()
    else void list().then((items: unknown) => { if (!live) return; if (Array.isArray(items)) setExisting(items as DirectProviderConfig[]); else failed() }).catch(failed)
    return () => { live = false }
  }, [])
  const pid = pidInput ?? (chosen ? presetProviderId(chosen.id, existing ?? []) : local ? 'ollama' : '')
  const url = urlInput ?? (chosen?.baseUrl || (local ? 'http://localhost:11434/v1' : ''))
  const name = chosen ? chosen.name || t(`prov.preset.${chosen.id}`) : ''
  const choose = (id: string): void => { setPreset(id); setPidInput(null); setUrlInput(null); setMsg('') }
  const save = async (): Promise<void> => {
    if (!window.tangu?.saveProvider) return
    setBusy(true); setMsg('')
    try {
      const ids = models.split(',').map((s) => s.trim()).filter(Boolean)
      await window.tangu.setConfig({ mode: 'managed' })
      await window.tangu.saveProvider({ providerId: pid.trim(), baseUrl: url.trim().replace(/\/+$/, ''), apiKey: key || undefined, modelIds: ids.length ? ids : undefined,
        ...(chosen?.protocol === 'anthropic-messages' ? { protocol: 'anthropic-messages' } : {}) })
      onDone(true)
    } catch (e) { setMsg(t('onboarding.connect.saveFail', { e: errText(e) })); setBusy(false) }
  }
  const test = (): void => {
    void resolveTarget().then((target) => testProviderConnection(target, {
      baseUrl: url, apiKey: key || undefined, modelId: models.split(',').map((s) => s.trim()).filter(Boolean)[0],
    })).then((r) => setMsg(`${r.success ? '✓' : '✗'} ${r.message}`)).catch((e) => setMsg(t('onboarding.connect.testFail', { e: errText(e) })))
  }
  const openKeyPage = (href: string): void => {
    if (window.tangu?.openExternal) void window.tangu.openExternal(href)
    else window.open(href, '_blank', 'noopener')
  }
  const pidField = <label>{t('onboarding.connect.providerIdLabel')}<input value={pid} onChange={(e) => setPidInput(e.target.value.trim())} placeholder={t('onboarding.connect.providerIdPlaceholder')} /></label>
  const keyField = (label: string) => <label>{label}<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={local ? '' : 'sk-…'} /></label>
  const urlField = <label>{t('onboarding.connect.baseUrlLabel')}<input value={url} onChange={(e) => setUrlInput(e.target.value.trim())} placeholder="http://localhost:11434/v1" /></label>
  const listField = <label>{t('onboarding.connect.modelWhitelistLabel')}<input value={models} onChange={(e) => setModels(e.target.value)} placeholder="llama3, qwen2.5-coder" /></label>
  return <div className="ob3-form" data-ob-keyform="" data-preset={preset || 'custom'} data-motion="enter">
    {!local && <>
      <span className="ob3-sub">{t('ob3.key.pick')}</span>
      <div className="ob3-pick" role="group" aria-label={t('prov.preset')}>
        {PROVIDER_PRESETS.map((x) => <button key={x.id} type="button" className="ob3-pill" data-preset={x.id} aria-pressed={preset === x.id} onClick={() => choose(x.id)}>{x.name || t(`prov.preset.${x.id}`)}</button>)}
        <button type="button" className="ob3-pill" data-preset="" aria-pressed={!chosen} onClick={() => choose('')}>{t('ob3.key.custom')}</button>
      </div>
    </>}
    {custom ? <>
      <div className="ob3-form-row">{pidField}{keyField(t('onboarding.connect.apiKeyLabel'))}</div>
      {urlField}{listField}
    </> : <>
      {keyField(t('ob3.key.keyFor', { name }))}
      {chosen?.keyUrl && <button type="button" className="ob3-link ob3-keyurl" onClick={() => openKeyPage(chosen.keyUrl!)}>{t('ob3.key.getKey', { name })}<ExternalLink size={11} aria-hidden="true" /></button>}
      <button type="button" className="ob3-adv" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}><ChevronRight size={13} aria-hidden="true" data-motion="chevron" data-open={advanced} />{t('ob3.key.advanced')}</button>
      {advanced && <div className="ob3-adv-fields" data-motion="enter">{pidField}{urlField}{listField}</div>}
    </>}
    <div className="ob3-actions">
      <button type="button" className="btn primary sm" disabled={busy || !pid || !url || (!custom && (!key || existing === null))} onClick={() => void save()}>{busy ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}{t('onboarding.connect.saveAndStart')}</button>
      <button type="button" className="btn quiet sm" disabled={!url} onClick={test}>{t('onboarding.connect.testConnection')}</button>
      <button type="button" className="ob3-link" style={{ marginLeft: 'auto' }} disabled={busy} onClick={() => onDone(false)}>{t('ob3.channels.back')}</button>
    </div>
    {!custom && listFailed && <div className="ob3-feedback" role="status">{t('ob3.key.listFailed')}</div>}
    {msg && <div className="ob3-feedback" role="status">{msg}</div>}
  </div>
}

const IMPROVE_ROWS: Array<[typeof Bug, string]> = [[Bug, 'onboarding.improve.crash'], [Bot, 'onboarding.improve.agent'], [Gauge, 'onboarding.improve.perf'], [MousePointerClick, 'onboarding.improve.usage']]

/**
 * 「帮助改进 Forsion」:开关 + 很小的 ⓘ。只在登录后能开(Extend 视图带 signedIn 时以它为准,老 Extend 用登录状态顶)。
 * 登录后、还没看过告知:这一行能开的样子露出来就记 noticeSeen(11-07 用户定:详情不自动弹,点 ⓘ 才展开;
 * 收集什么写在隐私政策里)。
 * 本机的 Extend 没有遥测通道 → 整行不出现。
 */
export function ImproveRow({ signedIn }: { signedIn: boolean }): React.ReactNode {
  const { t } = useI18n()
  const [view, setView] = useState<TelemetryView | null | false>(() => (improveOnThisHost() ? null : false))
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (view === false) return
    let live = true
    void readTelemetry().then((v) => { if (live) setView(v ?? false) })
    return () => { live = false }
    // 登录前后各读一次:Extend 的 signedIn 跟着变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn])
  const set = (patch: { enabled?: boolean; noticeSeen?: true }): Promise<void> => {
    const run = chain.current.then(async () => {
      const next = asTelemetryView(await window.tangu?.cloudInvoke?.('telemetry:set', patch))
      if (next) setView(next)
    })
    chain.current = run.catch(() => {})
    return run
  }
  const can = !!view && (view.signedIn ?? signedIn)
  // 登录了、还没看过告知:这一行能开的样子**进了可视区**才算看过(窗口矮 / 放大时它可能在滚动区外),只记一次;
  // 记不上下次露面再记。没有 IntersectionObserver 的环境(测试)当作看得见。
  const [onScreen, setOnScreen] = useState(false)
  const pending = !!view && !view.noticeSeen
  useEffect(() => {
    const el = rowRef.current
    if (!el || onScreen || !pending) return
    if (typeof IntersectionObserver === 'undefined') { setOnScreen(true); return }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setOnScreen(true); io.disconnect() }
    }, { threshold: 0.6 })
    io.observe(el)
    return () => io.disconnect()
  }, [onScreen, pending])
  const marking = useRef(false)
  useEffect(() => {
    if (!can || !onScreen || !view || view.noticeSeen || marking.current) return
    marking.current = true
    void set({ noticeSeen: true }).catch(() => {}).finally(() => { marking.current = false })
  }, [can, onScreen, view]) // eslint-disable-line react-hooks/exhaustive-deps
  usePopDismiss(rowRef, open, () => setOpen(false))
  if (!view) return null
  const toggle = (enabled: boolean): void => {
    setBusy(true); setError('')
    void set({ enabled }).catch((e) => setError(t('ob3.saveFail', { error: errText(e) }))).finally(() => setBusy(false))
  }
  const openPrivacy = (): void => {
    if (window.tangu?.openExternal) void window.tangu.openExternal(FORSION_PRIVACY_URL)
    else window.open(FORSION_PRIVACY_URL, '_blank', 'noopener')
  }
  return <div className="ob3-tele" ref={rowRef} data-ob-improve="">
    <ShieldCheck size={16} aria-hidden="true" />
    <div><strong>{t('onboarding.improve.title')}</strong>
      <button type="button" className="ob3-info" aria-label={t('ob3.improve.details')} aria-expanded={open} onClick={() => setOpen((o) => !o)}><Info size={13} aria-hidden="true" /></button>
      <small>{error || t(can ? 'ob3.improve.on' : 'ob3.improve.signedOut')}</small></div>
    <SettingsSwitch checked={can && view.enabled} disabled={!can || busy} onChange={toggle} label={t('onboarding.improve.title')} />
    {open && <div className="ob3-pop" role="dialog" aria-label={t('onboarding.improve.title')} data-motion="enter">
      <b>{t('onboarding.improve.title')}</b><span>{t('onboarding.improve.summary')}</span>
      <ul>{IMPROVE_ROWS.map(([Icon, k]) => <li key={k}><Icon size={12} aria-hidden="true" />{t(k)}</li>)}</ul>
      <button type="button" className="ob3-link" onClick={openPrivacy}>{t('onboarding.improve.privacy')}<ChevronRight size={12} aria-hidden="true" /></button>
    </div>}
  </div>
}
