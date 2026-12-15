/**
 * Content add-ons on the subscribe / unsubscribe cards and in Subscribed add-ons (C7). A content add-on is files handed
 * to the original plugin: subscribing records it on the account and copies the files into the vault open on this device
 * (the user's own copy: the author's updates never change it); nothing runs. The main process checks the whole package
 * again and copies all or nothing (electron/marketContentIpc.ts); unsubscribing moves only the unchanged files of this
 * device's copy to the vault's trash. See services/marketContent.ts for where the files go.
 */
import { useEffect, useState } from 'react'
import { Box, Cloud, FileText, FolderClosed } from 'lucide-react'
import { registerMessages, translate, useI18n } from '../i18n'
import { ipcErrorText } from '../ipcError'
import type { ContentInstallResult, ContentRemovePlan, ContentStateAnswer } from '../../../shared/marketContent'
import { sameVaultRoot } from '../../../shared/vaultSync'
import {
  contentFolderOf, contentHere, contentRemovePlan, overSyncLimit, placeContentFiles, readContentState, removeContentFiles, revealInTree, syncFileLimit,
  type ContentHere,
} from '../services/marketContent'
import { SubscriptionError, unsubscribeAddon } from '../services/marketSubscriptions'
import { ensureVaultSyncSubscribed, useVaultSync, useVaultSyncRaw } from '../sync/vaultSyncStore'
import { sizeText } from './MarketAddons'
import { panelToast } from './PanelNotice'
import { UninstallDialog, type UninstallRow } from './UninstallDialog'

