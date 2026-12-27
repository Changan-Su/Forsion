/**
 * 设置 → 模型 → 模型与服务(2026-11-26 方案 C2 + 第一轮 C 的两个弹窗,方案页 docs/ToBeImproved/自定义模型添加与管理方案_2026-11-26/):
 *  - SourceChips:页顶一排「来源」胶囊(Forsion 云端 / 订阅账号 / 每条 API 连接),带状态点,点开浮层管 Key、检测、删除。
 *    取代原来「提供方」整页;连接名建好后不在这里改(改名 = 另存一条那套语义不再暴露)。
 *  - AddConnectionDialog:服务商胶囊 + Key,粘上自动拉取并检测;下一步交给 AddModelsDialog,选完模型才一起写盘。
 *  - AddModelsDialog:按连接搜索、即时添加、多选或粘贴 ID。
 * 写盘一律走 window.tangu.saveProvider(整条连接,带原有的全部字段),和旧编辑器同一条路。
 */
import { isImeKeyEvent } from '@lcl/engine/ime'
import { ViewportLayer } from '../amadeus/components/Dialogs'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Clapperboard, ExternalLink, Loader2, LogIn, Plus, RefreshCw, Search, Trash2, X, ChevronRight, ArrowLeft, ClipboardList, MessagesSquare, AudioLines, Image, Undo2, SlidersHorizontal } from 'lucide-react'
import { OverlayAt } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import type { DirectProviderConfig } from '../types'
import type { EngineTarget } from '../services/engine/target'
import { fetchProviderModels, testProviderConnection } from '../services/backendService'
import { PROVIDER_PRESETS, presetProviderId } from './providerPresets'
import { addModels, parseModelIds, restoreModelLists, sameConnection, type ModelAddition, isCommonModel, LIST_KINDS, modelsIn, mutateProvider, scrubKey, pickKindOf, providerModelCount, readProviderStatus, STATUS_EVENT, writeProviderStatus, type ListKind, type ProviderStatus } from './providerModels'
import './modelServices.css'

