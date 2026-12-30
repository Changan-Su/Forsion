import { vaultKindOf, vaultScopeKey } from '@amadeus/store/vaultKind'
/**
 * 分享卡片(Notion 式 Share|Publish 双 tab;web/桌面经 window.amadeusCollab 解闸):
 * - 共享:邀请链接(可设查看密码/有效期默认 7 天/链接角色)+ 参与者列表(改角色/移除);须登录+同意邀请。
 * - 发布:公开只读链接,任何人可访问,Unpublish 即失效。
 * 配额随套餐(服务端强制;此处仅展示与报错透传):free 共享不可用/发布3;plus 2/10;pro 10/∞。
 */
import { entryLabel, runEntry, useV2EntrySync } from '../sync/v2/entries'
import { openSyncSettings } from '../sync/v2/openSyncSettings'
import { useLegacySync } from '../sync/v2/mode'
import React, { useEffect, useRef, useState } from 'react'
import { X, Copy, Check, Link2, Globe2, Trash2, RotateCw, Cloud, CloudOff, FileText, Paperclip } from 'lucide-react'
import { useApp } from '../stores/appStore'
import { usePageStore } from '@amadeus/store/pageStore'
import { useEntrySync, isSyncedEntry } from '../stores/entrySyncStore'
import { useShareTarget, type ShareTarget } from '../stores/shareTarget'
import { shareStopOf, type ShareStop } from '../services/desktopShare'
import { openCloudSyncDialog } from './CloudSyncDialog'
import { DbPublishTab } from './DbPublishTab'
import { SocialShareButton } from './SocialShareButton'
import { OverlayAt } from '@lcl/engine'
import { daysUntil, publishStateFor, type PublishState } from '../amadeus/lib/shareState'
import { registerMessages, translate, useI18n } from '../i18n'
import type { AmadeusPageShare, AmadeusCollabQuota, AmadeusRelatedItem } from '../types'

