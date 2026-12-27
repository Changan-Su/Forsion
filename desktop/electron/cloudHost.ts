/**
 * 内置捆绑包的主进程半身(2026-09-27,首例 Forsion Extend):桌面插件宿主只求值渲染层 main.js、引擎只装 tangu-plugins/,
 * 主进程从来没有插件装载器。云端账号那些 IPC 处理器要搬出公开仓,就得有这一条:清单(builtinBundles.json)里
 * 带 `desktop` 的包,播种后由这里 import 它的入口,把宿主接缝 CloudHost 递过去,入口自己 handle 通道。
 *
 * 信任闸(缺一不装):清单白名单(市场装的包永远没有 desktop 字段)→ 已装那份的 manifest id 等于清单 id →
 * gatePluginManifest(apiVersion / minAppVersion)→ 包内 SIGNATURE 用清单里钉的公钥核过且覆盖入口文件(bundleSignature.ts)。
 * 装的是 activeBundleDir(已装副本优先,同权限引导跑 setup-helper 的口径):npm 更新换上的新版就在那里。
 * 入口缺席 / 验签失败 = 这台机器没有云端账号面:preload 按 `cloud:present` 删键,渲染层门控自动隐藏,不报错。
 *
 * ponytail: 只在启动时装一次,没有卸载 / 热重载 —— 更新本来就是下次启动生效(播种是唯一写点)。
 */
import type { IpcMainInvokeEvent } from 'electron'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gatePluginManifest } from '@amadeus-shared/ipc'
import { activeBundleDir, readManifest, type BuiltinSource } from './builtinPlugins'
import { verifyBundleSignature } from './bundleSignature'
import type { RemoteBackendFactory } from './remotesync/backends'
import type { Creds, ExternalCredsChange } from './accountCore'
import type { AmadeusSyncFactory } from './amadeus/cloudSeam'
import type { UnitHubFactory } from './unitHubSeam'
import type { QuitGuardFn } from './quitGuard'
import type { FlushHook } from './contentSyncFlush'

/** 验签必须覆盖的文件:入口本身,以及决定 id / 版本 / 门禁的 manifest(否则改一改未签的 minAppVersion 就能改装载判断)。 */
export const signedEssentials = (entry: string): string[] => [entry, 'manifest.json']

/** Genesis 主进程给内置包主进程半身的接缝。Forsion-Extend 仓 src/desktop/host.d.ts 是它的镜像,两边同改。
 *  入口是从一次性临时文件跑起来的(见下),所以它必须是自包含单文件:`import.meta.url` 相对的邻居文件不存在,设计如此。 */