registerMessages({
  'msvc.done': { zh: '完成', en: 'Done' },
  'msvc.back': { zh: '返回', en: 'Back' },
  'msvc.edit': { zh: '编辑连接', en: 'Edit connection' },
  'msvc.searchQuick': { zh: '搜索模型或粘贴模型 ID', en: 'Search or paste model IDs' },
  'msvc.quickHint': { zh: '↑ ↓ 选择，回车添加，Esc 关闭', en: '↑ ↓ Select · Enter to add · Esc to close' },
  'msvc.batch': { zh: '多选', en: 'Select multiple' },
  'msvc.unbatch': { zh: '退出多选', en: 'Exit selection' },
  'msvc.select': { zh: '全选结果（{n}）', en: 'Select all ({n})' },
  'msvc.unselect': { zh: '取消全选', en: 'Deselect all' },
  'msvc.paste': { zh: '按 ID 添加', en: 'Add by ID' },
  'msvc.pasteHint': { zh: '每行一个模型 ID，或用逗号分隔。', en: 'Separate model IDs with commas or line breaks.' },
  'msvc.skipped': { zh: '已跳过 {n} 项（重复、已有或含空格）', en: 'Skipped {n} duplicate, existing or invalid entries' },
  'msvc.unverified': { zh: '清单外，未验证', en: 'Unlisted, unverified' },
  'msvc.removePick': { zh: '移除', en: 'Remove' },
  'msvc.pickN': { zh: '选中 {n} 个', en: 'Select {n}' },
  'msvc.savedN': { zh: '已添加 {n} 个模型', en: 'Added {n} models' },
  'msvc.undo': { zh: '撤销', en: 'Undo' },
  'msvc.undone': { zh: '已撤销添加', en: 'Addition undone' },
  'msvc.changed': { zh: '连接已更改，请重新打开模型列表。', en: 'Connection changed. Reopen the model list.' },
  'msvc.undoOpen': { zh: '撤销后该连接将允许任意对话模型名。继续吗？', en: 'Undoing will allow any chat model ID on this connection. Continue?' },
  'msvc.discard': { zh: '放弃未保存的选择？', en: 'Discard unsaved selections?' },
  'msvc.more': { zh: '选择', en: 'Select' },
  'msvc.sources': { zh: '来源', en: 'Sources' },
  'msvc.cloud': { zh: 'Forsion 云端', en: 'Forsion Cloud' },
  'msvc.cloudIn': { zh: '已登录 · {count} 个模型由后台统一配置', en: 'Signed in · {count} models managed by Forsion' },
  'msvc.cloudOut': { zh: '未登录。登录后可以直接用云端的模型，按额度计费。', en: 'Signed out. Sign in to use cloud models, billed by quota.' },
  'msvc.manageAccount': { zh: '管理账号', en: 'Manage account' },
  'msvc.subIn': { zh: '已登录 · 用订阅额度，不计 Forsion 积分', en: 'Signed in · uses your subscription, not Forsion points' },
  'msvc.subOut': { zh: '未登录', en: 'Signed out' },
  'msvc.signIn': { zh: '登录', en: 'Sign in' },
  'msvc.signInAgain': { zh: '重新登录', en: 'Sign in again' },
  'msvc.addConnection': { zh: '添加服务商', en: 'Add provider' },
  'msvc.address': { zh: '地址', en: 'Address' },
  'msvc.key': { zh: 'API Key', en: 'API key' },
  'msvc.keySaved': { zh: '已保存 · …{tail}', en: 'Saved · …{tail}' },
  'msvc.keyNone': { zh: '没有 Key（本地端点）', en: 'No key (local endpoint)' },
  'msvc.keyReplace': { zh: '粘贴新的 Key 替换', en: 'Paste a new key to replace' },
  'msvc.models': { zh: '模型', en: 'Models' },
  'msvc.modelCount': { zh: '{n} 个模型 ›', en: '{n} models ›' },
  'msvc.anyModel': { zh: '任意模型名（未登记）', en: 'Any model name (none listed)' },
  'msvc.saveAndTest': { zh: '保存并检测', en: 'Save and test' },
  'msvc.retest': { zh: '重新检测', en: 'Test again' },
  'msvc.delete': { zh: '删除连接', en: 'Delete connection' },
  'msvc.deleteConfirm': { zh: '确认删除', en: 'Confirm delete' },
  'msvc.deleteHint': { zh: '模型菜单里不再出现 {name} 的模型；已有会话保留。', en: '{name} models leave the model menu. Existing chats stay.' },
  'msvc.statusOk': { zh: '已连接 · {when}', en: 'Connected · {when}' },
  'msvc.statusBad': { zh: '连不上：{msg}', en: 'Failed: {msg}' },
  'msvc.statusNone': { zh: '没检测过', en: 'Not tested yet' },
  'msvc.testing': { zh: '检测中…', en: 'Testing…' },
  'msvc.justNow': { zh: '刚刚', en: 'just now' },
  'msvc.minAgo': { zh: '{n} 分钟前', en: '{n} min ago' },
  'msvc.hourAgo': { zh: '{n} 小时前', en: '{n} h ago' },
  'msvc.dayAgo': { zh: '{n} 天前', en: '{n} d ago' },
  'msvc.advanced': { zh: '高级：名称、地址、协议', en: 'Advanced: name, address, protocol' },
  'msvc.pickService': { zh: '选服务商', en: 'Choose a provider' },
  'msvc.custom': { zh: '自定义', en: 'Custom' },
  'msvc.keyFor': { zh: '{name} 的 API Key', en: '{name} API key' },
  'msvc.getKey': { zh: '去 {name} 拿 Key', en: 'Get a key from {name}' },
  'msvc.found': { zh: '已连接 · {n} 个模型可选', en: 'Connected · {n} models available' },
  'msvc.foundNoList': { zh: '已连接 · 这个地址不给模型清单，下一步手动填模型名', en: 'Connected · this endpoint has no model list; enter model names next' },
  'msvc.listOnly': { zh: '拉到 {n} 个模型，但用这个 Key 调用失败：{msg}', en: 'Found {n} models, but a call with this key failed: {msg}' },
  'msvc.next': { zh: '连接并选模型', en: 'Connect and choose models' },
  'msvc.nextAnyway': { zh: '仍然下一步', en: 'Continue anyway' },
  'msvc.cancel': { zh: '取消', en: 'Cancel' },
  'msvc.nameTaken': { zh: '这个名称已经有连接了', en: 'A connection already uses this name' },
  'msvc.addModels': { zh: '添加模型', en: 'Add models' },
  'msvc.searchModels': { zh: '搜索模型…', en: 'Search models…' },
  'msvc.f.common': { zh: '常用', en: 'Popular' },
  'msvc.f.llm': { zh: '对话', en: 'Chat' },
  'msvc.f.image': { zh: '图像与视频', en: 'Image and video' },
  'msvc.f.voice': { zh: '语音', en: 'Voice' },
  'msvc.f.all': { zh: '全部', en: 'All' },
  'msvc.kind.llm': { zh: '对话', en: 'Chat' },
  'msvc.kind.image': { zh: '图像生成', en: 'Image generation' },
  'msvc.kind.video': { zh: '视频生成', en: 'Video generation' },
  'msvc.kind.tts': { zh: '朗读', en: 'Read aloud' },
  'msvc.kind.asr': { zh: '语音识别', en: 'Speech recognition' },
  'msvc.kind.off': { zh: '不支持', en: 'Not supported' },
  'msvc.added': { zh: '已添加', en: 'Added' },
  'msvc.kindHint': { zh: '类型按名字认，添加后可在 ⋯ 里改', en: 'Types are guessed from names; change them later under ⋯' },
  'msvc.manual': { zh: '手动填模型名', en: 'Enter a model name' },
  'msvc.manualAdd': { zh: '添加', en: 'Add' },
  'msvc.noService': { zh: '没有想要的服务？添加连接…', en: 'Need another service? Add a connection…' },
  'msvc.picked': { zh: '已选 {n} 个', en: '{n} selected' },
  'msvc.addN': { zh: '添加 {n} 个', en: 'Add {n}' },
  'msvc.saveConnOnly': { zh: '只保存连接', en: 'Save connection only' },
  'msvc.loading': { zh: '正在拉取模型清单…', en: 'Fetching the model list…' },
  'msvc.fetchFailed': { zh: '拉不到模型清单：{msg}。可以手动填模型名。', en: 'Couldn’t fetch the model list: {msg}. You can enter model names.' },
  'msvc.emptyFilter': { zh: '没有符合的模型', en: 'No matching models' },
  'msvc.noConnections': { zh: '还没有自带 Key 的连接。', en: 'No connections with your own key yet.' },
  'msvc.saveFailed': { zh: '保存失败：{msg}', en: 'Couldn’t save: {msg}' },
})

const hostOf = (url: string): string => { try { const u = new URL(url); return `${u.host}${u.pathname.replace(/\/+$/, '')}` } catch { return url } }
const errText = (e: unknown): string => String((e as { message?: string })?.message || e)

export function statusAge(at: number, t: (k: string, v?: Record<string, unknown>) => string, now = Date.now()): string {
  const min = Math.floor((now - at) / 60000)
  if (min < 1) return t('msvc.justNow')
  if (min < 60) return t('msvc.minAgo', { n: min })
  const h = Math.floor(min / 60)
  return h < 24 ? t('msvc.hourAgo', { n: h }) : t('msvc.dayAgo', { n: Math.floor(h / 24) })
}

/** 检测一条连接:拿已登记的第一个对话模型去调一次(没有就只验地址)。结果记进本机状态。 */
async function testConnection(target: EngineTarget, cp: Pick<DirectProviderConfig, 'providerId' | 'baseUrl' | 'apiKey' | 'protocol' | 'modelIds'>, modelId?: string): Promise<ProviderStatus> {
  try {
    const r = await testProviderConnection(target, { baseUrl: cp.baseUrl, apiKey: cp.apiKey || undefined, protocol: cp.protocol, modelId: modelId || cp.modelIds?.[0] })
    const st = { ok: r.success, at: Date.now(), ...(r.success ? {} : { message: scrubKey(r.message, cp.apiKey) }) }
    if (cp.providerId) writeProviderStatus(cp.providerId, st)
    return st
  } catch (e) {
    const st = { ok: false, at: Date.now(), message: scrubKey(errText(e), cp.apiKey) }
    if (cp.providerId) writeProviderStatus(cp.providerId, st)
    return st
  }
}

// ── 锚定浮层(同 CapabilityMenu 的定位与关闭规则,内容是表单) ──

