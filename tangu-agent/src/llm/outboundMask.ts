/**
 * 发给模型前脱敏(借鉴 yetone/magpie 的 redact,MIT;方案页 docs/ToBeImproved/借鉴magpie方案_2026-10-28/mask.html)。
 *
 * 引擎出站一处:包住 brain.llm.streamProviderCompletion,直连 / 订阅 / Forsion 云端一视同仁。
 *   - 出站:整包(payload 里所有字符串,不按字段名挑)把密钥 / 令牌换成 `{{API_KEY_xxxxxxxx}}`。占位符由本机一把随机密钥
 *     HMAC 派生:同一值永远同一占位符、重启不变 → 提示词缓存不断。这把密钥只在 tanguHome,不随同步走。
 *   - 回程:回复文本、思考文本、工具调用参数里的占位符在交回 agentLoop 之前换回真值(工具执行用的是真值)。流式输出按最长
 *     占位符长度留尾,防止占位符被切成两半。厂商签过名的思考块(outputItems)原样不动 —— 签名盖的是占位符版本。
 *   - 开着却跑不了 → 抛不可重试的 LlmError,这一轮不发,绝不悄悄原样发出。
 *   - 「从不遮住」只存值的 HMAC;记录只留类型 / 长度 / 头 4 字符,7 天,只在本机。
 * 与 core/redact.ts 无关:那个是记忆 / 诊断用的单向 [REDACTED],不可逆。
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LlmError, type ToolCall } from '../core/types.js';
import type { FimCompletionOpts, LlmBrain, StreamOpts, StreamResult } from '../seams/cloudBrain.js';
import { DIRECT_MARK, ENGINE_PAYLOAD_MARKS, SESSION_MARK } from './openaiCompat.js';
import { getRawSection } from '../core/config.js';
import { tanguHome } from '../core/tanguHome.js';
import { perAccount } from '../core/accountScope.js';

export type MaskAction = 'mask' | 'warn' | 'block';
export interface MaskSettings { secrets: boolean; personal: boolean; action: MaskAction }
/** 一个被找到的值(不含原值):kind 类型、ph 占位符、head 头 4 字符、len 长度。 */
export interface MaskHit { kind: string; ph: string; head: string; len: number }

export const DEFAULT_MASK_SETTINGS: MaskSettings = { secrets: true, personal: false, action: 'mask' };

/** config.json 的 `masking` 段;缺省 = 密钥开、个人信息关、遮住。 */
export function maskSettings(): MaskSettings {
  const raw = getRawSection('masking') || {};
  return {
    secrets: raw.secrets !== false,
    personal: raw.personal === true,
    action: raw.action === 'warn' || raw.action === 'block' ? raw.action : 'mask',
  };
}

// ── 规则(magpie internal/redact/redact.go 里密钥 / 个人信息那两组的子集)──────────────────────────
// 两侧不许挨着的字符集(字面字符,不是正则字符类)
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const TOKEN_CH = ALNUM + '_-';
const SECRET_CH = '[A-Za-z0-9_\\-./+=~!@#%^&*]';
const QUOTE = `(?:\\\\?["'])?`;
const SECRET_NAMES = 'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential';

