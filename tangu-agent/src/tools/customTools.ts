/**
 * Agent 自定义工具（HTTP / JavaScript）的云端加载与执行。
 *
 * 两个来源（与客户端 agentRuntime 对齐）：
 *   ① custom_tools 表：按 agentConfig.enabledToolIds 选中 + 管理员强制(is_builtin+hidden)。
 *   ② 启用技能(skills_catalog.tools)里自带的 http/javascript 工具。
 *
 * 执行红线：
 *   - HTTP：模板插值 {{arg}} → SSRF 守卫(publicHttp，固定 DNS 地址和逐跳校验重定向) → 限时/限大小。
 *   - JavaScript：丢进 Docker node 沙箱（runNode，--network none）跑，绝不在主进程 eval。
 *     纯计算；需要联网的工具请用 http executor。
 */
import type { Tool, CustomToolRecord } from '../core/types.js';
import type { AssetsBrain } from '../seams/cloudBrain.js';
import { deps } from '../seams/runtime.js';
import { currentRunUserId, runCloudAccount, runCloudOwner } from '../seams/runContext.js';
import { bindToolDefinition, toolDefinitionIssue, toolDefinitionCurrent } from './toolDefinitionValidation.js';
import { fetchPublic, httpDeadline, readBodyCapped, type FetchedPage } from '../core/util/publicHttp.js';
import { runNode } from '../sandbox/dockerProvider.js';

const getSkill = (id: string) => deps().brain.assets.getSkill(id);

export interface CustomToolCtx {
  userId: string;
  sessionId: string;
  appId: string;
  signal?: AbortSignal;
  userTurnSignal?: AbortSignal;
}

export class CustomToolSteered extends Error {}

export interface LoadedCustomTool {
  name: string;
  definition: Tool;
  executor: 'http' | 'javascript';
  http?: { url: string; method: string; headers: Record<string, string>; bodyTemplate?: string; allowedStatuses?: number[] };
  code?: string;
  source: string; // 'custom_tools' | 'skill:<id>'
}

const HTTP_TIMEOUT_MS = 12_000;
const MAX_HTTP_BYTES = 256 * 1024;
const MAX_RESULT_CHARS = 8_000;
const MAX_REDIRECTS = 3;

function parseJsonMaybe<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as T; } catch { return fallback; }
  }
  return v as T;
}

function defaultParams(): any {
  return { type: 'object', properties: {}, required: [] };
}

function makeHttp(
  name: string, description: string, parameters: any,
  url: string, method: string | undefined, headers: any, bodyTemplate: string | undefined,
  source: string,
  allowedStatuses?: unknown,
): LoadedCustomTool {
  return {
    name,
    definition: { type: 'function', function: { name, description: description || '', parameters: parameters || defaultParams() } },
    executor: 'http',
    http: {
      url: String(url),
      method: (method || 'GET').toUpperCase(),
      headers: parseJsonMaybe<Record<string, string>>(headers, {}),
      bodyTemplate: bodyTemplate ? String(bodyTemplate) : undefined,
      allowedStatuses: Array.isArray(allowedStatuses) ? allowedStatuses.filter((n): n is number => Number.isInteger(n) && n >= 200 && n <= 599) : undefined,
    },
    source,
  };
}

function makeJs(name: string, description: string, parameters: any, code: string, source: string): LoadedCustomTool {
  return {
    name,
    definition: { type: 'function', function: { name, description: description || '', parameters: parameters || defaultParams() } },
    executor: 'javascript',
    code: String(code),
    source,
  };
}

function objectField(value: unknown, fallback: Record<string, any>): Record<string, any> {
  if (value == null) return fallback;
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid custom tool field');
  return parsed;
}

function fromCustomToolRow(r: CustomToolRecord): LoadedCustomTool | null {
  if (!r || !r.name || !r.executor) return null;
  const parameters = objectField(r.parameters, defaultParams());
  if (r.executor === 'http') {
    if (typeof r.url_template !== 'string' || !r.url_template.trim()) return null;
    const headers = objectField(r.headers, {});
    if (Object.values(headers).some(value => typeof value !== 'string')) return null;
    return makeHttp(r.name, r.description || '', parameters, r.url_template, r.method || 'GET', headers, undefined, 'custom_tools');
  }
  if (r.executor === 'javascript') {
    if (typeof r.code !== 'string' || !r.code.trim()) return null;
    return makeJs(r.name, r.description || '', parameters, r.code, 'custom_tools');
  }
  return null;
}

