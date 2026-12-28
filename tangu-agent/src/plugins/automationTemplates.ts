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
 *   - 用户改过的(edited)不盖;代入参数、归一之后含 agent_run / send_message / agent_slug 的(needsReview)不自动建、不自动同步,
 *     交草稿给用户看过再存,存成普通 `w-` 规则。origin 只是出处记录,**任何地方都不凭它放行动作**。
 *   - 决定权限和形状的字段(cond_type、agent_slug、actions[].type)不许含参数位;模板里不许写 observe。
 *   - 同一插件的「扫目录 + 提交」串行(withPluginLock);提交在规则锁内对着快照版本核过才写。
 *   - origin / edited 不进任何给模型看的文本;远程列表不带 origin.params / paramTypes / vault。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { bundleDirs, bundleEffectiveId } from './bundles.js';
import { isValidSlug } from '../agents/agentRegistry.js';
import {
  loadTriggersStrict, needsWatchColPrecheck, pausedPlugins, precheckWatchCols, rewriteTemplateInstances, triggerContentKey, triggerRev, upsertTrigger,
  validateTriggerInput, MAX_TRIGGERS, PLUGIN_TRIGGER_ID_RE,
  type DbLike, type MarketOrigin, type MuseTrigger, type PluginTemplateOrigin, type TriggerContent, type TriggerInput, type TriggerOrigin, type ValidatedTrigger,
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
interface TemplateEngineHost {
  plugins(): EnginePluginRef[];
  automationSafeTools(engineIds: string[]): string[];
  /** 工具 provider id → 注册它的引擎插件 id(执行时核「这次真正解析到的实现是不是本插件的」)。 */
  providerPlugin?(providerId: string): string | undefined;
}
let engineHost: TemplateEngineHost = { plugins: () => [], automationSafeTools: () => [] };
export function setTemplateEngineHost(h: TemplateEngineHost): void { engineHost = h; }

/** 同步 / 启用要的环境:当前库、「这个工具能不能进这个插件的 tool_call」、监听列预检(同 enable;单测可不给)。 */
export interface TemplateEnv {
  vaultPath?: string;
  toolOk: (plugin: string, tool: string) => boolean;
  precheck?: (v: ValidatedTrigger, vaultPath: string, prev?: MuseTrigger) => Promise<string | null>;
}

export const isTemplatePluginId = (id: string): boolean => PLUGIN_ID_RE.test(id);
export const templateInstanceId = (plugin: string, key: string): string => `plugin:${plugin}:${key}`;

/** 键排序的规范 JSON(rev 用)。 */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const templateRev = (parsed: unknown): string => createHash('sha256').update(canonicalJson(parsed)).digest('hex').slice(0, 12);

/** 生效 id 为 plugin 的界面插件包(解析后的绝对路径)。 */
const pluginBundles = (plugin: string): Set<string> => new Set(bundleDirs().filter((d) => bundleEffectiveId(d) === plugin).map((d) => path.resolve(d)));

/**
 * 插件 plugin 名下的引擎插件:同 id 的界面插件包里内嵌的那些;没有这样的包时,才是 id 相同的引擎插件。
 * 同 id 的界面包和一个无关的独立引擎插件**不并成一个**(界面包在就只认包里的)。
 */
function ownerEngines(plugin: string): EnginePluginRef[] {
  const bundles = pluginBundles(plugin);
  return engineHost.plugins().filter((e) => (e.bundleDir && bundles.has(path.resolve(e.bundleDir))) || (e.id === plugin && !bundles.size));
}

/** 这个插件的模板根:界面插件包的 automations/,和名下同 id 引擎插件目录里的 automations/。 */
function templateRoots(plugin: string): string[] {
  const roots = [...pluginBundles(plugin)].map((d) => path.join(d, TEMPLATE_DIR));
  for (const e of ownerEngines(plugin)) if (e.id === plugin) roots.push(path.join(e.dir, TEMPLATE_DIR));
  return [...new Set(roots)];
}

/** 插件自己的、声明了 automationSafe 的工具(名下引擎插件注册的)。 */
export function pluginAutomationSafeTools(plugin: string): string[] {
  const ids = ownerEngines(plugin).map((e) => e.id);
  return ids.length ? engineHost.automationSafeTools(ids) : [];
}

/** 这个 provider 是不是插件 plugin 名下的(执行 tool_call 时对「这次解析到的实现」判)。 */
export function pluginOwnsProvider(plugin: string, providerId: string | undefined): boolean {
  if (!providerId) return false;
  const owner = engineHost.providerPlugin?.(providerId);
  return !!owner && ownerEngines(plugin).some((e) => e.id === owner);
}

/** 规则归哪个插件管:`plugin:<id>:` 前缀(ensure / SDK save / 模板实例),或带 origin 的(w- 草稿存下的模板规则)。 */
export function ruleOwnerPlugin(t: Pick<MuseTrigger, 'id' | 'origin'>): string | undefined {
  if (PLUGIN_TRIGGER_ID_RE.test(t.id)) return t.id.split(':')[1];
  return t.origin?.kind === 'plugin-template' ? t.origin.plugin : undefined;
}

/** 执行 tool_call 时这次解析到的 provider 是不是规则主人的。带模板来源的只认插件名下的引擎插件(同 pluginOwnsProvider);
 *  没有来源的 `plugin:<id>:` 规则还可能是 id 为 <id> 的引擎插件自己经 SDK 存的(存时按「自己注册的 provider」判),
 *  所以也认「provider 就是引擎插件 <id> 的」——否则装着同 id 界面插件包时,独立引擎插件自己的规则会被误停。
 *  同 id 的引擎插件本来就能写这个前缀下的规则,这样认不多给权限。 */
export function ruleOwnsProvider(t: Pick<MuseTrigger, 'id' | 'origin'>, providerId: string | undefined): boolean {
  const owner = ruleOwnerPlugin(t);
  if (!owner || !providerId) return false;
  if (t.origin?.kind !== 'plugin-template' && engineHost.providerPlugin?.(providerId) === owner) return true;
  return pluginOwnsProvider(owner, providerId);
}

const goodText = (n: unknown, max: number): n is LocalizedText => !!n && typeof n === 'object'
  && [(n as LocalizedText).zh, (n as LocalizedText).en].every((s) => typeof s === 'string' && !!s.trim() && s.length <= max && !/[\r\n]/.test(s));

/** 字符串值里的占位符(不看对象键)。 */
function paramRefs(node: unknown, out: Set<string>): void {
  if (typeof node === 'string') { for (const m of node.matchAll(PARAM_REF)) out.add(m[1]); return; }
  if (Array.isArray(node)) { for (const x of node) paramRefs(x, out); return; }
  if (node && typeof node === 'object') for (const x of Object.values(node)) paramRefs(x, out);
}
const mentionsParam = (v: unknown): boolean => v !== undefined && JSON.stringify(v).includes('{{param.');

const REVIEW_ACTIONS = new Set(['agent_run', 'send_message']);
/** 原始模板上的粗判(列表用):agent_slug 有值(任何类型,校验器会转字符串),或动作里有 agent_run / send_message。 */
export function ruleNeedsReview(rule: Record<string, unknown> | undefined): boolean {
  if (!rule) return false;
  if (rule.agent_slug !== undefined && rule.agent_slug !== null && String(rule.agent_slug).trim()) return true;
  return Array.isArray(rule.actions) && rule.actions.some((a) => a && typeof a === 'object' && REVIEW_ACTIONS.has(String((a as { type?: unknown }).type)));
}
/** 代入、归一之后的最终判定(写盘前一律过这一道)。 */
export const validatedNeedsReview = (v: Pick<ValidatedTrigger, 'agentSlug' | 'actions'>): boolean =>
  !!v.agentSlug || !!v.actions?.some((a) => REVIEW_ACTIONS.has(a.type));

function checkParamValue(p: TemplateParam, v: unknown): string | null {
  if (p.type === 'number') return typeof v === 'number' && Number.isFinite(v) ? null : `Parameter "${p.key}" must be a number`;
  if (typeof v !== 'string' || !v.trim()) return `Parameter "${p.key}" must be non-empty text`;
  if (v.length > PARAM_VALUE_CHARS) return `Parameter "${p.key}" is longer than ${PARAM_VALUE_CHARS} characters`;
  if (p.type === 'db' && !/\.db$/i.test(v.trim())) return `Parameter "${p.key}" must be a .db table`;
  if (p.type === 'agent' && !isValidSlug(v.trim())) return `Parameter "${p.key}" must be an agent id`;
  return null;
}

/** 列表时校验规则本身用的占位值(有 default 先用 default)。 */
const CHECK_VALUES: Record<TemplateParamType, string | number> = { db: 'Check/Table.db', file: 'Check/file.md', folder: 'Check', number: 1, text: 'x', agent: 'helper' };

/** 校验一份已解析的模板;返回无效原因或 null。 */
function templateProblem(t: Record<string, unknown>): string | null {
  if (t.formatVersion !== 1) return 'formatVersion must be 1';
  if (!goodText(t.name, NAME_CHARS)) return `name needs zh and en, one line of at most ${NAME_CHARS} characters`;
  if (t.description !== undefined && !goodText(t.description, DESC_CHARS)) return `description needs zh and en, one line of at most ${DESC_CHARS} characters`;
  const params = t.params === undefined ? [] : t.params;
  if (!Array.isArray(params) || params.length > MAX_PARAMS) return `params must be a list of at most ${MAX_PARAMS}`;
  const keys = new Set<string>();
  for (const p of params as TemplateParam[]) {
    if (!p || typeof p !== 'object' || typeof p.key !== 'string' || !PARAM_KEY_RE.test(p.key)) return `Invalid param key: ${typeof p?.key === 'string' ? p.key : JSON.stringify(p?.key)}`;
    if (keys.has(p.key)) return `Param "${p.key}" is declared twice`;
    keys.add(p.key);
    if (!PARAM_TYPES.includes(p.type)) return `Param "${p.key}" has an invalid type`;
    if (!goodText(p.name, NAME_CHARS)) return `Param "${p.key}" needs a name in zh and en, one line of at most ${NAME_CHARS} characters`;
    if (p.default !== undefined) { const e = checkParamValue(p, p.default); if (e) return `Default of param "${p.key}": ${e}`; }
  }
  const rule = t.rule;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return 'rule must be an object';
  const r = rule as Record<string, unknown>;
  for (const k of ['desc', 'enabled', 'id', 'observe']) if (Object.hasOwn(r, k)) return `rule must not set "${k}"`;
  // 决定权限和形状的字段不许由参数决定(否则代入后才冒出 agent_run 之类)
  if (mentionsParam(r.cond_type)) return 'cond_type must not use a parameter';
  if (mentionsParam(r.agent_slug)) return 'agent_slug must not use a parameter';
  if (Array.isArray(r.actions) && r.actions.some((a) => a && typeof a === 'object' && mentionsParam((a as { type?: unknown }).type))) return 'actions[].type must not use a parameter';
  const refs = new Set<string>();
  paramRefs(rule, refs);
  for (const ref of refs) if (!keys.has(ref)) return `rule uses undeclared parameter "{{param.${ref}}}"`;
  // 规则本身:引用的参数都有默认值时,按默认值代入后过一遍规则校验(缺 cond_type、动作写错这类,列表里就标无效)。
  // 引用了没默认值的参数:那些字段由用户填的值决定(time / interval / path 的格式),占位值会误判,留给开启时按真值校验。
  const noDefault = (params as TemplateParam[]).filter((p) => p.default === undefined).map((p) => p.key);
  if (noDefault.some((k) => refs.has(k))) return null;
  const types = Object.fromEntries((params as TemplateParam[]).map((p) => [p.key, p.type])) as Record<string, TemplateParamType>;
  const values = Object.fromEntries((params as TemplateParam[]).map((p) => [p.key, p.default ?? CHECK_VALUES[p.type]])) as ParamValues;
  const v = validateTriggerInput({ ...(substituteParams(r, values, types) as TriggerInput), desc: (t.name as LocalizedText).en, enabled: true }, { allowToolCall: true, vaultPath: '/template-check' });
  if (!v.ok) return `rule is invalid: ${v.error}`;
  return null;
}

function parseTemplate(key: string, raw: string): PluginTemplate {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (e) { return { key, invalid: `Not valid JSON: ${(e as Error).message}`, needsReview: false }; }
  return templateFromValue(key, parsed);
}

/** 已解析的模板值 → 列表项(插件随包文件与商店条目共用同一套校验)。 */
function templateFromValue(key: string, parsed: unknown): PluginTemplate {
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
 * 单个文件:不是真文件(符号链接等)、超过 32 KB、有效的已满 16 份、文件名不合 key、两个根里同名 —— 都记成无效,不静默丢。
 * 名额只数有效模板:排在前面的坏文件不挤掉后面的有效模板。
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
  let valid = 0;
  for (const { key, file } of files) {
    if (seen.has(key)) {
      const first = out.find((t) => t.key === key)!;
      if (!first.invalid) valid--;
      Object.assign(first, { invalid: 'Template key is defined twice', rule: undefined });
      continue;
    }
    seen.add(key);
    if (!KEY_RE.test(key)) { out.push({ key, invalid: 'File name must be a key of lowercase letters, digits and hyphens', needsReview: false }); continue; }
    let t: PluginTemplate;
    try {
      const st = await fs.lstat(file);
      if (!st.isFile()) { out.push({ key, invalid: 'Template must be a regular file', needsReview: false }); continue; }
      if (st.size > MAX_TEMPLATE_BYTES) { out.push({ key, invalid: `Template is larger than ${MAX_TEMPLATE_BYTES / 1024} KB`, needsReview: false }); continue; }
      t = parseTemplate(key, await fs.readFile(file, 'utf8'));
    } catch (e) {
      out.push({ key, invalid: `Template unreadable: ${(e as Error).message}`, needsReview: false });
      continue;
    }
    if (!t.invalid && valid >= MAX_TEMPLATES) t = { key, rev: t.rev, invalid: `A plugin ships at most ${MAX_TEMPLATES} templates`, needsReview: t.needsReview, ...(t.name ? { name: t.name } : {}) };
    if (!t.invalid) valid++;
    out.push(t);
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

/** 代入:只走字符串值、单趟替换(代入结果不再扫);整串一个 number 占位符 → 数字。别的 `{{…}}` 原样。对象键按自有键复制(`__proto__` 也一样)。 */
export function substituteParams(node: unknown, values: ParamValues, types: Record<string, TemplateParamType>): unknown {
  if (typeof node === 'string') {
    const whole = WHOLE_PARAM.exec(node);
    if (whole && types[whole[1]] === 'number' && Object.hasOwn(values, whole[1])) return values[whole[1]];
    return node.replace(PARAM_REF, (m, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : m));
  }
  if (Array.isArray(node)) return node.map((x) => substituteParams(x, values, types));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) Object.defineProperty(out, k, { value: substituteParams(v, values, types), enumerable: true, writable: true, configurable: true });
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
  return /[㐀-鿿豈-﫿]/.test(desc) ? 'zh' : 'en';
}

/** 校验器对正文只 trim + 截断:代入后变长被截的,报错(不许截到占位符中间悄悄存下)。 */
function truncatedField(input: Record<string, unknown>, v: ValidatedTrigger): string | null {
  const pairs: Array<[unknown, unknown, string]> = [[input.prompt, v.prompt, 'prompt']];
  const ia = Array.isArray(input.actions) ? input.actions as Array<Record<string, unknown>> : [];
  (v.actions ?? []).forEach((a, i) => { for (const k of ['title', 'body', 'prompt']) pairs.push([ia[i]?.[k], (a as unknown as Record<string, unknown>)[k], `actions[${i}].${k}`]); });
  for (const [a, b, name] of pairs) if (typeof a === 'string' && typeof b === 'string' && a.trim().length > b.length) return `"${name}" is too long after filling in the parameters`;
  return null;
}

/** 代入 → validateTriggerInput → 不许截断 → tool_call 只许本插件声明了 automationSafe 的工具。要不要人看过由调用方对结果判(validatedNeedsReview)。 */
export function buildTemplateRule(plugin: string, t: PluginTemplate, values: ParamValues, locale: TemplateLocale, env: TemplateEnv):
  { ok: true; value: ValidatedTrigger; input: TriggerInput & Record<string, unknown> } | { ok: false; error: string } {
  if (t.invalid || !t.rule) return { ok: false, error: t.invalid ?? 'Template is invalid' };
  const input = templateInput(t, values, locale);
  const v = validateTriggerInput({ ...input, enabled: true }, { allowToolCall: true, ...(env.vaultPath ? { vaultPath: env.vaultPath } : {}) });
  if (!v.ok) return v;
  const cut = truncatedField(input, v.value);
  if (cut) return { ok: false, error: cut };
  for (const a of v.value.actions ?? []) {
    if (a.type === 'tool_call' && !env.toolOk(plugin, a.tool)) return { ok: false, error: `Tool "${a.tool}" is not an automation-safe tool of this plugin` };
  }
  return { ok: true, value: v.value, input };
}

/** 模板定的内容是全量的:没写的 actions / only / maxPerDay = 清空(不是「保留旧值」)。 */
export function fullContent(v: ValidatedTrigger): TriggerContent {
  return { desc: v.desc, cond: v.cond, prompt: v.prompt, cooldownHours: v.cooldownHours, agentSlug: v.agentSlug, actions: v.actions ?? null, only: v.only ?? null, maxPerDay: v.maxPerDay ?? null };
}

/** 模板 tpl 的实例(按 origin 的 plugin + key 认;plugin: 前缀的 id 还得正好是 plugin:<插件>:<key>)。 */
export const isTemplateInstanceOf = (t: MuseTrigger, plugin: string, key?: string): t is MuseTrigger & { origin: PluginTemplateOrigin } =>
  t.origin?.kind === 'plugin-template' && t.origin.plugin === plugin && (key === undefined || t.origin.key === key)
  && (!PLUGIN_TRIGGER_ID_RE.test(t.id) || t.id === templateInstanceId(plugin, t.origin.key));

/** 建实例 / 提交时落的 origin:参数、参数类型、建出来时的库。 */
export function makeOrigin(plugin: string, tpl: PluginTemplate, values: ParamValues, vault: string | undefined): PluginTemplateOrigin {
  const types = Object.fromEntries((tpl.params ?? []).map((p) => [p.key, p.type]));
  return {
    kind: 'plugin-template', plugin, key: tpl.key, rev: tpl.rev!,
    ...(Object.keys(values).length ? { params: values } : {}),
    ...(Object.keys(types).length ? { paramTypes: types } : {}),
    ...(vault ? { vault } : {}),
  };
}

/** 实例自己的库:origin 记的,没有就看条件上的。 */
const instanceVault = (t: MuseTrigger): string | undefined => (t.origin?.kind === 'plugin-template' ? t.origin.vault : undefined) ?? ((t.cond as { vault?: unknown }).vault as string | undefined) ?? undefined;

type Rebuilt =
  | { ok: true; content: TriggerContent; origin: PluginTemplateOrigin }
  | { ok: false; reason: string; review?: { input: TriggerInput & Record<string, unknown>; origin: PluginTemplateOrigin } };

/**
 * 把一条实例按某版模板重建(同步 / 重置共用,写盘前过和 enable 同一套校验):没开库、参数对不上(新增键 / 换类型也算,要用户确认)、
 * 校验或监听列预检不过、代入后要人看过 → 不重建,给原因。用实例自己的库,不用当前库。
 */
async function rebuildFor(plugin: string, inst: MuseTrigger & { origin: PluginTemplateOrigin }, tpl: PluginTemplate, env: TemplateEnv): Promise<Rebuilt> {
  if (tpl.invalid || !tpl.rev) return { ok: false, reason: tpl.invalid ?? 'Template is invalid' };
  if (!env.vaultPath) return { ok: false, reason: 'No library is open' };
  const stored = inst.origin.params ?? {};
  const oldTypes = inst.origin.paramTypes ?? {};
  for (const p of tpl.params ?? []) {
    if (!Object.hasOwn(stored, p.key)) return { ok: false, reason: `The new version adds parameter "${p.key}"; turn the template on again to fill it in` };
    if (oldTypes[p.key] !== p.type) return { ok: false, reason: `Parameter "${p.key}" changed type in the new version` };
  }
  const p = resolveParams(tpl, stored, true);
  if (!p.ok) return { ok: false, reason: `Saved parameters no longer fit the template: ${p.error}` };
  const vault = instanceVault(inst);
  const b = buildTemplateRule(plugin, tpl, p.values, localeOfDesc(inst.desc, tpl.name), { ...env, vaultPath: vault });
  if (!b.ok) return { ok: false, reason: b.error };
  const origin = makeOrigin(plugin, tpl, p.values, vault);
  if (validatedNeedsReview(b.value)) return { ok: false, reason: 'The new version needs review', review: { input: b.input, origin } };
  if (env.precheck && vault) {
    const bad = await env.precheck({ ...b.value, enabled: inst.enabled }, vault, inst);
    if (bad) return { ok: false, reason: bad };
  }
  return { ok: true, content: fullContent(b.value), origin };
}

// 同一插件的「扫目录 + 提交」串行:慢的那次不会把别人刚写的新版回滚成它扫到的旧版
const pluginChains = new Map<string, Promise<unknown>>();
function withPluginLock<T>(plugin: string, fn: () => Promise<T>): Promise<T> {
  const next = (pluginChains.get(plugin) ?? Promise.resolve()).then(fn, fn);
  const tail = next.then(() => undefined, () => undefined);
  pluginChains.set(plugin, tail);
  void tail.then(() => { if (pluginChains.get(plugin) === tail) pluginChains.delete(plugin); });
  return next;
}

/** 重建用的那几版模板现在还是目录里的那版(读不出来也算不是)。 */
async function templatesStillCurrent(plugin: string, origins: PluginTemplateOrigin[]): Promise<boolean> {
  const again = await listPluginTemplates(plugin);
  if (!again.ok) return false;
  const now = new Map(again.templates.map((t) => [t.key, t.rev]));
  return origins.every((o) => now.get(o.key) === o.rev);
}

export interface SyncResult { changed: MuseTrigger[]; templates?: PluginTemplate[]; rules?: MuseTrigger[]; blocked: Record<string, string>; error?: string }

/**
 * 模板同步(引擎启动插件加载完一次、GET 列表时一次):实例 origin.rev ≠ 当前模板 rev、没 edited 的,按存的参数重建内容并更新 rev;
 * 不能重建的(见 rebuildFor)不动,原因进 blocked(列表里 updateAvailable + 原因)。模板目录读不出、模板没了或无效:实例不动。
 * 规则文件读不出来:抛错,不写。提交在规则锁内核对快照版本,期间被改过的这轮不写。列表响应用同一份快照(templates / rules)。
 */
export async function syncPluginTemplates(plugin: string, env: TemplateEnv): Promise<SyncResult> {
  if (!isTemplatePluginId(plugin)) return { changed: [], blocked: {} };
  return withPluginLock(plugin, async () => {
    const listed = await listPluginTemplates(plugin);
    if (!listed.ok) return { changed: [], blocked: {}, error: listed.error };
    const snapshot = await loadTriggersStrict();
    const byKey = new Map(listed.templates.map((t) => [t.key, t]));
    const plan = new Map<string, { rev: string; content: TriggerContent; origin: PluginTemplateOrigin }>();
    const blocked: Record<string, string> = {};
    for (const t of snapshot) {
      if (!isTemplateInstanceOf(t, plugin) || t.edited) continue;
      const tpl = byKey.get(t.origin.key);
      if (!tpl || tpl.invalid || tpl.rev === t.origin.rev) continue;
      const r = await rebuildFor(plugin, t, tpl, env);
      if (r.ok) plan.set(t.id, { rev: triggerRev(t), content: r.content, origin: r.origin });
      else blocked[t.id] = r.reason;
    }
    // 提交前再看一眼模板目录:重建期间插件升级换了文件,这轮不写(下一轮按新文件来)
    if (plan.size && !(await templatesStillCurrent(plugin, [...plan.values()].map((p) => p.origin)))) plan.clear();
    const changed = plan.size
      ? await rewriteTemplateInstances((t) => { const p = plan.get(t.id); return p && triggerRev(t) === p.rev ? { content: p.content, origin: p.origin } : null; })
      : [];
    return { changed, templates: listed.templates, rules: changed.length ? await loadTriggersStrict() : snapshot, blocked };
  });
}

/** 启动时:所有有模板实例的插件各同步一次。 */
export async function syncAllPluginTemplates(env: TemplateEnv): Promise<MuseTrigger[]> {
  const plugins = new Set((await loadTriggersStrict()).flatMap((t) => (t.origin?.kind === 'plugin-template' ? [t.origin.plugin] : [])));
  const out: MuseTrigger[] = [];
  for (const p of plugins) out.push(...(await syncPluginTemplates(p, env)).changed);
  return out;
}

/** 列表项(HTTP):不带 rule;实例按 origin 的 plugin + key 找(可能是 w- id)。 */
export function templateListItem(t: PluginTemplate, plugin: string, rules: MuseTrigger[], blocked: Record<string, string> = {}) {
  const inst = rules.find((r) => isTemplateInstanceOf(r, plugin, t.key));
  return {
    key: t.key,
    ...(t.name ? { name: t.name } : {}),
    ...(t.description ? { description: t.description } : {}),
    params: t.params ?? [],
    ...(t.rev ? { rev: t.rev } : {}),
    ...(t.invalid ? { invalid: t.invalid } : {}),
    needsReview: t.needsReview,
    ...(inst ? { instance: {
      id: inst.id, enabled: inst.enabled, edited: !!inst.edited, pausedByPlugin: !!inst.pausedByPlugin,
      updateAvailable: !t.invalid && !!t.rev && inst.origin?.rev !== t.rev,
      ...(blocked[inst.id] ? { updateBlocked: blocked[inst.id] } : {}),
    } } : {}),
  };
}

/**
 * 只读列表(GET ?sync=0,设置页「自动化」组只用它):不同步、不写盘、不改名坏文件(规则文件 / 暂停账严格读,读不出来抛错)。
 * 没改过、版本落后的实例按 rebuildFor 试算一遍(纯读)给出 updateBlocked;能重建的留给引擎启动 / 插件加载后的同步。
 */
export async function readPluginTemplates(plugin: string, env: TemplateEnv):
  Promise<{ ok: true; templates: PluginTemplate[]; rules: MuseTrigger[]; blocked: Record<string, string>; paused: boolean } | { ok: false; error: string }> {
  const listed = await listPluginTemplates(plugin);
  if (!listed.ok) return { ok: false, error: listed.error };
  const rules = await loadTriggersStrict();
  const paused = (await pausedPlugins()).has(plugin);
  const byKey = new Map(listed.templates.map((t) => [t.key, t]));
  const blocked: Record<string, string> = {};
  for (const t of rules) {
    if (!isTemplateInstanceOf(t, plugin) || t.edited) continue;
    const tpl = byKey.get(t.origin.key);
    if (!tpl || tpl.invalid || tpl.rev === t.origin.rev) continue;
    const r = await rebuildFor(plugin, t, tpl, env);
    if (!r.ok) blocked[t.id] = r.reason;
  }
  return { ok: true, templates: listed.templates, rules, blocked, paused };
}

/** 列表响应(两种 GET 共用):模板项 + 当前规则条数与上限 + 插件此刻是否停用中。 */
export const templateListBody = (plugin: string, templates: PluginTemplate[], rules: MuseTrigger[], blocked: Record<string, string>, paused: boolean) => ({
  templates: templates.map((t) => templateListItem(t, plugin, rules, blocked)),
  ruleCount: rules.length, maxRules: MAX_TRIGGERS, pluginPaused: paused,
});

/**
 * 只读草稿(主窗口打开模板草稿只经它):核模板在、有效、版本是界面看到的那版,参数按模板校验,代入后过和 enable 同一套校验;
 * 同一模板已有实例 → instance-exists。什么都不建、不改。草稿带解析出的库(vault),构建器存时原样带回,存的那一刻核对。
 */
export async function draftTemplate(plugin: string, key: string, rawParams: unknown, rev: string, locale: TemplateLocale, env: TemplateEnv):
  Promise<{ ok: true; draft: Record<string, unknown>; needsReview: boolean } | { ok: false; status: number; error: string; detail?: string }> {
  const listed = await listPluginTemplates(plugin);
  if (!listed.ok) return { ok: false, status: 500, error: 'unreadable', detail: listed.error };
  const tpl = listed.templates.find((t) => t.key === key);
  if (!tpl) return { ok: false, status: 404, error: 'not-found', detail: 'Template not found' };
  if (tpl.invalid || !tpl.rev) return { ok: false, status: 400, error: 'invalid-template', detail: tpl.invalid ?? 'Template is invalid' };
  if (tpl.rev !== rev) return { ok: false, status: 409, error: 'template-changed', detail: 'The template changed; check it again' };
  const p = resolveParams(tpl, rawParams);
  if (!p.ok) return { ok: false, status: 400, error: 'bad-params', detail: p.error };
  const b = buildTemplateRule(plugin, tpl, p.values, locale, env);
  if (!b.ok) return { ok: false, status: 400, error: 'invalid-rule', detail: b.error };
  const existing = (await loadTriggersStrict()).find((t) => isTemplateInstanceOf(t, plugin, key) || t.id === templateInstanceId(plugin, key));
  if (existing) {
    return existing.origin
      ? { ok: false, status: 409, error: 'instance-exists', detail: 'This template is already on' }
      : { ok: false, status: 409, error: 'key-taken', detail: `The key "${key}" is already used by a rule the plugin's code creates` };
  }
  const origin = makeOrigin(plugin, tpl, p.values, env.vaultPath);
  return { ok: true, draft: { ...b.input, ...(env.vaultPath ? { vault: env.vaultPath } : {}), enabled: true, origin }, needsReview: validatedNeedsReview(b.value) };
}

type TemplateOpResult = { ok: true; trigger: MuseTrigger } | { ok: false; status: number; error: string; detail?: string; draft?: Record<string, unknown> };

/**
 * 启用:同插件串行;要人看过的(代入后判)不建,先核同一模板还没有实例,再交回草稿(没有 id,存成普通 w- 规则);
 * 其余过监听列预检后按 plugin:<插件>:<key> 建,锁内核「同一模板只一条实例」。
 */
export async function enableTemplate(plugin: string, key: string, rawParams: unknown, locale: TemplateLocale, env: TemplateEnv, rev?: string): Promise<TemplateOpResult> {
  return withPluginLock(plugin, async () => {
    const listed = await listPluginTemplates(plugin);
    if (!listed.ok) return { ok: false, status: 500, error: 'unreadable', detail: listed.error };
    const tpl = listed.templates.find((t) => t.key === key);
    if (!tpl) return { ok: false, status: 404, error: 'not-found', detail: 'Template not found' };
    if (tpl.invalid || !tpl.rev) return { ok: false, status: 400, error: 'invalid-template', detail: tpl.invalid ?? 'Template is invalid' };
    // 界面带来它看到的模板版本(rev):对不上 = 用户确认的不是现在这版,不建
    if (rev !== undefined && tpl.rev !== rev) return { ok: false, status: 409, error: 'template-changed', detail: 'The template changed; check it again' };
    const p = resolveParams(tpl, rawParams);
    if (!p.ok) return { ok: false, status: 400, error: 'bad-params', detail: p.error };
    const b = buildTemplateRule(plugin, tpl, p.values, locale, env);
    if (!b.ok) return { ok: false, status: 400, error: 'invalid-rule', detail: b.error };
    const origin = makeOrigin(plugin, tpl, p.values, env.vaultPath);
    const existing = (await loadTriggersStrict()).find((t) => isTemplateInstanceOf(t, plugin, key) || t.id === templateInstanceId(plugin, key));
    if (existing) {
      return existing.origin
        ? { ok: false, status: 409, error: 'instance-exists', detail: 'This template is already on' }
        : { ok: false, status: 409, error: 'key-taken', detail: `The key "${key}" is already used by a rule the plugin's code creates` };
    }
    if (validatedNeedsReview(b.value)) return { ok: false, status: 200, error: 'needs-review', draft: { ...b.input, ...(env.vaultPath ? { vault: env.vaultPath } : {}), enabled: true, origin } };
    if (env.precheck && env.vaultPath) {
      const bad = await env.precheck(b.value, env.vaultPath);
      if (bad) return { ok: false, status: 400, error: 'invalid-rule', detail: bad };
    }
    const r = await upsertTrigger(b.value, templateInstanceId(plugin, key), { allowPluginCreate: true, actor: 'user', origin, createOnly: true });
    if (!r.ok) {
      const error = r.cap ? 'rule-cap' : r.conflict ? 'instance-exists' : /already used/.test(r.error) ? 'key-taken' : 'invalid-rule';
      return { ok: false, status: r.cap ? 400 : r.conflict || error === 'key-taken' ? 409 : 400, error, detail: r.error };
    }
    return { ok: true, trigger: r.trigger };
  });
}

/**
 * 重置:同插件串行;锁外快照里找实例、按存的参数用当前模板重建(同 enable 的校验),提交时在规则锁内核对实例版本仍是快照那版,
 * 清 edited、rev 更新,启停不动,返回锁内提交的那条。要人看过的:w- 实例交回草稿(带 expectedRev,提交走版本化更新);
 * plugin: 前缀的实例存不了 agent_run,只能删了重开。
 */
export async function resetTemplateInstance(plugin: string, key: string, env: TemplateEnv, seen: { rev?: string; expectedRev?: string } = {}): Promise<TemplateOpResult> {
  return withPluginLock(plugin, async () => {
    const inst = (await loadTriggersStrict()).find((t) => isTemplateInstanceOf(t, plugin, key)) as (MuseTrigger & { origin: PluginTemplateOrigin }) | undefined;
    if (!inst) return { ok: false, status: 404, error: 'rule-gone', detail: 'No instance of this template' };
    // 界面看到的规则版本(expectedRev)/ 模板版本(rev)对不上:用户确认的不是现在这份,不动
    if (seen.expectedRev !== undefined && triggerRev(inst) !== seen.expectedRev) return { ok: false, status: 409, error: 'rule-changed', detail: 'The rule changed; check it again' };
    const listed = await listPluginTemplates(plugin);
    if (!listed.ok) return { ok: false, status: 500, error: 'unreadable', detail: listed.error };
    const tpl = listed.templates.find((t) => t.key === key);
    if (!tpl) return { ok: false, status: 404, error: 'not-found', detail: 'Template not found' };
    if (seen.rev !== undefined && tpl.rev !== seen.rev) return { ok: false, status: 409, error: 'template-changed', detail: 'The template changed; check it again' };
    const r = await rebuildFor(plugin, inst, tpl, env);
    if (!r.ok && r.review) {
      if (PLUGIN_TRIGGER_ID_RE.test(inst.id)) return { ok: false, status: 409, error: 'needs-review', detail: 'The new version needs review; remove this rule and turn the template on again' };
      const vault = r.review.origin.vault;
      return { ok: false, status: 200, error: 'needs-review', draft: { ...r.review.input, ...(vault ? { vault } : {}), id: inst.id, enabled: inst.enabled, origin: r.review.origin, expectedRev: triggerRev(inst) } };
    }
    if (!r.ok) return { ok: false, status: 400, error: 'update-blocked', detail: r.reason };
    if (!(await templatesStillCurrent(plugin, [r.origin]))) return { ok: false, status: 409, error: 'template-changed', detail: 'The template changed while resetting; try again' };
    const rev = triggerRev(inst);
    const changed = await rewriteTemplateInstances((t) => (t.id === inst.id && triggerRev(t) === rev ? { content: r.content, origin: r.origin, clearEdited: true } : null));
    if (!changed.length) return { ok: false, status: 409, error: 'rule-changed', detail: 'The rule changed while resetting; try again' };
    return { ok: true, trigger: changed[0] };
  });
}

/** 规则路由收到的 origin(构建器存要人看过的模板草稿时带回):只认非 plugin: 的 id(新建或 w- 规则),校验形状。 */
export function parseOriginInput(raw: unknown, id: string | undefined): { ok: true; value: TriggerOrigin } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'origin must be an object' };
  const o = raw as Record<string, unknown>;
  if (o.kind === 'market') return parseMarketOrigin(o, id);
  if (o.kind !== 'plugin-template') return { ok: false, error: 'origin.kind must be plugin-template or market' };
  if (typeof o.plugin !== 'string' || !isTemplatePluginId(o.plugin)) return { ok: false, error: 'origin.plugin is invalid' };
  if (typeof o.key !== 'string' || !KEY_RE.test(o.key)) return { ok: false, error: 'origin.key is invalid' };
  if (typeof o.rev !== 'string' || !REV_RE.test(o.rev)) return { ok: false, error: 'origin.rev is invalid' };
  if (id !== undefined && id.startsWith('plugin:')) return { ok: false, error: 'origin is only accepted on rules the user saves (not plugin: ids)' };
  if (o.params !== undefined && (!o.params || typeof o.params !== 'object' || Array.isArray(o.params))) return { ok: false, error: 'origin.params must be an object' };
  // 草稿解析出的库(只用来在存的那一刻核对规则绑的库,不放行任何东西)
  if (o.vault !== undefined && (typeof o.vault !== 'string' || !o.vault || o.vault.length > 4096)) return { ok: false, error: 'origin.vault is invalid' };
  return { ok: true, value: { kind: 'plugin-template', plugin: o.plugin, key: o.key, rev: o.rev, ...(o.params ? { params: o.params as ParamValues } : {}), ...(o.vault ? { vault: o.vault as string } : {}) } };
}