function Popover({ anchor, onClose, children, label }: { anchor: HTMLElement; onClose: () => void; children: React.ReactNode; label: string }) {
  const box = useRef<HTMLDivElement | null>(null)
  const rectOf = () => { const r = anchor.getBoundingClientRect(); return { x: r.left, y: r.bottom + 6, top: r.top } }
  const [at, setAt] = useState(rectOf)
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose() }
    const move = (e: Event) => {
      if (box.current?.contains(e.target as Node)) return
      if (!anchor.isConnected) { onClose(); return }
      const next = rectOf()
      if (Math.abs(next.x - at.x) > 1 || Math.abs(next.y - at.y) > 1) setAt(next)
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isImeKeyEvent(e)) { e.stopPropagation(); onClose(); anchor.focus() } }
    document.addEventListener('pointerdown', down)
    document.addEventListener('scroll', move, true)
    window.addEventListener('resize', move)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('scroll', move, true); window.removeEventListener('resize', move); document.removeEventListener('keydown', key, true) }
  })
  return createPortal(<div className="ui-popover-backdrop" style={{ pointerEvents: 'none' }}>
    <OverlayAt style={{ pointerEvents: 'auto' }} x={at.x} y={at.y} anchorTop={at.top} innerRef={(el) => { box.current = el }}
      className="ui-popover msvc-pop" role="dialog" aria-label={label}>{children}</OverlayAt>
  </div>, document.body)
}

// ── 来源胶囊 ──

export interface SourceChipsProps {
  target: EngineTarget
  providers: DirectProviderConfig[]
  onProviders: (list: DirectProviderConfig[]) => void
  cloud: { signedIn: boolean; count: number } | null
  onManageCloud: () => void
  subs: Array<{ id: string; loggedIn: boolean }>
  subBusy: string | null
  onSubLogin: (id: string) => void
  /** 浮层里点「N 个模型」:模型清单只看这条连接。 */
  onShowModels: (providerId: string) => void
}

type ChipKey = 'cloud' | `sub:${string}` | `conn:${string}`

export function SourceChips(p: SourceChipsProps) {
  const { t } = useI18n()
  const [status, setStatus] = useState<Record<string, ProviderStatus>>(readProviderStatus)
  const [open, setOpen] = useState<{ key: ChipKey; el: HTMLElement } | null>(null)
  useEffect(() => {
    const reread = () => setStatus(readProviderStatus())
    window.addEventListener(STATUS_EVENT, reread)
    return () => window.removeEventListener(STATUS_EVENT, reread)
  }, [])
  const toggle = (key: ChipKey) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const el = e.currentTarget
    setOpen((cur) => (cur?.key === key ? null : { key, el }))
  }
  // 写盘的每条连接都画成连接胶囊(同旧提供方页);订阅账号与某条连接同名(如 xAI 预设缺省叫 xai)时只画连接 ——
  // 引擎让显式连接优先,真正在用的是它,它的 Key / 地址 / 删除也得有处管(评审两轮 P2)
  const conns = p.providers
  const connIds = new Set(conns.map((cp) => cp.providerId))
  const subs = p.subs.filter((s) => !connIds.has(s.id))
  const dot = (st: ProviderStatus | undefined) => <span className={`msvc-dot${st ? (st.ok ? ' is-ok' : ' is-bad') : ''}`} aria-hidden="true" />
  return <div className="msvc-sources" data-setting-anchor="model-sources">
    <span className="msvc-sources-label">{t('msvc.sources')}</span>
    {p.cloud && <button type="button" className="msvc-chip" aria-expanded={open?.key === 'cloud'} onClick={toggle('cloud')}>
      <span className={`msvc-dot${p.cloud.signedIn ? ' is-ok' : ''}`} aria-hidden="true" />{t('msvc.cloud')}</button>}
    {subs.map((s) => <button key={s.id} type="button" className="msvc-chip" aria-expanded={open?.key === `sub:${s.id}`} onClick={toggle(`sub:${s.id}`)}>
      <span className={`msvc-dot${s.loggedIn ? ' is-ok' : ''}`} aria-hidden="true" />{s.id}</button>)}
    {conns.map((cp) => <button key={cp.providerId} type="button" className="msvc-chip" data-provider={cp.providerId} aria-expanded={open?.key === `conn:${cp.providerId}`} onClick={toggle(`conn:${cp.providerId}`)}>
      {dot(status[cp.providerId])}{cp.providerId}</button>)}
    {open && <Popover anchor={open.el} onClose={() => setOpen(null)} label={open.key === 'cloud' ? t('msvc.cloud') : open.key.slice(open.key.indexOf(':') + 1)}>
      {open.key === 'cloud' && p.cloud && <div className="msvc-pop-body">
        <div className="msvc-pop-head"><span className={`msvc-dot${p.cloud.signedIn ? ' is-ok' : ''}`} />{t('msvc.cloud')}</div>
        <p className="msvc-pop-note">{p.cloud.signedIn ? t('msvc.cloudIn', { count: p.cloud.count }) : t('msvc.cloudOut')}</p>
        <div className="msvc-pop-foot"><button type="button" className="btn ghost sm" onClick={() => { setOpen(null); p.onManageCloud() }}>{t('msvc.manageAccount')}</button></div>
      </div>}
      {open.key.startsWith('sub:') && (() => {
        const s = p.subs.find((x) => `sub:${x.id}` === open.key)
        if (!s) return null
        return <div className="msvc-pop-body">
          <div className="msvc-pop-head"><span className={`msvc-dot${s.loggedIn ? ' is-ok' : ''}`} />{s.id}</div>
          <p className="msvc-pop-note">{s.loggedIn ? t('msvc.subIn') : t('msvc.subOut')}</p>
          <div className="msvc-pop-foot"><button type="button" className="btn ghost sm" disabled={p.subBusy === s.id} onClick={() => p.onSubLogin(s.id)}>
            {p.subBusy === s.id ? <Loader2 size={12} className="spin" /> : <LogIn size={12} />}{t(s.loggedIn ? 'msvc.signInAgain' : 'msvc.signIn')}</button></div>
        </div>
      })()}
      {open.key.startsWith('conn:') && (() => {
        const cp = p.providers.find((x) => `conn:${x.providerId}` === open.key)
        return cp ? <ConnectionPanel key={cp.providerId} cp={cp} target={p.target} status={status[cp.providerId]}
          onStatus={(st) => setStatus((cur) => ({ ...cur, [cp.providerId]: st }))}
          onSaved={(list) => p.onProviders(list)}
          onDeleted={(list) => { setOpen(null); writeProviderStatus(cp.providerId, null); setStatus(readProviderStatus()); p.onProviders(list) }}
          onShowModels={() => { setOpen(null); p.onShowModels(cp.providerId) }} /> : null
      })()}
    </Popover>}
  </div>
}