export interface CloudHost {
  contentSync?: {
    roots(): Promise<Array<{prefix:string;root:string}>>
    claim(owned:boolean,expectedAccount?:string): Promise<void>
    changed(expectedAccount?:string): Promise<void>
    merge(path:string,ours:string,base:string|null,theirs:string): {content:string;conflict:boolean;details?:import('../../tangu-agent/src/contracts/dbRowMerge').DbMergeDetails}|null
    /** 11-10 起:merge() 按自己规则合并的可选族(contentSyncHost.CONTENT_MERGE_FAMILIES,现在是 ['settings'])。老宿主没有 → Extend 不碰这些族。 */
    mergeFamilies?: readonly string[]
    settingsPartition?: 'account'
    withWriteLock(path:string|string[],commit:()=>void): Promise<void>
    trash(path:string): Promise<void>
    /** 2.13.8 起:Agent 文件夹(agents/、human/)的墓碑投影与旧同步影子(contentSyncHost.agentContentHooks)。老宿主没有 → 没有投影、没有基线。 */
    agentFiles?: {
      prepare(): Promise<void>
      baseline(path:string): Promise<import('./contentSyncHost').AgentFileBaseline|null>
      /** 12-09 起(可选,卡三 §6.4 / §10.2a):B 的两份影子严格读,只回 {seq, hash, pending}(contentSyncHost.HumanShadowVersions)。
       *  scope 不是当前账号的 → settings 为 null;任一份读坏抛 shadow_unreadable:human / shadow_unreadable:settings。老宿主没有 → 不迁。 */
      shadowVersions?(scope:string): Promise<import('./contentSyncHost').HumanShadowVersions>
      /** 12-09 起(可选,卡三 §6.1 D5):B 的同意,存着的值(不看 owner 位)。master null = 总闸没设过;读不出抛 consent_unreadable。 */
      humanConsent?(scope:string): Promise<{master:boolean|null;agentShared:boolean}>
      /** 12-09 起(可选,卡三 §3):小组件数据的删除意图(id = 'WidgetData/<id>')。读不懂抛 widget_intents_unreadable。 */
      widgetPurgeIntents?(): Promise<Array<{id:string;at:number}>>
    }
    /** 12-09 起(可选,卡三 §5 D8):在写锁下把合并换掉的格逐条放回。account 给了要等于当前账号。 */
    recoverRowsCapabilities?: { expectSettingsIdentity: true }
    recoverRows?(o:import('./contentSyncHost').HumanRecoveryRequest): Promise<{restored:number;skipped:number}>
    /** 12-09 起(可选,卡三 §10.2a):小组件数据的删除意图;同 agentFiles.widgetPurgeIntents。 */
    widgetPurgeIntents?(): Promise<Array<{id:string;at:number}>>
    /** 卡三起:宿主声明交给 Extend 新同步的库(现在是 ['human'],即「我的资料」)。老宿主没有 → Extend 不接手 human/。 */
    libraryKinds?: readonly string[]
    /** 12-09 起(可选,卡三 §7 D7):发布 Human 库之前记下最低能跟上的 Extend 版本;之后低于它的 Extend 拿到的 roots() 为空、claim / changed 被拒。 */
    retireLegacyHuman?(o:{minExtend:string}): Promise<void>
    /** 智库同步第 2 步起(可选):按库根的认领(契约 §3.7、实现期修订 H-1 第 5 条;contentSyncHost.contentSyncOwnershipV2)。
     *  有它 → 新 Extend 不再调 claim / changed;老宿主没有 → Extend 进兼容模式。claim / changed 原样留给老 Extend。 */
    ownership?: {
      /** 只读。全局认领时在内存中合并全部旧条目根、镜像停。保留 V2 的 human 归属和代次,无 V2 时归 content。读不了就抛。 */
      get(account:string): Promise<SyncOwnership>
      /** 先撤后给、读回核对、失败回滚再抛;human 没变不碰引擎;保留盘上的 mirror:'off'、mirrorRetired 和交接代次,最后按新遮罩重建旧引擎。 */
      set(o:SyncOwnership,account:string): Promise<void>
      /** 在账号配置写队列里严格复核退役前提，落盘前检查 canCommit，只改退役位，出队后重启旧引擎。
       *  前提不满足回 false，配置读失败抛错。 */
      patchMirrorRetired?(account: string, patch: import('./amadeus/settings').MirrorRetirementPatch, canCommit: () => boolean): Promise<boolean>
      /** 只通知「新同步动过盘」,不写 owner(替代老 changed())。 */
      touched(account:string): Promise<void>
      /** 12-09 起(可选,卡三 §6.2 / §10.2a):把 human 交给新同步的 Human 库。每次都写引擎那位和 V2(代次 +1)并读回,不中止旧通道在途的请求、不跑镜像;
       *  drained 为 false 时旧通道仍有轮次未结束,须重试交接。uncertain = 旧通道发出了写云请求、影子没跟上的 human/… 路径(按「两边都动过」处理)。
       *  读回对不上 / 回包丢了就抛。get() 从此带 humanGeneration。 */
      handoverHuman?(account:string): Promise<{generation:number;uncertain:string[];drained:boolean}>
    }
    /** 智库同步第 3 步起(可选,H3 定稿第 1 节;contentSyncHost.MIRROR_RETIRE):宿主认 Ownership.mirrorRetired(只停镜像)。
     *  退役位只经 patchMirrorRetired 写。get 只在退役时带 mirrorRetired:true;遮罩给旧引擎 cloudSync.mirror:false、enabled 不动。 */
    mirrorRetire?: { readonly version: 1 }
    /** 12-13 起(可选):旧同步退役交接(legacyCutoverHost)。allowNewTransactions:false = 本版只恢复 / 续做已有事务,不新建。
     *  宿主 reserve / begin 也按同一个值拒新 txId。pending(account) 列出该账号未提交的事务(含只有 Q 预留、没有交接记录的)。
     *  engine:local = 本机托管引擎;external = 外部 tangu-server,宿主拒 begin / drain / commit(没有离线交接)。
     *  read 带实时 ownerRevision(未知 = null),begin 的 expectedOwnerRevision 原样转给 Tangu,不等抛 owner-revision-mismatch。
     *  Forsion-Extend 仓 src/desktop/host.d.ts 是镜像,两边同改。 */
    legacyCutover?: {
      protocol: 1
      allowNewTransactions: boolean
      readonly engine: import('./legacyCutoverHost').LegacyCutoverEngine
      /** Strict W03 facts for the active account and its existing reservation. */
      retirementFacts?(txId: string, account: string): Promise<import('./legacyRetirementFacts').RetirementFacts>
    } & Pick<import('./legacyCutoverHost').LegacyCutoverHost,'reserve'|'begin'|'pending'|'drain'|'commit'|'release'|'read'|'exitProof'|'revision'>
  }
  /** 智库同步第 2 步起(可选):「同步到哪」(契约 §3.4、§3.8 D、实现期修订 H-1 第 1–4 条;syncTargets.ts)。凭据留在宿主,Extend 只拿句柄。 */
  syncTargets?: import('./syncTargets').SyncTargetsSeam
  /** 智库同步第 3 步起(可选,H3 定稿第 2 节):在主窗里打开一个在线库。ref 由 Extend 用自己的库清单解析好,宿主不查服务器。
   *  宿主核账号、聚焦主窗、发 amadeus:open-online,等主窗那份文档用同一个 ref + 同一个 requestId 调 amadeus:active-vault:set(≤ 30 秒)才 resolve。
   *  失败抛固定码:invalid_ref / account_changed / no_main_window / renderer_unsupported / switch_failed / switch_timeout。老宿主没有 → 不画「在线打开」。 */
  openLibrary?(ref: import('@amadeus-shared/ipc').OnlineVaultRef): Promise<void>
  /** 同步读:主窗渲染层报过 amadeus:online-capable(装好了转发壳)。U3a 之前恒为 false。 */
  canOpenOnline?(): boolean
  /** 当前账号的云端基址(无尾斜杠)与 token(空串=未登录)。token 只在主进程流转,绝不下发渲染层。 */
  getCloud(): Promise<{ base: string; token: string; routeFetch?: (url: string, init: RequestInit) => Promise<Response> }>
  serviceRoutesReady?(): void
  vaultRoutePreference?(): Promise<'auto' | 'direct' | 'hk'>
  /** 等价 ipcMain.handle;宿主记下通道名,preload 据此只保留有人接的桥键(cloud:present)。 */
  handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown): void
  openExternal(url: string): Promise<void>
  isTrustedSender(e: IpcMainInvokeEvent): boolean
  log(message: string): void
  // ── 0.2 起(Forsion Connect 用)。新成员一律只增不改:Extend 用 hasXxxHost 探测,老宿主缺了就跳过那一块并 log ──
  /** Coding Space 项目根(~/Forsion/Project;dev = ~/Forsion-Dev/Project)。 */
  projectsRoot(): string
  /** 2.13.8 起(可选):realDir(调用方已 realpath)是不是本机「原地加入造物」登记过、此刻目录身份还对得上的外部造物。
   *  connect:publish 据此放行 projectsRoot 之外的造物;老宿主没有 → Extend 照旧只认 projectsRoot。读登记表失败 = false(按拒绝)。 */
  isAdoptedCreation?(realDir: string): boolean
  /** 与预览完全相同的转译器(发布产物 = 预览所见);不能转译的扩展名返回 null。 */
  transpileForServe(code: string, ext: string, filePath?: string): string | null
  /** 预览服务器的 MIME 表(按小写扩展名,含点);未知返回 undefined。 */
  mimeOf(ext: string): string | undefined
  /** codePreview 本地服务器的 Forsion 挂钩:/forsion-connect.js 的 SDK 源码 + /__forsion/* 的云端代理。 */
  setPreviewHooks(h: { sdkJs?: string; proxy?: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }): void
  // ── 0.3 起(penzor 远程同步后端 / 账号核心用)──
  /** auth.json **原样**同步读(空串 = 没有),不做 DEFAULT_CLOUD_URL 回落:身份、基线指纹、镜像目录都从这里推,
   *  getCloud() 的回落会把「没登录」凭空造成一个账号。 */
  readCreds(): { cloudUrl: string; token: string }
  /** 当前账号身份(shared/forsionAccount.ts 的 forsionAccountId(readCreds()));未登录 / 拿不到 = null。
   *  ⚠️必须和 Extend 的 forsionAccountId(src/core/account.ts)是同一个算法:`${cloud origin + path,去掉尾斜杠}::${userId}`
   *  (origin 小写、去缺省端口;userId 取 JWT 的 userId ?? sub)。Extend 的云端库清单用它自己读凭据算出的账号 id 和这里比,
   *  对不上就一直不发请求(契约 step34 E3L-4);在线库 activeVault.account = sha256(这个串)也靠它。
   *  改这里之前先改两边的 forsionAccountId,shared/forsionAccount.test.ts 的「pinned vectors」钉着串的样子。 */
  accountId(): string | null
  /** 远程同步(设置 → 同步 → 本地库远程同步)注册一个外置后端(remotesync/backends.ts);remotesync:get 会把 kind 报给渲染层。 */
  registerRemoteSyncBackend(kind: string, factory: RemoteBackendFactory): void
  // ── 0.3 起(账号核心:auth:* 通道住在 Extend,编排在 accountCore.ts)──
  /** Forsion 家目录(auth.json / auth-accounts.json 所在;dev = ~/.forsion-dev)。 */
  homeDir(): string
  appVersion(): string
  /** 向全部窗口 webContents.send。 */
  broadcast(channel: string, payload: unknown): void
  /** managed 变体的引擎状态(auth:status 的 backendState 轴);external / 无 agent 后端 = null。 */
  accountBackendState(): Promise<string | null>
  /** 账号变更串行队列;commit / clear 不自带排队,调用方用它包一层(与今天 runAuthTransition(…withPreparedAccount) 同构)。 */
  accountTransition<T>(fn: () => Promise<T>): Promise<T>
  /** 换成这份凭据:握手 → 停同步 → 写 cloudUrl → 写 auth.json → 引擎重启 → 设备互联 → 起同步 → 广播 auth:changed。assertCurrent 抛错即中止;
   *  onCommitPoint 在最后一次 assertCurrent 通过、写 auth.json 之前同步调一次(Extend 的记账 / 忘账号 / 清缓存 / 发吊销都放这里,握手失败一样不发生)。 */
  accountCommit(creds: Creds, assertCurrent?: () => void, onCommitPoint?: () => void): Promise<void>
  /** 清 token(保留 cloudUrl / model),链同上;不做任何 HTTP(服务端吊销由调用方在 onCommitPoint 里自己发)。 */
  accountClear(assertCurrent?: () => void, onCommitPoint?: () => void): Promise<void>
  /** 只换 auth.json 不重启(滑动续期),并同步 watcher 的去重快照。 */
  writeCreds(patch: Partial<Creds>): void
  /** auth.json 被别的来源改了(终端 tangu login / logout、手改):watcher 在走传播链之前先调它。 */
  onExternalCredsChange(cb: (change: ExternalCredsChange) => void): void
  /** 登记滑动续期实现;宿主启动时(4s 封顶,排在引擎启动之前)与之后每 24h 调一次。 */
  setTokenRefresher(fn: (timeoutMs?: number) => Promise<void>): void
  // ── 0.4 起(Amadeus 云同步 + collab:引擎与 11 个通道住在 Extend,宿主在 registerAmadeusIpc 里 vault 建好后调工厂)──
  setAmadeusSyncFactory(factory: AmadeusSyncFactory): void
  // ── 0.6 起(设备互联的云端通道:隧道 + caps 上报 + units:* 名册四通道住在 Extend;宿主每次 doRefreshUnitHost 重建设备互联时调工厂)──
  setUnitHubFactory(factory: UnitHubFactory): void
  // ── 0.8.2 之后(诊断数据的运行日志:用户打开「上传诊断数据」后,Extend 的 diagnostics.ts 把它带进快照)──
  /** 引擎进程的状态与 stdout/stderr 环形缓冲(backendManager:最近 LOG_CAP 行,App 重启即清)。没有托管的引擎(external / 无 agent 后端)= state null、lines 空。 */
  diagnosticLogs(): { engine: { state: string | null; lastError: string | null; lines: string[] } }
  // ── 2.15.3 起(可选):本机 Agent 健康检测(引擎 GET /agent/agent-health;形状 = tangu-agent contracts/agentHealth.ts 的 AgentHealthReport)──
  /** 引擎算好的一份;没有托管引擎 / 引擎没就绪 / 超时 / 引擎太老没有这个口 = null。Extend 拿它做状态码上报和诊断快照。 */
  agentHealth?(): Promise<unknown | null>

  /** 本机引擎诊断汇总。旧宿主、独立 Unit 和不允许账号同步的桌面宿主不提供此成员。
   *  sections 用逗号分隔。ok 保留各段的读取错误，只有完整且未超限的 404 才返回 missing。
   *  允许账号同步但不带引擎的桌面产品仍提供此成员，调用返回 failed。
   *  超过 10 秒总时限、正文超过 16 MiB 或其他读取失败也返回 failed，表示结果未知。 */
  engineDiagnostics?: import('./engineDiagnostics').EngineDiagnostics

  // ── 可选:后台下发的卜算子设置。Extend 取回后交给引擎,再读回生效情况报给后台(museControlHost.ts)──
  /** 老宿主没有 → Extend 报 unsupported,不改 config.json。 */
  museControl?(): import('./museControlHost').MuseControlHost | null
  // ── 0.10 起(蓬洲云传输队列):退出前问一次 ──
  /** 登记一条「还有事没做完」的判断:返回非 null 时宿主在退出前弹「退出 / 取消」(文案用它给的,按钮宿主翻)。
   *  locale = 主进程当前的界面语言(mainI18n)。返回退订。见 electron/quitGuard.ts。 */
  addQuitGuard(fn: QuitGuardFn): () => void
  // ── 2.13.8 起(新同步频率 F2):切走窗口 1 秒后 / 合盖前 / 退出前叫一次,让还在静默期里的改动立刻推。见 electron/contentSyncFlush.ts ──
  /** 返回 promise = 有东西在推,宿主退出前最多等 5 秒;不返回 = 没有要推的。返回退订。 */
  addFlushHook(fn: FlushHook): () => void
  // ── 智库同步第 2 步起(可选):退出门禁(契约 §3.10、实现期修订 H-1 第 6 条;electron/syncQuitGate.ts)──
  /** 登记一个退出检查:叫引擎扫一遍,回 synced / pending / failed。宿主在不可逆清理之前问;没人登记 = 退出链照旧。返回退订。 */
  addQuitCheck?(fn: import('./syncQuitGate').QuitCheckFn): () => void
  // ── 2.13.8 起(帮助改进 Forsion:契约 docs/ToBeImproved/默认数据采集方案_2026-10-28/contract.md §3;实现在 telemetryHost.ts)──
  /** 匿名遥测的宿主那一半(2.13.8 起)。宿主只采集、转发,自己不存、不发;发不发、开没开由 Extend 定。 */
  /** 智库同步第 1 步起(可选):每轮同步交一行记录(形状 = shared/vaultSync.ts 的 SyncRoundRecord;同一 id 再交 = 覆盖那一行)。
   *  account 不给 = 当前账号。老宿主没有 → Extend 不记。 */
  syncRecords?: import('../shared/vaultSync').SyncRecordSink
  telemetry?: {
    /** 订阅宿主事件。首个订阅者到来之前宿主最多缓存 50 条(启动早期的崩溃 / 启动耗时),订阅时一次性回放;返回退订。 */
    subscribe(cb: (ev: HostTelemetryEvent) => void): () => void
    /** 本次启动的会话 id(uuid,每次启动换)。 */
    readonly sessionId: string
    /** 只有正式打包版且不是台架(TANGU_HARNESS_QUIET / FORSION_TELEMETRY=off)才为 true;false → Extend 一条都不发。
     *  联调时 FORSION_TELEMETRY=force 让 dev 版也为 true。 */
    readonly packaged: boolean
    /** 信封用:更新通道;Tangu 引擎版本(拿不到给 null)。 */
    channel(): 'stable' | 'beta'
    coreVersion(): string | null
  }
}
/** CloudHost.telemetry 递出的一条宿主事件;props 字段名按白名单 telemetry-schema.json。
 *  v1(2.13.8):crash / perf / feature。v2(契约 §9):加插件安装 / 前置 / 生命周期 / 激活、更新、首启引导、上手提示、命令使用、
 *  计数增量(app_counts)。老 Extend 不认的事件按它自己的白名单丢,宿主照发。 */
