/**
 * Store detail page → "Add-ons" tab → "Collections" (plugin add-ons, phase 3 C6): lists of this plugin's add-ons that
 * people put together. A collection's entries are drawn like the add-on rows; taken-down ones stay in the list, greyed.
 * "Subscribe to all" shows one confirm card with what each entry does here, then subscribes and installs entry by
 * entry. Owners create and edit their collections here (reviewed before they are public); the plugin's author can report
 * one. Phones only look. Store › Installed lists the subscribed collections with their new entries: the account's (S9
 * server, every device) or, on an older server, the ones this device subscribed to.
 * The data and the run: services/marketCollections.ts.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowLeft, ArrowUp, Box, Check, Layers, Loader2, Plus, Puzzle, Settings, X } from 'lucide-react'
import { ConfirmDialog, useEscape } from '@amadeus/components/Dialogs'
import { DialogOverlay } from '@amadeus/components/DialogOverlay'
import { addonsEnabled } from '@amadeus/plugins/addons/flag'
import { pluginDisplayName } from '@amadeus/plugins/display'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { registerMessages, useI18n } from '../i18n'
import { ipcErrorText } from '../ipcError'
import type { MarketCard } from '../types'
import { addonOfCard, contentFactsOf, forgetMarketAddonsSupport, listAllMarketAddons, type MarketAddon } from '../services/marketAddons'
import {
  AccountMovedError, collectionRecords, createCollection, DataChoiceNotSavedError, deleteCollection, editCollectionText, forgetCollection, getCollection, liveRunEnv, listCollections, listSubscribedCollections,
  myCollections, newEntries, planCollection, readPlanBases, rememberCollection, replaceCollectionItems, reportCollection, REPORT_DETAIL_MAX, REPORT_REASONS,
  retryLater, runCollectionPlan, seenAfterEach, seenAfterOneClick, seenAll, setCollectionSeen, SkipUnknownError, SUBSCRIBED_GONE, unsubscribeCollection,
  type CollectionDetail, type CollectionEntry, type CollectionPlan, type CollectionRecord, type CollectionSummary, type MyCollection, type PlanBaseRead, type PlanEntry, type RunResult, type SubscribedCollection,
} from '../services/marketCollections'
import { pendingDataChoices, GrantConflict, prepareMarketCaps, collectionSubsKnown, collectionSubsNow, currentAccount, dataChoicesNow, isContentAddon, localBase, markInstalledHere, myItemIds, myItemIdsKnown, pluginBySlug, sendNewDataChoice, SubscriptionError } from '../services/marketSubscriptions'
import { ADDONS_SETTING, AddonDataRows, AddonRow, AddonSubscribe, canSubscribeHere, initialDataChoices, sizeText, useAccount, usePluginsLoaded, type AddonStore } from './MarketAddons'
import { addonDataChoicesOf, loadAddonDataChoices, confirmAddonDataChoices, priorReceipts, protectRefusals, needsGrantReview, useAddonDataChoices } from '@amadeus/plugins/addons/dataAccess'
import { SEALED_BASES } from '../../../shared/addonDataAccess'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { CollectionContentNote, contentFailText, useContentState } from './MarketContent'
import { canPlaceContent, contentHere, placeContentFiles, revealInTree } from '../services/marketContent'
import { marketPlatform, useMarketVersion } from './MarketRequirements'
import { panelToast } from './PanelNotice'
import './MarketCollections.css'

registerMessages({
  'market.coll.intro': { zh: '别人把这个插件的拓展整理成一组，可以一键全部订阅。', en: 'Add-ons for this plugin that someone put together; subscribe to all of them at once.' },
  'market.coll.new': { zh: '新建合集', en: 'New collection' },
  'market.coll.empty': { zh: '这个插件还没有合集。', en: 'There are no collections for this plugin yet.' },
  'market.coll.loadFail': { zh: '没读到合集。', en: 'Could not load the collections.' },
  'market.coll.items': { zh: '{n} 个拓展', en: '{n} add-ons' },
  'market.coll.itemsOne': { zh: '1 个拓展', en: '1 add-on' },
  'market.coll.availableOf': { zh: '{n} 个能用', en: '{n} available' },
  'market.coll.subscribers': { zh: '{n} 人订阅', en: '{n} subscribed' },
  'market.coll.by': { zh: '{owner} 整理', en: 'By {owner}' },
  'market.coll.mine': { zh: '我的合集', en: 'My collections' },
  'market.coll.back': { zh: '合集', en: 'Collections' },
  'market.coll.open': { zh: '查看', en: 'View' },
  'market.coll.gone': { zh: '这个合集已经不在了。', en: 'This collection is no longer there.' },
  'market.coll.noEntries': { zh: '这个合集里还没有拓展。', en: 'This collection has no add-ons yet.' },
  'market.coll.st.pending': { zh: '审核中', en: 'In review' },
  'market.coll.st.rejected': { zh: '没过审', en: 'Not approved' },
  'market.coll.st.approved': { zh: '已公开', en: 'Public' },
  'market.coll.st.textPending': { zh: '改动在审核', en: 'Changes in review' },
  'market.coll.st.textRejected': { zh: '改动没过审', en: 'Changes not approved' },
  'market.coll.note.pending': { zh: '在审核中：过审前只有你看得到，你自己照样能一键订阅。', en: 'In review: until it is approved only you can see it, and you can still subscribe to all of it.' },
  'market.coll.note.rejected': { zh: '没过审：{note}　改了以后会重新进审核。', en: 'Not approved: {note} It goes back to review once you change it.' },
  'market.coll.note.textPending': { zh: '改过的名称或说明在审核中，别人看到的还是上一版。增删和排序已经生效。', en: 'Your new name or description is in review; others still see the previous one. Added, removed and reordered add-ons already show.' },
  'market.coll.note.textRejected': { zh: '改过的名称或说明没过审：{note}　别人看到的还是上一版。', en: 'Your new name or description was not approved: {note} Others still see the previous one.' },
  'market.coll.note.hidden': { zh: '它没有列在插件名下：{why}', en: 'It is not listed under the plugin: {why}' },
  'market.coll.why.parent_closed': { zh: '插件的作者关掉了拓展。', en: 'the plugin\'s author closed add-ons.' },
  'market.coll.why.hidden': { zh: '插件的作者把它从页面上隐藏了。', en: 'the plugin\'s author hid it from the page.' },
  'market.coll.why.parent_gone': { zh: '插件已经不在商店里了。', en: 'the plugin is no longer in the Store.' },
  'market.coll.why.parent_unavailable': { zh: '插件现在不在商店里。', en: 'the plugin is not in the Store now.' },
  'market.coll.why.other': { zh: '现在不公开。', en: 'it is not public now.' },
  'market.coll.edit': { zh: '编辑', en: 'Edit' },
  'market.coll.delete': { zh: '删除', en: 'Delete' },
  'market.coll.deleteTitle': { zh: '删除合集「{name}」？', en: 'Delete the collection "{name}"?' },
  'market.coll.deleteMsg': { zh: '只删除这个合集，里面的拓展和已有的订阅不受影响。删除后不能恢复。', en: 'Only the collection is deleted; its add-ons and existing subscriptions stay. This cannot be undone.' },
  'market.coll.deleted': { zh: '已删除合集「{name}」。', en: 'Deleted the collection "{name}".' },
  'market.coll.subscribeAll': { zh: '一键订阅', en: 'Subscribe to all' },
  'market.coll.unavail.deleted': { zh: '已删除', en: 'Deleted' },
  'market.coll.unavail.unlisted': { zh: '已下架', en: 'Taken down' },
  'market.coll.unavail.not_on_parent': { zh: '不再叠在这个插件上', en: 'No longer on this plugin' },
  'market.coll.unavail.not_addon': { zh: '不再是拓展', en: 'No longer an add-on' },
  'market.coll.unavail.parent_closed': { zh: '原插件关掉了拓展', en: 'The plugin closed add-ons' },
  'market.coll.unavail.parent_unavailable': { zh: '原插件不在商店里', en: 'The plugin is not in the Store' },
  'market.coll.unavail.other': { zh: '现在用不了', en: 'Not available now' },
  // the one confirm card
  'market.coll.sub.title': { zh: '一键订阅「{name}」', en: 'Subscribe to all of "{name}"' },
  'market.coll.sub.titleNew': { zh: '「{name}」新增的拓展', en: 'New in "{name}"' },
  'market.coll.sub.intro': { zh: '下面能用的拓展都会订阅并装上，合集也记到你的账号上。合集以后新增的拓展只在「我订阅的」里提示，不会自动装。', en: 'The add-ons below that can be used here are subscribed to and installed, and the collection is recorded on your account. Add-ons added to it later are only pointed out in Subscribed add-ons, never installed on their own.' },
  'market.coll.sub.introNew': { zh: '这个合集在你订阅之后新增了这些拓展。', en: 'These add-ons were added to the collection after you subscribed to it.' },
  'market.coll.sub.baseFirst': { zh: '先装「{name}」', en: 'Install "{name}" first' },
  'market.coll.sub.baseFirstHint': { zh: '下面有拓展叠在它上面，这台还没装', en: 'Add-ons below sit on it; it is not installed here' },
  'market.coll.sub.baseNo': { zh: '「{name}」装不了', en: '"{name}" cannot be installed' },
  'market.coll.sub.baseNoStoreOld': { zh: '商店里是 {version}，要 {need} 及以上', en: 'The Store has {version}; {need} or later is needed' },
  'market.coll.sub.baseNoFit': { zh: '它不适合这台的 Forsion 版本或系统', en: 'It does not fit this Forsion version or system' },
  'market.coll.sub.checking': { zh: '正在核对', en: 'Checking' },
  'market.coll.sub.install': { zh: '订阅并装上', en: 'Subscribe and install' },
  'market.coll.sub.here': { zh: '已在这台', en: 'Already here' },
  'market.coll.sub.skip.unavailable': { zh: '跳过：{why}', en: 'Skipped: {why}' },
  'market.coll.sub.skip.content': { zh: '跳过：内容拓展', en: 'Skipped: a content add-on' },
  'market.coll.sub.skip.noVault': { zh: '跳过：没有打开本机的智库', en: 'Skipped: no local vault is open' },
  'market.coll.sub.skip.contentUnknown': { zh: '跳过：说不清这个智库里有没有它', en: 'Skipped: unclear whether it is in this vault' },
  'market.coll.sub.place': { zh: '订阅并放 {files}', en: 'Subscribe and place {files}' },
  'market.coll.sub.inVault': { zh: '已在这个智库', en: 'Already in this vault' },
  'market.coll.out.placed': { zh: '已订阅，放进了智库', en: 'Subscribed and placed in the vault' },
  'market.coll.out.inVault': { zh: '已订阅，本来就在这个智库', en: 'Subscribed; it was already in this vault' },
  'market.coll.out.notPlaced': { zh: '已订阅，没放进智库：{error}', en: 'Subscribed, but not placed: {error}' },
  'market.coll.sub.skip.mine': { zh: '跳过：你自己做的', en: 'Skipped: you made it' },
  'market.coll.sub.skip.version': { zh: '跳过：要更新的 Forsion', en: 'Skipped: needs a newer Forsion' },
  'market.coll.sub.skip.platform': { zh: '跳过：不支持这台的系统', en: 'Skipped: does not support this system' },
  'market.coll.sub.skip.noBase': { zh: '跳过：没说叠在哪个插件上', en: 'Skipped: it does not say which plugin it sits on' },
  'market.coll.sub.skip.baseOld': { zh: '跳过：这台的「{name}」版本太低', en: 'Skipped: "{name}" here is too old' },
  'market.coll.sub.skip.basePlaceholder': { zh: '跳过：「{name}」还装不了', en: 'Skipped: "{name}" cannot be installed yet' },
  'market.coll.sub.skip.baseClosed': { zh: '跳过：「{name}」关掉了拓展', en: 'Skipped: "{name}" closed add-ons' },
  'market.coll.sub.skip.baseUnavailable': { zh: '跳过：「{name}」装不了', en: 'Skipped: "{name}" cannot be installed' },
  'market.coll.sub.skip.baseUnreadable': { zh: '跳过：读不到「{name}」的信息，稍后再试', en: 'Skipped: could not read "{name}" from the Store; try again later' },
  'market.coll.sub.baseNoRead': { zh: '读不到它在商店里的信息，稍后再试', en: 'Its Store details could not be read; try again later' },
  'market.coll.sub.skip.baseStoreOld': { zh: '跳过：商店里的「{name}」是 {version}，它要 {need}', en: 'Skipped: the Store has "{name}" {version}; it needs {need}' },
  'market.coll.sub.absorbed': { zh: '原版 {version} 起自带这个功能，照样订阅。', en: 'The original plugin has this built in from {version}; it is still subscribed to.' },
  'market.coll.sub.absorbedNoVersion': { zh: '原插件的新版本已经自带这个功能，照样订阅。', en: 'A newer version of the original plugin has this built in; it is still subscribed to.' },
  'market.coll.sub.nothing': { zh: '这里没有能在这台订阅的拓展。', en: 'None of these add-ons can be subscribed to on this device.' },
  'market.coll.sub.go': { zh: '订阅 {n} 个', en: 'Subscribe to {n}' },
  'market.coll.sub.goOne': { zh: '订阅 1 个', en: 'Subscribe to 1' },
  'market.coll.sub.foot': { zh: '一个没装上不影响其他的；没装上的在「我订阅的」里能再装。', en: 'One that fails does not undo the others; it can be installed again from Subscribed add-ons.' },
  'market.coll.sub.done': { zh: '完成', en: 'Done' },
  'market.coll.out.installed': { zh: '已订阅，装好了', en: 'Subscribed and installed' },
  'market.coll.out.here': { zh: '已订阅，本来就在这台', en: 'Subscribed; it was already here' },
  'market.coll.out.notInstalled': { zh: '已订阅，这台没装上（原因见提示）', en: 'Subscribed, but not installed here (see the notice)' },
  'market.coll.out.failed': { zh: '没订阅上：{error}', en: 'Not subscribed: {error}' },
  'market.coll.out.baseFailed': { zh: '没订阅：它要的原插件没装上', en: 'Not subscribed: its original plugin did not install' },
  'market.coll.out.limit': { zh: '没订阅：已到订阅上限', en: 'Not subscribed: you are at the subscription limit' },
  'market.coll.out.unavailable': { zh: '没订阅：现在用不了', en: 'Not subscribed: not available now' },
  'market.coll.out.accountMoved': { zh: '已订阅，但登录的账号换了，没装', en: 'Subscribed, but the signed-in account changed, so it was not installed' },
  'market.coll.out.movedBefore': { zh: '没订阅：登录的账号换了', en: 'Not subscribed: the signed-in account changed' },
  'market.coll.out.dataNotSaved': { zh: '已订阅，但这台没能存下「不读取数据」，先没装', en: 'Subscribed, but "don\'t read its data" could not be kept here, so it was not installed' },
  'market.coll.sub.skipUnknown': { zh: '没能向商店确认能不能跳过不订阅的那几个，这次什么都没订阅。稍后再试。', en: 'Could not check with the Store whether the skipped add-ons can be left out, so nothing was subscribed. Try again later.' },
  'market.coll.out.undoFailed': { zh: '这几个跳过的拓展被订阅上了，没能退掉：{names}。可以在「我订阅的」里退订。', en: 'These skipped add-ons got subscribed and could not be taken off again: {names}. Unsubscribe from them in Subscribed add-ons.' },
  'market.coll.sub.mineFail': { zh: '没读到哪些拓展是你自己的，先不订阅。稍后再试。', en: 'Could not check which add-ons are your own, so nothing is subscribed yet. Try again later.' },
  'market.coll.out.summary': { zh: '「{name}」：订阅了 {n} 个，这台装好了 {m} 个。', en: '"{name}": subscribed to {n}, {m} installed on this device.' },
  // the editor
  'market.coll.ed.titleNew': { zh: '新建合集', en: 'New collection' },
  'market.coll.ed.titleEdit': { zh: '编辑合集', en: 'Edit collection' },
  'market.coll.ed.name': { zh: '名称', en: 'Name' },
  'market.coll.ed.summary': { zh: '一句话说明', en: 'One-line summary' },
  'market.coll.ed.description': { zh: '说明', en: 'Description' },
  'market.coll.ed.entries': { zh: '拓展（{n} / {max}）', en: 'Add-ons ({n} / {max})' },
  'market.coll.ed.pick': { zh: '这个插件的拓展', en: 'Add-ons for this plugin' },
  'market.coll.ed.add': { zh: '加入', en: 'Add' },
  'market.coll.ed.remove': { zh: '移出', en: 'Remove' },
  'market.coll.ed.up': { zh: '上移', en: 'Move up' },
  'market.coll.ed.down': { zh: '下移', en: 'Move down' },
  'market.coll.ed.noneYet': { zh: '还没加拓展。', en: 'No add-ons yet.' },
  'market.coll.ed.hintNew': { zh: '保存后进审核，过审前只有你看得到。', en: 'It goes to review when saved; until it is approved only you can see it.' },
  'market.coll.ed.hintEdit': { zh: '改名称和说明要重新审核，审核前别人看到的还是上一版；增删和排序马上生效。', en: 'A new name or description is reviewed again, and others see the previous one until then; added, removed and reordered add-ons show at once.' },
  'market.coll.ed.save': { zh: '保存并提交审核', en: 'Save and submit for review' },
  'market.coll.ed.saveEdit': { zh: '保存', en: 'Save' },
  'market.coll.ed.nameRequired': { zh: '名称必填。', en: 'A name is required.' },
  'market.coll.ed.textSavedItemsNot': { zh: '名称和说明已保存，拓展列表没保存：{error}。列表还在这里，可以再保存一次。', en: 'The name and description were saved; the add-on list was not: {error}. The list is still here; save again to retry.' },
  'market.coll.ed.saved': { zh: '已保存合集「{name}」。', en: 'Saved the collection "{name}".' },
  'market.coll.ed.loadFail': { zh: '没读到这个插件的拓展。', en: 'Could not load the add-ons for this plugin.' },
  // reporting (the plugin's author only)
  'market.coll.report': { zh: '举报', en: 'Report' },
  'market.coll.reportTitle': { zh: '向平台举报合集「{name}」', en: 'Report the collection "{name}" to Forsion' },
  'market.coll.reason': { zh: '原因', en: 'Reason' },
  'market.coll.reason.spam': { zh: '垃圾内容', en: 'Spam' },
  'market.coll.reason.malicious': { zh: '恶意内容', en: 'Malicious' },
  'market.coll.reason.broken': { zh: '用不了', en: 'Does not work' },
  'market.coll.reason.misleading': { zh: '内容误导', en: 'Misleading' },
  'market.coll.reason.infringement': { zh: '侵权', en: 'Infringes rights' },
  'market.coll.reason.other': { zh: '其他', en: 'Other' },
  'market.coll.detail': { zh: '说明', en: 'Details' },
  'market.coll.detailHint': { zh: '选「其他」时必填，最多 2000 字。只有平台看得到，不会通知合集的作者。', en: 'Required for Other, up to 2000 characters. Only Forsion sees it; the collection\'s owner is not notified.' },
  'market.coll.detailRequired': { zh: '选「其他」时请写几句说明。', en: 'Add a few words when you choose Other.' },
  'market.coll.reportSend': { zh: '提交举报', en: 'Send report' },
  'market.coll.reported': { zh: '举报已提交，平台会处理。', en: 'Report sent. Forsion will look into it.' },
  'market.coll.reportDup': { zh: '你已经举报过这个合集，平台还在处理。', en: 'You already reported this collection; Forsion is still looking into it.' },
  // Store › Installed
  'market.coll.subscribed': { zh: '我订阅的合集', en: 'Subscribed collections' },
  'market.coll.subscribedHint': { zh: '这台设备上订阅过的合集。', en: 'Collections subscribed to on this device.' },
  'market.coll.newN': { zh: '新增了 {n} 个', en: '{n} new' },
  'market.coll.noNew': { zh: '没有新增', en: 'Nothing new' },
  'market.coll.lookNew': { zh: '看看', en: 'Review' },
  'market.coll.dismissNew': { zh: '不用了', en: 'Not now' },
  'market.coll.forget': { zh: '移出列表', en: 'Remove from list' },
  'market.coll.on': { zh: '在「{name}」上', en: 'On "{name}"' },
  // S9: the account's subscribed collections (every device)
  'market.coll.subscribedHintAccount': { zh: '你的账号订阅的合集，换设备也看得到。', en: 'Collections your account subscribes to, on every device.' },
  'market.coll.unsubscribe': { zh: '退订合集', en: 'Unsubscribe' },
  'market.coll.unsubTitle': { zh: '退订合集「{name}」？', en: 'Unsubscribe from the collection "{name}"?' },
  'market.coll.unsubMsg': { zh: '只退订这个合集：以后不再提示它新增的拓展。里面已经订阅的拓展照常订阅，这台装好的也不会删。', en: 'Only the collection is unsubscribed: you are no longer told about add-ons added to it. The add-ons in it you subscribed to stay subscribed, and the ones installed here stay installed.' },
  'market.coll.unsubDone': { zh: '已退订合集「{name}」，里面的拓展照常订阅。', en: 'Unsubscribed from "{name}"; its add-ons stay subscribed.' },
  'market.coll.subGone.deleted': { zh: '这个合集已经删除了。', en: 'This collection was deleted.' },
  'market.coll.subGone.parent_gone': { zh: '它所在的插件已经不在商店里了。', en: 'Its plugin is no longer in the Store.' },
  'market.coll.subGone.parent_unavailable': { zh: '它所在的插件现在不在商店里，或不再能挂拓展。', en: 'Its plugin is not in the Store now, or can no longer have add-ons.' },
  'market.coll.subGone.parent_closed': { zh: '插件的作者关掉了拓展。', en: 'The plugin\'s author closed add-ons.' },
  'market.coll.subGone.unlisted': { zh: '这个合集已下架。', en: 'This collection was taken down.' },
  'market.coll.subGone.rejected': { zh: '这个合集没过审。', en: 'This collection was not approved.' },
  'market.coll.subGone.other': { zh: '这个合集现在用不了。', en: 'This collection is not available now.' },
  'market.coll.out.notInCollection': { zh: '跳过：已不在这个合集里', en: 'Skipped: no longer in this collection' },
  'market.coll.seenFail': { zh: '没能把没订上的拓展留作「新增」：{error}。可以回到合集里逐个订阅。', en: 'Could not keep the add-ons that were not subscribed as new: {error}. You can subscribe to them one by one from the collection.' },
})

/** A subscribed collection that cannot be used now (S9 `reason`), as a sentence. */
const subscribedGoneKey = (reason: string | null): string =>
  `market.coll.subGone.${(SUBSCRIBED_GONE as readonly string[]).includes(reason ?? '') ? reason : 'other'}`

