/**
 * 文本兜底工具调用解析(provider 工具模板与模型输出不匹配时的兜底)。
 *
 * 现象:经网关/聚合代理的开源模型常把工具调用当**正文**吐出(推理端没配对该模型的
 * tool-call 解析模板),导致原生 tool_calls 为空、下游 agent 误判"无工具调用"收尾停住。
 * 不同模型吐**不同的原生格式**,本文件多格式兜底,仅当原生 tool_calls 为空时启用:
 *   ① Anthropic 式:<invoke name="X"><parameter name="Y" string="true|false">Z</parameter></invoke>
 *      (前缀可能是 antml:、被网关替换成 ｜｜DSML｜｜ 等占位,或无前缀;DeepSeek-V4-Pro 走这个)
 *   ② Kimi K2 式:<|tool_call_begin|>functions.NAME:IDX<|tool_call_argument_begin|>{json}<|tool_call_end|>
 *   ③ DeepSeek 原生:<｜tool▁call▁begin｜>function<｜tool▁sep｜>NAME ```json {json} ```<｜tool▁call▁end｜>
 *
 * 健壮性:① 采用「按起始标记切段」而非「严格配对闭合」,流被截断 / 模型漏写 </invoke> / 网关吞掉
 * 收尾标记时仍能解析出已写完的调用(否则单个缺失闭合标记会让整轮工具调用全丢、loop 静默收尾)。
 *
 * 性能/安全:前缀字符类用 [^<>](不含 '<'),否则裸 `<` 串(ASCII art / 截断的 HTML/diff / `<<<<<<<`
 * 冲突标记)会让每个 `<` 都成候选起点、惰性扫到文末 → O(n²) ReDoS。真实前缀只会是 antml:/｜｜DSML｜｜/空,
 * 都不含 '<' '>',故收窄字符类零行为损失。再加 200KB 上限与代码围栏跳过(见下)。
 * 解析出的调用与原生调用走**同一套审批闸门**;仅在原生 tool_calls 为空时启用,正常流零影响。
 */
export interface ParsedTextToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type ParseResult = { toolCalls: ParsedTextToolCall[]; cleaned: string };

/** 文本兜底解析出的调用 id 前缀(server 侧同一前缀)。agentLoop 据此认出「正文里解析出来的调用」,执行前过 textToolCallIssue 闸。 */
export const TEXT_FALLBACK_CALL_ID_PREFIX = 'call_fb_';
const TEXT_FALLBACK_CALL_ID = /^call_fb_\d+$/;

/** 这条调用是不是文本兜底解析出来的(而非 provider 原生 tool_calls)。 */
export function isTextFallbackCall(c: { id?: unknown } | null | undefined): boolean {
  return typeof c?.id === 'string' && TEXT_FALLBACK_CALL_ID.test(c.id);
}

function call(idx: number, name: string, argsJson: string): ParsedTextToolCall {
  return { id: `${TEXT_FALLBACK_CALL_ID_PREFIX}${idx}`, type: 'function', function: { name, arguments: argsJson } };
}

