import { validateBrowserUrl } from '../core/browserUrl.js';
import { createHash } from 'node:crypto';
import { deps } from '../seams/runtime.js';
import { forsionSharedDir, pluginsDir, tanguHome } from '../core/tanguHome.js';
import { createPluginRuns, pluginEngines } from './runs.js';
import { createPluginWorkspaces } from './workspaces.js';
import { createPluginAutomation } from './automation.js';
import { setTemplateEngineHost } from './automationTemplates.js';
import { registerPluginSkillProvider } from '../skills/pluginSkills.js';
import { registerPluginModelProvider } from '../llm/pluginModels.js';
import { registerResidentEngineHost } from '../engines/residentHosts.js';
import { authMiddleware } from '../core/http.js';
import path from 'node:path';
/**
 * 插件宿主装配 + 生命周期。构造 `ctx`（含按引用的 `ctx.sdk`）、编排发现/激活/停用/依赖/热升级，给各入口（tui/standalone）
 * 与插件路由（routes/plugins.ts,经动态 import）用。
 *
 * `ctx.sdk` 的运行时构建块从**核心内部模块路径**直接 import（httpBrain/noopBilling/runContext/
 * agentLoop/profiles），`createTanguModule` 取自包入口——全是核心**同一模块图实例**（P0 关键:
 * 插件经 ctx.sdk 调到的就是这些同一份函数/单例，绝不会复制出第二份）。
 *
 * 消费面:
 *   - `dispatchPluginCommand`（tui `tangu`）:廉价 discover → 命中命令才激活**那一个**插件并运行(一次性,不进生命周期)。
 *   - `activateAllPlugins`（standalone `tangu-server` / TUI 会话）:启动期激活全部 → 按启用态与前置收敛;返回热路由挂载函数。
 *   - `rescanPlugins`(= activateNewPlugins)/ `setPluginEnabledLive` / `removePluginLive`:运行期与磁盘、开关同步。
 *
 * 生命周期(Cordis 式:每笔注册都可撤销,依赖驱动激活):
 *   - 每次激活 = 一个实例(Instance)。makeContext 把它注册的工具 provider / 命令 / 路由挂载器 / meta 记进实例台账;
 *     停用 = 调 deactivate(限时)→ 按台账撤销(provider 保槽位换空、子 router 丢弃、命令丢弃、meta 休眠仍列出)。
 *   - 插件 ACTIVE ⇔ 已启用 && 前置全满足 && 上次激活没抛错;否则休眠(仍列出,不运行)。
 *   - 任何变化后 reconcile 收敛到不动点:先按拓扑序算出「应当在跑」的集合,逆拓扑停掉集合外的(依赖者先于被依赖者),
 *     再按拓扑序启动集合内的。
 *   - 所有生命周期操作走同一条 promise 链串行(重扫、开关、卸载可经 HTTP 并发),绝不交错;import+activate / deactivate
 *     各自限时,超时的记 busy 隔离到它真正落定(withDeadline)。
 *   - 工具 provider 记归属(providerOwner):停用只撤自己名下的。
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { registerToolProvider, unregisterToolProvider, listToolProviders, addonToolReport, toolProviderOrigin, type AddonToolConflict, type ToolAddonAttribution } from '../tools/toolRegistry.js';
import { engineAgentSettings } from './agentSettings.js';
import { pluginStartup, pluginsReady, pluginsUnavailable } from './startup.js';
import { registerPlugin, getPluginMeta, pluginsNeedingRestart, setPluginDormant, unregisterPlugin } from './registry.js';
import * as pluginStore from './settingsStore.js';
import { wechatRemote } from '../services/wechatRemote.js';
import { channelHub } from '../channels/hub.js';
import { channelSettings } from '../channels/config.js';
import { createTanguModule } from '../index.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createNoopBilling } from '../adapters/standalone/noopBilling.js';
import { createAiStudioProfile, createTanguProfile } from '../profiles/index.js';
import { currentRunUserId } from '../seams/runContext.js';
import { activeRunCount } from '../services/agentLoop.js';
import { createThinWorker } from '../adapters/httpWorkerHost.js';
import { createProfileStore } from '../profiles/profileStore.js';
import {
  activatePlugin, assertNativePluginsAllowed, cannotHotSwap, compareVersions, discoverPlugins, inspectPluginDisk, loadPlugin, orderByRequires,
  type AddonPluginSkip, type DiscoveredPlugin, type PluginRequirement,
} from './loader.js';
import { appendActivityLine } from '../services/userActivity.js';
import { addonNominationSupport, addonPackagesWithEngineHalf, bundleEffectiveId, inspectNominatedAddons, nominatedAddonFolders, seedBundleAgents, setNominatedAddons, type AddonIgnoredReason, type AddonUnsupportedReason } from './bundles.js';
import { createOfficialCloud, inspectOfficialEnginePlugin, officialBundleId } from './official.js';
import { attachPluginMcp, pluginMcpNameHolder, sanitizePluginMcpServers } from '../mcp/pluginServers.js';
import { attachPluginHooks } from '../hooks/pluginHooks.js';
import { attachPluginModes } from '../services/pluginModes.js';
import type {
  PluginCommand,
  PluginRouters,
  TanguPlugin,
  TanguPluginContext,
  TanguSdk,
} from './types.js';
import { inspectWorkspaceFolder } from '../workspace/tasks.js';
import { workspaceShellCapability } from '../sandbox/workspaceSandbox.js';
import type { AppProfile } from '../seams/appProfile.js';
import type { HostServices } from '../seams/hostServices.js';
import type { CloudBrainServices } from '../seams/cloudBrain.js';
import type { BillingServices } from '../seams/billing.js';

/** 按引用的运行时构建块——核心同一模块图（见文件头 P0）。 */
const sdk: Omit<TanguSdk, 'runs' | 'engines' | 'workspaces' | 'automation'> = {
  validateBrowserUrl,
  createTanguModule,
  createHttpBrain,
  createNoopBilling,
  createAiStudioProfile,
  createTanguProfile,
  currentRunUserId,
  activeRunCount,
  createThinWorker,
  createProfileStore,
  pluginStore,
  sendWechatMedia: (userId, sessionId, buffer, opts, signal) => wechatRemote.sendMediaForSession(userId, sessionId, buffer, opts, signal),
  channelSettings,
};

/** 一次激活的效果台账。停用时据此逐条撤销;撤销后 disposed=true,旧 ctx 的迟到注册一律忽略。 */
interface Instance {
  plugin?: TanguPlugin;
  /** 本次激活的官方判定(startEntry 里定,之后不变)。 */
  official?: boolean;
  disposed: boolean;
  runtimeDisposers: (() => void)[];
  /** activate 已成功返回:此后 registerRoutes 立即挂;之前先攒着(激活失败就不必挂)。 */
  activated: boolean;
  loaded?: { version: string; code?: string; resolution?: string };
  providerIds: Set<string>;
  /** 与所属条目共享同一个 Set:历次实例登记过的 meta 都记在条目上(卸载/消失时据此注销)。 */
  metaIds: Set<string>;
  commands: Map<string, PluginCommand>;
  routeMounters: ((r: PluginRouters) => void)[];
  /** 已跑进子 router 的挂载器个数。 */
  mounted: number;
  /** 本实例专属的三组子 router(有路由贡献且宿主 router 已知时才建);分发器只认活跃实例的这一份。 */
  routers?: PluginRouters;
  // 以下为宽契约的预留登记面（worker 不用）:
  profiles: Map<string, AppProfile>;
  hostAdapters: Map<string, (o: any) => { host: HostServices }>;
  brainAdapters: Map<string, (o: any) => CloudBrainServices>;
  billingAdapters: Map<string, (o: any) => BillingServices>;
  /** manifest 的 mcpServers / hooks 已登记(见 attachManifestExtras)。 */
  extrasAttached?: boolean;
  /** 拓展实例的 MCP:此刻加进 manager 的名字、因撞名没加的、撤销函数(每轮收敛重核,见 attachAddonExtras)。 */
  addonMcp?: { declared: string[]; names: string[]; skipped: Array<{ name: string; conflictsWith: AddonMcpConflict }>; off?: () => void };
  /** 拓展实例里因 id 已被别人占了而没登记的 meta(registerPlugin)。 */
  addonMetaSkipped?: string[];
  /** 拓展实例里因 provider id 已被别人占了而没登记的 provider(加前缀之后的 id)。 */
  addonProviderSkipped?: string[];
}

/** 拓展的 MCP server 为什么没加:用户 mcp.json 里有、某个普通插件声明了 / 占着、排在前面的拓展占了,或拿不准(MCP 没装配 / 还没就绪)。 */
export type AddonMcpConflict = { kind: 'user' } | { kind: 'plugin'; plugin: string } | { kind: 'addon'; package: string } | { kind: 'unknown' };

function newInstance(metaIds: Set<string> = new Set()): Instance {
  return {
    disposed: false,
    runtimeDisposers: [],
    activated: false,
    providerIds: new Set(),
    metaIds,
    commands: new Map(),
    routeMounters: [],
    mounted: 0,
    profiles: new Map(),
    hostAdapters: new Map(),
    brainAdapters: new Map(),
    billingAdapters: new Map(),
  };
}

