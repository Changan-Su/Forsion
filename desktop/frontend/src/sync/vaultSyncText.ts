/**
 * 智库同步的说法:左栏「智库」那行、同步面板、状态栏、通知、智库菜单只从这里取字(方案「状态的说法」,zh / en 成对)。
 * 全套只有这几种:已同步 · 2 分钟前 / 正在核对 / 正在同步 132 / 475 / 10 篇等你定 / 同步出错 / 离线 · 3 个改动没同步 / 已暂停 / 只在这台,
 * 外加「没登录，没在同步」。放不下整句时用 short(淡勾 / 进度圈 + 百分比 / 圆点 + 篇数 / 红点),整句进悬停提示和面板。
 */
import type { FollowedMove, SyncFailure, SyncOp, SyncRoundRecord, SyncScope, SyncTarget, VaultSyncView } from '../../../shared/vaultSync'
import { vaultReviewCount } from '../../../shared/vaultSync'
import { registerMessages, translate } from '../i18n'
import '../components/syncSettingsMessages'

registerMessages({
  'vsync.synced': { zh: '已同步 · {ago}', en: 'Synced · {ago}' },
  'vsync.syncedPlain': { zh: '已同步', en: 'Synced' },
  'vsync.ago.now': { zh: '刚刚', en: 'just now' },
  'vsync.ago.min': { zh: '{n} 分钟前', en: '{n} min ago' },
  'vsync.ago.hour': { zh: '{n} 小时前', en: '{n} h ago' },
  'vsync.ago.day': { zh: '{n} 天前', en: '{n} d ago' },
  'vsync.checking': { zh: '正在核对', en: 'Checking' },
  'vsync.syncingCount': { zh: '正在同步 {done} / {total}', en: 'Syncing {done} / {total}' },
  'vsync.syncing': { zh: '正在同步', en: 'Syncing' },
  'vsync.review': { zh: '{n} 篇等你定', en: '{n} to review' },
  'vsync.reviewItems': { zh: '{n} 项等你定', en: '{n} to review' },
  'vsync.reviewFiles': { zh: '{n} 个文件等你定', en: '{n} files to review' },
  'vsync.reviewFiles.one': { zh: '{n} 个文件等你定', en: '{n} file to review' },
  'vsync.withAside': { zh: '{text} · 放着 {n} 个', en: '{text} · {n} set aside' },
  'vsync.asideDeletes': { zh: '放着的时候，以后在这台删的文件也会先来问你', en: 'While they’re set aside, files you delete here will also wait for your answer' },
  'vsync.error': { zh: '同步出错', en: 'Sync error' },
  'vsync.offline': { zh: '离线 · {n} 个改动没同步', en: 'Offline · {n} changes not synced' },
  'vsync.offlinePlain': { zh: '离线', en: 'Offline' },
  'vsync.paused': { zh: '已暂停', en: 'Paused' },
  'vsync.signedOut': { zh: '没登录，没在同步', en: 'Signed out — not syncing' },
  'vsync.off': { zh: '只在这台', en: 'This computer only' },
  'vsync.on': { zh: '同步开着', en: 'Sync is on' },
  'vsync.scope.vault': { zh: '整个库', en: 'Whole vault' },
  'vsync.scope.items': { zh: '选中的 {n} 项', en: '{n} selected items' },
  'vsync.target.penzor': { zh: '蓬洲云', en: 'Penzor Cloud' },
  'vsync.target.folder': { zh: '本地文件夹', en: 'Local folder' },
  'vsync.target.gdrive': { zh: 'Google 云端硬盘', en: 'Google Drive' },
  'vsync.target.other': { zh: '网盘', en: 'Network drive' },
  'vsync.op.upload': { zh: '正在上传 {path}', en: 'Uploading {path}' },
  'vsync.op.download': { zh: '正在下载 {path}', en: 'Downloading {path}' },
  'vsync.op.merge': { zh: '正在合并 {path}', en: 'Merging {path}' },
  'vsync.op.delete': { zh: '正在删除 {path}', en: 'Deleting {path}' },
  'vsync.op.rename': { zh: '正在改名 {path}', en: 'Renaming {path}' },
  'vsync.op.check': { zh: '正在处理 {path}', en: 'Working on {path}' },
  'vsync.reason.tooLarge': { zh: '超过 {mb} MB，{target}的单个文件上限', en: 'Over {mb} MB, the {target} limit for one file' },
  'vsync.reason.tooLargePlain': { zh: '文件太大，{target}不收', en: 'Too large for {target}' },
  'vsync.reason.invalidName': { zh: '文件名{target}不认，改个名字就能同步', en: '{target} can’t take this file name; rename it to sync' },
  // 原因只说「为什么 + 之后怎样」,不再带「没传上」(通知标题已经说了一遍)、不分方向(失败条目里没有方向),
  // 引擎的原码不进句子(悬停 / 日志里有,见 failureDetail)
  'vsync.reason.unreadable': { zh: '这台读不了这个文件', en: 'This computer can’t read the file' },
  'vsync.reason.rejected': { zh: '{target}没收下', en: '{target} refused it' },
  'vsync.reason.failedPlain': { zh: '出了点问题，会自己再试', en: 'Something went wrong; will retry' },
  // 认得出来的失败码(会自己再试的那类),各一句人话
  'vsync.code.hostUnsupported': { zh: '当前版本无法同步我的资料，请更新桌面端后重试。', en: 'Update the desktop app to sync your profile.' },
  'vsync.code.ledgerLost': { zh: '同步记录丢失或无法读取，请选择如何继续。', en: 'Sync records are missing or unreadable. Choose how to continue.' },
  'vsync.code.rootChanged': { zh: '我的资料文件夹被换掉了。', en: 'Your profile folder was replaced.' },
  'vsync.code.ownerMismatch': { zh: '这些资料属于另一个账号。', en: 'This data belongs to another account.' },
  'vsync.code.legacyPaused': { zh: '旧同步里暂停着。', en: 'Sync was paused in the previous version.' },
  'vsync.code.rootOverlap': { zh: '我的资料文件夹与智库同步目录重叠。', en: 'Your profile folder overlaps a vault sync folder.' },
  'vsync.code.baseMissing': { zh: '上次的共同版本读不出，这份暂时没同步。', en: 'The last shared version can’t be read. Sync is on hold for this file.' },
  'vsync.code.baseDropped': { zh: '上次的共同版本已经无法用于合并。', en: 'The last shared version can no longer be used for merging.' },
  'vsync.code.unmergeable': { zh: '这两份无法合并。', en: 'These copies can’t be merged.' },
  'vsync.code.ticketPending': { zh: '上次上传是否成功还无法确认。', en: 'The previous upload couldn’t be confirmed.' },
  'vsync.code.settingsAmbiguous': { zh: '无法确认这份设置来自上次同步的分区。', en: 'We can’t verify that these settings came from the previous sync folder.' },
  'vsync.code.settingsChanged': { zh: '设置文件夹被换掉了，请逐份确认。', en: 'The settings folder was replaced. Review each file.' },
  'vsync.code.settingsUnavailable': { zh: '这次无法检查设置，已暂时跳过。', en: 'Settings couldn’t be checked and were skipped this time.' },
  'vsync.code.widgetIntents': { zh: '小组件删除记录读不出，这次没有删除。', en: 'Widget deletion records couldn’t be read. Nothing was deleted.' },
  'vsync.code.settingsRecovery': { zh: '当前版本无法核验设置分区，请更新桌面端后再放回。', en: 'Update the desktop app to verify the settings partition before restoring.' },
  'vsync.code.rootsUnsupported': { zh: '当前版本无法核对所有同步目录，请更新桌面端后再另存。', en: 'Update the desktop app to check all sync folders before saving a copy.' },
  'vsync.code.rootsChanged': { zh: '同步目录或保存位置已变化，请重新选择位置。', en: 'A sync folder or the destination changed. Choose a location again.' },
  'vsync.code.legacyReserved': { zh: '镜像原稿目录仅供本机找回，不能绑定到同步。', en: 'This folder contains local recovery originals and can’t be synced.' },
  'vsync.code.readOnly': { zh: '这份原稿只能查看或另存。', en: 'You can only view or save a copy of this original.' },
  'vsync.code.inSyncRoot': { zh: '请选择与同步文件夹互不包含的目录。', en: 'Choose a folder outside all synced folders that doesn’t contain one.' },
  'vsync.code.invalidDestination': { zh: '无法保存到这个位置，请选择其他文件夹或文件名。', en: 'Couldn’t save here. Choose another folder or file name.' },
  'vsync.code.destinationExists': { zh: '同名文件已存在，请换个文件名。', en: 'A file with this name already exists. Choose another name.' },
  'vsync.code.accountChanged': { zh: '账号已切换，请重新打开同步设置。', en: 'The account changed. Reopen sync settings.' },
  'vsync.code.stateUnreadable': { zh: '无法读取同步状态，请重试。', en: 'Couldn’t read the sync state. Try again.' },
  'vsync.code.recoveryCorrupt': { zh: '找回记录已损坏，无法读取。', en: 'The recovery records are damaged and can’t be read.' },
  'vsync.code.recoveryUnreadable': { zh: '无法读取找回记录或文件，请重试。', en: 'Couldn’t read the recovery records or file. Try again.' },
  'vsync.code.originalChanged': { zh: '原稿已变化或不存在，请重新查看找回记录。', en: 'The original changed or is missing. Check the recovery list again.' },
  'vsync.code.generationChanged': { zh: '同步状态已变化，请刷新后重试。', en: 'The sync state changed. Refresh and try again.' },
  'vsync.code.cloudChanged': { zh: '云端那份刚被改过，会自己再试', en: 'The cloud copy was just changed; will retry' },
  'vsync.code.moved': { zh: '云端那份刚换了位置，下一轮再同步', en: 'The cloud copy just moved; it syncs in the next round' },
  'vsync.code.backingMismatch': { zh: '云端这个位置由别的存储占着，这一份先不同步', en: 'This cloud location is held by other storage, so this file is skipped for now' },
  'vsync.code.backingUnsupported': { zh: '服务器还不支持同步「我的资料」，服务器更新后会自动开始', en: 'The server can’t sync your profile files yet; syncing starts after the server is updated' },
  'vsync.code.localChanged': { zh: '这台的文件刚被改过，会自己再试', en: 'The file here was just changed; will retry' },
  'vsync.code.quota': { zh: '云端存储满了，清理或升级后会接着同步', en: 'Cloud storage is full; syncing resumes once there’s room' },
  'vsync.code.cloudBusy': { zh: '云端暂时忙不过来，会自己再试', en: 'The cloud is busy right now; will retry' },
  'vsync.code.server': { zh: '服务器暂时出错，会自己再试', en: 'Server error; will retry' },
  'vsync.code.timeout': { zh: '连接超时，会自己再试', en: 'Timed out; will retry' },
  'vsync.code.diskFull': { zh: '这台的磁盘满了，清理出位置后会接着同步', en: 'This computer’s disk is full; syncing resumes once there’s room' },
  'vsync.code.fileBusy': { zh: '文件正被别的程序占着，会自己再试', en: 'Another app is using the file; will retry' },
  'vsync.code.noAccess': { zh: '这台没有权限读写这个文件，会自己再试', en: 'No permission to read or write the file here; will retry' },
  'vsync.code.upgrade': { zh: '要先更新 Forsion 才能同步它', en: 'Update Forsion to sync it' },
  // 放不下整句时的最短写法(只有字、没有图形的那几种)
  'vsync.short.signedOut': { zh: '没登录', en: 'Signed out' },
  // 悬停提示:整句 · 范围 → 去处
  'vsync.tip': { zh: '{text} · {scope} → {target}', en: '{text} · {scope} → {target}' },
  // 同步面板
  'vsync.panel.label': { zh: '{name}的同步', en: 'Sync for {name}' },
  'vsync.panel.syncNow': { zh: '立即同步', en: 'Sync now' },
  'vsync.panel.review': { zh: '等你定', en: 'To review' },
  'vsync.panel.newerHere': { zh: '这台更新', en: 'Newer here' },
  'vsync.panel.newerThere': { zh: '云端更新', en: 'Newer in the cloud' },
  'vsync.panel.newerUnknown': { zh: '时间不明', en: 'Time unknown' },
  'vsync.panel.all': { zh: '全部…', en: 'All…' },
  'vsync.panel.collapse': { zh: '收起', en: 'Collapse' },
  'vsync.panel.deletes': { zh: '拦下了 {n} 个删除', en: '{n} deletions held back' },
  'vsync.panel.deletesAccount': { zh: '账号里一共拦下了 {n} 个删除', en: '{n} deletions held back across the account' },
  'vsync.panel.moved': { zh: '移走了 {n} 个文件', en: '{n} files moved' },
  'vsync.panel.missing': { zh: '本机找不到了 {n} 个文件', en: '{n} files not found on this computer' },
  'vsync.panel.gone': { zh: '云端没有了 {n} 个文件', en: '{n} files gone from the cloud' },
  'vsync.panel.goneThere': { zh: '那边没有了 {n} 个文件', en: '{n} files gone from the other side' },
  'vsync.panel.newcomers': { zh: '{n} 个旧名字换了内容，要不要同步', en: '{n} old names now hold something else' },
  'vsync.panel.decideGo': { zh: '去处理…', en: 'Review…' },
  'vsync.panel.deletesGo': { zh: '去确认…', en: 'Review…' },
  'vsync.panel.round': { zh: '这一轮', en: 'This round' },
  'vsync.panel.checkingDots': { zh: '正在核对…', en: 'Checking…' },
  'vsync.panel.files': { zh: '{done} / {total} 个文件', en: '{done} / {total} files' },
  'vsync.panel.filesDone': { zh: '已处理 {done} 个文件', en: '{done} files done' },
  'vsync.panel.rateLimited': { zh: '服务器限速，{n} 秒后继续 · 不算出错', en: 'Server is slowing requests; resuming in {n} s · not an error' },
  'vsync.panel.idle': { zh: '两边一样，没有要传的', en: 'Both sides match; nothing to send' },
  'vsync.panel.restSyncs': { zh: '其余照常同步', en: 'Everything else syncs as usual' },
  'vsync.panel.unknown': { zh: '同步开着，还没收到它这一轮的状态', en: 'Sync is on; no status from it yet' },
  'vsync.panel.recordsUnavailable': { zh: '这台的同步记录读不出来', en: 'Couldn’t read the sync history on this computer' },
  'vsync.panel.failed': { zh: '{n} 个没同步上', en: '{n} not synced' },
  'vsync.panel.retry': { zh: '重试', en: 'Retry' },
  'vsync.panel.more': { zh: '还有 {n} 个，见全部记录', en: '{n} more in the full history' },
  'vsync.panel.records': { zh: '同步记录', en: 'Sync history' },
  'vsync.panel.noRecords': { zh: '还没有记录', en: 'No history yet' },
  'vsync.panel.settings': { zh: '同步设置…', en: 'Sync settings…' },
  'vsync.panel.allRecords': { zh: '全部记录', en: 'Full history' },
  'vsync.panel.elsewhere': { zh: '别处还有 {n} 项要看', en: '{n} more need attention elsewhere' },
  // 一轮一行
  'vsync.rec.uploaded': { zh: '上传 {n}', en: '{n} uploaded' },
  'vsync.rec.downloaded': { zh: '下载 {n}', en: '{n} downloaded' },
  'vsync.rec.merged': { zh: '合并 {n}', en: '{n} merged' },
  'vsync.rec.renamed': { zh: '改名 {n}', en: '{n} renamed' },
  'vsync.rec.deletedCloud': { zh: '删云端 {n}', en: '{n} deleted in the cloud' },
  'vsync.rec.deletedLocal': { zh: '删这台 {n}', en: '{n} deleted here' },
  'vsync.rec.held': { zh: '放着 {n}', en: '{n} set aside' },
  'vsync.rec.failed': { zh: '{n} 个没同步上', en: '{n} not synced' },
  'vsync.rec.aside': { zh: '放着 {n} 个', en: '{n} set aside' },
  'vsync.rec.noTransfer': { zh: '没有传输', en: 'Nothing transferred' },
  'vsync.rec.followedHead': { zh: '改了名或换了位置', en: 'Renamed or moved' },
  'vsync.rec.followed': { zh: '{from} → {to} · {n} 个文件', en: '{from} → {to} · {n} files' },
  'vsync.rec.followedMore': { zh: '还有 {n} 处', en: '{n} more' },
  'vsync.rec.idle': { zh: '没有变化', en: 'No changes' },
  'vsync.rec.first': { zh: '第一次同步', en: 'First sync' },
  'vsync.rec.took': { zh: '用时 {d}', en: 'took {d}' },
  'vsync.rec.sec': { zh: '{s} 秒', en: '{s} s' },
  'vsync.rec.minSec': { zh: '{m} 分 {s} 秒', en: '{m} min {s} s' },
  'vsync.rec.stopped': { zh: '没跑完', en: 'Stopped early' },
  'vsync.rec.mirror': { zh: '云端智库', en: 'Cloud vault' },
  'vsync.rec.share': { zh: '与我共享', en: 'Shared with me' },
  'vsync.rec.feed': { zh: '{name} → {target}', en: '{name} → {target}' },
  // 通知
  'vsync.ntf.error': { zh: '{name}同步出错：{e}', en: 'Sync error for {name}: {e}' },
  'vsync.ntf.failed': { zh: '{path} 没同步上：{reason}', en: '{path} didn’t sync: {reason}' },
  'vsync.ntf.failedMore': { zh: '{path} 等 {more} 个文件没同步上：{reason}', en: '{path} and {more} more didn’t sync: {reason}' },
  'vsync.ntf.followed': { zh: '云端也改好位置了', en: 'Moved in the cloud too' },
  'vsync.ntf.followedText': { zh: '「{from}」→「{to}」，一共 {n} 个文件。{how}继续同步。', en: '“{from}” → “{to}”, {n} files in total. {how}Syncing continues.' },
  'vsync.ntf.followedNone': { zh: '都没有重新上传，', en: 'Nothing was uploaded again. ' },
  'vsync.ntf.followedSome': { zh: '改过的 {n} 个传了新内容，其余没有重新上传，', en: '{n} edited files were uploaded, the rest weren’t. ' },
  'vsync.ntf.followedFailed': { zh: '有 {n} 个没成，去设置里看看。', en: '{n} didn’t go through; check Settings. ' },
  'vsync.ntf.records': { zh: '看同步记录', en: 'Sync history' },
  'vsync.ntf.review': { zh: '{name}有 {n} 项等你定', en: '{n} to review in {name}' },
  // 全部记录
  'vsync.all.title': { zh: '同步记录', en: 'Sync history' },
  'vsync.all.sub': { zh: '最近 30 天，一轮一行，存在这台电脑上，换账号不带走', en: 'Last 30 days, one row per round. Kept on this computer; not carried across accounts' },
  'vsync.all.empty': { zh: '最近 30 天还没有同步记录', en: 'No sync history in the last 30 days' },
  'vsync.all.noFailures': { zh: '这一轮没有失败的文件', en: 'No failed files in this round' },
  'vsync.all.failedHead': { zh: '没同步上的文件', en: 'Files not synced' },
  'vsync.all.moreFailed': { zh: '另有 {n} 个没列出', en: '{n} more not listed' },
})