/** A server reason for an entry that cannot be used now, as a short label. */
const UNAVAILABLE = ['deleted', 'unlisted', 'not_on_parent', 'not_addon', 'parent_closed', 'parent_unavailable']
const unavailableText = (t: (k: string, v?: Record<string, string | number>) => string, reason: string | null): string =>
  t(UNAVAILABLE.includes(reason ?? '') ? `market.coll.unavail.${reason}` : 'market.coll.unavail.other')
/** An entry as an add-on row: its card when there is one; a deleted one gets a placeholder name. S9 sends what the row
 *  touches / what has it built in beside the card: read exactly as an Add-ons tab row (same parser, same row). */
function entryAddon(e: CollectionEntry, parentId: string, goneName: string): MarketAddon {
  const card = e.item && e.facts ? { ...e.item, absorbedBy: e.facts.absorbedBy ?? [], touches: e.facts.touches } : e.item
  return addonOfCard(card, parentId) ?? { id: e.addonId, name: goneName, summary: '', author: '', latestVersion: null, kind: '', subscribers: 0, pinned: false, recommended: false, byAuthor: false, absorbed: null, touches: null, content: null, card: { id: e.addonId } as MarketCard }
}
const canEditHere = (): boolean => !window.tangu?.mobile && !!window.tangu?.cloudFetch
const statusOf = (r: { status: string; textReview: { pending?: boolean; rejected?: boolean } | null }): string =>
  r.status !== 'approved' ? r.status : r.textReview?.pending ? 'textPending' : r.textReview?.rejected ? 'textRejected' : 'approved'
