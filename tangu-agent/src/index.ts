/**
 * @forsion/tangu-agent —— 包入口。
 *
 * 与宿主无关的 Tangu Agent 运行时。两种消费方式:
 *   - microserver:server/microserver/agent-core/index.ts(薄适配器)用 Forsion host +
 *     forsionSeams 构造 deps,调 createTanguModule。
 *   - standalone:standalone/server.ts 用 httpBrain/localHost/noopBilling 构造 deps。
 *
 * 设计见 server/Documents/Tangu/Tangu_Agent_Architecture_v2.0.md(三层 + 两接缝)。
 */
import { Router } from 'express';
import { isMultiAccount } from './core/accountScope.js';
import { configureTangu, deps, type TanguDeps } from './seams/runtime.js';
import type { AppProfileOverride } from './seams/appProfile.js';
import runsRouter from './routes/runs.js';
import workspaceRouter from './routes/workspace.js';
import approvalsRouter from './routes/approvals.js';
import remoteRouter from './routes/remote.js'; // P1-K2 远程活动 / 急停 / 解锁(本机专用)
import processesRouter from './routes/processes.js'; // 后台进程给摘要栏看 / 用户点停止(2026-10-25)
import sessionsRouter from './routes/sessions.js';
import modelsRouter from './routes/models.js';
import visionRouter from './routes/vision.js';
import enginesRouter from './routes/engines.js';
import providersRouter from './routes/providers.js';
import memoryRouter from './routes/memory.js';
import memoryMaintenanceRouter from './routes/memoryMaintenance.js';
import assetsRouter from './routes/assets.js';
import agentsRouter from './routes/agents.js';
import humanRouter from './routes/human.js';
import externalImportRouter from './routes/externalImport.js';
import widgetsRouter from './routes/widgets.js'; // 小组件只读:仪表盘 / 卡片区 / 主页按 id 读原件和记录(本机专用)
import soloRouter from './routes/solo.js';
import trashRouter from './routes/trash.js';
import { startTrashJanitor, stopTrashJanitor } from './services/trash.js';
import teamsRouter from './routes/teams.js';
import projectContextRouter from './routes/projectContext.js';
import maskingRouter from './routes/masking.js';
import pluginsRouter from './routes/plugins.js';
import { whenPluginsReady } from './plugins/startup.js';
import specialRouter from './routes/special.js';
import commandsRouter from './routes/commands.js';
import hooksRouter from './routes/hooks.js';
import wechatRouter from './routes/wechat.js';
import channelsRouter from './routes/channels.js';
import browserExtensionRouter from './routes/browserExtension.js';
import inboxRouter from './routes/inbox.js';
import ttsRouter from './routes/tts.js';
import videoTicketsRouter from './routes/videoTickets.js';
import { resumeVideoTickets, stopVideoTickets } from './services/videoTickets.js';
import inlineRouter from './routes/inline.js';
import imageSearchRouter from './routes/imageSearch.js';
import linkPreviewRouter from './routes/linkPreview.js';
import adminRouter from './routes/admin.js';
import { runMigration } from './db/migrate.js';
import { recoverQueuedRuns, abortAllRuns, sessionHasActiveRun } from './services/agentLoop.js';
import { amadeusSessionStorageId, startAmadeusWorkLifecycle, stopAmadeusWorkLifecycle } from './services/amadeusWorkLifecycle.js';
import { markRecoveryHost } from './services/runProgress.js';
import { deliverPendingChildReports } from './services/childSessions.js';
import { loadSandboxConfig } from './sandbox/sandboxConfig.js';
import { startCacheJanitor, stopCacheJanitor, reapOrphanRunContainers } from './sandbox/dockerProvider.js';
import { startSessionReaper, stopSessionReaper, reapOrphanSessions } from './sandbox/sessionSandbox.js';
import { loadHistorianConfig } from './services/historianConfig.js';
import { startHistorian, stopHistorian } from './services/historian.js';
import { startRunEventRetention, stopRunEventRetention } from './services/runEventRetention.js';
import { startTelemetrySnapshots, stopTelemetrySnapshots } from './services/telemetrySnapshot.js';
import { startMuseSupervisor, stopMuseSupervisor } from './services/muse.js';
import { startInboxPull, stopInboxPull } from './services/inboxPull.js';
import { settleOwedChannelReplies, startChannels, stopChannels } from './channels/hub.js';
import { startBrowserExtensionBridge, stopBrowserExtensionBridge } from './services/browserExtension.js';
import { disposeAllProcesses } from './tools/processRegistry.js';
import { startDeviceRenameWatch } from './services/deviceTagContext.js';
import { startSleepDetector, stopSleepDetector } from './llm/sleepDetector.js';
import { backgroundGates } from './core/phoneMode.js';