function makeContext(d: DiscoveredPlugin, inst: Instance, official = false, shutdown?: AbortSignal): TanguPluginContext {
  const id = d.manifest.id;
  // 后台激活时已有请求在跑。注册仍按拓扑序占位,只有通过启用和依赖检查的实例才会挂上 manifest 贡献。
  const available = () => !shutdown || (inst.extrasAttached === true && !inst.disposed && !shutdown.aborted);
  let checkingOwnership = false;
  const visibleProvider = (p: import('../tools/toolRegistry.js').ToolProvider) =>
    shutdown ? { ...p, tools() { return available() || checkingOwnership ? p.tools.call(this) : []; } } : p;
  const toolAliases = new Map<string, string>();
  const metaAliases = new Map<string, string>();
  const namespace = (raw: string) => d.packageId ? `${id}:${raw}` : raw;
  // 拓展的归属标(宿主打,插件自己写的一律盖掉)。有它的 provider 只在工具名没人占时登记(toolRegistry addonToolPlan)。
  const addonTag: ToolAddonAttribution | undefined = d.addon ? { package: d.addon.folder, id: d.addon.id, extends: [...d.addon.extends] } : undefined;
  const marketScoped = (provider: import('../tools/toolRegistry.js').ToolProvider): import('../tools/toolRegistry.js').ToolProvider => !d.packageId ? provider : ({ ...provider, id: namespace(provider.id), tools: (...args) => provider.tools(...args).map(tool => {
    const name = `market_${tool.name.slice(0, 16)}_${createHash('sha256').update(id + ':' + tool.name).digest('hex').slice(0, 32)}`;
    toolAliases.set(tool.name, name);
    return { ...tool, name, definition: { ...tool.definition, function: { ...tool.definition.function, name } } };
  }) });
  // 拓展的 provider id 加前缀(拓展包目录 + 引擎插件 id):注册表同 id 整槽替换,不加的话拓展报一个和别人一样的 provider id
  // 就把人家的工具整组换掉了;同包两个引擎插件报同一个 id 也互不覆盖。
  const scopedProvider = (provider: import('../tools/toolRegistry.js').ToolProvider): import('../tools/toolRegistry.js').ToolProvider => {
    const p = marketScoped(provider);
    return addonTag ? { ...p, id: `addon:${addonTag.package}:${id}:${p.id}` } : p;
  };
  // 加了前缀仍撞上别人的槽位(核心 provider,或别的插件此刻占着):拓展不登记这个 provider。
  const addonProviderBlocked = (pid: string): boolean => {
    if (!addonTag) return false;
    const origin = toolProviderOrigin(pid);
    const owner = providerOwner.get(pid);
    if ((origin === null || origin === 'plugin') && (owner === undefined || owner === id)) return false;
    if (!inst.addonProviderSkipped?.includes(pid)) (inst.addonProviderSkipped ??= []).push(pid);
    console.warn(`[tangu] 拓展 ${addonTag.package} 的引擎插件 ${id} 登记的 provider "${pid}" 已被占用,不登记`);
    return true;
  };
  // 只有本实例的同步归属检查能看见自己刚登记的工具。仍经注册表校验定义、归属和拓展重名。
  const ownedToolNames = (automationOnly = false) => {
    if (inst.disposed || shutdown?.aborted) return [];
    checkingOwnership = true;
    try {
      return listToolProviders().filter(p => providerOwner.get(p.id) === id)
        .flatMap(p => p.tools().filter(t => !automationOnly || t.capabilities?.automationSafe).map(t => t.name));
    } finally { checkingOwnership = false; }
  };
  const translateTool = (name: string) => { ownedToolNames(); return toolAliases.get(name) || name; };
  const runs = createPluginRuns(id, () => !inst.disposed, off => inst.runtimeDisposers.push(off), ownedToolNames);
  const automation = createPluginAutomation(id, () => !inst.disposed, () => ownedToolNames(true));
  /** 本条目注册的通道 kind;通道撤了 service() 会抛,用时先看还在不在。 */
  const ownKinds = new Set<string>();
  const ownTasks = () => channelHub.kinds().filter((kind) => ownKinds.has(kind)).map((kind) => channelHub.service(kind).tasks);
  const live = (what: string): boolean => {
    if (!inst.disposed && !shutdown?.aborted) return true;
    console.warn(`[tangu] 插件 ${id} 已停用,忽略迟到的${what}注册`);
    return false;
  };
  return {
    registerCommand: (cmd) => {
      if (live('命令')) inst.commands.set(cmd.name, cmd);
    },
    registerToolProvider: (p) => {
      if (!live('工具')) return;
      p = scopedProvider(p);
      if (addonProviderBlocked(p.id)) return;
      inst.providerIds.add(p.id);
      providerOwner.set(p.id, id);
      registerToolProvider({ ...visibleProvider(p), origin: 'plugin', official, ownerPlugin: id, addon: addonTag }); // 全局注册表,append 在核心 builtin 之后;打 plugin 标(chat 正向面只认核心 provider)
    },
    registerSkillProvider: (provider) => {
      if (!live('技能')) return;
      if (shutdown) {
        const list = provider.list.bind(provider);
        provider = { id: provider.id, list: (ctx) => available() ? list(ctx) : Promise.resolve([]) };
      }
      inst.runtimeDisposers.push(registerPluginSkillProvider(id, provider));
    },
    registerAgentSettings: (contribution) => {
      if (!live('Agent settings')) return;
      inst.runtimeDisposers.push(engineAgentSettings.register({ id, name: d.manifest.name, version: d.manifest.version }, contribution, available));
    },
    registerModelProvider: (provider) => {
      if (!live('模型来源')) return;
      if (!deps().profile.capabilities.hostExec) throw new Error('Plugin model providers require a local engine');
      if (shutdown) {
        const list = provider.listModels.bind(provider);
        const resolve = provider.resolveModel.bind(provider);
        provider = {
          id: provider.id, stream: provider.stream.bind(provider),
          listModels: (ctx) => available() ? list(ctx) : Promise.resolve([]),
          resolveModel: (model, ctx) => available() ? resolve(model, ctx) : Promise.resolve(null),
        };
      }
      inst.runtimeDisposers.push(registerPluginModelProvider(id, provider));
    },
    registerResidentEngine: (host) => {
      if (!live('常驻引擎')) return;
      if (!deps().profile.capabilities.hostExec) throw new Error('A resident engine needs a local engine');
      if (shutdown) {
        const source = host;
        const connect = source.connect.bind(source);
        const settled = queue;
        host = {
          engineId: source.engineId,
          async connect(signal) {
            // 返回 null 会让宿主另起进程。必须等到确认启用或停用完成才能决定。
            if (!available()) await settled;
            signal?.throwIfAborted();
            shutdown.throwIfAborted();
            return available() ? connect(signal) : null;
          },
          onSession: event => { if (available()) source.onSession?.(event); },
          modelSeesImages: async (model, signal) => available() ? source.modelSeesImages?.(model, signal) : undefined,
        };
      }
      inst.runtimeDisposers.push(registerResidentEngineHost(id, host));
    },
    // folder 插件进统一注册表；图标只信宿主读到的包根 icon.png。
    // 捆绑包内嵌的引擎插件默认跟随捆绑包(桌面上捆绑包缺省即启用,且只给捆绑包一个开关、拨动时级联):
    // 它自报的 defaultEnabled:false 在产品里没有任何打开入口,只会造成「卡片开着、工具一个没有」——
    // 随 App 播种的电脑操作在新装机器上就是这样(09-25 Windows 实测)。显式开关(__enabled)照旧优先。
    registerPlugin: (meta) => {
      if (!live(' meta ')) return;
      if (d.packageId) {
        if (!metaAliases.has(meta.id)) metaAliases.set(meta.id, metaAliases.size === 0 || meta.id === d.packageId ? id : `market-${createHash('sha256').update(id + ':' + meta.id).digest('hex').slice(0, 48)}`);
        meta = { ...meta, id: metaAliases.get(meta.id)!, ...(meta.toolProvider ? { toolProvider: scopedProvider(meta.toolProvider) } : {}) };
      }
      // official 只认宿主的判定:插件自己在 provider 上写的值一律盖掉(registry.registerPlugin 展开 toolProvider 时保留它)。
      if (meta.toolProvider) meta = { ...meta, toolProvider: { ...visibleProvider(addonTag ? scopedProvider(meta.toolProvider) : meta.toolProvider), official, ownerPlugin: id, addon: addonTag } };
      if (shutdown && meta.promptSection) {
        const section = meta.promptSection;
        meta = { ...meta, promptSection(ctx) { return available() ? section.call(this, ctx) : ''; } };
      }
      // 拓展不许顶替别人的 meta(设置页条目、开关、提示词段):这个 id 已经登记着、又不归本条目 → 不登记,回报里写明。
      // 归属记在 addonMetaOwner(按条目的 metaIds 这个 Set 认人):普通插件后来登记同 id 就把归属拿走,拓展停 / 撤时不再碰它。
      if (addonTag) {
        if (getPluginMeta(meta.id) && addonMetaOwner.get(meta.id) !== inst.metaIds) {
          (inst.addonMetaSkipped ??= []).push(meta.id);
          console.warn(`[tangu] 拓展 ${addonTag.package} 的引擎插件 ${id} 登记的 meta "${meta.id}" 已被占用,不登记`);
          return;
        }
        if (meta.toolProvider && addonProviderBlocked(meta.toolProvider.id)) {
          const { toolProvider: _blocked, ...rest } = meta;
          meta = rest;
        }
        addonMetaOwner.set(meta.id, inst.metaIds);
      } else {
        const prev = addonMetaOwner.get(meta.id);
        if (prev) { prev.delete(meta.id); addonMetaOwner.delete(meta.id); }
      }
      inst.metaIds.add(meta.id);
      if (meta.toolProvider) { // registry 顺带注册的 provider 也进台账
        inst.providerIds.add(meta.toolProvider.id);
        providerOwner.set(meta.toolProvider.id, id);
      }
      registerPlugin({ ...meta, defaultEnabled: d.bundled || meta.defaultEnabled, source: 'folder', iconUrl: d.iconUrl });
    },

    registerProfile: (p) => {
      if (live(' profile ')) inst.profiles.set(p.appId, p);
    },
    registerHostAdapter: (aid, build) => {
      if (live('适配器')) inst.hostAdapters.set(aid, build);
    },
    registerBrainAdapter: (aid, build) => {
      if (live('适配器')) inst.brainAdapters.set(aid, build);
    },
    registerBillingAdapter: (aid, build) => {
      if (live('适配器')) inst.billingAdapters.set(aid, build);
    },
    registerRoutes: (mount) => {
      if (!live('路由')) return;
      inst.routeMounters.push(mount);
      if (inst.activated) mountRoutes(id, inst); // 激活完成之后才注册的路由:立即挂
    },
    registerScopedRoutes: (mount) => {
      if (!live('scoped routes')) return;
      // The directory discovered by the host is authoritative, never plugin-supplied IDs.
      const owner = d.bundled ? path.basename(path.dirname(path.dirname(d.dir))) : id;
      inst.routeMounters.push((r) => {
        const router = Router();
        router.use(authMiddleware);
        router.use((req, res, next) => {
          if (!deps().profile.capabilities.hostExec || req.headers['x-forsion-remote']) { res.status(403).json({ detail: 'Local plugin routes only' }); return; }
          next();
        });
        mount(router);
        r.userRouter.use(`/extensions/${owner}/${id}`, router);
      });
      if (inst.activated) mountRoutes(id, inst);
    },
    registerChannel: (spec) => {
      // owner 取发现目录(同 registerScopedRoutes),不信插件自报。停用时 stopEntry 跑 runtimeDisposers 摘掉。
      if (!live('通道')) return;
      ownKinds.add(spec.driver.kind);
      const owner = { engine: id, bundle: d.bundled ? path.basename(path.dirname(path.dirname(d.dir))) : null };
      inst.runtimeDisposers.push(channelHub.registerChannel(spec, owner, available() ? undefined : { settled: queue, available }));
    },
    channelCapabilities: { multiPeer: true, agentPin: true, sendApproval: true, workspace: true, remoteWorkspace: true },
    channelWorkspace: {
      capabilities: () => workspaceShellCapability(),
      inspect: async (folder) => { const r = await inspectWorkspaceFolder(String(folder)); return { path: r.root, folder: r.folder, git: r.git, ...(r.dirty === undefined ? {} : { dirty: r.dirty }) }; },
      cancelTask: async (key) => {
        const found = await Promise.all(ownTasks().map((tasks) => tasks.cancel(String(key))));
        return found.find((x) => x === 'stopped') ?? found.find((x) => x === 'over') ?? 'unknown';
      },
      continueTask: async (key) => {
        const found = ownTasks().map((tasks) => tasks.continue(String(key)));
        return found.find((x) => x === 'continued') ?? found.find((x) => x === 'not_waiting') ?? 'unknown';
      },
    },
    toolCapabilities: { approvalEdit: true },
    sdk: { ...sdk, runs: { ...runs, start: p => runs.start({ ...p, ...(p.toolNames ? { toolNames: p.toolNames.map(translateTool) } : {}) }) }, engines: pluginEngines,
      automation: {
        ...automation,
        save: (key, input) => automation.save(key, { ...input, tool: translateTool(input.tool) }),
        registerTrigger: (spec) => { const off = automation.registerTrigger(spec); inst.runtimeDisposers.push(off); return off; }, // 停用时 stopEntry 注销
      },
      workspaces: createPluginWorkspaces(id, path.join(tanguHome(), 'plugin-data', id), () => !inst.disposed) },
    // 只有官方插件(签名捆绑包,./official.ts)有这个键;其余插件的 ctx 上根本没有它(不是一个返回错误的空壳)。
    ...(official ? { cloud: createOfficialCloud(() => !inst.disposed, officialBundleId(path.basename(path.dirname(path.dirname(d.dir))))) } : {}),
    log: (msg) => console.log(`[plugin:${id}] ${msg}`),
    paths: {
      pluginDir: d.dir, dataDir: path.join(tanguHome(), 'plugin-data', id),
      // 包里的引擎那半:界面那半的插件数据文件夹(桌面 ctx.storage 同一个目录),见 types.ts
      ...(() => { const b = d.bundled ? bundleEffectiveId(path.dirname(path.dirname(d.dir))) : null; return b ? { bundleDataDir: path.join(tanguHome(), 'plugin-data', b) } : {}; })(),
    },
    activity: {
      append: (event, detail) => {
        // 强制插件命名空间前缀(与桌面 ctx.activity.log 同纪律);appendActivityLine 自身吞错,事件流是尽力而为的旁路。
        appendActivityLine(`plugin:${id}:${String(event || '')}`, detail as Record<string, any>);
      },
    },
  };
}

