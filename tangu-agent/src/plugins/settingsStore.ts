/**
 * 插件设置/数据存储。
 *   全局:   ~/.tangu/plugins-config/<id>/{settings.json, files/<name>}
 *   按 agent: ~/.tangu/agents/<slug>/plugins/{<id>.json, <id>-files/<name>}
 * 启用状态 = 全局 settings.json 的 `__enabled`。读取值时用 schema default 兜底。
 * 运行时解析作用域:标量 全局 ⊕ 按 agent(agent 覆盖);image-list「该 agent 有非空则整组用其,否则全局」。
 * 同步缓存(sync 读供工具门禁 / wechatRemote);写后更新缓存(单进程)。
 */
import { perAccount } from '../core/accountScope.js';
import { promises as fsp } from 'node:fs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { tanguHome, agentsDir } from '../core/tanguHome.js';
import { getRawSection, updateSection } from '../core/config.js';
import { getPluginMeta } from './registry.js';

export type Scope = 'global' | { agentSlug: string };

const ENABLED_KEY = '__enabled';
const MAX_BLOB_BYTES = 5 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};

function sanitizeId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('invalid plugin id');
  return id;
}
function sanitizeFileName(n: string): string {
  const s = String(n || '').trim();
  if (!s || s.length > 200 || s.includes('/') || s.includes('\\') || s.includes('\0') || s.includes('..') || path.basename(s) !== s) {
    throw new Error('invalid file name');
  }
  return s;
}
function sanitizeSlug(slug: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) throw new Error('invalid slug');
  return slug;
}
const extOf = (n: string): string => (n.split('.').pop() || '').toLowerCase();

function settingsFileOf(id: string, scope: Scope): string {
  sanitizeId(id);
  return scope === 'global'
    ? path.join(tanguHome(), 'plugins-config', id, 'settings.json')
    : path.join(agentsDir(), sanitizeSlug(scope.agentSlug), 'plugins', `${id}.json`);
}
function filesDirOf(id: string, scope: Scope): string {
  sanitizeId(id);
  return scope === 'global'
    ? path.join(tanguHome(), 'plugins-config', id, 'files')
    : path.join(agentsDir(), sanitizeSlug(scope.agentSlug), 'plugins', `${id}-files`);
}
function cacheKey(id: string, scope: Scope): string {
  return scope === 'global' ? id : `${id}:${scope.agentSlug}`;
}

// 多账号模式按账号分(core/accountScope.ts);单人模式一张表,行为不变。
const cacheOf = perAccount(() => new Map<string, Record<string, any>>());

export function invalidateAgentPluginSettings(slugs: string[]): void {
  for (const key of cacheOf().keys()) {
    if (slugs.some(slug => key.endsWith(':'+slug))) cacheOf().delete(key);
  }
}

// 全局插件设置(含 __enabled)→ config.json 的 plugins.global[id](唯一真源);per-agent 留 agent 文件夹。
// 惰性迁移:某 id 未入 config → 回落 legacy ~/.tangu/plugins-config/<id>/settings.json,写时落 config。
function globalFrom(id: string, fromCfg: unknown): Record<string, any> {
  if (fromCfg && typeof fromCfg === 'object') return fromCfg as Record<string, any>;
  try { return JSON.parse(readFileSync(settingsFileOf(id, 'global'), 'utf8')) || {}; } catch { return {}; }
}
function readRaw(id: string, scope: Scope): Record<string, any> {
  const k = cacheKey(id, scope);
  const c = cacheOf().get(k);
  if (c) return c;
  let obj: Record<string, any> = {};
  if (scope === 'global') {
    obj = globalFrom(id, getRawSection('plugins')?.global?.[id]);
  } else {
    try { obj = JSON.parse(readFileSync(settingsFileOf(id, scope), 'utf8')) || {}; } catch { obj = {}; }
  }
  cacheOf().set(k, obj);
  return obj;
}
/** 把 patch 合并进某作用域的设置并落盘。global 在 config.json 锁内以磁盘最新值为底合并:本进程缓存可能已被
 *  别的进程(CLI / 桌面托管引擎)改旧,拿缓存合成整块写回会盖掉对方刚改的键(甚至把禁用的插件重新启用)。 */