/**
 * 构建器存要人看过的模板草稿(新建,或提交「换成新版」):核模板在、有效、版本就是草稿那版,参数按模板校验、补默认值,
 * 服务端补全 origin(参数类型、库),并比出用户在构建器里是否改过代入后的内容(改过 → edited)。origin 不放行任何动作。
 */
export async function originForSave(origin: TriggerOrigin, saved: ValidatedTrigger, env: TemplateEnv, vault?: string):
  Promise<{ ok: true; origin: TriggerOrigin; edited: boolean } | { ok: false; status: number; error: string; code?: string }> {
  // 商店来源:引擎手里没有那份模板(不落盘),形状已在 parseOriginInput 核过,原样记下;不放行任何东西,也不记 edited。
  // 但草稿里还留着它的参数位(添加时没填、构建器没挡住的字段)= 没填完,拒绝(不把 {{param.x}} 原样存成规则)。
  if (origin.kind === 'market') {
    const declared = new Set(Object.keys(origin.paramTypes ?? {}));
    const left = [...JSON.stringify(saved).matchAll(PARAM_REF)].map((m) => m[1]).filter((k) => declared.has(k));
    if (left.length) return { ok: false, status: 400, error: `Fill in "${left[0]}" before saving`, code: 'bad-params' };
    return { ok: true, origin, edited: false };
  }
  // 库绑定(2026-12-19):草稿是在哪个库解析的就存进哪个库。已有实例认实例的库,新建认草稿带来的库;
  // 规则条件上绑的库(db_changed)和它对不上 = 草稿打开后换过库,拒绝(不悄悄绑到当前库)。
  if (vault && origin.vault && origin.vault !== vault) return { ok: false, status: 409, error: 'This draft belongs to a different library; reopen it', code: 'vault-mismatch' };
  const condVault = (saved.cond as { vault?: unknown }).vault;
  const boundVault = vault ?? origin.vault;
  if (boundVault && typeof condVault === 'string' && condVault !== boundVault) return { ok: false, status: 409, error: 'This draft belongs to a different library; reopen it', code: 'vault-mismatch' };
  const listed = await listPluginTemplates(origin.plugin);
  if (!listed.ok) return { ok: false, status: 500, error: listed.error };
  const tpl = listed.templates.find((t) => t.key === origin.key);
  if (!tpl) return { ok: false, status: 404, error: 'Template not found' };
  if (tpl.invalid || !tpl.rev) return { ok: false, status: 400, error: tpl.invalid ?? 'Template is invalid' };
  if (tpl.rev !== origin.rev) return { ok: false, status: 409, error: 'The template changed since this draft was made; reopen it' };
  const p = resolveParams(tpl, origin.params ?? {}, true);
  if (!p.ok) return { ok: false, status: 400, error: p.error };
  const useVault = boundVault ?? env.vaultPath;
  const input = templateInput(tpl, p.values, localeOfDesc(saved.desc, tpl.name));
  const v = validateTriggerInput({ ...input, enabled: true }, { allowToolCall: true, ...(useVault ? { vaultPath: useVault } : {}) });
  const edited = !v.ok || triggerContentKey(fullContent(v.value)) !== triggerContentKey(fullContent(saved));
  return { ok: true, origin: makeOrigin(origin.plugin, tpl, p.values, useVault), edited };
}