/** 列已发现插件（供 `tangu plugins`），不激活。 */
export function listPlugins(): { id: string; name: string; version: string; commands: string[] }[] {
  return discoverPlugins().map((d) => ({
    id: d.manifest.id,
    name: d.manifest.name,
    version: d.manifest.version,
    commands: d.manifest.commands ?? [],
  }));
}

/**
 * tui:若 `name` 命中某插件 manifest 声明的命令 → 激活该插件并运行;返回退出码;未命中返回 `null`。
 * 仅动态 import 命中的那一个插件（不 activate 其余，省去无关插件的依赖加载）。一次性台账,不进生命周期。
 */
export async function dispatchPluginCommand(name: string, argv: string[]): Promise<number | null> {
  const target = discoverPlugins().find((d) => (d.manifest.commands ?? []).includes(name));
  if (!target) return null;
  const inst = newInstance();
  try {
    await activatePlugin(target, makeContext(target, inst));
  } catch (e: any) {
    console.error(`[tangu] 插件 ${target.manifest.id} 激活失败:${e?.message || e}`);
    return 1;
  }
  const cmd = inst.commands.get(name);
  if (!cmd) {
    console.error(`[tangu] 插件 ${target.manifest.id} 未注册命令 "${name}"`);
    return 1;
  }
  const code = await cmd.run(argv);
  return typeof code === 'number' ? code : 0;
}

// ───────────────────────────── 生命周期 ─────────────────────────────

/** 每个已发现插件一条(跨多次激活存续)。键 = manifest id。 */
interface Entry {
  d: DiscoveredPlugin;
  /** 已 import 的模块对象:停用→启用复用,不重 import(ESM 模块永不卸载)。原地升级时清空并换新 gen。 */
  plugin?: TanguPlugin;
  /** plugin 这个模块对象 import 之前那次官方判定过没过。复用缓存模块时要它与当次判定**同时**为真:
   *  被篡改时 import 的模块,文件恢复原样后再启用也不能升成官方(Codex 10-27 #1)。 */
  pluginOfficial?: boolean;
  /** 入口破缓存代号(0 = 原始 URL)。 */
  gen: number;
  manifestOnly?: boolean;
  restartBlocked?: boolean;
  /** 当前实例;undefined = 休眠。 */
  inst?: Instance;
  /** 上次激活抛错:reconcile 不自动重试,直到显式拨开关或重扫发现代码变了。 */
  failed: boolean;
  lastError?: string;
  /** 正在离场(目录消失 / 卸载 / 升级换代):按「未启用」参与收敛,依赖者先停。 */
  leaving: boolean;
  /** 上一次 activate / deactivate 超时后还在后台跑:落定前不进收敛目标(见 withDeadline)。 */
  busy?: Promise<void>;
  metaIds: Set<string>;
}

/** 前置没满足的原因。 */
export type PluginWaitReason = 'missing' | 'version' | 'off' | 'waiting' | 'cycle';
export interface PluginWaitingFor { id: string; reason: PluginWaitReason; minVersion?: string; have?: string }

/** 「设置→插件」列表用的运行态。 */
export interface PluginStatus {
  /** 此刻正在运行。 */
  active: boolean;
  /** folder 插件取 manifest.version;编进 app 的 builtin 省略。 */
  version?: string;
  /** manifest 声明的前置(消毒后);没声明省略。 */
  requiresPlugins?: PluginRequirement[];
  /** 仅「已启用但因前置没齐而休眠」时给出。 */
  waitingFor?: PluginWaitingFor[];
  /** 上次激活抛错的消息。 */
  lastError?: string;
  /** 上一次 activate / deactivate 超时后还在后台跑(busy):落定后按开关自动收敛,这期间不会再激活它。 */
  settling?: boolean;
  /** 此刻在跑的实例名下注册的工具名(模型看到的名字),不含和核心工具或别的插件撞名的。桌面据此只让插件给自己引擎半身的工具挂结果卡片。 */
  tools?: string[];
  /** 在跑的实例过了官方签名判定(见 official.ts)。桌面据此放行官方插件给少数核心工具画结果卡(toolResultCards.ts)。 */
  official?: boolean;
  /** 来自被点名的拓展包:哪个拓展包(目录名 / 生效 id)、叠在哪几个原插件上。普通插件没有这个键。 */
  addon?: { package: string; id: string | null; extends: string[] };
}