async function writeRaw(id: string, scope: Scope, patch: Record<string, any>): Promise<void> {
  if (scope === 'global') {
    let obj: Record<string, any> = {};
    updateSection('plugins', (sec: any) => {
      obj = { ...globalFrom(id, sec?.global?.[id]), ...patch };
      return { ...(sec || {}), global: { ...(sec?.global || {}), [id]: obj } };
    });
    cacheOf().set(cacheKey(id, scope), obj);
    return;
  }
  const obj = { ...readRaw(id, scope), ...patch };
  const f = settingsFileOf(id, scope);
  await fsp.mkdir(path.dirname(f), { recursive: true });
  await fsp.writeFile(f, JSON.stringify(obj, null, 2), 'utf8');
  cacheOf().set(cacheKey(id, scope), obj);
}

function schemaDefaults(id: string): Record<string, any> {
  const out: Record<string, any> = {};
  for (const f of getPluginMeta(id)?.settings?.fields || []) {
    if (f.type === 'image-list') out[f.key] = [];
    else if ((f as any).default !== undefined) out[f.key] = (f as any).default;
  }
  return out;
}
function stripMeta(o: Record<string, any>): Record<string, any> {
  const { [ENABLED_KEY]: _omit, ...rest } = o;
  return rest;
}

// ── 启用(全局)──
export function isPluginEnabledSync(id: string): boolean {
  const g = readRaw(id, 'global');
  return ENABLED_KEY in g ? !!g[ENABLED_KEY] : !!getPluginMeta(id)?.defaultEnabled;
}
/** 开关落盘之后通知谁(插件生命周期 bootstrap 据此收敛):直接调本函数的路径(通道里开语音等)不经 setPluginEnabledLive,
 *  没有这一下插件会停在旧状态 —— 休眠的工具 / 路由直到下次重扫或重启才回来。 */
const enabledListeners = new Set<(id: string) => void>();
export function onPluginEnabledChange(cb: (id: string) => void): () => void {
  enabledListeners.add(cb);
  return () => { enabledListeners.delete(cb); };
}
export async function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  await writeRaw(id, 'global', { [ENABLED_KEY]: !!enabled });
  for (const cb of enabledListeners) {
    try { cb(id); } catch { /* 通知方的错不连累落盘方 */ }
  }
}

// ── 单作用域设置(供面板读写;含 default 兜底)──
export function getScopeSettings(id: string, scope: Scope): Record<string, any> {
  return { ...schemaDefaults(id), ...stripMeta(readRaw(id, scope)) };
}
export async function setScopeSettings(id: string, scope: Scope, patch: Record<string, any>): Promise<Record<string, any>> {
  await writeRaw(id, scope, patch);
  return getScopeSettings(id, scope);
}

// ── 运行时解析(全局 ⊕ 按 agent)──
export function getPluginSettingsSync(id: string, opts?: { agentSlug?: string }): Record<string, any> {
  let merged = { ...schemaDefaults(id), ...stripMeta(readRaw(id, 'global')) };
  if (opts?.agentSlug) {
    const ag = stripMeta(readRaw(id, { agentSlug: opts.agentSlug }));
    for (const f of getPluginMeta(id)?.settings?.fields || []) {
      if (!(f.key in ag)) continue;
      if (f.type === 'image-list') { if (Array.isArray(ag[f.key]) && ag[f.key].length) merged[f.key] = ag[f.key]; }
      else merged[f.key] = ag[f.key];
    }
  }
  return merged;
}
/** image-list 数据落在哪个作用域(用于读对应 blob)。该 agent 有非空 → agent,否则 global。 */
export function resolveImageListScope(id: string, field: string, agentSlug?: string): Scope {
  if (agentSlug) {
    const ag = readRaw(id, { agentSlug });
    if (Array.isArray(ag[field]) && ag[field].length) return { agentSlug };
  }
  return 'global';
}