registerMessages({
  'share.unlimited': { zh: '无限制', en: 'unlimited' },
  'share.tabShare': { zh: '共享', en: 'Share' },
  'share.tabPublish': { zh: '发布', en: 'Publish' },
  'share.ownerOnly': { zh: '只有库所有者可以管理共享与发布。', en: 'Only the vault owner can manage sharing and publishing.' },
  'share.intro': { zh: '邀请他人参与这一页（含子页面）。对方需登录 Forsion 账号并同意邀请；权限可为只读或可编辑，默认开放 7 天。', en: 'Invite others to this page and its subpages. They need to sign in to a Forsion account and accept the invite; access can be read-only or editable, and stays open for 7 days by default.' },
  'share.introDb': { zh: '邀请他人一起看、一起改这张表。对方需登录 Forsion 账号并同意邀请；权限可为只读或可编辑，默认开放 7 天。', en: 'Invite others to view and edit this database. They need to sign in to a Forsion account and accept the invite; access can be read-only or editable, and stays open for 7 days by default.' },
  'share.alongTable': { zh: '关联的表', en: 'Linked database' },
  'share.alongHintDb': { zh: '附件缺省带上。带上关联的表，对方会看到那张表的全部内容。', en: 'Attachments are included by default. Including a linked database lets them see all of it.' },
  'share.enable': { zh: '开启同步共享', en: 'Turn on live sharing' },
  'share.enabled': { zh: '已开启共享', en: 'Sharing is on' },
  'share.planNoCollab': { zh: '当前套餐不支持同步共享，升级 Plus/Pro 解锁。', en: 'Your plan does not include live sharing — upgrade to Plus or Pro to unlock it.' },
  'share.quotaCollab': { zh: '套餐可共享 {n} 页。', en: 'Your plan can share {n} pages.' },
  'share.copyInvite': { zh: '复制邀请链接', en: 'Copy invite link' },
  'share.rotate': { zh: '更换链接（旧链接失效）', en: 'Replace link (the old one stops working)' },
  'share.rotated': { zh: '已更换邀请链接', en: 'Invite link replaced' },
  'share.linkRole': { zh: '链接权限', en: 'Link access' },
  'share.roleEditor': { zh: '可编辑', en: 'Can edit' },
  'share.roleViewer': { zh: '只读', en: 'Read-only' },
  'share.openFor': { zh: '开放时间', en: 'Open for' },
  'share.days7': { zh: '7 天', en: '7 days' },
  'share.days30': { zh: '30 天', en: '30 days' },
  'share.forever': { zh: '永久', en: 'Forever' },
  'share.password': { zh: '查看密码', en: 'Password' },
  'share.passwordSet': { zh: '已设置', en: 'Set' },
  'share.clearPassword': { zh: '清除密码', en: 'Clear password' },
  'share.passwordCleared': { zh: '已清除密码', en: 'Password cleared' },
  'share.passwordOptional': { zh: '可选', en: 'Optional' },
  'share.setPassword': { zh: '设置', en: 'Set password' },
  'share.passwordSaved': { zh: '已设置密码', en: 'Password set' },
  'share.along': { zh: '一起共享 · 已选 {n} / {total}', en: 'Share along · {n} of {total} selected' },
  'share.alongNew': { zh: '新', en: 'New' },
  'share.alongFile': { zh: '附件', en: 'Attachment' },
  'share.alongLink': { zh: '双链', en: 'Linked page' },
  'share.alongHint': { zh: '已包含 {n} 个子页面和这一页同目录的附件。', en: 'Already includes {n} subpages and attachments in this folder.' },
  'share.alongHintPlain': { zh: '已包含这一页同目录的附件。', en: 'Already includes attachments in this folder.' },
  'share.endsToday': { zh: '今天到期', en: 'Ends today' },
  'share.daysLeft': { zh: '还剩 {n} 天', en: '{n} days left' },
  'share.participants': { zh: '参与者 · {n}', en: 'Participants · {n}' },
  'share.noParticipants': { zh: '还没有人加入。把邀请链接发给对方，登录并同意后出现在这里。', en: 'Nobody has joined yet. Send someone the invite link — they appear here once they sign in and accept.' },
  'share.removeParticipant': { zh: '移除', en: 'Remove' },
  'share.removed': { zh: '已移除', en: 'Removed' },
  'share.stop': { zh: '停止共享', en: 'Stop sharing' },
  'share.stopped': { zh: '已停止共享，参与者立即失去访问', en: 'Sharing stopped — participants lost access immediately' },
  'share.copyLink': { zh: '复制链接', en: 'Copy link' },
  'share.copyPageLink': { zh: '复制本页链接', en: 'Copy link to this page' },
  'share.unpublish': { zh: '取消发布', en: 'Unpublish' },
  'share.unpublished': { zh: '已取消发布，链接立即失效', en: 'Unpublished — the link stopped working immediately' },
  'share.viewPage': { zh: '查看页面', en: 'View page' },
  'share.viaFolder': { zh: '文件夹', en: 'folder' },
  'share.viaPage': { zh: '页面', en: 'page' },
  'share.inherited': { zh: '本页已通过上级{kind}《{name}》整体发布 —— 拿到链接的人都能只读查看本页，无需单独发布。', en: 'This page is already published as part of the parent {kind} "{name}" — anyone with that link can view it read-only, so nothing needs publishing here.' },
  'share.inheritedStop': { zh: '要停止公开，请到该{kind}取消发布。', en: 'To make it private again, unpublish that {kind}.' },
  'share.publishIntro': { zh: '发布后，任何拿到链接的人**无需账号**即可只读查看这一页（含子页面）。', en: 'Once published, anyone with the link can read this page and its subpages with **no account needed**.' },
  'share.publish': { zh: '发布到公开链接', en: 'Publish to a public link' },
  'share.published': { zh: '已发布，链接已生成', en: 'Published — link ready' },
  'share.publishCount': { zh: '已发布 {used} / {total} 页。', en: 'Published {used} / {total} pages.' },
  'share.quotaReached': { zh: '已达套餐上限', en: 'Plan limit reached' },
  'share.opFailed': { zh: '操作失败', en: 'Something went wrong' },
  'share.syncOff': { zh: '关闭云同步（云端副本保留）', en: 'Turn off cloud sync (the cloud copy is kept)' },
  'share.syncOn': { zh: '开启云同步（同步到云端工作区）', en: 'Turn on cloud sync (sync to your cloud vault)' },
  'share.notUploaded': { zh: '云端还没有这一页（同步尚未完成或失败），稍后再试', en: 'This page is not in the cloud yet (sync pending or failed). Try again later.' },
  'share.notInCloud': { zh: '这一页还没有同步到云端 —— 共享和发布的都是云端副本，先在下方开启云同步，再回来生成链接。', en: 'This page is not synced to the cloud yet. Sharing and publishing work on the cloud copy, so turn on cloud sync below first, then come back for a link.' },
  'share.checking': { zh: '正在查看云端那一份…', en: 'Checking the cloud copy…' },
  'share.stop.not-synced': { zh: '这一篇还没有同步到云端。', en: 'This page is not synced to the cloud yet.' },
  'share.stop.remote': { zh: '这个库同步在网盘上，共享和发布只能用于蓬洲云里的库。', en: 'This vault syncs to a drive or folder. Sharing and publishing only work for vaults in Penzor Cloud.' },
  'share.stop.stopped': { zh: '这个库的同步停着，云端那份可能是旧的。', en: 'Sync is stopped for this vault, so the cloud copy may be out of date.' },
  'share.stop.syncing': { zh: '正在同步，完成后就能共享。', en: 'Syncing. You can share once it finishes.' },
  'share.stop.held': { zh: '这一篇两边不一样，先选留哪一份。', en: 'This page is different on this computer and in the cloud. Choose which copy to keep first.' },
  'share.stop.mismatch': { zh: '云端这个位置已经是另一个文件，没有建立链接。', en: 'The cloud now has a different file at this location, so no link was created.' },
  'share.stop.outdated': { zh: '需要更新 Forsion Extend。', en: 'Forsion Extend needs an update.' },
  'share.stop.failed': { zh: '没有查到这一篇在云端的位置。', en: 'Could not find this page in the cloud.' },
  'share.act.sync': { zh: '同步这篇…', en: 'Sync this page…' },
  'share.act.settings': { zh: '同步设置…', en: 'Sync settings…' },
  'share.act.resolve': { zh: '去处理', en: 'Review' },
  'share.act.resync': { zh: '重新同步', en: 'Sync again' },
  'share.act.retry': { zh: '重试', en: 'Try again' },
})