type T = (key: string, vars?: Record<string, string | number>) => string
const tr: T = (k, v) => translate(k, v)

export function agoText(at: number, now: number, t: T = tr): string {
  const s = Math.max(0, now - at) / 1000
  if (s < 60) return t('vsync.ago.now')
  if (s < 3600) return t('vsync.ago.min', { n: Math.floor(s / 60) })
  if (s < 86400) return t('vsync.ago.hour', { n: Math.floor(s / 3600) })
  return t('vsync.ago.day', { n: Math.floor(s / 86400) })
}

/** 品牌名两种语言同形,不进词条(i18n 覆盖 F:zh 值不许是纯拉丁文)。 */
const BRAND_TARGET: Partial<Record<SyncTarget, string>> = { dropbox: 'Dropbox', webdav: 'WebDAV', s3: 'S3' }

export function targetName(target: SyncTarget | null, t: T = tr): string {
  const key = target ?? 'penzor'
  return BRAND_TARGET[key] ?? t(`vsync.target.${key}`)
}

export function scopeText(scope: SyncScope | null, t: T = tr): string {
  if (!scope) return ''
  return scope.kind === 'vault' ? t('vsync.scope.vault') : t('vsync.scope.items', { n: scope.count })
}

export function opText(op: SyncOp, path: string, t: T = tr): string {
  return t(`vsync.op.${op}`, { path })
}

