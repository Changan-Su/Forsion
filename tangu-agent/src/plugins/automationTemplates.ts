/**
 * 插件随包自动化模板(2026-12-18):`<插件目录>/automations/<key>.json`,界面插件(共享域 plugins/<id>/,同 bundles.ts 认 skills/)
 * 和引擎插件(tangu-plugin 目录)都认,由引擎读。模板本身不是规则、不占 50 条帽;用户点「启用」才按它建一条
 * `plugin:<插件id>:<key>` 的规则(实例),实例上记 origin(哪个模板、哪一版、代入了什么参数)。
 *
 * 落盘格式(写死,不改形状):
 *   { "formatVersion": 1, "name": {zh,en}, "description"?: {zh,en},
 *     "params"?: [{ key, type: db|file|folder|number|text|agent, name: {zh,en}, default? }],
 *     "rule": { …validateTriggerInput 收的 TriggerInput,不写 desc / enabled / id… } }
 * 参数位 `{{param.<key>}}` 只在 rule 的字符串值里替换;整串就是一个占位符且参数是 number → 换成数字。
 * 别的 `{{…}}`(运行时的 `{{row.字段}}` 等)一个字符都不动。
 *
 * 不变量:
 *   - 模板读不出 / 无效:列表里记「无效 + 原因」,**不当它不存在,更不据此动已有实例**(同步只在模板有效、可读时才写)。
 *   - 规则文件读不出来:严格读抛错,任何路径都不写回(museTriggers.loadTriggersStrict)。
 *   - 用户改过的(edited)不盖;含 agent_run / send_message / agent_slug 的模板(needsReview)不自动建、不自动同步。
 *   - origin / edited 不进任何给模型看的文本。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { bundleDirs, bundleEffectiveId } from './bundles.js';
import { isValidSlug } from '../agents/agentRegistry.js';
import {
  loadTriggersStrict, rewriteTemplateInstances, triggerContentKey, validateTriggerInput, PLUGIN_TRIGGER_ID_RE,
  type MuseTrigger, type TriggerContent, type TriggerInput, type TriggerOrigin, type ValidatedTrigger,
} from '../services/museTriggers.js';

export const TEMPLATE_DIR = 'automations';
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PARAM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const PLUGIN_ID_RE = /^[a-z0-9-]+$/;
const REV_RE = /^[0-9a-f]{12}$/;
export const PARAM_TYPES = ['db', 'file', 'folder', 'number', 'text', 'agent'] as const;
export type TemplateParamType = typeof PARAM_TYPES[number];
export const MAX_TEMPLATES = 16;
export const MAX_TEMPLATE_BYTES = 32 * 1024;
const MAX_PARAMS = 8;
const NAME_CHARS = 60;
const DESC_CHARS = 200;
const PARAM_VALUE_CHARS = 1000;
/** 占位符全形:`{{param.` 开头、到 `}}` 为止。里面不是已声明的 key = 模板无效(拼错的 key 不许静默留成字面量)。 */
const PARAM_REF = /\{\{param\.([^{}]*)\}\}/g;
const WHOLE_PARAM = /^\{\{param\.([a-zA-Z][a-zA-Z0-9_]{0,31})\}\}$/;

export interface LocalizedText { zh: string; en: string }
export interface TemplateParam { key: string; type: TemplateParamType; name: LocalizedText; default?: string | number }
export type TemplateLocale = 'zh' | 'en';
export type ParamValues = Record<string, string | number>;

/** 列表里的一项。invalid 有值 = 无效(name 等可能缺)。 */
export interface PluginTemplate {
  key: string;
  name?: LocalizedText;
  description?: LocalizedText;
  params?: TemplateParam[];
  rev?: string;
  invalid?: string;
  /** 规则里有 agent_run / send_message(或旧式 agent_slug):不自动建,交构建器让用户看过再存。 */
  needsReview: boolean;
  /** 有效模板的 rule(内部用,不进 HTTP 列表)。 */
  rule?: Record<string, unknown>;
}

