/**
 * 审批前参数校验(approvals.gateToolCall 在弹卡前调用):模型漏了必填参数 / 顶层类型明显错时,不让用户批一张
 * 注定失败的卡,直接把错误回给模型重来。只拦「肯定错」的:宽松规则下拿不准的一律放行。
 *
 * - arguments 空串 / 缺省按 `{}` 校验(漏参的典型形态);JSON 解析抛错或不是普通对象 → 跳过(null)。
 * - 同名多份 schema(host / sandbox 双版本):required 取交集;类型只在各份对同一键声明的 `type` 是同一个字符串时才查。
 * - 必填:缺键 / undefined / null 算缺,空串不算。只查顶层;type 是数组或带 anyOf / oneOf 跳过;非必填给 null 不报。
 */

/** 窄别名表:执行端认的替身键(缺左键但有右键不报缺)。apply_patch 执行读 `args.patch ?? args.input`。 */
const REQUIRED_ALIASES: Record<string, Record<string, string[]>> = {
  apply_patch: { patch: ['input'] },
};

const isPlainObject = (v: unknown): v is Record<string, any> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const present = (v: unknown): boolean => v !== undefined && v !== null;

function gotType(v: unknown): string {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v;
}

function parseArgs(raw: unknown): Record<string, any> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') return isPlainObject(raw) ? raw : null;
  if (!raw.trim()) return {};
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  return isPlainObject(v) ? v : null;
}

/** 宽松类型判定:true = 明显不符。 */
function clearlyWrong(type: string, v: unknown): boolean {
  switch (type) {
    case 'object':
      if (Array.isArray(v) || typeof v === 'number' || typeof v === 'boolean') return true;
      if (typeof v === 'string') {
        try { return !isPlainObject(JSON.parse(v)); } catch { return true; }
      }
      return false;
    case 'array':
      return isPlainObject(v) || typeof v === 'boolean';
    case 'string':
      return isPlainObject(v);
    case 'number':
    case 'integer':
    case 'boolean':
      return isPlainObject(v) || Array.isArray(v);
    default:
      return false;
  }
}

/** 各份对该键一致声明的 type(字符串);不一致 / 数组 / anyOf / oneOf / 缺 → undefined(不查)。 */
function agreedType(key: string, schemas: Array<Record<string, any>>): string | undefined {
  let t: string | undefined;
  for (const s of schemas) {
    const prop = isPlainObject(s.properties) ? s.properties[key] : undefined;
    if (!isPlainObject(prop) || prop.anyOf || prop.oneOf || typeof prop.type !== 'string') return undefined;
    if (t !== undefined && t !== prop.type) return undefined;
    t = prop.type;
  }
  return t;
}

const article = (t: string) => (/^[aeiou]/.test(t) ? 'an' : 'a');

export function invalidArgsMessage(toolName: string, rawArguments: unknown, schemas: Array<Record<string, any>> | null | undefined): string | null {
  if (!schemas || !schemas.length) return null;
  const args = parseArgs(rawArguments);
  if (!args) return null;

  const reqLists = schemas.map((s) => (Array.isArray(s.required) ? s.required.filter((k: unknown): k is string => typeof k === 'string') : []));
  const required = reqLists[0].filter((k) => reqLists.every((l) => l.includes(k)));
  const aliases = REQUIRED_ALIASES[toolName] ?? {};
  const missing = required.filter((k) => !present(args[k]) && !(aliases[k] ?? []).some((a) => present(args[a])));

  const wrong: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (!present(v)) continue;
    const t = agreedType(k, schemas);
    if (t && clearlyWrong(t, v)) wrong.push(`"${k}" should be ${article(t)} ${t} (got ${gotType(v)})`);
  }

  const parts: string[] = [];
  if (missing.length) parts.push(`missing required ${missing.map((k) => `"${k}"`).join(', ')}`);
  parts.push(...wrong);
  if (!parts.length) return null;
  return `Error: Not run — invalid arguments for ${toolName}: ${parts.join('; ')}. Fix the arguments and call the tool again.`;
}

/** 与 invalidArgsMessage 同一份解析(给 preflight 用):坏 JSON / 非对象 → null(跳过)。 */
export function parseArgsForPreflight(rawArguments: unknown): Record<string, any> | null {
  return parseArgs(rawArguments);
}