/** 技能自带工具（skills_catalog.tools 的一项）→ LoadedCustomTool（仅 http/javascript）。 */
function fromSkillTool(t: any, skillId: string): LoadedCustomTool | null {
  if (!t || !t.name) return null;
  const cfg = t.executorConfig || t.executor || null;
  const type = (cfg && cfg.type) || t.executorType;
  const parameters = t.parameters || defaultParams();
  if (type === 'http') {
    const url = cfg?.url || cfg?.url_template;
    if (!url) return null;
    return makeHttp(t.name, t.description || '', parameters, url, cfg?.method, cfg?.headers, cfg?.bodyTemplate, `skill:${skillId}`, cfg?.allowedStatuses);
  }
  if (type === 'javascript') {
    const code = cfg?.code;
    if (!code) return null;
    return makeJs(t.name, t.description || '', parameters, code, `skill:${skillId}`);
  }
  return null; // builtin / mcp / 未知 → 此处不处理
}

type Source = 'visible' | 'forced';
type ToolsById = Map<string, LoadedCustomTool>;
interface Snapshot {
  visible?: ToolsById;
  forced?: ToolsById;
}
interface TableEntry {
  partition: string;
  value?: Snapshot;
  pending?: Promise<Snapshot>;
  revoked?: boolean;
}

const tables = new WeakMap<AssetsBrain, Map<string | symbol, TableEntry>>();
const MAX_TABLES = 128;
type CustomToolTable = () => Promise<LoadedCustomTool[]>;
const grants = new WeakMap<LoadedCustomTool, (ctx: CustomToolCtx) => Promise<boolean>>();

function revokeOnDenial(assets: AssetsBrain, partition: string, error: any): void {
  if (error?.status !== 401 && error?.status !== 403) return;
  const cache = tables.get(assets);
  if (!cache) return;
  for (const [key, entry] of cache) if (entry.partition === partition) {
    entry.revoked = true;
    cache.delete(key);
  }
}

/** Catalog reads run outside a conversation. A denial still applies to outstanding grants. */
export async function listCustomToolCatalog(appId: string, userId: string): Promise<CustomToolRecord[]> {
  const { assets, cloud } = deps().brain;
  const binding = cloud?.runBinding?.();
  const account = binding?.account ?? binding?.credential ?? cloud?.accountBinding?.();
  try {
    return await assets.listCustomTools({ appId, visibleOnly: true });
  } catch (error) {
    revokeOnDenial(assets, JSON.stringify([account, userId, appId]), error);
    throw error;
  }
}

/**
 * The caller scopes reads to the activated Agent and its effective permissions.
 * A complete snapshot is returned immediately while both lists refresh. Wait for missing
 * lists on first use or after eviction. Without a scope, read once without caching.
 * Failed reads retain known definitions only. An account change or denial invalidates access.
 */