/** 生命周期限时(测试改小)。超时只是不再等,对方仍在后台跑 —— 见 withDeadline。 */
export const lifecycleTimeouts = { activateMs: 30_000, deactivateMs: 5_000 };
// ponytail: ESM 模块永不卸载,每次热换代多留一份旧模块(闭包、缓冲区都在)。本进程换代满这么多次后一律按「需重启」
// 处理;要无限热升级得把插件放进可销毁的 worker / 子进程(Codex 10-02)。
const MAX_HOT_GENERATIONS = 20;

const entries = new Map<string, Entry>();
/** 工具 provider id → 最后注册它的插件。停用只撤自己名下的:两个插件撞了同一个 provider id 时后注册的覆盖前者,
 *  前者停用不许把后者的工具一起清掉(Codex 10-02)。 */
const providerOwner = new Map<string, string>();
// 随包自动化模板(automationTemplates.ts)要的两样:引擎插件的目录(认 automations/),和某几个插件名下声明了
// automationSafe 的工具(tool_call 只许调插件自己的,判法同 makeContext 里给 ctx.automation 的那份)。注入而非反向 import:
// 那边被路由引用,反向 import 会绕成 bootstrap → index → routes → 模板 → bootstrap 的环。
setTemplateEngineHost({
  plugins: () => [...entries.values()].filter((e) => !e.leaving).map((e) => ({
    id: e.d.manifest.id, dir: e.d.dir, ...(e.d.bundled ? { bundleDir: path.dirname(path.dirname(e.d.dir)) } : {}),
  })),
  automationSafeTools: (ids) => {
    const owners = new Set(ids);
    return listToolProviders().filter((p) => owners.has(providerOwner.get(p.id) ?? '')).flatMap((p) => p.tools().filter((t) => t.capabilities?.automationSafe).map((t) => t.name));
  },
  providerPlugin: (providerId) => providerOwner.get(providerId),
});
/** 拓扑序(同层 id 序)= 激活序;停用走逆序。随 entries 变化重算。 */
let order: string[] = [];
/** 已卸载但目录可能还没删的:id → 卸载时的指纹。重扫见到同指纹就不复活(DELETE → 删目录 → rescan 之间的竞态)。 */
const uninstalled = new Map<string, string>();
/** 宿主的三组核心 router(createTanguModule 之后由 activateAllPlugins 返回的函数登记;TUI 没有)。 */
let hostRouters: PluginRouters | undefined;
let genSeq = 0;
/** 本进程 import 过的入口 URL(含失败的)。同一路径删了又装回来时据此破缓存,否则拿到的是旧模块。 */
const importedUrls = new Set<string>();
const importedScopes = new Map<string, string | undefined>();
function resolutionChanged(d: DiscoveredPlugin): boolean {
  return importedScopes.has(d.dir) && (!d.resolutionDigest || importedScopes.get(d.dir) !== d.resolutionDigest);
}
let queue: Promise<unknown> = Promise.resolve();
let lifecycleSignal: AbortSignal | undefined;
/** 撤掉点名的拓展引擎插件:模块对象留着(按插件目录 + 指纹),再点名时同一份代码直接再 activate —— 不重 import、不占换代号
 *  (换代号进程级封顶 20,宿主每次暂停 / 恢复都会重新点名)。代码变了就作废,走新装的那条路。 */
const parkedAddons = new Map<string, { fingerprint: string; plugin: TanguPlugin; pluginOfficial?: boolean; gen: number }>();
/** 上一次发现时拓展包里因插件 id 已被别人占了而没装的引擎插件(回报用)。 */
let lastAddonPluginSkips: AddonPluginSkip[] = [];
/** 拓展登记的 meta 归谁:meta id → 那个拓展条目的 metaIds(Set 本身当身份)。只记拓展的;普通插件登记同 id 即收回。 */
const addonMetaOwner = new Map<string, Set<string>>();

/** 生命周期操作串行化。⚠️ 串行体内绝不能再 await 另一个串行操作(会自锁)。 */
function serial<T>(op: () => Promise<T>): Promise<T> {
  const run = queue.then(() => {
    lifecycleSignal?.throwIfAborted();
    return op();
  });
  queue = run.catch(() => {});
  return run;
}

// 绕过 setPluginEnabledLive 直接落盘的开关(channels 里开语音消息等):落盘后排一轮收敛。只排队不 await —— 由生命周期
// 自己的串行体触发时(setPluginEnabledLive 内部落盘)等不到它,排在后面空转一轮即可。
pluginStore.onPluginEnabledChange(() => {
  if (entries.size) void serial(reconcile).catch(() => {});
});

function newEntry(d: DiscoveredPlugin): Entry {
  return { d, gen: 0, failed: false, leaving: false, metaIds: new Set() };
}

/** 两次发现之间,这个 id 背后的东西从拓展换成了别的(或反过来、或换了一个拓展包):不当原地升级,当「旧的走、新的来」。 */
function addonOwnerChanged(a: DiscoveredPlugin, b: DiscoveredPlugin): boolean {
  return (a.addon?.folder ?? null) !== (b.addon?.folder ?? null);
}

/** 拓展条目撤掉点名时把模块对象停在 parkedAddons(见上)。还在后台收尾(busy)或需重启的不停:复用会和迟到的收尾打架。 */
function parkAddon(e: Entry): void {
  if (!e.d.addon || !e.plugin || e.busy || e.restartBlocked) return;
  parkedAddons.set(e.d.dir, { fingerprint: e.d.fingerprint, plugin: e.plugin, pluginOfficial: e.pluginOfficial, gen: e.gen });
}

/** 新条目是之前停着的同一份拓展代码 → 接回模块对象(startEntry 复用它,不 import)。 */
function unparkAddon(e: Entry): boolean {
  const p = e.d.addon ? parkedAddons.get(e.d.dir) : undefined;
  if (!p || p.fingerprint !== e.d.fingerprint) return false; // 代码不一样:记录留着(改回原来的字节时还能接回),这次走新装
  parkedAddons.delete(e.d.dir);
  Object.assign(e, { plugin: p.plugin, pluginOfficial: p.pluginOfficial, gen: p.gen });
  return true;
}

/** 发现一次,顺带记下拓展包里没让上的引擎插件。 */
function discoverWithAddons(requireComplete = false): DiscoveredPlugin[] {
  const sink = { addonSkipped: [] as AddonPluginSkip[], requireComplete };
  let found: DiscoveredPlugin[];
  try { found = discoverPlugins(sink); }
  catch (e) {
    if (requireComplete) throw new Error(pluginsUnavailable());
    throw e;
  }
  lastAddonPluginSkips = sink.addonSkipped;
  return found;
}

function reorder(): void {
  order = orderByRequires([...entries.values()].map((e) => e.d)).map((d) => d.manifest.id);
}

/**
 * 启用态:有同 id meta → 设置里的开关(含 defaultEnabled 回落);没登记 meta 的插件(如只注册命令的 forsion-worker、
 * 只挂裸 provider 的)在设置页没有开关 → 视为常开,与今日一致。离场中的按未启用算。
 */
function enabledOf(e: Entry): boolean {
  if (e.leaving) return false;
  const id = e.d.manifest.id;
  return getPluginMeta(id) ? pluginStore.isPluginEnabledSync(id) : true;
}

/** a 是否(传递地)依赖 b。 */
function dependsOn(a: string, b: string, seen = new Set<string>()): boolean {
  if (seen.has(a)) return false;
  seen.add(a);
  for (const r of entries.get(a)?.d.requiresPlugins ?? []) {
    if (r.id === b || dependsOn(r.id, b, seen)) return true;
  }
  return false;
}

/**
 * 逐条判前置。原因优先级固定(桌面同口径):missing → version → cycle → off → waiting —— 先静态(装没装、版本、环),
 * 后动态(开没开、在不在跑)。`isUp` = 该前置此刻(或收敛目标里)是否在跑。
 */
function unmetOf(e: Entry, isUp: (id: string) => boolean): PluginWaitingFor[] {
  const self = e.d.manifest.id;
  const out: PluginWaitingFor[] = [];
  for (const r of e.d.requiresPlugins) {
    const dep = entries.get(r.id);
    const mv = r.minVersion ? { minVersion: r.minVersion } : {};
    if (!dep) out.push({ id: r.id, reason: 'missing', ...mv });
    else if (r.minVersion && compareVersions(dep.d.manifest.version, r.minVersion) < 0) out.push({ id: r.id, reason: 'version', ...mv, have: String(dep.d.manifest.version ?? '') });
    else if (r.id === self || dependsOn(r.id, self)) out.push({ id: r.id, reason: 'cycle' });
    else if (!enabledOf(dep)) out.push({ id: r.id, reason: 'off' });
    else if (!isUp(r.id)) out.push({ id: r.id, reason: 'waiting' });
  }
  return out;
}

const TIMED_OUT = Symbol('timed out');