const fmtQuota = (n: number): string => (Number.isFinite(n) ? String(n) : translate('share.unlimited'))
const baseName = (p: string): string => (p.split('/').pop() ?? p).replace(/\.(md|db)$/i, '')

interface ShareCardProps {
  path: string
  anchor: { x: number; y: number }
  onClose: () => void
  /** 多维表:打开时所在的视图,「发布」页签滚到它。 */
  viewId?: string
  initialTab?: 'share' | 'publish'
}
const isDbFile = (p: string): boolean => /\.db$/i.test(p)

export function ShareCard({ path: localPath, anchor, onClose, viewId, initialTab }: ShareCardProps): React.ReactElement | null {
  // 共享 / 发布的对象是**云端文件**,先查清是哪个库、哪个路径(stores/shareTarget.ts);查不准就说明原因,不建链接。
  const identity = usePageStore(vaultScopeKey)
  const { target, recheck } = useShareTarget(localPath)
  const [tab, setTab] = useState<'share' | 'publish'>(initialTab ?? 'share')
  // 文件移动、切库或同步映射改变时,旧 token、参与者和进行中的操作都属于旧目标。
  // 用完整目标身份重建内部状态,避免新路径首帧仍能点击旧页面的取消发布/共享按钮。
  return <ShareCardTarget key={JSON.stringify([identity, localPath, target.kind === 'ready' ? [target.vaultId, target.path] : target.kind])} target={target} recheck={recheck}
    tab={tab} setTab={setTab} localPath={localPath} anchor={anchor} onClose={onClose} viewId={viewId} />
}