export interface TanguModule {
  /** session 亲和路由(runs/SSE/workspace/approvals):fleet 模式按 session 哈希转发到 worker。 */
  userRouter: Router;
  /** 无亲和数据路由(sessions/models/memory/skills/tools):读写共享库/brain,fleet 模式由调度进程直服。 */
  dataRouter: Router;
  adminRouter: Router;
  runMigration: () => Promise<void>;
  /**
   * 进程重启自愈 + 沙箱/历史员等后台任务。装配后由宿主决定调用时机(migrate 路径不应调)。
   *
   * opts(分离式云 worker / 纯调度网关用):多 worker 共享同一云库时,run 自愈(failStaleRuns/
   * recoverQueuedRuns)与 historian 是**全局**的——每个 worker 都跑会互相把对方在飞的 run 标
   * failed / 重复入队 / 重复复盘。故 worker 传 `{ recoverRuns:false, historian:false }`,只留
   * **本机本地**的沙箱 janitor(docker/session);Forsion 纯调度网关(loop 在远端 worker,
   * 本机无沙箱)传 `{ recoverRuns:false, sandbox:false, historian:true }`。
   * eventRetention:agent_run_events 保留期(已结束 run 的流式帧留 7 天,过期 display_file 剥 dataUrl;
   * services/runEventRetention.ts)。持库进程(standalone / 网关)开;thin worker 没库,传 false(不传也会在第一遍失败后自停)。
   * 默认全开,standalone 行为不变。
   */
  startBackgroundTasks: (opts?: { recoverRuns?: boolean; historian?: boolean; sandbox?: boolean; profilePolling?: boolean; eventRetention?: boolean }) => void;
  /** 卸载/热加载:停掉所有 interval 定时器 + 中止在飞 run(防 interval 泄漏)。 */
  dispose: () => void;
}

/**
 * 用注入的依赖装配 Tangu 运行时,返回路由 + 迁移 + 后台任务启动器。
 * configureTangu 必须先于任何 deps() 调用(本函数内已保证)。
 */