function ConnectionPanel({ cp, target, status, onStatus, onSaved, onDeleted, onShowModels, onBusy }: {
  cp: DirectProviderConfig; target: EngineTarget; status?: ProviderStatus
  onStatus: (st: ProviderStatus) => void; onSaved: (list: DirectProviderConfig[]) => void; onDeleted: (list: DirectProviderConfig[]) => void; onShowModels: () => void; onBusy?: (busy: boolean) => void
}) {
  const { t } = useI18n()
  const [key, setKey] = useState('')
  const [adv, setAdv] = useState(false)
  const [url, setUrl] = useState(cp.baseUrl)
  const [protocol, setProtocol] = useState(cp.protocol || 'openai')
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null)
  const [confirmDel, setConfirmDel] = useState(false)
  const [msg, setMsg] = useState('')
  const n = providerModelCount(cp)
  // 导入的 openai-responses 等连接不画协议选择,原样留住
  const protocolEditable = !cp.protocol || cp.protocol === 'openai' || cp.protocol === 'anthropic-messages'
  const dirty = !!key.trim() || url.trim().replace(/\/+$/, '') !== cp.baseUrl || (protocolEditable && protocol !== (cp.protocol || 'openai'))
  const run = async (save: boolean) => {
    onBusy?.(true); setBusy(save ? 'save' : 'test'); setMsg('')
    try {
      let next = cp
      if (save && dirty) {
        // 只带用户在浮层里改过的字段:别处改过地址时只换 Key 不会把地址改回去(评审二轮 P1)
        const newUrl = url.trim().replace(/\/+$/, '')
        const patch: Partial<DirectProviderConfig> = { ...(newUrl !== cp.baseUrl ? { baseUrl: newUrl } : {}), ...(key.trim() ? { apiKey: key.trim() } : {}), ...(protocolEditable && protocol !== (cp.protocol || 'openai') ? { protocol: protocol as 'openai' | 'anthropic-messages' } : {}) }
        const list = await mutateProvider(cp.providerId, (cur) => ({ ...cur, ...patch }))
        next = list.find((x) => x.providerId === cp.providerId) ?? { ...cp, ...patch }
        setKey('')
        onSaved(list)
      }
      onStatus(await testConnection(target, next))
    } catch (e) { setMsg(t('msvc.saveFailed', { msg: errText(e) })) } finally { setBusy(null); onBusy?.(false) }
  }
  const del = async () => {
    if (!confirmDel) { setConfirmDel(true); return }
    onBusy?.(true); setBusy('delete')
    try { onDeleted(await window.tangu!.deleteProvider!(cp.providerId)) } catch (e) { setMsg(t('msvc.saveFailed', { msg: errText(e) })); setBusy(null); onBusy?.(false) }
  }
  const statusLine = busy === 'test' || busy === 'save'
    ? <span className="msvc-stat"><Loader2 size={12} className="spin" />{t('msvc.testing')}</span>
    : status ? <span className={`msvc-stat ${status.ok ? 'is-ok' : 'is-bad'}`} title={status.message}>{status.ok ? t('msvc.statusOk', { when: statusAge(status.at, t) }) : t('msvc.statusBad', { msg: (status.message || '').slice(0, 60) })}</span>
      : <span className="msvc-stat">{t('msvc.statusNone')}</span>
  return <div className="msvc-pop-body" data-connection={cp.providerId}>
    <div className="msvc-pop-head"><span className={`msvc-dot${status ? (status.ok ? ' is-ok' : ' is-bad') : ''}`} />{cp.providerId}</div>
    <div className="msvc-pop-status">{statusLine}</div>
    <div className="msvc-pop-row"><span>{t('msvc.address')}</span><span className="msvc-pop-v" title={cp.baseUrl}>{hostOf(cp.baseUrl)}</span></div>
    <div className="msvc-pop-row"><span>{t('msvc.key')}</span>
      <input type="password" autoComplete="off" value={key} placeholder={cp.apiKey ? t('msvc.keySaved', { tail: cp.apiKey.slice(-4) }) : t('msvc.keyNone')} aria-label={t('msvc.keyReplace')} onChange={(e) => setKey(e.target.value)} /></div>
    <div className="msvc-pop-row"><span>{t('msvc.models')}</span>
      {n ? <button type="button" className="msvc-link" onClick={onShowModels}>{t('msvc.modelCount', { n })}</button> : <span className="msvc-pop-v">{t('msvc.anyModel')}</span>}</div>
    <button type="button" className="msvc-adv" aria-expanded={adv} onClick={() => setAdv((a) => !a)}><ChevronRight size={13} data-motion="chevron" data-open={adv} aria-hidden="true" />{t('msvc.advanced')}</button>
    {adv && <div className="msvc-adv-fields">
      <label><span>{t('msvc.address')}</span><input value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      {protocolEditable && <label><span>{t('prov.protocol')}</span><select value={protocol} onChange={(e) => setProtocol(e.target.value as 'openai' | 'anthropic-messages')}>
        <option value="openai">{t('prov.protocol.openai')}</option><option value="anthropic-messages">{t('prov.protocol.anthropic-messages')}</option></select></label>}
    </div>}
    {msg && <p className="msvc-pop-note is-bad" role="alert">{msg}</p>}
    {confirmDel && <p className="msvc-pop-note">{t('msvc.deleteHint', { name: cp.providerId })}</p>}
    <div className="msvc-pop-foot">
      {dirty
        ? <button type="button" className="btn primary sm" disabled={!!busy || !url.trim()} onClick={() => void run(true)}>{busy === 'save' && <Loader2 size={12} className="spin" />}{t('msvc.saveAndTest')}</button>
        : <button type="button" className="btn ghost sm" disabled={!!busy} onClick={() => void run(false)}><RefreshCw size={12} className={busy === 'test' ? 'spin' : ''} />{t('msvc.retest')}</button>}
      <span className="grow" />
      <button type="button" className={`btn ghost sm${confirmDel ? ' msvc-danger' : ''}`} disabled={!!busy} onClick={() => void del()} onBlur={() => setConfirmDel(false)}>
        {busy === 'delete' ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}{t(confirmDel ? 'msvc.deleteConfirm' : 'msvc.delete')}</button>
    </div>
  </div>
}

