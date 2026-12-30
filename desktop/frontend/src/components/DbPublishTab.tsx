/**
 * 分享卡「发布」页签的多维表版:列出视图,每个视图一个开关、一条公开链接。一条链接只对应一个视图。
 *
 * 视图从本地这份表里读(正在编辑的就是它),链接状态从服务端读。服务端按云端那份建链接,所以发布时带上本地配置的
 * 指纹(viewGuard),对不上就不发。读不到状态时不画开关:画成「关」会让人以为没有公开。
 */
import React, { useEffect, useRef, useState } from 'react'
import { Bell, Check, Clock3, Copy, Eye, Hash, MessageSquare, PenLine, QrCode, UserCheck, Users } from 'lucide-react'
import { useDbStore } from '@amadeus/store/dbStore'
import { fileReferenceKey } from '@amadeus/store/fileIdentity'
import { shareStopOf } from '../services/desktopShare'
import type { ShareApi } from '../stores/shareTarget'
import { SettingsSwitch } from './SettingsPrimitives'
import { SocialShareButton } from './SocialShareButton'
import { canSharePublishedLink } from '../services/socialShare'
import { dbIcon } from '@amadeus/blocks/database/databaseIcons'
import { viewsOf, type DbView } from '@amadeus-shared/db/schema'
import { publishKindOf, READ_VIEW_TYPES, viewGuard } from '@amadeus-shared/db/publishView'
import { ensureFormColumns, pinFields } from '@amadeus-shared/db/formView'
import { seedFormMode } from '@amadeus/blocks/database/formMode'
import { formColumnNames } from '@amadeus/store/formIntake'
import { registerMessages, useI18n } from '../i18n'
import type { AmadeusCollabQuota, AmadeusFormSettings, AmadeusViewPublish } from '../types'

