/**
 * 智库同步 v2 的渲染层契约(智库同步统一方案第 2 步,契约 step2-contract.md §3.10 与实现期修订 E-2 / U-1)。
 * 真身在 Forsion Extend `src/core/vaultSync.ts`;Genesis 不能 import Extend 的源码,这里照抄要用的那几样,改那边时同改。
 * 通道由 Extend 主进程半身注册,渲染层经 `window.tangu.cloudInvoke` 调(sync/v2/client.ts)。只加字段,不改语义。
 */

import type { FollowedMove } from '../../../../shared/vaultSync'

export const VAULT_SYNC_CHANNELS = {
  get: 'vaultsync:get',
  status: 'vaultsync:status',
  /** 这台的这一篇在云端是哪个库、哪个路径、哪个文件(分享 / 发布用)。老 Extend 没有这个通道。 */
  shareTarget: 'vaultsync:shareTarget',
  resolveName: 'vaultsync:resolveName',
  preview: 'vaultsync:preview',
  apply: 'vaultsync:apply',
  setEnabled: 'vaultsync:setEnabled',
  setScope: 'vaultsync:setScope',
  setTarget: 'vaultsync:setTarget',
  run: 'vaultsync:run',
  resolve: 'vaultsync:resolve',
  /** E-11:「全部…」{ bindingId, action, token };token = status 的 review.differsToken,对不上回 stale、一条不动。老 Extend 没有这个通道。 */
  resolveAll: 'vaultsync:resolveAll',
  deletesConfirm: 'vaultsync:deletes:confirm',
  deletesAbandon: 'vaultsync:deletes:abandon',
  /** 移走 / 找不到 / 云端没有的文件:取全名单、做决定。get / status 带 decideV1 才有这两个通道。 */
  decideList: 'vaultsync:decide:list',
  decideApply: 'vaultsync:decide:apply',
  renameAnswer: 'vaultsync:rename:answer',
  choose: 'vaultsync:choose',
  /** 整机缺省间隔:旧形状 { kind:'interval', minutes: 5|10|30 } / { kind:'manual' };新版 Extend 另收 { kind:'interval', seconds }(看 get().cadenceV2 在不在)。 */
  setCadence: 'vaultsync:setCadence',
  /** 一个库单独设间隔(2026-12-08):{ bindingId, cadence: CadenceSetting | null },null = 跟默认的。老 Extend 没有这个通道,界面只在 cadenceV2 在时调。 */
  setBindingCadence: 'vaultsync:setBindingCadence',
  recoveryList: 'vaultsync:recovery:list',
  recoveryRestore: 'vaultsync:recovery:restore',
  takeoverRevert: 'vaultsync:takeover:revert',
  /** 契约 U-1 第 2 条:E 还没注册时回 channel_missing,界面不画「知道了」。 */
  dismissCard: 'vaultsync:dismissCard',
  /** 第 3 步 E3(契约 step34 §3.1):云端库清单 { refresh? } → LibrariesResult(读失败回 { error },不是空清单)。只读。 */
  libraries: 'vaultsync:libraries',
  openOnline: 'vaultsync:openOnline',
  /** 第 4 步(契约 step34「实现期修订 · E4」):落盘对话框打开时调,只读。{ libraryId, parent } → DownloadCheckResult。 */
  downloadCheck: 'vaultsync:downloadCheck',
  /** 落盘:{ libraryId, root }(root 由宿主 vaultCreate 建好、登记进清单)→ DownloadResult;非空回 next:'preview'。 */
  download: 'vaultsync:download',
  /** 新建的库直接上云:CreateArgs → CreateResult;任何失败都不建绑定,本机的库照样在。 */
  create: 'vaultsync:create',
  /** 停止落盘(只留云端):UnbindArgs → UnbindResult;本机文件夹原样留着。 */
  unbind: 'vaultsync:unbind',
} as const

export type VaultSyncMode = 'full' | 'compat'
export type VaultSyncCompatReason =
  | 'host-missing-ownership' | 'host-missing-sync-targets' | 'host-missing-sync-records' | 'state-unreadable' | 'content-sync-active'