export function createTanguModule(d: TanguDeps): TanguModule {
  configureTangu(d);

  const userRouter = Router();
  userRouter.use(runsRouter);
  userRouter.use(workspaceRouter);
  userRouter.use(approvalsRouter);

  const dataRouter = Router();
  dataRouter.use(sessionsRouter);
  dataRouter.use(commandsRouter);
  dataRouter.use(modelsRouter);
  dataRouter.use(visionRouter);
  dataRouter.use(enginesRouter);
  dataRouter.use(providersRouter);
  dataRouter.use(memoryRouter);
  dataRouter.use(memoryMaintenanceRouter);
  dataRouter.use(assetsRouter);
  dataRouter.use(agentsRouter);
  dataRouter.use(humanRouter);
  dataRouter.use(externalImportRouter); // 从其他 AI 导入:/agent/import/*
  dataRouter.use(widgetsRouter);
  dataRouter.use(soloRouter);
  dataRouter.use(trashRouter);
  dataRouter.use(teamsRouter);
  dataRouter.use(projectContextRouter);
  dataRouter.use(maskingRouter);
  dataRouter.use(pluginsRouter);
  dataRouter.use(specialRouter);
  dataRouter.use(hooksRouter);
  dataRouter.use(wechatRouter);
  dataRouter.use(channelsRouter);
  dataRouter.use(browserExtensionRouter);
  dataRouter.use(inboxRouter);
  dataRouter.use(ttsRouter);
  dataRouter.use(videoTicketsRouter);
  dataRouter.use(imageSearchRouter); // 搜图(插件 ctx.tangu.searchImages):POST /agent/image-search
  dataRouter.use(inlineRouter); // 正文生成式 AI(G3-07):POST /agent/inline
  dataRouter.use(linkPreviewRouter); // Chat 链接悬停卡的富卡数据:GET /agent/link-preview
  dataRouter.use(remoteRouter);
  dataRouter.use(processesRouter);

  const startBackgroundTasks = (opts?: { recoverRuns?: boolean; historian?: boolean; sandbox?: boolean; profilePolling?: boolean; eventRetention?: boolean }): void => {
    // 多账号模式(core/accountScope.ts):只留进程级、不碰任何账号数据的(睡眠检测)。启动恢复、Muse、收件箱、通道、浏览器桥、
    // 回收站清理、设备改名监听、遥测快照、app_profile_overrides 轮询、run 事件保留期、沙箱 janitor 一律不起 ——
    // 它们要么扫「那一个」库 / home,要么用进程那一份云端凭据替人办事。记忆整理跟着对话 run 走(按人)。
    if (isMultiAccount()) {
      markRecoveryHost(false);
      startSleepDetector();
      return;
    }
    // 进程重启自愈:陈旧行标 failed → 余下在飞行按持有者处理(别的活进程的不碰、跑到一半的标中断、排队的认领后入队;见 recoverQueuedRuns)。
    // 共享云库的 worker 集群必须关掉(opts.recoverRuns=false),否则跨 worker 互相干扰。
    // 纯调度网关(Forsion server)三个全关:loop 不在该进程跑,沙箱也不在该机。
    // 会做启动恢复的本机引擎(standalone / 桌面拉起的那个):之后建的 run 盖 hostRecovery 戳、引擎被停时记 interrupted、
    // 边跑边落库(中断任务续跑方案 B,services/runProgress.ts)。TUI(recoverRuns:false)/ 云端 worker / 网关都不是。
    // 先于下面一切会建 run 的后台任务(Muse、通道、恢复本身)。
    markRecoveryHost(opts?.recoverRuns !== false && !!deps().profile.capabilities.hostExec);
    if (deps().profile.capabilities.hostExec && process.env.FORSION_AMADEUS_CONFIG) {
      const storage = d.state ? undefined : amadeusSessionStorageId(d.host).catch(() => undefined);
      startAmadeusWorkLifecycle(deps().brain.amadeus, id => deps().state.getSessionOwner(id), sessionHasActiveRun, storage);
    }
    // 续跑会认领中断的任务并选择模型。插件目录不完整时不能判定旧模型已下架。
    if (opts?.recoverRuns !== false) whenPluginsReady(() => {
      recoverQueuedRuns()
        .then((m) => { if (m) console.log(`[tangu] re-enqueued ${m} pending run(s)`); })
        .catch(() => {})
        .then(() => settleOwedChannelReplies()) // 通道里发起的任务续上了:接回卡片与「停止」,跑完把结果发回原联系人
        .then(() => deliverPendingChildReports()) // 上次退出时没送出去的子会话回报(services/childSessions.ts)
        .catch(() => {});
    });

    // 没拍完的视频接着等(services/videoTickets.ts)。只在会做启动恢复的本机引擎里:TUI 共用同一个库,让桌面那边等。
    if (opts?.recoverRuns !== false && deps().profile.capabilities.hostExec) resumeVideoTickets().catch((e: any) => console.warn('[video] could not resume:', e?.message || e));

    // 系统睡眠检测(llm/sleepDetector.ts):睡着的时间不算进模型调用的重试预算,睡前发出、醒来才报错的请求按断网处理。
    startSleepDetector();

    // 手机模式(core/phoneMode.ts,TANGU_PHONE=1):Muse 巡检(可经 config.json phone.musePatrol 再开)、收件箱轮询、
    // Chrome 扩展桥、Docker 沙箱 janitor 缺省不起。别处一律照旧。
    const gates = backgroundGates();

    // 本机本地的沙箱 janitor(docker 容器 / 会话工作区):每个 worker 各管自己的,安全。
    if (opts?.sandbox !== false && gates.sandboxJanitors) {
      loadSandboxConfig().catch(() => {});
      startCacheJanitor();
      // 只影响日志:sandbox=none 时 Docker 不可达是常态,不刷屏;准入照旧按「状态未知即拒绝」。
      const dockerInUse = deps().profile.sandboxMode === 'docker';
      reapOrphanRunContainers(dockerInUse);
      reapOrphanSessions(dockerInUse);
      startSessionReaper();
    }

    // historian(云端闲置会话复盘,服务 AI Studio)是全局后台扫描:worker 集群关掉避免重复复盘;
    // 本地形态(hostExec=standalone/desktop)由按轮的 localHistorian 全权负责,这里不启动——
    // 它 agent-unaware(无 run 上下文,全写默认 agent 文件夹),与 per-agent 记忆架构不兼容。
    if (opts?.historian !== false && !deps().profile.capabilities.hostExec) {
      loadHistorianConfig().catch(() => {});
      startHistorian();
    }

    // Muse(本地后台常驻 Special Agent):supervisor 自带 isLocal 闸门——仅 host-exec profile
    //（standalone/desktop/TUI）生效,云端/worker(hostExec=false)为 no-op。不受 opts 控制。
    if (gates.muse) whenPluginsReady(startMuseSupervisor);
    // 收件箱广播拉取:自带 isLocal + brain.inbox seam 双闸——仅配置了云端连接的本地形态生效,其余 no-op。
    if (gates.inbox) startInboxPull();
    // 多通道(微信/Telegram/QQ):自带 hostExec 闸门,云端/worker no-op。
    void startChannels().catch((e: any) => console.warn('[tangu] Channels 启动失败:', e?.message || e));
    // Tangu for Chrome 扩展的本机桥:只在本地形态(能碰用户浏览器的地方)起;云端 / worker 不起。
    if (deps().profile.capabilities.hostExec && gates.browserBridge) startBrowserExtensionBridge();
    // 回收站 30 天到期清理(启动一次 + 每天一次):回收站只在本机。
    if (deps().profile.capabilities.hostExec) startTrashJanitor();
    // 同步页上给这台改了名:把这台写过的 `[旧名]` 标签换成 `[新名]`(启动对一次 + 盯着设备文件;记忆按条标适用范围,11-06)。
    if (deps().profile.capabilities.hostExec) startDeviceRenameWatch();
    // 遥测计数账本的每日快照(g*)与 35 天裁剪:账本只在本机写。
    if (deps().profile.capabilities.hostExec) startTelemetrySnapshots();

    // 配置驱动 profile:启动 app_profile_overrides 轮询(admin panel 改 → 本进程 ≤刷新窗口收敛)。
    // thin worker 无本地 DB(host.query 抛)→ 传 profilePolling:false,用基线 profile(admin 覆盖暂不下达,后续可经 state-API 取)。
    if (opts?.profilePolling !== false) deps().profileStore.start();

    // agent_run_events 保留期:全局 DB 任务,幂等,多进程同库重复跑也无害;只需要持库。
    if (opts?.eventRetention !== false) startRunEventRetention();
  };

  const dispose = (): void => {
    stopAmadeusWorkLifecycle();
    stopSleepDetector();
    stopCacheJanitor();
    stopSessionReaper();
    stopHistorian();
    stopRunEventRetention();
    stopVideoTickets();
    stopTelemetrySnapshots();
    stopMuseSupervisor();
    stopInboxPull();
    stopChannels();
    stopBrowserExtensionBridge();
    stopTrashJanitor();
    deps().profileStore.dispose();
    abortAllRuns();
    disposeAllProcesses(); // run_background 的子进程(防热加载/退出泄漏)
  };

  return { userRouter, dataRouter, adminRouter, runMigration, startBackgroundTasks, dispose };
}