registerMessages({
  'dbpub.intro': { zh: '选要公开的视图，每个视图一条链接。', en: 'Choose the views to make public. Each view gets its own link.' },
  'dbpub.canView': { zh: '只能看', en: 'View only' },
  'dbpub.canFill': { zh: '能填写', en: 'Can fill in' },
  'dbpub.readHint': { zh: '隐藏的列和筛掉的行不会发出去。', en: 'Hidden columns and filtered-out rows are not sent.' },
  'dbpub.count': { zh: '已发布 {used} / {total} 页，同一张表算一页。', en: 'Published {used} / {total} pages. One database counts as one page.' },
  'dbpub.on': { zh: '已公开，链接已生成', en: 'Public — link ready' },
  'dbpub.off': { zh: '已取消公开，链接立即失效', en: 'No longer public — the link stopped working' },
  'dbpub.qr': { zh: '二维码', en: 'QR code' },
  'dbpub.copy': { zh: '复制链接', en: 'Copy link' },
  'dbpub.loading': { zh: '正在读取发布状态…', en: 'Reading publish status…' },
  'dbpub.loadFailed': { zh: '没有读到发布状态。', en: 'Could not read the publish status.' },
  'dbpub.retry': { zh: '重试', en: 'Try again' },
  'dbpub.outdated': { zh: '按视图发布需要更新 Forsion 服务端和云服务组件。', en: 'Publishing by view needs a newer Forsion server and cloud component.' },
  'dbpub.unreadable': { zh: '没有读到这张表。', en: 'Could not read this database.' },
  'dbpub.orphan': { zh: '不在表里的视图', en: 'View no longer in the table' },
  'dbpub.copyFailed': { zh: '没有复制成功，请选中链接手动复制', en: 'Could not copy. Select the link and copy it manually' },
  'dbpub.lagging': { zh: '云端的内容和这里不一样，等同步完成再发布。', en: 'The cloud copy is different from this one. Publish again after syncing.' },
  'dbpub.blockedInCloud': { zh: '云端那份里，这个视图的类型或筛选不能发布。', en: 'In the cloud copy, this view has a type or filter that cannot be published.' },
  'dbpub.block.note-view': { zh: '行来自笔记，不能单独发布', en: 'Rows come from notes; cannot be published alone' },
  'dbpub.block.combined': { zh: '合并视图不能发布', en: 'Combined views cannot be published' },
  'dbpub.block.unknown-view': { zh: '这种视图不能发布', en: 'This kind of view cannot be published' },
  'dbpub.block.lookup-filter': { zh: '筛选用到引用列或插件列，不能发布', en: 'Filtered by a lookup or plugin column; cannot be published' },
  'dbpub.block.submitter': { zh: '按「提交人」摆放，不能发布', en: 'Arranged by “Submitted by”; cannot be published' },
  'dbpub.formHint': { zh: '对方只看得到题目，看不到表里的数据。', en: 'People only see the questions, never the data in this database.' },
  'dbpub.formHintOwn': { zh: '对方只看得到题目和自己交的回答，看不到表里的数据。', en: 'People only see the questions and their own responses, never the data in this database.' },
  'dbpub.form.on': { zh: '开始收集，链接已生成', en: 'Accepting responses — link ready' },
  'dbpub.form.off': { zh: '已停止收集。再打开还是原来的链接', en: 'No longer accepting responses. Turning it back on keeps the same link' },
  'dbpub.form.received': { zh: '收到 {n} 份', en: '{n} received' },
  'dbpub.form.paused': { zh: '已停止 · 收到 {n} 份', en: 'Stopped · {n} received' },
  'dbpub.form.expired': { zh: '已截止 · 收到 {n} 份', en: 'Past deadline · {n} received' },
  'dbpub.form.full': { zh: '已收满 · {n} 份', en: 'Limit reached · {n} received' },
  'dbpub.form.blocked': { zh: '因为被举报停用了，链接打不开', en: 'Disabled after a report. The link no longer opens' },
  'dbpub.form.login': { zh: '登录后才能填', en: 'Require sign-in' },
  'dbpub.form.loginHint': { zh: '表里会多一列「提交人」。', en: 'Adds a “Submitted by” column to the database.' },
  'dbpub.form.once': { zh: '每人只能填一次', en: 'One response per person' },
  'dbpub.form.viewOwn': { zh: '填写人能看自己的回答', en: 'People can view their response' },
  'dbpub.form.editOwn': { zh: '填写人能修改自己的回答', en: 'People can edit their response' },
  'dbpub.form.viewOwnHint': { zh: '提交后 30 天内，再打开链接就能看到。', en: 'They can open the link again within 30 days of submitting.' },
  'dbpub.form.editOwnHint': { zh: '改的是表里原来那一行。你改过的格子不会被盖掉。', en: 'Edits update the same row. Cells you changed are kept.' },
  'dbpub.form.ownNeedsLogin': { zh: '要先打开「登录后才能填」：不登录认不出是谁交的。', en: 'Turn on “Require sign-in” first. Without it, Forsion cannot tell who responded.' },
  'dbpub.form.closes': { zh: '截止', en: 'Deadline' },
  'dbpub.form.max': { zh: '最多收', en: 'Response limit' },
  'dbpub.form.unit': { zh: '份', en: '' },
  'dbpub.form.thanks': { zh: '提交后显示', en: 'After submitting' },
  'dbpub.form.thanksPlaceholder': { zh: '已收到，谢谢', en: 'Got it, thank you' },
  'dbpub.form.notify': { zh: '有人提交时提醒我', en: 'Notify me of new responses' },
})

export interface DbPublishTabProps {
  collab: ShareApi
  /** 云端路径(建链接用)。 */
  path: string
  /** 本库里的路径(读视图用)。 */
  localPath: string
  /** 打开卡片时所在的视图。 */
  viewId?: string
  fail: (e: unknown) => void
  toast: (msg: string, err?: boolean) => void
}

const SYNC_TRIES = 5, SYNC_WAIT_MS = 2000