const errText = (e: unknown): string => (e instanceof SubscriptionError ? e.message : ipcErrorText(e))

/** Dialogs open from the Store's own window: portal them with the app's scope (as the subscribe card does). */
function Portal({ children, mark }: { children: ReactNode; mark?: Record<string, string> }) {
  return createPortal(<div className="am-app tangu-lovable" style={{ display: 'contents' }} {...mark}>{children}</div>, document.body)
}

export function MarketCollections({ parent, onOpen, store, switcher }: { parent: { id: string; name?: string }; onOpen?: (card: MarketCard) => void; store?: AddonStore; switcher: ReactNode }) {
  const { t } = useI18n()
  const mobile = !!window.tangu?.mobile
  const account = useAccount(true)
  const [list, setList] = useState<{ closed: boolean; items: CollectionSummary[] } | null>(null)
  const [mine, setMine] = useState<MyCollection[]>([])
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState<CollectionDetail | 'new' | null>(null)
  const reload = () => setTick((n) => n + 1)
  // another account signed in: a collection (maybe its owner's draft) or an editor opened for the last one closes
  const lastAccount = useRef(account)
  useEffect(() => {
    if (lastAccount.current !== undefined && lastAccount.current !== account) { setOpen(null); setEditing(null) }
    lastAccount.current = account
  }, [account])
  useEffect(() => {
    let alive = true
    setFailed(false)
    listCollections(parent.id).then((l) => { if (alive) setList(l) }).catch((e) => {
      const status = (e as { status?: number } | null)?.status
      if (status === 401 || status === 404) forgetMarketAddonsSupport()
      if (alive) setFailed(true)
    })
    return () => { alive = false }
  }, [parent.id, tick])
  useEffect(() => {
    if (!account || !canEditHere()) { setMine([]); return }
    let alive = true
    myCollections().then((m) => { if (alive) setMine(m.items.filter((c) => c.parent?.id === parent.id)) }).catch(() => { if (alive) setMine([]) })
    return () => { alive = false }
  }, [account, parent.id, tick])

  if (open) return <CollectionView id={open} parentId={parent.id} onBack={() => { setOpen(null); reload() }} onOpen={onOpen} store={store} account={account} onEdit={(d) => setEditing(d)} editing={editing} onEdited={(d) => { setEditing(null); reload(); if (!d) setOpen(null) }} />
  const mineIds = new Set(mine.map((c) => c.id))
  const shown = (list?.items ?? []).filter((c) => !mineIds.has(c.id))
  const card = (c: CollectionSummary, own?: MyCollection) => {
    const st = own ? statusOf(own) : null
    return <article key={c.id} className="mk-addon-row mk-coll-row" data-collection={c.id} data-collection-status={st ?? undefined}>
      <span className="mk-addon-glyph" aria-hidden="true"><Layers size={16} /></span>
      <div className="mk-addon-body">
        <div className="mk-addon-head">
          <button type="button" className="mk-addon-name" onClick={() => setOpen(c.id)}>{c.name}</button>
          {st && <span className="pvb-tag" data-tone={st === 'approved' ? undefined : st === 'rejected' || st === 'textRejected' ? 'warn' : 'accent'}>{t(`market.coll.st.${st}`)}</span>}
        </div>
        {!!c.summary && <p className="mk-addon-summary">{c.summary}</p>}
        <div className="mk-addon-meta">
          {!!c.owner && <span>{t('market.coll.by', { owner: c.owner })}</span>}
          <span data-collection-items={c.items}>{c.items === 1 ? t('market.coll.itemsOne') : t('market.coll.items', { n: c.items })}</span>
          {c.available < c.items && <span>{t('market.coll.availableOf', { n: c.available })}</span>}
          <span>{t('market.coll.subscribers', { n: c.subscribers })}</span>
        </div>
      </div>
      <div className="mk-addon-act"><button type="button" className="btn sm ghost" data-collection-open={c.id} onClick={() => setOpen(c.id)}>{t('market.coll.open')}</button></div>
    </article>
  }
  const canNew = !!account && canEditHere() && !!store && !list?.closed
  return <section className="mk-addons mk-colls" data-market-collections={parent.id} aria-busy={!list && !failed ? true : undefined}>
    {mobile && <p className="mk-addons-note" data-addons-desktop-only>{t('market.addons.desktopOnly')}</p>}
    <div className="mk-addons-bar">
      <div className="mk-addons-lead">{switcher}<p className="mk-muted">{t('market.coll.intro')}</p></div>
      {canNew && <div className="mk-addons-tools"><button type="button" className="btn sm" data-collection-new onClick={() => setEditing('new')}><Plus size={13} />{t('market.coll.new')}</button></div>}
    </div>
    {list?.closed && <p className="mk-addons-note" data-addons-closed>{t('market.addons.closed')}</p>}
    {failed && <p role="alert" className="mk-addons-fail">{t('market.coll.loadFail')} <button type="button" className="btn sm" onClick={reload}>{t('market.retry')}</button></p>}
    {!list && !failed && <p role="status" className="mk-muted">{t('market.loading')}</p>}
    {list && !list.closed && !shown.length && !mine.length && <p className="mk-muted" data-collections-empty>{t('market.coll.empty')}</p>}
    {shown.length > 0 && <div className="mk-addon-list">{shown.map((c) => card(c))}</div>}
    {mine.length > 0 && <div className="mk-coll-mine" data-collections-mine={mine.length}>
      <h4>{t('market.coll.mine')}</h4>
      <div className="mk-addon-list">{mine.map((c) => card(c, c))}</div>
    </div>}
    {editing === 'new' && store && account && <CollectionEditor account={account} parentId={parent.id} onClose={() => setEditing(null)} onSaved={(d) => { setEditing(null); reload(); setOpen(d.id) }} />}
  </section>
}