// ── blob(image-list 图片)──
export interface PluginFileMeta { name: string; size: number; mimeType: string }
export async function listPluginFiles(id: string, scope: Scope): Promise<PluginFileMeta[]> {
  const dir = filesDirOf(id, scope);
  let names: string[];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const out: PluginFileMeta[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    try {
      const st = await fsp.stat(path.join(dir, name));
      if (st.isFile()) out.push({ name, size: st.size, mimeType: MIME_BY_EXT[extOf(name)] || 'application/octet-stream' });
    } catch { /* ignore */ }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
export async function readPluginFile(id: string, scope: Scope, name: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const safe = sanitizeFileName(name);
  try {
    return { buffer: await fsp.readFile(path.join(filesDirOf(id, scope), safe)), mimeType: MIME_BY_EXT[extOf(safe)] || 'application/octet-stream' };
  } catch { return null; }
}
export async function writePluginFile(id: string, scope: Scope, name: string, buf: Buffer): Promise<string> {
  const safe = sanitizeFileName(name);
  if (!buf?.length) throw new Error('empty file');
  if (buf.length > MAX_BLOB_BYTES) throw new Error('file too large (max 5MB)');
  const dir = filesDirOf(id, scope);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, safe), buf);
  return safe;
}
export async function deletePluginFile(id: string, scope: Scope, name: string): Promise<void> {
  await fsp.rm(path.join(filesDirOf(id, scope), sanitizeFileName(name)), { force: true });
}

/** 卸载:把设置交给回收站 —— 返回要挪走的路径(legacy 目录、插件数据目录、每个 Agent 的覆盖与 blob)和全局设置的快照,
 *  并从 config 段与内存缓存里拿掉。挪文件、插件文件夹、重启都由调用方负责;恢复用 restorePluginGlobal 写回快照。 */
export async function takePluginData(id: string): Promise<{ paths: string[]; global: unknown }> {
  sanitizeId(id);
  let global: unknown;
  updateSection('plugins', (sec: any) => {
    if (!sec?.global || !(id in sec.global)) return undefined;
    const { [id]: taken, ...rest } = sec.global;
    global = taken;
    return { ...sec, global: rest };
  });
  const paths = [path.join(tanguHome(), 'plugins-config', id), path.join(tanguHome(), 'plugin-data', id)];
  let slugs: string[] = [];
  try {
    slugs = (await fsp.readdir(agentsDir(), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* 无 agents 目录 */ }
  for (const slug of slugs) paths.push(path.join(agentsDir(), slug, 'plugins', `${id}.json`), path.join(agentsDir(), slug, 'plugins', `${id}-files`));
  for (const k of [...cacheOf().keys()]) {
    if (k === id || k.startsWith(`${id}:`)) cacheOf().delete(k);
  }
  return { paths, global };
}

/** 命令行卸载(`tangu plugin uninstall`)的硬删:同 takePluginData,但不进回收站。plugin-data 留着(老行为)。 */
export async function clearPluginData(id: string): Promise<void> {
  const { paths } = await takePluginData(id);
  for (const p of paths) if (path.basename(path.dirname(p)) !== 'plugin-data') await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
}

export function restorePluginGlobal(id: string, value: unknown): void {
  sanitizeId(id);
  if (value === undefined) return;
  updateSection('plugins', (sec: any) => ({ ...(sec || {}), global: { ...(sec?.global || {}), [id]: value } }));
  for (const k of [...cacheOf().keys()]) if (k === id || k.startsWith(`${id}:`)) cacheOf().delete(k);
}

/** 路由层解析 ?scope=global|agent:<slug> → Scope。 */
export function parseScope(raw: string | undefined): Scope {
  const s = String(raw || 'global');
  if (s === 'global' || s === '') return 'global';
  if (s.startsWith('agent:')) return { agentSlug: sanitizeSlug(s.slice('agent:'.length)) };
  throw new Error('invalid scope');
}