type State = { kind: 'loading' } | { kind: 'failed' } | { kind: 'outdated' } | { kind: 'ok'; publishes: AmadeusViewPublish[]; quota: AmadeusCollabQuota; used: number }
/** 错误码。桌面的错误从主进程过来只剩 message,码写在开头的方括号里(Extend 的 coded)。 */
const problemOf = (e: unknown): string => {
  const x = e as { code?: string; status?: number; message?: string }
  if (x?.code) return x.code
  const m = String(x?.message ?? e)
  return /unknown collab fn/.test(m) ? 'OUTDATED' : /\[([A-Z_]+|\d{3})\]/.exec(m)?.[1] ?? String(x?.status ?? '')
}
/** 没有这个接口的服务端回 404,不带码。 */
const outdated = (e: unknown): boolean => ['OUTDATED', '404'].includes(problemOf(e))

export function DbPublishTab({ collab, path, localPath, viewId, fail, toast }: DbPublishTabProps): React.ReactElement {
  const { t } = useI18n()
  const linkOf = (token: string): string => window.amadeusCollab?.publishUrl(token) ?? ''
  const entry = useDbStore((s) => s.entries[fileReferenceKey(localPath, localPath)])
  const db = entry?.data ?? null
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const seq = useRef(0)
  useEffect(() => { void useDbStore.getState().load(localPath, localPath) }, [localPath])

  const load = (): Promise<void> => {
    const mine = ++seq.current
    if (!collab.viewPublishes) { setState({ kind: 'outdated' }); return Promise.resolve() }
    return collab.viewPublishes(path).then(
      (r) => { if (mine === seq.current) setState({ kind: 'ok', ...r }) },
      (e) => { if (mine === seq.current) setState({ kind: outdated(e) ? 'outdated' : 'failed' }) },
    )
  }
  useEffect(() => { setState({ kind: 'loading' }); void load(); return () => { seq.current++ } }, [collab, path]) // eslint-disable-line react-hooks/exhaustive-deps

  if (state.kind === 'outdated') return <div className="amxc-hint">{t('dbpub.outdated')}</div>
  if (state.kind === 'failed') return <div className="amxc-hint">{t('dbpub.loadFailed')} <button className="amxc-link" onClick={() => { setState({ kind: 'loading' }); void load() }}>{t('dbpub.retry')}</button></div>
  if (!db && (entry?.status === 'missing' || entry?.status === 'corrupt')) {
    return <div className="amxc-hint">{t('dbpub.unreadable')} <button className="amxc-link" onClick={() => void useDbStore.getState().reload(localPath, localPath)}>{t('dbpub.retry')}</button></div>
  }
  if (state.kind === 'loading' || !db) return <div className="amxc-hint">{t('dbpub.loading')}</div>

  const ref = fileReferenceKey(localPath, localPath)
  const publishes = state.publishes
  const readable = publishes.filter((p) => p.kind === 'read').map((p) => p.viewId)
  /** 发布问卷前先把表备好:题目清单写死,补上「提交时间」(要登录时再加「提交人」)。 */
  const prepareForm = (viewId: string, submitter: boolean): Promise<void> => {
    const keep = publishes.find((p) => p.viewId === viewId)?.keep
    const now = viewsOf(db).find((v) => v.id === viewId)
    if (now && !now.form?.fields) seedFormMode(localPath, viewId, 'fill')
    useDbStore.getState().mutate(ref, (d) => (!viewsOf(d).some((v) => v.id === viewId) ? d : ensureFormColumns(
      { ...d, views: viewsOf(d).map((v) => (v.id === viewId ? pinFields(d.columns, v, keep) : v)) }, viewId, formColumnNames(), { submitter, hideIn: readable })))
    return useDbStore.getState().flushAll()
  }
  const publish = async (viewId: string): Promise<AmadeusViewPublish> => {
    if (viewsOf(db).find((v) => v.id === viewId)?.type === 'form') await prepareForm(viewId, !!publishes.find((p) => p.viewId === viewId)?.settings?.login)
    else await useDbStore.getState().flushAll()
    // 云端那份可能还没追上刚改的:等一会儿再试,仍对不上才说
    for (let left = SYNC_TRIES; ; left--) {
      const now = useDbStore.getState().entries[ref]?.data ?? db
      const view = viewsOf(now).find((v) => v.id === viewId)
      try { return await collab.publishView!(path, viewId, view && viewGuard(now, view)) } catch (e) {
        if (!left || !['STALE', 'VIEW_NOT_FOUND'].includes(problemOf(e))) throw e
        await new Promise((r) => setTimeout(r, SYNC_WAIT_MS))
      }
    }
  }
  const setForm = (live: AmadeusViewPublish, patch: Partial<AmadeusFormSettings>): Promise<void> =>
    (patch.login ? prepareForm(live.viewId, true) : Promise.resolve()).then(() => collab.updateViewPublish!(live.token, patch, live.vaultId)).then((next) => {
      setState((s) => (s.kind === 'ok' ? { ...s, publishes: s.publishes.map((p) => (p.token === live.token ? { ...p, ...next } : p)) } : s))
      window.dispatchEvent(new Event('amadeus:shares-changed'))
    }, (e) => { fail(e); return load() })

  const toggle = (view: Pick<DbView, 'id'> & Partial<DbView>, live: AmadeusViewPublish | undefined): void => {
    if (busy) return
    setBusy(view.id)
    const on = !live || live.state === 'paused'
    void (on ? publish(view.id) : collab.revokeViewPublish!(live!.token, live!.vaultId).then(() => live!)).then(async ({ kind }) => {
      await load()
      window.dispatchEvent(new Event('amadeus:shares-changed'))
      toast(t(`dbpub.${kind === 'form' ? 'form.' : ''}${on ? 'on' : 'off'}`))
    }, (e) => {
      const code = problemOf(e)
      if (shareStopOf(e)) fail(e)
      else if (code === 'VIEW_BLOCKED') toast(t('dbpub.blockedInCloud'), true)
      else if (['VIEW_NOT_FOUND', 'DB_UNREADABLE', 'STALE'].includes(code)) toast(t('dbpub.lagging'), true)
      else fail(Object.assign(new Error(String((e as Error)?.message ?? e).replace(/^.*?\[[A-Z_]+\] /, '')), { code }))
      return load()
    }).finally(() => setBusy(null))
  }

  return (
    <div className="amxc-body amxc-views">
      <div className="amxc-hint">{t('dbpub.intro')}</div>
      {viewsOf(db).map((view) => {
        const can = publishKindOf(db, view)
        const kind = 'kind' in can ? can.kind : null
        const block = 'block' in can ? can.block : null
        // 只按视图认:视图后来改成发不了的类型时,链接虽然打不开,改回来又会公开,所以仍要看得到、关得掉
        const live = state.publishes.find((p) => p.viewId === view.id)
        return (
          <ViewRow key={view.id} view={view} current={view.id === viewId} live={live} busy={busy === view.id}
            tag={block ? t(`dbpub.block.${block}`) : t(kind === 'form' ? 'dbpub.canFill' : 'dbpub.canView')}
            disabled={!!busy || (!!block && !live)} onToggle={() => toggle(view, live)} onForm={setForm} canShare={kind === live?.kind} url={live ? linkOf(live.token) : ''} toast={toast} />
        )
      })}
      {state.publishes.filter((p) => p.state !== 'paused' && !viewsOf(db).some((v) => v.id === p.viewId)).map((p) => (
        <ViewRow key={p.token} view={{ id: p.viewId, name: t('dbpub.orphan'), type: 'table' }} current={false} live={p} busy={busy === p.viewId} disabled={!!busy}
          tag="" onToggle={() => toggle({ id: p.viewId }, p)} url={linkOf(p.token)} toast={toast} />
      ))}
      <div className="amxc-hint">{t('dbpub.count', { used: state.used, total: Number.isFinite(state.quota.publish) && state.quota.publish !== null ? state.quota.publish : t('share.unlimited') })}</div>
    </div>
  )
}