// ── 弹窗外壳 ──

function Dialog({ title, size, onClose, children, foot, busy, tools }: { tools?: React.ReactNode; title: string; size: 'sm' | 'md'; onClose: () => void; children: React.ReactNode; foot: React.ReactNode; busy?: boolean }) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDivElement>(null)
  const [previous] = useState(() => document.activeElement)
  useEffect(() => {
    if (!dialog.current?.contains(previous)) dialog.current?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [previous])
  return createPortal(
    <ViewportLayer className="u-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div ref={dialog} tabIndex={-1} className={`modal modal-${size} msvc-dialog`} role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeKeyEvent(e)) { e.stopPropagation(); if (!busy) onClose() }
          if (e.key !== 'Tab') return
          const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, textarea:enabled'))
            .filter(node => !node.closest('[inert]') && node.getClientRects().length)
          const first = nodes[0], last = nodes[nodes.length - 1]
          if (!first || e.target === e.currentTarget || e.target === (e.shiftKey ? first : last)) {
            e.preventDefault()
            if (first) (e.shiftKey ? last : first).focus()
          }
        }}>
        <div className="modal-head"><span className="grow">{title}</span>{tools}
          <button type="button" className="icon-btn" aria-label={t('msvc.cancel')} onClick={onClose} disabled={busy}><X size={15} /></button></div>
        <div className="msvc-dialog-body" inert={!!busy}>{children}</div>
        <div className="msvc-dialog-foot">{foot}</div>
      </div>
    </ViewportLayer>, document.body)
}

// ── 添加连接 ──

/** fetched:undefined = 还没拉过(检测没跑完就点了下一步,添加模型弹窗自己拉);null = 拉失败。 */
export interface ConnectionDraft { status?: ProviderStatus; cp: DirectProviderConfig; fetched?: string[] | null; fetchError?: string }

export function AddConnectionDialog({ target, providers, onClose, onNext, onSaved }: {
  target: EngineTarget; providers: DirectProviderConfig[]; onClose: () => void; onNext: (draft: ConnectionDraft) => void
  onSaved: (list: DirectProviderConfig[], id: string) => void
}) {
  const { t } = useI18n()
  const [preset, setPreset] = useState('openai')
  const chosen = PROVIDER_PRESETS.find((x) => x.id === preset)
  const custom = !chosen
  const [adv, setAdv] = useState(false)
  const [pidInput, setPidInput] = useState<string | null>(null)
  const [urlInput, setUrlInput] = useState<string | null>(null)
  const [protoInput, setProtoInput] = useState<'openai' | 'anthropic-messages' | null>(null)
  const [key, setKey] = useState('')
  const pid = (pidInput ?? (chosen ? presetProviderId(chosen.id, providers) : '')).trim()
  const url = (urlInput ?? chosen?.baseUrl ?? '').trim().replace(/\/+$/, '')
  const protocol = protoInput ?? chosen?.protocol ?? 'openai'
  const name = chosen ? chosen.name || t(`prov.preset.${chosen.id}`) : ''
  const taken = providers.some((x) => x.providerId === pid)
  // 检测:拉清单 + 拿一个模型试调。按 (url, key, protocol) 记一份,改了就作废
  const [probe, setProbe] = useState<{ sig: string; state: 'busy' | 'ok' | 'bad'; fetched: string[] | null; message?: string } | null>(null)
  const sig = `${url}\n${key}\n${protocol}`
  const seq = useRef(0)
  const check = async () => {
    if (!url) return
    const my = ++seq.current
    setProbe({ sig, state: 'busy', fetched: null })
    let fetched: string[] | null = null, fetchError = ''
    try { fetched = (await fetchProviderModels(target, { baseUrl: url, apiKey: key || undefined, protocol })).map((m) => m.id) } catch (e) { fetchError = scrubKey(errText(e), key) || '' }
    if (my !== seq.current) return
    const tryModel = fetched?.find(isCommonModel) || fetched?.find((id) => pickKindOf(id) === 'llm')
    const st = await testConnection(target, { providerId: '', baseUrl: url, apiKey: key || undefined, protocol }, tryModel)
    if (my !== seq.current) return
    setProbe({ sig, state: st.ok ? 'ok' : 'bad', fetched, message: st.ok ? undefined : (st.message || fetchError) })
  }
  // 粘上 Key 停一会儿自动检测(本地端点没有 Key:自定义里填好地址后点「检测」或直接下一步)
  useEffect(() => {
    if (!key.trim() || !url) return
    const timer = window.setTimeout(() => void check(), 700)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])
  // 输入变了 / 弹窗关了:在途的那次(含没 Key 时手点的检测)作废,不再接着发试调(评审 P3)
  useEffect(() => () => { seq.current++ }, [sig])
  const current = probe?.sig === sig ? probe : null
  const openKey = (href: string) => { if (window.tangu?.openExternal) void window.tangu.openExternal(href); else window.open(href, '_blank', 'noopener') }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const next = async (only: boolean) => {
    const cp: DirectProviderConfig = { providerId: pid, baseUrl: url, ...(key.trim() ? { apiKey: key.trim() } : {}), ...(protocol !== 'openai' ? { protocol } : {}) }
    if (only) {
      setSaving(true)
      try {
        const list = await mutateProvider(pid, cur => cur, cp)
        if (current) writeProviderStatus(pid, { ok: current.state === 'ok', at: Date.now(), message: current.message })
        onSaved(list, pid)
      } catch (e) {
        setError(errText(e) === 'provider-exists' ? t('msvc.nameTaken') : t('msvc.saveFailed', { msg: scrubKey(errText(e), key) }))
        setSaving(false)
      }
      return
    }
    onNext({ cp, status: current ? { ok: current.state === 'ok', at: Date.now(), message: current.message } : undefined, fetched: current && current.state !== 'busy' ? current.fetched : undefined })
  }
  const canNext = !!pid && !!url && !taken && current?.state !== 'busy' && (custom || !!key.trim())
  const statusLine = !current ? null
    : current.state === 'busy' ? <span className="msvc-stat"><Loader2 size={12} className="spin" />{t('msvc.testing')}</span>
      : current.state === 'ok' ? <span className="msvc-stat is-ok"><Check size={13} />{current.fetched?.length ? t('msvc.found', { n: current.fetched.length }) : t('msvc.foundNoList')}</span>
        : <span className="msvc-stat is-bad" title={current.message}>{current.fetched?.length ? t('msvc.listOnly', { n: current.fetched.length, msg: (current.message || '').slice(0, 80) }) : t('msvc.statusBad', { msg: (current.message || '').slice(0, 80) })}</span>
  const field = (label: string, input: React.ReactNode) => <label className="msvc-field"><span>{label}</span>{input}</label>
  const fields = <>
    {field(t('prov.name'), <input value={pid} placeholder={t('settings.customProvider.idPlaceholder')} onChange={(e) => setPidInput(e.target.value.trim())} />)}
    {taken && <p className="msvc-pop-note is-bad">{t('msvc.nameTaken')}</p>}
    {field('Base URL', <input value={urlInput ?? chosen?.baseUrl ?? ''} placeholder={t('settings.customProvider.baseUrlPlaceholder')} onChange={(e) => setUrlInput(e.target.value)} />)}
    {field(t('prov.protocol'), <select value={protocol} onChange={(e) => setProtoInput(e.target.value as 'openai' | 'anthropic-messages')}>
      <option value="openai">{t('prov.protocol.openai')}</option><option value="anthropic-messages">{t('prov.protocol.anthropic-messages')}</option></select>)}
  </>
  return <Dialog title={t('msvc.addConnection')} size="sm" busy={saving} onClose={onClose} foot={<>
    <span className="grow" />
    <button type="button" className="btn ghost sm" disabled={saving} onClick={onClose}>{t('msvc.cancel')}</button>
    {custom && !current && <button type="button" className="btn ghost sm" disabled={!url} onClick={() => void check()}><RefreshCw size={12} />{t('msvc.retest')}</button>}
    <button type="button" className="btn ghost sm" disabled={!canNext || saving} onClick={() => void next(true)}>{t('msvc.saveConnOnly')}</button>
    <button type="button" className="btn primary sm" disabled={!canNext || saving} onClick={() => void next(false)}>{t(current?.state === 'bad' ? 'msvc.nextAnyway' : 'msvc.next')}</button>
  </>}>
    {error && <span role="alert" className="msvc-pop-note is-bad">{error}</span>}
    <span className="msvc-label">{t('msvc.pickService')}</span>
    <div className="msvc-pick" role="group" aria-label={t('msvc.pickService')}>
      {PROVIDER_PRESETS.map((x) => <button key={x.id} type="button" className="msvc-chip" aria-pressed={preset === x.id}
        onClick={() => { if (x.id === preset) return; setKey(''); setPreset(x.id); setPidInput(null); setUrlInput(null); setProtoInput(null) }}>{x.name || t(`prov.preset.${x.id}`)}</button>)}
      <button type="button" className="msvc-chip" aria-pressed={custom} onClick={() => { if (!preset) return; setKey(''); setPreset(''); setPidInput(null); setUrlInput(null); setProtoInput(null); setAdv(true) }}>{t('msvc.custom')}</button>
    </div>
    {field(custom ? t('msvc.key') : t('msvc.keyFor', { name }), <input type="password" autoComplete="off" value={key} placeholder={custom ? '' : 'sk-…'} onChange={(e) => setKey(e.target.value)} autoFocus />)}
    <div className="msvc-inline">{statusLine}<span className="grow" />
      {chosen?.keyUrl && <button type="button" className="msvc-link" onClick={() => openKey(chosen.keyUrl!)}>{t('msvc.getKey', { name })}<ExternalLink size={11} aria-hidden="true" /></button>}</div>
    {custom ? fields : <>
      <button type="button" className="msvc-adv" aria-expanded={adv} onClick={() => setAdv((a) => !a)}><ChevronRight size={13} data-motion="chevron" data-open={adv} aria-hidden="true" />{t('msvc.advanced')}</button>
      {adv && <div className="msvc-adv-fields">{fields}</div>}
    </>}
  </Dialog>
}