/** 引擎插件那一半由 bootstrap 注入(见那边 setTemplateEngineHost 的注释);测试直接注入假的。 */
export interface EnginePluginRef { id: string; dir: string; bundleDir?: string }
interface TemplateEngineHost { plugins(): EnginePluginRef[]; automationSafeTools(engineIds: string[]): string[] }
let engineHost: TemplateEngineHost = { plugins: () => [], automationSafeTools: () => [] };
export function setTemplateEngineHost(h: TemplateEngineHost): void { engineHost = h; }

/** 同步 / 启用要的环境:vault(db_changed 解析用)和「这个工具能不能进这个插件的 tool_call」。 */
export interface TemplateEnv { vaultPath?: string; toolOk: (plugin: string, tool: string) => boolean }

export const isTemplatePluginId = (id: string): boolean => PLUGIN_ID_RE.test(id);
export const templateInstanceId = (plugin: string, key: string): string => `plugin:${plugin}:${key}`;

/** 键排序的规范 JSON(rev 用)。 */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const templateRev = (parsed: unknown): string => createHash('sha256').update(canonicalJson(parsed)).digest('hex').slice(0, 12);

/** 这个插件的模板根:界面插件包(生效 id 相同)的 automations/,和 manifest id 相同的引擎插件目录里的 automations/。 */
function templateRoots(plugin: string): string[] {
  const roots: string[] = [];
  for (const dir of bundleDirs()) if (bundleEffectiveId(dir) === plugin) roots.push(path.join(dir, TEMPLATE_DIR));
  for (const e of engineHost.plugins()) if (e.id === plugin) roots.push(path.join(e.dir, TEMPLATE_DIR));
  return [...new Set(roots)];
}

/** 插件自己的、声明了 automationSafe 的工具:同 id 的引擎插件,加上该界面插件包里内嵌的引擎插件。 */
export function pluginAutomationSafeTools(plugin: string): string[] {
  const bundles = new Set(bundleDirs().filter((d) => bundleEffectiveId(d) === plugin).map((d) => path.resolve(d)));
  const ids = engineHost.plugins().filter((e) => e.id === plugin || (e.bundleDir && bundles.has(path.resolve(e.bundleDir)))).map((e) => e.id);
  return ids.length ? engineHost.automationSafeTools(ids) : [];
}

const goodText = (n: unknown, max: number): n is LocalizedText => !!n && typeof n === 'object'
  && [(n as LocalizedText).zh, (n as LocalizedText).en].every((s) => typeof s === 'string' && !!s.trim() && s.length <= max && !/[\r\n]/.test(s));

/** 字符串值里的占位符(不看对象键)。 */
function paramRefs(node: unknown, out: Set<string>): void {
  if (typeof node === 'string') { for (const m of node.matchAll(PARAM_REF)) out.add(m[1]); return; }
  if (Array.isArray(node)) { for (const x of node) paramRefs(x, out); return; }
  if (node && typeof node === 'object') for (const x of Object.values(node)) paramRefs(x, out);
}

/** 需要人看过再存:起 agent run 或以 agent 身份发消息。 */
export function ruleNeedsReview(rule: Record<string, unknown> | undefined): boolean {
  if (!rule) return false;
  if (typeof rule.agent_slug === 'string' && rule.agent_slug.trim()) return true;
  return Array.isArray(rule.actions) && rule.actions.some((a) => a && typeof a === 'object' && ['agent_run', 'send_message'].includes(String((a as { type?: unknown }).type)));
}

function checkParamValue(p: TemplateParam, v: unknown): string | null {
  if (p.type === 'number') return typeof v === 'number' && Number.isFinite(v) ? null : `Parameter "${p.key}" must be a number`;
  if (typeof v !== 'string' || !v.trim()) return `Parameter "${p.key}" must be non-empty text`;
  if (v.length > PARAM_VALUE_CHARS) return `Parameter "${p.key}" is longer than ${PARAM_VALUE_CHARS} characters`;
  if (p.type === 'db' && !/\.db$/i.test(v.trim())) return `Parameter "${p.key}" must be a .db table`;
  if (p.type === 'agent' && !isValidSlug(v.trim())) return `Parameter "${p.key}" must be an agent id`;
  return null;
}