function ViewRow({ view, tag, live, current, disabled, busy, url, onToggle, onForm, toast, canShare }: {
  view: DbView; tag: string; live?: AmadeusViewPublish; current: boolean; disabled: boolean; busy: boolean; url: string; onToggle: () => void
  canShare?: boolean
  /** 没有 = 视图已经不在,只能关。 */
  onForm?: (live: AmadeusViewPublish, patch: Partial<AmadeusFormSettings>) => Promise<void>; toast: DbPublishTabProps['toast']
}): React.ReactElement {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [qrOf, setQr] = useState<{ url: string; src: string } | null>(null)
  const qr = qrOf?.url === url ? qrOf.src : null
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (current) row.current?.scrollIntoView({ block: 'nearest' }) }, [current])
  const copy = (): void => { void navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200) }, () => toast(t('dbpub.copyFailed'), true)) }
  const showQr = (): void => {
    if (qr) { setQr(null); return }
    void import('qrcode').then((m) => m.toDataURL(url, { margin: 1, width: 320 })).then((src) => setQr({ url, src })).catch(() => {})
  }
  const on = !!live && live.state !== 'paused'
  const status = live?.kind !== 'form' ? null : live.blocked ? 'blocked' : live.state === 'open' ? 'received' : live.state
  return (
    <div ref={row} className="amxc-view-row" data-view={view.id} data-on={on ? '' : undefined}>
      <div className="amxc-frow">
        <span className="amxc-row-ic">{dbIcon(READ_VIEW_TYPES.has(view.type) || view.type === 'form' ? view.type : 'kanban')}</span>
        <span className="amxc-view-name" title={view.name}>{view.name}</span>
        <span className="amxc-view-tag">{status ? t(`dbpub.form.${status}`, { n: live!.received ?? 0 }) : tag}</span>
        <SettingsSwitch checked={on} label={view.name} disabled={disabled || busy} onChange={onToggle} />
      </div>
      {on && (
        <>
          <div className="amxc-frow">
            <input className="amxc-input" readOnly value={url} onFocus={(e) => e.target.select()} />
            {canShare && !disabled && canSharePublishedLink(live) && <SocialShareButton url={url} toast={toast} />}
            <button className="amxc-ic" title={t('dbpub.qr')} aria-label={t('dbpub.qr')} aria-pressed={!!qr} onClick={showQr}><QrCode size={14} /></button>
            <button className="amxc-ic" title={t('dbpub.copy')} aria-label={t('dbpub.copy')} onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
          </div>
          {qr && <img className="amxc-qr" src={qr} alt={t('dbpub.qr')} />}
          {onForm && live.kind === 'form' && live.settings && <FormSettings settings={live.settings} features={live.features ?? []} onChange={(p) => onForm(live, p)} />}
          <div className="amxc-hint">{t(live.kind !== 'form' ? 'dbpub.readHint' : live.settings?.login && live.settings.viewOwn ? 'dbpub.formHintOwn' : 'dbpub.formHint')}</div>
        </>
      )}
    </div>
  )
}