/**
 * 限时跑 op。op 自己抛 → 原样抛;超时 → 抛,并把还在跑的 op 记成条目的 busy:落定前 reconcile 不会再起这个条目 ——
 * 同一模块对象上叠两份 activate,或迟到的 deactivate 清掉新实例的模块级资源(Codex 10-02);落定后排一轮收敛。
 * 只排队,绝不在串行体里 await busy(会把整条生命周期链一起挂住)。
 */
async function withDeadline(e: Entry, what: string, ms: number, op: () => unknown): Promise<void> {
  const run = Promise.resolve().then(op);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    timer.unref?.();
  });
  try {
    if ((await Promise.race([run, deadline])) !== TIMED_OUT) return;
  } finally {
    clearTimeout(timer);
  }
  const busy: Promise<void> = Promise.all([e.busy, run.catch(() => {})]).then(() => {
    if (e.busy !== busy) return;
    e.busy = undefined;
    if (!lifecycleSignal?.aborted) void serial(reconcile).catch(() => {});
  });
  e.busy = busy;
  throw new Error(`${what} timed out after ${ms}ms`);
}

/** 激活一个条目的新实例(复用已 import 的模块;没有才 import)。失败 → 回滚台账、休眠、记 lastError,返回 false。 */
async function startEntry(e: Entry, shutdown = lifecycleSignal): Promise<boolean> {
  if (shutdown?.aborted) return false;
  const id = e.d.manifest.id;
  const inst = newInstance(e.metaIds);
  const loaded = { version: String(e.d.manifest.version ?? ''), code: e.d.codeDigest, resolution: e.d.resolutionDigest };
  e.inst = inst;
  let official = false;
  try {
    // import 与 activate 一起限时:吊死的连接 / 顶层 await 不许堵住整条生命周期链(重扫、开关、卸载全排在它后面)
    await withDeadline(e, 'activate', lifecycleTimeouts.activateMs, async () => {
      // 官方判定每次激活现做,且在首次 import 之前(升级 / 重扫换了代码就重新核;核不过照常加载,只是不当官方)。
      const admission = await inspectOfficialEnginePlugin(e.d);
      if (shutdown?.aborted) return;
      const verified = !!admission;
      const health = e.d.bundled && officialBundleId(path.basename(path.dirname(path.dirname(e.d.dir)))) === 'forsion-health';
      if (health && !admission) throw new Error('Health bundle signature verification failed');
      if (e.plugin) {
        assertNativePluginsAllowed(); // 复用已 import 的模块对象也要过沙箱闸
        official = verified && e.pluginOfficial === true;
      } else {
        official = verified;
        if (!e.gen && importedUrls.has(e.d.entryUrl)) e.gen = ++genSeq; // 卸载后同路径重装:破入口缓存
        importedUrls.add(e.d.entryUrl);
        importedScopes.set(e.d.dir, e.d.resolutionDigest);
        e.plugin = await loadPlugin(e.d, e.gen, admission ? admission.entry : undefined);
        e.pluginOfficial = verified;
      }
      if (shutdown?.aborted) return;
      inst.plugin = e.plugin;
      inst.official = official;
      await e.plugin.activate(makeContext(e.d, inst, official, shutdown));
    });
    if (shutdown?.aborted) {
      await stopEntry(e);
      return false;
    }
    inst.loaded = loaded;
    inst.activated = true;
    e.failed = false;
    e.lastError = undefined;
    mountRoutes(id, inst);
    return true;
  } catch (err: any) {
    e.failed = true;
    e.lastError = String(err?.message || err).slice(0, 500);
    console.warn(`[tangu] 插件 ${id} 激活失败,休眠:${e.lastError}`);
    await stopEntry(e); // 回滚已登记的半截效果,并给插件一次 deactivate 收尾
    return false;
  }
}

/** 停用当前实例:① deactivate(限时)② 撤 provider(保槽位)③ 摘路由 ④ 丢命令 ⑤ meta 休眠(仍列出)。 */
async function stopEntry(e: Entry): Promise<void> {
  const inst = e.inst;
  if (!inst) return;
  const id = e.d.manifest.id;
  inst.disposed = true; // 旧 ctx 从此失效
  for (const off of inst.runtimeDisposers.splice(0)) { try { off(); } catch { /* dispose independently */ } }
  const p = inst.plugin;
  if (p?.deactivate) {
    try {
      await withDeadline(e, 'deactivate', lifecycleTimeouts.deactivateMs, () => p.deactivate!());
    } catch (err: any) {
      console.warn(`[tangu] 插件 ${id} deactivate 失败(继续拆除):${err?.message || err}`);
    }
  }
  for (const pid of inst.providerIds) {
    if (providerOwner.get(pid) !== id) continue; // 已被别的插件同 id 覆盖:那是人家的
    unregisterToolProvider(pid);
    providerOwner.delete(pid);
  }
  inst.routers = undefined; // 分发器从下一个请求起就看不到它
  inst.routeMounters.length = 0;
  inst.commands.clear();
  inst.profiles.clear();
  inst.hostAdapters.clear();
  inst.brainAdapters.clear();
  inst.billingAdapters.clear();
  for (const mid of inst.metaIds) if (!e.d.addon || addonMetaOwner.get(mid) === inst.metaIds) setPluginDormant(mid);
  e.inst = undefined;
}

/** 收敛到不动点(有界):算目标集 → 逆拓扑停集合外的 → 拓扑启集合内的。激活抛错的(failed)不在目标里,不自动重试;
 *  上一次 activate / deactivate 还没落定的(busy)也不在,落定后自会排一轮。 */
async function reconcile(): Promise<void> {
  for (let round = 0; round < entries.size + 2; round++) {
    if (lifecycleSignal?.aborted) return;
    const target = new Set<string>();
    for (const id of order) {
      const e = entries.get(id);
      if (e && !e.failed && !e.busy && enabledOf(e) && !unmetOf(e, (x) => target.has(x)).length) target.add(id);
    }
    let changed = false;
    for (const id of [...order].reverse()) {
      const e = entries.get(id);
      if (e?.inst && !target.has(id)) {
        await stopEntry(e);
        changed = true;
      }
    }
    for (const id of order) {
      if (lifecycleSignal?.aborted) return;
      const e = entries.get(id);
      // 前置须**此刻**真在跑:同一轮里前置激活失败,依赖者这轮先不起,下一轮目标集会把它剔掉。
      if (e && !e.inst && target.has(id) && e.d.requiresPlugins.every((r) => entries.get(r.id)?.inst)) {
        await startEntry(e);
        changed = true;
      }
    }
    if (!changed) return attachManifestExtras();
  }
  console.warn('[tangu] 插件收敛未在上限轮数内到达不动点(忽略)');
  attachManifestExtras();
}

/**
 * 收敛落定后才给在跑的实例登记 manifest 里声明式的部分(mcpServers / hooks)—— 启动期「先全部激活一次再收敛」里
 * 随即休眠的插件不拉起子进程、不挂 hook。撤销函数进实例台账:停用 / 卸载 / 原地升级时 stopEntry 跑 runtimeDisposers 摘掉。
 */
function attachManifestExtras(): void {
  for (const e of entries.values()) {
    if (lifecycleSignal?.aborted) return;
    if (e.d.addon) continue; // 拓展的放到最后单独过(attachAddonExtras)
    const inst = e.inst;
    if (!inst?.activated || inst.disposed || inst.extrasAttached) continue;
    inst.extrasAttached = true;
    const { id, name, mcpServers, hooks } = e.d.manifest;
    for (const off of [
      attachPluginMcp(id, String(name || id), e.d.dir, mcpServers),
      attachPluginHooks(id, String(name || id), e.d.dir, hooks),
      // 插件模式(闸关着时什么都不登记);拓展包不走这里,第一版不许加模式。
      attachPluginModes(id, e.d.dir, e.d.manifest.modes, { version: String(e.d.manifest.version || ''), official: inst.official === true }),
    ]) if (off) inst.runtimeDisposers.push(off);
  }
  attachAddonExtras();
  if (lifecycleSignal && hostRouters) for (const [id, e] of entries) if (e.inst?.extrasAttached) mountRoutes(id, e.inst);
}

/** manifest 里声明的 MCP server 名(消毒后)。 */
function declaredMcpNames(e: Entry): string[] {
  return e.d.manifest.mcpServers === undefined ? [] : Object.keys(sanitizePluginMcpServers(e.d.manifest.mcpServers, e.d.manifest.id, e.d.dir));
}

/**
 * 拓展实例的 manifest 声明部分。hooks 和普通插件一样挂(只能看不能拦,pluginHooks 的白名单不动)。MCP 每轮收敛都重核:
 * server 名只在没人占时才加 —— 用户 mcp.json 的、任何普通插件 manifest 里声明的(在不在跑都算)、manager 里别人占着的、
 * 排在前面的拓展(按包目录名)的,一律让;后来的普通插件带来同名的,下一轮就把拓展那个摘掉。
 * ⚠️ manager 的名字归属是进程级的(见 mcp/manager.ts nameOwner:旧 run 的快照与会话里攒下的「总允许」按名字认),
 * 拓展先占过的名字摘掉后也不让给后来者,那个普通插件的 server 要等引擎重启才起来。
 */