/** 校验一份已解析的模板;返回无效原因或 null。 */
function templateProblem(t: Record<string, unknown>): string | null {
  if (t.formatVersion !== 1) return 'formatVersion must be 1';
  if (!goodText(t.name, NAME_CHARS)) return `name needs zh and en, one line of at most ${NAME_CHARS} characters`;
  if (t.description !== undefined && !goodText(t.description, DESC_CHARS)) return `description needs zh and en, one line of at most ${DESC_CHARS} characters`;
  const params = t.params ?? [];
  if (!Array.isArray(params) || params.length > MAX_PARAMS) return `params must be a list of at most ${MAX_PARAMS}`;
  const keys = new Set<string>();
  for (const p of params as TemplateParam[]) {
    if (!p || typeof p !== 'object' || !PARAM_KEY_RE.test(String(p.key))) return `Invalid param key: ${String(p?.key)}`;
    if (keys.has(p.key)) return `Param "${p.key}" is declared twice`;
    keys.add(p.key);
    if (!PARAM_TYPES.includes(p.type)) return `Param "${p.key}" has an invalid type`;
    if (!goodText(p.name, NAME_CHARS)) return `Param "${p.key}" needs a name in zh and en, one line of at most ${NAME_CHARS} characters`;
    if (p.default !== undefined) { const e = checkParamValue(p, p.default); if (e) return `Default of param "${p.key}": ${e}`; }
  }
  const rule = t.rule;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return 'rule must be an object';
  for (const k of ['desc', 'enabled', 'id']) if (Object.hasOwn(rule, k)) return `rule must not set "${k}"`;
  const refs = new Set<string>();
  paramRefs(rule, refs);
  for (const r of refs) if (!keys.has(r)) return `rule uses undeclared parameter "{{param.${r}}}"`;
  return null;
}

function parseTemplate(key: string, raw: string): PluginTemplate {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (e) { return { key, invalid: `Not valid JSON: ${(e as Error).message}`, needsReview: false }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { key, invalid: 'Template must be a JSON object', needsReview: false };
  const t = parsed as Record<string, unknown>;
  const rev = templateRev(parsed);
  const problem = templateProblem(t);
  const rule = t.rule && typeof t.rule === 'object' && !Array.isArray(t.rule) ? t.rule as Record<string, unknown> : undefined;
  const needsReview = ruleNeedsReview(rule);
  if (problem) return { key, rev, invalid: problem, needsReview, ...(goodText(t.name, NAME_CHARS) ? { name: t.name } : {}) };
  return {
    key, rev, needsReview, rule,
    name: t.name as LocalizedText,
    ...(t.description !== undefined ? { description: t.description as LocalizedText } : {}),
    params: (t.params as TemplateParam[] | undefined) ?? [],
  };
}

/**
 * 一个插件的全部模板(按 key 排序)。`automations/` 不存在 = 没有模板;读目录失败 = `ok:false`(「不知道」,调用方不据此写)。
 * 单个文件:不是真文件(符号链接等)、超过 32 KB、多出 16 个、文件名不合 key、两个根里同名 —— 都记成无效,不静默丢。
 */
export async function listPluginTemplates(plugin: string): Promise<{ ok: true; templates: PluginTemplate[] } | { ok: false; error: string }> {
  const files: Array<{ key: string; file: string }> = [];
  for (const root of templateRoots(plugin)) {
    let st;
    try { st = await fs.lstat(root); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return { ok: false, error: `Template folder unreadable: ${(e as Error).message}` };
    }
    if (!st.isDirectory()) continue; // 符号链接 / 文件:同 bundles.ts 的符号链接纪律,不认
    let names: string[];
    try { names = await fs.readdir(root); } catch (e) { return { ok: false, error: `Template folder unreadable: ${(e as Error).message}` }; }
    for (const n of names) if (n.endsWith('.json') && !n.startsWith('.')) files.push({ key: n.slice(0, -'.json'.length), file: path.join(root, n) });
  }
  files.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.file < b.file ? -1 : 1));
  const out: PluginTemplate[] = [];
  const seen = new Set<string>();
  for (const { key, file } of files) {
    if (seen.has(key)) {
      const first = out.find((t) => t.key === key)!;
      Object.assign(first, { invalid: 'Template key is defined twice', rule: undefined });
      continue;
    }
    seen.add(key);
    if (!KEY_RE.test(key)) { out.push({ key, invalid: 'File name must be a key of lowercase letters, digits and hyphens', needsReview: false }); continue; }
    if (out.length >= MAX_TEMPLATES) { out.push({ key, invalid: `A plugin ships at most ${MAX_TEMPLATES} templates`, needsReview: false }); continue; }
    try {
      const st = await fs.lstat(file);
      if (!st.isFile()) { out.push({ key, invalid: 'Template must be a regular file', needsReview: false }); continue; }
      if (st.size > MAX_TEMPLATE_BYTES) { out.push({ key, invalid: `Template is larger than ${MAX_TEMPLATE_BYTES / 1024} KB`, needsReview: false }); continue; }
      out.push(parseTemplate(key, await fs.readFile(file, 'utf8')));
    } catch (e) {
      out.push({ key, invalid: `Template unreadable: ${(e as Error).message}`, needsReview: false });
    }
  }
  return { ok: true, templates: out };
}