/** 失败码 → 那句人话的词条。CLOUD_CHANGED / LOCAL_CHANGED 是 Extend 12-09 起的稳定码;那两句英文是老 Extend 没带码时的报错原文
 *  (同一件事,只认这两句);CONFLICT / EXISTS / VERSION_CHANGED 是上传时版本前提对不上(老 Extend 原样带过来的服务端 / 网盘码)。 */
const FAILURE_CODE_TEXT: Record<string, string> = {
  host_unsupported: 'vsync.code.hostUnsupported', server_unsupported: 'vsync.code.backingUnsupported',
  ledger_lost: 'vsync.code.ledgerLost', 'ledger-lost': 'vsync.code.ledgerLost',
  root_changed: 'vsync.code.rootChanged', 'root-changed': 'vsync.code.rootChanged', root_overlap: 'vsync.code.rootOverlap',
  owner_mismatch: 'vsync.code.ownerMismatch', 'owner-mismatch': 'vsync.code.ownerMismatch', 'legacy-paused': 'vsync.code.legacyPaused',
  'base-missing': 'vsync.code.baseMissing', 'base-dropped': 'vsync.code.baseDropped', unmergeable: 'vsync.code.unmergeable',
  'ticket-pending': 'vsync.code.ticketPending', 'settings-ambiguous': 'vsync.code.settingsAmbiguous',
  'settings-changed': 'vsync.code.settingsChanged', settings_changed: 'vsync.code.settingsChanged',
  history_changed: 'ssync.human.reason.history_changed', 'history-diverged': 'ssync.human.reason.history-diverged',
  'legacy-review': 'ssync.human.paused.legacy-review',
  notes_device_rule: 'ssync.reason.notes_device_rule', notes_cross_partition: 'ssync.reason.notes_cross_partition',
  notes_unexpressible: 'ssync.reason.notes_unexpressible', notes_vault_name: 'ssync.reason.notes_vault_name',
  notes_overlap: 'ssync.reason.notes_overlap', notes_default_taken: 'ssync.reason.notes_default_taken',
  notes_cloud_default_unknown: 'ssync.reason.notes_cloud_default_unknown',
  settings_unavailable: 'vsync.code.settingsUnavailable', widget_intents_unreadable: 'vsync.code.widgetIntents',
  settings_recovery_unsupported: 'vsync.code.settingsRecovery', recovery_roots_unsupported: 'vsync.code.rootsUnsupported',
  recovery_roots_changed: 'vsync.code.rootsChanged', legacy_held_reserved: 'vsync.code.legacyReserved',
  recovery_read_only: 'vsync.code.readOnly', recovery_in_sync_root: 'vsync.code.inSyncRoot',
  invalid_destination: 'vsync.code.invalidDestination', destination_exists: 'vsync.code.destinationExists',
  account_changed: 'vsync.code.accountChanged', state_unreadable: 'vsync.code.stateUnreadable',
  recovery_ledger_corrupt: 'vsync.code.recoveryCorrupt', recover_unreadable: 'vsync.code.recoveryUnreadable',
  recovery_bytes_changed: 'vsync.code.originalChanged', generation_changed: 'vsync.code.generationChanged',
  CLOUD_CHANGED: 'vsync.code.cloudChanged', 'Cloud file changed during download': 'vsync.code.cloudChanged',
  CONFLICT: 'vsync.code.cloudChanged', EXISTS: 'vsync.code.cloudChanged', VERSION_CHANGED: 'vsync.code.cloudChanged',
  ADDRESS_MOVED: 'vsync.code.moved', PATH_MOVED: 'vsync.code.moved',
  BACKING_MISMATCH: 'vsync.code.backingMismatch',
  BACKING_UNSUPPORTED: 'vsync.code.backingUnsupported',
  LOCAL_CHANGED: 'vsync.code.localChanged', 'Local file changed during download': 'vsync.code.localChanged',
  STORAGE_QUOTA_EXCEEDED: 'vsync.code.quota', QUOTA: 'vsync.code.quota',
  STORAGE_BUSY: 'vsync.code.cloudBusy', STORAGE_RECONCILIATION_REQUIRED: 'vsync.code.cloudBusy',
  ETIMEDOUT: 'vsync.code.timeout', timeout: 'vsync.code.timeout',
  ENOSPC: 'vsync.code.diskFull', EBUSY: 'vsync.code.fileBusy', ETXTBSY: 'vsync.code.fileBusy', EACCES: 'vsync.code.noAccess', EPERM: 'vsync.code.noAccess',
  CLIENT_UPGRADE_REQUIRED: 'vsync.code.upgrade',
}
/** 认得出来的失败码对应的词条;认不出 = null(界面用不带原码的那句)。服务器 5xx(新同步 content_http_5xx / 旧同步 http 5xx)按类认。 */
export function failureCodeKey(code: string | undefined): string | null {
  if (!code) return null
  if (Object.hasOwn(FAILURE_CODE_TEXT, code)) return FAILURE_CODE_TEXT[code]
  if (/^(?:content_http_|http )5\d\d$/.test(code)) return 'vsync.code.server'
  return null
}