// ── 接缝类型导出(宿主/适配器 import 自包名 @forsion/tangu-agent)──
export { configureTangu, deps, isConfigured } from './seams/runtime.js';
export type { TanguDeps } from './seams/runtime.js';
export type { HostServices } from './seams/hostServices.js';
export type {
  CloudBrainServices,
  LlmBrain,
  UsersBrain,
  MemoryBrain,
  AssetsBrain,
  SearchBrain,
  ModelsBrain,
  StorageBrain,
  AgentFilesBrain,
  AgentsBrain,
  AgentFileMeta,
  AgentFileContent,
  AgentFilePutBody,
  BuildPayloadOpts,
  StreamOpts,
  StreamResult,
} from './seams/cloudBrain.js';
// Phase 2 云端运行水合:forsionSeams 用 parseAgentConfig 把 config.toml+SOUL.md 组装 def;currentAgentSlug/
// resolveMemorySlug/DEFAULT_AGENT_SLUG 供 memory/log 按 slug 作用域路由。
export { parseAgentConfig, serializeAgentConfig, resolveMemorySlug } from './agents/agentRegistry.js';
export type { NormalAgentDef } from './agents/agentRegistry.js';
export { currentAgentSlug, currentRunClientTag } from './seams/runContext.js';
// 实时语音通话:服务端网关经 handleRealtimeUpgrade 接手 Upgrade,并换上自己的宿主(上游走自己的中转、委派的 run 派给 worker)。
export { handleRealtimeUpgrade, REALTIME_PATH, REALTIME_BEARER_PROTOCOL } from './services/realtimeVoice.js';
export type { RealtimeVoiceHost, RealtimeCaller, DelegatedRun } from './services/realtimeVoice.js';
export { DEFAULT_AGENT_SLUG } from './core/tanguHome.js';
export type { BillingServices } from './seams/billing.js';
export type { AppProfile, AppProfileOverride, PromptSectionCtx, PromptSections } from './seams/appProfile.js';
export { resolveProfile } from './seams/appProfile.js';
export { createAiStudioProfile, createTanguProfile } from './profiles/index.js';
export { createProfileStore } from './profiles/profileStore.js';
// checked-in 中央文件层。宿主(server agent-core)自己也有一层 manifest 覆盖,**必须与本表合并
// 而不是替换** —— 替换掉就等于该宿主不认识本表里的 app,而 worker 认识(它用默认值),
// 于是同一个 app_id 在网关和 worker 上一个 400 一个正常。2026-08-04 实翻,见 docs/Log。
export { APP_PROFILE_OVERRIDES } from './profiles/appProfiles.config.js';
export type { ProfileStore, ProfileEntry, ProfileView } from './profiles/profileStore.js';
export { getKnownToolNames } from './profiles/mergeProfile.js';