/**
 * 参数:给的优先,没给(undefined / null / 空串)取 default,都没有 = 缺。`strict`(同步用存下的参数)时多出来的键也算对不上。
 */
export function resolveParams(t: PluginTemplate, raw: unknown, strict = false): { ok: true; values: ParamValues } | { ok: false; error: string } {
  const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const declared = t.params ?? [];
  if (strict) for (const k of Object.keys(given)) if (!declared.some((p) => p.key === k)) return { ok: false, error: `Parameter "${k}" is no longer declared` };
  const values: ParamValues = {};
  for (const p of declared) {
    let v = Object.hasOwn(given, p.key) ? given[p.key] : undefined;
    if (v === undefined || v === null || v === '') v = p.default;
    if (v === undefined) return { ok: false, error: `Missing parameter "${p.key}"` };
    const e = checkParamValue(p, v);
    if (e) return { ok: false, error: e };
    values[p.key] = typeof v === 'string' ? v.trim() : v as number;
  }
  return { ok: true, values };
}

/** 代入:只走字符串值、单趟替换(代入结果不再扫);整串一个 number 占位符 → 数字。别的 `{{…}}` 原样。 */
export function substituteParams(node: unknown, values: ParamValues, types: Record<string, TemplateParamType>): unknown {
  if (typeof node === 'string') {
    const whole = WHOLE_PARAM.exec(node);
    if (whole && types[whole[1]] === 'number' && Object.hasOwn(values, whole[1])) return values[whole[1]];
    return node.replace(PARAM_REF, (m, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : m));
  }
  if (Array.isArray(node)) return node.map((x) => substituteParams(x, values, types));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) out[k] = substituteParams(v, values, types);
    return out;
  }
  return node;
}

/** 代入后的规则输入(= 构建器 / 规则路由收的那份 body;desc 取当前语言的模板名)。 */
export function templateInput(t: PluginTemplate, values: ParamValues, locale: TemplateLocale): TriggerInput & Record<string, unknown> {
  const types = Object.fromEntries((t.params ?? []).map((p) => [p.key, p.type])) as Record<string, TemplateParamType>;
  const rule = substituteParams(t.rule ?? {}, values, types) as Record<string, unknown>;
  return { ...rule, desc: t.name?.[locale] ?? '' };
}