/** 一个文件为什么没同步上、之后怎样(一句,能单独放在「路径 · 原因」里,也能接在通知的「X 没同步上：」后面)。 */
export function failureText(f: SyncFailure, target: SyncTarget | null, t: T = tr): string {
  const name = targetName(target, t)
  switch (f.reason) {
    case 'too-large': return f.maxBytes ? t('vsync.reason.tooLarge', { mb: Math.round(f.maxBytes / (1024 * 1024)), target: name }) : t('vsync.reason.tooLargePlain', { target: name })
    case 'invalid-name': return t('vsync.reason.invalidName', { target: name })
    case 'unreadable': return t('vsync.reason.unreadable')
    case 'rejected': return t('vsync.reason.rejected', { target: name })
    default: { const key = failureCodeKey(f.code); return t(key ?? 'vsync.reason.failedPlain') }
  }
}

/** 悬停 / 详情里那一行:路径加上引擎给的原码(句子里不放原码,这里留着给排查)。 */
export function failureDetail(f: SyncFailure): string {
  return f.code ? `${f.path} · ${f.code}` : f.path
}

/** 放不下整句时的最短写法(方案:已同步一枚淡勾 / 正在同步进度圈 + 百分比 / 等你定圆点 + 篇数 / 出错红点)。 */
export type VaultSyncShort =
  | { kind: 'check' }
  | { kind: 'ring'; pct: number | null }
  | { kind: 'dot'; n: number }
  | { kind: 'error' }
  | { kind: 'text'; text: string }