function CollectionView({ id, parentId, onBack, onOpen, store, account, onEdit, editing, onEdited }: {
  id: string; parentId: string; onBack: () => void; onOpen?: (card: MarketCard) => void; store?: AddonStore; account: string | null | undefined
  onEdit: (d: CollectionDetail) => void; editing: CollectionDetail | 'new' | null; onEdited: (d: CollectionDetail | null) => void
}) {
  const { t } = useI18n()
  const unavailable = (reason: string | null) => unavailableText(t, reason)
  const mobile = !!window.tangu?.mobile
  const [d, setD] = useState<CollectionDetail | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [asking, setAsking] = useState<'subscribe' | 'delete' | 'report' | null>(null)
  const [parentMine, setParentMine] = useState(false)
  useEffect(() => {
    let alive = true
    setFailed(null)
    getCollection(id).then((x) => { if (alive) setD(x) }).catch((e) => { if (alive) setFailed((e as { status?: number })?.status === 404 ? t('market.coll.gone') : t('market.coll.loadFail')) })
    return () => { alive = false }
  }, [id, tick, t])
  // The plugin's author may report a public collection on their page (the server checks it too)
  useEffect(() => {
    if (!account || mobile || !d || d.mine) { setParentMine(false); return }
    let alive = true
    void myItemIds(account).then((ids) => { if (alive) setParentMine(ids.has(parentId)) })
    return () => { alive = false }
  }, [account, mobile, d, parentId])
  const back = <button type="button" className="settings-back mk-coll-back" data-collection-back onClick={onBack}><ArrowLeft size={14} />{t('market.coll.back')}</button>
  if (failed) return <section className="mk-addons mk-coll-view" data-collection-view={id}>{back}<p role="alert" className="mk-addons-fail">{failed}</p></section>
  if (!d) return <section className="mk-addons mk-coll-view" data-collection-view={id} aria-busy>{back}<p role="status" className="mk-muted">{t('market.loading')}</p></section>
  const own = d.mine
  const st = own ? statusOf(own) : null
  const canSubscribe = !!store && !!account && canSubscribeHere()
  const goneName = t('market.subs.goneName')
  const ownNote = !own ? null
    : own.status === 'pending' ? t('market.coll.note.pending')
      : own.status === 'rejected' ? t('market.coll.note.rejected', { note: own.reviewNote || '' })
        : own.textReview?.pending ? t('market.coll.note.textPending')
          : own.textReview?.rejected ? t('market.coll.note.textRejected', { note: own.textReview.note || '' })
            : own.hiddenBecause ? t('market.coll.note.hidden', { why: t(['parent_closed', 'hidden', 'parent_gone', 'parent_unavailable'].includes(own.hiddenBecause) ? `market.coll.why.${own.hiddenBecause}` : 'market.coll.why.other') }) : null
  return <section className="mk-addons mk-coll-view" data-collection-view={id} data-collection-status={st ?? undefined}>
    {back}
    <header className="mk-coll-head">
      <div className="mk-coll-title"><Layers size={18} aria-hidden="true" /><h3>{d.name}</h3>{st && <span className="pvb-tag" data-collection-state={st}>{t(`market.coll.st.${st}`)}</span>}</div>
      {!!d.summary && <p className="mk-coll-summary">{d.summary}</p>}
      <div className="mk-addon-meta">
        {!!d.owner && <span>{t('market.coll.by', { owner: d.owner })}</span>}
        <span>{d.items.length === 1 ? t('market.coll.itemsOne') : t('market.coll.items', { n: d.items.length })}</span>
        <span>{t('market.coll.subscribers', { n: d.subscribers })}</span>
      </div>
      {!!d.description && <p className="mk-coll-desc">{d.description}</p>}
      {ownNote && <p className="mk-addons-note" data-collection-own-note={st ?? ''}>{ownNote}</p>}
      <div className="mk-coll-actions">
        {canSubscribe && d.items.length > 0 && <button type="button" className="btn sm" data-collection-subscribe={d.id} onClick={() => setAsking('subscribe')}>{t('market.coll.subscribeAll')}</button>}
        {own && canEditHere() && <button type="button" className="btn sm" data-collection-edit={d.id} onClick={() => onEdit(d)}>{t('market.coll.edit')}</button>}
        {own && canEditHere() && <button type="button" className="btn sm ghost" data-collection-delete={d.id} onClick={() => setAsking('delete')}>{t('market.coll.delete')}</button>}
        {parentMine && !own && asking !== 'report' && <button type="button" className="mk-coll-report-link" data-collection-report={d.id} onClick={() => setAsking('report')}>{t('market.coll.report')}</button>}
      </div>
      {asking === 'report' && account && <CollectionReport account={account} parentId={parentId} c={d} onClose={() => setAsking(null)} />}
    </header>
    {!d.items.length && <p className="mk-muted">{t('market.coll.noEntries')}</p>}
    {d.items.length > 0 && <div className="mk-addon-list" data-collection-entries={d.items.length}>{d.items.map((e) => {
      const x = entryAddon(e, parentId, goneName)
      const usable = e.available && !!e.item
      return <AddonRow key={e.addonId} x={x} onOpen={onOpen} note={e.note} dim={usable ? null : unavailable(e.reason)}
        act={usable && store && !mobile && e.item ? <AddonSubscribe card={e.item} store={store} shared account={account} /> : undefined} />
    })}</div>}
    {asking === 'subscribe' && store && account && <CollectionSubscribeDialog c={d} parentId={parentId} entries={d.items} mode="all" store={store} account={account} onClose={() => setAsking(null)} onDone={() => setTick((n) => n + 1)} />}
    {asking === 'delete' && <Portal><ConfirmDialog title={t('market.coll.deleteTitle', { name: d.name })} message={t('market.coll.deleteMsg')} confirmLabel={t('market.coll.delete')}
      onConfirm={() => { setAsking(null); if (account) void deleteCollection(d.id, account).then(() => { panelToast(t('market.coll.deleted', { name: d.name })); onEdited(null) }, (e) => panelToast(errText(e), true)) }} onClose={() => setAsking(null)} /></Portal>}
    {editing && editing !== 'new' && editing.id === d.id && account && <CollectionEditor account={account} parentId={parentId} current={editing} onClose={() => onEdited(d)} onSaved={(x) => { setD(x); onEdited(x) }} onPartial={(x) => setD(x)} />}
  </section>
}