/** 点一个开关要发的设置。关掉前一个,靠它的几个在同一次请求里一起关:服务端不收「关登录、开着查看」。旧服务端不认得的键不发;已经开着的照发,不然关不掉。 */
function flagPatch(key: keyof AmadeusFormSettings, on: boolean, features: string[], now: AmadeusFormSettings): Partial<AmadeusFormSettings> {
  const off = on ? [] : key === 'login' ? ['viewOwn', 'editOwn'] : key === 'viewOwn' ? ['editOwn'] : []
  return { [key]: on, ...Object.fromEntries(off.filter((k) => features.includes(k) || now[k as 'editOwn']).map((k) => [k, false])) }
}

/** 问卷的收集设置。改一项存一项,先按改后的显示,按点的先后一个个存;没存成的由上层重取后退回原来的。 */
function FormSettings({ settings, features, onChange }: { settings: AmadeusFormSettings; features: string[]; onChange: (patch: Partial<AmadeusFormSettings>) => Promise<void> }): React.ReactElement {
  const { t } = useI18n()
  const [ahead, setAhead] = useState<Partial<AmadeusFormSettings>>({})
  const queue = useRef<Promise<void>>(Promise.resolve())
  const s = { ...settings, ...ahead }
  const save = (patch: Partial<AmadeusFormSettings>): void => {
    setAhead((a) => ({ ...a, ...patch }))
    const settle = (): void => setAhead((a) => Object.fromEntries(Object.entries(a).filter(([k, v]) => !(k in patch) || patch[k as keyof AmadeusFormSettings] !== v)))
    queue.current = queue.current.then(() => onChange(patch)).then(settle, settle)
  }
  const enter = (e: React.KeyboardEvent<HTMLInputElement>): void => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }
  const row = (icon: React.ReactNode, key: string, control: React.ReactNode, off = false): React.ReactElement => (
    <div className="amxc-frow amxc-form-row" data-setting={key} data-off={off || undefined}><span className="amxc-row-ic">{icon}</span><span className="amxc-row-name">{t(`dbpub.form.${key}`)}</span>{control}</div>
  )
  type Flag = 'login' | 'once' | 'notify' | 'viewOwn' | 'editOwn'
  /** 前一个开关没开,这一个用不了:查看要登录,修改要能查看。 */
  const waits = (key: Flag): boolean => (key === 'viewOwn' ? !s.login : key === 'editOwn' && !(s.login && s.viewOwn))
  const flag = (key: Flag): React.ReactElement => <SettingsSwitch checked={!!s[key] && !waits(key)} disabled={waits(key)} label={t(`dbpub.form.${key}`)} onChange={(v) => save(flagPatch(key, v, features, s))} />
  // 服务端暂时写不了表时 features 里没有 editOwn:已经开着的照样显示、能关,关了就不能再开
  const views = features.includes('viewOwn'), edits = features.includes('editOwn') || !!s.editOwn
  return (
    <div className="amxc-form">
      {row(<Users size={14} />, 'login', flag('login'))}
      {s.login && <div className="amxc-hint amxc-form-sub">{t('dbpub.form.loginHint')}</div>}
      {s.login && row(<UserCheck size={14} />, 'once', flag('once'))}
      {views && row(<Eye size={14} />, 'viewOwn', flag('viewOwn'), waits('viewOwn'))}
      {views && s.login && s.viewOwn && <div className="amxc-hint amxc-form-sub">{t('dbpub.form.viewOwnHint')}</div>}
      {views && edits && row(<PenLine size={14} />, 'editOwn', flag('editOwn'), waits('editOwn'))}
      {views && edits && s.editOwn && !waits('editOwn') && <div className="amxc-hint amxc-form-sub">{t('dbpub.form.editOwnHint')}</div>}
      {views && !s.login && <div className="amxc-hint amxc-form-sub">{t('dbpub.form.ownNeedsLogin')}</div>}
      {row(<Clock3 size={14} />, 'closes', <input key={s.closesAt ?? ''} type="datetime-local" className="amxc-form-in" aria-label={t('dbpub.form.closes')} defaultValue={localStamp(s.closesAt)} data-empty={!s.closesAt || undefined}
        onKeyDown={enter} onBlur={(e) => { if (e.target.validity.badInput) { e.target.value = localStamp(s.closesAt); return } const d = e.target.value ? new Date(e.target.value) : null; const next = d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; if (localStamp(next) !== localStamp(s.closesAt)) save({ closesAt: next }) }} />)}
      {row(<Hash size={14} />, 'max', <><input key={s.max} type="number" min={1} max={10000} className="amxc-form-in amxc-form-num" aria-label={t('dbpub.form.max')} defaultValue={s.max}
        onKeyDown={enter} onBlur={(e) => { const n = Math.floor(Number(e.target.value)); if (n >= 1 && n <= 10000) { if (n !== s.max) save({ max: n }) } else e.target.value = String(s.max) }} /><span className="amxc-form-unit">{t('dbpub.form.unit')}</span></>)}
      {row(<MessageSquare size={14} />, 'thanks', <input key={s.thanks} className="amxc-form-in amxc-form-text" maxLength={500} aria-label={t('dbpub.form.thanks')} placeholder={t('dbpub.form.thanksPlaceholder')} defaultValue={s.thanks}
        onKeyDown={enter} onBlur={(e) => { const v = e.target.value.trim(); if (v !== s.thanks) save({ thanks: v }) }} />)}
      {row(<Bell size={14} />, 'notify', flag('notify'))}
    </div>
  )
}
/** ISO → datetime-local 要的本地时间,到分钟。 */
function localStamp(at: string | null): string {
  if (!at) return ''
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