function attachAddonExtras(): void {
  const addons = [...entries.values()].filter((e) => e.d.addon);
  if (!addons.length) return;
  const pluginNames = new Map<string, string>();
  for (const e of entries.values()) if (!e.d.addon) for (const n of declaredMcpNames(e)) if (!pluginNames.has(n)) pluginNames.set(n, e.d.manifest.id);
  const claimed = new Map<string, string>();
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  addons.sort((a, b) => cmp(a.d.addon!.folder, b.d.addon!.folder) || cmp(a.d.manifest.id, b.d.manifest.id));
  for (const e of addons) {
    if (lifecycleSignal?.aborted) return;
    const inst = e.inst;
    if (!inst?.activated || inst.disposed) continue;
    const { id, name, mcpServers, hooks } = e.d.manifest;
    if (!inst.extrasAttached) {
      inst.extrasAttached = true;
      const offHooks = attachPluginHooks(id, String(name || id), e.d.dir, hooks);
      if (offHooks) inst.runtimeDisposers.push(offHooks);
      const mcp: NonNullable<Instance['addonMcp']> = { declared: declaredMcpNames(e), names: [], skipped: [] };
      inst.addonMcp = mcp;
      inst.runtimeDisposers.push(() => { mcp.off?.(); mcp.off = undefined; mcp.names = []; });
    }
    const mcp = inst.addonMcp!;
    const want: string[] = [];
    const skipped: Array<{ name: string; conflictsWith: AddonMcpConflict }> = [];
    for (const n of mcp.declared) {
      const holder = pluginNames.has(n) || claimed.has(n) ? undefined : pluginMcpNameHolder(n);
      const c: AddonMcpConflict | undefined = pluginNames.has(n) ? { kind: 'plugin', plugin: pluginNames.get(n)! }
        : claimed.has(n) ? { kind: 'addon', package: claimed.get(n)! }
        : holder === null ? { kind: 'unknown' }
        : holder === '' ? { kind: 'user' }
        : holder !== undefined && holder !== id ? { kind: 'plugin', plugin: holder }
        : undefined;
      if (c) skipped.push({ name: n, conflictsWith: c });
      else { want.push(n); claimed.set(n, e.d.addon!.folder); }
    }
    mcp.skipped = skipped;
    if (want.length === mcp.names.length && want.every((n, i) => n === mcp.names[i])) continue;
    mcp.off?.(); // 先整组撤(同步移出 manager,stdio 子进程后台关),再按这一轮的名单加回(同一插件同名照样认领回来)
    mcp.off = want.length ? attachPluginMcp(id, String(name || id), e.d.dir, mcpServers, want) : undefined;
    mcp.names = mcp.off ? want : [];
  }
}

/** 彻底注销一个已停的条目(meta 也不再列出)。 */
function dropEntry(id: string): void {
  const e = entries.get(id);
  if (!e) return;
  if (e.d.addon) {
    // 拓展只注销自己名下的 meta:同 id 若已归普通插件(或拓展根本没登记上),那是人家的。
    for (const mid of e.metaIds) {
      if (addonMetaOwner.get(mid) !== e.metaIds) continue;
      addonMetaOwner.delete(mid);
      unregisterPlugin(mid);
    }
    pluginsNeedingRestart.delete(id); // 这份走了,它的「需重启」也跟着走(原先由 unregisterPlugin(id) 顺带清)
    entries.delete(id);
    return;
  }
  for (const mid of e.metaIds) unregisterPlugin(mid);
  unregisterPlugin(id);
  entries.delete(id);
}

/** 活跃实例 + 宿主 router 已知 → 把尚未挂的路由挂载器跑进本实例专属的子 router。 */
function mountRoutes(id: string, inst: Instance): void {
  if (lifecycleSignal && (!inst.extrasAttached || lifecycleSignal.aborted)) return;
  if (!hostRouters || inst.disposed || inst.mounted >= inst.routeMounters.length) return;
  inst.routers ??= { userRouter: Router(), dataRouter: Router(), adminRouter: Router() };
  for (; inst.mounted < inst.routeMounters.length; inst.mounted++) {
    try {
      inst.routeMounters[inst.mounted](inst.routers);
    } catch (err: any) {
      console.warn(`[tangu] 插件 ${id} 路由挂载失败:${err?.message || err}`);
    }
  }
}

/**
 * 宿主 router 上的唯一分发器:按插件 id 序把请求依次交给活跃实例的子 router,都不接就 next()。
 * 本身不处理任何请求(无路径中间件但完全透明),只在 standalone / TUI 装配,云端 microserver 不经这里。
 */
function dispatcher(key: keyof PluginRouters) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // 拓展的路由排在所有普通插件之后:同一路径永远是普通插件先接(没有拓展时与以前逐字相同)
    const ids = [...entries.keys()].sort();
    const subs = [...ids.filter((id) => !entries.get(id)?.d.addon), ...ids.filter((id) => entries.get(id)?.d.addon)]
      .map((id) => entries.get(id)?.inst?.routers?.[key]).filter((r): r is Router => !!r);
    let i = 0;
    const step = (err?: unknown): void => {
      if (err) return next(err);
      const sub = subs[i++];
      if (!sub) return next();
      sub(req, res, step);
    };
    step();
  };
}

/** activateAllPlugins 返回的挂载函数:每组核心 router 末尾(核心路由之后,与旧版同位)装一个分发器,补挂已激活实例的路由。 */
export function attachHostRouters(r: PluginRouters): void {
  if (hostRouters) return; // 只装一次
  hostRouters = r;
  r.userRouter.use(dispatcher('userRouter'));
  r.dataRouter.use(dispatcher('dataRouter'));
  r.adminRouter.use(dispatcher('adminRouter'));
  for (const [id, e] of entries) if (e.inst?.activated) mountRoutes(id, e.inst);
}

/**
 * standalone / TUI 启动:激活全部插件(按依赖拓扑序;无依赖时 = id 序,工具定义顺序与旧版逐字一致)——meta / defaultEnabled
 * 只有激活后才知道,所以照旧先全部激活一次,再收敛:未启用或前置没齐的立即 deactivate 休眠。
 * 返回把插件路由接到三组 router 的函数——**须在 `createTanguModule` 之后调用**（彼时 `configureTangu`/`deps()` 才就绪;
 * 路由挂载器内部可能读 `deps()`）。之后运行期激活的插件路由经分发器即时生效,不再需要重启。
 * standalone/TUI 先 createTanguModule 再激活:模型来源等注册需要真实 host/profile 做能力校验。
 */
export async function activateAllPlugins(onActivate?: (id: string) => void, shutdown?: AbortSignal, options?: { bundlesSeeded?: boolean }): Promise<(r: PluginRouters) => void> {
  await serial(async () => {
    if (shutdown) lifecycleSignal = shutdown;
    if (shutdown?.aborted) return;
    if (!options?.bundlesSeeded) await seedBundleAgents().catch(() => {});
    if (shutdown?.aborted) return;
    for (const d of discoverWithAddons()) if (!entries.has(d.manifest.id)) entries.set(d.manifest.id, newEntry(d));
    reorder();
    for (const id of order) {
      if (shutdown?.aborted) return;
      const e = entries.get(id)!;
      if (e.inst || e.failed || e.busy) continue;
      onActivate?.(id); // 启动阶段标记:某个插件的 import/activate 吊死时,standalone 能说出是谁
      await startEntry(e, shutdown);
    }
    if (shutdown?.aborted) return;
    onActivate?.('(reconcile)'); // 收敛不属于最后激活的那个插件,单独记一段
    await reconcile();
  });
  return attachHostRouters;
}

/**
 * 运行期重扫 = 与磁盘同步(市场装 / 更新 / 删插件后无需重启):
 *   - 新 id → 激活一次 + 收敛(新插件即时出现在列表、按开关生效);
 *   - 目录消失 → 依赖者先休眠,再 deactivate + 彻底注销 meta;
 *   - 同 id 指纹变了(manifest 版本 / 包内代码文件 mtime·size)→ 原地升级:停旧实例(依赖者先停)、带 `?tangu-gen=` 重新
 *     import 入口(同包 ESM 文件经模块钩子带上同一代号)、激活新模块、依赖者随收敛重启。破不了缓存的(cannotHotSwap:
 *     CommonJS / 自带 node_modules / 运行时没有模块钩子)与本进程换代已满的不热升级:老实例照跑,标 pluginsNeedingRestart,
 *     needsRestart=true。
 * addedIds / reloadedIds = 新代码**激活成功**的 id(失败的看列表 lastError);removedIds = 已注销的 id。
 */