export type VaultSyncTone = 'muted' | 'accent' | 'warning' | 'danger'

export interface VaultSyncWords {
  /** 整句(左栏放得下时、悬停提示、面板、状态栏、智库菜单) */
  text: string
  short: VaultSyncShort
  tone: VaultSyncTone
}

/** 一个库此刻的那句话。 */
export function vaultSyncWords(view: VaultSyncView, now = Date.now(), t: T = tr): VaultSyncWords {
  switch (view.state) {
    case 'off': return { text: t('vsync.off'), short: { kind: 'text', text: t('vsync.off') }, tone: 'muted' }
    case 'signed-out': return { text: t('vsync.signedOut'), short: { kind: 'text', text: t('vsync.short.signedOut') }, tone: 'muted' }
    case 'checking': return { text: t('vsync.checking'), short: { kind: 'ring', pct: null }, tone: 'accent' }
    case 'syncing': {
      const f = view.progress?.files
      const pct = f && f.total ? Math.min(100, Math.floor((f.done / f.total) * 100)) : null
      return { text: f && f.total ? t('vsync.syncingCount', { done: f.done, total: f.total }) : t('vsync.syncing'), short: { kind: 'ring', pct }, tone: 'accent' }
    }
    case 'review': {
      const n = vaultReviewCount(view)
      const onlyNotes = view.review.every((r) => r.kind === 'differs')
      const onlyFiles = view.review.every((r) => r.kind === 'decide' && r.files)
      return { text: t(onlyNotes ? 'vsync.review' : onlyFiles ? (n === 1 ? 'vsync.reviewFiles.one' : 'vsync.reviewFiles') : 'vsync.reviewItems', { n }), short: { kind: 'dot', n }, tone: 'warning' }
    }
    case 'error': return { text: t('vsync.error'), short: { kind: 'error' }, tone: 'danger' }
    case 'offline': {
      const text = view.pendingChanges > 0 ? t('vsync.offline', { n: view.pendingChanges }) : t('vsync.offlinePlain')
      return { text, short: { kind: 'text', text: t('vsync.offlinePlain') }, tone: 'muted' }
    }
    case 'paused': return { text: t('vsync.paused'), short: { kind: 'text', text: t('vsync.paused') }, tone: 'muted' }
    case 'on': return { text: t('vsync.on'), short: { kind: 'text', text: t('vsync.on') }, tone: 'muted' }
    default: {
      const text = view.lastSyncAt ? t('vsync.synced', { ago: agoText(view.lastSyncAt, now, t) }) : t('vsync.syncedPlain')
      return { text: view.setAside.count ? t('vsync.withAside', { text, n: view.setAside.count }) : text, short: { kind: 'check' }, tone: 'muted' }
    }
  }
}