/** 实例现在 desc 用的是哪种语言(origin 不存语言):等于哪个模板名就是哪个,否则看有没有中日韩文字。 */
export function localeOfDesc(desc: string, name?: LocalizedText): TemplateLocale {
  if (name?.zh === desc) return 'zh';
  if (name?.en === desc) return 'en';
  return /[㐀-鿿豈-﫿]/.test(desc) ? 'zh' : 'en';
}

/** 代入 → validateTriggerInput → tool_call 只许本插件的 automationSafe 工具。needsReview 的模板不在这里判(调用方先分流)。 */
export function buildTemplateRule(plugin: string, t: PluginTemplate, values: ParamValues, locale: TemplateLocale, env: TemplateEnv):
  { ok: true; value: ValidatedTrigger; input: TriggerInput & Record<string, unknown> } | { ok: false; error: string } {
  if (t.invalid || !t.rule) return { ok: false, error: t.invalid ?? 'Template is invalid' };
  const input = templateInput(t, values, locale);
  const v = validateTriggerInput({ ...input, enabled: true }, { allowToolCall: true, ...(env.vaultPath ? { vaultPath: env.vaultPath } : {}) });
  if (!v.ok) return v;
  for (const a of v.value.actions ?? []) {
    if (a.type === 'tool_call' && !env.toolOk(plugin, a.tool)) return { ok: false, error: `Tool "${a.tool}" is not an automation-safe tool of this plugin` };
  }
  return { ok: true, value: v.value, input };
}

/** 模板定的内容是全量的:没写的 actions / only / maxPerDay = 清空(不是「保留旧值」)。 */
export function fullContent(v: ValidatedTrigger): TriggerContent {
  return { desc: v.desc, cond: v.cond, prompt: v.prompt, cooldownHours: v.cooldownHours, agentSlug: v.agentSlug, actions: v.actions ?? null, only: v.only ?? null, maxPerDay: v.maxPerDay ?? null };
}

export const isTemplateInstanceOf = (t: MuseTrigger, plugin: string, key?: string): t is MuseTrigger & { origin: TriggerOrigin } =>
  t.origin?.kind === 'plugin-template' && t.origin.plugin === plugin && (key === undefined || t.origin.key === key)
  && t.id === templateInstanceId(plugin, t.origin.key);

/** 把一条实例按某版模板重建:参数对不上、needsReview、校验不过 → null(不动)。 */
function rebuildFor(plugin: string, t: MuseTrigger & { origin: TriggerOrigin }, tpl: PluginTemplate, env: TemplateEnv):
  { content: TriggerContent; origin: TriggerOrigin } | null {
  if (tpl.invalid || !tpl.rev || tpl.needsReview) return null;
  const p = resolveParams(tpl, t.origin.params ?? {}, true);
  if (!p.ok) return null;
  const b = buildTemplateRule(plugin, tpl, p.values, localeOfDesc(t.desc, tpl.name), env);
  if (!b.ok) return null;
  return { content: fullContent(b.value), origin: { kind: 'plugin-template', plugin, key: tpl.key, rev: tpl.rev, ...(Object.keys(p.values).length ? { params: p.values } : {}) } };
}

/**
 * 模板同步(引擎启动插件加载完一次、GET 列表时一次):实例 origin.rev ≠ 当前模板 rev 时 ——
 * 没 edited 的按存的参数重建内容并更新 rev;参数对不上 / 要人看过 / 校验不过 / edited 的不动(列表里 updateAvailable)。
 * 模板目录读不出、模板没了或无效:实例不动。规则文件读不出来:抛错,不写。
 */