/** 标记型正则(前缀容错 [^<>]*? 吸收 antml:/｜｜DSML｜｜/任意非'<>'占位;不含 '<' 杜绝 ReDoS)。 */
const INVOKE_OPEN = /<[^<>]*?invoke\s+name="([^"]+)"\s*>/gi;
const INVOKE_CLOSE = /<\/[^<>]*?invoke\s*>/gi;
const PARAM_OPEN = /<[^<>]*?parameter\s+name="([^"]+)"(?:\s+string="([^"]*)")?\s*>/gi;
const PARAM_CLOSE = /<\/[^<>]*?parameter\s*>/gi;
/** 剔除工具标记后,清掉正文里游离的 invoke/parameter/tool_calls/function_calls 收尾标记(值里写了字面闭合标记时的泄漏)。
 *  前后缀都有界:不收口的 `<` 后跟成千上万个关键词时,无界的 `[^<>]*?` 会每个关键词都把后缀扫到文末 → O(n²)(Codex 12-13 #1)。
 *  真实前缀只有 antml:/｜DSML｜/｜｜DSML｜｜,后缀是 ` name="…" string="…"`,64 / 256 绰绰有余。 */
const STRAY_TAGS = /<\/?[^<>]{0,64}?(?:invoke|parameter|tool_calls|function_calls)[^<>]{0,256}?>/gi;
/** DSML 外壳:网关把 antml: 换成 ｜DSML｜ / ｜｜DSML｜｜ 占位后,调用外面那层 `<｜DSML｜function_calls>` / `<｜｜DSML｜｜ calls>`
 *  (12-13 实证:invoke 剥掉了、外壳留在正文里上屏)。只认真标签:`<` / `</` 紧跟全角竖线(U+FF5C)夹着的 DSML,再跟标签词;
 *  散文里的 `<note about DSML calls>` 不算(Codex 12-13 #3)。整条定长有界,无 ReDoS。 */
const DSML_WRAPPER = /<\/?\uFF5C{1,2}DSML\uFF5C{1,2}[ \t]{0,4}(?:function_|tool_)?calls[ \t]{0,4}>/gi;
/** 非 global 副本给 .test 用(global 正则的 lastIndex 会在两次 test 之间串位)。 */
const DSML_WRAPPER_ONCE = new RegExp(DSML_WRAPPER.source, 'i');

const MAX_LEN = 200_000;

/** 解析单个 invoke body 内的参数(容忍漏写 </parameter>:值取到下一个 parameter 起始或 body 末尾)。 */
function parseParams(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const opens: Array<{ key: string; hint?: string; openStart: number; valStart: number }> = [];
  PARAM_OPEN.lastIndex = 0;
  let pm: RegExpExecArray | null;
  while ((pm = PARAM_OPEN.exec(body)) !== null) {
    opens.push({ key: pm[1], hint: pm[2], openStart: pm.index, valStart: PARAM_OPEN.lastIndex });
  }
  for (let i = 0; i < opens.length; i++) {
    const p = opens[i];
    const nextOpenStart = i + 1 < opens.length ? opens[i + 1].openStart : body.length;
    // 只在 [valStart, nextOpenStart) 窗口找 </parameter>:窗口互不重叠,总扫描 O(n)。
    // 否则缺闭合标记时每个 param 都 exec 到 body 末尾 → O(n²)(大量未闭合 <parameter> 输入打成 DoS)。
    const seg = body.slice(p.valStart, nextOpenStart);
    PARAM_CLOSE.lastIndex = 0;
    const cm = PARAM_CLOSE.exec(seg);
    const valEnd = cm ? p.valStart + cm.index : nextOpenStart;
    const raw = body.slice(p.valStart, valEnd).trim();
    if (p.hint === 'false') {
      try {
        args[p.key] = JSON.parse(raw);
      } catch {
        args[p.key] = raw;
      }
    } else {
      args[p.key] = raw;
    }
  }
  return args;
}

/** ① Anthropic <invoke>/<parameter>(前缀容错 + 截断容错);string="false" 的参数按 JSON 解析。
 *  注:不跳过代码围栏(```)内的 <invoke> —— 本就用文本工具调用的模型,其调用常与 ```代码块narration
 *  交错,围栏跳过会因 ``` 配对错乱(未闭合/奇数个)漏掉真实调用、致 loop 静默收尾(2026-06-15 回归)。
 *  代价:文档里"举例的" <invoke> 也会被当真调用——对文本工具调用模型这是可接受取舍(无法可靠区分)。 */
function parseAnthropic(content: string): ParseResult | null {
  if (!/invoke\s+name=/i.test(content)) return null;
  // 先收集所有 invoke 起始(含位置);body 边界 = 最近的 </invoke> 或下一个 <invoke 或 文末。
  INVOKE_OPEN.lastIndex = 0;
  const opens: Array<{ name: string; openStart: number; bodyStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = INVOKE_OPEN.exec(content)) !== null) {
    opens.push({ name: m[1].trim(), openStart: m.index, bodyStart: INVOKE_OPEN.lastIndex });
  }
  if (!opens.length) return null;

  const calls: ParsedTextToolCall[] = [];
  const spans: Array<[number, number]> = []; // 需从正文剔除的 [start,end) 区间
  for (let i = 0; i < opens.length; i++) {
    const o = opens[i];
    const nextOpenStart = i + 1 < opens.length ? opens[i + 1].openStart : content.length;
    // 只在 [bodyStart, nextOpenStart) 窗口找 </invoke>:窗口互不重叠,N 个 open 总扫描 = O(n)。
    // 否则缺闭合标记时每个 open 都 exec 到 EOF → N×O(n) = O(n²)(大量未闭合 <invoke> 输入打成 DoS)。
    const seg = content.slice(o.bodyStart, nextOpenStart);
    INVOKE_CLOSE.lastIndex = 0;
    const cm = INVOKE_CLOSE.exec(seg);
    let bodyEnd = nextOpenStart;
    let spanEnd = nextOpenStart;
    if (cm) {
      bodyEnd = o.bodyStart + cm.index;
      spanEnd = bodyEnd + cm[0].length; // 连闭合标记一起剔除
    }
    if (!o.name) continue;
    const args = parseParams(seg.slice(0, cm ? cm.index : seg.length));
    calls.push(call(calls.length, o.name, JSON.stringify(args)));
    spans.push([o.openStart, spanEnd]);
  }
  if (!calls.length) return null;

  // 拼出剔除工具调用区间后的正文 + 清理游离的 invoke/parameter/tool_calls 标记与 DSML 外壳(值里写了字面闭合标记时的泄漏)。
  let cleaned = '';
  let cur = 0;
  for (const [s, e] of spans) {
    if (s > cur) cleaned += content.slice(cur, s);
    cur = Math.max(cur, e);
  }
  cleaned += content.slice(cur);
  cleaned = cleaned.replace(STRAY_TAGS, '').replace(DSML_WRAPPER, '').trim();
  return { toolCalls: calls, cleaned };
}

