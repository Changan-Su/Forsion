/**
 * 接缝装配点。一次性 configureTangu(deps),core 各处用 deps() 取注入的依赖
 * (避免给每个函数都加 ctx 参数的大改)。单进程单例;每个部署进程装配一次。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { __resetQuotaRelay } from '../llm/quotaRelay.js';
import type { HostServices } from './hostServices.js';
import type { CloudBrainServices } from './cloudBrain.js';
import type { BillingServices } from './billing.js';
import type { AppProfile } from './appProfile.js';
import type { McpManager } from '../mcp/manager.js';
import type { EngineManager } from '../engines/manager.js';
import type { StateStore } from './stateStore.js';
import { createProfileStore, type ProfileStore } from '../profiles/profileStore.js';
import { createSqlStateStore } from '../services/stateStore/sqlStateStore.js';
import { currentRunClientTag } from './runContext.js';

export interface TanguDeps {
  host: HostServices;
  brain: CloudBrainServices;
  billing: BillingServices;
  /** 基线 profile(配置驱动多 profile 的底座);ProfileStore 以它为基线 ⊕ 文件 ⊕ DB 覆盖。 */
  profile: AppProfile;
  /** 本部署明确服务的 app(worker 的 TANGU_APP_IDS);缺省 [profile.appId]。 */
  appIds?: string[];
  /** 可选:外部已建好的 ProfileStore;不传则 configureTangu 用 profile/appIds 自动建一个。 */
  profileStore?: ProfileStore;
  /** MCP 管理器(可选):仅 standalone/TUI 装配(~/.tangu/mcp.json);microserver/worker 不传 → 云端零影响。 */
  mcp?: McpManager;
  /** 外部 agent 引擎管理器(可选):仅 standalone/desktop 装配(host-only);microserver/worker 不传 → 云端零影响。 */
  engines?: EngineManager;
  /**
   * 状态存储接缝。不传 → 默认 SqlStateStore(直连 host.query,行为零变化:microserver/standalone/TUI/网关)。
   * thin worker 传 HttpStateStore(状态走 server,无本地 DB)。
   */
  state?: StateStore;
}

/** 装配后的内部形态:profileStore / state 必定存在(configureTangu 保证)。 */
interface ResolvedDeps extends TanguDeps {
  profileStore: ProfileStore;
  state: StateStore;
}

let _deps: ResolvedDeps | null = null;
let providerScope: AsyncLocalStorage<ResolvedDeps> | undefined;

function withClientTag(source: CloudBrainServices): CloudBrainServices {
  // client 是 run 级上下文,不是某一种模型调用的参数。统一在接缝咽喉继承,这样主模型、视觉辅助、
  // Historian、压缩、子代理/群聊等所有 build-payload 与显式 usage 记账都不会各自漏接。
  const rawLlm = source?.llm;
  return rawLlm?.buildProviderPayload
    ? {
        ...source,
        llm: {
          ...rawLlm,
          buildProviderPayload: (opts: any) => {
            const inherited = currentRunClientTag();
            return rawLlm.buildProviderPayload(
              opts?.client == null && inherited ? { ...opts, client: inherited } : opts,
            );
          },
        },
      }
    : source;
}

/** 装配依赖(microserver 适配器 / standalone bootstrap 各调一次)。 */
export function configureTangu(d: TanguDeps): void {
  const profileStore =
    d.profileStore ?? createProfileStore({ baseline: d.profile, seedAppIds: d.appIds });
  const state = d.state ?? createSqlStateStore();
  const brain = withClientTag(d.brain);

  const rawUsage = d.billing?.logApiUsage;
  const billing = typeof rawUsage === 'function'
    ? {
        ...d.billing,
        logApiUsage: (...args: any[]) => {
          const inherited = currentRunClientTag();
          if (args[11] == null && inherited) args[11] = inherited;
          return (rawUsage as any).apply(d.billing, args);
        },
      }
    : d.billing;

  providerScope = undefined;
  _deps = { ...d, brain, billing, profileStore, state };
}

/** Only the desktop host can request a reload. Publish after all provider adapters have been built. */
export function bindProviderReload(read: () => CloudBrainServices): () => boolean {
  const scope = new AsyncLocalStorage<ResolvedDeps>();
  providerScope = scope;
  return () => {
    if (!_deps || providerScope !== scope) return false;
    const brain = withClientTag(read());
    _deps = { ..._deps, brain };
    __resetQuotaRelay(); // 换过渠道配置,旧配置记下的额度耗尽不再作数
    return true;
  };
}

/** A queued run can start in its predecessor's async context. Always pin the latest table at entry. */
export function withProviderSnapshot<T>(fn: () => T): T {
  return providerScope && _deps ? providerScope.run(_deps, fn) : fn();
}

/** 取已装配的依赖;未装配即抛(防止漏调 configureTangu)。 */
export function deps(): ResolvedDeps {
  if (!_deps) throw new Error('[tangu] runtime not configured — call configureTangu() first');
  return providerScope?.getStore() ?? _deps;
}

export function isConfigured(): boolean {
  return _deps !== null;
}