export type Cadence = { kind: 'interval'; minutes: 5 | 10 | 30 } | { kind: 'manual' }
/** 间隔设定(2026-12-08,Extend core/vaultSyncCadence.ts):秒或只手动。 */
export type CadenceSetting = { kind: 'interval'; seconds: number } | { kind: 'manual' }
/** 一个库的间隔:setting = 单独设的(null = 跟默认);effective = 实际按它跑;raisedBy = 被后台下限(蓬洲云)/ 技术下限(网盘)抬高了。 */
export interface BindingCadenceView { setting: CadenceSetting | null; effective: CadenceSetting; raisedBy?: 'server_floor' | 'technical_floor' }
/** get().cadenceV2:在 = 这台 Extend 支持自定义间隔和按库设;老 Extend 没有。 */
export interface VaultSyncCadenceInfo {
  default: CadenceSetting
  /** 蓬洲云同步最低间隔(后台定):server = 刚读到;cached = 没读到、用上次的;fallback = 从没读到过(60 秒)。 */
  penzorFloor: { seconds: number; source: 'server' | 'cached' | 'fallback' }
  remoteFloorSeconds: number
  minSeconds: number
  maxSeconds: number
}

export type ScopeItemKind = 'folder' | 'file' | 'page'
export interface ScopeItem { path: string; kind: ScopeItemKind }
export type BindingScope = ({ mode: 'all' } | { mode: 'some'; items: ScopeItem[]; exclude?: string[] }) & { ignore?: string[]; syncHidden?: boolean }
export type BindingPlacement = 'own' | 'legacy-entry' | 'legacy-root' | 'default'
export type BindingState = 'active' | 'takeover' | 'needs-card' | 'needs-rename-answer' | 'needs-choice'
export type BindingRole = 'primary' | 'backup'
export type SyncDirection = 'both' | 'push' | 'pull'
export type BindingReason =
  | 'non_default_vault' | 'no_backing_identity' | 'too_large_for_new_sync' | 'cross_namespace_rules' | 'double_engine'
  | 'notes_device_rule' | 'notes_cross_partition' | 'notes_unexpressible' | 'notes_vault_name'
  | 'notes_overlap' | 'notes_default_taken' | 'notes_cloud_default_unknown'
  | 'root_missing' | 'root_renamed' | 'server_unsupported' | 'state_unreadable' | 'takeover_failed' | 'remote_same_root'
  | 'remote_dir_in_use' | 'move_in_progress' | 'cloud_deleted' | 'vault_moving' | 'vault_moved_duplicate'

/** 云端这个库被删了(Extend #146,读到 410):这一条停着、本机文件都在。autoResume = 在蓬洲云回收站里恢复后自己接着跑(自己的库、没清理、不是分库撤销)。 */
export interface CloudDeletedView { at: string; purgeAt: string | null; purging: boolean; purged: boolean; reverted: boolean; autoResume: boolean }

/** 占着这个远端目录的那条绑定(契约 E-17):name = 库文件夹名;可能是停着的那条(停着也占着,只有停止同步才释放)。 */
/** 谁占着这个远端目录(E-17)。bindingId = null、source = 'remotesync':被原来的网盘同步占着(E-19),name 是它本机库的文件夹名,读不出时为空串。 */
export interface RemoteDirHolder { bindingId: string | null; name: string; source?: 'remotesync' }

export type BindingTargetView =
  | { kind: 'penzor'; vaultId: string; vaultName: string | null; placement: BindingPlacement; prefix: string }
  | { kind: 'remote'; targetId: string; backend: string; label: string; dir: string; direction: SyncDirection; conditionalWrites: boolean }

export interface BindingStatusView {
  phase: 'idle' | 'checking' | 'transferring' | 'paused' | 'error'
  lastSyncAt: number | null
  pendingChanges: number
  held: number
  deletesPending: number
  /** 等用户定的文件(decideV1 才有):total = 全部,aside = 其中点过「先放着」的,newcomers = 旧名字被没同步过的内容占了的几问 */
  toDecide?: { total: number; aside: number; newcomers: number }
  failures: number
  error?: string
  /** 有 error 时它是哪一类(Extend 12-09 起):files = 只是有文件在失败退避(那几个在 failures 里);round = 整路级的。老 Extend 不给。 */
  errorScope?: 'files' | 'round'
  errorCode?: string
  errorClass?: 'server' | 'timeout' | 'busy'
  errorQuiet?: boolean
  notice?: 'takeover' | 'needs-choice' | 'needs-card' | 'refused'
  reason?: BindingReason
  /** reason = remote_dir_in_use 时:谁占着这个远端目录(E-17) */
  inUseBy?: RemoteDirHolder
  /** 这条网盘绑定和原来的网盘同步用着同一个去处、旧同步没交给 v2(E-19):照跑,reason 不变,只是一句提示 */
  overlapsLegacy?: { name: string; targetId: string }
  /** reason = cloud_deleted 时的细节(Extend #146) */
  cloudDeleted?: CloudDeletedView
}