export function prefetchCustomToolTable(appId: string, agentConfig: any, scope: string | undefined): CustomToolTable {
  const { brain: { assets, cloud }, host } = deps();
  const binding = runCloudAccount();
  const owner = currentRunUserId();
  const sameAccount = () => {
    try { return binding === cloud?.accountBinding?.(); } catch { return false; }
  };
  const warn = (source: string) => {
    try { host.warn(`[agent-core] custom tools ${source} unavailable`); } catch { /* Never reject a background refresh. */ }
  };
  if (!sameAccount()) { warn('account'); return async () => []; }
  if (!assets) { warn('source'); return async () => []; }
  const wanted = new Set(Array.isArray(agentConfig?.enabledToolIds) ? agentConfig.enabledToolIds : []);
  const partition = JSON.stringify([runCloudOwner(), owner, appId]);
  // Unscoped reads cannot hit a snapshot, but their outstanding grants must receive denials too.
  const key = scope ? JSON.stringify([partition, binding, scope, [...wanted]]) : Symbol();
  const cache = tables.get(assets) ?? new Map<string | symbol, TableEntry>();
  const entry: TableEntry = cache.get(key) ?? { partition };
  tables.set(assets, cache);
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > MAX_TABLES) {
    const oldest = cache.keys().next().value!;
    cache.get(oldest)!.revoked = true;
    cache.delete(oldest);
  }

  const read = async (source: Source) => {
    try {
      const rows = source === 'visible'
        ? await assets.listCustomTools({ appId, visibleOnly: true })
        : await assets.listForcedCustomTools(appId);
      if (!Array.isArray(rows) || !sameAccount()) throw new Error('Unknown custom tool table');
      return rows;
    } catch (error: any) {
      revokeOnDenial(assets, partition, error);
      warn(source);
      return undefined;
    }
  };

  const previous = entry.value;
  if (!entry.pending) {
    entry.pending = Promise.all([read('visible'), read('forced')]).then(([visible, forced]) => {
      if (entry.revoked || !sameAccount()) return {};
      // Publish both lists together. A new record also supersedes a stale record in the
      // other list, including a forced tool that is now visible but not selected.
      const freshIds = new Set<string>();
      const freshNames = new Set<string>();
      const stale = new Set<LoadedCustomTool>();
      const collect = (source: Source, rows?: CustomToolRecord[]) => {
        const prior = previous?.[source];
        const tools: ToolsById = new Map();
        const keep = (id: string, tool = prior?.get(id)) => {
          if (tool && !tools.has(id)) { tools.set(id, tool); stale.add(tool); }
        };
        let unknownId = !rows;
        let damaged = false;
        for (const row of rows ?? []) {
          if (!row || typeof row.id !== 'string' || !row.id.trim()) { unknownId = damaged = true; continue; }
          if (source === 'visible' && !wanted.has(row.id)) { freshIds.add(row.id); continue; }
          try {
            const tool = fromCustomToolRow(row);
            if (!tool || toolDefinitionIssue(tool.definition)) throw new Error('Invalid custom tool');
            freshIds.add(row.id);
            freshNames.add(tool.name);
            tools.set(row.id, tool);
          } catch {
            damaged = true;
            keep(row.id);
          }
        }
        if (damaged) warn(source);
        if (unknownId || (damaged && !tools.size)) prior?.forEach((tool, id) => keep(id, tool));
        return !tools.size && !prior && (damaged || !rows) ? undefined : tools;
      };
      const next = { visible: collect('visible', visible), forced: collect('forced', forced) };
      for (const tools of [next.visible, next.forced]) {
        tools?.forEach((tool, id) => {
          if (stale.has(tool) && (freshIds.has(id) || freshNames.has(tool.name))) tools.delete(id);
        });
      }
      next.forced?.forEach((_, id) => next.visible?.delete(id));
      if (scope) entry.value = next;
      return next;
    }).finally(() => { entry.pending = undefined; });
  }
  const ready = previous?.visible && previous.forced ? previous : entry.pending;
  return async () => {
    const snapshot = await ready;
    if (!sameAccount() || entry.revoked) { warn('account'); return []; }
    const tools: LoadedCustomTool[] = [];
    const current = () => !entry.revoked && sameAccount();
    for (const source of ['visible', 'forced'] as const) {
      snapshot[source]?.forEach((value, id) => {
        const tool = structuredClone(value);
        bindToolDefinition(tool.definition, current);
        // The API has no permission revision. The model can see a cached definition,
        // but execution after approval needs a live grant for this exact implementation.
        grants.set(tool, async ctx => {
          if (ctx.appId !== appId || (owner && ctx.userId !== owner) || currentRunUserId() !== owner
            || runCloudAccount() !== binding || entry.revoked || !sameAccount()) return false;
          const rows = await read(source);
          if (!rows || entry.revoked || !sameAccount()) return false;
          const matches = rows.filter(r => r?.id === id);
          if (matches.length !== 1) return false;
          try {
            const current = fromCustomToolRow(matches[0]);
            return !!current && JSON.stringify(current) === JSON.stringify(tool);
          } catch { warn(source); return false; }
        });
        tools.push(tool);
      });
    }
    return tools;
  };
}

/** Merge the selected and forced tools before skill tools, keeping the first definition by name.
 * Omitting the prefetched table waits for an uncached read with the same failure and account checks. */
export async function loadCustomTools(appId: string, agentConfig: any, table?: CustomToolTable): Promise<LoadedCustomTool[]> {
  const enabledSkillIds: string[] = Array.isArray(agentConfig?.enabledSkillIds) ? agentConfig.enabledSkillIds : [];
  const byName = new Map<string, LoadedCustomTool>();
  const selected = table ?? prefetchCustomToolTable(appId, agentConfig, undefined);
  for (const t of await selected()) if (!byName.has(t.name)) byName.set(t.name, t);

  // ② 技能自带工具
  if (enabledSkillIds.length) {
    const skills = (await Promise.all(enabledSkillIds.map((id) => getSkill(id).catch(() => null)))).filter(Boolean) as any[];
    for (const s of skills) {
      const tools = parseJsonMaybe<any[]>(s.tools, []);
      if (!Array.isArray(tools)) continue;
      for (const raw of tools) {
        const t = fromSkillTool(raw, s.id);
        if (t && !byName.has(t.name)) byName.set(t.name, t);
      }
    }
  }

  return Array.from(byName.values());
}

// ── 执行 ─────────────────────────────────────────────────────────────────