export async function syncPluginTemplates(plugin: string, env: TemplateEnv): Promise<string[]> {
  if (!isTemplatePluginId(plugin)) return [];
  const listed = await listPluginTemplates(plugin);
  if (!listed.ok) return [];
  const byKey = new Map(listed.templates.map((t) => [t.key, t]));
  return rewriteTemplateInstances((t) => {
    if (!isTemplateInstanceOf(t, plugin) || t.edited) return null;
    const tpl = byKey.get(t.origin.key);
    if (!tpl || tpl.rev === t.origin.rev) return null;
    return rebuildFor(plugin, t, tpl, env);
  });
}

/** 启动时:所有有模板实例的插件各同步一次。 */
export async function syncAllPluginTemplates(env: TemplateEnv): Promise<string[]> {
  const plugins = new Set((await loadTriggersStrict()).filter((t) => t.origin?.kind === 'plugin-template').map((t) => t.origin!.plugin));
  const out: string[] = [];
  for (const p of plugins) out.push(...await syncPluginTemplates(p, env));
  return out;
}

/** 列表项(HTTP):不带 rule;实例只认 origin 对得上的那条。 */
export function templateListItem(t: PluginTemplate, plugin: string, rules: MuseTrigger[]) {
  const inst = rules.find((r) => r.id === templateInstanceId(plugin, t.key) && isTemplateInstanceOf(r, plugin, t.key));
  return {
    key: t.key,
    ...(t.name ? { name: t.name } : {}),
    ...(t.description ? { description: t.description } : {}),
    params: t.params ?? [],
    ...(t.rev ? { rev: t.rev } : {}),
    ...(t.invalid ? { invalid: t.invalid } : {}),
    needsReview: t.needsReview,
    ...(inst ? { instance: { id: inst.id, enabled: inst.enabled, edited: !!inst.edited, updateAvailable: !t.invalid && !!t.rev && inst.origin?.rev !== t.rev } } : {}),
  };
}

/** 重置:按实例存的参数用当前模板重建内容,清 edited,rev 更新;启停不动。 */
export async function resetTemplateInstance(plugin: string, key: string, env: TemplateEnv):
  Promise<{ ok: true; trigger: MuseTrigger } | { ok: false; status: number; error: string; draft?: Record<string, unknown> }> {
  const id = templateInstanceId(plugin, key);
  const inst = (await loadTriggersStrict()).find((t) => t.id === id);
  if (!inst || !isTemplateInstanceOf(inst, plugin, key)) return { ok: false, status: 404, error: 'No instance of this template' };
  const listed = await listPluginTemplates(plugin);
  if (!listed.ok) return { ok: false, status: 500, error: listed.error };
  const tpl = listed.templates.find((t) => t.key === key);
  if (!tpl) return { ok: false, status: 404, error: 'Template not found' };
  if (tpl.invalid || !tpl.rev) return { ok: false, status: 400, error: tpl.invalid ?? 'Template is invalid' };
  const p = resolveParams(tpl, inst.origin.params ?? {}, true);
  if (!p.ok) return { ok: false, status: 400, error: `Saved parameters no longer fit the template: ${p.error}` };
  const locale = localeOfDesc(inst.desc, tpl.name);
  const origin: TriggerOrigin = { kind: 'plugin-template', plugin, key, rev: tpl.rev, ...(Object.keys(p.values).length ? { params: p.values } : {}) };
  if (tpl.needsReview) return { ok: false, status: 200, error: 'needs-review', draft: { ...templateInput(tpl, p.values, locale), id, enabled: inst.enabled, origin } };
  const b = buildTemplateRule(plugin, tpl, p.values, locale, env);
  if (!b.ok) return { ok: false, status: 400, error: b.error };
  const content = fullContent(b.value);
  const changed = await rewriteTemplateInstances((t) => (t.id === id && isTemplateInstanceOf(t, plugin, key) ? { content, origin, clearEdited: true } : null));
  const after = (await loadTriggersStrict()).find((t) => t.id === id);
  if (!changed.length || !after) return { ok: false, status: 409, error: 'The instance changed while resetting; try again' };
  return { ok: true, trigger: after };
}