export interface BindingView {
  /** 老 Extend 不报告绑定代次。 */
  generation?: number
  id: string
  root: string
  name: string
  target: BindingTargetView
  scope: BindingScope
  enabled: boolean
  paused: boolean
  state: BindingState
  role: BindingRole
  status: BindingStatusView
  takeoverCard?: { adopted: number; filled: number; held: number; revived: number }
  /** state = needs-rename-answer 时:改名前的文件夹名(「你把 X 改成了 Y」)。 */
  renamedFrom?: string
  /** 首轮(新建绑定 / 落盘 / 新加范围 / 接手)还没整轮跑完就一直在;落盘下完 = 它没了(契约 step34 E4-7)。 */
  firstRound?: 'pair' | 'scope' | 'takeover'
  /** 最近跑完的那一轮(这次启动以来;没跑过 = null)。§3.6 的切换条件照它判(E4-7、E4-15)。 */
  lastRound?: LastRoundView | null
  /** 这个库的间隔(新版 Extend,和 get().cadenceV2 一起出现)。 */
  cadence?: BindingCadenceView
}
/** failures = 单文件出错的;skipped = 扫不到的和太大被拒的;held = 等你定的(-1 = 读不出,当有)。三个都是 0 才算这一轮干净(E4-15)。
 *  deferred(Extend 12-09 起)= 传输途中云端 / 本机又变了、留给下一轮的文件数;有它时 Extend 把 completed 记成 false。 */
export interface LastRoundView { startedAt: number; endedAt: number; completed: boolean; failures: number; skipped: number; held: number; deferred?: number; conflicts?: number }

/** 接手 D(旧网盘同步)撞上占用、封着不交还时(H 的 fix/sync-takeover-d-hold):inUseBy = 占着的那条(可能没有);
 *  接手收尾(done / reverted / refused)以后不再带这两项。 */
export type TakeoverHoldReason = 'remote_dir_in_use' | 'remote_dir_nested' | 'primary_exists' | 'root_nested'
export interface TakeoverView { root: string; source: 'entry' | 'content-active' | 'content-off' | 'remotesync'; phase: string; lastError?: string; reason?: BindingReason | TakeoverHoldReason; inUseBy?: RemoteDirHolder }

export interface CloudVaultView {
  id: string
  name: string
  kind: 'own' | 'legacy' | 'default'
  devices: number
  /** 契约 U-1 第 3 条(E 还没给时缺省) */
  deviceNames?: string[]
  files?: number | null
  /** 第 3 步(契约 step34 §3.1):库清单那一项的 id(own / default = vaultId;legacy = `${vaultId}:${prefix}`);老 Extend 不给。 */
  libraryId?: string
  /** legacy 的 content 前缀 `Amadeus/<名字>/` */
  prefix?: string
}

/** Extend 的只读退役账视图。字段不在时沿用旧界面。 */
export interface MirrorRetireView {
  phase: 'detected' | 'clean' | 'sealed' | 'archived' | 'done' | 'blocked'
  reason?: string
  pending?: number
  unconfirmedBytes?: number
  dirRetiredInPlace?: boolean
}