/** 悬停提示:整句 · 范围 → 去处(没有范围 / 去处时只给整句)。 */
export function vaultSyncTip(view: VaultSyncView, words: VaultSyncWords, t: T = tr): string {
  if (view.state === 'off' || view.state === 'signed-out' || !view.scope) return words.text
  const tip = t('vsync.tip', { text: words.text, scope: scopeText(view.scope, t), target: targetName(view.target, t) })
  return view.setAside.blocksDeletes ? `${tip} · ${t('vsync.asideDeletes')}` : tip
}

/** 一轮用了多久(记录里「第一次同步 · 上传 471 · 用时 1 分 06 秒」那一段;不到 1 秒不写)。 */
export function durationText(ms: number, t: T = tr): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return t('vsync.rec.sec', { s })
  return t('vsync.rec.minSec', { m: Math.floor(s / 60), s: String(s % 60).padStart(2, '0') })
}

/** 同步记录一行的那句话:「上传 3 · 下载 1」「没有变化」「上传 12 · 1 个没传上」「第一次同步 · 上传 471 · 用时 1 分 06 秒」。 */
export function recordSummary(r: SyncRoundRecord, t: T = tr): string {
  const parts: string[] = []
  if (r.first) parts.push(t('vsync.rec.first'))
  const counts: Array<[keyof SyncRoundRecord, string]> = [
    ['uploaded', 'vsync.rec.uploaded'], ['downloaded', 'vsync.rec.downloaded'], ['merged', 'vsync.rec.merged'], ['renamed', 'vsync.rec.renamed'],
    ['deletedCloud', 'vsync.rec.deletedCloud'], ['deletedLocal', 'vsync.rec.deletedLocal'], ['held', 'vsync.rec.held'],
  ]
  for (const [k, key] of counts) { const n = r[k] as number; if (n > 0) parts.push(t(key, { n })) }
  if (r.failedCount > 0) parts.push(t('vsync.rec.failed', { n: r.failedCount }))
  const idle = !parts.length || (parts.length === 1 && !!r.first)
  const waiting = r.pending?.total ?? 0
  if (idle) parts.push(t(waiting > 0 ? 'vsync.rec.noTransfer' : 'vsync.rec.idle'))
  if (waiting > 0) parts.push(waiting > r.pending!.aside ? t(waiting === 1 ? 'vsync.reviewFiles.one' : 'vsync.reviewFiles', { n: waiting }) : t('vsync.rec.aside', { n: waiting }))
  if (r.first && r.finishedAt - r.startedAt >= 1000) parts.push(t('vsync.rec.took', { d: durationText(r.finishedAt - r.startedAt, t) }))
  if (!r.completed) parts.push(t('vsync.rec.stopped'))
  return parts.join(' · ')
}