/** ② Kimi K2 <|tool_call_begin|>functions.NAME:IDX<|tool_call_argument_begin|>{json}<|tool_call_end|> */
function parseKimi(content: string): ParseResult | null {
  if (!content.includes('<|tool_call_begin|>')) return null;
  // 收尾容错:<|tool_call_end|> 缺失时,argument 取到下一个 <|tool_call_begin|> 或文末。
  const re = /<\|tool_call_begin\|>([\s\S]*?)<\|tool_call_argument_begin\|>([\s\S]*?)(?:<\|tool_call_end\|>|(?=<\|tool_call_begin\|>)|$)/g;
  const calls: ParsedTextToolCall[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const name = m[1].trim().replace(/^functions\./, '').replace(/:\d+\s*$/, '').trim();
    if (!name) continue;
    const args = m[2].trim();
    calls.push(call(calls.length, name, args.startsWith('{') ? args : '{}'));
  }
  if (!calls.length) return null;
  const cleaned = content.replace(re, '').replace(/<\|tool_calls_section_(?:begin|end)\|>/g, '').trim();
  return { toolCalls: calls, cleaned };
}

/** ③ DeepSeek 原生 <｜tool▁call▁begin｜>function<｜tool▁sep｜>NAME ```json {json} ```<｜tool▁call▁end｜>。
 *     ｜=U+FF5C ▁=U+2581,用转义避免源码编码歧义。收尾容错同上。 */
function parseDeepSeek(content: string): ParseResult | null {
  if (!content.includes('｜tool▁call▁begin｜')) return null;
  const re = /<｜tool▁call▁begin｜>[\s\S]*?<｜tool▁sep｜>([\s\S]*?)(?:<｜tool▁call▁end｜>|(?=<｜tool▁call▁begin｜>)|$)/g;
  const calls: ParsedTextToolCall[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const seg = m[1].trim();
    const nm = seg.match(/^([A-Za-z0-9_.\-]+)/);
    if (!nm) continue;
    const name = nm[1].replace(/^functions\./, '');
    const jm = seg.match(/```(?:json)?\s*([\s\S]*?)```/);
    let args = jm ? jm[1].trim() : seg.slice(nm[0].length).trim();
    if (!args.startsWith('{')) args = '{}';
    calls.push(call(calls.length, name, args));
  }
  if (!calls.length) return null;
  const cleaned = content
    .replace(re, '')
    .replace(/<｜tool▁calls▁(?:begin|end)｜>/g, '')
    .trim();
  return { toolCalls: calls, cleaned };
}