registerMessages({
  'market.content.collWhere': { zh: '内容拓展的文件放进「{name}」，每个拓展一个文件夹。', en: 'Content add-on files go into "{name}", one folder per add-on.' },
  'market.content.intro': { zh: '订阅 = 记在账号上，并把这些文件拷一份放进这台打开的智库。别的设备不会自动放，要在那台的「我订阅的拓展」里点一下。', en: 'Subscribing records it on your account and copies these files into the vault open on this device. Other devices do not get them automatically: place them from Subscribed add-ons there.' },
  'market.content.titleHere': { zh: '把「{name}」放进这个智库', en: 'Place "{name}" in this vault' },
  'market.content.folderRow': { zh: '放进「{name}」', en: 'Into "{name}"' },
  'market.content.folderRowNone': { zh: '放进这台的智库', en: 'Into a vault on this device' },
  'market.content.files': { zh: '{n} 个文件 · {size}', en: '{n} files · {size}' },
  'market.content.filesOne': { zh: '1 个文件 · {size}', en: '1 file · {size}' },
  'market.content.pill.new': { zh: '新文件夹', en: 'New folder' },
  'market.content.pill.there': { zh: '已经在了', en: 'Already there' },
  'market.content.pill.placed': { zh: '这台放过', en: 'Placed here' },
  'market.content.pill.no': { zh: '放不了', en: 'Cannot place' },
  'market.content.pill.copy': { zh: '旁边另存一份', en: 'A separate copy' },
  'market.content.titleVersion': { zh: '把「{name}」v{version} 放进这个智库', en: 'Place "{name}" v{version} in this vault' },
  'market.content.copyNote': { zh: '这个智库里已经有一份：这一版另存在旁边的新文件夹（名字带版本号），原来那份不动。', en: 'This vault already has a copy: this version goes into a new folder beside it (named with the version); the existing copy is not touched.' },
  'market.content.ownCopy': { zh: '放进去的是你自己的一份：作者以后更新不会改它，有新版本时只问你要不要另存一份。只有文件，不含代码，不会运行任何东西。', en: 'You get your own copy: the author\'s updates never change it, and a new version is only offered as a separate copy. Files only, no code: nothing runs.' },
  'market.content.openOnce': { zh: '有些插件要在它里面把这些文件各打开一次，才会把它们算进去。', en: 'Some plugins only count these files after you open each one in the plugin once.' },
  'market.content.syncPenzor': { zh: '会跟着智库同步，算进蓬洲云的存储用量（{size}）。', en: 'They sync with the vault and count toward your Penzor Cloud storage ({size}).' },
  'market.content.sync': { zh: '会跟着智库同步（{size}）。', en: 'They sync with the vault ({size}).' },
  'market.content.blockNoVault': { zh: '没有打开本机的智库：先打开一个，再放。', en: 'No local vault is open: open one first.' },
  'market.content.blockOnline': { zh: '现在打开的是在线智库：内容拓展只放进这台电脑上的智库。', en: 'An online vault is open: content add-ons go into a vault on this computer only.' },
  'market.content.blockUnknown': { zh: '这台的放置记录读不出来，说不清这个智库里有没有它：先不放。', en: 'This device\'s placement record cannot be read, so it is unclear whether it is in this vault: nothing is placed.' },
  'market.content.blockAsk': { zh: '没读到这个智库的情况，先不放。', en: 'Could not read this vault\'s state, so nothing is placed.' },
  'market.content.there': { zh: '「{folder}」已经在了（不是这台放的）：不再拷一份，只订阅。', en: '"{folder}" is already there (not placed from this device): nothing is copied, it is only subscribed.' },
  'market.content.placed': { zh: '这台已经把它放进了这个智库：只订阅，不再拷一份。', en: 'This device already placed it in this vault: it is only subscribed, nothing is copied again.' },
  'market.content.foot': { zh: '退订时，这台这个智库里没改过的文件进回收站，改过的留着。', en: 'Unsubscribing moves the unchanged files in this vault on this device to the trash; changed ones stay.' },
  'market.content.go': { zh: '订阅并放进智库', en: 'Subscribe and place' },
  'market.content.goHere': { zh: '放进这个智库', en: 'Place in this vault' },
  'market.content.done': { zh: '已订阅「{name}」，放进了 {folder}。', en: 'Subscribed to "{name}" and placed it in {folder}.' },
  'market.content.doneHere': { zh: '「{name}」放进了 {folder}。', en: '"{name}" is now in {folder}.' },
  'market.content.doneThere': { zh: '已订阅「{name}」：文件已经在智库里了，没有再拷。', en: 'Subscribed to "{name}": its files are already in the vault, nothing was copied.' },
  'market.content.doneNot': { zh: '已订阅「{name}」，但没放进智库：{reason}', en: 'Subscribed to "{name}", but it was not placed: {reason}' },
  'market.content.notPlaced': { zh: '「{name}」没放进智库：{reason}', en: '"{name}" was not placed: {reason}' },
  'market.content.tooBig': { zh: '其中 {n} 个文件太大，不会同步到别的设备。', en: '{n} of them are too large to sync to your other devices.' },
  'market.content.tooBigOne': { zh: '其中 1 个文件太大，不会同步到别的设备。', en: '1 of them is too large to sync to your other devices.' },
  'market.content.reveal': { zh: '在文件树里看看', en: 'Show in file tree' },
  'market.content.err.no-vault': { zh: '没有打开本机的智库。', en: 'no local vault is open.' },
  'market.content.err.online-vault': { zh: '打开的是在线智库。', en: 'an online vault is open.' },
  'market.content.err.vault-changed': { zh: '打开的智库换了，这次没有放。', en: 'the open vault changed, so nothing was placed.' },
  'market.content.err.exists': { zh: '那个文件夹已经在了，没有覆盖。', en: 'that folder is already there; nothing was overwritten.' },
  'market.content.err.bad-folder': { zh: '工作文件夹的设置不能用。', en: 'the working folder setting cannot be used.' },
  'market.content.err.outside': { zh: '那个文件夹指到了智库外面。', en: 'that folder leads outside the vault.' },
  'market.content.err.unreadable': { zh: '读不出那个位置。', en: 'that place could not be read.' },
  'market.content.err.ledger-unreadable': { zh: '这台的放置记录读不出来（放了以后没法按记录退掉）。', en: 'this device\'s placement record cannot be read (it could not be removed by the record later).' },
  'market.content.err.addons-off': { zh: '「插件拓展」没打开。', en: 'plugin add-ons are turned off.' },
  'market.content.err.not-content': { zh: '商店现在不说它是内容拓展。', en: 'the Store no longer lists it as a content add-on.' },
  'market.content.err.code': { zh: '包里带代码，整包拒收。', en: 'the package contains code, so all of it was refused.' },
  'market.content.err.two_bases': { zh: '它叠在不止一个插件上，整包拒收。', en: 'it builds on more than one plugin, so all of it was refused.' },
  'market.content.err.not_content': { zh: '包里没说清它是内容拓展，整包拒收。', en: 'the package does not declare itself a content add-on, so all of it was refused.' },
  'market.content.err.unverified': { zh: '包核不了（压缩包的目录对不上），整包拒收。', en: 'the package could not be verified (its zip directory does not add up), so all of it was refused.' },
  'market.content.err.invalid': { zh: '包里有放不进智库的文件（{list}），整包拒收。', en: 'the package has files that cannot go into a vault ({list}), so all of it was refused.' },
  'market.content.rowUnchanged': { zh: '这个智库里没改过的 {n} 个文件', en: '{n} unchanged files in this vault' },
  'market.content.rowUnchangedOne': { zh: '这个智库里没改过的 1 个文件', en: '1 unchanged file in this vault' },
  'market.content.rowModified': { zh: '改过的 {n} 个文件', en: '{n} changed files' },
  'market.content.rowModifiedOne': { zh: '改过的 1 个文件', en: '1 changed file' },
  'market.content.rowNone': { zh: '这个智库里的文件', en: 'Files in this vault' },
  'market.content.rowNoneRecord': { zh: '这台没有放过它的记录', en: 'No record of placing it from this device' },
  'market.content.rowNoneUnknown': { zh: '这台的放置记录读不出来', en: 'This device\'s placement record cannot be read' },
  'market.content.rowNoneVault': { zh: '没有打开本机的智库', en: 'No local vault is open' },
  'market.content.unsubMsg': { zh: '其他设备上的那几份不会动。', en: 'Copies on your other devices are not touched.' },
  'market.content.unsubDone': { zh: '已退订「{name}」：{n} 个文件进了回收站，{m} 个改过的留着。', en: 'Unsubscribed from "{name}". Moved to the trash: {n}; changed and kept: {m}.' },
  'market.content.unsubDoneNone': { zh: '已退订「{name}」，这个智库里的文件没动。', en: 'Unsubscribed from "{name}"; the files in this vault were not touched.' },
  'market.content.unsubTrashFailed': { zh: '已退订「{name}」，但有的文件没能挪进回收站，留在了原处。', en: 'Unsubscribed from "{name}", but some files could not be moved to the trash; they stay where they are.' },
})