export function rescanPlugins(): Promise<{ addedIds: string[]; reloadedIds: string[]; removedIds: string[]; needsRestart: boolean }> {
  return serial(async () => {
    await seedBundleAgents().catch(() => {}); // 市场装 bundle 后重扫即播种其内嵌 agent,无需重启
    // 失败后的重扫会放行续跑。清单没读全时不能按缺失项注销模型。
    const found = new Map(discoverWithAddons(pluginStartup?.status === 'failed').map((d) => [d.manifest.id, d]));
    for (const [id, fp] of [...uninstalled]) {
      if (found.get(id)?.fingerprint === fp) found.delete(id); // 还是被卸载的那一份(目录待删):别复活
      else uninstalled.delete(id); // 目录已删 / 重装了新代码:墓碑作废
    }
    const removedIds: string[] = [];
    const reloading: Entry[] = [];
    let needsRestart = false;
    for (const [id, e] of entries) {
      const d = found.get(id);
      if (!d || addonOwnerChanged(e.d, d)) { // 拓展的引擎插件让位给后来的同 id 普通插件(或反过来):旧的走、新的当新装
        e.leaving = true;
        removedIds.push(id);
      } else if (d.fingerprint === e.d.fingerprint) {
        e.d = d; // 代码没变:顺手刷新图标 / 前置等元数据
        if (e.restartBlocked) needsRestart = true;
        else pluginsNeedingRestart.delete(id); // disk rolled back to the running generation
      } else if (resolutionChanged(d) || cannotHotSwap(d) || genSeq >= MAX_HOT_GENERATIONS) {
        pluginsNeedingRestart.add(id); // 老实例照跑,如实标需重启
        needsRestart = true;
      } else {
        e.leaving = true;
        reloading.push(e);
      }
    }
    await reconcile(); // 离场者的依赖者先停,再停离场者本身
    for (const id of removedIds) dropEntry(id);
    for (const e of reloading) {
      const d = found.get(e.d.manifest.id)!;
      e.manifestOnly = !!d.codeDigest && d.codeDigest === e.d.codeDigest && d.manifest.version !== e.d.manifest.version;
      e.restartBlocked = false;
      Object.assign(e, { d, plugin: undefined, pluginOfficial: undefined, gen: ++genSeq, failed: false, lastError: undefined, leaving: false });
      pluginsNeedingRestart.delete(d.manifest.id);
    }
    const fresh = new Set<string>();
    for (const [id, d] of found) {
      if (entries.has(id)) continue;
      const e = newEntry(d);
      entries.set(id, e);
      if (unparkAddon(e)) { fresh.add(id); continue; } // 撤掉点名前停着的同一份拓展代码:接回模块对象
      if (resolutionChanged(d) || (importedUrls.has(d.entryUrl) && (cannotHotSwap(d) || genSeq >= MAX_HOT_GENERATIONS))) {
        // 同一路径本进程 import 过(删了又装回来),入口相对引入的旧模块还在缓存里 → 不拼凑新旧代码,重启后生效。
        e.failed = true;
        e.restartBlocked = true;
        e.lastError = 'Plugin code changed on disk; restart the engine to load it';
        pluginsNeedingRestart.add(id);
        needsRestart = true;
        continue;
      }
      fresh.add(id);
    }
    reorder();
    // 新来的与换代的各激活一次(meta / defaultEnabled 只有激活后才知道),再统一收敛(未启用 / 前置没齐的随即休眠)。
    const addedIds: string[] = [];
    const reloadedIds: string[] = [];
    for (const id of order) {
      const e = entries.get(id)!;
      if (fresh.has(id)) {
        if (await startEntry(e)) addedIds.push(id);
      } else if (reloading.includes(e) && !e.busy) { // 旧版 deactivate 还没落定 → 等它落定那轮收敛再起新版
        if (await startEntry(e)) reloadedIds.push(id);
      }
    }
    await reconcile();
    if (pluginStartup?.status === 'failed' && !lifecycleSignal?.aborted) pluginsReady();
    return { addedIds, reloadedIds, removedIds, needsRestart };
  });
}

/** 旧名(只激活全新 id 的年代);现与 rescanPlugins 同义。 */
export const activateNewPlugins = rescanPlugins;

// ───────────── 插件拓展的引擎那一半:点名 / 回报(12-18) ─────────────

/**
 * 宿主点名(PUT /agent/plugin-addons):`folders` 是此刻在跑的拓展的完整名单(整份替换,不设过期)。名单只在内存里。
 * 只动拓展的条目:名单里没有了的走停用路径(deactivate、撤工具 / 路由 / hooks / MCP / meta,模块对象停着待再点名),
 * 新来的激活一次再收敛;普通插件一个不碰(它们的换代、增删仍归 rescan)。拓展的技能跟着名单走,不用这里管(localSkills 每次现读)。
 */
export function setAddonNominationLive(folders: unknown): Promise<
  | { ok: true; rejected: string[]; report: AddonReport }
  | { ok: false; reason: 'invalid-body' }
  | { ok: false; reason: AddonUnsupportedReason; report: AddonReport }
> {
  return serial(async () => {
    const r = setNominatedAddons(folders);
    if (!r.ok) return r.reason === 'invalid-body' ? { ok: false as const, reason: r.reason } : { ...r, report: await addonReport() };
    await syncAddonEntries();
    // 回报在同一个串行体里算:描述的就是这一次点名之后的样子,不会混进紧跟着的下一次 PUT。
    return { ...r, report: await addonReport() };
  });
}

/** 让拓展条目和此刻的点名单一致(串行体内调用)。 */
async function syncAddonEntries(): Promise<void> {
  const found = new Map(discoverWithAddons().map((d) => [d.manifest.id, d]));
  const leaving: Entry[] = [];
  const displaced = new Set<string>(); // 拓展占着的 id 磁盘上已经有了普通插件:拓展走,普通插件这一轮就接上
  for (const e of entries.values()) {
    if (!e.d.addon) continue;
    const d = found.get(e.d.manifest.id);
    if (d && !addonOwnerChanged(e.d, d)) continue; // 还在名单里(代码变了的换代归 rescan)
    if (d && !d.addon) displaced.add(e.d.manifest.id);
    e.leaving = true;
    leaving.push(e);
  }
  await reconcile(); // 依赖者先停,再停离场者
  for (const e of leaving) {
    parkAddon(e);
    dropEntry(e.d.manifest.id);
  }
  const fresh = new Set<string>();
  for (const [id, d] of found) {
    if ((!d.addon && !displaced.has(id)) || entries.has(id)) continue;
    if (uninstalled.get(id) === d.fingerprint) continue; // 刚卸载、目录还没删的那一份:点名也不复活(同 rescan 的墓碑)
    const e = newEntry(d);
    entries.set(id, e);
    if (!unparkAddon(e) && (resolutionChanged(d) || (importedUrls.has(d.entryUrl) && (cannotHotSwap(d) || genSeq >= MAX_HOT_GENERATIONS)))) {
      e.failed = true;
      e.restartBlocked = true;
      e.lastError = 'Plugin code changed on disk; restart the engine to load it';
      pluginsNeedingRestart.add(id);
      continue;
    }
    fresh.add(id);
  }
  reorder();
  for (const id of order) if (fresh.has(id)) await startEntry(entries.get(id)!);
  await reconcile();
}

/** 回报里拓展的一个引擎插件。 */
export interface AddonEnginePluginReport { id: string; state: 'active' | 'failed' | 'pending' | 'inactive' | 'conflict'; needsRestart: boolean; lastError?: string; heldBy?: { kind: 'addon' | 'bundle' | 'plugin'; name?: string } }
export type AddonSkipped =
  | { kind: 'tool'; name: string; conflictsWith: AddonToolConflict }
  | { kind: 'skill'; name: string; conflictsWith: import('../skills/localSkills.js').AddonSkillConflict }
  | { kind: 'mcp'; name: string; conflictsWith: AddonMcpConflict }
  | { kind: 'plugin'; name: string; conflictsWith: { kind: 'addon' | 'bundle' | 'plugin'; name?: string } }
  | { kind: 'meta'; name: string }
  | { kind: 'provider'; name: string };
export interface AddonPackageReport {
  folder: string; id: string | null; extends: string[]; nominated: boolean;
  has: { tanguPlugins: boolean; skills: boolean; agents: boolean };
  enginePlugins: AddonEnginePluginReport[];
  tools: string[]; skills: string[]; mcpServers: string[];
  skipped: AddonSkipped[];
  needsRestart: boolean;
}
export type AddonReport =
  | { supported: false; reason: AddonUnsupportedReason }
  | { supported: true; version: 1; nominated: string[]; packages: AddonPackageReport[]; ignored: Array<{ entry: string; reason: AddonIgnoredReason }> };

/** 发现目录 → 回报里「谁占着」(不给绝对路径)。 */
function holderOf(d: DiscoveredPlugin | undefined): { kind: 'addon' | 'bundle' | 'plugin'; name?: string } {
  if (d?.addon) return { kind: 'addon', name: d.addon.folder };
  if (d?.bundled) return { kind: 'bundle', name: path.basename(path.dirname(path.dirname(d.dir))) };
  return { kind: 'plugin' };
}

/**
 * 回报(GET /agent/plugin-addons,也是能力探测:旧引擎这里 404)。每个拓展包:点没点名、装上了哪些引擎插件 / 工具 / 技能 / MCP、
 * 哪个因撞名没装(和谁撞)、哪个要重启引擎才生效。现算,不存:后来的插件让拓展让出来的,下一次读就看得到。
 * 技能只和内置、普通包、用户这三档比(Agent / 项目技能按 run,run 里撞上的照样让,这里看不到)。
 */