/** 路由与启动共用的环境:当前库 + 工具闸(本插件的 automationSafe 工具,且过自动化总闸 isAutomationTool)+ 监听列预检。 */
export async function defaultTemplateEnv(): Promise<TemplateEnv> {
  const [{ isAutomationTool }, { amadeusVaultPath }, { readDbOrNull }] = await Promise.all([
    import('../services/automation.js'), import('../tools/builtin/amadeus.js'), import('../services/amadeusDb.js'),
  ]);
  const vaultPath = amadeusVaultPath() ?? undefined;
  return {
    ...(vaultPath ? { vaultPath } : {}),
    toolOk: (plugin, tool) => isAutomationTool(tool) && pluginAutomationSafeTools(plugin).includes(tool),
    precheck: async (v, vault, prev) => (needsWatchColPrecheck(prev, v)
      ? precheckWatchCols(v.cond, (rel) => readDbOrNull(rel, vault) as Promise<DbLike | null>, vault)
      : null),
  };
}

// ── 商店自动化条目(2026-12-19 第 3 步):包里的 automation.json = 上面的模板格式 + 可选 requiresPlugins ──
// 引擎不存商店模板:草稿(只读)按同一套 templateFromValue / resolveParams / buildTemplateRule 出;存下的规则是普通 w- 规则,
// origin.kind='market' 只是出处记录。导出(只读)把一条规则还原成模板格式,本机值换成参数位。