function interpolate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const v = (args as any)[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

async function execHttp(tool: LoadedCustomTool, args: Record<string, unknown>, ctx: CustomToolCtx): Promise<string> {
  const cfg = tool.http!;
  // Shared transport validates and pins every hop; one deadline includes body consumption.
  const url = interpolate(cfg.url, args);
  const headers: Record<string, string> = { ...cfg.headers };
  const init: { method: string; headers: Record<string, string>; body?: string } = { method: cfg.method.toUpperCase(), headers };
  if (init.method !== 'GET' && init.method !== 'HEAD' && cfg.bodyTemplate) {
    init.body = interpolate(cfg.bodyTemplate, args);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const deadline = httpDeadline(ctx.signal, HTTP_TIMEOUT_MS);
  let dispatched = false;
  let page: FetchedPage | undefined;
  try {
    page = await fetchPublic(url, {
      ...init, signal: deadline.signal, maxRedirects: MAX_REDIRECTS,
      beforeDispatch: () => {
        ctx.userTurnSignal?.throwIfAborted();
        if (!toolDefinitionCurrent(tool.definition)) throw new Error('Custom tool authorization changed');
      },
      onDispatch: () => { dispatched = true; },
    });
    const { buf, truncated } = await readBodyCapped(page, MAX_HTTP_BYTES, deadline.signal);
    const ok = (page.status >= 200 && page.status < 300) || cfg.allowedStatuses?.includes(page.status);
    const prefix = ok ? '' : `Error: HTTP ${page.status}\n`;
    return (prefix + buf.toString('utf8')).slice(0, MAX_RESULT_CHARS) + (truncated ? '\n[Response truncated]' : '');
  } catch (e: any) {
    if (!dispatched && ctx.userTurnSignal?.aborted) throw new CustomToolSteered();
    const reason = deadline.signal.aborted ? (deadline.timedOut() ? 'HTTP request timed out' : 'HTTP request cancelled') : String(e?.message || e);
    const state = !dispatched ? 'Request not sent.'
      : !['GET', 'HEAD', 'OPTIONS'].includes(init.method)
        ? 'Upstream outcome unknown: the request may have completed. Cancellation does not roll it back. Check upstream state before retrying; do not automatically repeat this write.'
        : 'Request sent; response not completed.';
    return `Error: ${reason}. ${state}`;
  } finally {
    page?.destroy();
    deadline.dispose();
  }
}

const JS_SENTINEL = '__TANGU_RESULT__';

async function execJs(tool: LoadedCustomTool, args: Record<string, unknown>, ctx: CustomToolCtx): Promise<string> {
  // 包装：把 args 以 JSON 字面量内联，定义用户函数，执行(支持 async)，结果以哨兵前缀打印。
  const wrapper =
    `"use strict";\n` +
    `const args = ${JSON.stringify(args)};\n` +
    `(async () => {\n` +
    `  const __fn = (args) => {\n${tool.code}\n  };\n` +
    `  let __r = __fn(args);\n` +
    `  if (__r && typeof __r.then === 'function') __r = await __r;\n` +
    `  process.stdout.write("\\n${JS_SENTINEL}:" + JSON.stringify(__r === undefined ? null : __r));\n` +
    `})().catch((e) => { process.stderr.write(String((e && e.stack) || e)); process.exit(1); });\n`;

  const res = await runNode(wrapper, { signal: ctx.signal, kind: `node:${tool.name}` });
  if (res.aborted) return 'Error: tool execution aborted';
  if (res.timedOut) return 'Error: tool execution timed out';

  const idx = res.stdout.lastIndexOf(`${JS_SENTINEL}:`);
  if (idx >= 0) {
    const payload = res.stdout.slice(idx + JS_SENTINEL.length + 1).trim();
    return (payload || 'null').slice(0, MAX_RESULT_CHARS);
  }
  // 没拿到结果哨兵 → 报错（带 stderr/stdout 便于排查）
  const err = (res.stderr || res.stdout || `exit ${res.exitCode}`).trim();
  return `Error: ${err.slice(0, MAX_RESULT_CHARS)}`;
}

export async function executeCustomTool(
  tool: LoadedCustomTool,
  args: Record<string, unknown>,
  ctx: CustomToolCtx,
): Promise<string> {
  if (ctx.userTurnSignal?.aborted) throw new CustomToolSteered();
  if (tool.source === 'custom_tools') {
    ctx.signal?.throwIfAborted();
    const granted = await grants.get(tool)?.(ctx);
    if (ctx.userTurnSignal?.aborted) throw new CustomToolSteered();
    if (!granted || !toolDefinitionCurrent(tool.definition)) return 'Error: custom tool permission or implementation could not be verified. The tool did not run.';
    ctx.signal?.throwIfAborted();
  }
  if (tool.executor === 'http') return execHttp(tool, args, ctx);
  if (tool.executor === 'javascript') return execJs(tool, args, ctx);
  return `Error: unsupported executor`;
}