/** 全部记录里这一行是哪一路:「Notes → 蓬洲云」「云端笔记库 → 蓬洲云」。 */
export function recordFeedLabel(r: SyncRoundRecord, t: T = tr): string {
  const name = r.feed === 'legacy:mirror' ? t('vsync.rec.mirror')
    : r.feed.startsWith('legacy:share:') ? t('vsync.rec.share')
      : (r.vault?.split(/[\\/]/).filter(Boolean).pop() ?? t('vsync.rec.mirror'))
  return t('vsync.rec.feed', { name, target: targetName(r.target, t) })
}

/** 一处移动给人看的两头:页面不带 .md;只改了名的只写名字,换了文件夹的写整条路径。 */
export function movePlaces(m: Pick<FollowedMove, 'from' | 'to' | 'kind'>): { from: string; to: string } {
  const plain = (p: string): string => (m.kind === 'page' ? p.replace(/\.md$/i, '') : p.replace(/\/+$/, ''))
  const from = plain(m.from), to = plain(m.to)
  const dir = (p: string): string => p.slice(0, p.lastIndexOf('/') + 1)
  return dir(from) === dir(to) ? { from: from.slice(dir(from).length), to: to.slice(dir(to).length) } : { from, to }
}

/** 应用内改名、云端自动跟过去以后那条通知的正文。 */
export function followedText(m: FollowedMove, t: T = tr): string {
  const how = m.failed > 0 ? t('vsync.ntf.followedFailed', { n: m.failed })
    : m.reuploaded > 0 ? t('vsync.ntf.followedSome', { n: m.reuploaded }) : t('vsync.ntf.followedNone')
  return t('vsync.ntf.followedText', { ...movePlaces(m), n: m.files, how })
}