function ShareCardTarget({ target, recheck, tab, setTab, localPath, anchor, onClose, viewId }: Pick<ShareCardProps, 'anchor' | 'onClose' | 'viewId'> & {
  target: ShareTarget; recheck: () => void; tab: 'share' | 'publish'; setTab: (tab: 'share' | 'publish') => void; localPath: string
}): React.ReactElement | null {
  const collab = target.kind === 'ready' ? target.api : null
  const path = target.kind === 'ready' ? target.path : ''
  const links = window.amadeusCollab // 只拼地址,不发请求
  /** 建链接时才发现不能建:写明原因,这一次什么都没建。 */
  const [halted, setHalted] = useState<ShareStop | null>(null)
  useEffect(() => { setHalted(null) }, [collab]) // 云端那一份换了位置或编号:上一次的停手原因不再算数
  const { t } = useI18n()
  const toast = (msg: string, err = false): void => useApp.getState().toast(msg, err)
  const alive = useRef(false)
  const requestSequence = useRef(0)
  const isDb = isDbFile(localPath)
  const [share, setShare] = useState<AmadeusPageShare | null>(null)
  const [quota, setQuota] = useState<AmadeusCollabQuota | null>(null)
  const [pub, setPub] = useState<{ token: string; url: string; vaultId?: string } | null>(null)
  const [pubState, setPubState] = useState<PublishState>({ kind: 'none' }) // 含「被上级文件夹发布覆盖」
  const [pubCount, setPubCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [pwDraft, setPwDraft] = useState('')
  const [notOwner, setNotOwner] = useState(false)
  const [related, setRelated] = useState<{ items: AmadeusRelatedItem[]; subpages: number } | null>(null)
  const [fresh, setFresh] = useState<string[]>([])
  const alongInFlight = useRef(new Set<string>())

  const refresh = (): void => {
    if (!alive.current || !collab || !path) return
    const sequence = ++requestSequence.current
    const current = (): boolean => alive.current && sequence === requestSequence.current
    void collab.pageShare(path)
      .then((r) => { if (current()) { setShare(r.share); setQuota(r.quota); setNotOwner(false) } })
      .catch((e) => { if (current() && (e as { status?: number })?.status === 404) setNotOwner(true) })
    if (!isDb) void collab.publishes(path) // 多维表按视图发布,状态在 DbPublishTab 里读
      .then((r) => {
        if (!current()) return
        setQuota(r.quota)
        setPubCount(r.shares.length)
        const direct = publishStateFor(path, r.shares.filter((row) => row.mode === 'page'), r.target)
        setPub(direct.kind === 'direct' ? { token: direct.token, url: links?.publishUrl(direct.token) ?? '', vaultId: r.target?.vaultId } : null)
        setPubState(publishStateFor(path, r.shares, r.target))
      })
      .catch(() => {})
  }
  useEffect(() => {
    alive.current = true
    refresh()
    return () => { alive.current = false; requestSequence.current++ }
  }, [collab, path]) // eslint-disable-line react-hooks/exhaustive-deps

  const shareId = share?.id
  const shareVaultId = share?.vaultId
  useEffect(() => {
    if (!collab || !shareId) { setRelated(null); return }
    let live = true
    void collab.relatedItems?.(shareId, shareVaultId).then((next) => {
      if (!live) return
      // 后加的引用不自动带上,只标「新」排最前。第一次打开没有比较的基准,都不算新。
      const seenKey = `amx.share.seen.${shareId}`
      let seen: string[] | null = null
      try { seen = JSON.parse(localStorage.getItem(seenKey) ?? 'null') } catch { /* 当作第一次打开 */ }
      setFresh(seen ? next.items.filter((i) => !i.included && !seen.includes(i.path)).map((i) => i.path) : [])
      try { localStorage.setItem(seenKey, JSON.stringify(next.items.map((i) => i.path))) } catch { /* 私有模式:下次全部不算新 */ }
      setRelated(next)
    }).catch(() => { if (live) setRelated(null) }) // 旧 Extend / 旧服务端没有这个接口:分区不显示
    return () => { live = false }
  }, [collab, shareId, shareVaultId])

  if (!links) return null

  const copy = (text: string, key: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      if (!alive.current) return
      setCopied(key)
      setTimeout(() => { if (alive.current) setCopied(null) }, 1200)
    })
  }
  const err = (e: unknown, fallback: string): void => {
    const stop = shareStopOf(e)
    if (stop) { setHalted(stop); return }
    const anyE = e as { code?: string; message?: string; status?: number }
    if (anyE?.status === 404) { toast(t('share.notUploaded'), true); return } // 注册表说在范围内 ≠ 已上传:服务端校验存在性
    toast(anyE?.code === 'QUOTA' ? (anyE.message || t('share.quotaReached')) : fallback, true)
  }
  const run = (p: Promise<unknown>, ok?: string, fallback = t('share.opFailed')): void => {
    setBusy(true)
    void p.then(() => {
      window.dispatchEvent(new Event('amadeus:shares-changed'))
      if (alive.current) { if (ok) toast(ok); refresh() }
    })
      .catch((e) => { if (alive.current) err(e, fallback) })
      .finally(() => { if (alive.current) setBusy(false) })
  }

  /** 停手以后再试:本机库先存盘、同步、核对一遍,通过了才放回原来的卡片。 */
  const retry = (): void => {
    const verify = target.kind === 'ready' ? target.verify : undefined
    if (!halted || !verify) { recheck(); return }
    setBusy(true)
    void verify().then(() => { if (alive.current) { setHalted(null); recheck(); refresh() } }, (e) => { if (alive.current) setHalted(shareStopOf(e) ?? 'failed') })
      .finally(() => { if (alive.current) setBusy(false) })
  }
  const toggleAlong = (item: AmadeusRelatedItem): void => {
    // 同一项的请求不并发:后发先到时界面和服务端会对不上。
    if (alongInFlight.current.has(item.path)) return
    alongInFlight.current.add(item.path)
    const flip = (included: boolean): void => setRelated((r) => r && { ...r, items: r.items.map((i) => (i.path === item.path ? { ...i, included } : i)) })
    flip(!item.included)
    setFresh((list) => list.filter((p) => p !== item.path))
    void collab!.setShareItem(share!.id, item.path, !item.included, item.vaultId)
      .catch(async (e) => {
        if (!alive.current) return
        flip(item.included)
        // 文件刚被移动:清单已过时,按服务端的结果重画。
        if ((e as { status?: number })?.status === 409) setRelated(await collab!.relatedItems!(share!.id, item.vaultId).catch(() => null))
        else err(e, t('share.opFailed'))
      })
      .finally(() => alongInFlight.current.delete(item.path))
  }
  const along = related ? [...related.items].sort((a, b) => Number(fresh.includes(b.path)) - Number(fresh.includes(a.path))) : []
  const left = share ? daysUntil(share.expiresAt) : null

  return (
    <div className="amxc-cardwrap" onClick={onClose}>
      <OverlayAt className="amxc-card" x={anchor.x - 340} y={anchor.y + 6} onClick={(e) => e.stopPropagation()}>
        <div className="amxc-tabs">
          <button className={tab === 'share' ? 'on' : ''} onClick={() => setTab('share')}>{t('share.tabShare')}</button>
          <button className={tab === 'publish' ? 'on' : ''} onClick={() => setTab('publish')}>{t('share.tabPublish')}</button>
          <span className="amxc-flex" />
          <button className="amxc-x" onClick={onClose}><X size={14} /></button>
        </div>

        {target.kind === 'checking' ? (
          <div className="amxc-hint" style={{ padding: '18px 8px' }}>{t('share.checking')}</div>
        ) : target.kind === 'stopped' && target.why === 'legacy' ? (
          <div className="amxc-hint" style={{ padding: '18px 8px' }}>{t('share.notInCloud')}</div>
        ) : target.kind === 'stopped' || halted || !collab ? (
          <ShareStopped why={halted ?? (target.kind === 'stopped' && target.why !== 'legacy' ? target.why : 'failed')} busy={busy} localPath={localPath} onClose={onClose} onRetry={retry} />
        ) : notOwner ? (
          <div className="amxc-hint" style={{ padding: '18px 8px' }}>{t('share.ownerOnly')}</div>
        ) : tab === 'share' ? (
          !share ? (
            <div className="amxc-body">
              <div className="amxc-hint">{t(isDb ? 'share.introDb' : 'share.intro')}</div>
              <button className="amxc-primary" disabled={busy || (quota ? quota.collab <= 0 : false)}
                onClick={() => run(collab.createPageShare(path, { role: 'editor', expiresDays: 7, attachments: true }), t('share.enabled'))}>
                <Link2 size={13} /> {t('share.enable')}
              </button>
              {quota && (quota.collab <= 0
                ? <div className="amxc-hint">{t('share.planNoCollab')}</div>
                : <div className="amxc-hint">{t('share.quotaCollab', { n: fmtQuota(quota.collab) })}</div>)}
            </div>
          ) : (
            <div className="amxc-body">
              <div className="amxc-frow">
                <input className="amxc-input" readOnly value={links.inviteUrl(share.inviteToken)} />
                <button className="amxc-ic" title={t('share.copyInvite')} onClick={() => copy(links.inviteUrl(share.inviteToken), 'inv')}>
                  {copied === 'inv' ? <Check size={13} /> : <Copy size={13} />}
                </button>
                <button className="amxc-ic" title={t('share.rotate')} onClick={() => run(collab.updatePageShare(share.id, { rotate: true }, shareVaultId), t('share.rotated'))}>
                  <RotateCw size={13} />
                </button>
              </div>
              <div className="amxc-frow">
                <span className="amxc-lbl">{t('share.linkRole')}</span>
                <select value={share.inviteRole} onChange={(e) => run(collab.updatePageShare(share.id, { role: e.target.value as 'editor' | 'viewer' }, shareVaultId))}>
                  <option value="editor">{t('share.roleEditor')}</option>
                  <option value="viewer">{t('share.roleViewer')}</option>
                </select>
                <span className="amxc-lbl">{t('share.openFor')}</span>
                <select
                  value={left === null ? 'forever' : 'left'}
                  onChange={(e) => run(collab.updatePageShare(share.id, { expiresDays: e.target.value === 'forever' ? null : Number(e.target.value) }, shareVaultId))}
                >
                  {left !== null && <option value="left" hidden>{left <= 0 ? t('share.endsToday') : t('share.daysLeft', { n: left })}</option>}
                  <option value="7">{t('share.days7')}</option>
                  <option value="30">{t('share.days30')}</option>
                  <option value="forever">{t('share.forever')}</option>
                </select>
              </div>
              <div className="amxc-frow">
                <span className="amxc-lbl">{t('share.password')}</span>
                {share.hasPassword ? (
                  <>
                    <span className="amxc-tag">{t('share.passwordSet')}</span>
                    <button className="amxc-ic" title={t('share.clearPassword')} onClick={() => run(collab.updatePageShare(share.id, { password: null }, shareVaultId), t('share.passwordCleared'))}><Trash2 size={12} /></button>
                  </>
                ) : (
                  <>
                    <input className="amxc-input" placeholder={t('share.passwordOptional')} value={pwDraft} onChange={(e) => setPwDraft(e.target.value)} />
                    <button className="amxc-ic" title={t('share.setPassword')} disabled={!pwDraft.trim()}
                      onClick={() => { const pw = pwDraft.trim(); setPwDraft(''); run(collab.updatePageShare(share.id, { password: pw }, shareVaultId), t('share.passwordSaved')) }}>
                      <Check size={13} />
                    </button>
                  </>
                )}
              </div>
              {along.length > 0 && (
                <>
                  <div className="amxc-sec">{t('share.along', { n: along.filter((i) => i.included).length, total: along.length })}</div>
                  {along.map((item) => (
                    <button key={item.path} className={`amxc-row${item.included ? ' on' : ''}`} title={item.displayPath ?? item.path} onClick={() => toggleAlong(item)}>
                      <span className="amxc-row-ic">{item.kind === 'page' ? <FileText size={13} /> : <Paperclip size={13} />}</span>
                      <span className="amxc-row-name">{item.title}</span>
                      {fresh.includes(item.path) && <span className="amxc-tag">{t('share.alongNew')}</span>}
                      <span className="amxc-tag">{t(item.kind !== 'page' ? 'share.alongFile' : isDbFile(item.path) ? 'share.alongTable' : 'share.alongLink')}</span>
                      <span className="amxc-row-ck">{item.included && <Check size={13} />}</span>
                    </button>
                  ))}
                  <div className="amxc-hint">{isDb ? t('share.alongHintDb') : related?.subpages ? t('share.alongHint', { n: related.subpages }) : t('share.alongHintPlain')}</div>
                </>
              )}
              <div className="amxc-sec">{t('share.participants', { n: share.participants.length })}</div>
              {share.participants.length === 0 && <div className="amxc-hint">{t('share.noParticipants')}</div>}
              {share.participants.map((m) => (
                <div key={m.userId} className="amxc-row static">
                  <span className="amxc-row-name">{m.username ?? m.userId.slice(0, 8)}</span>
                  <select value={m.role} onChange={(e) => run(collab.setParticipantRole(share.id, m.userId, e.target.value as 'editor' | 'viewer', shareVaultId))}>
                    <option value="editor">{t('share.roleEditor')}</option>
                    <option value="viewer">{t('share.roleViewer')}</option>
                  </select>
                  <button className="amxc-ic" title={t('share.removeParticipant')} onClick={() => run(collab.removeParticipant(share.id, m.userId, shareVaultId), t('share.removed'))}><Trash2 size={12} /></button>
                </div>
              ))}
              <button className="amxc-danger" disabled={busy} onClick={() => run(share.vaultId ? collab.revokePageShareIn(share.vaultId, share.id) : collab.revokePageShare(share.id), t('share.stopped'))}>
                {t('share.stop')}
              </button>
            </div>
          )
        ) : isDb ? (
          <DbPublishTab collab={collab} path={path} localPath={localPath} viewId={viewId} toast={toast} fail={(e) => { if (alive.current) err(e, t('share.opFailed')) }} />
        ) : (
          <div className="amxc-body">
            {pub ? (
              <>
                <div className="amxc-frow">
                  <input className="amxc-input" readOnly value={pub.url} />
                  {!busy && <SocialShareButton url={pub.url} toast={toast} />}
                  <button className="amxc-ic" title={t('share.copyLink')} onClick={() => copy(pub.url, 'pub')}>{copied === 'pub' ? <Check size={13} /> : <Copy size={13} />}</button>
                </div>
                <div className="amxc-frow">
                  <button className="amxc-danger" disabled={busy} onClick={() => run(pub.vaultId ? collab.revokePublishIn(pub.vaultId, pub.token) : collab.revokePublish(pub.token), t('share.unpublished'))}>{t('share.unpublish')}</button>
                  <a className="amxc-view" href={pub.url} target="_blank" rel="noreferrer">{t('share.viewPage')}</a>
                </div>
              </>
            ) : pubState.kind === 'inherited' ? (
              <>
                <div className="amxc-hint">
                  {t('share.inherited', {
                    kind: pubState.viaMode === 'subtree' ? t('share.viaFolder') : t('share.viaPage'),
                    name: baseName(pubState.via),
                  })}
                </div>
                <div className="amxc-frow">
                  <input className="amxc-input" readOnly value={`${links.publishUrl(pubState.token)}#${encodeURIComponent(path)}`} />
                  <SocialShareButton url={`${links.publishUrl(pubState.token)}#${encodeURIComponent(path)}`} toast={toast} />
                  <button className="amxc-ic" title={t('share.copyPageLink')} onClick={() => copy(`${links.publishUrl(pubState.token)}#${encodeURIComponent(path)}`, 'pub')}>
                    {copied === 'pub' ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
                <div className="amxc-hint">{t('share.inheritedStop', { kind: pubState.viaMode === 'subtree' ? t('share.viaFolder') : t('share.viaPage') })}</div>
              </>
            ) : (
              <>
                <div className="amxc-hint">{t('share.publishIntro')}</div>
                <button className="amxc-primary" disabled={busy} onClick={() => run(collab.createPublish('page', path), t('share.published'))}>
                  <Globe2 size={13} /> {t('share.publish')}
                </button>
              </>
            )}
            {quota && <div className="amxc-hint">{t('share.publishCount', { used: pubCount, total: fmtQuota(quota.publish) })}</div>}
          </div>
        )}
        {(target.kind === 'ready' ? !halted : target.kind === 'stopped' && target.why === 'legacy') && <CloudSyncRow path={localPath} onClose={onClose} />}
      </OverlayAt>
    </div>
  )
}