export async function addonReport(): Promise<AddonReport> {
  const support = addonNominationSupport();
  if (!support.supported) return { supported: false, reason: support.reason };
  const inspected = inspectNominatedAddons();
  const nominatedOk = new Set(inspected.flatMap((x) => (x.ok ? [x.pkg.folder] : [])));
  const { addonSkillOutcomes } = await import('../skills/localSkills.js'); // 动态 import:bootstrap 不静态牵 localSkills(模块环纪律同 bundles)
  const skillOutcomes = await addonSkillOutcomes();
  const toolRows = addonToolReport();
  const packages = new Map<string, AddonPackageReport>();
  const ensure = (pkg: { folder: string; id: string | null; extends: string[] }, has?: AddonPackageReport['has']): AddonPackageReport => {
    let r = packages.get(pkg.folder);
    if (!r) {
      r = { folder: pkg.folder, id: pkg.id, extends: [...pkg.extends], nominated: nominatedOk.has(pkg.folder), has: has ?? { tanguPlugins: false, skills: false, agents: false },
        enginePlugins: [], tools: [], skills: [], mcpServers: [], skipped: [], needsRestart: false };
      packages.set(pkg.folder, r);
    } else if (has) r.has = has;
    return r;
  };
  for (const p of addonPackagesWithEngineHalf()) ensure(p, { tanguPlugins: p.tanguPlugins, skills: p.skills, agents: p.agents });
  for (const x of inspected) if (x.ok) ensure(x.pkg);
  for (const e of entries.values()) {
    if (!e.d.addon) continue;
    const r = ensure(e.d.addon);
    const inst = e.inst;
    const loaded = inst?.activated && !inst.disposed;
    const needsRestart = pluginsNeedingRestart.has(e.d.manifest.id) || !!e.restartBlocked;
    r.enginePlugins.push({ id: e.d.manifest.id, state: loaded ? 'active' : e.failed ? 'failed' : inst || e.busy ? 'pending' : 'inactive', needsRestart, ...(e.lastError ? { lastError: e.lastError } : {}) });
    if (needsRestart) r.needsRestart = true;
    for (const mid of inst?.addonMetaSkipped ?? []) r.skipped.push({ kind: 'meta', name: mid });
    for (const pid of inst?.addonProviderSkipped ?? []) r.skipped.push({ kind: 'provider', name: pid });
    if (loaded && inst.addonMcp) {
      r.mcpServers.push(...inst.addonMcp.names);
      for (const s of inst.addonMcp.skipped) r.skipped.push({ kind: 'mcp', name: s.name, conflictsWith: s.conflictsWith });
    }
  }
  for (const skip of lastAddonPluginSkips) {
    const r = packages.get(skip.folder);
    if (!r) continue;
    const holder = holderOf(entries.get(skip.pluginId)?.d ?? [...entries.values()].find((x) => !x.d.addon && x.d.packageId === skip.pluginId)?.d);
    r.enginePlugins.push({ id: skip.pluginId, state: 'conflict', needsRestart: false, heldBy: holder });
    r.skipped.push({ kind: 'plugin', name: skip.pluginId, conflictsWith: holder });
  }
  for (const row of toolRows) {
    const r = packages.get(row.addon.package);
    if (!r) continue;
    r.tools.push(...row.tools);
    for (const s of row.skipped) r.skipped.push({ kind: 'tool', name: s.name, conflictsWith: s.conflictsWith });
  }
  for (const o of skillOutcomes) {
    const r = packages.get(o.package);
    if (!r) continue;
    r.skills.push(...o.installed);
    for (const s of o.skipped) r.skipped.push({ kind: 'skill', name: s.id, conflictsWith: s.conflictsWith });
  }
  const sortNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  for (const r of packages.values()) { r.tools.sort(sortNames); r.skills.sort(sortNames); r.mcpServers.sort(sortNames); }
  return {
    supported: true, version: 1,
    nominated: nominatedAddonFolders(),
    packages: [...packages.values()].sort((a, b) => sortNames(a.folder, b.folder)),
    ignored: inspected.flatMap((x) => (x.ok ? [] : [{ entry: x.entry, reason: x.reason }])),
  };
}

/** PUT /agent/plugins/:id/enabled:落盘开关(同旧),再现场收敛 —— 启用即激活(级联依赖者)、停用即 deactivate(依赖者先休眠)。
 *  显式拨开关 = 允许重试上次激活失败的插件。再启用复用已 import 的模块对象,不重 import。 */
export function setPluginEnabledLive(id: string, enabled: boolean): Promise<void> {
  return serial(async () => {
    await pluginStore.setPluginEnabled(id, enabled);
    const e = entries.get(id);
    if (e && !e.restartBlocked) {
      e.failed = false;
      e.lastError = undefined;
    }
    await reconcile();
    // 独立的引擎插件:它的模板实例跟着停 / 开(只翻开关;界面插件包那侧由桌面调 pause / resume,第 2 步接)
    if (e && !e.d.bundled) await switchTemplateInstances(e.d.manifest.id, enabled);
  });
}

/** 引擎插件停用 / 启用时翻它的模板实例;规则文件读不出来只记一笔,不挡生命周期。 */
async function switchTemplateInstances(pluginId: string, on: boolean): Promise<void> {
  try {
    const { setTemplateInstancesEnabled } = await import('../services/museTriggers.js');
    await setTemplateInstancesEnabled(pluginId, on, Date.now()); // 同一台机器的时钟,和界面点下去时取的 seq 同一口径
  } catch (err) {
    console.warn(`[plugins] template automations of ${pluginId} not ${on ? 'resumed' : 'paused'}:`, (err as Error)?.message ?? err);
  }
}

/** 卸载(DELETE /agent/plugins/:id、`tangu plugin uninstall`):依赖者先休眠,再 deactivate + 撤销 + 注销 meta。
 *  文件夹由调用方删;删之前的重扫不会把它复活(墓碑)。没进生命周期的 id(加载失败的孤儿 / builtin)照旧只注销 meta。 */
export function removePluginLive(id: string): Promise<void> {
  return serial(async () => {
    const e = entries.get(id);
    if (!e) {
      unregisterPlugin(id);
      return;
    }
    e.leaving = true;
    await reconcile();
    if (!e.d.bundled) await switchTemplateInstances(e.d.manifest.id, false);
    uninstalled.set(id, e.d.fingerprint);
    dropEntry(id);
    reorder();
  });
}

/** 从回收站放回来的同一份代码:撤掉卸载墓碑,下一次重扫照常加载。 */
export function forgetUninstalled(id: string): void { uninstalled.delete(id); }

/** Local market inspection must never invoke providers, expose paths or infer success from metadata. */
export function pluginRuntime(id: string) {
  const e = entries.get(id);
  if (!e) return null;
  const d = e.d;
  const dir = d.bundled ? path.dirname(path.dirname(d.dir)) : d.dir;
  const localRoot = d.bundled ? path.join(forsionSharedDir(), 'plugins') : pluginsDir();
  const source = path.dirname(dir) !== localRoot ? 'other' : d.bundled ? 'bundle' : 'plugin';
  const inst = e.inst;
  const loaded = inst?.activated && !inst.disposed ? inst.loaded : undefined;
  const state = loaded ? 'active' : e.failed ? 'failed' : inst || e.busy ? 'pending' : 'inactive';
  const disk = inspectPluginDisk(d);
  const comparison = !loaded?.code || !loaded.resolution || !disk?.codeDigest || !disk.resolutionDigest ? 'unknown'
    : loaded.code !== disk.codeDigest || loaded.resolution !== disk.resolutionDigest ? 'different'
    : loaded.version !== disk.version || e.manifestOnly ? 'manifest' : 'same';
  return {
    id, source, slug: path.basename(dir), state, comparison, needsRestart: pluginsNeedingRestart.has(id),
    ...(loaded?.version ? { loadedVersion: loaded.version } : {}),
    ...(disk?.version ? { diskVersion: disk.version } : {}),
  };
}

/** 列表用的运行态(同步读,不进串行队列)。没进生命周期的 meta(编进 app 的 builtin 等):active = 启用态,无 version。 */
export function pluginStatus(id: string): PluginStatus {
  const e = entries.get(id) ?? [...entries.values()].find((x) => x.metaIds.has(id));
  if (!e) return { active: pluginStore.isPluginEnabledSync(id) };
  const out: PluginStatus = { active: !!e.inst };
  if (e.d.manifest.version) out.version = String(e.d.manifest.version);
  if (e.d.requiresPlugins.length) out.requiresPlugins = e.d.requiresPlugins;
  if (!e.inst && enabledOf(e)) {
    const waiting = unmetOf(e, (x) => !!entries.get(x)?.inst);
    if (waiting.length) out.waitingFor = waiting;
  }
  if (e.lastError) out.lastError = e.lastError;
  if (e.busy && !e.inst) out.settling = true;
  if (e.d.addon) out.addon = { package: e.d.addon.folder, id: e.d.addon.id, extends: [...e.d.addon.extends] };
  if (e.inst) {
    // 一个名字只归一家:核心或别的插件也声明了同名工具(谁真正被执行取决于面与注册序)就谁都不报,桌面那边不认领、留通用记录
    const owners = new Map<string, Set<string>>();
    for (const p of listToolProviders()) {
      const owner = p.origin === 'plugin' ? (providerOwner.get(p.id) ?? `provider:${p.id}`) : '#core';
      for (const t of p.tools()) (owners.get(t.name) ?? owners.set(t.name, new Set()).get(t.name)!).add(owner);
    }
    const tools = [...owners].filter(([, o]) => o.size === 1 && o.has(e.d.manifest.id)).map(([name]) => name);
    if (tools.length) out.tools = tools;
    if (e.inst.official) out.official = true;
  }
  return out;
}