export interface VaultSyncGet {
  version: 2
  mode: VaultSyncMode
  /** 会给 review.decide、收 decide:list / decide:apply。没有 = 旧 Extend,照旧画「拦下了 N 个删除」 */
  decideV1?: true
  /** 这台电脑(E-6 第 2 条):id = 设备登记里的那个,name = 心跳用的名字;兼容模式不给。 */
  device?: { id: string; name: string }
  compatReason?: VaultSyncCompatReason
  /** 默认间隔的旧形状(老 Extend 只有它;新版里自定义值就近落到 5 / 10 / 30 分钟,准的值看 cadenceV2.default)。 */
  cadence: Cadence
  cadenceV2?: VaultSyncCadenceInfo
  scopeIgnorePaths?: true
  bindings: BindingView[]
  /** libraryId(E 已承诺、还没合):Extend 拿服务端 nameKey 对本机文件夹名算出来的那个云端库;不在 = 不知道,null = 清单里没有同名的。
   *  Genesis 不自己按名字配(不抄第三份 vaultNameKey)。 */
  localVaults: Array<{ root: string; name: string; bindingId?: string; libraryId?: string | null }>
  cloudVaults: CloudVaultView[] | null
  serverCaps: { vaults: boolean; realMove: boolean }
  sealed: { agents: true; plugins: true }
  takeover: TakeoverView[]
  recoveryCount: number | null
  recoveryError?: string
  /** 能不能在线打开(E 已承诺、还没合):不为 true = 不画成能点的「在线打开」;不在 = 不知道,照今天。 */
  onlineCapable?: boolean
  /** 镜像退役那本账(E 已承诺、还没合),见 MirrorRetireView。 */
  mirrorRetire?: MirrorRetireView
  /** 卡三「我的资料」那一行:宿主声明了 contentSync.libraryKinds 才带;没有 = 不画这一行。 */
  kinds?: KindsView
}

// ── 卡三:「我的资料」(human 文件夹)接进新同步。形状照 Extend 的 src/core/vaultSync.ts(HumanKindView),两边同改 ──
/** 没在跑的原因;认不得的码按「暂时没在同步」写,不留空。 */
export const HUMAN_REASON_CODES = [
  'legacy_active', 'legacy_unreadable', 'migration_pending', 'b_unreadable', 'server_unsupported', 'root_missing', 'root_changed',
  'root_overlap', 'owner_mismatch', 'generation_changed', 'state_unreadable', 'not_signed_in', 'server_unreachable', 'host_unsupported', 'ledger_lost', 'history_changed',
] as const
export type HumanReason = typeof HUMAN_REASON_CODES[number]
export const HUMAN_PAUSE_CODES = ['root-changed', 'owner-mismatch', 'ledger-lost', 'legacy-paused', 'legacy-review'] as const
export type HumanPause = typeof HUMAN_PAUSE_CODES[number]
export type HumanAction = 'cloud' | 'both' | 'claim' | 'resume'
export type HumanHold = 'base-missing' | 'base-dropped' | 'unmergeable' | 'ticket-pending' | 'settings-ambiguous' | 'settings-changed' | 'history-diverged'
export interface HumanKindView {
  minExtend?: string
  held?: Array<{ path: string; ref: HeldRef; reason: HumanHold; actions: HumanAction[]; canSaveOriginal: boolean }>
  deletes?: { count: number; latched: boolean; token: string; items: Array<{ path: string; side: 'cloud' | 'local' }> } | null
  pauseRef?: HeldRef
  actions?: HumanAction[]
  recovering?: 'cloud' | 'both'
  settingsIssue?: 'settings_unavailable' | 'settings_changed'
  widgetIssue?: 'widget_intents_unreadable'
  id: 'kind-human'
  /** running = 在跑;off = 用户关着(只留这台);paused = 整库暂停(paused 写原因);waiting = 没在跑,看 reason。 */
  state: 'running' | 'off' | 'paused' | 'waiting'
  reason?: HumanReason | (string & {})
  paused?: HumanPause | (string & {})
  ask?: 'partial' | 'unknown-off'
  /** 固定位置(只显示)。 */
  root: string | null
  status: Pick<BindingStatusView, 'phase' | 'lastSyncAt' | 'pendingChanges' | 'failures' | 'error' | 'errorScope' | 'errorQuiet' | 'errorCode' | 'errorClass'> & { held: number }
  lastRound: LastRoundView | null
  cadence: BindingCadenceView
  /** 云端承载不是我们的、这一轮没碰的份数;其中被老版本按索引改过名的份数。 */
  skippedOther: number
  renamedByOld: number
}
export interface KindsView { human?: HumanKindView }

export type ResolveCandidate = { kind: 'own'; vaultId: string; name: string } | { kind: 'legacy'; vaultId: string; prefix: string; name?: string }
export interface ResolveNameResult { candidates: ResolveCandidate[]; error?: 'reserved' | 'server_unsupported' | 'invalid_name' }