/** 不能共享 / 发布时:写明原因,给一个能往下走的按钮。 */
function ShareStopped({ why, busy, localPath, onClose, onRetry }: { why: ShareStop; busy: boolean; localPath: string; onClose: () => void; onRetry: () => void }): React.ReactElement {
  const { t } = useI18n()
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const retry = useRef(onRetry)
  retry.current = onRetry
  useEffect(() => {
    if (why !== 'syncing' || busy) return
    const timer = setTimeout(() => retry.current(), 4000)
    return () => clearTimeout(timer)
  }, [why, busy])
  const toSettings = (focus: { path?: string; kind?: 'file' | 'page' } = {}): void => { onClose(); openSyncSettings({ ...(vaultRoot ? { root: vaultRoot } : {}), ...focus }) }
  const act: Partial<Record<ShareStop, [label: string, run: () => void]>> = {
    'not-synced': ['share.act.sync', () => toSettings({ path: localPath, kind: isDbFile(localPath) ? 'file' : 'page' })],
    stopped: ['share.act.settings', () => toSettings()],
    held: ['share.act.resolve', () => toSettings()],
    mismatch: ['share.act.resync', onRetry],
    failed: ['share.act.retry', onRetry],
  }
  const button = act[why]
  return (
    <div className="amxc-body" data-share-stop={why}>
      <div className="amxc-hint" style={{ padding: '12px 0 4px' }}>{t(`share.stop.${why}`)}</div>
      {button && <button className="amxc-primary" disabled={busy} onClick={button[1]}>{t(button[0])}</button>}
    </div>
  )
}