const MARKET_KEY = 'market';
export const MAX_REQUIRED_PLUGINS = 4;
const REQUIRED_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/;
export interface RequiredPlugin { id: string; name: LocalizedText }

function requiresProblem(v: unknown): string | null {
  if (v === undefined) return null;
  if (!Array.isArray(v) || v.length > MAX_REQUIRED_PLUGINS) return `requiresPlugins must be a list of at most ${MAX_REQUIRED_PLUGINS}`;
  const ids = new Set<string>();
  for (const p of v as RequiredPlugin[]) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !REQUIRED_ID_RE.test(p.id)) return 'requiresPlugins[].id must be a plugin id';
    if (ids.has(p.id)) return `Plugin "${p.id}" is listed twice in requiresPlugins`;
    ids.add(p.id);
    if (!goodText(p.name, NAME_CHARS)) return `Required plugin "${p.id}" needs a name in zh and en, one line of at most ${NAME_CHARS} characters`;
  }
  return null;
}

/** 商店条目的模板(界面从条目详情的 automation.template 原样带来):≤ 32 KB、同一套模板校验、requiresPlugins 形状。 */
export function marketTemplate(raw: unknown): { ok: true; tpl: PluginTemplate; requires: RequiredPlugin[] } | { ok: false; error: string } {
  let text: string | undefined;
  try { text = JSON.stringify(raw); } catch { return { ok: false, error: 'Template must be JSON' }; }
  if (!text || Buffer.byteLength(text, 'utf8') > MAX_TEMPLATE_BYTES) return { ok: false, error: `Template must be a JSON object of at most ${MAX_TEMPLATE_BYTES / 1024} KB` };
  const tpl = templateFromValue(MARKET_KEY, raw);
  if (tpl.invalid || !tpl.rule || !tpl.rev) return { ok: false, error: tpl.invalid ?? 'Template is invalid' };
  const req = (raw as { requiresPlugins?: unknown }).requiresPlugins;
  const problem = requiresProblem(req);
  if (problem) return { ok: false, error: problem };
  return { ok: true, tpl, requires: (req as RequiredPlugin[] | undefined) ?? [] };
}

