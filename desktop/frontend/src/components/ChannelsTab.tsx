/**
 * 设置 → 通道(Channels):微信 / Telegram / QQ + 引擎插件贡献的通道(企业微信等),一卡一通道。
 * 插件通道的卡头名 / 凭据输入 / 提示按它在 /agent/channels 里自报的 plugin 声明画,其余部分与内置同一套。
 * 布局:卡头 = 图标 + 名称 + 状态点 + 启用开关(不展开也能启停);卡体 = 凭据/扫码 + 每通道默认
 * (Agent / LLM / 画图 / 语音模型 / 审批)+ 通道会话开关 + 收件箱转发(与会话独立)。
 * 刻意不展示历史绑定列表(旧版乱源);连接语义 = 连接即新会话。
 */
import React, { useEffect, useState } from 'react'
import { MessageCircle, Send, MessagesSquare, Bot, Loader2, RefreshCw } from 'lucide-react'
import { useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { useChannels, type ChannelStatus } from '../stores/channelsStore'
import { request, newChannelPairing, startWechatLogin, pollWechatLogin, type ChannelPairing, type ChannelConfigPatch } from '../services/backendService'
import { QrImage } from './QrImage'
import type { ChannelKind, TanguDesktopConfig } from '../types'
import { SettingsState } from './SettingsPrimitives'
import { homeTarget } from '../services/engine/targets'
import { agentName } from '../agentName'

const ICONS: Partial<Record<ChannelKind, React.ReactNode>> = {
  wechat: <MessageCircle size={16} />,
  telegram: <Send size={16} />,
  qq: <MessagesSquare size={16} />,
}

const KINDS: ChannelKind[] = ['wechat', 'telegram', 'qq']

interface OwnerNotice {
  enabled: boolean
  channel: string
  available: boolean
  reason: 'unbound' | 'expired' | 'selected' | 'busy' | 'locked' | null
}
interface AgentMessages {
  enabled: boolean
  channels: Array<{ kind: string; name: { zh: string; en: string }; hours?: number; selected: boolean }>
}

/** One settings document of the engine, read again whenever the channel list refreshes. An older engine needs only one probe. */
function useEngineSetting<T extends { enabled: boolean }>(path: string, channels: ChannelStatus[]) {
  const [value, setValue] = useState<T | null>(null)
  const [saving, setSaving] = useState(false)
  const writing = React.useRef(false)
  const [failed, setFailed] = useState(false)
  const unsupported = React.useRef(false)
  const revision = React.useRef(0)
  const accept = (v: T) => setValue(typeof v?.enabled === 'boolean' ? v : null)

  useEffect(() => {
    if (unsupported.current || writing.current) return
    const id = ++revision.current
    void request<T>(homeTarget(), path, undefined, { timeoutMs: 5000 }).then(v => {
      if (revision.current === id) accept(v)
    }, error => {
      if (revision.current !== id) return
      if (error?.status === 404) unsupported.current = true
      setValue(null)
    })
    return () => { revision.current++ }
  }, [path, channels])

  async function save(patch: object): Promise<T | null> {
    revision.current++
    writing.current = true
    setSaving(true)
    setFailed(false)
    try {
      const v = await request<T>(homeTarget(), path, { method: 'PUT', body: JSON.stringify(patch) }, { timeoutMs: 5000 })
      accept(v)
      return v
    } catch (error: any) {
      if (error?.status === 404) { unsupported.current = true; setValue(null) }
      else setFailed(true)
      return null
    } finally { writing.current = false; setSaving(false) }
  }

  return { value, saving, failed, save }
}

function OwnerNoticeSettings({ channels }: { channels: ChannelStatus[] }) {
  const { t, locale } = useI18n()
  const { value: notice, saving, failed, save } = useEngineSetting<OwnerNotice>('/agent/channels/owner-notice', channels)

  async function change(patch: Partial<Pick<OwnerNotice, 'enabled' | 'channel'>>) {
    const value = await save(patch)
    if (value) useChannels.setState({ ownerNoticeEnabled: value.enabled })
  }

  if (!notice) return null
  const options = channels.filter(c => c.enabled && !c.plugin?.multiPeer)
  const missing = notice.channel !== 'auto' && !options.some(c => c.kind === notice.channel)
  return (
    <div className="field chan-notice">
      <div className="settings-sec" data-setting-anchor="owner-notice">{t('channels.notice.title')}</div>
      <label className="check-row">
        <input type="checkbox" aria-label={t('channels.notice.enable')} checked={notice.enabled} disabled={saving}
          onChange={e => void change({ enabled: e.target.checked })} />
        <span>
          <span className="check-name">{t('channels.notice.enable')}</span><br />
          <span className="check-desc">{t('channels.notice.description')}</span>
        </span>
      </label>
      {notice.enabled && <>
        <div className="chan-row" data-setting-anchor="owner-notice-channel">
          <label htmlFor="owner-notice-target">{t('channels.notice.sendTo')}</label>
          <select id="owner-notice-target" value={notice.channel} disabled={saving}
            onChange={e => void change({ channel: e.target.value })}>
            <option value="auto">{t('channels.notice.auto')}</option>
            {missing && <option hidden disabled value={notice.channel}>{notice.channel}</option>}
            {options.map(c => <option key={c.kind} value={c.kind}>
              {c.plugin ? c.plugin.name[locale] : t(`channel.name.${c.kind}`)}
            </option>)}
          </select>
        </div>
        {!notice.available && notice.reason && <div className="hint">{t(`channels.notice.${notice.reason}`)}</div>}
      </>}
      {failed && <div className="hint" role="alert">{t('channels.notice.failed')}</div>}
      <AgentMessageSettings channels={channels} />
    </div>
  )
}

function AgentMessageSettings({ channels }: { channels: ChannelStatus[] }) {
  const { t, locale } = useI18n()
  const { value, saving, failed, save } = useEngineSetting<AgentMessages>('/agent/channels/agent-messages', channels)
  if (!Array.isArray(value?.channels)) return null

  const windows = new Map<number, string[]>()
  for (const c of value.channels) if (c.hours) windows.set(c.hours, [...(windows.get(c.hours) ?? []), c.name[locale]])
  const hints = [...windows].map(([hours, names]) => t('channels.agentMessages.window', { names: new Intl.ListFormat(locale).format(names), hours: String(hours) }))
  if (value.channels.some(c => c.kind === 'qq')) hints.push(t('channels.agentMessages.qq'))
  return (
    <>
      <label className="check-row" data-setting-anchor="agent-messages">
        <input type="checkbox" aria-label={t('channels.agentMessages.enable')} checked={value.enabled} disabled={saving}
          onChange={e => void save({ enabled: e.target.checked })} />
        <span>
          <span className="check-name">{t('channels.agentMessages.enable')}</span><br />
          <span className="check-desc">{t('channels.agentMessages.description')}</span>
        </span>
      </label>
      {value.enabled && value.channels.length > 0 && <>
        <div className="chan-row">
          <label>{t('channels.agentMessages.canUse')}</label>
          <div className="chan-chips">
            {value.channels.map(c => (
              <button type="button" key={c.kind} className={`chan-chip${c.selected ? ' on' : ''}`} aria-pressed={c.selected} disabled={saving}
                onClick={() => void save({ channels: { [c.kind]: !c.selected } })}>{c.name[locale]}</button>
            ))}
          </div>
        </div>
        {hints.length > 0 && <div className="hint">{hints.join(locale === 'zh' ? '' : ' ')}</div>}
      </>}
      {failed && <div className="hint" role="alert">{t('channels.agentMessages.failed')}</div>}
    </>
  )
}

function PairingHint({ peerBound, pairing, liveUntil, busy, renew }: {
  peerBound: boolean
  pairing?: ChannelPairing
  liveUntil?: number | null
  busy: boolean
  renew: () => void
}) {
  const { t } = useI18n()
  const requested = React.useRef(false)
  const [, tick] = React.useReducer(n => n + 1, 0)
  const timedOut = !!pairing && pairing.expiresAt <= Date.now()
  // Another window may have replaced the code, or wrong guesses may have used it up.
  const expired = timedOut || (!!pairing && liveUntil !== undefined && liveUntil !== pairing.expiresAt)
  useEffect(() => {
    // On reopening the page, the status response has no code. Never rotate a legacy owner's code without a click.
    if (peerBound || pairing || busy || requested.current) return
    requested.current = true
    renew()
  }, [peerBound, pairing, busy, renew])
  useEffect(() => {
    if (!pairing || timedOut) return
    const end = window.setTimeout(tick, Math.max(0, pairing.expiresAt - Date.now()))
    const timer = window.setInterval(() => void useChannels.getState().refresh(), 3000)
    return () => { window.clearTimeout(end); window.clearInterval(timer) }
  }, [pairing, timedOut])

  const [before, after] = t('channels.waitingPeer').split('{code}')
  const legacy = peerBound && !pairing
  return (
    <div className="chan-row">
      <span className="hint" style={{ margin: 0 }}>
        {legacy ? t('channels.pairingLegacy') : expired ? t('channels.pairingExpired') : pairing && <>
          {before}<span style={{ fontFamily: 'var(--font-mono)', userSelect: 'all', whiteSpace: 'nowrap' }}>
            {pairing.code.slice(0, 3)} {pairing.code.slice(3)}
          </span>{after}
        </>}
      </span>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={renew}>
        {t(legacy ? 'channels.pair' : 'channels.newCode')}
      </button>
    </div>
  )
}

export function ChannelsTab(p: { cfg: TanguDesktopConfig }) {
  const { t, locale } = useI18n()
  const channels = useChannels((s) => s.channels)
  const available = useChannels((s) => s.available)
  const loaded = useChannels((s) => s.loaded)
  const agentDefs = useApp((s) => s.agentDefs)
  const modelsResp = useApp((s) => s.modelsResp)
  const [expanded, setExpanded] = useState<ChannelKind | null>(null)
  const [codes, setCodes] = useState<Record<string, ChannelPairing & { sessionId: string }>>({})
  useEffect(() => {
    setCodes(prev => {
      const keep = Object.entries(prev).filter(([kind, code]) => channels.some(c =>
        c.kind === kind && c.enabled && c.paired === false && c.pairingSupported && c.connectedSessionId === code.sessionId))
      return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep)
    })
  }, [channels])
  const [busy, setBusy] = useState<Partial<Record<ChannelKind, boolean>>>({})
  const [msg, setMsg] = useState<Partial<Record<ChannelKind, string>>>({})
  // 凭据输入暂存(已保存的 secret 不回显,placeholder 提示已保存;输入后 onBlur 提交)。
  const [creds, setCreds] = useState<Record<string, string>>({})
  const [qr, setQr] = useState<{ loginId: string; img: string; status: string } | null>(null)

  useEffect(() => { void useChannels.getState().refresh() }, [])

  // 微信扫码轮询(2s;confirmed/expired 收尾)。
  useEffect(() => {
    if (!qr) return
    let canceled = false
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const r = await pollWechatLogin(homeTarget(), qr.loginId)
          if (canceled) return
          if (r.status === 'confirmed') {
            setQr(null)
            setMsg((m) => ({ ...m, wechat: t('channels.connectedMsg') }))
            await useChannels.getState().refresh()
            void useApp.getState().refreshSessions(p.cfg)
          } else if (r.status === 'expired' || r.status === 'failed') {
            setQr(null)
            setMsg((m) => ({ ...m, wechat: r.detail || t('channels.qrExpired') }))
          } else {
            setQr((cur) => (cur && cur.loginId === qr.loginId ? { ...cur, status: r.status } : cur))
          }
        } catch (e: any) {
          if (canceled) return
          setQr(null)
          setMsg((m) => ({ ...m, wechat: t('channels.connectFailed', { e: e?.message || e }) }))
        }
      })()
    }, 2000)
    return () => { canceled = true; window.clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qr?.loginId])

  const withBusy = async (kind: ChannelKind, fn: () => Promise<void>): Promise<void> => {
    setBusy((b) => ({ ...b, [kind]: true }))
    setMsg((m) => ({ ...m, [kind]: '' }))
    try {
      await fn()
    } catch (e: any) {
      setMsg((m) => ({ ...m, [kind]: t('channels.connectFailed', { e: e?.message || e }) }))
    } finally {
      setBusy((b) => ({ ...b, [kind]: false }))
    }
  }

  const save = (kind: ChannelKind, patch: ChannelConfigPatch) => void withBusy(kind, async () => {
    await useChannels.getState().save(kind, patch)
  })

  const doConnect = (ch: ChannelStatus) => void withBusy(ch.kind, async () => {
    if (ch.kind === 'wechat') {
      if (!ch.enabled) await useChannels.getState().save('wechat', { enabled: true })
      const r = await startWechatLogin(homeTarget(), { approval_mode: ch.approvalMode })
      setQr({ loginId: r.loginId, img: r.qrcodeImg, status: 'pending' })
    } else {
      const r = await useChannels.getState().connect(ch.kind)
      if (r.pairing) showCode(ch.kind, r.sessionId, r.pairing)
      setMsg((m) => ({ ...m, [ch.kind]: t('channels.connectedAs', { label: r.label || '' }) }))
    }
  })

  const showCode = (kind: ChannelKind, sessionId: string, pairing: ChannelPairing) => {
    // The last status still describes the previous code. Without this the new one would read as expired until the next poll.
    useChannels.setState(s => ({ channels: s.channels.map(c => c.kind === kind && c.pairingExpiresAt !== undefined ? { ...c, pairingExpiresAt: pairing.expiresAt } : c) }))
    setCodes(prev => ({ ...prev, [kind]: { ...pairing, sessionId } }))
  }

  const doDisconnect = (ch: ChannelStatus) => void withBusy(ch.kind, async () => {
    // 微信按「活跃绑定的账号」断开(iLink 可存多账号,runtime[0] 未必是活跃那个)。
    const accountId = ch.kind === 'wechat' ? (ch.accountId || ch.runtime[0]?.accountId) : undefined
    await useChannels.getState().disconnect(ch.kind, accountId)
    setMsg((m) => ({ ...m, [ch.kind]: t('channels.disconnected') }))
  })

  // 收件箱转发 senders 的全量候选(agent slugs + 系统 + 云端)。
  const senderOptions: Array<{ id: string; label: string }> = [
    ...agentDefs.map((a) => ({ id: a.slug, label: agentName(a) })),
    { id: 'system', label: t('channels.senderSystem') },
    { id: 'server', label: t('channels.senderServer') },
  ]

  const toggleSender = (ch: ChannelStatus, id: string) => {
    const cur = ch.inboxForward.senders
    let next: 'all' | string[]
    if (cur === 'all') next = senderOptions.map((o) => o.id).filter((x) => x !== id) // 从全量里减去该项
    else next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    save(ch.kind, { inboxForward: { enabled: ch.inboxForward.enabled, senders: next } })
  }

  const llmModels = (modelsResp?.models || []).filter((m) => !m.modelType || m.modelType === 'llm')
  const imageModels = (modelsResp?.models || []).filter((m) => m.modelType === 'image_gen')

  const statusOf = (ch: ChannelStatus): { on: boolean; text: string } => {
    if (!ch.enabled) return { on: false, text: t('channels.status.disabled') }
    const running = ch.runtime.some((r) => r.running)
    const label = ch.runtime.find((r) => r.label)?.label
    return running
      ? { on: true, text: label ? `${t('channels.status.connected')} · ${label}` : t('channels.status.connected') }
      : { on: false, text: t('channels.status.notConnected') }
  }

  if (!loaded) return <SettingsState icon={<Loader2 size={19} />} title={t('channels.loadingTitle')} description={t('channels.loadingHint')} busy />
  if (!available) return (
    <SettingsState
      icon={<MessageCircle size={19} />}
      title={t('channels.notAvailable')}
      description={t('channels.notAvailableHint')}
      actions={<button className="btn ghost sm" onClick={() => void useChannels.getState().refresh()}><RefreshCw size={12} />{t('common.refresh')}</button>}
    />
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="hint">{t('channels.intro')}</div>
      <OwnerNoticeSettings channels={channels} />
      {[...KINDS, ...channels.filter((c) => c.plugin).map((c) => c.kind)].map((kind) => {
        const ch = channels.find((c) => c.kind === kind)
        if (!ch) return null
        const st = statusOf(ch)
        const open = expanded === kind
        const isBusy = !!busy[kind]
        // 已有会话、还没认主时只需配对，不重新连接。
        const bound = ch.enabled && !!ch.connectedSessionId
        const showPairing = bound && ch.paired === false && ch.pairingSupported === true
        return (
          <div key={kind} className="field chan-card">
            <button type="button" className="chan-head" onClick={() => setExpanded(open ? null : kind)}>
              {ICONS[kind] ?? <Bot size={16} />}
              <span className="chan-name">{ch.plugin ? ch.plugin.name[locale] : t(`channel.name.${kind}`)}</span>
              <span className="chan-status">
                <span className={`mini-dot${st.on ? ' ok' : ''}`} />
                {st.text}
              </span>
              <label className="chan-switch" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={ch.enabled}
                  disabled={isBusy}
                  onChange={(e) => save(kind, { enabled: e.target.checked })}
                />
                {t('channels.enable')}
              </label>
            </button>
            {open && (
              <div className="chan-body">
                {/* ── 连接 ── */}
                {kind === 'telegram' && (
                  <div className="chan-row">
                    <label>{t('channels.botToken')}</label>
                    <input
                      type="password"
                      style={{ flex: 1, minWidth: 180 }}
                      value={creds['tg.token'] ?? ''}
                      placeholder={ch.credentials.botTokenSet ? t('channels.secretSaved') : '123456:ABC-DEF…'}
                      onChange={(e) => setCreds((c) => ({ ...c, 'tg.token': e.target.value }))}
                      onBlur={() => {
                        const v = (creds['tg.token'] || '').trim()
                        if (v) { save(kind, { botToken: v }); setCreds((c) => ({ ...c, 'tg.token': '' })) }
                      }}
                    />
                  </div>
                )}
                {kind === 'qq' && (
                  <>
                    <div className="chan-row">
                      <label>AppID</label>
                      <input
                        style={{ flex: 1, minWidth: 140 }}
                        value={creds['qq.id'] ?? ch.credentials.appId}
                        onChange={(e) => setCreds((c) => ({ ...c, 'qq.id': e.target.value }))}
                        onBlur={() => {
                          const v = (creds['qq.id'] || '').trim()
                          if (v && v !== ch.credentials.appId) save(kind, { appId: v })
                        }}
                      />
                      <label>AppSecret</label>
                      <input
                        type="password"
                        style={{ flex: 1, minWidth: 140 }}
                        value={creds['qq.secret'] ?? ''}
                        placeholder={ch.credentials.appSecretSet ? t('channels.secretSaved') : ''}
                        onChange={(e) => setCreds((c) => ({ ...c, 'qq.secret': e.target.value }))}
                        onBlur={() => {
                          const v = (creds['qq.secret'] || '').trim()
                          if (v) { save(kind, { appSecret: v }); setCreds((c) => ({ ...c, 'qq.secret': '' })) }
                        }}
                      />
                    </div>
                    <div className="hint">{t('channels.qqHint')}</div>
                  </>
                )}
                {kind === 'telegram' && <div className="hint">{t('channels.botTokenHint')}</div>}
                {ch.plugin && (
                  <>
                    <div className="chan-row">
                      {ch.plugin.fields.map((f) => {
                        const ck = `${kind}.${f.key}`
                        // 状态只回显 appId 明文;其余已保存的只给布尔 → 占位提示「已保存」。
                        const echo = !f.secret && f.key === 'appId' ? ch.credentials.appId : ''
                        const isSet = f.key === 'botToken' ? ch.credentials.botTokenSet : f.key === 'appId' ? ch.credentials.appIdSet : ch.credentials.appSecretSet
                        return (
                          <React.Fragment key={f.key}>
                            <label>{f.label[locale]}</label>
                            <input
                              type={f.secret ? 'password' : 'text'}
                              style={{ flex: 1, minWidth: 140 }}
                              value={creds[ck] ?? echo}
                              placeholder={!echo && isSet ? t('channels.secretSaved') : ''}
                              onChange={(e) => setCreds((c) => ({ ...c, [ck]: e.target.value }))}
                              onBlur={() => {
                                const v = (creds[ck] || '').trim()
                                if (!v || v === echo) return
                                save(kind, { [f.key]: v })
                                if (f.secret) setCreds((c) => ({ ...c, [ck]: '' }))
                              }}
                            />
                          </React.Fragment>
                        )
                      })}
                    </div>
                    {ch.plugin.hint && <div className="hint">{ch.plugin.hint[locale]}</div>}
                  </>
                )}

                <div className="chan-row">
                  {!bound && (
                    <button className="btn sm" disabled={isBusy} onClick={() => doConnect(ch)}>
                      {isBusy ? <Loader2 size={13} className="spin" /> : null}
                      {kind === 'wechat' ? t('channels.scanConnect') : t('channels.connect')}
                    </button>
                  )}
                  {bound && (
                    <button className="btn ghost sm" disabled={isBusy} onClick={() => doDisconnect(ch)}>
                      {t('channels.disconnect')}
                    </button>
                  )}
                  {bound && !ch.peerBound && !showPairing && <span className="hint" style={{ margin: 0 }}>
                    {kind === 'wechat' || ch.plugin?.multiPeer ? t('channels.waitingContact') : t('channels.waitingPeerLegacy')}
                  </span>}
                  {msg[kind] && <span className="hint" style={{ margin: 0 }}>{msg[kind]}</span>}
                </div>
                {showPairing && ch.connectedSessionId && <PairingHint key={ch.connectedSessionId}
                  peerBound={ch.peerBound} busy={isBusy} liveUntil={ch.pairingExpiresAt}
                  pairing={codes[kind]?.sessionId === ch.connectedSessionId ? codes[kind] : undefined}
                  renew={() => void withBusy(kind, async () => {
                    const pairing = await newChannelPairing(homeTarget(), kind)
                    if (ch.connectedSessionId) showCode(kind, ch.connectedSessionId, pairing)
                  })} />}
                {!bound && ch.groupReleased && <div className="hint">
                  {t(ch.paired === undefined ? 'channels.groupReleasedLegacy' : 'channels.groupReleased')}
                </div>}
                {kind === 'wechat' && qr && (
                  <div className="wechat-login-box">
                    <QrImage value={qr.img} size={132} className="wechat-qr" />
                    <div className="hint">{t('channels.scanQrHint')}</div>
                  </div>
                )}
                <div className="hint">{t('channels.newSessionHint')}</div>

                {/* ── 通道会话 ── */}
                <div className="settings-sec settings-sec--gap">{t('channels.sessionsSec')}</div>
                <label className="check-row">
                  <input type="checkbox" checked={ch.sessions} onChange={(e) => save(kind, { sessions: e.target.checked })} />
                  <span>
                    <span className="check-name">{t('channels.sessions')}</span><br />
                    <span className="check-desc">{t('channels.sessionsHint')}</span>
                  </span>
                </label>
                <div className="chan-row">
                  <label>{t('channels.approval')}</label>
                  <select value={ch.approvalMode} onChange={(e) => save(kind, { approvalMode: e.target.value })}>
                    <option value="readonly">{t('channels.approval.readonly')}</option>
                    <option value="auto-edit">{t('channels.approval.autoEdit')}</option>
                    <option value="full-auto">{t('channels.approval.fullAuto')}</option>
                  </select>
                </div>
                <div className="chan-row">
                  <label>{t('channels.defaultAgent')}</label>
                  <select value={ch.agentSlug} onChange={(e) => save(kind, { agentSlug: e.target.value })}>
                    <option value="">{t('channels.followDefault')}</option>
                    {agentDefs.map((a) => <option key={a.slug} value={a.slug}>{agentName(a)}</option>)}
                  </select>
                </div>
                <div className="chan-row">
                  <label>{t('channels.defaultModel')}</label>
                  <select value={ch.modelId} onChange={(e) => save(kind, { modelId: e.target.value })}>
                    <option value="">{t('channels.followDefault')}</option>
                    {llmModels.map((m) => <option key={`${m.source}-${m.id}`} value={m.id}>{m.name}</option>)}
                  </select>
                </div>
                <div className="chan-row">
                  <label>{t('channels.imageModel')}</label>
                  <select value={ch.imageModelId} onChange={(e) => save(kind, { imageModelId: e.target.value })}>
                    <option value="">{t('channels.followGlobal')}</option>
                    {imageModels.map((m) => <option key={`${m.source}-${m.id}`} value={m.id}>{m.name}</option>)}
                  </select>
                </div>
                <div className="chan-row">
                  <label>{t('channels.ttsModel')}</label>
                  <input
                    style={{ flex: 1, minWidth: 140 }}
                    value={creds[`${kind}.tts`] ?? ch.ttsModelId}
                    placeholder={t('channels.ttsModelPlaceholder')}
                    onChange={(e) => setCreds((c) => ({ ...c, [`${kind}.tts`]: e.target.value }))}
                    onBlur={() => {
                      const v = creds[`${kind}.tts`]
                      if (v !== undefined && v.trim() !== ch.ttsModelId) save(kind, { ttsModelId: v.trim() })
                    }}
                  />
                  <label>{t('channels.ttsVoice')}</label>
                  <input
                    style={{ width: 110 }}
                    value={creds[`${kind}.voice`] ?? ch.ttsVoice}
                    onChange={(e) => setCreds((c) => ({ ...c, [`${kind}.voice`]: e.target.value }))}
                    onBlur={() => {
                      const v = creds[`${kind}.voice`]
                      if (v !== undefined && v.trim() !== ch.ttsVoice) save(kind, { ttsVoice: v.trim() })
                    }}
                  />
                </div>

                {/* ── 收件箱转发(与通道会话独立) ── */}
                <div className="settings-sec settings-sec--gap">{t('channels.forwardSec')}</div>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={ch.inboxForward.enabled}
                    onChange={(e) => save(kind, { inboxForward: { enabled: e.target.checked, senders: ch.inboxForward.senders } })}
                  />
                  <span>
                    <span className="check-name">{t('channels.forward')}</span><br />
                    <span className="check-desc">{t('channels.forwardHint')}</span>
                  </span>
                </label>
                {ch.inboxForward.enabled && (
                  <div className="chan-row" style={{ alignItems: 'flex-start' }}>
                    <label style={{ paddingTop: 3 }}>{t('channels.forwardSenders')}</label>
                    <div className="chan-chips">
                      <button
                        className={`chan-chip${ch.inboxForward.senders === 'all' ? ' on' : ''}`}
                        onClick={() => save(kind, { inboxForward: { enabled: true, senders: ch.inboxForward.senders === 'all' ? [] : 'all' } })}
                      >
                        {t('channels.forwardAll')}
                      </button>
                      {senderOptions.map((o) => {
                        const on = ch.inboxForward.senders === 'all' || ch.inboxForward.senders.includes(o.id)
                        return (
                          <button key={o.id} className={`chan-chip${on ? ' on' : ''}`} onClick={() => toggleSender(ch, o.id)}>
                            {o.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