/** 规则路由收到的 origin(构建器存 needsReview 草稿时带回):校验形状,且必须和 id 对得上。 */
export function parseOriginInput(raw: unknown, id: string | undefined): { ok: true; value: TriggerOrigin } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'origin must be an object' };
  const o = raw as Record<string, unknown>;
  if (o.kind !== 'plugin-template') return { ok: false, error: 'origin.kind must be plugin-template' };
  if (typeof o.plugin !== 'string' || !isTemplatePluginId(o.plugin)) return { ok: false, error: 'origin.plugin is invalid' };
  if (typeof o.key !== 'string' || !KEY_RE.test(o.key)) return { ok: false, error: 'origin.key is invalid' };
  if (typeof o.rev !== 'string' || !REV_RE.test(o.rev)) return { ok: false, error: 'origin.rev is invalid' };
  if (id !== templateInstanceId(o.plugin, o.key) || !PLUGIN_TRIGGER_ID_RE.test(id)) return { ok: false, error: 'origin does not match the rule id' };
  if (o.params !== undefined && (!o.params || typeof o.params !== 'object' || Array.isArray(o.params))) return { ok: false, error: 'origin.params must be an object' };
  return { ok: true, value: { kind: 'plugin-template', plugin: o.plugin, key: o.key, rev: o.rev, ...(o.params ? { params: o.params as ParamValues } : {}) } };
}

/**
 * 构建器存 needsReview 草稿(新建):按当前模板把 origin 补全(参数按模板校验、补默认值),并判断用户在构建器里是否改过
 * 代入后的内容(改过 → 建出来就是 edited)。模板没了 / 无效 / 版本变了 → 拒绝(草稿是旧版的,重开)。
 */
export async function originForSave(origin: TriggerOrigin, saved: ValidatedTrigger, env: TemplateEnv):
  Promise<{ ok: true; origin: TriggerOrigin; edited: boolean } | { ok: false; status: number; error: string }> {
  const listed = await listPluginTemplates(origin.plugin);
  if (!listed.ok) return { ok: false, status: 500, error: listed.error };
  const tpl = listed.templates.find((t) => t.key === origin.key);
  if (!tpl) return { ok: false, status: 404, error: 'Template not found' };
  if (tpl.invalid || !tpl.rev) return { ok: false, status: 400, error: tpl.invalid ?? 'Template is invalid' };
  if (tpl.rev !== origin.rev) return { ok: false, status: 409, error: 'The template changed since this draft was made; reopen it' };
  const p = resolveParams(tpl, origin.params ?? {}, true);
  if (!p.ok) return { ok: false, status: 400, error: p.error };
  const input = templateInput(tpl, p.values, localeOfDesc(saved.desc, tpl.name));
  // needsReview 的草稿含 agent_run,不走 buildTemplateRule 的 tool 闸也能比内容;这里只为比对,校验失败就当改过。
  const v = validateTriggerInput({ ...input, enabled: true }, { allowToolCall: true, ...(env.vaultPath ? { vaultPath: env.vaultPath } : {}) });
  const edited = !v.ok || triggerContentKey(fullContent(v.value)) !== triggerContentKey(fullContent(saved));
  return { ok: true, origin: { kind: 'plugin-template', plugin: origin.plugin, key: origin.key, rev: tpl.rev, ...(Object.keys(p.values).length ? { params: p.values } : {}) }, edited };
}

/** 路由与启动共用的环境:vault 路径 + 工具闸(本插件的 automationSafe 工具,且过自动化总闸 isAutomationTool)。 */
export async function defaultTemplateEnv(): Promise<TemplateEnv> {
  const [{ isAutomationTool }, { amadeusVaultPath }] = await Promise.all([import('../services/automation.js'), import('../tools/builtin/amadeus.js')]);
  const vaultPath = amadeusVaultPath() ?? undefined;
  return { ...(vaultPath ? { vaultPath } : {}), toolOk: (plugin, tool) => isAutomationTool(tool) && pluginAutomationSafeTools(plugin).includes(tool) };
}