const goodParamValues = (v: unknown, types: boolean): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length <= MAX_PARAMS
  && Object.entries(v as Record<string, unknown>).every(([k, x]) => PARAM_KEY_RE.test(k) && (types
    ? PARAM_TYPES.includes(x as TemplateParamType)
    : (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.length <= PARAM_VALUE_CHARS)));

/** 规则路由收到的商店来源:只认新建或 w- 规则,核形状;不放行任何东西。 */
function parseMarketOrigin(o: Record<string, unknown>, id: string | undefined): { ok: true; value: MarketOrigin } | { ok: false; error: string } {
  if (id !== undefined && !id.startsWith('w-')) return { ok: false, error: 'A store automation can only be saved as a user rule (w- id)' };
  if (typeof o.itemId !== 'string' || !ITEM_ID_RE.test(o.itemId)) return { ok: false, error: 'origin.itemId is invalid' };
  if (typeof o.version !== 'string' || !VERSION_RE.test(o.version)) return { ok: false, error: 'origin.version is invalid' };
  if (typeof o.rev !== 'string' || !REV_RE.test(o.rev)) return { ok: false, error: 'origin.rev is invalid' };
  if (o.params !== undefined && !goodParamValues(o.params, false)) return { ok: false, error: 'origin.params is invalid' };
  if (o.paramTypes !== undefined && !goodParamValues(o.paramTypes, true)) return { ok: false, error: 'origin.paramTypes is invalid' };
  return { ok: true, value: {
    kind: 'market', itemId: o.itemId, version: o.version, rev: o.rev,
    ...(o.params && Object.keys(o.params).length ? { params: { ...(o.params as ParamValues) } } : {}),
    ...(o.paramTypes && Object.keys(o.paramTypes).length ? { paramTypes: { ...(o.paramTypes as Record<string, string>) } } : {}),
  } };
}