/** 按文件夹名新建一个蓬洲云库(名字 = 库文件夹名;apply 时才建,撞名回 stale,重新 preview 回 name_exists)。契约 U-1 第 1 条,E 已做。 */
/** 按文件夹名新建(契约 U-1 第 1 条;E 3164e7c 起认 `{kind:'new'}`,name 不给 = 文件夹名,给了须同一个名字键否则 name_mismatch)。 */
export type CreateCandidate = { kind: 'new'; name?: string }
export const CREATE_CANDIDATE: CreateCandidate = { kind: 'new' }
/** candidate 缺 = 沿用已有绑定的去处(改范围)。 */
export type PreviewTarget =
  | { kind: 'penzor'; candidate?: ResolveCandidate | CreateCandidate }
  | { kind: 'remote'; targetId: string; dir?: string; direction?: SyncDirection }
export interface VaultSyncPreviewArgs { root: string; target: PreviewTarget; scope: BindingScope; bindingId?: string }
export interface VaultSyncPreview {
  token: string
  generation: string
  expiresAt: number
  match: 'none' | 'own' | 'legacy'
  same: number
  onlyLocal: number
  onlyRemote: number
  differ: Array<{ path: string; newer: 'local' | 'remote' | null }>
  tooLarge: Array<{ path: string; size: number; maxBytes: number }>
}
export interface VaultSyncApplyArgs { token: string; generation: string; onDiffer: 'newer' | 'hold' }

export interface HeldRef { bindingId: string; path: string; generation: string }
export type HeldAction = 'local' | 'cloud' | 'both' | 'newer'
/** E-11 第 3 条:newer 判不出的照旧放着,算进 cannotDecide。 */
export interface VaultSyncResolveAllResult { resolved: number; cannotDecide: number; stale: number; failed: number; recoveryEventIds: string[] }

export type HumanOriginal = { eventId: string } | { ref: HeldRef }
export type HumanRecoveryArgs =
  | { eventId: string; action: 'view' | 'recoverRows' }
  | (HumanOriginal & { action: 'saveOriginal'; destination: string })
export type HumanRecoveryResult =
  | { path: string; text: string }
  | { path: string; restored: number; skipped: number }
  | { path: string; saved: true }
export interface RecoveryEventView {
  eventId: string
  bindingId: string
  target: string
  path: string
  side: 'cloud' | 'local'
  hash: string
  size: number
  at: number
  reason: 'held-resolve' | 'pair-newer' | 'local-delete' | 'first-contact' | 'conflict' | 'use-cloud' | 'merge-both' | 'legacy-held'
  actions?: Array<HumanRecoveryArgs['action']>
}

// ── 移走 / 找不到 / 云端没有的文件(review.decide)。形状照 Extend 的 src/core/vaultSync.ts,两边同改 ──
export type DecideAction = 'follow' | 'keepLocal' | 'notSame' | 'later' | 'bringBack' | 'deleteCloud' | 'reupload' | 'deleteLocal' | 'sync' | 'skip'
export type DecideFailCode = 'occupied' | 'changed' | 'target_taken' | 'rejected' | 'failed'
/** 跟不过去的原因 */
export type FollowBlock = 'target_taken' | 'target_excluded' | 'target_unready' | 'scope_locked' | 'server_old'
export type DecideTarget =
  | { block: 'moved'; groupId: string; set: 'sure' | 'maybe' }
  | { block: 'missing' }
  | { block: 'cloudGone' }
  | { block: 'newcomer'; id: string }

export interface DecideItem {
  /** 原位置,相对库根 */
  path: string
  /** 新位置,只有「移走了」的有 */
  to?: string
  /** 原位置现在是别的文件 */
  occupied?: true
  aside?: true
}

/** 能用一个动作一起决定的一批文件。 */
export interface DecideSet {
  count: number
  /** 其中点过「先放着」的 */
  aside: number
  /** 代表用户看到的这份名单;list 和 apply 都要带,对不上回 list_changed */
  token: string
  /** 前 5 条 */
  sample: DecideItem[]
  working?: { decisionId: string; action: DecideAction; done: number; total: number }
  failed?: { action: DecideAction; count: number; items: Array<{ path: string; code: DecideFailCode }> }
}