const filesText = (t: (k: string, v?: Record<string, unknown>) => string, files: number, bytes: number): string =>
  t(files === 1 ? 'market.content.filesOne' : 'market.content.files', { n: files, size: sizeText(bytes) })

/** Why it was not placed, in words (the main process sends language-neutral codes). */
export function contentFailText(r: Extract<ContentInstallResult, { ok: false }>): string {
  if (r.code === 'invalid') {
    const list = (r.problems ?? []).slice(0, 3).map((p) => p.path || p.reason).join(translate('common.listSep'))
    return translate('market.content.err.invalid', { list: r.more || (r.problems?.length ?? 0) > 3 ? `${list}…` : list })
  }
  return translate(`market.content.err.${r.code}`)
}

/** This vault and these items, read once per `tick` (undefined while asking; null = could not be asked). */
export function useContentState(itemIds: readonly string[], on = true, tick = 0): ContentStateAnswer | null | undefined {
  const [state, setState] = useState<ContentStateAnswer | null | undefined>(undefined)
  const key = itemIds.join(',')
  useEffect(() => {
    if (!on || !itemIds.length) { setState(undefined); return }
    let alive = true
    void readContentState(itemIds).then((s) => { if (alive) setState(s) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, on, tick])
  return state
}

/** Whether the open vault syncs as a whole, and to Penzor Cloud. */
export function useContentSync(root: string | null): { on: boolean; penzor: boolean } {
  useEffect(() => { ensureVaultSyncSubscribed() }, [])
  const v = useVaultSync({ root, side: 'local' })
  return { on: !!root && v.state !== 'off' && v.state !== 'signed-out' && v.scope?.kind !== 'items', penzor: v.target === 'penzor' }
}

/** What the confirm card needs about one content add-on here. */
export interface ContentTarget {
  state: ContentStateAnswer | null | undefined
  here: ContentHere | 'asking'
  folder: string
  blockers: string[]
  /** The open vault syncs as a whole (and to Penzor Cloud). */
  sync: { on: boolean; penzor: boolean }
  /** A given version, with a copy already in this vault: it goes into a separate folder beside it. */
  copy: boolean
}
/** `version` = placing that version (the versions tab, "Save a new copy"): beside any copy already here, never over it. */
export function useContentTarget(itemId: string, on: boolean, version?: string): ContentTarget {
  const { t } = useI18n()
  const state = useContentState([itemId], on)
  const here: ContentHere | 'asking' = state === undefined ? 'asking' : contentHere(state, itemId)
  const blockers = here === 'noVault' ? [t(state?.reason === 'online-vault' ? 'market.content.blockOnline' : 'market.content.blockNoVault')]
    : here === 'unknown' ? [t(state ? 'market.content.blockUnknown' : 'market.content.blockAsk')] : []
  const sync = useContentSync(state?.vault?.configured ?? null)
  return { state, here, folder: contentFolderOf(itemId), blockers, sync, copy: !!version && (here === 'placed' || here === 'there') }
}

/** The confirm card's folder row and notes for a content add-on (no data-access row: it runs nothing). */
export function ContentConfirmRows({ target, files, bytes }: { target: ContentTarget; files: number | null; bytes: number | null }) {
  const { t } = useI18n()
  const ic = { size: 15, strokeWidth: 1.8 }
  const sync = target.sync
  const pill = target.here === 'asking' ? null : target.copy ? t('market.content.pill.copy') : target.here === 'absent' ? t('market.content.pill.new') : target.here === 'there' ? t('market.content.pill.there')
    : target.here === 'placed' ? t('market.content.pill.placed') : t('market.content.pill.no')
  return <>
    <div className="un-row" data-addon-confirm-row="content-folder" data-content-here={target.here}><FolderClosed {...ic} />
      <div className="un-tx">{target.state?.vault ? t('market.content.folderRow', { name: target.state.vault.name }) : t('market.content.folderRowNone')}
        <small><code>{target.folder}</code>{files !== null && bytes !== null ? ` · ${filesText(t, files, bytes)}` : ''}</small></div>
      {pill && <span className="un-pill" data-tone={target.here === 'absent' || target.here === 'there' || target.here === 'placed' ? 'keep' : 'del'}>{pill}</span>}</div>
    {sync.on && bytes !== null && (target.here === 'absent' || target.copy) && <div className="un-row" data-addon-confirm-row="content-sync"><Cloud {...ic} />
      <div className="un-tx">{t(sync.penzor ? 'market.content.syncPenzor' : 'market.content.sync', { size: sizeText(bytes) })}</div></div>}
  </>
}
export function ContentConfirmNotes({ target }: { target: ContentTarget }) {
  const { t } = useI18n()
  return <>
    <ul className="mk-addon-confirm-note mk-content-notes" data-addon-confirm-note="content">
      <li data-content-note="own-copy">{t('market.content.ownCopy')}</li>
      <li data-content-note="open-once">{t('market.content.openOnce')}</li>
    </ul>
    {target.copy && <p className="mk-addon-confirm-note" data-addon-confirm-note="content-copy">{t('market.content.copyNote')}</p>}
    {!target.copy && target.here === 'there' && <p className="mk-addon-confirm-note" data-addon-confirm-note="content-there">{t('market.content.there', { folder: target.folder })}</p>}
    {!target.copy && target.here === 'placed' && <p className="mk-addon-confirm-note" data-addon-confirm-note="content-placed">{t('market.content.placed')}</p>}
    {target.blockers.map((x) => <p key={x} className="mk-addon-confirm-note is-block" data-addon-confirm-note="content-blocked">{x}</p>)}
  </>
}

/** A collection's card, when content add-ons are among what it takes: where they go and what that means (C7). */
export function CollectionContentNote({ vault, bytes }: { vault: ContentStateAnswer['vault']; bytes: number }) {
  const { t } = useI18n()
  const sync = useContentSync(vault?.configured ?? null)
  return <ul className="mk-addon-confirm-note mk-content-notes" data-collection-confirm-note="content">
    <li data-content-note="where">{t('market.content.collWhere', { name: vault?.name ?? '' })}</li>
    <li data-content-note="own-copy">{t('market.content.ownCopy')}</li>
    <li data-content-note="open-once">{t('market.content.openOnce')}</li>
    {sync.on && <li data-content-note="sync">{t(sync.penzor ? 'market.content.syncPenzor' : 'market.content.sync', { size: sizeText(bytes) })}</li>}
  </ul>
}

/**
 * Copy one content add-on into the vault the user looked at and say how it went: where it went (with "Show in file
 * tree"), how many files are too large for the vault sync (only when the sync engine says its limit). `subscribed` =
 * the subscription was just recorded (the toast says so).
 */
export async function placeAndReport(o: { itemId: string; name: string; state: ContentStateAnswer; subscribed: boolean; version?: string; copy?: boolean; syncOn: boolean; reveal?: (path: string) => void }): Promise<boolean> {
  let r: ContentInstallResult
  try { r = await placeContentFiles(o.itemId, o.state, { version: o.version, copy: o.copy }) } catch (e) {
    panelToast(translate(o.subscribed ? 'market.content.doneNot' : 'market.content.notPlaced', { name: o.name, reason: ipcErrorText(e) }), true)
    return false
  }
  if (!r.ok) {
    panelToast(translate(o.subscribed ? 'market.content.doneNot' : 'market.content.notPlaced', { name: o.name, reason: contentFailText(r) }), true)
    return false
  }
  // only when this vault syncs (as the card said), against the limit the sync engine reports
  const root = o.state.vault?.configured ?? null
  const limit = root && o.syncOn ? syncFileLimit(useVaultSyncRaw.getState().legacy, root, sameVaultRoot) : null
  const big = overSyncLimit(r.sizes, limit)
  const text = [translate(o.subscribed ? 'market.content.done' : 'market.content.doneHere', { name: o.name, folder: r.folder }),
    big ? translate(big === 1 ? 'market.content.tooBigOne' : 'market.content.tooBig', { n: big }) : ''].filter(Boolean).join(' ')
  const folder = r.folder
  panelToast(text, false, { action: { label: translate('market.content.reveal'), run: () => (o.reveal ?? revealInTree)(folder) }, durationMs: 10_000 })
  return true
}

/** One confirm before unsubscribing a content add-on: off the account; this vault's unchanged files to the trash, changed ones kept. */
export function ContentUnsubscribeDialog({ account, itemId, name, onClose, onDone }: { account: string; itemId: string; name: string; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [state, setState] = useState<ContentStateAnswer | null | undefined>(undefined)
  const [plan, setPlan] = useState<ContentRemovePlan | null>(null)
  useEffect(() => {
    let alive = true
    void readContentState([itemId]).then(async (s) => {
      const p = await contentRemovePlan(itemId, s).catch((): ContentRemovePlan => ({ vault: true, unknown: true, records: [] }))
      if (alive) { setState(s); setPlan(p) }
    })
    return () => { alive = false }
  }, [itemId])
  const ic = { size: 15, strokeWidth: 1.8 }
  const unchanged = plan?.records.reduce((n, r) => n + r.unchanged, 0) ?? 0
  const modified = plan?.records.reduce((n, r) => n + r.modified, 0) ?? 0
  const none = !plan || !plan.vault || plan.unknown || !plan.records.length
  const rows: UninstallRow[] = [
    { icon: <Cloud {...ic} />, title: t('market.subs.rowAccount'), dest: t('market.subs.destRemoved'), tone: 'del' },
    ...(none ? [{ icon: <FolderClosed {...ic} />, title: t('market.content.rowNone'), sub: t(!plan?.vault ? 'market.content.rowNoneVault' : plan?.unknown ? 'market.content.rowNoneUnknown' : 'market.content.rowNoneRecord'), dest: t('market.subs.destUntouched'), tone: 'keep' as const }] : [
      ...(unchanged ? [{ icon: <FileText {...ic} />, title: t(unchanged === 1 ? 'market.content.rowUnchangedOne' : 'market.content.rowUnchanged', { n: unchanged }), sub: (plan?.records ?? []).map((r) => r.folder).join(t('common.listSep')), dest: t('market.subs.destTrash'), tone: 'del' as const }] : []),
      ...(modified ? [{ icon: <FileText {...ic} />, title: t(modified === 1 ? 'market.content.rowModifiedOne' : 'market.content.rowModified', { n: modified }), dest: t('market.subs.destKept'), tone: 'keep' as const }] : []),
    ]),
    { icon: <Box {...ic} />, title: t('market.subs.rowBase'), dest: t('market.subs.destUntouched'), tone: 'keep' },
  ]
  const run = async (): Promise<void> => {
    try {
      await unsubscribeAddon(itemId, account)
      // only this device's copy in the vault the card was about, by the record; none / not known = nothing touched
      let res: Awaited<ReturnType<typeof removeContentFiles>> | null = null
      if (!none) {
        // the trash failed part way: the record stays (subscribing again and unsubscribing retries); never reported as "changed"
        try { res = await removeContentFiles(itemId, state ?? null) } catch { onDone(); panelToast(t('market.content.unsubTrashFailed', { name }), true); return }
      }
      onDone()
      panelToast(res && res.vault && !res.unknown && res.folders.length ? t('market.content.unsubDone', { name, n: res.trashed, m: res.kept }) : t('market.content.unsubDoneNone', { name }))
    } catch (e) {
      panelToast(e instanceof SubscriptionError ? e.message : ipcErrorText(e), true)
    }
  }
  return <UninstallDialog title={t('market.subs.unsubTitle', { name })} message={t('market.content.unsubMsg')} rows={rows} loading={plan === null} confirmLabel={t('market.subs.unsubscribe')} onConfirm={() => void run()} onClose={onClose} />
}