export function parseTextToolCalls(content: string): ParseResult {
  if (!content || content.length > MAX_LEN) return { toolCalls: [], cleaned: content };
  return (
    parseAnthropic(content) ||
    parseKimi(content) ||
    parseDeepSeek(content) || { toolCalls: [], cleaned: content }
  );
}

/**
 * 去掉工具调用标记后剩下的散文:末轮重做又泄漏时,拿第一发的总结垫底(agentLoop)。
 * 剥完仍像工具调用(Harmony `to=` 之类认不出的格式)就返回空串 —— 宁可不留,也不让没执行的调用上屏。
 */
export function proseWithoutToolCalls(content: string): string {
  if (!content || content.length > MAX_LEN) return '';
  const cleaned = parseTextToolCalls(content).cleaned.replace(DSML_WRAPPER, '').trim();
  return looksLikeToolCallText(cleaned) ? '' : cleaned;
}

/**
 * 正文是否「看起来含工具调用意图」但没被解析成结构化调用。
 * agent loop 的安全网:原生 tool_calls 为空、文本兜底也没解出来,但正文带工具调用标记时,
 * 别静默收尾——而是回灌一条纠正提示让模型用原生函数调用重试(见 agentLoop 的 recovery)。
 * 严格匹配「带 name= 的 invoke / 带起始 token 的 Kimi·DeepSeek / 紧跟 JSON 的 to=NAME」,避免把单纯讨论这些语法的散文误判。
 * 字符类 [^<>] + 长度上限:这函数跑在 recovery 路径的原始模型正文上,裸 `<` 串否则会 O(n²) 卡死。
 */