// ── 添加模型 ──

type Filter = 'llm' | 'image' | 'voice' | 'all'
const inFilter = (id: string, f: Filter): boolean => {
  const k = pickKindOf(id)
  return f === 'all' ? true : f === 'voice' ? k === 'tts' || k === 'asr' : f === 'image' ? k === 'image' || k === 'video' : k === f
}

interface AddModelProps {
  onAddition: (change?: ModelAddition) => void
  target: EngineTarget
  providers: DirectProviderConfig[]
  draft?: ConnectionDraft
  initialProviderId?: string | null
  onClose: () => void
  onSaved: (list: DirectProviderConfig[], id: string) => void
}

export function AddModelsDialog(props: AddModelProps) {
  const [src, setSrc] = useState(props.draft?.cp.providerId ?? props.initialProviderId)
  const [created, setCreated] = useState(false)
  const draft = created ? undefined : props.draft
  const cp = draft?.cp ?? props.providers.find(x => x.providerId === src) ?? props.providers[0]
  const { t } = useI18n()
  if (!cp) return <Dialog size="sm" title={t('msvc.addModels')} onClose={props.onClose} foot={null}>{t('msvc.noConnections')}</Dialog>
  return <ProviderCatalog key={cp.providerId} {...props} cp={cp} draft={draft} onSwitch={setSrc}
    onSaved={(list, id) => { setCreated(true); props.onSaved(list, id) }} />
}

export function ModelUndoNotice({ change, onSaved, onDismiss }: {
  change: ModelAddition; onSaved: (list: DirectProviderConfig[]) => void; onDismiss: () => void
}) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async () => {
    if (!change.before.modelIds?.length && change.after.modelIds?.length && !window.confirm(t('msvc.undoOpen'))) return
    setBusy(true)
    try {
      onSaved(await mutateProvider(change.after.providerId, cur => restoreModelLists(cur, change)))
      onDismiss()
    } catch (e) {
      setError(errText(e) === 'stale' ? t('msvc.changed') : t('msvc.saveFailed', { msg: scrubKey(errText(e), change.after.apiKey) }))
      setBusy(false)
    }
  }
  return <div className="msvc-inline msvc-undo" role="status">
    <span className="grow">{error || t('msvc.savedN', { n: change.count })}</span>
    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run()}><Undo2 size={14}/>{t('msvc.undo')}</button>
    <button type="button" className="icon-btn" disabled={busy} aria-label={t('msvc.done')} onClick={onDismiss}><X size={14}/></button>
  </div>
}

