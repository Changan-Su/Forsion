/**
 * Store detail page → "Add-ons" tab (plugin add-ons): what other people built on this plugin, by kind, with a sort
 * switch and paging. Rows follow the comments / versions tabs (flat rows, a hairline between them); the kind chips
 * and the sort pill are the Store's own. Opening a row goes to that add-on's own detail page, the Store's usual path.
 *
 * The tab only exists when the server says add-ons are on (`useMarketAddonsTab`); see services/marketAddons.ts.
 *
 * Subscribing (C2, desktop only): each row, and an add-on's own detail page, carry "Subscribe / Subscribed". Subscribe
 * = recorded on the account + installed through the Store's own install path, after one confirm card; unsubscribe =
 * off the account + the normal uninstall (to the trash), after one confirm. The Store's "Installed" tab lists what the
 * account subscribes to (`MarketSubscriptions`). Restoring on another device: services/marketSubscriptions.ts.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Box, Check, Cloud, Database, Loader2, Monitor, Puzzle, Settings, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { DialogOverlay } from '@amadeus/components/DialogOverlay'
import { useEscape } from '@amadeus/components/Dialogs'
import { addonsEnabled } from '@amadeus/plugins/addons/flag'
import { addonDataChoice, addonDataChoicesState, loadAddonDataChoices, confirmAddonDataChoices, needsGrantReview, priorReceipts, protectRefusals, useAddonDataChoices } from '@amadeus/plugins/addons/dataAccess'
import { SEALED_BASES } from '../../../shared/addonDataAccess'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { pluginDisplayName } from '@amadeus/plugins/display'
import { externalPluginsLoaded, usePluginStore } from '@amadeus/plugins/pluginStore'
import { marketplaceCompatibility } from '../../../shared/marketplace'
import { compareMarketVersions } from '../../../shared/marketPluginUpdates'
import { registerMessages, useI18n } from '../i18n'
import { ipcErrorText } from '../ipcError'
import type { MarketCard } from '../types'
import {
  ADDON_KINDS, ADDON_PAGE_SIZE, ADDON_SORTS, canHaveAddons, contentFactsOf, forgetMarketAddonsSupport, isKnownKind, listAllMarketAddons, listMarketAddons, marketAddonsSupported,
  type AddonAbsorbed, type AddonKind, type AddonSort, type MarketAddon, type MarketAddonsPage,
} from '../services/marketAddons'
import type { InstalledItem } from '../services/marketService'
import {
  pendingAtClick, pendingConfirmation, GrantConflict, prepareMarketCaps, reviewConflict,
  baseState, currentAccount, dataChoicesNow, deviceRecord, isContentAddon, listSubscriptions, localBase, markInstalledHere, MAX_FAILS, myItemIds, notePendingDataChoice, pluginBySlug, readMissingBases, replayDataChoices, subscribeAddon, subscribedTo,
  STORE_ACCOUNT_CHANGED, SubscriptionError, unsubscribeAndRemove, type AddonParentRef, type Subscription, type SubscriptionList,
} from '../services/marketSubscriptions'
import { canPlaceContent, contentHere, dismissContentVersion, newerContent } from '../services/marketContent'
import { MarketCollections, SubscribedCollections } from './MarketCollections'
import { ContentConfirmNotes, ContentConfirmRows, ContentUnsubscribeDialog, placeAndReport, useContentState, useContentTarget } from './MarketContent'
import { marketPlatform, requirementsText, useMarketVersion } from './MarketRequirements'
import { panelToast } from './PanelNotice'
import { UninstallDialog, type UninstallRow } from './UninstallDialog'
import './MarketAddons.css'

registerMessages({
  'market.addons': { zh: '拓展', en: 'Add-ons' },
  'market.addons.intro': { zh: '别人给这个插件做的拓展。', en: 'Add-ons other people built on this plugin.' },
  'market.addons.kindsLabel': { zh: '拓展种类', en: 'Add-on kinds' },
  'market.addons.kind.all': { zh: '全部', en: 'All' },
  'market.addons.kind.content': { zh: '内容', en: 'Content' },
  'market.addons.kind.feature': { zh: '功能', en: 'Feature' },
  'market.addons.kind.adapter': { zh: '适配', en: 'Adapter' },
  'market.addons.kind.other': { zh: '其他', en: 'Other' },
  'market.addons.tag.content': { zh: '内容拓展', en: 'Content add-on' },
  'market.addons.tag.feature': { zh: '功能拓展', en: 'Feature add-on' },
  'market.addons.tag.adapter': { zh: '适配拓展', en: 'Adapter add-on' },
  'market.addons.tag.other': { zh: '拓展', en: 'Add-on' },
  'market.addons.sortLabel': { zh: '排序', en: 'Sort' },
  'market.addons.sort.default': { zh: '推荐', en: 'Recommended' },
  'market.addons.sort.new': { zh: '最新上架', en: 'Newest' },
  'market.addons.sort.subscribers': { zh: '订阅最多', en: 'Most subscribed' },
  'market.addons.sort.updated': { zh: '最近更新', en: 'Recently updated' },
  'market.addons.byAuthor': { zh: '作者出品', en: 'By the author' },
  'market.addons.byAuthorHint': { zh: '这个插件的作者自己做的拓展', en: 'Made by the author of this plugin' },
  'market.addons.recommended': { zh: '作者推荐', en: 'Recommended by the author' },
  'market.addons.pinned': { zh: '置顶', en: 'Pinned' },
  'market.addons.absorbed': { zh: '已并入 {version}', en: 'Built into {version}' },
  'market.addons.absorbedNoVersion': { zh: '已并入', en: 'Built in' },
  'market.addons.absorbedSame': { zh: '这个插件的 {version} 已经包含这个拓展的这一版。', en: 'Version {version} of this plugin already includes this release of the add-on.' },
  'market.addons.absorbedOther': { zh: '这个插件的 {version} 包含的是这个拓展的另一版。', en: 'Version {version} of this plugin includes another release of this add-on.' },
  'market.addons.absorbedUnknown': { zh: '这个插件的 {version} 说已经并入了它，没法核对是哪一版。', en: 'Version {version} of this plugin says it has this add-on built in; which release cannot be checked.' },
  'market.addons.absorbedHint': { zh: '这个插件的新版本已经并入了它。', en: 'A newer version of this plugin has this add-on built in.' },
  'market.addons.subscribers': { zh: '{n} 人订阅', en: '{n} subscribed' },
  'market.addons.empty': { zh: '还没有人给这个插件做拓展。', en: 'No one has built an add-on for this plugin yet.' },
  'market.addons.emptyKind': { zh: '这一类还没有拓展。', en: 'No add-ons of this kind yet.' },
  'market.addons.closed': { zh: '这个插件的作者关闭了拓展：现在不接受新的拓展，这里也不列。', en: 'The author of this plugin has closed add-ons: new ones are not accepted and none are listed here.' },
  'market.addons.loadFail': { zh: '没读到拓展。', en: 'Could not load the add-ons.' },
  'market.addons.more': { zh: '加载更多（还有 {n} 个）', en: 'Load more ({n} left)' },
  'market.addons.desktopOnly': { zh: '拓展要在桌面版 Forsion 上用，这里只能看看。', en: 'Add-ons work in Forsion for desktop; here you can only look.' },
  'market.addons.own': { zh: '这是你自己做的', en: 'You made this' },
  'market.subs.subscribe': { zh: '订阅', en: 'Subscribe' },
  'market.subs.subscribed': { zh: '已订阅', en: 'Subscribed' },
  'market.subs.unsubscribeHint': { zh: '点一下退订', en: 'Click to unsubscribe' },
  'market.subs.title': { zh: '订阅「{name}」', en: 'Subscribe to "{name}"' },
  'market.subs.titleHere': { zh: '把「{name}」装到这台', en: 'Install "{name}" on this device' },
  'market.subs.data.row': { zh: '读取「{name}」另存的数据（只读）', en: 'Read the data "{name}" saves (read-only)' },
  'market.subs.data.hint': { zh: '不含钥匙串和账号；之后可在 设置 › 插件 里改。', en: 'Never your keychain or accounts. You can change this later in Settings › Plugins.' },
  'market.subs.data.sealed': { zh: '这个插件的数据里存着登录信息，拓展读不到。', en: 'This plugin keeps sign-in details in its data, so add-ons can\'t read it.' },
  'market.subs.data.notSaved': { zh: '「{name}」读数据的选择没在本机存下来，它暂时读不到原插件的数据；可在 设置 › 插件 里再设。', en: 'The data choice for "{name}" was not saved on this device, so it can\'t read the original plugin\'s data for now. You can set it in Settings › Plugins.' },
  'market.subs.data.decide': { zh: '要你决定', en: 'Your call' },
  'market.subs.data.reviewHint': { zh: '请重新确认是否允许读取。也可以稍后在设置 › 插件里决定。', en: 'Review whether to allow access. You can also decide later in Settings › Plugins.' },
  'market.subs.data.unknownHint': { zh: '这台设备上的选择暂时读不出来：不勾就保持这台原来的选择，也不告诉账号；之后可在 设置 › 插件 里定。', en: 'The choices on this device can\'t be read right now. Left unticked, this device keeps what it has and your account gets nothing; decide later in Settings › Plugins.' },
  'market.subs.data.revokeNotSaved': { zh: '没能在本机存下「{name}」不读取数据的选择（这台可能还留着之前的「可以读」），这次没有订阅也没有装。稍后再试。', en: 'Could not keep "don\'t read its data" for "{name}" on this device (an earlier "yes" may still be kept here), so nothing was subscribed or installed. Try again later.' },
  'market.subs.data.revokeNotSavedHere': { zh: '没能在本机存下「{name}」不读取数据的选择（这台可能还留着之前的「可以读」），这次没有装到这台。稍后再试。', en: 'Could not keep "don\'t read its data" for "{name}" on this device (an earlier "yes" may still be kept here), so it was not installed here. Try again later.' },
  'market.subs.intro': { zh: '订阅 = 装上并跟着更新；换台设备登录同一个账号，会自动装回来。', en: 'Subscribing installs it and keeps it updated; sign in on another device and it is installed there too.' },
  'market.subs.reviewed': { zh: '商店 · 已审核', en: 'Store · Reviewed' },
  'market.subs.sitsOn': { zh: '叠在「{name}」上', en: 'Sits on "{name}"' },
  'market.subs.needs': { zh: '要求 {version} 及以上', en: 'Needs {version} or later' },
  'market.subs.local': { zh: '本机 v{version}', en: 'Here: v{version}' },
  'market.subs.base.ready': { zh: '已装', en: 'Installed' },
  'market.subs.base.missing': { zh: '先装', en: 'Installs first' },
  'market.subs.base.old': { zh: '版本太低', en: 'Too old' },
  'market.subs.base.placeholder': { zh: '还装不了', en: 'Not installable' },
  'market.subs.base.closed': { zh: '拓展已关闭', en: 'Add-ons closed' },
  'market.subs.thisApp': { zh: '本机 {version}', en: 'This app: {version}' },
  'market.subs.absorbed': { zh: '原版 {version} 起自带这个功能。', en: 'The original plugin has this built in from {version}.' },
  'market.subs.absorbedNoVersion': { zh: '原插件的新版本已经自带这个功能。', en: 'A newer version of the original plugin has this built in.' },
  'market.subs.switchOff': { zh: '要先在设置里打开插件拓展。', en: 'Turn on plugin add-ons in Settings first.' },
  'market.subs.switchOffList': { zh: '插件拓展没打开：订阅的拓展装着也不运行。', en: 'Plugin add-ons are off: subscribed add-ons stay installed but do not run.' },
  'market.subs.openSetting': { zh: '去设置', en: 'Open Settings' },
  'market.subs.blockPlaceholder': { zh: '「{name}」在商店里还没有安装包，暂时装不了，所以还不能订阅。', en: '"{name}" has no package in the Store yet, so this add-on cannot be subscribed to.' },
  'market.subs.blockClosed': { zh: '「{name}」的作者关掉了拓展，现在不能订阅。', en: 'The author of "{name}" has closed add-ons, so this cannot be subscribed to now.' },
  'market.subs.blockOld': { zh: '这台的「{name}」是 v{local}，这个拓展要 {version} 及以上：先在商店把它更新。', en: '"{name}" here is v{local} and this add-on needs {version} or later: update it in the Store first.' },
  'market.subs.blockVersion': { zh: '这个拓展要 Forsion {req}，这台是 {version}。', en: 'This add-on needs Forsion {req}; this app is {version}.' },
  'market.subs.blockPlatform': { zh: '这个拓展不支持这台设备的系统。', en: 'This add-on does not support this system.' },
  'market.subs.blockNoBase': { zh: '没说它叠在哪个插件上，没法订阅。', en: 'It does not say which plugin it sits on, so it cannot be subscribed to.' },
  'market.subs.baseIncompatible': { zh: '「{name}」装不到这台（版本或系统不合），拓展也就订阅不了。', en: '"{name}" cannot be installed here (version or system), so neither can this add-on.' },
  'market.subs.baseStoreOld': { zh: '商店里的「{name}」是 {version}，这个拓展要 {need} 及以上，先不装也不订阅。', en: 'The Store has "{name}" {version}; this add-on needs {need} or later, so nothing was installed or subscribed.' },
  'market.subs.baseStill': { zh: '「{name}」还没就绪，订阅先放着。', en: '"{name}" is not ready yet; nothing was subscribed.' },
  'market.subs.installBasesThen': { zh: '先装「{list}」再订阅', en: 'Install "{list}", then subscribe' },
  'market.subs.installBasesThenHere': { zh: '先装「{list}」再装它', en: 'Install "{list}", then this' },
  'market.subs.installHere': { zh: '装到这台', en: 'Install here' },
  'market.subs.working': { zh: '正在处理…', en: 'Working…' },
  'market.subs.foot': { zh: '退订时，本机这份进回收站，原插件不受影响。', en: 'Unsubscribing moves this copy to the trash; the original plugin is not affected.' },
  'market.subs.done': { zh: '已订阅「{name}」，装好了。', en: 'Subscribed to "{name}" and installed it.' },
  'market.subs.doneNotHere': { zh: '已订阅「{name}」，但这台没装上，原因见上一条；下次启动再试。', en: 'Subscribed to "{name}", but it could not be installed here (see above); it is tried again next start.' },
  'market.subs.unsubTitle': { zh: '退订「{name}」？', en: 'Unsubscribe from "{name}"?' },
  'market.subs.unsubMsg': { zh: '其他设备上不会再自动装它。', en: 'Your other devices will no longer install it.' },
  'market.subs.rowAccount': { zh: '账号上的订阅', en: 'Subscription on your account' },
  'market.subs.rowHere': { zh: '这台的这份', en: 'The copy on this device' },
  'market.subs.rowSettings': { zh: '它的设置', en: 'Its settings' },
  'market.subs.rowBase': { zh: '原插件', en: 'The original plugin' },
  'market.subs.destRemoved': { zh: '移除', en: 'Removed' },
  'market.subs.destTrash': { zh: '进回收站', en: 'To the trash' },
  'market.subs.destKept': { zh: '保留', en: 'Kept' },
  'market.subs.destUntouched': { zh: '不动', en: 'Untouched' },
  'market.subs.unsubscribe': { zh: '退订', en: 'Unsubscribe' },
  'market.subs.unsubscribed': { zh: '已退订「{name}」。', en: 'Unsubscribed from "{name}".' },
  'market.subs.mine': { zh: '我订阅的拓展', en: 'Subscribed add-ons' },
  'market.subs.mineCount': { zh: '{n} 个', en: '{n}' },
  'market.subs.loadFail': { zh: '没读到订阅。', en: 'Could not load your subscriptions.' },
  'market.subs.st.here': { zh: '已装在这台', en: 'Installed here' },
  'market.subs.st.delistedHere': { zh: '已下架，本机这份照常用', en: 'Delisted; the copy here keeps working' },
  'market.subs.st.delisted': { zh: '已下架', en: 'Delisted' },
  'market.subs.st.parentGone': { zh: '原插件不在商店里了', en: 'The original plugin is no longer in the Store' },
  'market.subs.st.parentClosed': { zh: '原插件的作者关掉了拓展', en: 'The original plugin\'s author closed add-ons' },
  'market.subs.st.notAddon': { zh: '它不再是拓展了', en: 'It is no longer an add-on' },
  'market.subs.st.failed': { zh: '没装上：{reason}', en: 'Could not install: {reason}' },
  'market.subs.st.waitBase': { zh: '等「{name}」装上后，下次启动自动装', en: 'Installs on the next start once "{name}" is installed' },
  'market.subs.st.removedHere': { zh: '你在这台移除过', en: 'You removed it on this device' },
  'market.subs.st.notHere': { zh: '还没装到这台', en: 'Not on this device yet' },
  'market.subs.retry': { zh: '重试', en: 'Retry' },
  'market.content.st.placed': { zh: '放在这个智库的 {folder}', en: 'In this vault at {folder}' },
  'market.content.st.there': { zh: '这个智库里已经有它的文件夹（不是这台放的）', en: 'Its folder is already in this vault (not placed from this device)' },
  'market.content.st.absent': { zh: '还没放进这个智库', en: 'Not in this vault yet' },
  'market.content.st.noVault': { zh: '没有打开本机的智库', en: 'No local vault is open' },
  'market.content.st.online': { zh: '打开的是在线智库：内容拓展只放进本机的智库', en: 'An online vault is open: content add-ons go into a local vault only' },
  'market.content.st.unknown': { zh: '这台的放置记录读不出来', en: 'This device\'s placement record cannot be read' },
  'market.content.st.newer': { zh: '有新版本 v{version}', en: 'Version {version} is out' },
  'market.content.saveNew': { zh: '另存一份新的', en: 'Save a new copy' },
  'market.content.leave': { zh: '不管', en: 'Leave it' },
  'market.subs.goneName': { zh: '已删除的拓展', en: 'A deleted add-on' },
  'market.subs.accountMoved': { zh: '登录的账号换了，这次没有订阅。', en: 'The signed-in account changed; nothing was subscribed.' },
  'market.addons.touchCommands': { zh: '改了 {n} 条命令的样子', en: 'Changes how {n} commands look' },
  'market.addons.touchCommand': { zh: '改了 1 条命令的样子', en: 'Changes how 1 command looks' },
  'market.addons.touchCommandsHint': { zh: '改的是原插件的这些命令（标题、快捷键或隐藏）：', en: 'The original plugin\'s commands it changes (title, shortcut or hidden):' },
  'market.addons.touchMore': { zh: '等 {n} 条', en: 'and {n} more' },
  'market.addons.touchCode': { zh: '带代码', en: 'Has code' },
  'market.addons.touchCodeHint': { zh: '它还用代码挂接原插件，这里列不全；装上后在设置里原插件的「拓展」一节看完整的挂接。', en: 'It also hooks into the original plugin from its code, which cannot be listed here; once installed, see all its hooks in the original plugin\'s Add-ons section in Settings.' },
  'market.addons.contentFacts': { zh: '{n} 个文件 · {size}', en: '{n} files · {size}' },
  'market.addons.contentFact': { zh: '1 个文件 · {size}', en: '1 file · {size}' },
  'market.addons.count': { zh: '{n} 个拓展', en: '{n} add-ons' },
  'market.addons.countOne': { zh: '1 个拓展', en: '1 add-on' },
  'market.addons.countHint': { zh: '看这个插件的拓展', en: 'See the add-ons for this plugin' },
  'market.addons.viewLabel': { zh: '拓展或合集', en: 'Add-ons or collections' },
  'market.addons.view.addons': { zh: '拓展', en: 'Add-ons' },
  'market.addons.view.collections': { zh: '合集', en: 'Collections' },
})

/** A size in bytes as people read it (B / KB / MB / GB). */
export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`
}

/**
 * One add-on as a row (the Add-ons tab, a collection's entries): name, kind and marks, summary, what it touches on the
 * original plugin (or a content add-on's files), author / subscribers / version. `act` = the action area on the right;
 * `dim` = it cannot be used now (greyed, with why); `note` = a collection's note on the entry.
 */
export function AddonRow({ x, onOpen, act, dim, note }: { x: MarketAddon; onOpen?: (card: MarketCard) => void; act?: ReactNode; dim?: string | null; note?: string | null }) {
  const { t } = useI18n()
  const absorbed = x.absorbed
  const absorbedHint = !absorbed ? '' : absorbed.version
    ? t(`market.addons.absorbed${absorbed.match === 'same' ? 'Same' : absorbed.match === 'other' ? 'Other' : 'Unknown'}`, { version: absorbed.version })
    : t('market.addons.absorbedHint')
  const tag = dim && !x.kind ? null : t(isKnownKind(x.kind) ? `market.addons.tag.${x.kind}` : 'market.addons.tag.other') // a taken-down entry's snapshot has no kind
  const touches = x.touches
  const cmds = touches?.commands
  return <article className={`mk-addon-row${dim ? ' is-dim' : ''}`} data-market-addon={x.id} data-addon-kind={x.kind || 'unknown'} data-addon-dim={dim ? '' : undefined}>
    <span className="mk-addon-glyph" aria-hidden="true"><Puzzle size={16} /></span>
    <div className="mk-addon-body">
      <div className="mk-addon-head">
        {onOpen && !dim ? <button type="button" className="mk-addon-name" onClick={() => onOpen(x.card)}>{x.name}</button> : <strong className="mk-addon-name">{x.name}</strong>}
        {tag && <span className="pvb-tag">{tag}</span>}
        {x.pinned && <span className="pvb-tag is-accent" data-addon-mark="pinned">{t('market.addons.pinned')}</span>}
        {x.recommended && <span className="pvb-tag is-accent" data-addon-mark="recommended">{t('market.addons.recommended')}</span>}
        {x.byAuthor && <span className="pvb-tag" data-addon-mark="by-author" title={t('market.addons.byAuthorHint')}>{t('market.addons.byAuthor')}</span>}
        {absorbed && <span className="pvb-tag" data-addon-mark="absorbed" data-absorbed-match={absorbed.match} title={absorbedHint}>{absorbed.version ? t('market.addons.absorbed', { version: absorbed.version }) : t('market.addons.absorbedNoVersion')}</span>}
        {dim && <span className="pvb-tag" data-addon-mark="unavailable">{dim}</span>}
      </div>
      {!!x.summary && <p className="mk-addon-summary">{x.summary}</p>}
      {!!note && <p className="mk-addon-note" data-addon-note>{note}</p>}
      {(!!cmds || !!touches?.code) && <div className="mk-addon-touch" data-addon-touches={touches!.code ? (cmds ? 'code+commands' : 'code') : 'commands'}>
        {cmds && <details className="mk-addon-touch-cmds"><summary>{cmds.count === 1 ? t('market.addons.touchCommand') : t('market.addons.touchCommands', { n: cmds.count })}</summary>
          <p>{t('market.addons.touchCommandsHint')}</p>
          <ul>{cmds.names.map((n) => <li key={n}><code>{n}</code></li>)}{cmds.count > cmds.names.length && <li className="mk-muted">{t('market.addons.touchMore', { n: cmds.count - cmds.names.length })}</li>}</ul></details>}
        {touches!.code && <span className="mk-addon-touch-code" data-addon-touch-code title={t('market.addons.touchCodeHint')}>{t('market.addons.touchCode')}<small>{t('market.addons.touchCodeHint')}</small></span>}
      </div>}
      <div className="mk-addon-meta">
        {!!x.author && <span>{x.author}</span>}
        <span data-addon-subscribers>{t('market.addons.subscribers', { n: x.subscribers })}</span>
        {!!x.latestVersion && <span>v{x.latestVersion}</span>}
        {x.content && <span data-addon-content-facts>{t(x.content.files === 1 ? 'market.addons.contentFact' : 'market.addons.contentFacts', { n: x.content.files, size: sizeText(x.content.bytes) })}</span>}
      </div>
    </div>
    {act && <div className="mk-addon-act">{act}</div>}
  </article>
}

/** "N add-ons" on a plugin's Store card and detail header (the server sends `addonCount` only when there are some). */
export function AddonCountChip({ n, onOpen }: { n: unknown; onOpen?: () => void }) {
  const { t } = useI18n()
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const text = n === 1 ? t('market.addons.countOne') : t('market.addons.count', { n })
  return onOpen
    ? <button type="button" className="mk-addon-count" data-addon-count={n} title={t('market.addons.countHint')} onClick={(e) => { e.stopPropagation(); onOpen() }}><Puzzle size={11} aria-hidden="true" />{text}</button>
    : <span className="mk-addon-count" data-addon-count={n}><Puzzle size={11} aria-hidden="true" />{text}</span>
}

type Tab = 'all' | AddonKind | 'other'
const KNOWN_COUNT_KEYS = new Set(['all', ...ADDON_KINDS])

/** True once the server has said add-ons are on and this detail is a plugin that can have them. */
export function useMarketAddonsTab(item: { id: string; type?: string; addon?: unknown } | null | undefined): boolean {
  const [on, setOn] = useState(false)
  const eligible = canHaveAddons(item)
  useEffect(() => {
    if (!eligible) { setOn(false); return }
    let alive = true
    void marketAddonsSupported().then((yes) => { if (alive) setOn(yes) })
    return () => { alive = false }
  }, [eligible, item?.id])
  return eligible && on
}

export function MarketAddons({ item, onOpen, store }: { item: { id: string; name?: string }; onOpen?: (card: MarketCard) => void; store?: AddonStore }) {
  const { t } = useI18n()
  // Add-ons or collections: a switch inside the tab (collections are lists of these same add-ons; no new level)
  const [view, setView] = useState<'addons' | 'collections'>('addons')
  const switcher = <div className="mk-src-chips mk-addons-view" role="group" aria-label={t('market.addons.viewLabel')} data-addons-view={view}>
    {(['addons', 'collections'] as const).map((v) => <button key={v} type="button" className="mk-filter-chip" aria-pressed={view === v} data-addons-view-pick={v} onClick={() => setView(v)}>{t(`market.addons.view.${v}`)}</button>)}
  </div>
  return view === 'collections'
    ? <MarketCollections parent={item} onOpen={onOpen} store={store} switcher={switcher} />
    : <AddonsList item={item} onOpen={onOpen} store={store} switcher={switcher} />
}

function AddonsList({ item, onOpen, store, switcher }: { item: { id: string; name?: string }; onOpen?: (card: MarketCard) => void; store?: AddonStore; switcher: ReactNode }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('all')
  const [sort, setSort] = useState<AddonSort>('default')
  const [page, setPage] = useState<MarketAddonsPage | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const ask = useRef(0)
  const mobile = !!window.tangu?.mobile
  // One account read for all the rows (each read checks the token with the server), not one per row
  const rowAccount = useAccount(!!store && !mobile && canSubscribeHere())

  const load = useCallback(async (next: { tab: Tab; sort: AddonSort; more?: boolean }) => {
    const seq = ++ask.current
    setLoading(true); setFailed(false)
    try {
      const pageNo = next.more && page ? page.page + 1 : 1
      const got = next.tab === 'other'
        ? await listAllMarketAddons(item.id, next.sort).then((all) => ({ ...all, items: all.items.filter((x) => !isKnownKind(x.kind)) }))
        : await listMarketAddons(item.id, { kind: next.tab === 'all' ? null : next.tab, sort: next.sort, page: pageNo, pageSize: ADDON_PAGE_SIZE })
      if (seq !== ask.current) return
      if (next.tab === 'other') got.total = got.items.length
      const merged = next.more && page && !got.closed ? { ...got, items: [...page.items, ...got.items.filter((x) => !page.items.some((y) => y.id === x.id))] } : got
      setPage(merged)
      // Another page only while the server says there is one and this page brought something (a list that moved
      // under us must not leave a "Load more" that never ends). Closed: nothing more, ever.
      setHasMore(next.tab !== 'other' && !got.closed && got.items.length > 0 && got.page * got.pageSize < got.total && merged.items.length < got.total)
      // Chips come from the first "all" answer and stay put while switching tabs (a kind answer counts the same way);
      // a closed answer replaces them (it lists nothing).
      setCounts((old) => (got.closed ? got.counts : old ?? got.counts))
    } catch (e) {
      // Signed out, or the switch went off since the tab appeared: the next detail page asks /features again.
      const status = (e as { status?: number } | null)?.status
      if (status === 401 || status === 404) forgetMarketAddonsSupport()
      if (seq === ask.current) setFailed(true)
    } finally {
      if (seq === ask.current) setLoading(false)
    }
  }, [item.id, page])

  useEffect(() => { void load({ tab: 'all', sort: 'default' }) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [item.id])

  const pick = (next: Tab) => { if (next === tab) return; setTab(next); setPage(null); setHasMore(false); void load({ tab: next, sort }) }
  const order = (next: AddonSort) => { setSort(next); setPage(null); setHasMore(false); void load({ tab, sort: next }) }

  const c = counts ?? {}
  // Kinds this client does not know: their own count keys, or what "all" has beyond the known kinds.
  const otherCount = Math.max(
    Object.entries(c).filter(([k]) => !KNOWN_COUNT_KEYS.has(k)).reduce((n, [, v]) => n + v, 0),
    (c.all ?? 0) - ADDON_KINDS.reduce((n, k) => n + (c[k] ?? 0), 0),
  )
  const kindTabs: Tab[] = [...ADDON_KINDS.filter((k) => (c[k] ?? 0) > 0), ...(otherCount > 0 ? ['other' as const] : [])]
  // One kind only: its chip would repeat "All", so no chips at all.
  const chips: Tab[] = kindTabs.length > 1 ? ['all', ...kindTabs] : []
  const countOf = (x: Tab) => (x === 'all' ? c.all ?? 0 : x === 'other' ? otherCount : c[x] ?? 0)
  const closed = !!page?.closed
  const items = page?.items ?? []
  const left = page ? Math.max(0, page.total - items.length) : 0
  // Content add-ons too (C7): subscribing places their files in this vault
  const row = (x: MarketAddon) => <AddonRow key={x.id} x={x} onOpen={onOpen}
    act={store && !mobile ? <AddonSubscribe card={x.card} absorbed={x.absorbed} store={store} shared account={rowAccount} /> : undefined} />

  return <section className="mk-addons" data-market-addons={item.id} aria-busy={loading || undefined}>
    {mobile && <p className="mk-addons-note" data-addons-desktop-only><Monitor size={13} aria-hidden="true" />{t('market.addons.desktopOnly')}</p>}
    <div className="mk-addons-bar">
      <div className="mk-addons-lead">{switcher}<p className="mk-muted">{t('market.addons.intro')}</p></div>
      <div className="mk-addons-tools">
        {chips.length > 0 && !closed && <div className="mk-src-chips" role="group" aria-label={t('market.addons.kindsLabel')} data-addons-kinds>
          {chips.map((x) => <button key={x} type="button" className="mk-filter-chip" aria-pressed={tab === x} data-addons-kind={x} onClick={() => pick(x)}>{t(`market.addons.kind.${x}`)}<small>{countOf(x)}</small></button>)}
        </div>}
        {!closed && <label className="mk-sort" data-addons-sort><span>{t('market.addons.sortLabel')}</span>
          <select value={sort} onChange={(e) => order(e.target.value as AddonSort)}>{ADDON_SORTS.map((s) => <option key={s} value={s}>{t(`market.addons.sort.${s}`)}</option>)}</select></label>}
      </div>
    </div>
    {closed && <p className="mk-addons-note" data-addons-closed>{t('market.addons.closed')}</p>}
    {failed && <p role="alert" className="mk-addons-fail">{t('market.addons.loadFail')} <button type="button" className="btn sm" onClick={() => void load({ tab, sort, more: !!page && items.length > 0 })}>{t('market.retry')}</button></p>}
    {loading && !items.length && <p role="status" className="mk-muted">{t('market.loading')}</p>}
    {!loading && !failed && !closed && page && !items.length && <p className="mk-muted" data-addons-empty>{t(tab === 'all' ? 'market.addons.empty' : 'market.addons.emptyKind')}</p>}
    {items.length > 0 && <div className="mk-addon-list">{items.map(row)}</div>}
    {!failed && hasMore && left > 0 && <button type="button" className="btn sm mk-addons-more" disabled={loading} data-addons-more onClick={() => void load({ tab, sort, more: true })}>{t('market.addons.more', { n: left })}</button>}
  </section>
}

// ── Subscribing (C2) ──

/** What the Store hands the subscribe controls: its own install path, its install records and its navigation. */
export interface AddonStore {
  /** Install a Store card through the Store's normal path, quietly (the caller says the result; a failure is said by the Store). */
  install: (card: MarketCard) => Promise<{ ok: boolean }>
  /** The Store's install record for an install slug (a Forsion plugin), if it is installed here. */
  installed: (slug: string) => InstalledItem | undefined
  /** Re-read the install records after a change. */
  refresh: () => unknown
  /** Close the Store and open Settings at a target (the plugin add-ons switch lives at advanced/a-experimental). */
  openSettings: (target: string) => void
  /** Show a vault folder in the notes tree (a content add-on just placed); closes the Store when it covers the tree. */
  reveal?: (path: string) => void
}
type AddonCard = MarketCard & { digest?: string | null; addon?: { kind?: string; parents?: AddonParentRef[] }; subscribed?: boolean; absorbedBy?: unknown }
const parentsOf = (card: AddonCard | null | undefined): AddonParentRef[] => (Array.isArray(card?.addon?.parents) ? card!.addon!.parents! : [])
export const ADDONS_SETTING = 'advanced/a-experimental'

/** Subscribing exists on the desktop only: phones and the web cannot run add-ons. */
export const canSubscribeHere = (): boolean => !window.tangu?.mobile && !!window.tangu?.marketInstall && !!window.tangu?.cloudFetch

/** The server answers add-ons (switch on, signed in): the subscribe controls show only then. `on` false = never asks. */
export function useAddonsLive(on: boolean): boolean {
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (!on) { setLive(false); return }
    let alive = true
    void marketAddonsSupported().then((yes) => { if (alive) setLive(yes) })
    return () => { alive = false }
  }, [on])
  return on && live
}

/** The signed-in account (undefined while asking, null when signed out). `on` false = does not ask. */
export function useAccount(on = true): string | null | undefined {
  const [acc, setAcc] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!on) return
    let alive = true
    let generation = 0
    const read = (rejected?: string): void => {
      const id = ++generation
      setAcc(undefined)
      // If authStatus is behind the dispatch check, stay read-only until the auth broadcast.
      void currentAccount().then((a) => { if (alive && id === generation && a !== rejected) setAcc(a) })
    }
    const invalidate = (e: Event) => read((e as CustomEvent<string>).detail)
    read()
    window.addEventListener(STORE_ACCOUNT_CHANGED, invalidate)
    const off = window.tangu?.onAuthChanged?.(() => read())
    return () => { alive = false; off?.(); window.removeEventListener(STORE_ACCOUNT_CHANGED, invalidate) }
  }, [on])
  return acc
}

/** Whether this account submitted the item (null while asking). */
function useMine(account: string | null | undefined, id: string): boolean | null {
  const [mine, setMine] = useState<boolean | null>(null)
  useEffect(() => {
    if (!account) { setMine(null); return }
    let alive = true
    setMine(null)
    void myItemIds(account).then((ids) => { if (alive) setMine(ids.has(id)) })
    return () => { alive = false }
  }, [account, id])
  return mine
}

/** The add-on's absorbed note from a card's `absorbedBy` (list cards and subscriptions carry it; detail pages do not). */
function absorbedOfCard(card: AddonCard): AddonAbsorbed | null {
  const hit = Array.isArray(card.absorbedBy) ? card.absorbedBy.find((x) => x && typeof x === 'object') as { version?: unknown; match?: unknown } | undefined : undefined
  return hit ? { version: typeof hit.version === 'string' && hit.version ? hit.version : null, match: hit.match === 'same' || hit.match === 'other' ? hit.match : 'unknown' } : null
}

/**
 * "Subscribe / Subscribed" for one add-on. `fallback` shows next to "You made this" (the detail page passes its plain
 * install button there: an author can still install their own published release the usual way).
 */
export function AddonSubscribe({ card, absorbed, store, wide, fallback, onChange, shared, account: given }: {
  card: AddonCard; absorbed?: AddonAbsorbed | null; store: AddonStore; wide?: boolean; fallback?: ReactNode; onChange?: (subscribed: boolean) => void
  /** The caller reads the account once for many buttons and passes it in `account` (undefined while it asks). */
  shared?: boolean; account?: string | null
}) {
  const { t } = useI18n()
  const own = useAccount(!shared)
  const account = shared ? given : own
  const mine = useMine(account, card.id)
  // List cards carry `subscribed` (signed-in read); an add-on's own page comes from the anonymous detail read and does
  // not, so it asks the signed-in detail once.
  const [subscribed, setSubscribed] = useState<boolean | null>(typeof card.subscribed === 'boolean' ? card.subscribed : null)
  const [asking, setAsking] = useState<'subscribe' | 'unsubscribe' | null>(null)
  const listedFor = useRef(account)
  useEffect(() => {
    setAsking(null)
    if (!listedFor.current && account) listedFor.current = account
    if (typeof card.subscribed === 'boolean' && account === listedFor.current) { setSubscribed(card.subscribed); return }
    if (!account || !canSubscribeHere()) return
    let alive = true
    setSubscribed(null)
    void subscribedTo(card.id).then((v) => { if (alive) setSubscribed(v ?? false) })
    return () => { alive = false }
  }, [card.id, card.subscribed, account])
  const content = isContentAddon(card)
  if (!canSubscribeHere() || !account || mine === null || subscribed === null || (content && !canPlaceContent())) return null
  if (mine) return <><span className={`mk-addon-own${wide ? ' is-wide' : ''}`} data-addon-own={card.id}><Check size={13} aria-hidden="true" />{t('market.addons.own')}</span>{fallback}</>
  const cls = `btn sm${wide ? ' mk-wide-btn' : ' ghost'}`
  const done = (next: boolean) => { setSubscribed(next); onChange?.(next) }
  // The one wide button on an add-on's own page stays the page's main action; in a list of rows it is a quiet one
  return <>
    {subscribed
      ? <button type="button" className={cls} data-addon-subscribe="on" aria-pressed="true" title={t('market.subs.unsubscribeHint')} onClick={() => setAsking('unsubscribe')}><Check size={13} />{t('market.subs.subscribed')}</button>
      : <button type="button" className={wide ? `${cls} primary` : cls} data-addon-subscribe="off" aria-pressed="false" onClick={() => setAsking('subscribe')}>{t('market.subs.subscribe')}</button>}
    {asking === 'subscribe' && <AddonSubscribeDialog card={card} absorbed={absorbed ?? absorbedOfCard(card)} store={store} account={account} onClose={() => setAsking(null)} onDone={() => done(true)} />}
    {asking === 'unsubscribe' && (content
      ? <ContentUnsubscribeDialog account={account} itemId={card.id} name={card.name} onClose={() => setAsking(null)} onDone={() => done(false)} />
      : <AddonUnsubscribeDialog itemId={card.id} name={card.name} slug={card.installSlug} store={store} account={account} onClose={() => setAsking(null)} onDone={() => done(false)} />)}
  </>
}

/** A Store window reads its plugins a moment after it opens: until then every original plugin would look missing. */
export function usePluginsLoaded(): boolean {
  const [loaded, setLoaded] = useState(externalPluginsLoaded)
  useEffect(() => {
    if (loaded) return
    const timer = setInterval(() => { if (externalPluginsLoaded()) setLoaded(true) }, 200)
    return () => clearInterval(timer)
  }, [loaded])
  return loaded
}

/** C3: whether an add-on may read each original plugin's saved data, as the card starts: a sealed one never; otherwise what
 *  the account answered (Install here / restore), else what this device has, else yes (on by default). Keyed by package id.
 *  The default "yes" stands only where this device's choices are known (`undecidedDataBases` says where they are not). */
export function initialDataChoices(parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], slug: string | undefined, server?: Record<string, boolean> | null): Record<string, boolean> {
  return Object.fromEntries(parents.map((p) => {
    if (SEALED_BASES.has(p.packageId)) return [p.packageId, false]
    const answered = server && typeof server[p.id] === 'boolean' ? server[p.id] : undefined
    const here = slug ? addonDataChoice(slug, p.packageId) : undefined
    return [p.packageId, answered ?? here ?? true]
  }))
}

/** C3: the originals a card for this add-on has nothing to start from: not sealed, no answer from the account, and this
 *  device's choices can't be read (unknown; `strict` also while they are still loading). They start unticked as "Your
 *  call", and nothing is kept here or sent to the account for them unless the user ticks or unticks the box (not known is
 *  not "no", and a default "yes" must not stand in for a choice this device may already have). */
export function undecidedDataBases(parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], slug: string | undefined, server?: Record<string, boolean> | null, strict = false): Set<string> {
  const status = addonDataChoicesState().status
  if (!slug || status === 'ok' || (!strict && status === 'loading')) return new Set()
  return new Set(parents.filter((p) => !SEALED_BASES.has(p.packageId) && !(server && typeof server[p.id] === 'boolean')).map((p) => p.packageId))
}

/** C3: one row per original plugin on a confirm card, "Read the data X saves (read-only)", ticked by default; a sealed one
 *  has no box (add-ons can never read it); an `undecided` one is unticked with "Your call". `rows` = package id + the name
 *  shown for it. */
export function AddonDataRows({ rows, value, onChange, disabled, undecided, review }: { rows: ReadonlyArray<{ packageId: string; name: string }>; value: Record<string, boolean>; onChange: (next: Record<string, boolean>) => void; disabled?: boolean; undecided?: ReadonlySet<string>; review?: ReadonlySet<string> }) {
  const { t } = useI18n()
  const ic = { size: 15, strokeWidth: 1.8 }
  return <>{rows.map((r) => {
    const sealed = SEALED_BASES.has(r.packageId)
    const open = !sealed && !!undecided?.has(r.packageId)
    const on = !sealed && !open && value[r.packageId] !== false
    return <div className="un-row" key={`data:${r.packageId}`} data-addon-data-row={r.packageId} data-addon-data-on={open ? 'undecided' : on ? 'on' : 'off'}><Database {...ic} />
      <div className="un-tx">
        {sealed ? <span>{t('market.subs.data.row', { name: r.name })}</span>
          : <label className="dialog-check"><input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange({ ...value, [r.packageId]: e.target.checked })} /><span>{t('market.subs.data.row', { name: r.name })}</span></label>}
        <small>{t(sealed ? 'market.subs.data.sealed' : open && review?.has(r.packageId) ? 'market.subs.data.reviewHint' : open ? 'market.subs.data.unknownHint' : 'market.subs.data.hint')}</small>
      </div>
      {open && <span className="un-pill" data-addon-data-undecided>{t('market.subs.data.decide')}</span>}
    </div>
  })}</>
}

type BaseRow = { p: AddonParentRef; name: string; localVersion: string | null; state: 'ready' | 'missing' | 'old' | 'placeholder' | 'closed' }

/**
 * The confirm card before subscribing (or, for an add-on already subscribed, before installing it here): what it is,
 * which plugin it sits on and whether that is here, the Forsion requirements, then one button. Missing original plugins
 * are installed first through the Store (each of an adapter's). With "Plugin add-ons" on, a code add-on gets one row per
 * original plugin: may it read that plugin's saved data (C3, `AddonDataRows`); the choice is kept on this device and sent
 * to the account with the subscription. `dataAccess` replaces those rows when given; `initialData` = the account's answer
 * (Install here), keyed by parent store id.
 */
export function AddonSubscribeDialog({ card: original, absorbed, store, account, mode = 'subscribe', version, dataAccess, subscriptionId, initialData, onConflict, conflictMessage, onClose, onDone }: {
  card: AddonCard; absorbed?: AddonAbsorbed | null; store: AddonStore; account: string; mode?: 'subscribe' | 'install'
  /** A content add-on only (C7): place this version (the versions tab, "Save a new copy"), beside any copy already here. */
  version?: string
  onConflict?: (error: GrantConflict) => void; conflictMessage?: string
  dataAccess?: ReactNode; subscriptionId?: string; initialData?: Record<string, boolean> | null; onClose: () => void; onDone: () => void
}) {
  const { t, locale } = useI18n()
  const titleId = useId()
  const appVersion = useMarketVersion()
  const plugins = usePluginStore((s) => s.plugins)
  const loaded = usePluginsLoaded()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(conflictMessage ?? '')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  useEscape(() => { if (!busy) onClose() })
  const [listed, setListed] = useState<AddonCard | null>(null)
  const card = listed ?? original
  const parents = parentsOf(card)
  const switchOn = addonsEnabled()
  const compat = marketplaceCompatibility(card, appVersion, marketPlatform())
  // A content add-on (C7): files copied into this vault, nothing installed as a plugin, nothing run
  const content = isContentAddon(card)
  const target = useContentTarget(card.id, content, content ? version : undefined)
  const facts = content ? contentFactsOf((card as { content?: unknown }).content) : null
  const bases: BaseRow[] = parents.map((p) => {
    const local = localBase(p.packageId, plugins)
    const state = p.placeholder ? 'placeholder' : p.addonsClosed ? 'closed' : baseState(p, plugins) ?? 'ready'
    return { p, name: local ? pluginDisplayName(local, locale) : p.name || p.packageId, localVersion: local?.version ?? null, state }
  })
  const missing = bases.filter((b) => b.state === 'missing')
  // C3: read each original's saved data? (code add-ons, "Plugin add-ons" on, a Store add-on folder)
  const slug = typeof card.installSlug === 'string' && MARKET_ITEM_ID.test(card.installSlug) ? card.installSlug : undefined
  const dataRowsOn = switchOn && !content && !dataAccess && parents.length > 0 && !!slug
  // List rows carry the reviewed digest. A standalone detail may omit it, so read the
  // parent's list while opening this card, never after the user has confirmed.
  const parentId = parentsOf(original)[0]?.id
  const [digest, setDigest] = useState<string | null | undefined>(undefined)
  const [stale, setStale] = useState(false)
  useEffect(() => {
    if (!dataRowsOn) return
    let active = true
    if (mode === 'install') { setDigest(original.digest ?? null); return }
    void prepareMarketCaps(account).then(async (caps) => {
      let value = original.digest
      const reviewing = parentsOf(original).some((p) => slug && needsGrantReview(slug, p.packageId))
      if ((value === undefined || reviewing) && parentId && caps?.patch) {
        const page = await listAllMarketAddons(parentId, 'default').catch(() => null)
        const fresh: AddonCard | undefined = page?.items.find((x) => x.id === original.id)?.card
        if (active && fresh) setListed(fresh)
        value = fresh?.digest
      }
      if (active) setDigest(value ?? null)
    })
    return () => { active = false }
  }, [account, original.id, original.digest, dataRowsOn, mode, parentId, slug])
  // what the card starts from follows this device's choices as they load; a box the user touched stays as they set it
  useAddonDataChoices() // re-render when they load / change
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  // this device's choices can't be read and the account has no answer: "Your call" (unticked) until the box is touched.
  // A row once shown that way stays so (G-ui ⑯): this device's choices coming in later (another window's broadcast) must not
  // turn an untouched row into the default "yes" — only this device's own choice for that original, if it has one, shows.
  const shownUndecided = useRef(new Set<string>())
  for (const k of undecidedDataBases(parents, slug, initialData)) shownUndecided.current.add(k)
  const undecided = new Set([...shownUndecided.current].filter((k) => !Object.hasOwn(touched, k) && (slug ? addonDataChoice(slug, k) : undefined) === undefined))
  const review = new Set(parents.filter((p) => slug && needsGrantReview(slug, p.packageId)).map((p) => p.packageId))
  for (const pkg of review) if (!Object.hasOwn(touched, pkg)) undecided.add(pkg)
  const readData = { ...initialDataChoices(parents, slug, initialData), ...Object.fromEntries([...undecided].map((k) => [k, false])), ...touched }
  const blockers = [
    ...(!parents.length ? [t('market.subs.blockNoBase')] : []),
    ...bases.filter((b) => b.state === 'placeholder').map((b) => t('market.subs.blockPlaceholder', { name: b.name })),
    ...bases.filter((b) => b.state === 'closed').map((b) => t('market.subs.blockClosed', { name: b.name })),
    ...bases.filter((b) => b.state === 'old').map((b) => t('market.subs.blockOld', { name: b.name, local: b.localVersion ?? '?', version: b.p.minVersion ?? '' })),
    ...(compat === 'version' ? [t('market.subs.blockVersion', { req: requirementsText(card), version: appVersion })] : []),
    ...(compat === 'platform' ? [t('market.subs.blockPlatform')] : []),
  ]
  // content: the vault must be known; "place here" only when it is not there yet (the card says why otherwise)
  const contentBlocked = content && (target.here === 'asking' || target.blockers.length > 0 || (mode === 'install' && target.here !== 'absent' && !target.copy))
  const blocked = stale || (dataRowsOn && digest === undefined) || !switchOn || !loaded || blockers.length > 0 || contentBlocked
  const sep = t('common.listSep')
  const label = busy ? t('market.subs.working')
    : missing.length ? t(mode === 'install' ? 'market.subs.installBasesThenHere' : 'market.subs.installBasesThen', { list: missing.map((b) => b.name).join(sep) })
    : content ? t(mode === 'install' ? 'market.content.goHere' : target.here === 'absent' ? 'market.content.go' : 'market.subs.subscribe')
    : t(mode === 'install' ? 'market.subs.installHere' : 'market.subs.subscribe')

  const go = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      const before = pendingAtClick(account, card.id)
      const read = await readMissingBases(missing, appVersion)
      if (!read.ok) throw new Error(read.problem === 'incompatible' ? t('market.subs.baseIncompatible', { name: read.name }) : t('market.subs.baseStoreOld', { name: read.name, version: read.version, need: read.need }))
      for (const base of read.cards) {
        if (!(await store.install(base)).ok) return // the Store said why; nothing subscribed
      }
      const now = usePluginStore.getState().plugins
      const still = parents.find((p) => baseState(p, now) !== null)
      if (still) throw new Error(t('market.subs.baseStill', { name: still.name || still.packageId }))
      // signed in as someone else meanwhile (placing a content add-on without subscribing writes nothing for the account)
      if (!(content && mode === 'install') && (await currentAccount()) !== account) throw new Error(t('market.subs.accountMoved'))
      // C3: the data choice per original, kept on this device before it is installed (its first read already sees it)
      if (dataRowsOn) await loadAddonDataChoices() // a click before this device's choices came in: start from them, not the default
      // an original with nothing to start from ("Your call") and an untouched box: nothing kept here, nothing sent for it —
      // also one the card showed as "Your call" whose choices came in since (the box the user saw was never ticked)
      const open = dataRowsOn ? new Set([...undecidedDataBases(parents, slug, initialData, true), ...undecided].filter((k) => !Object.hasOwn(touched, k))) : new Set<string>()
      const shown = dataRowsOn ? { ...initialDataChoices(parents, slug, initialData), ...touched } : null
      const data = shown ? Object.fromEntries(parents.filter((p) => !open.has(p.packageId)).map((p) => [p.packageId, !SEALED_BASES.has(p.packageId) && shown[p.packageId] !== false])) : null
      // as the account gets it: parent store id → choice (only the ones decided here)
      const cell = data ? Object.fromEntries(parents.filter((p) => Object.hasOwn(data, p.packageId)).map((p) => [p.id, data[p.packageId]])) : null
      // this device's choices for it once the card's are kept (or not): what the gate reads from now on (null = not known)
      let hereNow: Record<string, boolean> | null = null
      const explicit = Object.keys(touched).filter((pkg) => data && Object.hasOwn(data, pkg))
      const finish = pendingConfirmation(account, card.id, parents, explicit, before)
      let revision: string | undefined
      let prior: Record<string, string> | undefined
      let saved = false
      const tellAccount = async (): Promise<void> => {
        // Install here: tell the account too, only while it still subscribes, and only where it still has what the card
        // showed (another device's newer answer stays); noted first, so a send that does not land goes again later
        if (mode !== 'install' || !cell || !Object.keys(cell).length || !slug) return
        const fresh = notePendingDataChoice(account, card.id, cell, { parents, slug, digest, subscriptionId, revision, prior, before, here: hereNow, was: Object.fromEntries(Object.keys(cell).flatMap((k) => (typeof initialData?.[k] === 'boolean' ? [[k, initialData[k]]] : []))) })
        let conflict: GrantConflict | undefined
        await replayDataChoices(account, [card.id], (e) => { conflict = e }, fresh)
        if (conflict) {
          setTouched({})
          setStale(true)
          onConflict?.(conflict)
          throw conflict
        }
      }
      if (data && slug && Object.keys(data).length) {
        prior = priorReceipts(slug)
        saved = await confirmAddonDataChoices(slug, data, explicit).then((id) => { revision = id; return true }, () => false)
        if (saved) prior = undefined
        if (Object.keys(data).some((pkg) => needsGrantReview(slug, pkg) || (saved && data[pkg] && addonDataChoice(slug, pkg) === false))) throw new GrantConflict('changed')
        // not kept: read what this device has now from the main process (this window's copy may be older)
        hereNow = saved ? { ...data } : await dataChoicesNow(slug)
        // a "no" that did not land where this device still keeps a "yes" (or can't tell): the add-on is not installed
        // (nor subscribed) this time; the account still gets the "no" when it is already subscribed (restore respects it)
        if (!saved && Object.entries(data).some(([pkg, v]) => v === false && !SEALED_BASES.has(pkg) && (hereNow === null || hereNow[pkg] === true))) {
          try {
            try { await protectRefusals(slug, data, prior) }
            finally { if (mode === 'install') await tellAccount() }
          } catch (e) {
            if (e instanceof GrantConflict) throw e
            // The refusal was not kept. Do not install even if its network note also failed.
          }
          throw new Error(t(mode === 'install' ? 'market.subs.data.revokeNotSavedHere' : 'market.subs.data.revokeNotSaved', { name: card.name }))
        }
        if (!saved) panelToast(t('market.subs.data.notSaved', { name: card.name }), true)
      }
      // "Install here" is for what the list says is subscribed: it does not subscribe again (that may have been undone elsewhere)
      if (mode === 'subscribe') {
        const choice = cell && Object.keys(cell).length ? cell : undefined // nothing decided: no body (an empty cell would wipe it)
        await subscribeAddon(card.id, choice, account, digest, saved ? finish : undefined).catch(async (e: unknown) => {
          if (choice && slug && e instanceof GrantConflict) {
            if (await reviewConflict(e, account, slug, parents, choice, revision)) {
              if (saved) finish()
              return
            }
            setTouched({})
            setStale(true)
          }
          throw e
        })
      }
      else await tellAccount()
      if (content) {
        // copied into the vault the card showed (main checks it is still the open one); already there = only subscribed
        if ((target.here === 'absent' || target.copy) && target.state?.vault) await placeAndReport({ itemId: card.id, name: card.name, state: target.state, subscribed: mode === 'subscribe', version, copy: target.copy, syncOn: target.sync.on, reveal: store.reveal })
        else panelToast(t('market.content.doneThere', { name: card.name }))
        onDone()
        onClose()
        return
      }
      let here = !!store.installed(card.installSlug)
      if (!here) here = (await store.install(card)).ok
      if (here) markInstalledHere(account, card.id)
      panelToast(t(here ? 'market.subs.done' : 'market.subs.doneNotHere', { name: card.name }), !here)
      onDone()
      onClose()
    } catch (e) {
      if (alive.current) setError(e instanceof SubscriptionError ? e.message : ipcErrorText(e))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const ic = { size: 15, strokeWidth: 1.8 }
  const pill = (b: BaseRow) => !loaded ? <span className="un-pill"><Loader2 size={12} className="mk-spin" aria-hidden="true" /></span>
    : <span className="un-pill" data-tone={b.state === 'ready' ? 'keep' : b.state === 'missing' ? undefined : 'del'}>{t(`market.subs.base.${b.state}`)}</span>
  const compatKey = compat === 'compatible' ? 'market.compatible' : compat === 'version' ? 'market.requiresUpdate' : compat === 'platform' ? 'market.platformUnavailable' : 'market.requirementsUnknown'
  return createPortal(
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-addon-confirm={card.id}>
      <DialogOverlay onMouseDown={() => { if (!busy) onClose() }}>
        <div className="dialog un-dlg mk-addon-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
          <div className="dialog-title" id={titleId}>{t(mode === 'install' ? (content ? (version ? 'market.content.titleVersion' : 'market.content.titleHere') : 'market.subs.titleHere') : 'market.subs.title', { name: card.name, version: version ?? '' })}</div>
          {mode === 'subscribe' && <div className="dialog-msg">{t(content ? 'market.content.intro' : 'market.subs.intro')}</div>}
          <div className="un-list">
            <div className="un-row" data-addon-confirm-row="item"><Puzzle {...ic} /><div className="un-tx">{card.name}<small>{[card.author, card.latestVersion ? `v${card.latestVersion}` : ''].filter(Boolean).join(' · ')}</small></div>
              <span className="un-pill" data-tone="keep"><ShieldCheck size={12} aria-hidden="true" /> {t('market.subs.reviewed')}</span></div>
            {bases.map((b) => <div className="un-row" key={b.p.id} data-addon-confirm-base={loaded ? b.state : 'checking'}><Box {...ic} />
              <div className="un-tx">{t('market.subs.sitsOn', { name: b.name })}<small>{[b.p.minVersion ? t('market.subs.needs', { version: b.p.minVersion }) : '', b.localVersion ? t('market.subs.local', { version: b.localVersion }) : ''].filter(Boolean).join(' · ') || ' '}</small></div>{pill(b)}</div>)}
            <div className="un-row" data-addon-confirm-row="app" data-addon-confirm-compat={compat}><Monitor {...ic} /><div className="un-tx">{t('market.forsionVersion')}<small>{requirementsText(card)} · {t('market.subs.thisApp', { version: appVersion })}</small></div>
              <span className="un-pill" data-tone={compat === 'version' || compat === 'platform' ? 'del' : 'keep'}>{t(compatKey)}</span></div>
            {content ? <ContentConfirmRows target={target} files={facts?.files ?? null} bytes={facts?.bytes ?? null} />
              : dataAccess ?? (dataRowsOn && <AddonDataRows rows={bases.map((b) => ({ packageId: b.p.packageId, name: b.name }))} value={readData} undecided={undecided} review={review} onChange={(next) => setTouched((t0) => ({ ...t0, ...Object.fromEntries(Object.entries(next).filter(([k, v]) => readData[k] !== v)) }))} disabled={busy || stale || digest === undefined} />)}
          </div>
          {absorbed && <p className="mk-addon-confirm-note" data-addon-confirm-note="absorbed">{absorbed.version ? t('market.subs.absorbed', { version: absorbed.version }) : t('market.subs.absorbedNoVersion')}</p>}
          {content && <ContentConfirmNotes target={target} />}
          {!switchOn && <p className="mk-addon-confirm-note is-block" data-addon-confirm-note="switch-off">{t('market.subs.switchOff')}
            <button type="button" className="btn sm ghost" data-addon-open-setting onClick={() => { onClose(); store.openSettings(ADDONS_SETTING) }}><Settings size={13} />{t('market.subs.openSetting')}</button></p>}
          {blockers.map((x) => <p key={x} className="mk-addon-confirm-note is-block" data-addon-confirm-note="blocked">{x}</p>)}
          {!!error && <p role="alert" className="mk-addon-confirm-note is-block" data-addon-confirm-note="error">{error}</p>}
          <div className="un-foot">
            <span className="un-note">{t(content ? 'market.content.foot' : 'market.subs.foot')}</span>
            <div className="dialog-actions">
              <button className="dialog-btn" disabled={busy} onClick={onClose}>{t('amdlg.cancel')}</button>
              <button className="dialog-btn" data-primary autoFocus disabled={blocked || busy} data-addon-confirm-go={missing.length ? 'with-bases' : mode} data-addon-confirm-content={content ? target.here : undefined} onClick={() => void go()}>{busy && <Loader2 size={13} className="mk-spin" />}{label}</button>
            </div>
          </div>
        </div>
      </DialogOverlay>
    </div>,
    document.body,
  )
}

/** One confirm, then: off the account, and this device's copy through the normal uninstall (to the trash, settings kept). */
function AddonUnsubscribeDialog({ itemId, name, slug, store, account, onClose, onDone }: {
  itemId: string; name: string; slug: string | null; store: AddonStore; account: string; onClose: () => void; onDone: () => void
}) {
  const { t } = useI18n()
  const here = !!(slug && (store.installed(slug) || pluginBySlug(slug))) // shown on the card; the removal looks again itself
  const ic = { size: 15, strokeWidth: 1.8 }
  const rows: UninstallRow[] = [
    { icon: <Cloud {...ic} />, title: t('market.subs.rowAccount'), dest: t('market.subs.destRemoved'), tone: 'del' },
    ...(here ? [
      { icon: <Puzzle {...ic} />, title: t('market.subs.rowHere'), sub: name, dest: t('market.subs.destTrash'), tone: 'del' as const },
      { icon: <SlidersHorizontal {...ic} />, title: t('market.subs.rowSettings'), dest: t('market.subs.destKept'), tone: 'keep' as const },
    ] : []),
    { icon: <Box {...ic} />, title: t('market.subs.rowBase'), dest: t('market.subs.destUntouched'), tone: 'keep' },
  ]
  const run = async (): Promise<void> => {
    try {
      const r = await unsubscribeAndRemove(account, itemId, slug || `market-${itemId}`, name)
      onDone()
      await store.refresh()
      if (!r.here) panelToast(t('market.subs.unsubscribed', { name })) // with a copy here the uninstall said how it went (its undo, or its error)
    } catch (e) {
      panelToast(e instanceof SubscriptionError ? e.message : ipcErrorText(e), true)
    }
  }
  return <UninstallDialog title={t('market.subs.unsubTitle', { name })} message={t('market.subs.unsubMsg')} rows={rows} confirmLabel={t('market.subs.unsubscribe')} onConfirm={() => void run()} onClose={onClose} />
}

/** Store › Installed: what this account subscribes to, and how each stands on this device. Nothing subscribed = nothing shown. */
export function MarketSubscriptions({ store }: { store: AddonStore }) {
  const { t, locale } = useI18n()
  const live = useAddonsLive(canSubscribeHere())
  const account = useAccount(live) // the server switch off: not even the account is asked (Store › Installed stays as on main)
  const plugins = usePluginStore((s) => s.plugins)
  const [list, setList] = useState<SubscriptionList | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [asking, setAsking] = useState<{ kind: 'install' | 'unsubscribe'; s: Subscription; version?: string; message?: string } | null>(null)
  const reopen = useRef<{ account: string; id: string; message: string } | null>(null)
  const [off, setOff] = useState(false)
  // Content add-ons (C7): how each stands in the vault open now (one read for all of them)
  const contentIds = useMemo(() => (list?.items ?? []).filter((s) => isContentAddon(s.item)).map((s) => s.itemId), [list])
  const cstate = useContentState(contentIds, live && !!account && canPlaceContent(), tick)
  useEffect(() => {
    setAsking(null)
    const retry = reopen.current
    if (retry?.account !== account) reopen.current = null
    if (!live || !account) { setList(null); setFailed(false); setOff(false); return }
    let alive = true
    // a data choice that did not reach the account before goes first, so the list (and an "Install here" card) shows it.
    // Nothing noted, or "Plugin add-ons" off: no request at all (the list is asked as before)
    replayDataChoices(account).catch(() => {}).then(() => listSubscriptions()).then((l) => {
      if (!alive) return
      setList(l); setFailed(false); setOff(false)
      if (retry && retry.account === account && reopen.current === retry) {
        reopen.current = null
        const s = l.items.find((x) => x.itemId === retry.id)
        if (s?.available && s.item) setAsking({ kind: 'install', s, message: retry.message })
      }
    }).catch((e) => {
      if (!alive) return
      const status = (e as { status?: number } | null)?.status
      // the server switch went off (a remembered "on" was stale): nothing here, collections included
      if (status === 401 || status === 404) { forgetMarketAddonsSupport(); setList(null); setOff(true) } else setFailed(true)
    })
    return () => { alive = false }
  }, [live, account, tick])
  if (!live || !account || off) return null
  if (failed) return <section className="mk-subs" data-market-subscriptions="failed"><p role="alert" className="mk-addons-fail">{t('market.subs.loadFail')} <button type="button" className="btn sm" onClick={() => setTick((n) => n + 1)}>{t('market.retry')}</button></p></section>
  // Collections this device subscribed to: listed with their new entries, even when no add-on is subscribed any more.
  // Always the second child here, so a list that just got its first entry does not remount it (its card stays open).
  const collections = <SubscribedCollections account={account} store={store} onChange={() => setTick((n) => n + 1)} />
  if (!list) return <>{null}{null}</> // collections wait for the subscriptions answer (it says whether the switch is on)
  if (!list.items.length) return <>{null}{collections}</>
  const device = deviceRecord(account)
  const switchOn = addonsEnabled()
  const reload = () => { setTick((n) => n + 1); void store.refresh() }
  const leave = async (s: Subscription, version: string): Promise<void> => { await dismissContentVersion(s.itemId, version); setTick((n) => n + 1) }

  const row = (s: Subscription) => {
    const slug = s.install?.installSlug ?? s.item?.installSlug ?? `market-${s.itemId}`
    const rec = store.installed(slug)
    const local = pluginBySlug(slug, plugins)
    const name = s.item?.name || (local ? pluginDisplayName(local, locale) : t('market.subs.goneName')) // deleted, nothing here to name it by
    const bases = parentsOf(s.item)
    const waiting = bases.find((p) => baseState(p, plugins) === 'missing')
    const fail = device.failed[s.itemId]
    const content = isContentAddon(s.item)
    const here = content ? (cstate === undefined ? 'asking' : contentHere(cstate, s.itemId)) : null
    const placedHere = content ? cstate?.items[s.itemId] : undefined
    const newer = content && s.available ? newerContent(placedHere, s.item?.latestVersion, compareMarketVersions) : null
    let status: string
    let tone: 'ok' | 'warn' | 'muted' = 'muted'
    // a content add-on: files in this vault (never a plugin); only clicks here place or remove them
    if (content && s.available) {
      status = here === 'placed' ? t('market.content.st.placed', { folder: placedHere!.records.map((r) => r.folder).join(t('common.listSep')) })
        : here === 'there' ? t('market.content.st.there') : here === 'absent' ? t('market.content.st.absent')
        : here === 'noVault' ? t(cstate?.reason === 'online-vault' ? 'market.content.st.online' : 'market.content.st.noVault')
        : here === 'asking' ? t('market.addons.tag.content') : t('market.content.st.unknown')
      tone = here === 'placed' || here === 'there' ? 'ok' : here === 'unknown' ? 'warn' : 'muted'
      if (newer) status = `${status} · ${t('market.content.st.newer', { version: newer })}`
    } else if (!s.available) {
      tone = 'warn'
      status = s.reason === 'deleted' || s.reason === 'unlisted' ? t(rec ? 'market.subs.st.delistedHere' : 'market.subs.st.delisted')
        : s.reason === 'parent_closed' ? t('market.subs.st.parentClosed') : s.reason === 'not_addon' ? t('market.subs.st.notAddon') : t('market.subs.st.parentGone')
    } else if (rec) { status = t('market.subs.st.here'); tone = 'ok' }
    else if (fail && fail.n >= MAX_FAILS) { status = t('market.subs.st.failed', { reason: fail.reason }); tone = 'warn' }
    else if (device.seen.includes(s.itemId)) status = t('market.subs.st.removedHere')
    else if (waiting) status = t('market.subs.st.waitBase', { name: waiting.name || waiting.packageId })
    else status = t('market.subs.st.notHere')
    const canInstall = s.available && !rec && !!s.item && switchOn && !content
    const canPlace = content && s.available && !!s.item && switchOn && here === 'absent'
    const absorbed = s.absorbed[0]
    return <article key={s.itemId} className="mk-addon-row" data-subscription={s.itemId} data-subscription-state={content && s.available ? `content-${here}` : !s.available ? (s.reason ?? 'unavailable') : rec ? 'here' : fail && fail.n >= MAX_FAILS ? 'failed' : 'absent'}>
      <span className="mk-addon-glyph" aria-hidden="true"><Puzzle size={16} /></span>
      <div className="mk-addon-body">
        <div className="mk-addon-head"><strong className="mk-addon-name" title={s.itemId}>{name}</strong>
          {!!absorbed && <span className="pvb-tag" data-addon-mark="absorbed">{absorbed.version ? t('market.addons.absorbed', { version: absorbed.version }) : t('market.addons.absorbedNoVersion')}</span>}</div>
        <div className="mk-addon-meta">
          {bases.length > 0 && <span>{bases.map((p) => t('market.subs.sitsOn', { name: p.name || p.packageId })).join(t('common.listSep'))}</span>}
          {!!rec?.version && <span>v{rec.version}</span>}
        </div>
        <p className="mk-subs-status" data-tone={tone}>{status}</p>
      </div>
      <div className="mk-addon-act">
        {canInstall && <button type="button" className="btn sm primary" data-subscription-install={s.itemId} onClick={() => setAsking({ kind: 'install', s })}>{fail && fail.n >= MAX_FAILS ? t('market.subs.retry') : t('market.subs.installHere')}</button>}
        {canPlace && <button type="button" className="btn sm primary" data-subscription-place={s.itemId} onClick={() => setAsking({ kind: 'install', s })}>{t('market.content.goHere')}</button>}
        {newer && switchOn && !!cstate?.vault && <>
          <button type="button" className="btn sm" data-subscription-save-new={s.itemId} onClick={() => setAsking({ kind: 'install', s, version: newer })}>{t('market.content.saveNew')}</button>
          <button type="button" className="btn sm ghost" data-subscription-leave={s.itemId} onClick={() => void leave(s, newer)}>{t('market.content.leave')}</button></>}
        <button type="button" className="btn sm ghost" data-subscription-unsubscribe={s.itemId} onClick={() => setAsking({ kind: 'unsubscribe', s })}>{t('market.subs.unsubscribe')}</button>
      </div>
    </article>
  }

  return <><section className="mk-subs" data-market-subscriptions={list.items.length}>
    <div className="mk-subs-head"><h3>{t('market.subs.mine')}</h3><span className="mk-muted">{t('market.subs.mineCount', { n: list.items.length })}</span></div>
    {!switchOn && <p className="mk-addons-note" data-subscriptions-switch-off>{t('market.subs.switchOffList')}
      <button type="button" className="btn sm ghost" data-addon-open-setting onClick={() => store.openSettings(ADDONS_SETTING)}><Settings size={13} />{t('market.subs.openSetting')}</button></p>}
    <div className="mk-addon-list">{list.items.map(row)}</div>
    {asking?.kind === 'install' && asking.s.item && <AddonSubscribeDialog mode="install" conflictMessage={asking.message} onConflict={(e) => {
      if (e.reason === 'not_subscribed') panelToast(e.message, true)
      else reopen.current = { account, id: asking.s.itemId, message: e.message }
      setAsking(null)
      setList(null)
      reload()
    }} version={asking.version} card={{ ...asking.s.item, digest: asking.s.digest }} absorbed={asking.s.absorbed[0] ? { version: asking.s.absorbed[0].version, match: 'unknown' } : null} subscriptionId={asking.s.subscriptionId} initialData={asking.s.dataAccess ?? null} store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />}
    {asking?.kind === 'unsubscribe' && (isContentAddon(asking.s.item)
      ? <ContentUnsubscribeDialog account={account} itemId={asking.s.itemId} name={asking.s.item?.name || t('market.subs.goneName')} onClose={() => setAsking(null)} onDone={reload} />
      : <AddonUnsubscribeDialog itemId={asking.s.itemId} name={asking.s.item?.name || t('market.subs.goneName')} slug={asking.s.install?.installSlug ?? asking.s.item?.installSlug ?? `market-${asking.s.itemId}`} store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />)}
  </section>{collections}</>
}