/** The plugin's author reports a collection on their page (as reporting an add-on on the submissions page). */
function CollectionReport({ account, parentId, c, onClose }: { account: string; parentId: string; c: CollectionDetail; onClose: () => void }) {
  const { t } = useI18n()
  const id = useId()
  const [reason, setReason] = useState<typeof REPORT_REASONS[number]>('spam')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const send = async (): Promise<void> => {
    if (reason === 'other' && !detail.trim()) { setError(t('market.coll.detailRequired')); return }
    setBusy(true); setError('')
    try { const r = await reportCollection(parentId, c.id, reason, detail, account); setDone(t(r?.duplicate ? 'market.coll.reportDup' : 'market.coll.reported')) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  if (done) return <div className="mk-coll-report" data-collection-report-done><p role="status">{done}</p><button type="button" className="btn sm" onClick={onClose}>{t('market.coll.sub.done')}</button></div>
  return <form className="mk-coll-report" data-collection-report-form={c.id} onSubmit={(e) => { e.preventDefault(); void send() }}>
    <strong>{t('market.coll.reportTitle', { name: c.name })}</strong>
    <fieldset disabled={busy}>
      <label htmlFor={`${id}-reason`}><span>{t('market.coll.reason')}</span>
        <select id={`${id}-reason`} value={reason} onChange={(e) => { setReason(e.target.value as typeof REPORT_REASONS[number]); setError('') }}>
          {REPORT_REASONS.map((k) => <option key={k} value={k}>{t(`market.coll.reason.${k}`)}</option>)}
        </select></label>
      <label htmlFor={`${id}-detail`}><span>{t('market.coll.detail')}</span>
        <textarea id={`${id}-detail`} rows={3} maxLength={REPORT_DETAIL_MAX} value={detail} aria-required={reason === 'other' || undefined} onChange={(e) => { setDetail(e.target.value); setError('') }} /></label>
      <p className="mk-muted">{t('market.coll.detailHint')}</p>
    </fieldset>
    {!!error && <p role="alert" className="mk-addons-fail">{error}</p>}
    <div className="mk-coll-actions"><button type="submit" className="btn sm" disabled={busy}>{busy && <Loader2 size={13} className="mk-spin" />}{t('market.coll.reportSend')}</button><button type="button" className="btn sm ghost" disabled={busy} onClick={onClose}>{t('amdlg.cancel')}</button></div>
  </form>
}

/**
 * One confirm card for a collection (mode all = the one click; each = entries added after subscribing): what each
 * entry does on this device, the originals installed first, then one button. After it ran, the same card says how each
 * entry went.
 */
function CollectionSubscribeDialog({ c, parentId, entries: original, mode, sub, store, account, onClose, onDone }: {
  c: { id: string; name: string; parent?: { id: string } | null; items?: CollectionEntry[] }; parentId: string; entries: CollectionEntry[]; mode: 'all' | 'each'
  /** each, from the account's list (S9): what it had seen, so the new seen list can be sent whole */
  sub?: SubscribedCollection
  store: AddonStore; account: string; onClose: () => void; onDone: () => void
}) {
  const { t, locale } = useI18n()
  const titleId = useId()
  const appVersion = useMarketVersion()
  const loaded = usePluginsLoaded()
  const plugins = usePluginStore((s) => s.plugins)
  const [mine, setMine] = useState<Set<string> | null>(null)
  const [mineFailed, setMineFailed] = useState(false)
  const [absorbed, setAbsorbed] = useState<Map<string, string | null>>(new Map())
  const [reads, setReads] = useState<Map<string, PlanBaseRead> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<{ list: RunResult[]; undoFailed: string[] } | null>(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  useEscape(() => { if (!busy) onClose() })
  // which entries are the user's own: not known is not "none" (their own would be subscribed and installed)
  useEffect(() => { void myItemIdsKnown(account).then((ids) => { if (!alive.current) return; if (ids) setMine(ids); else setMineFailed(true) }) }, [account])
  const [listed, setListed] = useState<{ cards: Map<string, MarketCard>; legacy?: () => Promise<'legacy'> } | null>(null)
  // The confirmation and its guard must refer to the same release, even when a collection
  // detail was opened before the author updated one of its entries.
  const entries = useMemo(() => !listed ? original : original.map((e) => {
    const fresh = listed.cards.get(e.addonId)
    return fresh && e.available ? { ...e, item: fresh } : e
  }), [original, listed])
  // "Built in" comes with the plugin's add-on list (a collection's entries do not carry it)
  useEffect(() => {
    let active = true
    setListed(null)
    void Promise.all([prepareMarketCaps(account), listAllMarketAddons(parentId, 'default').catch(() => null)]).then(([caps, p]) => {
      if (!active) return
      const items = p?.items ?? []
      setAbsorbed(new Map(items.filter((x) => x.absorbed).map((x) => [x.id, x.absorbed!.version])))
      setListed({ cards: new Map(caps?.patch ? items.map((x) => [x.id, x.card]) : []), legacy: caps?.legacy })
    })
    return () => { active = false }
  }, [parentId, account])
  const baseName = useCallback((p: { packageId: string; name: string | null }) => { const l = localBase(p.packageId, plugins); return l ? pluginDisplayName(l, locale) : p.name || p.packageId }, [plugins, locale])
  // content add-ons (C7): how each stands in the vault open now; their files go into that vault
  const contentIds = useMemo(() => entries.filter((e) => isContentAddon(e.item)).map((e) => e.addonId), [entries])
  const placeable = canPlaceContent()
  const cstate = useContentState(contentIds, placeable)
  const ctx = useMemo(() => ({
    mine: mine ?? new Set<string>(), plugins, appVersion, platform: marketPlatform(), baseName,
    installed: (slug: string) => !!store.installed(slug) || !!pluginBySlug(slug, plugins),
    ...(placeable ? { content: (id: string) => (cstate === undefined ? 'asking' as const : contentHere(cstate, id)) } : {}),
  }), [mine, plugins, appVersion, baseName, store, placeable, cstate])
  const draft: CollectionPlan = useMemo(() => planCollection(entries, ctx), [entries, ctx])
  // Read each missing original from the Store once the plan is known, so the card says which can be installed
  const baseKey = draft.bases.map((b) => `${b.p.packageId}@${b.p.minVersion ?? ''}`).join(',')
  useEffect(() => {
    if (!loaded || mine === null || !appVersion) return
    if (!draft.bases.length) { setReads(new Map()); return }
    let on = true
    setReads(null)
    void readPlanBases(draft, appVersion).then((r) => { if (on) setReads(r) }, (e) => { if (on) setError(errText(e)) })
    return () => { on = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, mine, appVersion, baseKey])
  const plan = useMemo(() => (reads ? planCollection(entries, { ...ctx, baseReads: reads }) : draft), [reads, entries, ctx, draft])
  const ready = listed !== null && loaded && mine !== null && reads !== null && !!appVersion && (!placeable || !contentIds.length || cstate !== undefined)
  const placing = plan.entries.filter((e) => e.action === 'install' && isContentAddon(e.card))
  const placingBytes = placing.reduce((n, e) => n + (contentFactsOf((e.card as { content?: unknown } | null)?.content)?.bytes ?? 0), 0)
  const switchOn = addonsEnabled()
  const takeN = plan.entries.filter((e) => e.action !== 'skip').length
  // C3: one data row per original plugin the code add-ons to subscribe sit on (an adapter's two each count), ticked by default
  const dataParents = useMemo(() => {
    const seen = new Map<string, { id: string; packageId: string; name: string }>()
    for (const e of plan.entries) {
      if (e.action === 'skip' || isContentAddon(e.card) || !MARKET_ITEM_ID.test(e.card?.installSlug ?? '')) continue
      for (const p of e.card?.addon?.parents ?? []) if (!seen.has(p.packageId)) seen.set(p.packageId, { id: p.id, packageId: p.packageId, name: baseName(p) })
    }
    return [...seen.values()]
  }, [plan, baseName])
  useAddonDataChoices()
  const [readData, setReadData] = useState<Record<string, boolean>>({})
  const undecided = new Set(dataParents.filter((p) => !Object.hasOwn(readData, p.packageId) && plan.entries.some(({ card }) =>
    card?.installSlug && needsGrantReview(card.installSlug, p.packageId))).map((p) => p.packageId))
  const dataValue = { ...initialDataChoices(dataParents, undefined), ...Object.fromEntries([...undecided].map((k) => [k, false])), ...readData }
  const goneName = t('market.subs.goneName')
  const nameOf = (e: { addonId: string; card: { name?: string } | null }) => e.card?.name || goneName

  const go = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      const before = new Map(pendingDataChoices(account).map((p) => [p.itemId, p]))
      const placedFolders: string[] = []
      const env = liveRunEnv({
        collectionId: c.id, mode, account, currentAccount,
        // S9: the skip list goes only to a server that said so for this account and says so again now (an older server:
        // no extra request, as before). Either read failing = not known: nothing is subscribed, the card stays (try again)
        ...(mode === 'all' ? { takesSkip: async () => ((await collectionSubsKnown(account)) === false ? false : collectionSubsNow()) } : {}),
        installBase: (card) => store.install(card), plugins: () => usePluginStore.getState().plugins,
        install: (card) => store.install(card), installed: (slug) => !!store.installed(slug) || !!pluginBySlug(slug),
        markHere: (id) => markInstalledHere(account, id),
        // C3: the card's data choice, per original, for each code add-on this run subscribed: here first, then on the account
        ...(switchOn ? { saveDataAccess: async (card) => {
          const slug = card.installSlug
          const parents = card.addon?.parents ?? []
          if (!slug || !MARKET_ITEM_ID.test(slug) || isContentAddon(card) || !parents.length) return
          // A default cannot override a local refusal. An explicit decision on this card can.
          // this device's choices unknown → only the card's "no"s are kept (a "yes" could widen a "no" it can't see)
          await loadAddonDataChoices()
          const local = addonDataChoicesOf(slug)
          const data = Object.fromEntries(parents.flatMap((p) => {
            if (undecided.has(p.packageId) || (!Object.hasOwn(readData, p.packageId) && needsGrantReview(slug, p.packageId))) return []
            const yes = !SEALED_BASES.has(p.packageId) && dataValue[p.packageId] !== false
            if (yes && local === null) return []
            return [[p.packageId, yes && (Object.hasOwn(readData, p.packageId) || local?.[p.packageId] !== false)]]
          })) as Record<string, boolean>
          if (!Object.keys(data).length) return
          const prior = priorReceipts(slug)
          const explicit = Object.keys(data).filter((pkg) => Object.hasOwn(readData, pkg))
          const receipt = await confirmAddonDataChoices(slug, data, explicit).then((revision) => ({ revision }), () => null)
          const saved = !!receipt
          if (Object.keys(data).some((pkg) => needsGrantReview(slug, pkg) || (saved && data[pkg] && addonDataChoicesOf(slug)?.[pkg] === false))) throw new DataChoiceNotSavedError()
          // not kept: read what this device has now from the main process (this window's copy may be older)
          const here = saved ? { ...data } : await dataChoicesNow(slug)
          // a "no" that did not land where this device still keeps a "yes" (or can't tell): this one is not installed
          const kept = saved || !Object.entries(data).some(([pkg, v]) => v === false && !SEALED_BASES.has(pkg) && (here === null || here[pkg] === true))
          if (!kept) {
            // The account can still be denied on a read-only device. This entry
            // always reports dataNotSaved and stays uninstalled in that case.
            await protectRefusals(slug, data, prior).catch(() => {})
          }
          if (!saved && kept) panelToast(t('market.subs.data.notSaved', { name: card.name }), true)
          // the account gets the card's choice either way (noted first: one that does not land is sent again later)
          const want = Object.fromEntries(parents.filter((p) => Object.hasOwn(data, p.packageId)).map((p) => [p.id, data[p.packageId]]))
          await sendNewDataChoice(account, card.id, want, {
            parents, slug, here, digest: card.digest ?? null, revision: receipt?.revision, prior: saved ? undefined : prior, before: before.get(card.id) ?? null,
          }, listed?.legacy).catch((err) => {
            if (err instanceof GrantConflict || err instanceof SubscriptionError) throw err
            throw new DataChoiceNotSavedError()
          })
          if (!kept) throw new DataChoiceNotSavedError()
        } } satisfies Partial<Parameters<typeof liveRunEnv>[0]> : {}),
        // into the vault this card showed (main checks it is still the open one)
        placeContent: async (card) => {
          if (!cstate?.vault) return { ok: false, error: t('market.content.err.no-vault') }
          const r = await placeContentFiles(card.id, cstate)
          if (r.ok) placedFolders.push(r.folder)
          return r.ok ? { ok: true } : { ok: false, error: contentFailText(r) }
        },
      })
      const out = await runCollectionPlan(plan, env)
      // entries left to try again (not subscribed for a reason that may pass; an original that could not be read) are not
      // counted as seen: they come back as new in Subscribed collections
      const again = new Set(out.results.filter(retryLater).map((r) => r.addonId))
      if (mode === 'all') {
        // every other entry it has now counts as seen: only entries added later are "new" (only when the server recorded it)
        if (out.recorded) rememberCollection(account, { id: c.id, parentId, name: c.name }, [...(c.items ?? entries).map((x) => x.addonId), ...entries.map((x) => x.addonId)].filter((id) => !again.has(id)))
        if (out.answer && (out.skipSent || (await collectionSubsKnown(account)) === true) && await currentAccount() === account) {
          const shown = new Set(entries.map((x) => x.addonId))
          const seen = seenAfterOneClick(out.answer, shown, again)
          // Remove only entries we explicitly skipped because their base read failed,
          // and only if the POST actually recorded that skip. Never infer from a snapshot.
          const skipped = new Set(out.answer.items.filter((x) => x.result === 'skipped').map((x) => x.addonId))
          const remove = out.skipSent ? out.results.filter((r) => r.skip === 'baseUnreadable' && !r.notInCollection && skipped.has(r.addonId)).map((r) => r.addonId) : []
          if (seen || remove.length || !listed?.legacy) {
            await setCollectionSeen(c.id, seen, account, { remove }).catch((e) => panelToast(t('market.coll.seenFail', { error: errText(e) }), true))
          }
        }
      } else {
        const handled = out.results.filter((r) => !again.has(r.addonId)).map((r) => r.addonId)
        rememberCollection(account, { id: c.id, parentId, name: c.name }, handled)
        if (sub && (await currentAccount()) === account) {
          const seen = seenAfterEach(sub, (c.items ?? entries).map((x) => x.addonId), new Set(handled))
          await setCollectionSeen(c.id, seen, account, { add: handled }).catch((e) => panelToast(errText(e), true))
        }
      }
      if (!alive.current) return
      setResults({ list: out.results, undoFailed: out.undoFailed })
      const subscribedN = out.results.filter((r) => ['installed', 'here', 'notInstalled', 'accountMoved', 'dataNotSaved'].includes(r.outcome)).length
      const installedN = out.results.filter((r) => r.outcome === 'installed' || r.outcome === 'here').length
      const first = placedFolders[0]
      panelToast(t('market.coll.out.summary', { name: c.name, n: subscribedN, m: installedN }), subscribedN === 0,
        first ? { action: { label: t('market.content.reveal'), run: () => (store.reveal ?? revealInTree)(first) }, durationMs: 10_000 } : undefined)
      await store.refresh()
      onDone()
    } catch (e) {
      if (alive.current) setError(e instanceof AccountMovedError ? t('market.subs.accountMoved') : e instanceof SkipUnknownError ? t('market.coll.sub.skipUnknown') : errText(e))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const ic = { size: 15, strokeWidth: 1.8 }
  const pill = (text: string, tone?: 'keep' | 'del') => <span className="un-pill" data-tone={tone}>{text}</span>
  const entryPill = (e: PlanEntry) => {
    if (!ready) return <span className="un-pill"><Loader2 size={12} className="mk-spin" aria-hidden="true" /></span>
    const r = results?.list.find((x) => x.addonId === e.addonId)
    const content = isContentAddon(e.card)
    const facts = content ? contentFactsOf((e.card as { content?: unknown } | null)?.content) : null
    if (r && r.outcome !== 'skipped') {
      const said = !content && r.error ? r.error : r.outcome === 'failed' ? t('market.coll.out.failed', { error: r.error || '' })
        : content && r.outcome === 'installed' ? t('market.coll.out.placed') : content && r.outcome === 'here' ? t('market.coll.out.inVault')
        : content && r.outcome === 'notInstalled' && r.error ? t('market.coll.out.notPlaced', { error: r.error }) : t(`market.coll.out.${r.outcome}`)
      return pill(said, r.outcome === 'installed' || r.outcome === 'here' ? 'keep' : 'del')
    }
    if (r?.notInCollection) return pill(t('market.coll.out.notInCollection'))
    if (e.action === 'install') return pill(content ? t('market.coll.sub.place', { files: facts ? t(facts.files === 1 ? 'market.addons.contentFact' : 'market.addons.contentFacts', { n: facts.files, size: sizeText(facts.bytes) }) : '' }) : t('market.coll.sub.install'), 'keep')
    if (e.action === 'here') return pill(t(content ? 'market.coll.sub.inVault' : 'market.coll.sub.here'), 'keep')
    return pill(e.skip === 'unavailable' ? t('market.coll.sub.skip.unavailable', { why: unavailableText(t, e.detail) }) : t(`market.coll.sub.skip.${e.skip}`, { name: e.detail ?? '', version: e.storeOld?.version ?? '', need: e.storeOld?.need ?? '' }))
  }
  return <Portal mark={{ 'data-collection-confirm': c.id }}>
    <DialogOverlay onMouseDown={() => { if (!busy) onClose() }}>
      <div className="dialog un-dlg mk-addon-confirm mk-coll-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-title" id={titleId}>{t(mode === 'all' ? 'market.coll.sub.title' : 'market.coll.sub.titleNew', { name: c.name })}</div>
        <div className="dialog-msg">{t(mode === 'all' ? 'market.coll.sub.intro' : 'market.coll.sub.introNew')}</div>
        <div className="un-list mk-coll-confirm-list">
          {!results && plan.bases.map((b) => {
            const read = reads?.get(b.p.packageId)
            return <div className="un-row" key={b.p.packageId} data-collection-confirm-base={!read ? 'checking' : read.ok ? 'install' : 'no'}><Box {...ic} />
              <div className="un-tx">{read && !read.ok ? t('market.coll.sub.baseNo', { name: b.name }) : t('market.coll.sub.baseFirst', { name: b.name })}
                <small>{read && !read.ok ? (read.problem === 'storeOld' ? t('market.coll.sub.baseNoStoreOld', { version: read.version, need: read.need }) : read.problem === 'unreadable' ? t('market.coll.sub.baseNoRead') : t('market.coll.sub.baseNoFit')) : t('market.coll.sub.baseFirstHint')}</small></div>
              {!read ? <span className="un-pill"><Loader2 size={12} className="mk-spin" aria-hidden="true" /></span> : pill(read.ok ? t('market.subs.base.missing') : t('market.subs.base.placeholder'), read.ok ? undefined : 'del')}</div>
          })}
          {plan.entries.map((e) => {
            const ab = e.action !== 'skip' && absorbed.has(e.addonId) ? absorbed.get(e.addonId) ?? null : undefined
            return <div className="un-row" key={e.addonId} data-collection-confirm-entry={e.addonId} data-collection-confirm-action={e.action === 'skip' ? `skip:${e.skip}` : e.action}
              data-collection-confirm-outcome={results?.list.find((x) => x.addonId === e.addonId)?.outcome}><Puzzle {...ic} />
              <div className="un-tx">{nameOf(e)}<small>{[e.card?.author, e.card?.latestVersion ? `v${e.card.latestVersion}` : ''].filter(Boolean).join(' · ') || ' '}</small>
                {ab !== undefined && <small className="mk-coll-absorbed" data-collection-confirm-absorbed>{ab ? t('market.coll.sub.absorbed', { version: ab }) : t('market.coll.sub.absorbedNoVersion')}</small>}</div>
              {entryPill(e)}</div>
          })}
          {!results && switchOn && <AddonDataRows rows={dataParents} value={dataValue} undecided={undecided} review={undecided} onChange={(next) => setReadData({ ...readData, ...Object.fromEntries(Object.entries(next).filter(([k, v]) => dataValue[k] !== v)) })} disabled={busy || !ready} />}
        </div>
        {!results && ready && placing.length > 0 && <CollectionContentNote vault={cstate?.vault ?? null} bytes={placingBytes} />}
        {!results && !switchOn && <p className="mk-addon-confirm-note is-block" data-addon-confirm-note="switch-off">{t('market.subs.switchOff')}
          <button type="button" className="btn sm ghost" data-addon-open-setting onClick={() => { onClose(); store.openSettings(ADDONS_SETTING) }}><Settings size={13} />{t('market.subs.openSetting')}</button></p>}
        {!results && ready && takeN === 0 && <p className="mk-addon-confirm-note is-block" data-collection-confirm-note="nothing">{t('market.coll.sub.nothing')}</p>}
        {!!results?.undoFailed.length && <p className="mk-addon-confirm-note is-block" data-collection-confirm-note="undo-failed">{t('market.coll.out.undoFailed', { names: results.undoFailed.map((id) => nameOf(plan.entries.find((e) => e.addonId === id) ?? { addonId: id, card: null })).join(locale === 'zh' ? '、' : ', ') })}</p>}
        {!results && mineFailed && <p role="alert" className="mk-addon-confirm-note is-block" data-collection-confirm-note="mine-failed">{t('market.coll.sub.mineFail')}</p>}
        {!!error && <p role="alert" className="mk-addon-confirm-note is-block" data-addon-confirm-note="error">{error}</p>}
        <div className="un-foot">
          <span className="un-note">{t('market.coll.sub.foot')}</span>
          <div className="dialog-actions">
            {results
              ? <button className="dialog-btn" data-primary autoFocus data-collection-confirm-done onClick={onClose}><Check size={13} />{t('market.coll.sub.done')}</button>
              : <>
                <button className="dialog-btn" disabled={busy} onClick={onClose}>{t('amdlg.cancel')}</button>
                <button className="dialog-btn" data-primary autoFocus disabled={!ready || !switchOn || busy || takeN === 0} data-collection-confirm-go={takeN} onClick={() => void go()}>
                  {busy && <Loader2 size={13} className="mk-spin" />}{busy ? t('market.subs.working') : takeN === 1 ? t('market.coll.sub.goOne') : t('market.coll.sub.go', { n: takeN })}</button>
              </>}
          </div>
        </div>
      </div>
    </DialogOverlay>
  </Portal>
}

const NAME_MAX = 100
const SUMMARY_MAX = 200
const DESCRIPTION_MAX = 20000
const ITEMS_MAX = 50

/** Create or edit a collection: its text and its add-ons (this plugin's), in order. */
function CollectionEditor({ account, parentId, current: opened, onClose, onSaved, onPartial }: { account: string; parentId: string; current?: CollectionDetail; onClose: () => void; onSaved: (d: CollectionDetail) => void; onPartial?: (d: CollectionDetail) => void }) {
  const { t } = useI18n()
  const titleId = useId()
  const fid = useId()
  // what the server has now: after a save that kept the text but not the list, the next save compares against this
  const [current, setCurrent] = useState(opened)
  const [name, setName] = useState(current?.name ?? '')
  const [summary, setSummary] = useState(current?.summary ?? '')
  const [description, setDescription] = useState(current?.description ?? '')
  const [picked, setPicked] = useState<string[]>(opened?.items.map((e) => e.addonId) ?? [])
  const [all, setAll] = useState<MarketAddon[] | null>(null)
  const [loadFail, setLoadFail] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEscape(() => { if (!busy) onClose() })
  useEffect(() => {
    let alive = true
    listAllMarketAddons(parentId, 'default').then((p) => { if (alive) setAll(p.items) }).catch(() => { if (alive) setLoadFail(true) })
    return () => { alive = false }
  }, [parentId])
  const known = new Map<string, { name: string; dim: boolean }>()
  for (const e of current?.items ?? []) known.set(e.addonId, { name: e.item?.name || t('market.subs.goneName'), dim: !e.available })
  for (const x of all ?? []) known.set(x.id, { name: x.name, dim: false })
  const move = (i: number, by: number) => setPicked((l) => { const n = [...l]; const j = i + by; if (j < 0 || j >= n.length) return l; [n[i], n[j]] = [n[j], n[i]]; return n })
  const save = async (): Promise<void> => {
    if (!name.trim()) { setError(t('market.coll.ed.nameRequired')); return }
    setBusy(true); setError('')
    try {
      const text = { name: name.trim(), summary: summary.trim(), description: description.trim() }
      if (!current) { const d = await createCollection(parentId, text, picked, account); panelToast(t('market.coll.ed.saved', { name: d.name })); onSaved(d); return }
      let d = current
      let rev = current.mine?.rev ?? 0
      // only what changed: an empty text change is refused, and an unchanged list does not need a request
      const changed: Partial<typeof text> = {}
      if (text.name !== current.name) changed.name = text.name
      if (text.summary !== current.summary) changed.summary = text.summary
      if (text.description !== current.description) changed.description = text.description
      if (Object.keys(changed).length) { d = await editCollectionText(current.id, changed, rev, account); rev = d.mine?.rev ?? rev }
      const before = current.items.map((e) => e.addonId)
      if (before.length !== picked.length || before.some((x, i) => x !== picked[i])) {
        try { d = await replaceCollectionItems(current.id, picked, rev, account) } catch (e) {
          // the text went through: keep the editor (and its list) open on the new revision, say what did not
          if (Object.keys(changed).length) { setCurrent(d); onPartial?.(d); setError(t('market.coll.ed.textSavedItemsNot', { error: errText(e) })); return }
          throw e
        }
      }
      panelToast(t('market.coll.ed.saved', { name: d.name }))
      onSaved(d)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const rest = (all ?? []).filter((x) => !picked.includes(x.id))
  return <Portal mark={{ 'data-collection-editor': current?.id ?? 'new' }}>
    <DialogOverlay onMouseDown={() => { if (!busy) onClose() }}>
      <div className="dialog mk-coll-editor" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-title" id={titleId}>{t(current ? 'market.coll.ed.titleEdit' : 'market.coll.ed.titleNew')}</div>
        <fieldset className="mk-coll-form" disabled={busy}>
          <label htmlFor={`${fid}-n`}><span>{t('market.coll.ed.name')}</span><input id={`${fid}-n`} data-collection-field="name" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value.replace(/[\r\n]/g, ''))} /></label>
          <label htmlFor={`${fid}-s`}><span>{t('market.coll.ed.summary')}</span><input id={`${fid}-s`} data-collection-field="summary" value={summary} maxLength={SUMMARY_MAX} onChange={(e) => setSummary(e.target.value.replace(/[\r\n]/g, ''))} /></label>
          <label htmlFor={`${fid}-d`}><span>{t('market.coll.ed.description')}</span><textarea id={`${fid}-d`} data-collection-field="description" rows={3} value={description} maxLength={DESCRIPTION_MAX} onChange={(e) => setDescription(e.target.value)} /></label>
          <div className="mk-coll-pick">
            <span className="mk-coll-pick-head">{t('market.coll.ed.entries', { n: picked.length, max: ITEMS_MAX })}</span>
            {!picked.length && <p className="mk-muted">{t('market.coll.ed.noneYet')}</p>}
            <ol className="mk-coll-picked" data-collection-picked={picked.length}>{picked.map((id, i) => {
              const k = known.get(id)
              return <li key={id} data-collection-picked-item={id} data-dim={k?.dim ? '' : undefined}><span className="mk-coll-pick-name">{k?.name ?? id}</span>
                <button type="button" className="btn sm ghost icon" aria-label={t('market.coll.ed.up')} title={t('market.coll.ed.up')} disabled={i === 0} data-collection-up={id} onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
                <button type="button" className="btn sm ghost icon" aria-label={t('market.coll.ed.down')} title={t('market.coll.ed.down')} disabled={i === picked.length - 1} data-collection-down={id} onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
                <button type="button" className="btn sm ghost icon" aria-label={t('market.coll.ed.remove')} title={t('market.coll.ed.remove')} data-collection-remove={id} onClick={() => setPicked((l) => l.filter((x) => x !== id))}><X size={13} /></button></li>
            })}</ol>
            <span className="mk-coll-pick-head">{t('market.coll.ed.pick')}</span>
            {loadFail && <p className="mk-addons-fail">{t('market.coll.ed.loadFail')}</p>}
            {!all && !loadFail && <p className="mk-muted">{t('market.loading')}</p>}
            <ul className="mk-coll-candidates">{rest.map((x) => <li key={x.id} data-collection-candidate={x.id}><span className="mk-coll-pick-name">{x.name}</span>
              <button type="button" className="btn sm ghost" disabled={picked.length >= ITEMS_MAX} data-collection-add={x.id} onClick={() => setPicked((l) => [...l, x.id])}><Plus size={13} />{t('market.coll.ed.add')}</button></li>)}</ul>
          </div>
        </fieldset>
        <p className="mk-muted mk-coll-ed-hint">{t(current ? 'market.coll.ed.hintEdit' : 'market.coll.ed.hintNew')}</p>
        {!!error && <p role="alert" className="mk-addon-confirm-note is-block" data-collection-editor-error>{error}</p>}
        <div className="dialog-actions">
          <button className="dialog-btn" disabled={busy} onClick={onClose}>{t('amdlg.cancel')}</button>
          <button className="dialog-btn" data-primary disabled={busy || !name.trim()} data-collection-save onClick={() => void save()}>{busy && <Loader2 size={13} className="mk-spin" />}{t(current ? 'market.coll.ed.saveEdit' : 'market.coll.ed.save')}</button>
        </div>
      </div>
    </DialogOverlay>
  </Portal>
}

/**
 * Store › Installed → "Subscribed collections", each with the entries added since (offered, never installed quietly). An
 * S9 server lists the account's (every device); an older one does not, so this device's record is used. Only asked with
 * "Plugin add-ons" on: off, it stays as before (this device's record, no request).
 */
export function SubscribedCollections({ account, store, onChange }: { account: string; store: AddonStore; onChange?: () => void }) {
  const on = addonsEnabled()
  const [fromServer, setFromServer] = useState<boolean | null>(on ? null : false)
  useEffect(() => {
    if (!on) { setFromServer(false); return }
    let alive = true
    setFromServer(null)
    // not known (the read failed) = the old way: nothing is written on its account that it cannot read back
    void collectionSubsKnown(account).then((yes) => { if (alive) setFromServer(yes === true) })
    return () => { alive = false }
  }, [account, on])
  if (fromServer === null) return null
  return fromServer ? <AccountCollections account={account} store={store} onChange={onChange} /> : <DeviceCollections account={account} store={store} onChange={onChange} />
}

/** An older server: the collections this device subscribed to (its own record), each with the entries added since. */
function DeviceCollections({ account, store, onChange }: { account: string; store: AddonStore; onChange?: () => void }) {
  const { t } = useI18n()
  const [recs, setRecs] = useState<CollectionRecord[]>(() => collectionRecords(account))
  const [details, setDetails] = useState<Record<string, CollectionDetail | 'gone' | 'failed'>>({})
  const [asking, setAsking] = useState<{ rec: CollectionRecord; d: CollectionDetail; entries: CollectionEntry[] } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { setAsking(null) }, [account]) // a card opened for another account
  useEffect(() => { setRecs(collectionRecords(account)) }, [account, tick]) // after a run: the card stays open with its results
  const ids = recs.map((r) => r.id).join(',')
  useEffect(() => {
    let alive = true
    for (const r of recs) {
      void getCollection(r.id).then((d) => { if (alive) setDetails((m) => ({ ...m, [r.id]: d })) },
        (e) => { if (alive) setDetails((m) => ({ ...m, [r.id]: (e as { status?: number })?.status === 404 ? 'gone' : 'failed' })) })
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, tick])
  if (!recs.length) return null
  const reload = () => { setTick((n) => n + 1); onChange?.() }
  return <div className="mk-coll-subs" data-subscribed-collections={recs.length} data-subscribed-collections-from="device">
    <div className="mk-subs-head"><h3>{t('market.coll.subscribed')}</h3><span className="mk-muted">{t('market.coll.subscribedHint')}</span></div>
    <div className="mk-addon-list">{recs.map((r) => {
      const d = details[r.id]
      const fresh = d && typeof d === 'object' ? newEntries(r, d) : []
      return <article key={r.id} className="mk-addon-row mk-coll-row" data-subscribed-collection={r.id} data-collection-new={fresh.length}>
        <span className="mk-addon-glyph" aria-hidden="true"><Layers size={16} /></span>
        <div className="mk-addon-body">
          <div className="mk-addon-head"><strong className="mk-addon-name">{d && typeof d === 'object' ? d.name : r.name}</strong>
            {fresh.length > 0 && <span className="pvb-tag is-accent" data-collection-new-tag>{t('market.coll.newN', { n: fresh.length })}</span>}</div>
          {d && typeof d === 'object' && d.parent && <div className="mk-addon-meta"><span>{t('market.coll.on', { name: d.parent.name })}</span></div>}
          <p className="mk-subs-status" data-tone={d === 'gone' ? 'warn' : 'muted'}>{d === 'gone' ? t('market.coll.gone') : d === 'failed' ? t('market.coll.loadFail') : !d ? t('market.loading') : fresh.length ? t('market.coll.newN', { n: fresh.length }) : t('market.coll.noNew')}</p>
        </div>
        <div className="mk-addon-act">
          {fresh.length > 0 && d && typeof d === 'object' && <button type="button" className="btn sm" data-collection-look-new={r.id} onClick={() => setAsking({ rec: r, d, entries: fresh })}>{t('market.coll.lookNew')}</button>}
          {fresh.length > 0 && d && typeof d === 'object' && <button type="button" className="btn sm ghost" data-collection-dismiss-new={r.id} onClick={() => { rememberCollection(account, { id: r.id, parentId: r.parentId, name: d.name }, fresh.map((e) => e.addonId)); reload() }}>{t('market.coll.dismissNew')}</button>}
          {d === 'gone' && <button type="button" className="btn sm ghost" data-collection-forget={r.id} onClick={() => { forgetCollection(account, r.id); reload() }}>{t('market.coll.forget')}</button>}
        </div>
      </article>
    })}</div>
    {asking && <CollectionSubscribeDialog c={asking.d} parentId={asking.d.parent?.id ?? asking.rec.parentId ?? ''} entries={asking.entries} mode="each" store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />}
  </div>
}

/**
 * An S9 server: the account's subscribed collections, the same on every device. "N new" = the server's `newItems`;
 * "Not now" and subscribing to them mark the new entries seen; one that cannot be used says why, under the name it had
 * when last subscribed. Unsubscribing drops the collection only, never its add-ons' subscriptions.
 */
function AccountCollections({ account, store, onChange }: { account: string; store: AddonStore; onChange?: () => void }) {
  const { t } = useI18n()
  const [list, setList] = useState<SubscribedCollection[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [off, setOff] = useState(false)
  const [details, setDetails] = useState<Record<string, CollectionDetail | 'gone' | 'failed'>>({})
  const [asking, setAsking] = useState<{ s: SubscribedCollection; d: CollectionDetail; entries: CollectionEntry[] } | null>(null)
  const [leaving, setLeaving] = useState<SubscribedCollection | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { setAsking(null); setLeaving(null) }, [account]) // a card opened for another account
  useEffect(() => {
    let alive = true
    listSubscribedCollections().then((l) => { if (alive) { setList(l); setFailed(false); setOff(false) } }, (e) => {
      if (!alive) return
      const status = (e as { status?: number } | null)?.status
      // the server switch went off meanwhile: nothing here (as the subscriptions above)
      if (status === 401 || status === 404) setOff(true); else setFailed(true)
    })
    return () => { alive = false }
  }, [account, tick])
  // the cards of the collections with new entries, to offer them
  const withNew = (list ?? []).filter((s) => s.available && s.newItems.length > 0).map((s) => s.id).join(',')
  useEffect(() => {
    let alive = true
    for (const id of withNew ? withNew.split(',') : []) {
      void getCollection(id).then((d) => { if (alive) setDetails((m) => ({ ...m, [id]: d })) },
        (e) => { if (alive) setDetails((m) => ({ ...m, [id]: (e as { status?: number })?.status === 404 ? 'gone' : 'failed' })) })
    }
    return () => { alive = false }
  }, [withNew, tick])
  const reload = () => { setTick((n) => n + 1); onChange?.() }
  if (off) return null
  const head = <div className="mk-subs-head"><h3>{t('market.coll.subscribed')}</h3><span className="mk-muted">{t('market.coll.subscribedHintAccount')}</span></div>
  if (failed) return <div className="mk-coll-subs" data-subscribed-collections="failed" data-subscribed-collections-from="account">{head}
    <p role="alert" className="mk-addons-fail">{t('market.coll.loadFail')} <button type="button" className="btn sm" onClick={() => setTick((n) => n + 1)}>{t('market.retry')}</button></p></div>
  if (!list?.length) return null
  const dismiss = async (s: SubscribedCollection): Promise<void> => {
    setBusy(s.id)
    try { await setCollectionSeen(s.id, seenAll(s), account, { add: s.newItems }); reload() } catch (e) { panelToast(errText(e), true) } finally { setBusy(null) }
  }
  const leave = async (s: SubscribedCollection): Promise<void> => {
    setLeaving(null); setBusy(s.id)
    try { await unsubscribeCollection(s.id, account); panelToast(t('market.coll.unsubDone', { name: s.name })); reload() } catch (e) { panelToast(errText(e), true) } finally { setBusy(null) }
  }
  return <div className="mk-coll-subs" data-subscribed-collections={list.length} data-subscribed-collections-from="account">
    {head}
    <div className="mk-addon-list">{list.map((s) => {
      const d = details[s.id]
      const n = s.newItems.length
      const fresh = n > 0 && d && typeof d === 'object' ? d.items.filter((e) => s.newItems.includes(e.addonId)) : []
      const status = !s.available ? t(subscribedGoneKey(s.reason)) : n ? t('market.coll.newN', { n }) : t('market.coll.noNew')
      return <article key={s.id} className="mk-addon-row mk-coll-row" data-subscribed-collection={s.id} data-collection-new={n} data-collection-gone={s.available ? undefined : s.reason ?? ''}>
        <span className="mk-addon-glyph" aria-hidden="true"><Layers size={16} /></span>
        <div className="mk-addon-body">
          <div className="mk-addon-head"><strong className="mk-addon-name">{s.name}</strong>
            {n > 0 && <span className="pvb-tag is-accent" data-collection-new-tag>{t('market.coll.newN', { n })}</span>}</div>
          {s.parent && <div className="mk-addon-meta"><span>{t('market.coll.on', { name: s.parent.name })}</span></div>}
          <p className="mk-subs-status" data-tone={s.available ? 'muted' : 'warn'}>{status}</p>
        </div>
        <div className="mk-addon-act">
          {fresh.length > 0 && d && typeof d === 'object' && <button type="button" className="btn sm" disabled={busy === s.id} data-collection-look-new={s.id} onClick={() => setAsking({ s, d, entries: fresh })}>{t('market.coll.lookNew')}</button>}
          {n > 0 && <button type="button" className="btn sm ghost" disabled={busy === s.id} data-collection-dismiss-new={s.id} onClick={() => void dismiss(s)}>{t('market.coll.dismissNew')}</button>}
          <button type="button" className="btn sm ghost" disabled={busy === s.id} data-collection-unsubscribe={s.id} onClick={() => setLeaving(s)}>{t('market.coll.unsubscribe')}</button>
        </div>
      </article>
    })}</div>
    {asking && <CollectionSubscribeDialog c={asking.d} parentId={asking.d.parent?.id ?? asking.s.parentId ?? ''} entries={asking.entries} mode="each" sub={asking.s} store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />}
    {leaving && <Portal mark={{ 'data-collection-unsubscribe-confirm': leaving.id }}><ConfirmDialog title={t('market.coll.unsubTitle', { name: leaving.name })} message={t('market.coll.unsubMsg')} confirmLabel={t('market.coll.unsubscribe')}
      danger={false} onConfirm={() => void leave(leaving)} onClose={() => setLeaving(null)} /></Portal>}
  </div>
}