export interface MovedGroup {
  id: string
  kind: 'file' | 'page' | 'folder'
  from: string
  to: string
  /** 认得准的 */
  sure: DecideSet | null
  /** 名字和位置对得上、正文变过的 */
  maybe: DecideSet | null
  /** alsoAdds = 跟过去以后会顺带开始同步的、以前没同步过的文件数 */
  follow: { ok: true; scope: 'same' | 'rename' | 'add'; alsoAdds: number } | { ok: false; reason: FollowBlock }
}

/** latched = 删除保护闩着;可能 count 0 而仍闩着。 */
export interface MissingBlock extends DecideSet { occupied: number; latched: boolean }

/** 旧名字被一篇没同步过的内容占了。 */
export interface Newcomer { id: string; path: string; kind: 'file' | 'page' | 'folder'; files: number; token: string; movedTo: string }

export interface DecideResult {
  decisionId: string
  target: DecideTarget
  action: DecideAction
  done: number
  /** done 里重新传了正文的 */
  reuploaded: number
  skipped: number
  failed: number
  items: Array<{ path: string; code: DecideFailCode }>
  finishedAt: number
}

export interface DecideView {
  moved: MovedGroup[]
  movedTotal: number
  missing: MissingBlock | null
  cloudGone: DecideSet | null
  newcomers: Newcomer[]
  newcomersTotal: number
  /** 新的在前,只在引擎内存里 */
  results: DecideResult[]
  followed: FollowedMove[]
}

export interface DecideListOk { ok: true; total: number; items: DecideItem[]; next: number | null }
/** 收下了,不是做完了:真正的动作在后面的同步轮里,进度看 working,结果看 results。 */
export interface DecideApplyOk { ok: true; decisionId: string; accepted: number; skipped: number; skippedItems: Array<{ path: string; reason: 'occupied' }> }

/** 只读状态(vaultsync:status):一个绑定一条。 */
export interface VaultSyncStatus {
  mode: VaultSyncMode
  /** 同 get().decideV1 */
  decideV1?: true
  compatReason?: VaultSyncCompatReason
  bindings: Array<Pick<BindingView, 'id' | 'root' | 'name' | 'target' | 'scope' | 'state' | 'status' | 'firstRound' | 'lastRound'> & { enabled?: boolean; paused?: boolean; role?: BindingRole }>
  mirrorRetire?: MirrorRetireView
  /** 同 get().kinds(Extend 的状态推送也带):「我的资料」那一行优先用它,同步一轮后不用等下一次 get()。 */
  kinds?: KindsView
}

// ── 第 3 步 E3:云端库清单(契约 step34 §3.1;Extend core/vaultSync.ts LibraryInfo 起照抄)──
export interface LibraryInfo {
  /** own / default = vaultId;legacy = `${vaultId}:${prefix}` */
  id: string
  kind: 'default' | 'own' | 'legacy'
  vaultId: string
  /** content 前缀:'Amadeus/' 或原位置库的 `Amadeus/<名字>/` */
  prefix: string
  /** 默认库回 'My Vault'(界面显示「云端笔记 / Cloud notes」) */
  name: string
  /** 服务端算的名字键;默认库 null */
  nameKey: string | null
  files: number
  bytes: number
  updatedAt: string | null
  devices: Array<{ deviceId: string; name: string; scope: 'all' | 'some'; lastSyncAt: string | null; caps: string[]; clientVersion: string | null }>
  markerDevices?: Array<{ id: string; name: string; since?: string; superseded?: boolean }> | null
  protectedRoot?: boolean
  deleted?: { at: string; purgeAt: string; purging?: true }
  splitFrom?: { splitId: string; vaultId: string; prefix: string; at: string; deleteBlocked?: Array<{ code: string; detail: string; items?: unknown[] }> }
}
export interface LibraryList { generatedAt: string; libraries: LibraryInfo[] }
/** 读失败 ≠ 空:libraries_cache_unreadable / not_fetched / server_unsupported / not_signed_in(client 把它们归成失败)。 */
export type LibrariesError = 'libraries_cache_unreadable' | 'not_fetched' | 'server_unsupported' | 'not_signed_in'
/** stale = 最近一次取失败了,回的是之前那份(离线 / 冷启动只有盘上那份)。 */
export interface LibrariesValue { list: LibraryList; fetchedAt: number; stale: boolean }