/** 占位符整串所在的字段 → 一个合法的校验值;别的字段按参数类型给。 */
const FIELD_CHECK: Record<string, () => string> = {
  time: () => '08:00',
  datetime: () => { const d = new Date(Date.now() + 86_400_000); const z = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T09:00`; },
  interval: () => '1h',
  time_zone: () => 'UTC',
};
function slotField(node: unknown, key: string, field: string): string | undefined {
  if (typeof node === 'string') return node === `{{param.${key}}}` ? field : undefined;
  if (Array.isArray(node)) { for (const x of node) { const f = slotField(x, key, field); if (f !== undefined) return f; } return undefined; }
  if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) { const f = slotField(v, key, k); if (f !== undefined) return f; }
  return undefined;
}
export function draftCheckValue(rule: unknown, p: TemplateParam): string | number {
  const f = slotField(rule, p.key, '');
  return (f !== undefined && FIELD_CHECK[f]?.()) || CHECK_VALUES[p.type];
}

/**
 * 商店条目的只读草稿:同一套模板校验与代入;tool_call 只许 requiresPlugins 里那几个插件声明了 automationSafe 的工具。
 * 不查重(同一条目一条规则由保存时 upsertTrigger 的 sameOrigin 在锁里判),什么都不写。
 */
export function draftMarketTemplate(raw: unknown, rawParams: unknown, source: unknown, locale: TemplateLocale, env: TemplateEnv):
  { ok: true; draft: Record<string, unknown>; needsReview: boolean; missing: string[] } | { ok: false; status: number; error: string; detail?: string } {
  const s = source && typeof source === 'object' ? source as Record<string, unknown> : {};
  if (s.kind !== 'market' || typeof s.itemId !== 'string' || !ITEM_ID_RE.test(s.itemId) || typeof s.version !== 'string' || !VERSION_RE.test(s.version)) {
    return { ok: false, status: 400, error: 'bad-request', detail: 'source needs kind market, itemId and version' };
  }
  const m = marketTemplate(raw);
  if (!m.ok) return { ok: false, status: 400, error: 'invalid-template', detail: m.error };
  // 添加时还没填的参数(没给、也没缺省)不挡草稿:校验时用试填值,草稿里留 {{param.x}} 占位符,由构建器挡保存;缺的键随结果回去。
  const given = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams as Record<string, unknown> : {};
  const unset = (k: string): boolean => !Object.hasOwn(given, k) || given[k] === undefined || given[k] === null || given[k] === '';
  const missing = (m.tpl.params ?? []).filter((x) => x.default === undefined && unset(x.key));
  // 没填的按它所在字段给一个合法的校验值(时间 / 日期 / 间隔 / 时区),只用来校验结构和固定值;草稿里原样留着占位符
  const p = resolveParams(m.tpl, { ...given, ...Object.fromEntries(missing.map((x) => [x.key, draftCheckValue(m.tpl.rule, x)])) });
  if (!p.ok) return { ok: false, status: 400, error: 'bad-params', detail: p.error };
  const owners = m.requires.map((r) => r.id);
  const b = buildTemplateRule(MARKET_KEY, m.tpl, p.values, locale, { ...env, toolOk: (_p, tool) => owners.some((id) => env.toolOk(id, tool)) });
  if (!b.ok) return { ok: false, status: 400, error: 'invalid-rule', detail: b.error.replace('of this plugin', 'of the plugins this automation needs') };
  const filled = Object.fromEntries(Object.entries(p.values).filter(([k]) => !missing.some((x) => x.key === k))) as ParamValues;
  // 模板自带的 vault 一律不要:库只认本机引擎解析的那个(没有就由引擎在保存时填)
  const { vault: _tplVault, ...input } = (missing.length ? templateInput(m.tpl, filled, locale) : b.input) as Record<string, unknown>;
  const types = Object.fromEntries((m.tpl.params ?? []).map((x) => [x.key, x.type]));
  const origin: MarketOrigin = {
    kind: 'market', itemId: s.itemId, version: s.version, rev: m.tpl.rev!,
    ...(Object.keys(filled).length ? { params: filled } : {}),
    ...(Object.keys(types).length ? { paramTypes: types } : {}),
  };
  // 不定 enabled:新加的由构建器按缺省开,换新版沿用原规则的启停 / 观察
  return { ok: true, draft: { ...input, ...(env.vaultPath ? { vault: env.vaultPath } : {}), origin }, needsReview: validatedNeedsReview(b.value), missing: missing.map((x) => x.key) };
}

/** 导出时被换成参数位的一处本机值(界面逐处列给作者看,可改回固定值;不进模板)。 */
export interface ExportReplaced { path: string; key: string; value: string; type: TemplateParamType }

const looksLocalPath = (s: string): boolean => /^(\/|~[\\/]|[A-Za-z]:[\\/])/.test(s) || /\.(db|md|canvas|json|csv)$/i.test(s);
const pathType = (s: string): TemplateParamType => (/\.db$/i.test(s) ? 'db' : /\.[A-Za-z0-9]{1,8}$/.test(s) ? 'file' : 'folder');

/** 插件工具 / 插件触发源归哪个(界面)插件:名下引擎插件声明了它的 automationSafe 工具;触发源按 plugin:<id>: 前缀。 */
function toolOwner(tool: string): string | undefined {
  for (const e of engineHost.plugins()) {
    if (!engineHost.automationSafeTools([e.id]).includes(tool)) continue;
    return (e.bundleDir ? bundleEffectiveId(e.bundleDir) : null) ?? e.id;
  }
  return undefined;
}

export type ExportError = 'legacy-rule' | 'not-exportable';

/**
 * 只读导出(「发布到商店」):把一条规则还原成模板格式。运行状态(lastFiredAt、游标、firedDay、disabled*、observe*、origin、edited、
 * pausedByPlugin)一项不带,cond.vault 去掉。**私密值默认全换成参数位**(同类型同值同一参数,每一处都记进 replaced):
 * 工具参数的全部字符串叶子、表操作的 cells / match.value、db_changed 的 equals / where 值、send_message 的发件 Agent、
 * 插件触发源参数的字符串、库内路径、Agent、一次性规则的日期时间(由添加的人填);夹着运行时占位符的叶子逐段换、占位符留着。
 * 提示词 / 正文原样带出,由作者在弹窗里逐字审改。
 * 旧式规则(顶层 Muse 提示词 / agent_slug)不导出。结果过一遍商店模板校验(marketTemplate,与投稿同一套)。
 */
export function exportRuleTemplate(t: MuseTrigger): { ok: true; template: Record<string, unknown>; replaced: ExportReplaced[]; maxParams?: number } | { ok: false; error: ExportError; detail: string } {
  if (t.agentSlug || !t.actions?.length) return { ok: false, error: 'legacy-rule', detail: 'This rule uses the old format and can\'t be published; open it in the builder and add steps first' };
  const params: TemplateParam[] = [];
  const replaced: ExportReplaced[] = [];
  const seen = new Map<string, string>();
  const slot = (where: string, field: string, type: TemplateParamType, value: string): string => {
    const dedupe = `${type}\u0000${value}`;
    let key = seen.get(dedupe);
    if (!key) {
      const base = (field.replace(/[^a-zA-Z0-9_]/g, '').replace(/^[^a-zA-Z]+/, '') || 'value').slice(0, 28);
      key = base;
      for (let i = 2; params.some((x) => x.key === key); i++) key = `${base}${i}`;
      params.push({ key, type, name: { zh: field, en: field } });
      seen.set(dedupe, key);
    }
    replaced.push({ path: where, key, value, type });
    return `{{param.${key}}}`;
  };
  /**
   * 夹着运行时占位符的混合叶子(如 `/Users/x/{{row.name}}.md`、`key-123 {{row.id}}`):占位符原样留着,
   * 中间每段带字母 / 数字的字面量(本机路径前缀、密钥、人名…)各换成一个文字参数位;纯分隔符和末尾的扩展名(`.md`)不换。段首尾的空白留在参数位外。
   */
  const mixedLeaf = (node: string, where: string, field: string): string => node.split(/(\{\{[^{}]*\}\})/).map((seg) => {
    if (!seg || /^\{\{[^{}]*\}\}$/.test(seg) || !/[\p{L}\p{N}]/u.test(seg) || /^\.[A-Za-z0-9]{1,8}$/.test(seg)) return seg;
    const lead = /^\s*/.exec(seg)![0];
    const trail = /\s*$/.exec(seg)![0];
    return lead + slot(where, field, 'text', seg.slice(lead.length, seg.length - trail.length)) + trail;
  }).join('');
  /** 字符串叶子一律换成参数(空串除外;混合叶子按上面逐段换);路径按后缀定类型。 */
  const allStrings = (node: unknown, where: string, field: string): unknown => {
    if (typeof node === 'string') return !node.trim() ? node : node.includes('{{') ? mixedLeaf(node, where, field) : slot(where, field, looksLocalPath(node) ? pathType(node) : 'text', node);
    if (Array.isArray(node)) return node.map((x, i) => allStrings(x, `${where}[${i}]`, field));
    if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, allStrings(v, `${where}.${k}`, k)]));
    return node;
  };
  const owners0 = new Set<string>();
  const c = t.cond as Record<string, unknown> & MuseTrigger['cond'];
  const rule: Record<string, unknown> = { cond_type: c.type };
  if (c.type === 'file_chars_gte') Object.assign(rule, { path: slot('cond.path', 'path', 'file', c.path), n: c.n });
  else if (c.type === 'event_seen') rule.match = c.match;
  else if (c.type === 'daily_at') Object.assign(rule, { time: c.time }, c.timeZone ? { time_zone: c.timeZone } : {});
  else if (c.type === 'at') Object.assign(rule, { datetime: slot('cond.datetime', 'datetime', 'text', c.datetime) }, c.timeZone ? { time_zone: c.timeZone } : {});
  else if (c.type === 'every') rule.interval = c.interval;
  else if (c.type === 'db_changed') {
    Object.assign(rule, { path: slot('cond.path', 'path', 'db', c.path), event: c.event });
    if (c.columnId) rule.column_id = c.columnId;
    if (c.columnIds?.length) rule.column_ids = [...c.columnIds];
    if (c.equals !== undefined) rule.equals = allStrings(c.equals, 'cond.equals', 'equals');
    if (c.where?.length) rule.where = c.where.map((w, i) => (w.value === undefined ? { ...w } : { ...w, value: allStrings(w.value, `cond.where[${i}].value`, 'value') }));
  } else if (c.type !== 'manual' && 'params' in c) {
    rule.params = allStrings(c.params, 'cond.params', 'params');
    const m = /^plugin:([a-z0-9-]+):/.exec(c.type);
    if (m) owners0.add(m[1]);
  }
  if (typeof t.cooldownHours === 'number') rule.cooldown_hours = t.cooldownHours;
  if (t.only) rule.only = JSON.parse(JSON.stringify(t.only));
  if (t.maxPerDay) rule.max_per_day = t.maxPerDay;
  rule.actions = t.actions.map((a, i) => {
    const at = `actions[${i}]`;
    if (a.type === 'agent_run') return { ...a, agentSlug: slot(`${at}.agentSlug`, 'agent', 'agent', a.agentSlug) };
    if (a.type === 'send_message') return { ...a, agentSlug: slot(`${at}.agentSlug`, 'agent', 'agent', a.agentSlug) };
    if (a.type === 'db_row_add' || a.type === 'db_row_edit') {
      const x = JSON.parse(JSON.stringify(a)) as Record<string, unknown> & { match?: { column: string; value: string } };
      x.path = slot(`${at}.path`, 'path', 'db', a.path);
      x.cells = allStrings(a.cells, `${at}.cells`, 'cell');
      if (x.match) x.match = { ...x.match, value: allStrings(x.match.value, `${at}.match.value`, 'match') as string };
      return x;
    }
    if (a.type === 'tool_call') {
      const owner = toolOwner(a.tool);
      if (owner) owners0.add(owner);
      return { type: 'tool_call', tool: a.tool, args: allStrings(a.args ?? {}, `${at}.args`, 'args') };
    }
    return JSON.parse(JSON.stringify(a));
  });
  const name = t.desc.replace(/[\r\n]+/g, ' ').trim().slice(0, NAME_CHARS) || 'Automation';
  const template: Record<string, unknown> = {
    formatVersion: 1,
    name: { zh: name, en: name },
    ...(params.length ? { params } : {}),
    ...(owners0.size ? { requiresPlugins: [...owners0].map((id) => ({ id, name: { zh: id, en: id } })) } : {}),
    rule,
  };
  // 换出来的参数位超过商店上限也照样导出(发布弹窗里把几个改回固定值就能过):校验按「多出来的先改回原值」的那份做
  const over = new Set(params.slice(MAX_PARAMS).map((p) => p.key));
  const back = (v: unknown): unknown => typeof v === 'string'
    ? v.replace(/\{\{param\.([^{}]*)\}\}/g, (m, k: string) => (over.has(k) ? replaced.find((x) => x.key === k)?.value ?? m : m))
    : Array.isArray(v) ? v.map(back) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, back(x)])) : v;
  const probe = over.size ? { ...template, params: params.slice(0, MAX_PARAMS), rule: back(rule) } : template;
  const checked = marketTemplate(probe);
  if (!checked.ok) return { ok: false, error: 'not-exportable', detail: checked.error };
  return { ok: true, template, replaced, ...(over.size ? { maxParams: MAX_PARAMS } : {}) };
}