export type HostTelemetryEvent = {
  event: 'crash' | 'perf' | 'feature' | 'plugin_install' | 'plugin_deps' | 'plugin_lifecycle' | 'plugin_load'
       | 'update' | 'onboarding' | 'guide_tip' | 'command_use' | 'app_counts'
       // v3(契约 §19):额度提示计数(按小时、按入口)、插件清单(每 UTC 日、每插件一条)、按模型的计数(按小时)、首次运行(每台一次)
       | 'quota_prompt' | 'plugin_inventory' | 'model_feedback' | 'first_run'
  ts: string; props: Record<string, unknown>
}
/** 契约 §3.7 的 Ownership(宿主落盘在 amadeus-config 账号下的 syncOwnershipV2)。 */
export type SyncOwnership = import('./amadeus/settings').SyncOwnershipV2
export type RegisterCloud = (host: CloudHost) => void | Promise<void>

export interface LoadDesktopEntriesOpts {
  pluginsRoot: string
  sources: readonly BuiltinSource[]
  appVersion: string
  host: CloudHost
  /** 验过的入口字节先写进这里的一次性私有临时目录再 import(见下);主进程给 app.getPath('userData')。 */
  tempRoot: string
  /** 测试注入;缺省 import(file://)。 */
  importer?: (file: string) => Promise<Record<string, unknown>>
  /** 卡三 §7:这份验签通过、马上要 register 的包是哪个版本(register 之前调;装不上的不调)。宿主据此放最低版本闸。 */
  beforeRegister?: (id: string, version: string) => void
  log?: (m: string) => void
}