/** 卡片底部的按条目云同步入口(仅桌面本地侧;与右键菜单同一 dialog 流)。 */
function CloudSyncRow({ path, onClose }: { path: string; onClose: () => void }) {
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const kind = usePageStore(vaultKindOf)
  useEntrySync((s) => s.vaults) // 订阅注册表变化以刷新 synced 态
  const { t } = useI18n()
  // 智库同步第 2 步完整模式:同一个入口(同步这篇… / 停止同步这一项 / 同步设置…),改去设置 › 同步
  const v2 = useV2EntrySync(vaultRoot, kind === 'local' ? path : null)
  const legacy = useLegacySync() // 旧写入口:读不出 / 还没问出来时不给
  if (v2 !== null) {
    if (kind !== 'local') return null
    return (
      <div className="amxc-body" style={{ borderTop: '1px solid var(--border, rgba(128,128,128,.25))', marginTop: 4, paddingTop: 8 }}>
        <button className="amxc-primary" data-sync-entry={v2 || 'off'} onClick={() => { onClose(); runEntry(path, isDbFile(path) ? 'file' : 'page') }}>
          {v2 === 'explicit' ? <CloudOff size={13} /> : <Cloud size={13} />} {entryLabel(v2, isDbFile(path) ? 'file' : 'page')}
        </button>
      </div>
    )
  }
  if (!window.amadeusSync?.entrySyncEnable || kind !== 'local' || !legacy) return null
  const synced = isSyncedEntry(vaultRoot, path)
  return (
    <div className="amxc-body" style={{ borderTop: '1px solid var(--border, rgba(128,128,128,.25))', marginTop: 4, paddingTop: 8 }}>
      {synced ? (
        <button className="amxc-primary" onClick={() => { void window.amadeusSync!.entrySyncDisable!(path) }}>
          <CloudOff size={13} /> {t('share.syncOff')}
        </button>
      ) : (
        <button className="amxc-primary" onClick={() => { onClose(); openCloudSyncDialog(path, isDbFile(path) ? 'asset' : 'page') }}>
          <Cloud size={13} /> {t('share.syncOn')}
        </button>
      )}
    </div>
  )
}