// ── 第 4 步(契约 step34「实现期修订 · E4」;Extend core/vaultSync.ts 照抄)──
export type DownloadError =
  | 'library_not_found' | 'server_unsupported' | 'offline' | 'not_signed_in' | 'name_mismatch' | 'already_local' | 'not_a_directory' | 'root_unreadable'
  | 'parent_missing' | 'root_missing' | 'insufficient_space' | 'root_nested' | 'primary_exists' | 'mirror_root' | 'folder_target_nested' | 'entry_sync_active'
  | 'vault_list_unreadable' | 'default_unsupported' | 'legacy_remote_same_root'
  /** 原来的内容同步(蓬洲云里的「同步」)还管着这个位置,或它的记录读不出来(Extend localAdmission)。 */
  | 'content_sync_active'
/** already_local 带这台那份的 root(在同步的话还有 bindingId);insufficient_space 带 bytes / freeBytes。 */
export type DownloadFailure = { ok: false; error: DownloadError; root?: string; bindingId?: string; bytes?: number; freeBytes?: number }
export interface DownloadCheckArgs { libraryId: string; parent: string }
/** state:root 不存在(宿主要建)/ 空的 / 非空(同一个库,下载会先出汇总卡)。freeBytes 读不出 = null(不挡)。 */
export type DownloadCheckOk = { ok: true; root: string; name: string; kind: 'own' | 'legacy' | 'default'; files: number; bytes: number; freeBytes: number | null; state: 'new' | 'empty' | 'nonempty' }
export type DownloadCheckResult = DownloadCheckOk | DownloadFailure
export interface DownloadArgs { libraryId: string; root: string }
export type DownloadOk = { ok: true; bindingId: string } | { ok: true; next: 'preview'; preview: VaultSyncPreviewArgs }
export type DownloadResult = DownloadOk | DownloadFailure
export interface CreateArgs { root: string; expectedAccountId?: string }
export type CreateError =
  | 'name_exists' | 'already_bound' | 'reserved' | 'invalid_name' | 'server_unsupported' | 'offline' | 'not_signed_in' | 'root_missing' | 'not_a_directory'
  | 'root_nested' | 'primary_exists' | 'mirror_root' | 'folder_target_nested' | 'entry_sync_active' | 'already_local' | 'legacy_remote_same_root' | 'account_changed'
export type CreateOk = { ok: true; bindingId: string }
export type CreateResult = CreateOk
  | { ok: false; error: 'name_exists'; libraryId?: string } | { ok: false; error: 'already_bound'; bindingId: string }
  | { ok: false; error: Exclude<CreateError, 'name_exists' | 'already_bound'> }
export interface UnbindArgs {
  bindingId: string
  syncFirst?: boolean
  expectedTarget?: Pick<Extract<BindingTargetView, { kind: 'penzor' }>, 'vaultId' | 'prefix'>
  expectedGeneration?: number
}
export type UnbindError = 'pending' | 'takeover_in_progress' | 'binding_not_found' | 'binding_not_running' | 'local_pending' | 'move_in_progress' | 'binding_changed'
export type UnbindOk = { ok: true; root: string }
/** pending(只在 syncFirst 时):跑完一轮还有剩的,什么都没停;local_pending:绑定已停用、意图留着,下次启动接着做完。 */
export type UnbindResult = UnbindOk
  | { ok: false; error: 'pending'; pending: number; held: number; failures: number }
  | { ok: false; error: Exclude<UnbindError, 'pending'> }

// ── 分享 / 发布用的云端位置(Extend core/vaultSync.ts ShareTargetRequest 起照抄)──
/** sync = 在主进程里跑完一轮同步再查;不带就只读同步账。 */
export interface ShareTargetRequest { root: string; path: string; sync?: boolean }
export type ShareTargetStop = 'not-synced' | 'remote' | 'stopped' | 'syncing' | 'held'
/** path 是服务端路径。fileId = null:在同步范围里、还没有传上去,只在不带 sync 时出现。 */
export type ShareTargetResult =
  | { state: 'ready'; vaultId: string; path: string; fileId: string | null }
  | { state: ShareTargetStop }