// ── 配置驱动 profile 的 admin 辅助(server agent-core 的 adminProfiles 路由调用,薄封装 profileStore)──
/** 列全部已知 app + 生效视图 + 原始覆盖(面板渲染用)。 */
export function listAppProfiles() {
  return deps().profileStore.describe();
}
/** 已注册内置工具名(面板白名单清单)。 */
export function knownToolNames(): string[] {
  return deps().profileStore.knownTools();
}
/** upsert 一个 app 的 DB 覆盖(写表 + 本进程立即刷新)。 */
export function upsertAppProfile(appId: string, override: AppProfileOverride): Promise<void> {
  return deps().profileStore.upsert(appId, override);
}
/** 删一个 app 的 DB 覆盖行(回落文件/基线 + 立即刷新)。 */
export function deleteAppProfile(appId: string): Promise<void> {
  return deps().profileStore.remove(appId);
}
/** 立即重建快照(admin 写后即时生效)。 */
export function refreshAppProfiles(): Promise<void> {
  return deps().profileStore.refreshNow();
}
export type { ToolDef, ToolProvider } from './tools/toolRegistry.js';
export type { ToolContext, ToolResult, ToolImpl } from './tools/toolTypes.js';
export * from './core/types.js';

/**
 * 思考档位能力表 —— 直连面(本包 multiBrain)与托管面(server thinkingAdapter)共用的唯一真源。
 * server 侧改动后须跑 `npm run vendor:tangu` 重新打包,否则拿的是旧表。
 */
export {
  THINKING_LEVELS,
  THINKING_ON_LEVELS,
  isThinkingLevel,
  normalizeThinkingLevel,
  resolveModelCapability,
  supportedThinkingLevels,
  clampThinkingLevel,
  applyThinking,
} from './llm/modelCapabilities.js';
export type {
  ThinkingFormat,
  LevelMap,
  ModelCapability,
  CapabilityQuery,
  ApplyThinkingResult,
} from './llm/modelCapabilities.js';

// ── 插件契约（外部插件经 dist/index.d.ts 只读 import type;运行时全走 ctx.sdk，见 src/plugins/types.ts）──
export { TANGU_PLUGIN_API } from './plugins/types.js';
export type {
  TanguPlugin,
  TanguPluginContext,
  AgentSettingsContribution,
  AgentSettingField,
  AgentSettingsReadContext,
  TanguPluginManifest,
  PluginCommand,
  PluginRouters,
  TanguSdk,
} from './plugins/types.js';
export type { PluginMeta, SettingsField, PluginSettingsSchema, SettingsScope, PluginPromptCtx } from './plugins/registry.js';
export type { Scope, PluginFileMeta } from './plugins/settingsStore.js';

export { sendWithEffort, confirmEffort, type EffortWire } from './llm/effortWire.js';
export { thinkingCatalog } from './services/modelCatalog.js';