function ProviderCatalog({ cp, onAddition, providers, target, draft, onSaved, onClose, onSwitch }: AddModelProps & {
  cp: DirectProviderConfig; onSwitch: (id: string) => void
}) {
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<string[] | null>(draft?.fetched ?? null)
  const [failure, setFailure] = useState('')
  const [filter, setFilter] = useState<Filter | 'picked'>('all')
  const [query, setQuery] = useState('')
  const [paste, setPaste] = useState<string | null>(null)
  const [batch, setBatch] = useState(false)
  const [picks, setPicks] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<ModelAddition>()
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState(() => draft?.status ?? readProviderStatus()[cp.providerId])
  const [active, setActive] = useState(-1)
  const scroll = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const { providerId, baseUrl, apiKey, protocol } = cp

  useEffect(() => {
    if (catalog !== null) return
    let cancelled = false
    const load = async () => {
      try {
        const ms = await fetchProviderModels(target, { baseUrl, apiKey: apiKey || undefined, protocol })
        if (!cancelled) setCatalog(ms.map(m => m.id))
      } catch (e) {
        if (cancelled) return
        setFailure(t('msvc.fetchFailed', { msg: scrubKey(errText(e), apiKey) }))
        setCatalog([])
      }
    }
    void load()
    return () => { cancelled = true }
  }, [baseUrl, apiKey, protocol, target, catalog, t])

  const existing = useMemo(() => new Set(LIST_KINDS.flatMap(k => modelsIn(cp, k))), [cp])
  const selected = new Set(picks)
  const all = [...new Set([...(catalog ?? []), ...existing, ...picks])]
  const terms = query.trim().toLowerCase().split(/\s+/)
  const shown = (filter === 'picked' ? picks : all.filter(id => inFilter(id, filter)))
    .filter(id => terms.every(term => id.toLowerCase().includes(term)))
  const literal = shown.indexOf(query.trim())
  const exact = literal >= 0 ? literal : shown.findIndex(id => id.toLowerCase() === query.trim().toLowerCase())
  if (exact > 0) shown.unshift(...shown.splice(exact, 1))
  const enabled = (id: string) => !existing.has(id) && (selected.has(id) || pickKindOf(id) !== 'off')
  const available = shown.filter(enabled)
  const allSelected = available.length > 0 && available.every(id => selected.has(id))
  const preview = parseModelIds(paste ?? '', new Set([...existing, ...picks]))
  const incoming = new Set(catalog)
  const back = () => { setPaste(null); setEditing(false); setError('') }
  const discard = () => !(picks.length || paste?.trim()) || window.confirm(t('msvc.discard'))
  const close = () => {
    if (busy) return
    if (editing || paste !== null) { back(); return }
    if (discard()) onClose()
  }
  useEffect(() => {
    setActive(-1)
    if (scroll.current) scroll.current.scrollTop = 0
  }, [query, filter, paste !== null])

  const write = async (ids: string[], restoring?: ModelAddition) => {
    if (busy) return
    if (restoring && !restoring.before.modelIds?.length && restoring.after.modelIds?.length && !window.confirm(t('msvc.undoOpen'))) return
    setBusy(true)
    setError('')
    try {
      let change: ModelAddition | undefined
      const latest = await mutateProvider(providerId, cur => {
        if (restoring) return restoreModelLists(cur, restoring)
        if (!sameConnection(cur, cp)) throw new Error('stale')
        const after = addModels(cur, ids.map(id => ({ id, ...(pickKindOf(id) === 'off' ? { kind: 'llm' as ListKind } : {}) })))
        change = { before: cur, after, count: providerModelCount(after) - providerModelCount(cur) }
        return after
      }, draft?.cp)
      if (draft?.status) writeProviderStatus(providerId, draft.status)
      onSaved(latest, providerId)
      const count = change?.count ?? 0
      setUndo(count ? change : undefined)
      onAddition(count ? change : undefined)
      setNotice(restoring ? t('msvc.undone') : count ? t('msvc.savedN', { n: count }) : t('msvc.added'))
      setPicks([]); setBatch(false); setPaste(null); setActive(-1)
      if (filter === 'picked') setFilter('all')
      requestAnimationFrame(() => { search.current?.focus({ preventScroll: true }); search.current?.select() })
    } catch (e) {
      setError(errText(e) === 'provider-exists' ? t('msvc.nameTaken') : errText(e) === 'stale' ? t('msvc.changed')
        : t('msvc.saveFailed', { msg: scrubKey(errText(e), apiKey) }))
    } finally { setBusy(false) }
  }
  const choose = (id: string) => {
    if (!enabled(id) || busy) return
    if (!batch) { void write([id]); return }
    setPicks(selected.has(id) ? picks.filter(x => x !== id) : [...picks, id])
  }
  const keyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && !isImeKeyEvent(e) && query) { e.stopPropagation(); setQuery(''); return }
    if (e.key === 'Enter' && !isImeKeyEvent(e)) {
      e.preventDefault()
      const id = active >= 0 ? shown[active] : shown[0]
      if (id) choose(id)
      else if (query.trim()) setPaste(query)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const step = e.key === 'ArrowDown' ? 1 : -1
    let n = active < 0 && step < 0 ? shown.length - 1 : active + step
    while (shown[n] && !enabled(shown[n])) n += step
    if (!shown[n]) return
    setActive(n)
    scroll.current?.querySelectorAll('.msvc-model')[n]?.scrollIntoView({ block: 'nearest' })
  }

  if (editing) return <Dialog size="sm" title={t('msvc.edit')} onClose={back} busy={busy} foot={
    <button type="button" className="btn ghost sm" onClick={back} disabled={busy}>{t('msvc.back')}</button>}>
    <ConnectionPanel cp={cp} target={target} status={status} onStatus={setStatus} onBusy={setBusy}
      onShowModels={back} onSaved={list => {
        onSaved(list, providerId); onAddition(); setUndo(undefined); setNotice(''); setFailure(''); setCatalog(null)
        setQuery(''); setFilter(picks.length ? 'picked' : 'all')
      }} onDeleted={list => { writeProviderStatus(providerId, null); onAddition(); onSaved(list, providerId); onClose() }} />
  </Dialog>
  const title = paste !== null ? t('msvc.paste') : t('msvc.addModels')
  const foot = paste !== null ? <>
    <button type="button" className="btn ghost sm" disabled={busy} onClick={back}><ArrowLeft size={14}/>{t('msvc.back')}</button>
    <span className="grow msvc-sub">{t('msvc.skipped', { n: preview.skipped })}</span>
    <button type="button" className="btn primary sm" disabled={busy || !preview.ids.length} onClick={() => {
      if (!batch) { void write(preview.ids); return }
      setPicks([...picks, ...preview.ids]); setFilter('picked'); setQuery(''); back()
    }}>{t(batch ? 'msvc.pickN' : 'msvc.addN', { n: preview.ids.length })}</button>
  </> : batch ? <>
    <button type="button" disabled={busy || !available.length} className="btn ghost sm" onClick={() => {
      const result = new Set(picks)
      available.forEach(id => allSelected ? result.delete(id) : result.add(id))
      setPicks([...result])
    }}>{t(allSelected ? 'msvc.unselect' : 'msvc.select', { n: available.length })}</button>
    <span className="grow" />
    <button type="button" className="msvc-link" disabled={busy} onClick={() => { setFilter('picked'); setQuery('') }}>{t('msvc.picked', { n: picks.length })}</button>
    <button type="button" className="btn primary sm" disabled={busy || !picks.length} onClick={() => void write(picks)}>{t('msvc.addN', { n: picks.length })}</button>
  </> : <>
    <span className="grow msvc-sub" role="status">{notice || t('msvc.quickHint')}</span>
    {undo && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void write([], undo)}><Undo2 size={14}/>{t('msvc.undo')}</button>}
    <button type="button" className="btn ghost sm" disabled={busy} onClick={close}>{t(draft ? 'msvc.cancel' : 'msvc.done')}</button>
  </>
  return <Dialog size="md" title={title} onClose={close} busy={busy} tools={<>
    <select className="msvc-provider" aria-label={t('msvc.sources')} disabled={busy || !!draft} value={providerId}
      onChange={e => { if (discard()) onSwitch(e.target.value) }}>
      {(draft ? [cp] : providers).map(x => <option key={x.providerId} value={x.providerId}>{x.providerId}</option>)}
    </select>
    <span className="grow" />
    {!draft && paste === null && <button type="button" className="icon-btn" disabled={busy} title={t('msvc.edit')} aria-label={t('msvc.edit')}
      onClick={() => setEditing(true)}><SlidersHorizontal size={16}/></button>}
  </>} foot={<>{busy && <Loader2 className="spin" size={14}/>}{foot}</>}>
    {error && <div className="msvc-pop-note is-bad" role="alert">{error}</div>}
    {paste !== null ? <>
      <textarea className="msvc-ids" autoFocus spellCheck={false} aria-label={t('msvc.pasteHint')} placeholder={t('msvc.pasteHint')}
        value={paste} onChange={e => setPaste(e.target.value)} />
      <div className="msvc-models">
        {preview.ids.map(id => <div key={id} className="msvc-model">
          <span className="msvc-model-name" title={id}>{id}<small>{!incoming.has(id) && t('msvc.unverified') + ' · '}{t(`msvc.kind.${pickKindOf(id) === 'off' ? 'llm' : pickKindOf(id)}`)}</small></span>
          <button type="button" className="btn ghost sm" onClick={() => setPaste(preview.ids.filter(x => x !== id).join('\n'))}>{t('msvc.removePick')}</button>
        </div>)}
      </div>
    </> : <>
      <div className="msvc-search">
        <Search size={16}/>
        <input autoFocus ref={search} value={query} aria-label={t('msvc.searchQuick')} placeholder={t('msvc.searchQuick')}
          onChange={e => setQuery(e.target.value)} onKeyDown={keyDown}
          onPaste={e => {
            const text = e.clipboardData.getData('text').trim()
            if (/[\r\n,，;；]/.test(text)) { e.preventDefault(); setPaste(text) }
          }}/>
        {query && <button type="button" className="icon-btn" aria-label={t('market.clearSearch')} onClick={() => { setQuery(''); search.current?.focus() }}><X size={14}/></button>}
        <button type="button" className="msvc-link" onClick={() => setPaste(query)}><ClipboardList size={15}/>{t('msvc.paste')}</button>
      </div>
      <div className="msvc-toolbar">
        <div className="msvc-filters">
          {(['all', 'llm', 'image', 'voice'] as const).map(f => <button type="button" key={f} aria-pressed={filter === f}
            onClick={() => setFilter(f)}>{t(`msvc.f.${f}`)}</button>)}
        </div>
        <span className="grow msvc-sub">{shown.length}</span>
        <button type="button" className="msvc-link" onClick={() => {
          if (batch && !discard()) return
          setPicks([]); setFilter('all'); setBatch(!batch); setActive(-1)
        }}>{t(batch ? 'msvc.unbatch' : 'msvc.batch')}</button>
      </div>
      <div ref={scroll} className="msvc-models">
        {catalog === null && <p className="msvc-sub">{t('msvc.loading')}</p>}
        {failure && <p className="msvc-sub">{failure}</p>}
        {catalog && !shown.length && <div className="msvc-models-note"><span className="msvc-sub">{t('msvc.emptyFilter')}</span>
          <button type="button" className="btn ghost sm" onClick={() => setPaste(query)}>{t('msvc.paste')}</button></div>}
        {shown.map((id, index) => {
          const kind = pickKindOf(id), added = existing.has(id), picked = selected.has(id)
          const Icon = added || picked ? Check : kind === 'image' ? Image : kind === 'video' ? Clapperboard : kind === 'tts' || kind === 'asr' ? AudioLines : MessagesSquare
          return <button type="button" key={id} title={id} className={'msvc-model' + (active === index ? ' active' : '')}
            disabled={!enabled(id)} aria-pressed={batch ? picked : undefined} onClick={() => choose(id)}>
            <span className="msvc-symbol"><Icon size={16}/></span>
            <span className="msvc-model-name">{id.slice(id.lastIndexOf('/') + 1).replace(/-/g, ' ').replace(/\b(gpt|glm|tts|asr)\b/gi, x => x.toUpperCase()).replace(/^./, x => x.toUpperCase())}<small>{id}</small></span>
            {added ? t('msvc.added') : !enabled(id) ? t('msvc.kind.off') : picked ? <Check size={15}/> :
              <span className="msvc-sub"><Plus size={13}/>{t(batch ? 'msvc.more' : 'msvc.manualAdd')}</span>}
          </button>
        })}
      </div>
    </>}
  </Dialog>
}
