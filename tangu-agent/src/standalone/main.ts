#!/usr/bin/env node
/**
 * Tangu standalone 入口(**server 前端**:headless HTTP/SSE 服务)。
 * /health 带 version/startedAt:桌面端/运维据此识别「dist 已重建但旧进程还在跑」。
 *   parseConfig → setupHost(嵌入式 SQLite/WAL / 外部 PG)+ base schema + runMigration
 *   → 装配 deps(host/brain/noopBilling)→ createTanguModule → mount(/agent/*) → listen。
 * run 接口与 microserver 同契约:POST /agent/runs、SSE GET /agent/runs/:id/events。
 * 终端交互前端见 tui/main.tsx(`tangu`);二者共用 standalone/assemble.ts 的装配。
 */
import '../core/socketTos.js'; // 排在最前,见该文件
import express from 'express';
import { readFileSync, writeSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { createTanguModule } from '../index.js';
import { createNoopBilling } from '../adapters/standalone/noopBilling.js';
import { createTanguProfile } from '../profiles/index.js';
import { parseConfig, validate, validateMultiAccount, HELP, type StandaloneConfig } from './config.js';
import { loadCreds } from './credStore.js';
import { loadOAuthDirectProviders } from '../llm/providerOAuth.js';
import { resolveSandboxMode, setupHost, buildBrain, buildMultiAccountBaseBrain, fixLegacyAppIds, loadProviders } from './assemble.js';
import { startMultiAccountServer } from './multiAccount.js';
import { isMultiAccount } from '../core/accountScope.js';
import { phoneMode } from '../core/phoneMode.js';
import { createPhoneHumanSync } from './phoneHumanSync.js';
import { createMcpManager } from '../mcp/manager.js';
import { bindPluginMcp } from '../mcp/pluginServers.js';
import { createEngineManager } from '../engines/index.js';
import { loadMcpConfig, enabledServers } from '../mcp/config.js';
import { loadEngines, loadEnginePrefs } from '../engines/config.js';
import { applySpecialAgentEnableMigration, loadSpecialAgentsConfig } from '../services/specialAgentsConfig.js';
import { loadTanguEnv, configFile } from '../core/tanguHome.js';
import { startHostChannel } from '../core/hostChannel.js';
import { migrateLegacyConfig } from '../core/config.js';
import { activateAllPlugins, attachHostRouters } from '../plugins/bootstrap.js';
import { seedBundleAgents } from '../plugins/bundles.js';
import { pluginStartup, pluginsUnavailable, trackPluginStartup, whenPluginsReady } from '../plugins/startup.js';
import { L } from '../tui/i18n.js';
import { seedExampleCommand } from '../services/customCommands.js';
import { seedBuiltinSkills } from '../skills/localSkills.js';
import { remoteLockGuard } from './remoteLockGuard.js'; // P1-K2
import { activeRunCount, drainRunsForExit, prepareRunRecovery } from '../services/agentLoop.js';
import { shutdownIntentForSelf } from '../services/shutdownIntentStore.js';
import { amadeusWorkLifecycle } from '../services/amadeusWorkLifecycle.js';
import { amadeusSealRoute } from './amadeusSealRoute.js';
import { attachRealtimeVoice } from '../services/realtimeVoice.js';

import { printEffectiveConfig } from './diagnostics.js';
import { createBootTimer } from './bootTimer.js';
import { announceReady } from './readyLine.js';

/** 引擎版本标识:优先构建注入的 TANGU_WORKER_VERSION(git sha / build id,见 Dockerfile.standalone),
 *  回退 package.json 版本(发版随产品同步 bump,「引擎桌面同版发」)。/health 与 --version 共用。 */
function engineVersion(): string {
  let version = process.env.TANGU_WORKER_VERSION || '';
  if (!version) try {
    version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '';
  } catch { /* dist 布局异常时留空 */ }
  return version;
}

/** 监听后仍要能定位启动中意外退出的 MCP 和插件。 */
let bootPhase = 'config';
const bootTimer = createBootTimer();
function enterPhase(phase: string): void {
  bootPhase = phase;
  bootTimer.enter(phase);
}

/**
 * 多账号模式(TANGU_MULTI_ACCOUNT=1,真实环境变量):一个进程服务多个账号(standalone/multiAccount.ts)。
 * 启动时不读 config.json、不读 auth.json、不加载 OAuth provider、不迁移旧配置;引擎配置只来自 env / CLI(含引擎根的 .env)。
 * 不接桌面私有 stdin 通道、不挂实时语音 ws、不起 MCP / 外部引擎、不加载插件引擎代码。
 */
async function mainMultiAccount(): Promise<void> {
  loadTanguEnv(); // <engineRoot>/.env(引擎级;多账号开关本身不认它)
  const cfg = parseConfig(process.argv.slice(2), { configFile: false });
  if (cfg.showHelp) { process.stdout.write(HELP); return; }
  if (cfg.showVersion) { process.stdout.write(`tangu-server ${engineVersion() || 'unknown'}\n`); return; }
  const errs = validateMultiAccount(cfg);
  if (errs.length) {
    process.stderr.write('配置错误(multi-account):\n  - ' + errs.join('\n  - ') + '\n');
    process.exit(1);
  }
  // 装配、监听、ready 消息、关停都在 standalone/multiAccount.ts(测试走的同一个入口)
  await startMultiAccountServer({ cfg, brain: buildMultiAccountBaseBrain(cfg), version: engineVersion(), onPhase: (p) => { bootPhase = p; } });
}

async function main(): Promise<void> {
  if (isMultiAccount()) return mainMultiAccount();
  let shutdownFromHost: (() => void) | undefined;
  // 桌面私有 stdin 通道:先消费 env 开关,再加载配置和插件。
  const hostShutdown = startHostChannel(undefined, undefined, () => shutdownFromHost?.());
  loadTanguEnv(); // ~/.tangu/.env → process.env(不覆盖真实环境);须先于 parseConfig
  migrateLegacyConfig(); // 首启把散落 legacy 配置收进 ~/.tangu/config.json(旧文件→.bak);幂等,须先于 parseConfig
  const cfg = parseConfig(process.argv.slice(2));
  if (cfg.showHelp) { process.stdout.write(HELP); return; }
  if (cfg.showVersion) { process.stdout.write(`tangu-server ${engineVersion() || 'unknown'}\n`); return; }
  if (cfg.printConfig) { printEffectiveConfig(cfg); return; }
  const listenFirst = process.env.TANGU_LISTEN_FIRST !== '0';
  let stopping = false;
  let mcpPhase = '';
  let pluginPhase = '';
  // 启动中途以 code 0 退出只有两种来路:某个 await 永远等不到结果、又没有活句柄(事件循环排空),
  // 或有代码(第三方插件 / 依赖)自己调了 process.exit(0)。两种都不经过 main().catch,桌面只看到
  // 「后端退出(code=0)」、日志一个字没有 —— 2.11.2 Windows 用户反馈就是这个形状,干净环境复现不出来。
  // 所以退出前把停在哪一步说出来,并改成非 0。非 0 的退出(启动失败 / 配置错误)已自带原因,不重复。
  let drained = false;
  process.once('beforeExit', () => { drained = true; });
  process.on('exit', (code) => {
    if (code || stopping) return;
    const phase = bootPhase === 'ready' ? [mcpPhase, pluginPhase].filter(Boolean).join(', ') : bootPhase;
    if (!phase) return;
    const how = drained ? '事件循环空了(有 await 永远等不到结果)' : '有代码主动调了 process.exit(0)';
    try { writeSync(2, `[tangu] 启动未完成就退出:停在「${phase}」,${how}\n`); } catch { /* stderr 已断 */ }
    process.exitCode = 1;
  });
  // 未显式给 token / cloud-url → 复用 `tangu-chat login` 存的凭证。
  const creds = loadCreds();
  if (!cfg.token) cfg.token = creds.token || '';
  if (!cfg.cloudUrl) cfg.cloudUrl = creds.cloudUrl || '';
  // 本版本一次性开启仍关闭的后台智能体；迁移标记写入后，用户手动关闭永远优先。
  applySpecialAgentEnableMigration();
  // `tangu login <provider>`(xAI 等 OAuth 直连)的凭证同样接进 registry——与 TUI 对齐,
  // 桌面端 managed 后端登录 provider 后即可用 <providerId>/<model>。
  // 走 oauthProviders 字段(loadProviders 合并时优先级最低,显式配置覆盖订阅登录)。
  enterPhase('oauth-providers');
  try {
    cfg.oauthProviders = await loadOAuthDirectProviders();
  } catch {
    /* ignore */
  }
  const errs = validate(cfg);
  if (errs.length) {
    process.stderr.write('配置错误:\n  - ' + errs.join('\n  - ') + '\n\n' + HELP);
    process.exit(1);
  }

  enterPhase('sandbox-probe');
  const sandboxMode = await resolveSandboxMode(cfg);
  enterPhase('sqlite');
  const { host, runBaseSchema, storage } = await setupHost(cfg);
  await runBaseSchema(); // base schema 先于 runMigration(后者对 chat_sessions 做 ALTER)
  const { brain, providers } = buildBrain(cfg, { managedByDesktop: hostShutdown });

  // MCP:启动加载;用户配置只在没有活动 run 时重连,每个 run 的工具快照保持冻结。
  const mcp = createMcpManager(undefined, { canReload: () => activeRunCount() === 0, firstRunWaitMs: listenFirst ? 1_000 : 0 });
  async function startMcp(): Promise<void> {
    mcpPhase = `mcp(${enabledServers(loadMcpConfig()).map(([name]) => name).join(', ') || '无'})`;
    if (!listenFirst) enterPhase(mcpPhase);
    await mcp.start();
  }
  if (!listenFirst) await startMcp();
  bindPluginMcp(mcp); // 插件自带的 MCP server(manifest mcpServers)随插件启停加进 / 移出这个 manager

  // 外部 agent 引擎(~/.tangu/engines.json + 内置 claude-code):host-only,云端 microserver 不装配。
  const engines = createEngineManager();

  // 内置技能首启播种进 ~/.tangu/skills(像 Claude/Codex 落用户家目录,可见可改;已存在跳过,best-effort)。
  enterPhase('seed-skills');
  await seedBuiltinSkills().catch(() => {});
  // 技能写入接口开放后，不能再用启动时的目录快照替换用户刚创建的技能。
  if (listenFirst) await seedBundleAgents().catch(() => {});
  // 同理播种一条示例自定义命令进 ~/.tangu/commands/(目录已存在就跳过,不覆盖用户的)。
  seedExampleCommand();

  // 先装配宿主依赖:插件注册模型来源等能力会校验真实 profile,不能在 configureTangu 前激活。
  const mod = createTanguModule({
    host,
    brain,
    billing: createNoopBilling(),
    profile: createTanguProfile({ sandboxMode, defaultModelId: cfg.defaultModelId || undefined, toolBuiltins: cfg.toolBuiltins }),
    mcp,
    engines,
  });
  // 分发器须在核心路由之后。启用状态和前置依赖确定前,即将休眠的插件不能接到请求。
  if (listenFirst) attachHostRouters(mod);
  const shutdownSignal = new AbortController();
  async function startPlugins(): Promise<void> {
    pluginPhase = 'plugins';
    if (!listenFirst) enterPhase(pluginPhase);
    const mountPluginRoutes = await activateAllPlugins((id) => {
      pluginPhase = `plugin:${id}`;
      if (!listenFirst) enterPhase(pluginPhase);
    }, listenFirst ? shutdownSignal.signal : undefined, { bundlesSeeded: listenFirst });
    if (!listenFirst && !stopping) mountPluginRoutes(mod);
  }
  if (!listenFirst) await startPlugins();

  enterPhase('migration');
  await mod.runMigration();
  await fixLegacyAppIds(); // 修正 runs.ts 硬编码时期误标 'ai-studio' 的本地会话(仅 standalone 本地库)
  const recoverRuns = listenFirst ? await prepareRunRecovery() : undefined;
  function syncPluginTemplates(): void {
    // 桌面端须拿到完整的插件名单才能同步随包模板。手机不管理这些实例。
    if (stopping || phoneMode()) return;
    void import('../plugins/automationTemplates.js')
      .then(async (m) => {
        const env = await m.defaultTemplateEnv();
        if (!stopping) return m.syncAllPluginTemplates(env);
      })
      .catch((e) => console.warn('[tangu] plugin automation template sync skipped:', e?.message ?? e));
  }
  if (!listenFirst) {
    mod.startBackgroundTasks();
    syncPluginTemplates();
  }

  const app = express();
  // CORS:桌面 renderer(dev http://localhost:5173 / 打包 file://)跨源直连本服务。
  // 鉴权靠 Bearer token(无 cookie),放开 origin 无 CSRF 面。
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Forsion-Account');
    res.setHeader('Access-Control-Expose-Headers', 'X-Forsion-Account');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  const waiters = new Set<() => void>();
  const releaseWaiters = () => { for (const resume of waiters) resume(); };
  const unavailable = (res: express.Response) => res.status(503).set('Retry-After', '1').json({
    detail: pluginsUnavailable(), code: 'plugins_unavailable',
  });
  if (listenFirst) app.use((req, res, next) => {
    if (!pluginStartup || stopping || !/^\/(?:extensions|agent\/(?:plugins|channels|plugin-modes|plugin-addons|engines|special\/automation))(?:\/|$)/i.test(req.path)) return next();
    if (pluginStartup.status === 'failed' && /^\/agent\/plugins\/rescan\/?$/i.test(req.path)) return next();
    // 等待前拒绝无权访问的请求，不缓存已解析的正文。放行后仍由原路由重新鉴权。
    remoteLockGuard(req, res, () => host.authMiddleware(req, res, () => {
      const localOnly = /^\/(?:extensions|agent\/(?:plugin-addons|plugins\/(?:external-tools|[^/]+\/runtime)|engines\/[^/]+\/hold|special\/automation\/(?:plugin-templates|template-draft|market-rules|export)))(?:\/|$)/i;
      if (req.headers['x-forsion-remote'] !== undefined && localOnly.test(req.path)) {
        res.status(403).json({ detail: L('仅限本机访问。', 'Only on this computer') });
        return;
      }
      if (!pluginStartup || stopping) return next();
      if (res.destroyed || req.aborted) return;
      if (pluginStartup.status === 'failed') return unavailable(res);
      const cancel = () => {
        clearTimeout(timer);
        waiters.delete(resume);
        res.off('close', cancel);
        req.off('aborted', cancel);
      };
      const resume = () => {
        cancel();
        if (res.destroyed || req.aborted) return;
        if (pluginStartup && !stopping) return unavailable(res);
        next();
      };
      const timer = setTimeout(resume, 15_000);
      waiters.add(resume);
      res.once('close', cancel);
      req.once('aborted', cancel);
    }));
  });
  app.use(express.json({ limit: '25mb' }));
  app.use((_req, res, next) => {
    if (stopping) { res.status(503).json({ detail: 'The engine is shutting down' }); return; }
    next();
  });
  // P1-K2:远程锁定的纵深防御 —— 锁定时远程来源的非只读请求(中止除外)一律 423,与 unitWeb 顶层闸同口径。
  app.use((req, res, next) => remoteLockGuard(req, res, next));
  const version = engineVersion();
  const startedAt = new Date().toISOString();
  // Phone mode: the app's native shell stops an idle engine after 10 minutes, but never while a run is going
  // (it reads activeRuns here; the count is not sensitive, the route stays unauthenticated like the rest of /health).
  const phone = phoneMode();
  const phoneHuman = phone ? createPhoneHumanSync(cfg) : null;
  if (phoneHuman) app.put('/agent/phone/human-sync', phoneHuman.setPreference);
  app.get('/health', (_req, res) =>
    res.json({ ok: true, mode: 'standalone', sandbox: sandboxMode, version, startedAt, hostShutdown, ...(phone ? { phone: true, activeRuns: activeRunCount() } : {}) }));
  app.post('/agent/amadeus/cutover/:action', ...amadeusSealRoute);
  app.use('/', mod.userRouter); // /agent/runs、/agent/runs/:id/events、/agent/workspace/*、审批
  app.use('/', mod.dataRouter); // /agent/sessions、/agent/models、/agent/memory、/agent/skills、/agent/tools
  if (listenFirst) app.use((_req, res, next) => {
    // registerRoutes 允许自选路径，只有核心路由也没接手才知道它可能还在加载。
    if (pluginStartup) unavailable(res);
    else next();
  });

  enterPhase('listen');
  const server = app.listen(cfg.port, cfg.host, () => {
    if (stopping) return;
    enterPhase('ready');
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : cfg.port;
    // Embedded hosts use port 0 and IPC readiness, avoiding a probe/listen race.
    if (process.send) process.send({ type: 'tangu:ready', host: cfg.host, port, version });
    // Hosts without IPC (the Android app under PRoot) take the port from this line, never from the wording below.
    announceReady({ host: cfg.host, port, version });
    phoneHuman?.ready();
    console.log(`[tangu] standalone 已启动 http://${cfg.host}:${port}`);
    console.log(`[tangu] 启动耗时 ${bootTimer.summary()}`);
    // Node writes the compile cache (boot/launch.ts) on a normal exit only, and the desktop may kill the engine instead.
    // Writing it once the first requests are answered also covers the functions they compiled. No-op without a cache.
    setTimeout(() => { try { nodeModule.flushCompileCache?.(); } catch { /* costs speed only */ } }, 5_000).unref();
    console.log(`[tangu] cloud=${cfg.cloudUrl} 存储=${storage} sandbox=${sandboxMode} model=${cfg.defaultModelId || '(run 指定)'}`);
    if (providers.length) {
      console.log(`[tangu] 直连 provider: ${providers.map((p) => p.providerId).join(', ')}(其余 LLM 走 Forsion 托管面)`);
    }
    function logMcpStatus(): void {
      const mcpStatus = mcp.listStatus();
      if (mcpStatus.length) {
        console.log(`[tangu] MCP: ${mcpStatus.map((s) => `${s.name}(${s.status},${s.toolCount}工具)`).join(', ')}`);
      }
    }
    if (listenFirst) {
      // start 在第一个 await 前登记用户的名字。插件可以同时激活,但不能抢占这些名字。
      void startMcp().then(logMcpStatus)
        .catch(() => console.warn(`[tangu] ${mcpPhase} 启动失败`))
        .finally(() => { mcpPhase = ''; });
      const activation = startPlugins();
      trackPluginStartup(activation, shutdownSignal.signal);
      whenPluginsReady(syncPluginTemplates);
      void activation.catch(() => console.warn(`[tangu] ${pluginPhase} 启动失败`))
        .finally(() => { pluginPhase = ''; releaseWaiters(); });
      mod.startBackgroundTasks({ recoverRuns });
    } else {
      mcpPhase = pluginPhase = '';
      logMcpStatus();
    }
    const engineList = engines.list();
    if (engineList.length) {
      console.log(`[tangu] 外部引擎: ${engineList.map((e) => `${e.name}(${e.id})`).join(', ')}`);
    }
  });

  attachRealtimeVoice(server); // ws /agent/realtime:实时语音通话中转(brain.realtime 未注入则拒连)

  // 优雅退出(桌面先写 shutdown-intent.json,再请求关停):停起新 run 并中止在飞 run、停定时器、杀 MCP stdio 子进程;
  // 等被中止的 run 落完终态(部分回答 + interrupted(<原因>))再退,有界 3s,赶在 4s 硬退出之前。
  // 原因(中断任务续跑方案 B):意图文件写的是本进程 pid、且是刚写的 → 用它(app_quit / app_update / engine_restart / account_change);
  // 否则 engine_stop(没打招呼的停,不自动续)。只处理第一次:退出时常常先 SIGTERM、再 disconnect,第二次不改写原因。
  const shutdown = (explicit = false): void => {
    if (stopping) return;
    stopping = true;
    shutdownSignal.abort();
    releaseWaiters();
    const intent = shutdownIntentForSelf();
    // Stop accepting new work without closing the active event streams that report the interruption.
    server.close();
    const drained = drainRunsForExit(3000, intent?.reason ?? 'engine_stop');
    const flush = (explicit || !!intent) && intent?.reason !== 'account_change';
    const work = amadeusWorkLifecycle()?.shutdown(drained, flush);
    const phoneSync = phoneHuman?.shutdown(intent?.reason !== 'account_change' && process.env.TANGU_PHONE_SYNC_SAFE_SHUTDOWN === '1');
    try { mod.dispose(); } catch { /* ignore */ }
    void Promise.allSettled([drained, mcp.dispose(), work, phoneSync]).then(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref?.();
  };
  shutdownFromHost = () => shutdown(true);
  process.on('SIGTERM', () => shutdown());
  process.on('SIGINT', () => shutdown(true));
  // A Unit crash must not leave an orphan engine listening with access to its workspace.
  // 宿主没写意图就断开(Unit 崩了)= engine_stop;写了(先断 IPC 再发信号的退出顺序)照意图记。
  if (process.send) process.on('disconnect', () => shutdown());
}

main().catch((e) => {
  console.error('[tangu] 启动失败:', e?.message || e);
  process.exit(1);
});