export function looksLikeToolCallText(content: string): boolean {
  if (!content || content.length > MAX_LEN) return false;
  return (
    /<[^<>]*?invoke\s+name="/i.test(content) ||
    // 只剩 DSML 外壳(invoke 已剥 / 没写全)也算:外壳本身就不该上屏
    DSML_WRAPPER_ONCE.test(content) ||
    content.includes('<|tool_call_begin|>') ||
    content.includes('｜tool▁call▁begin｜') ||
    // ④ Harmony / 网关裸渲染:` to=list_dir code:\n{"path":…}`、`commentary to=functions.x json{…}`(09-13 用户导出实证:
    //    末轮不带 tools 时模型这么写,原样上了屏)。要求紧跟 `{"` 以免散文里的 to= 误判;只做识别(纠错重试 / 终稿丢弃),不解析。
    /\bto=(?:functions\.)?[A-Za-z_][\w.\-]*\s*(?:code|json)?\s*:?\s*\{"/.test(content)
  );
}

/** 本轮真正发给模型的工具定义(OpenAI function 形状的最小结构)。 */
export interface OfferedToolDef {
  function: { name: string; parameters?: unknown };
}

type JsonSchemaLite = {
  type?: unknown;
  properties?: Record<string, { type?: unknown } | undefined>;
  required?: unknown;
  additionalProperties?: unknown;
  patternProperties?: Record<string, { type?: unknown } | undefined>;
};

/** 键名太长就不拿第三方 schema 的 pattern 去试(pattern 来自 MCP 等工具定义,可能回溯爆炸),按放行算。 */
const PATTERN_KEY_MAX = 256;

/** additionalProperties:false 时,键名命中 patternProperties 里任一 pattern 也算允许。返回命中的子 schema;
 *  pattern 编译不过 / 键名太长 → 返回 {}(放行、不验类型);都不命中 → null。 */
function patternPropertyFor(schema: JsonSchemaLite, key: string): { type?: unknown } | null {
  if (!isPlainObject(schema.patternProperties)) return null;
  for (const [pattern, sub] of Object.entries(schema.patternProperties)) {
    if (key.length > PATTERN_KEY_MAX) return {};
    let re: RegExp;
    try {
      re = new RegExp(pattern, 'u');
    } catch {
      try {
        re = new RegExp(pattern);
      } catch {
        return {}; // 编译不过的 pattern 不拦
      }
    }
    if (re.test(key)) return isPlainObject(sub) ? sub : {};
  }
  return null;
}

const NUMERIC_STRING = /^\s*-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i;

function parsesTo(value: string, pred: (v: unknown) => boolean): boolean {
  try {
    return pred(JSON.parse(value));
  } catch {
    return false;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 顶层类型的保守检查:只拦明显对不上的(对象当字符串、乱字当数字…);字符串编码的数字 / 布尔 / JSON 照放(文本格式本来就是字符串)。 */
function matchesType(value: unknown, type: unknown): boolean {
  if (value === null || value === undefined) return true;
  const types = Array.isArray(type) ? type : [type];
  if (!types.length || types.some((t) => typeof t !== 'string')) return true;
  return types.some((t) => {
    switch (t) {
      case 'string':
        return typeof value !== 'object';
      case 'number':
        return (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && NUMERIC_STRING.test(value));
      case 'integer':
        return (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && NUMERIC_STRING.test(value) && Number.isInteger(Number(value)));
      case 'boolean':
        return typeof value === 'boolean' || value === 'true' || value === 'false';
      case 'array':
        return Array.isArray(value) || (typeof value === 'string' && parsesTo(value, Array.isArray));
      case 'object':
        return isPlainObject(value) || (typeof value === 'string' && parsesTo(value, isPlainObject));
      case 'null':
        return false;
      default:
        return true; // 不认识的类型不拦
    }
  });
}

/**
 * 正文里解析出来的调用能不能执行:返回英文原因(拼进纠错提示给模型看),能执行返回 null。
 * 原生调用由 provider 按本轮 tools 约束;正文里写的调用没有这层,模型可能写出本轮没给的工具(延迟加载 / 被白名单拿掉的)
 * 或残缺参数。名字(原名或 canonical 后)必须在本轮 offeredDefs 里;参数是对象、必填齐、additionalProperties:false 时无多余键(命中 patternProperties 的不算多余)、顶层类型对得上。
 * 审批不在这里:过了闸的调用与原生调用走同一套审批闸门。
 */
export function textToolCallIssue(
  calls: ReadonlyArray<{ function: { name: string; arguments: string } }>,
  offeredDefs: ReadonlyArray<OfferedToolDef> | null | undefined,
  canonical: (name: string) => string = (n) => n,
): string | null {
  const offered = new Map<string, OfferedToolDef>();
  for (const d of offeredDefs || []) if (d?.function?.name) offered.set(d.function.name, d);
  for (const c of calls) {
    const raw = String(c?.function?.name || '').trim();
    const def = offered.get(raw) || offered.get(canonical(raw));
    if (!def) return `The tool "${raw || '(empty)'}" is not available in this turn.`;
    let args: unknown;
    try {
      args = JSON.parse(c.function.arguments || '{}');
    } catch {
      return `The arguments for "${raw}" are not valid JSON.`;
    }
    if (!isPlainObject(args)) return `The arguments for "${raw}" must be a JSON object.`;
    const schema = (isPlainObject(def.function.parameters) ? def.function.parameters : {}) as JsonSchemaLite;
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    // run_bash 的 user_note 只给人看,漏了照跑(hostExec.ts),不为它退回重试。
    const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string' && !(k === 'user_note' && def.function?.name === 'run_bash')) : [];
    for (const key of required) {
      if (!(key in args) || args[key] === undefined) return `The call to "${raw}" is missing the required argument "${key}".`;
    }
    for (const [key, value] of Object.entries(args)) {
      let prop = props[key];
      if (!prop) {
        if (schema.additionalProperties !== false) continue;
        const matched = patternPropertyFor(schema, key);
        if (!matched) return `The call to "${raw}" has an unexpected argument "${key}".`;
        prop = matched;
      }
      if (isPlainObject(prop) && !matchesType(value, prop.type)) {
        return `The argument "${key}" for "${raw}" does not match the expected type ${JSON.stringify(prop.type)}.`;
      }
    }
  }
  return null;
}