const hasLetter = (v: string) => /[A-Za-z]/.test(v);
const hasDigit = (v: string) => /\d/.test(v);
/** `$VAR` / `${…}` / `<your key>` / `****` 之类是占位写法,不是值。 */
const notAVariable = (v: string) => !/^[$%{<[*]/.test(v) && v.replace(/[*xX.]/g, '') !== '';
/** 配置里的密钥值:字母和数字都有;`process.env.X` / `os.getenv` 是代码不是值。 */
const secretValue = (v: string) => notAVariable(v) && !/^(?:process\.env|os\.)/.test(v) && hasLetter(v) && hasDigit(v);
/** `sk-` 开头的 slug(sk-learn-model-v2)不是 key:有大写,或全是 hex,或有一段 ≥16 才算。 */
const notASlug = (v: string) => /[A-Z]/.test(v) || !/[^-_0-9a-f]/.test(v.slice(3)) || v.split(/[-_]/).some((w) => w.length >= 16);
const luhn = (v: string) => {
  const d = v.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i];
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return d.length >= 13 && sum % 10 === 0;
};
const chineseId = (v: string) => {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = w.reduce((s, x, i) => s + x * +v[i], 0);
  return '10X98765432'[sum % 11] === v[17].toUpperCase();
};
const FILE_EXT = /\.(?:png|jpe?g|gif|svg|webp|ico|json|js|mjs|cjs|ts|tsx|jsx|css|md|txt|lock|ya?ml|toml|html?|py|go|rs)$/i;

interface Rule {
  kind: string;
  re: RegExp;
  /** 两侧不许挨着的字符(长单词里的一截不是 key)。 */
  bound?: string;
  ok?: (v: string, s: string, at: number) => boolean;
  personal?: boolean;
}
const R = (src: string, flags = 'g') => new RegExp(src, flags);
const RULES: Rule[] = [
  { kind: 'PRIVATE_KEY', re: R('-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]+?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----') },
  { kind: 'API_KEY', re: R('sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}'), bound: TOKEN_CH, ok: notASlug },
  { kind: 'API_KEY', re: R('[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}'), bound: TOKEN_CH, ok: secretValue },
  { kind: 'API_KEY', re: R('(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})'), bound: TOKEN_CH },
  { kind: 'API_KEY', re: R('AIza[0-9A-Za-z_-]{35}'), bound: TOKEN_CH },
  { kind: 'API_KEY', re: R('xox[abposr]-[0-9A-Za-z-]{10,}'), bound: TOKEN_CH },
  { kind: 'API_KEY', re: R('(?:sk|rk)_live_[0-9A-Za-z]{20,}'), bound: TOKEN_CH },
  { kind: 'API_KEY', re: R('(?:AKIA|ASIA)[0-9A-Z]{16}'), bound: ALNUM },
  { kind: 'API_KEY', re: R('(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43})'), bound: TOKEN_CH },
  { kind: 'TOKEN', re: R('eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}'), bound: TOKEN_CH },
  // Authorization: Bearer <token>
  { kind: 'TOKEN', re: R('\\b[Bb]earer[ \\t]+([A-Za-z0-9._~+/-]{16,}=*)'), ok: secretValue },
  // user:password@host 里的 password(Redis 那种 :password@host 也算)
  { kind: 'PASSWORD', re: R(`[A-Za-z][A-Za-z0-9+.-]{0,30}://[^\\s:@/?#"'<>]{0,256}:([^\\s@/?#"'<>]{3,256})@`), ok: notAVariable },
  // .env / 配置里的 DB_PASSWORD=… / "apiKey": "…"
  { kind: 'SECRET', re: R(`[A-Za-z0-9_.-]{0,40}(?:${SECRET_NAMES})[A-Za-z0-9_.-]{0,40}${QUOTE}[ \\t]*[:=][ \\t]*${QUOTE}(${SECRET_CH}{8,512})`, 'gi'),
    ok: (v, s, at) => secretValue(v) && secretName(/([A-Za-z0-9_.-]+)["'`]?[ \t]*[:=][ \t]*["'`]?$/.exec(s.slice(Math.max(0, at - 90), at))?.[1] || '') },
  // 中文里说出来的:密码：786kih / 密钥为 …
  { kind: 'PASSWORD', re: R(`(?:密码|密碼|口令)[ \\t]*(?:[:：=]|[为為是][ \\t]*[:：]?)[ \\t]*["'“「]?(${SECRET_CH}{4,63})`), ok: notAVariable },
  { kind: 'SECRET', re: R(`(?:密钥|密鑰|令牌|金鑰)[ \\t]*(?:[:：=]|[为為是][ \\t]*[:：]?)[ \\t]*["'“「]?(${SECRET_CH}{6,})`), ok: (v) => notAVariable(v) && (hasLetter(v) || v.length >= 6) },

  { kind: 'EMAIL', re: R('[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63}){0,8}\\.[A-Za-z]{2,24}'), bound: ALNUM + '_%+-', ok: (v) => !/^git@/i.test(v) && !FILE_EXT.test(v) && !NOT_TLD.test(v), personal: true },
  { kind: 'ID_CARD', re: R('[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]'), bound: ALNUM, ok: chineseId, personal: true },
  // 11 位 1[3-9] 开头既是手机号也是订单号的样子:前面紧挨着 id / 订单号 之类就不算
  { kind: 'PHONE', re: R('(?:\\+?86[- ]?)?1[3-9]\\d{9}'), bound: ALNUM, ok: (v, s, at) => !/(?:id|order|no\.?|#|号)[\s:：=_-]*$/i.test(s.slice(Math.max(0, at - 12), at))
    // JSON 里不带引号的数字(大小 / 时间戳)、前后挨着字节单位的,是数不是手机号
    && !/"[ \t]*:[ \t]*$/.test(s.slice(Math.max(0, at - 4), at)) && !/^[ \t]*(?:bytes?|B|KB|MB|GB|ms)\b/.test(s.slice(at + v.length, at + v.length + 8))
    && !/\b(?:bytes?|size)[\s:=]*$/i.test(s.slice(Math.max(0, at - 8), at)), personal: true },
  { kind: 'BANK_CARD', re: R('[3-6]\\d{3}(?:[ -]?\\d{4}){2,3}(?:[ -]?\\d{1,3})?'), bound: ALNUM, ok: luhn, personal: true },
];

interface Span { start: number; end: number; kind: string; value: string }
const PERSONAL_KINDS = new Set(RULES.filter((r) => r.personal).map((r) => r.kind));
/** JSON 叶子的字段名是密钥的名字(password / apiKey / client_secret / access_token…):解析成叶子后规则看不到「名 = 值」的上下文,
 *  按字段名认。分页游标之类(next_page_token、cursor)不算。 */
const SECRET_FIELD = /(?:password|passwd|pwd|passphrase|secret|token|credential|api[_-]?key|access[_-]?key|private[_-]?key|(?:^|[_.-])key)s?$/i;
// 只豁免「分页 / 防 CSRF / 元素句柄」那几种 token 本身(next_page_token、csrf_token、element_token);pagerduty_token、element_api_key 照遮
const NOT_SECRET_FIELD = /(?:page|cursor|csrf|xsrf|continuation|element)[_.-]?tokens?$/i;
/** 名字以密钥类词结尾(DB_PASSWORD、SECRET_KEY、client_secret)才算;tokenizer、next_page_token、csrf_token 不算。 */
const secretName = (name: string): boolean => SECRET_FIELD.test(name) && !NOT_SECRET_FIELD.test(name);
/** 长得像邮箱的 systemd 单元(getty@tty1.service)、pytest fixture(x@pytest.fixture)、保留域名。 */
const NOT_TLD = /\.(?:service|socket|target|mount|automount|timer|slice|scope|device|swap|path|fixture|local|localhost|internal|invalid|test|example)$/i;
function leafSpans(text: string, opts: Pick<MaskSettings, 'secrets' | 'personal'>, field?: string): Span[] {
  const spans = findSensitive(text, opts);
  if (field && opts.secrets && !spans.length && text.length >= 8 && text.length <= 512 && secretName(field) && secretValue(text)) {
    spans.push({ start: 0, end: text.length, kind: 'SECRET', value: text });
  }
  return spans;
}

/** 在一段文本里找敏感值(按出现顺序,互不重叠)。 */
export function findSensitive(text: string, opts: Pick<MaskSettings, 'secrets' | 'personal'> = DEFAULT_MASK_SETTINGS): Span[] {
  const spans: Span[] = [];
  for (const r of RULES) {
    if (r.personal ? !opts.personal : !opts.secrets) continue;
    r.re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = r.re.exec(text)); ) {
      const value = m[1] ?? m[0];
      const start = m.index + (m[1] != null ? m[0].lastIndexOf(m[1]) : 0);
      const end = start + value.length;
      if (r.bound && ((start > 0 && r.bound.includes(text[start - 1])) || (end < text.length && r.bound.includes(text[end])))) continue;
      if (r.ok && !r.ok(value, text, start)) continue;
      // 规则按优先级排:和前面规则认出的重叠就让(postgres://app:密码@host 里先是密码,不是邮箱)
      if (spans.some((x) => start < x.end && end > x.start)) continue;
      spans.push({ start, end, kind: r.kind, value });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

// ── 本机密钥 / 占位符 ──────────────────────────────────────────────────────────────────────────
const maskDir = () => join(tanguHome(), 'masking');
let keyCache: { home: string; key: Buffer } | null = null;
function maskKey(): Buffer {
  const home = tanguHome();
  if (keyCache?.home === home) return keyCache.key;
  const file = join(maskDir(), 'key');
  let key: Buffer;
  if (!existsSync(file)) {
    mkdirSync(maskDir(), { recursive: true });
    // wx:两个进程同时建,只有一个写得进去;另一个读回它写的那把,两边的占位符才一致
    try { writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); } catch (e: any) { if (e?.code !== 'EEXIST') throw e; }
  }
  key = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
  if (key.length < 16) throw new Error('masking key is unreadable');
  keyCache = { home, key };
  return key;
}
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function b32(buf: Buffer, n: number): string {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5 && out.length < n) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
    if (out.length >= n) break;
  }
  return out;
}
export function placeholderFor(kind: string, value: string): string {
  return `{{${kind}_${b32(createHmac('sha256', maskKey()).update(`${kind}\0${value}`).digest(), 8)}}}`;
}
/** 「从不遮住」存的是这个,不存原值。 */
export const allowHash = (value: string) => createHmac('sha256', maskKey()).update(`allow\0${value}`).digest('hex');

// ── 从不遮住 ────────────────────────────────────────────────────────────────────────────────────
export interface AllowEntry { hash: string; kind: string; len: number; at: number }
const allowFile = () => join(maskDir(), 'allow.json');
export function readAllowList(): AllowEntry[] {
  try { const v = JSON.parse(readFileSync(allowFile(), 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writeJsonAtomic(file: string, v: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
  renameSync(tmp, file);
}
/** 加进「从不遮住」:只存 HMAC + 类型 / 长度(给管理列表看),不存值的任何字符。值由界面从它手里的工具结果里取。 */
export function allowValue(value: string, kind: string): AllowEntry {
  const hash = allowHash(value);
  const entry: AllowEntry = { hash, kind, len: value.length, at: Date.now() };
  writeJsonAtomic(allowFile(), [...readAllowList().filter((e) => e.hash !== hash), entry]);
  return entry;
}
export function removeAllow(hash: string): void {
  writeJsonAtomic(allowFile(), readAllowList().filter((e) => e.hash !== hash));
}

// ── 记录:类型 / 长度 / 头 4 字符,7 天,只在本机 ──────────────────────────────────────────────────
export interface MaskLogLine { t: number; sid: string; action: MaskAction; hits: MaskHit[] }
const logFile = () => join(maskDir(), 'log.jsonl');
const LOG_DAYS = 7;
// 多账号模式按账号分(core/accountScope.ts):去重表、原文 ↔ 占位符对照表都是每个账号一份;单人模式一份,行为不变。
const maskState = perAccount(() => ({
  logged: new Set<string>(), // 同一会话同一个值只记一次(每轮都会重发历史)
  prunedAt: 0,
  /** 进程内:占位符 → 原值(换回用),原值 → 占位符(之后哪里再出现这个值都换,哪怕没有上下文能让规则认出它)。只在内存。 */
  phValue: new Map<string, string>(),
  known: new Map<string, { kind: string; ph: string }>(),
}));
function appendLog(sid: string, action: MaskAction, hits: MaskHit[]): void {
  const st = maskState();
  const logged = st.logged;
  const fresh = hits.filter((h) => !logged.has(`${sid}\0${h.ph}`));
  if (!fresh.length) return;
  fresh.forEach((h) => logged.add(`${sid}\0${h.ph}`));
  mkdirSync(maskDir(), { recursive: true });
  // 一天修剪一次 7 天前的;去重表跟着清,过期的值再出现时重新记一笔
  if (Date.now() - st.prunedAt > 86400_000) { st.prunedAt = Date.now(); readMaskLog(); logged.clear(); fresh.forEach((h) => logged.add(`${sid}\0${h.ph}`)); }
  appendFileSync(logFile(), JSON.stringify({ t: Date.now(), sid, action, hits: fresh } satisfies MaskLogLine) + '\n', { mode: 0o600 });
}
/** 读最近 7 天(顺手把更早的删掉)。 */
export function readMaskLog(): MaskLogLine[] {
  let lines: MaskLogLine[] = [];
  try { lines = readFileSync(logFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
  const since = Date.now() - LOG_DAYS * 86400_000;
  const kept = lines.filter((l) => l.t >= since);
  if (kept.length < lines.length) writeFileSync(logFile(), kept.map((l) => JSON.stringify(l) + '\n').join(''), { mode: 0o600 });
  return kept;
}

// ── 出站:整包脱敏 ──────────────────────────────────────────────────────────────────────────────
/** 不碰的字段:工具定义 / 模型名 / 各种 id / 厂商签过名或加密的内容。签名盖的是厂商写的原文,改一个字就 400。
 *  SESSION_MARK 是会话键(只变成 opencode.ai 的请求头,不上 body):会话 UUID 的数字段偶尔凑成合法卡号,不跳过会让「拦截」档把任何直连请求拦下。 */
const SKIP_KEYS = new Set(['tools', 'tool_choice', 'model', 'modelId', 'response_format', 'encrypted_content', 'signature', 'id', 'call_id', 'tool_call_id', 'tool_use_id', 'prompt_cache_key', 'cacheKey', SESSION_MARK]);
/** 引擎标记(openaiCompat.ts 的 ENGINE_PAYLOAD_MARKS:直连 / 协议 / 账号 id / run id / 会话键 / 插件模型登记)。它们发出前被摘掉、
 *  变成请求头或只在本机分发,不进请求体;run / 账号 / 登记 id 是 UUID,数字段偶尔凑成合法卡号,扫了就让「拦截」档把整个请求拦下。
 *  只认 payload **根上**登记过的键:没登记的 `__tangu_*`、更深处或工具参数 JSON 里的同名键照常扫(按位置豁免)。仪器:outboundMask.marks.test.ts。
 *  runId:托管面(httpBrain)的惰性描述符把 BuildPayloadOpts 整体展开在根上,run UUID 随请求体发给云端;同理只豁免根上这一处。 */
const ROOT_MARKS = new Set([...ENGINE_PAYLOAD_MARKS, 'runId']);
/** 整串都是 base64 的图片 / 文件(可带 data: 头):随机字节里偶尔能凑出 AKIA… 的样子,不扫。只看开头会被「长前缀 + 密钥」绕过,所以整串核。 */
const BLOB_RE = /^(?:data:[\w/+.-]{1,80};base64,)?[A-Za-z0-9+/=_-]+$/;
const isBlob = (s: string) => s.length > 2000 && BLOB_RE.test(s);
const SEALED_TYPES = new Set(['thinking', 'redacted_thinking', 'reasoning']);
/** 原文 ↔ 占位符对照表(maskState 里,每个账号一份)的上限。 */
const KNOWN_MAX = 2000;
const KNOWN_MIN_LEN = 8;
/** 同一个值的类型按第一次认出的算:换了上下文(连接串里的密码 / 配置里的 SECRET)也是同一个占位符,缓存不断、换回对得上。 */
const canonicalKind = (value: string, kind: string): string => maskState().known.get(value)?.kind ?? kind;
function remember(value: string, kind: string, ph: string): void {
  const { phValue, known } = maskState();
  phValue.set(ph, value);
  if (value.length < KNOWN_MIN_LEN) return;
  const prev = known.get(value);
  known.delete(value);
  known.set(value, prev ?? { kind, ph });
  if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!);
}
/** 之前认出的值,按它那一类现在开没开过滤(关掉个人信息后,记住的邮箱不再遮)。 */
const knownFor = (settings: Pick<MaskSettings, 'secrets' | 'personal'>) =>
  [...maskState().known.entries()].filter(([, k]) => (PERSONAL_KINDS.has(k.kind) ? settings.personal : settings.secrets));

/**
 * 敏感值规则扫描只缓存进程内的结果。缓存键用字符串的 SHA-256 和长度，避免把原文长期放进缓存键；
 * 位置、设置和白名单版本也在键里，因为 JSON 叶子会按字段名补认密钥，而同一文本在不同位置的豁免不同。
 */
export const MASK_SCAN_CACHE_MAX_ENTRIES = 1024;
export const MASK_SCAN_CACHE_MAX_BYTES = 1024 * 1024;
type CachedSpan = Pick<Span, 'start' | 'end' | 'kind'>;
interface MaskScanCacheEntry { spans: CachedSpan[]; bytes: number }
const maskScanCache = new Map<string, MaskScanCacheEntry>();
let maskScanCacheBytes = 0;
let maskScanFullRuleScans = 0;
let maskScanCacheHits = 0;
let maskScanInputs: { settings: string; allow: string } | null = null;

/** 白名单文件只存 HMAC 和元数据，这个版本串不包含任何原值。 */
function allowListVersion(entries: AllowEntry[]): string {
  const body = entries.map((e) => `${e.hash}\0${e.kind}\0${e.len}\0${e.at}`).sort().join('\n');
  return createHash('sha256').update(body).digest('hex');
}

function maskScanKey(text: string, settings: MaskSettings, allowVersion: string, inner: boolean, field?: string): string {
  const digest = createHash('sha256').update(text).digest('hex');
  return JSON.stringify([settings.secrets, settings.personal, settings.action, allowVersion, inner ? 'json' : 'text', field ?? null, text.length, Buffer.byteLength(text), digest]);
}

function syncMaskScanInputs(settings: MaskSettings, allowVersion: string): void {
  const next = { settings: JSON.stringify([settings.secrets, settings.personal, settings.action]), allow: allowVersion };
  if (maskScanInputs && (maskScanInputs.settings !== next.settings || maskScanInputs.allow !== next.allow)) {
    maskScanCache.clear();
    maskScanCacheBytes = 0;
  }
  maskScanInputs = next;
}

function cacheSpans(spans: Span[], key: string): void {
  const cached: CachedSpan[] = spans.map(({ start, end, kind }) => ({ start, end, kind }));
  const bytes = Buffer.byteLength(key) + cached.length * 24;
  if (bytes > MASK_SCAN_CACHE_MAX_BYTES) return;
  while (maskScanCache.size >= MASK_SCAN_CACHE_MAX_ENTRIES || maskScanCacheBytes + bytes > MASK_SCAN_CACHE_MAX_BYTES) {
    const oldest = maskScanCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const removed = maskScanCache.get(oldest);
    maskScanCache.delete(oldest);
    maskScanCacheBytes -= removed?.bytes ?? 0;
  }
  maskScanCache.set(key, { spans: cached, bytes });
  maskScanCacheBytes += bytes;
}

function ruleSpans(text: string, settings: MaskSettings, allowVersion: string, inner: boolean, field?: string): Span[] {
  const key = maskScanKey(text, settings, allowVersion, inner, field);
  const cached = maskScanCache.get(key);
  if (cached) {
    maskScanCache.delete(key);
    maskScanCache.set(key, cached);
    maskScanCacheHits++;
    return cached.spans.map((sp) => ({ ...sp, value: text.slice(sp.start, sp.end) }));
  }
  maskScanFullRuleScans++;
  const spans = leafSpans(text, settings, field);
  cacheSpans(spans, key);
  return spans;
}

/** @internal 仅供脱敏回归测试检查缓存是否只扫了新字符串。 */
export function maskScanCacheStats(): { entries: number; bytes: number; fullRuleScans: number; cacheHits: number } {
  return { entries: maskScanCache.size, bytes: maskScanCacheBytes, fullRuleScans: maskScanFullRuleScans, cacheHits: maskScanCacheHits };
}

/** @internal 仅供脱敏回归测试在独立夹具之间清空进程内缓存。 */
export function resetMaskScanCacheForTests(): void {
  maskScanCache.clear();
  maskScanCacheBytes = 0;
  maskScanFullRuleScans = 0;
  maskScanCacheHits = 0;
  maskScanInputs = null;
}

export interface MaskResult { payload: any; hits: MaskHit[]; map: Map<string, string> }

/** 把整包里的敏感值换成占位符。warn 档只找不换。不改入参(消息对象可能和 agentLoop 的历史共用引用)。 */
export function maskPayload(payload: any, settings: MaskSettings): MaskResult {
  const allowEntries = readAllowList();
  const allowSet = new Set(allowEntries.map((e) => e.hash));
  const allowVersion = allowListVersion(allowEntries);
  syncMaskScanInputs(settings, allowVersion);
  const allowedMemo = new Map<string, boolean>();
  const allowed = (v: string): boolean => {
    let r = allowedMemo.get(v);
    if (r === undefined) allowedMemo.set(v, (r = allowSet.has(allowHash(v))));
    return r;
  };
  const hits = new Map<string, MaskHit>();
  const map = new Map<string, string>();
  const replace = settings.action !== 'warn';
  let replaced = 0;
  /** 整包里每个字符串过一遍 fn。JSON 文本(工具参数 / JSON 结果)按叶子过、改了才重新序列化:占位符对应的总是原值,
   *  不是 JSON 转义后的样子,换回时才对得上。跳过的字段与签过名的块只在 payload 本身的结构上认,不在 JSON 文本里认。 */
  const each = (v: any, fn: (s: string, field?: string, inner?: boolean) => string, inner = false, field?: string, root = false): any => {
    if (typeof v === 'string') {
      if (v.length < 8 || isBlob(v)) return v;
      if (/^\s*[{[]/.test(v)) {
        const parsed = tryJson(v);
        if (parsed && typeof parsed === 'object') {
          const before = replaced;
          const leaves = each(parsed, fn, true);
          return replaced > before ? JSON.stringify(leaves) : v;
        }
      }
      return fn(v, inner ? field : undefined, inner);
    }
    if (Array.isArray(v)) return v.map((x) => each(x, fn, inner, field));
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
    if (!inner && SEALED_TYPES.has(v.type) && (v.signature || v.encrypted_content || v.type === 'redacted_thinking')) return v;
    const o: any = {};
    for (const [k, x] of Object.entries(v)) o[k] = !inner && (SKIP_KEYS.has(k) || (root && ROOT_MARKS.has(k))) ? x : each(x, fn, inner, k);
    return o;
  };
  /** 整包入口:根上登记过的引擎标记原样留着(ROOT_MARKS)。 */
  const eachPayload = (v: any, fn: (s: string, field?: string, inner?: boolean) => string): any => each(v, fn, false, undefined, true);
  // 第一遍:只认,不换 —— 认出的值进 known,第二遍整包里原样出现的地方都换(模型回复里复述的密码没有上下文,规则认不出来)
  eachPayload(payload, (s, field, inner = false) => {
    for (const sp of ruleSpans(s, settings, allowVersion, inner, field)) {
      if (allowed(sp.value)) continue;
      const kind = canonicalKind(sp.value, sp.kind);
      remember(sp.value, kind, placeholderFor(kind, sp.value));
    }
    return s;
  });
  const knownNow = knownFor(settings).filter(([value]) => !allowed(value));
  const byValue = new Map(knownNow);
  const knownRe = knownNow.length ? valuesRe(knownNow.map(([v]) => v)) : null;
  const out = eachPayload(payload, (s, field, inner = false) => {
    const spans = ruleSpans(s, settings, allowVersion, inner, field).filter((sp) => !allowed(sp.value)).map((sp) => ({ ...sp, kind: canonicalKind(sp.value, sp.kind) }));
    if (knownRe) for (const m of s.matchAll(knownRe)) {
      const start = m.index!, end = start + m[0].length;
      if (!spans.some((x) => start < x.end && end > x.start)) spans.push({ start, end, kind: byValue.get(m[0])!.kind, value: m[0] });
    }
    if (!spans.length) return s;
    spans.sort((a, b) => a.start - b.start);
    let res = '', last = 0;
    for (const sp of spans) {
      const ph = placeholderFor(sp.kind, sp.value);
      remember(sp.value, sp.kind, ph);
      map.set(ph, sp.value);
      if (!hits.has(ph)) hits.set(ph, { kind: sp.kind, ph, head: sp.value.slice(0, 4), len: sp.value.length });
      res += s.slice(last, sp.start) + (replace ? ph : sp.value);
      last = sp.end;
    }
    if (replace) replaced++;
    return res + s.slice(last);
  });
  // 兜底自检:遮住档下,整包里不许再出现任何一个被遮的原值(≥8 字符;短值可能是普通词)。查到 = 脱敏有漏洞,宁可拦下这一轮
  const long = [...map.values()].filter((v) => v.length >= KNOWN_MIN_LEN);
  if (replace && long.length) {
    const re = valuesRe(long, ''); // 不带 g:test() 不留 lastIndex
    eachPayload(out, (s) => { if (re.test(s)) throw new Error('a masked value is still in the request'); return s; });
  }
  return { payload: out, hits: [...hits.values()], map };
}
const valuesRe = (values: string[], flags = 'g') => new RegExp(values.sort((a, b) => b.length - a.length).map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), flags);

/** 界面用:一段工具参数 / 结果里,发出时会被遮住的值在哪(不含原值,界面从自己手里的文本按位置取)。规则 + 之前认出过的值。 */
/** warn = 「只提醒」档:找到了但原样发出,界面不能说成「遮住」。 */
export interface MaskSpan { kind: string; ph: string; s: number; e: number; warn?: true }
export function maskSpans(text: string, settings: MaskSettings = maskSettings()): MaskSpan[] {
  if ((!settings.secrets && !settings.personal) || !text || text.length < 8) return [];
  const allow = new Set(readAllowList().map((e) => e.hash));
  const out: MaskSpan[] = [];
  const add = (s: number, e: number, rawKind: string, value: string) => {
    if (allow.has(allowHash(value)) || out.some((x) => s < x.e && e > x.s)) return;
    const kind = canonicalKind(value, rawKind);
    out.push({ kind, ph: placeholderFor(kind, value), s, e, ...(settings.action === 'warn' ? { warn: true as const } : {}) });
  };
  for (const sp of findSensitive(text, settings)) add(sp.start, sp.end, sp.kind, sp.value);
  for (const [value, k] of knownFor(settings)) for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + value.length)) add(i, i + value.length, k.kind, value);
  return out.sort((a, b) => a.s - b.s);
}

// ── 回程:换回 ──────────────────────────────────────────────────────────────────────────────────
// 模型偶尔在花括号里加个空格、改大小写:认,但空白最多 2 个(和流式留尾的长度对得上)
const PH_RE = /\{\{\s{0,2}([A-Za-z][A-Za-z0-9_]{0,24}_[A-Za-z2-7]{8})\s{0,2}\}\}/g;
const PH_MAX = 44;
/** esc:换回进 JSON 字符串里的值要转义(流式工具参数),否则引号 / 换行把 JSON 弄坏。 */
export function restoreText(text: string, map: Map<string, string>, esc?: (v: string) => string): string {
  if (!map.size || !text.includes('{')) return text;
  return text.replace(PH_RE, (whole, body: string) => {
    const i = body.lastIndexOf('_');
    const v = map.get(`{{${body.slice(0, i).toUpperCase()}_${body.slice(i + 1).toLowerCase()}}}`);
    return v == null ? whole : esc ? esc(v) : v;
  });
}
const jsonEsc = (v: string) => JSON.stringify(v).slice(1, -1);
/** 流式文本末尾可能是半个占位符:从最后一个可能是开头的 `{` 起留着,等下一段。 */
function holdFrom(buf: string): number {
  const from = Math.max(0, buf.length - PH_MAX);
  for (let i = buf.indexOf('{', from); i >= 0; i = buf.indexOf('{', i + 1)) {
    if (/^\{\{?\s{0,2}[A-Za-z0-9_]*\s{0,2}\}?$/.test(buf.slice(i))) return i;
  }
  return buf.length;
}
type ToolCallDeltaInput = { id: string; args?: string; argsDelta?: string };
type ToolCallDeltaState = { raw: string; rawLength: number; rawParts: string[]; hold: string; full: string };
export function createToolCallDeltaRestorer(
  map: Map<string, string>,
  restore: (text: string) => string = (text) => restoreText(text, map, jsonEsc),
) {
  const states = new Map<string, ToolCallDeltaState>();
  return (info: ToolCallDeltaInput): { args: string; argsLen: number; argsDelta: string } => {
    const state = states.get(info.id) ?? { raw: '', rawLength: 0, rawParts: [], hold: '', full: '' };
    const previousFull = state.full;
    const cumulative = typeof info.args === 'string';
    const inputDelta = info.argsDelta ?? '';
    let raw = '';
    if (cumulative) {
      raw = info.args!;
    } else if (inputDelta) {
      if (!state.rawParts.length && state.raw) state.rawParts.push(state.raw);
      state.rawParts.push(inputDelta);
      state.rawLength += inputDelta.length;
    }
    const previousRaw = cumulative ? (state.rawParts.length ? state.rawParts.join('') : state.raw) : '';
    // Cumulative frames use the raw prefix to distinguish an append from a replacement. The
    // append path below then restores only the newly received suffix.
    const cumulativeAppend = cumulative && raw.length >= state.rawLength
      && raw.slice(0, state.rawLength) === previousRaw;
    let full: string;
    let argsDelta: string;
    if (cumulative && !cumulativeAppend) {
      const cut = holdFrom(raw);
      state.hold = raw.slice(cut);
      full = restore(raw.slice(0, cut));
      argsDelta = full.startsWith(previousFull) ? full.slice(previousFull.length) : full;
    } else {
      const appended = cumulative ? raw.slice(state.rawLength) : inputDelta;
      const pending = state.hold + appended;
      const cut = holdFrom(pending);
      state.hold = pending.slice(cut);
      const restored = restore(pending.slice(0, cut));
      full = state.full + restored;
      argsDelta = restored;
    }
    if (cumulative) {
      state.raw = raw;
      state.rawLength = raw.length;
      state.rawParts = [];
    }
    state.full = full;
    states.set(info.id, state);
    return { args: full, argsLen: full.length, argsDelta };
  };
}
export function createStreamRestorer(map: Map<string, string>, emit?: StreamOpts['onToken']) {
  let buf = '';
  const restore = (raw: string): string => {
    const display = restoreText(raw, map);
    if (display && emit) {
      if (raw === display) emit(display);
      else emit(display, raw);
    }
    return display;
  };
  return {
    push(delta: string): string {
      buf += delta;
      const cut = holdFrom(buf);
      const ready = buf.slice(0, cut);
      buf = buf.slice(cut);
      return restore(ready);
    },
    flush(): string { const r = restore(buf); buf = ''; return r; },
  };
}

// ── 包住 LlmBrain ───────────────────────────────────────────────────────────────────────────────
/** 脱敏没能运行(开着却出错)时抛这个:400 = 不重试;message 带 code 让界面认出来。 */
export const MASKING_FAILED = 'masking_failed';
/** 脱敏后的 payload 上挂一个不可枚举的回指(不进请求体):multiBrain 的 TANGU_LLM_DEBUG 按原 payload 对象挂标签。 */
/** 模型读的:占位符是本机换回的,照抄就能用(magpie 同理)。 */
export const MASKING_SECTION = '## Masked values\n' +
  'Before anything reaches you, secrets (and personal details, if the user turned that on) are replaced on the user\'s computer with placeholders such as {{API_KEY_ab12cd34}} or {{PASSWORD_k3v9x2mq}}. ' +
  'The real value still exists locally. When a task needs it (a command, a config file, an HTTP header, a tool argument), write the placeholder exactly as shown: ' +
  'it is swapped back to the real value before the tool runs, and the user sees the real value in your reply. ' +
  'Do not refuse, ask the user for the value, or try to reconstruct it just because it looks hidden.';
export const MASKED_FROM = '__tangu_masked_from';
export const MASKING_BLOCKED = 'masking_blocked';

/** 直连本机的模型(Ollama / LM Studio 在 localhost):不出这台电脑,不用遮。Forsion 云端在本机跑(开发时)不算 —— 它会再转给上游。 */
export const isLoopbackUrl = (u?: string): boolean => /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(u || '');
export const staysOnMachine = (direct: unknown, baseUrl?: string): boolean => !!direct && isLoopbackUrl(baseUrl);

export function withOutboundMasking(llm: LlmBrain, settings: () => MaskSettings = maskSettings): LlmBrain {
  return {
    ...llm,
    // 行内补全(FIM):前后文里的密钥同样先遮,补出来的再换回
    ...(llm.fimCompletion ? { fimCompletion: async (opts: FimCompletionOpts): Promise<StreamResult> => {
      const s = settings();
      if (!s.secrets && !s.personal) return llm.fimCompletion!(opts);
      let masked: MaskResult;
      try { masked = maskPayload({ prefix: opts.prefix, suffix: opts.suffix ?? '' }, s); }
      catch (e) { throw new LlmError(400, `${MASKING_FAILED}: ${e instanceof Error ? e.message : String(e)}`); }
      if (masked.hits.length && s.action === 'block') throw new LlmError(400, `${MASKING_BLOCKED}: ${masked.hits.length} ${masked.hits[0].kind}`);
      if (s.action === 'warn' || !masked.map.size) return llm.fimCompletion!(opts);
      const text = createStreamRestorer(masked.map);
      const res = await llm.fimCompletion!({ ...opts, prefix: masked.payload.prefix, ...(opts.suffix != null ? { suffix: masked.payload.suffix } : {}),
        onToken: opts.onToken && ((d) => { const r = text.push(d); if (r) opts.onToken!(r); }) });
      const tail = text.flush();
      if (tail) opts.onToken?.(tail);
      return { ...res, content: restoreText(res.content, masked.map) };
    } } : {}),
    streamProviderCompletion: async (opts: StreamOpts): Promise<StreamResult> => {
      const s = settings();
      if ((!s.secrets && !s.personal) || staysOnMachine(opts.payload?.[DIRECT_MARK], opts.baseUrl)) return llm.streamProviderCompletion(opts);
      let masked: MaskResult;
      try {
        masked = maskPayload(opts.payload, s);
      } catch (e) {
        throw new LlmError(400, `${MASKING_FAILED}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (masked.hits.length) {
        try { appendLog(opts.maskScope || '', s.action, masked.hits); } catch { /* 记录写不了不拦这一轮 */ }
        console.log(`[mask] ${s.action} ${masked.hits.length} value(s) before sending: ${[...new Set(masked.hits.map((h) => h.kind))].join(',')}`);
        opts.onMasked?.(masked.hits, s.action);
        if (s.action === 'block') {
          const h = masked.hits[0];
          throw new LlmError(400, `${MASKING_BLOCKED}: ${masked.hits.length} ${h.kind} ${h.head}… (${h.len})`);
        }
      }
      // 没遮任何东西(或只提醒):原 payload 原样发,不换副本
      if (s.action === 'warn' || !masked.map.size) return llm.streamProviderCompletion(opts);
      // 保留原 payload 的引用:multiBrain 的 TANGU_LLM_DEBUG 按 payload 对象挂标签
      Object.defineProperty(masked.payload, MASKED_FROM, { value: opts.payload, enumerable: false });
      const map = masked.map;
      const text = createStreamRestorer(map, opts.onToken);
      const think = createStreamRestorer(map);
      const restoreToolArgs = createToolCallDeltaRestorer(map);
      const res = await llm.streamProviderCompletion({
        ...opts,
        payload: masked.payload,
        onToken: opts.onToken && ((d) => { text.push(d); }),
        onTextPart: opts.onTextPart && (() => { text.flush(); opts.onTextPart!(); }),
        onReasoning: opts.onReasoning && ((d) => { const r = think.push(d); if (r) opts.onReasoning!(r); }),
        onToolCallDelta: opts.onToolCallDelta && ((info) => {
          opts.onToolCallDelta!({ ...info, ...restoreToolArgs(info) });
        }),
      });
      text.flush();
      const tTail = think.flush();
      if (tTail) opts.onReasoning?.(tTail);
      const content = restoreText(res.content, map);
      return {
        ...res,
        content,
        ...(content !== res.content && { restoredText: true as const }),
        reasoning: restoreText(res.reasoning, map),
        toolCalls: res.toolCalls.map((tc) => restoreToolCall(tc, map)),
      };
    },
  };
}
const tryJson = (s: string): any => { try { return JSON.parse(s); } catch { return undefined; } };
/** 工具参数是 JSON 文本:解析后按叶子换回再序列化,值里的引号 / 换行才不会把 JSON 弄坏。解析不了就按文本换。 */
export function restoreArgs(args: string, map: Map<string, string>): string {
  if (!map.size || !(args.includes('{{') || /\\u007[bB]/.test(args))) return args;
  const parsed = tryJson(args);
  if (parsed === undefined || typeof parsed !== 'object') return restoreText(args, map);
  const walk = (v: any): any => typeof v === 'string' ? restoreText(v, map)
    : Array.isArray(v) ? v.map(walk)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return JSON.stringify(walk(parsed));
}
function restoreToolCall(tc: ToolCall, map: Map<string, string>): ToolCall {
  return { ...tc, function: { ...tc.function, arguments: restoreArgs(tc.function.arguments, map) } };
}