/** 装载清单里带 desktop 的包的主进程入口。返回装成的 manifest id。逐包吞错,只进 log。 */
export async function loadBuiltinDesktopEntries(o: LoadDesktopEntriesOpts): Promise<string[]> {
  const log = o.log ?? ((m: string) => console.log(m))
  const importer = o.importer ?? ((file: string) => import(pathToFileURL(file).href) as Promise<Record<string, unknown>>)
  const loaded: string[] = []
  for (const source of o.sources) {
    if (!source.desktop) continue
    try {
      // 已装副本优先;它验不过(用户目录里被改过)就退回随包那份 —— 用户可写目录里的东西只能升级、不能让云端面消失。
      const active = await activeBundleDir(o.pluginsRoot, source.dir)
      const candidates = active === source.dir ? [active] : [active, source.dir]
      let dir: string | null = null
      let manifest: Awaited<ReturnType<typeof readManifest>> = null
      let digests: Record<string, string> = {}
      for (const candidate of candidates) {
        const m = await readManifest(candidate)
        if (!m || m.id !== source.id) {
          log(`[cloud-host] ${source.pkg}:${candidate} 的 manifest ${m ? `id=${m.id}` : '缺失'},跳过这份`)
          continue
        }
        const gate = gatePluginManifest(m, o.appVersion)
        if (gate) {
          log(`[cloud-host] ${m.id}@${m.version} 需要${gate === 'minApp' ? `宿主 ≥ ${String(m.minAppVersion)}` : '另一版插件 API'},跳过这份`)
          continue
        }
        const verdict = await verifyBundleSignature(candidate, source.desktop.signingKey, signedEssentials(source.desktop.entry))
        if (!verdict.ok) {
          log(`[cloud-host] ${m.id}@${m.version} 验签失败(${candidate}):${verdict.reason}`)
          continue
        }
        dir = candidate
        manifest = m
        digests = verdict.digests
        break
      }
      if (!dir || !manifest) {
        log(`[cloud-host] ${source.pkg} 没有可装载的副本,这台机器没有云端账号面`)
        continue
      }
      // 执行的必须是验过的那份字节:已装目录可写,「验签读一遍、import 再读一遍」中间被换掉就等于没验。
      // 所以读进内存 → 对着签名表再核一次这份字节 → 写进一次性私有临时目录 → import 那个文件 → 删。
      const entryRel = source.desktop.entry
      const bytes = await fs.readFile(path.join(dir, ...entryRel.split('/')))
      if (createHash('sha256').update(bytes).digest('hex') !== digests[entryRel]) {
        log(`[cloud-host] ${manifest.id}@${manifest.version} 的入口在验签后被改动,不装载`)
        continue
      }
      await fs.mkdir(o.tempRoot, { recursive: true }) // 首次启动 userData 可能还没建
      const tmp = await fs.mkdtemp(path.join(o.tempRoot, 'cloud-host-'))
      let mod: Record<string, unknown>
      try {
        const file = path.join(tmp, path.basename(entryRel))
        await fs.writeFile(file, bytes, { mode: 0o600 })
        mod = await importer(file)
      } finally {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
      }
      const register = (mod.registerCloud ?? (mod.default as Record<string, unknown> | undefined)?.registerCloud) as RegisterCloud | undefined
      if (typeof register !== 'function') {
        log(`[cloud-host] ${manifest.id}@${manifest.version} 的入口没有导出 registerCloud,不装载`)
        continue
      }
      if (o.beforeRegister) {
        // 卡三 §7:报给宿主的版本只取验过签的那份 manifest 字节(上面那份是验签之前读的,中间可能被换成另一份签过的旧包,Codex 评审)
        let version: string | null = null
        try {
          const mBytes = await fs.readFile(path.join(dir, 'manifest.json'))
          if (createHash('sha256').update(mBytes).digest('hex') === digests['manifest.json']) {
            const m = JSON.parse(mBytes.toString('utf8')) as { id?: unknown; version?: unknown }
            if (m.id === manifest.id && typeof m.version === 'string') version = m.version
          }
        } catch { /* 下面按对不上 */ }
        if (version === null) {
          log(`[cloud-host] ${manifest.id} 的 manifest 在验签后被改动,不装载`)
          continue
        }
        o.beforeRegister(manifest.id, version)
      }
      await register(o.host)
      loaded.push(manifest.id)
      log(`[cloud-host] 已装载 ${manifest.id}@${manifest.version}(${dir})`)
    } catch (e) {
      log(`[cloud-host] 装载 ${source.pkg} 失败(忽略):${(e as Error)?.message || e}`)
    }
  }
  return loaded
}
