import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findSensitive, maskPayload, restoreText, restoreArgs, createStreamRestorer, createToolCallDeltaRestorer, withOutboundMasking, placeholderFor, allowValue, removeAllow, readAllowList, allowHash, maskSpans, readMaskLog, DEFAULT_MASK_SETTINGS, MASKING_FAILED, MASK_SCAN_CACHE_MAX_ENTRIES, MASK_SCAN_CACHE_MAX_BYTES, maskScanCacheStats, resetMaskScanCacheForTests, type MaskSettings } from './outboundMask.js';
import { LlmError } from '../core/types.js';
import type { LlmBrain, StreamOpts } from '../seams/cloudBrain.js';
import { ENGINE_PAYLOAD_MARKS, SESSION_MARK } from './openaiCompat.js';

const KEY = 'sk-proj-7fQm2Lx9KpV3nR8sT1wY6bZc4dHj0aEu';
const PW = 'Xk9vQ2mLp7Rt';
const ENV = `DATABASE_URL=postgres://app:${PW}@db.internal:5432/app\nOPENAI_API_KEY=${KEY}\nONCALL=ops-oncall@forsion-demo.net\nLOG_LEVEL=debug`;
const ON: MaskSettings = DEFAULT_MASK_SETTINGS;

type ToolDeltaFixture = { id: string; name: string; argsLen: number; args?: string; argsDelta?: string };
const legacyToolHoldFrom = (buf: string): number => {
  const from = Math.max(0, buf.length - 44);
  for (let i = buf.indexOf('{', from); i >= 0; i = buf.indexOf('{', i + 1)) {
    if (/^\{\{?\s{0,2}[A-Za-z0-9_]*\s{0,2}\}?$/.test(buf.slice(i))) return i;
  }
  return buf.length;
};
const legacyJsonEsc = (v: string) => JSON.stringify(v).slice(1, -1);
// An independent callback reference implementation stays here as the byte-for-byte oracle for the stream cases below.
const legacyToolCallDeltas = (frames: ToolDeltaFixture[], map: Map<string, string>): ToolDeltaFixture[] => {
  const argsSeen = new Map<string, string>();
  const argsRaw = new Map<string, string>();
  return frames.map((info) => {
    const raw = typeof info.args === 'string' ? info.args : (argsRaw.get(info.id) ?? '') + (info.argsDelta ?? '');
    argsRaw.set(info.id, raw);
    const full = restoreText(raw.slice(0, legacyToolHoldFrom(raw)), map, legacyJsonEsc);
    const prev = argsSeen.get(info.id) ?? '';
    argsSeen.set(info.id, full);
    return { ...info, args: full, argsLen: full.length, argsDelta: full.startsWith(prev) ? full.slice(prev.length) : full };
  });
};
const splitToolText = (text: string, sizes: number[], id = 'call-1', name = 'Notes'): ToolDeltaFixture[] => {
  const out: ToolDeltaFixture[] = [];
  let at = 0;
  for (let i = 0; at < text.length; i++) {
    const size = Math.min(sizes[i % sizes.length], text.length - at);
    out.push({ id, name, argsLen: 0, argsDelta: text.slice(at, at + size) });
    at += size;
  }
  return out;
};

// This reference implementation is kept in the test as a byte-for-byte behavior oracle.
// It deliberately has its own known-value table so the comparison does not share the new cache or state.
const LEGACY_SKIP_KEYS = new Set(['tools', 'tool_choice', 'model', 'modelId', 'response_format', 'encrypted_content', 'signature', 'id', 'call_id', 'tool_call_id', 'tool_use_id', 'prompt_cache_key', 'cacheKey', SESSION_MARK]);
const LEGACY_ROOT_MARKS = new Set([...ENGINE_PAYLOAD_MARKS, 'runId']);
const LEGACY_BLOB_RE = /^(?:data:[\w/+.-]{1,80};base64,)?[A-Za-z0-9+/=_-]+$/;
const legacyIsBlob = (s: string) => s.length > 2000 && LEGACY_BLOB_RE.test(s);
const LEGACY_SEALED_TYPES = new Set(['thinking', 'redacted_thinking', 'reasoning']);
const LEGACY_ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LEGACY_TOKEN_CH = LEGACY_ALNUM + '_-';
const LEGACY_SECRET_CH = '[A-Za-z0-9_\\-./+=~!@#%^&*]';
const LEGACY_QUOTE = `(?:\\\\?["'])?`;
const LEGACY_SECRET_NAMES = 'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential';
const LEGACY_SECRET_FIELD = /(?:password|passwd|pwd|passphrase|secret|token|credential|api[_-]?key|access[_-]?key|private[_-]?key|(?:^|[_.-])key)s?$/i;
const LEGACY_NOT_SECRET_FIELD = /(?:page|cursor|csrf|xsrf|continuation|element)[_.-]?tokens?$/i;
const legacyHasLetter = (v: string) => /[A-Za-z]/.test(v);
const legacyHasDigit = (v: string) => /\d/.test(v);
const legacyNotAVariable = (v: string) => !/^[$%{<[*]/.test(v) && v.replace(/[*xX.]/g, '') !== '';
const legacySecretValue = (v: string) => legacyNotAVariable(v) && !/^(?:process\.env|os\.)/.test(v) && legacyHasLetter(v) && legacyHasDigit(v);
const legacySecretName = (name: string): boolean => LEGACY_SECRET_FIELD.test(name) && !LEGACY_NOT_SECRET_FIELD.test(name);
const legacyNotASlug = (v: string) => /[A-Z]/.test(v) || !/[^-_0-9a-f]/.test(v.slice(3)) || v.split(/[-_]/).some((w) => w.length >= 16);
const legacyLuhn = (v: string) => {
  const d = v.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return d.length >= 13 && sum % 10 === 0;
};
const legacyChineseId = (v: string) => {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = w.reduce((s, x, i) => s + x * +v[i], 0);
  return '10X98765432'[sum % 11] === v[17].toUpperCase();
};
const LEGACY_FILE_EXT = /\.(?:png|jpe?g|gif|svg|webp|ico|json|js|mjs|cjs|ts|tsx|jsx|css|md|txt|lock|ya?ml|toml|html?|py|go|rs)$/i;
const LEGACY_NOT_TLD = /\.(?:service|socket|target|mount|automount|timer|slice|scope|device|swap|path|fixture|local|localhost|internal|invalid|test|example)$/i;
interface LegacyRule { kind: string; re: RegExp; bound?: string; ok?: (v: string, s: string, at: number) => boolean; personal?: boolean }
const legacyRule = (src: string, flags = 'g') => new RegExp(src, flags);
const LEGACY_RULES: LegacyRule[] = [
  { kind: 'PRIVATE_KEY', re: legacyRule('-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]+?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----') },
  { kind: 'API_KEY', re: legacyRule('sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}'), bound: LEGACY_TOKEN_CH, ok: legacyNotASlug },
  { kind: 'API_KEY', re: legacyRule('[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}'), bound: LEGACY_TOKEN_CH, ok: legacySecretValue },
  { kind: 'API_KEY', re: legacyRule('(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})'), bound: LEGACY_TOKEN_CH },
  { kind: 'API_KEY', re: legacyRule('AIza[0-9A-Za-z_-]{35}'), bound: LEGACY_TOKEN_CH },
  { kind: 'API_KEY', re: legacyRule('xox[abposr]-[0-9A-Za-z-]{10,}'), bound: LEGACY_TOKEN_CH },
  { kind: 'API_KEY', re: legacyRule('(?:sk|rk)_live_[0-9A-Za-z]{20,}'), bound: LEGACY_TOKEN_CH },
  { kind: 'API_KEY', re: legacyRule('(?:AKIA|ASIA)[0-9A-Z]{16}'), bound: LEGACY_ALNUM },
  { kind: 'API_KEY', re: legacyRule('(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43})'), bound: LEGACY_TOKEN_CH },
  { kind: 'TOKEN', re: legacyRule('eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}'), bound: LEGACY_TOKEN_CH },
  { kind: 'TOKEN', re: legacyRule('\\b[Bb]earer[ \\t]+([A-Za-z0-9._~+/-]{16,}=*)'), ok: legacySecretValue },
  { kind: 'PASSWORD', re: legacyRule(`[A-Za-z][A-Za-z0-9+.-]{0,30}://[^\\s:@/?#"'<>]{0,256}:([^\\s@/?#"'<>]{3,256})@`), ok: legacyNotAVariable },
  { kind: 'SECRET', re: legacyRule(`[A-Za-z0-9_.-]{0,40}(?:${LEGACY_SECRET_NAMES})[A-Za-z0-9_.-]{0,40}${LEGACY_QUOTE}[ \\t]*[:=][ \\t]*${LEGACY_QUOTE}(${LEGACY_SECRET_CH}{8,512})`, 'gi'),
    ok: (v, s, at) => legacySecretValue(v) && legacySecretName(/([A-Za-z0-9_.-]+)["'`]?[ \\t]*[:=][ \\t]*["'`]?$/.exec(s.slice(Math.max(0, at - 90), at))?.[1] || '') },
  { kind: 'PASSWORD', re: legacyRule(`(?:密码|密碼|口令)[ \\t]*(?:[:：=]|[为為是][ \\t]*[:：]?)[ \\t]*["'“「]?(${LEGACY_SECRET_CH}{4,63})`), ok: legacyNotAVariable },
  { kind: 'SECRET', re: legacyRule(`(?:密钥|密鑰|令牌|金鑰)[ \\t]*(?:[:：=]|[为為是][ \\t]*[:：]?)[ \\t]*["'“「]?(${LEGACY_SECRET_CH}{6,})`), ok: (v) => legacyNotAVariable(v) && (legacyHasLetter(v) || v.length >= 6) },
  { kind: 'EMAIL', re: legacyRule('[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63}){0,8}\\.[A-Za-z]{2,24}'), bound: LEGACY_ALNUM + '_%+-', ok: (v) => !/^git@/i.test(v) && !LEGACY_FILE_EXT.test(v) && !LEGACY_NOT_TLD.test(v), personal: true },
  { kind: 'ID_CARD', re: legacyRule('[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]'), bound: LEGACY_ALNUM, ok: legacyChineseId, personal: true },
  { kind: 'PHONE', re: legacyRule('(?:\\+?86[- ]?)?1[3-9]\\d{9}'), bound: LEGACY_ALNUM, ok: (v, s, at) => !/(?:id|order|no\\.?|#|号)[\\s:：=_-]*$/i.test(s.slice(Math.max(0, at - 12), at))
    && !/"[ \\t]*:[ \\t]*$/.test(s.slice(Math.max(0, at - 4), at)) && !/^[ \\t]*(?:bytes?|B|KB|MB|GB|ms)\\b/.test(s.slice(at + v.length, at + v.length + 8))
    && !/\\b(?:bytes?|size)[\\s:=]*$/i.test(s.slice(Math.max(0, at - 8), at)), personal: true },
  { kind: 'BANK_CARD', re: legacyRule('[3-6]\\d{3}(?:[ -]?\\d{4}){2,3}(?:[ -]?\\d{1,3})?'), bound: LEGACY_ALNUM, ok: legacyLuhn, personal: true },
];
const LEGACY_PERSONAL_KINDS = new Set(LEGACY_RULES.filter((r) => r.personal).map((r) => r.kind));
type LegacySpan = { start: number; end: number; kind: string; value: string };
function legacyFindSensitive(text: string, opts: Pick<MaskSettings, 'secrets' | 'personal'>): LegacySpan[] {
  const spans: LegacySpan[] = [];
  for (const r of LEGACY_RULES) {
    if (r.personal ? !opts.personal : !opts.secrets) continue;
    r.re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = r.re.exec(text)); ) {
      const value = m[1] ?? m[0];
      const start = m.index + (m[1] != null ? m[0].lastIndexOf(m[1]) : 0);
      const end = start + value.length;
      if (r.bound && ((start > 0 && r.bound.includes(text[start - 1])) || (end < text.length && r.bound.includes(text[end])))) continue;
      if (r.ok && !r.ok(value, text, start)) continue;
      if (spans.some((x) => start < x.end && end > x.start)) continue;
      spans.push({ start, end, kind: r.kind, value });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}
function legacyLeafSpans(text: string, opts: Pick<MaskSettings, 'secrets' | 'personal'>, field?: string): LegacySpan[] {
  const spans = legacyFindSensitive(text, opts);
  if (field && opts.secrets && !spans.length && text.length >= 8 && text.length <= 512 && legacySecretName(field) && legacySecretValue(text)) {
    spans.push({ start: 0, end: text.length, kind: 'SECRET', value: text });
  }
  return spans;
}
const legacyTryJson = (s: string): any => { try { return JSON.parse(s); } catch { return undefined; } };
const legacyValuesRe = (values: string[], flags = 'g') => new RegExp(values.sort((a, b) => b.length - a.length).map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), flags);
const legacyKnown = new Map<string, { kind: string; ph: string }>();
const legacyPhValue = new Map<string, string>();
const legacyCanonicalKind = (value: string, kind: string): string => legacyKnown.get(value)?.kind ?? kind;
function legacyRemember(value: string, kind: string, ph: string): void {
  legacyPhValue.set(ph, value);
  if (value.length < 8) return;
  const prev = legacyKnown.get(value);
  legacyKnown.delete(value);
  legacyKnown.set(value, prev ?? { kind, ph });
  if (legacyKnown.size > 2000) legacyKnown.delete(legacyKnown.keys().next().value!);
}
const legacyKnownFor = (settings: Pick<MaskSettings, 'secrets' | 'personal'>) =>
  [...legacyKnown.entries()].filter(([, k]) => (LEGACY_PERSONAL_KINDS.has(k.kind) ? settings.personal : settings.secrets));
function resetLegacyMaskState(): void {
  legacyKnown.clear();
  legacyPhValue.clear();
}

/** Reference implementation for the differential comparison. */
function legacyMaskPayload(payload: any, settings: MaskSettings): { payload: any; hits: Array<{ kind: string; ph: string; head: string; len: number }>; map: Map<string, string> } {
  const allowSet = new Set(readAllowList().map((e) => e.hash));
  const allowedMemo = new Map<string, boolean>();
  const allowed = (v: string): boolean => {
    let r = allowedMemo.get(v);
    if (r === undefined) allowedMemo.set(v, (r = allowSet.has(allowHash(v))));
    return r;
  };
  const hits = new Map<string, { kind: string; ph: string; head: string; len: number }>();
  const map = new Map<string, string>();
  const replace = settings.action !== 'warn';
  let replaced = 0;
  /** 整包里每个字符串过一遍 fn。JSON 文本(工具参数 / JSON 结果)按叶子过、改了才重新序列化:占位符对应的总是原值,
   * 不是 JSON 转义后的样子,换回时才对得上。跳过的字段与签过名的块只在 payload 本身的结构上认,不在 JSON 文本里认。 */
  const each = (v: any, fn: (s: string, field?: string) => string, inner = false, field?: string, root = false): any => {
    if (typeof v === 'string') {
      if (v.length < 8 || legacyIsBlob(v)) return v;
      if (/^\s*[{[]/.test(v)) {
        const parsed = legacyTryJson(v);
        if (parsed && typeof parsed === 'object') {
          const before = replaced;
          const leaves = each(parsed, fn, true);
          return replaced > before ? JSON.stringify(leaves) : v;
        }
      }
      return fn(v, inner ? field : undefined);
    }
    if (Array.isArray(v)) return v.map((x) => each(x, fn, inner, field));
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
    if (!inner && LEGACY_SEALED_TYPES.has(v.type) && (v.signature || v.encrypted_content || v.type === 'redacted_thinking')) return v;
    const o: any = {};
    for (const [k, x] of Object.entries(v)) o[k] = !inner && (LEGACY_SKIP_KEYS.has(k) || (root && LEGACY_ROOT_MARKS.has(k))) ? x : each(x, fn, inner, k);
    return o;
  };
  /** 整包入口:根上登记过的引擎标记原样留着(ROOT_MARKS)。 */
  const eachPayload = (v: any, fn: (s: string, field?: string) => string): any => each(v, fn, false, undefined, true);
  // 第一遍:只认,不换 —— 认出的值进 known,第二遍整包里原样出现的地方都换(模型回复里复述的密码没有上下文,规则认不出来)
  eachPayload(payload, (s, field) => {
    for (const sp of legacyLeafSpans(s, settings, field)) {
      if (allowed(sp.value)) continue;
      const kind = legacyCanonicalKind(sp.value, sp.kind);
      legacyRemember(sp.value, kind, placeholderFor(kind, sp.value));
    }
    return s;
  });
  const knownNow = legacyKnownFor(settings).filter(([value]) => !allowed(value));
  const byValue = new Map(knownNow);
  const knownRe = knownNow.length ? legacyValuesRe(knownNow.map(([v]) => v)) : null;
  const out = eachPayload(payload, (s, field) => {
    const spans = legacyLeafSpans(s, settings, field).filter((sp) => !allowed(sp.value)).map((sp) => ({ ...sp, kind: legacyCanonicalKind(sp.value, sp.kind) }));
    if (knownRe) for (const m of s.matchAll(knownRe)) {
      const start = m.index!, end = start + m[0].length;
      if (!spans.some((x) => start < x.end && end > x.start)) spans.push({ start, end, kind: byValue.get(m[0])!.kind, value: m[0] });
    }
    if (!spans.length) return s;
    spans.sort((a, b) => a.start - b.start);
    let res = '', last = 0;
    for (const sp of spans) {
      const ph = placeholderFor(sp.kind, sp.value);
      legacyRemember(sp.value, sp.kind, ph);
      map.set(ph, sp.value);
      if (!hits.has(ph)) hits.set(ph, { kind: sp.kind, ph, head: sp.value.slice(0, 4), len: sp.value.length });
      res += s.slice(last, sp.start) + (replace ? ph : sp.value);
      last = sp.end;
    }
    if (replace) replaced++;
    return res + s.slice(last);
  });
  const long = [...map.values()].filter((v) => v.length >= 8);
  if (replace && long.length) {
    const re = legacyValuesRe(long, '');
    eachPayload(out, (s) => { if (re.test(s)) throw new Error('a masked value is still in the request'); return s; });
  }
  return { payload: out, hits: [...hits.values()], map };
}

let home: string;
const prev = process.env.TANGU_HOME;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'mask-')); process.env.TANGU_HOME = home; });
afterAll(() => { rmSync(home, { recursive: true, force: true }); if (prev === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prev; });

describe('findSensitive', () => {
  it('finds keys and passwords in a .env, not emails unless personal is on', () => {
    expect(findSensitive(ENV).map((s) => [s.kind, s.value])).toEqual([['PASSWORD', PW], ['API_KEY', KEY]]);
    expect(findSensitive(ENV, { secrets: true, personal: true }).map((s) => s.kind)).toEqual(['PASSWORD', 'API_KEY', 'EMAIL']);
  });
  it('leaves look-alikes alone', () => {
    for (const t of ['sk-learn-model-runner-v2-abc', 'OPENAI_API_KEY=$OPENAI_API_KEY', 'password = process.env.DB_PASSWORD', 'token: <your token here>', 'icon@2x.png', 'order id 13800138000'])
      expect(findSensitive(t, { secrets: true, personal: true })).toEqual([]);
  });
  it('checks checksums for cards and ID numbers', () => {
    const p = { secrets: false, personal: true };
    expect(findSensitive('card 4111 1111 1111 1111', p).map((s) => s.kind)).toEqual(['BANK_CARD']);
    expect(findSensitive('card 4111 1111 1111 1112', p)).toEqual([]);
    expect(findSensitive('身份证 11010519491231002X', p).map((s) => s.kind)).toEqual(['ID_CARD']);
  });
});

describe('maskPayload / restore', () => {
  it('会话键标记不扫(UUID 的数字段能凑成卡号,扫了就把普通请求整个拦下)', () => {
    const sid = '41111111-1111-4115-a111-111111111111';
    const r = maskPayload({ model: 'gpt', messages: [{ role: 'user', content: 'Hello' }], __tangu_session: sid }, { ...ON, personal: true, action: 'block' });
    expect(r.hits).toEqual([]);
    expect(r.payload.__tangu_session).toBe(sid);
  });

  it('masks every string in the payload, keeps the input untouched and placeholders stable', () => {
    const msgs = [{ role: 'tool', tool_call_id: 'call_1', content: ENV }, { role: 'assistant', content: 'ok', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${KEY}" https://api.openai.com` }) } }] }];
    const payload = { model: 'gpt', messages: msgs, __tangu_direct: true };
    const a = maskPayload(payload, ON);
    const b = maskPayload(payload, ON);
    expect(JSON.stringify(a.payload)).not.toContain(KEY);
    expect(JSON.stringify(a.payload)).not.toContain(PW);
    expect(JSON.stringify(a.payload)).toContain(placeholderFor('API_KEY', KEY));
    expect(a.payload).toEqual(b.payload); // 同值同占位符:缓存不断
    expect(a.payload.__tangu_direct).toBe(true);
    expect(msgs[0].content).toBe(ENV); // 不改入参
    expect(a.hits.map((h) => [h.kind, h.head, h.len])).toEqual([['PASSWORD', 'Xk9v', 12], ['API_KEY', 'sk-p', KEY.length]]);
    // 工具参数仍是合法 JSON
    expect(() => JSON.parse(a.payload.messages[1].tool_calls[0].function.arguments)).not.toThrow();
  });
  it('masks a value seen before wherever it shows up again, even without context', () => {
    maskPayload({ messages: [{ content: ENV }] }, ON);
    const r = maskPayload({ messages: [{ content: `the db password is ${PW} btw` }] }, ON);
    expect(r.payload.messages[0].content).toBe(`the db password is ${placeholderFor('PASSWORD', PW)} btw`);
  });
  it('masks a JSON tool argument even when the same value was already hit in an earlier message', () => {
    const args = JSON.stringify({ command: `curl -H "Authorization: Bearer ${KEY}" https://x.test`, note: 'tools' });
    const r = maskPayload({ messages: [{ content: ENV }, { tool_calls: [{ function: { arguments: args } }] }, { content: JSON.stringify({ id: KEY, tools: [KEY] }) }] }, ON);
    expect(JSON.parse(r.payload.messages[1].tool_calls[0].function.arguments).command).toContain(placeholderFor('API_KEY', KEY));
    expect(r.payload.messages[2].content).not.toContain(KEY); // 跳过的字段名只在 payload 结构上认,工具结果 JSON 里的 id / tools 照样遮
  });
  it('leaves vendor-signed thinking blocks as written', () => {
    const block = { type: 'thinking', thinking: `key ${KEY}`, signature: 'sig' };
    expect(maskPayload({ messages: [{ content: [block] }] }, ON).payload.messages[0].content[0]).toBe(block);
  });
  it('warn finds but does not replace', () => {
    const r = maskPayload({ messages: [{ content: ENV }] }, { ...ON, action: 'warn' });
    expect(r.payload.messages[0].content).toBe(ENV);
    expect(r.hits.length).toBe(2);
  });
  it('restores placeholders the way models rewrite them, and JSON args with awkward values', () => {
    const r = maskPayload({ m: `k=${KEY}` }, ON);
    const ph = placeholderFor('API_KEY', KEY);
    expect(restoreText(`use ${ph} and {{ ${ph.slice(2, -2).toLowerCase().replace(/^api_key/, 'API_KEY')} }}`, r.map)).toBe(`use ${KEY} and ${KEY}`);
    const map = new Map([['{{PASSWORD_aaaaaaaa}}', 'a"b\\c\nd']]);
    expect(JSON.parse(restoreArgs(JSON.stringify({ cmd: 'echo {{PASSWORD_aaaaaaaa}}' }), map)).cmd).toBe('echo a"b\\c\nd');
  });
  it('holds a placeholder split across stream deltas', () => {
    const map = new Map([['{{API_KEY_abcdefgh}}', KEY]]);
    const s = createStreamRestorer(map);
    const out = ['export K={', '{API_KE', 'Y_abcd', 'efgh}} done {not one'].map((d) => s.push(d)).join('') + s.flush();
    expect(out).toBe(`export K=${KEY} done {not one`);
  });
});

describe('streaming tool argument restoration', () => {
  const project = (value: ToolDeltaFixture) => ({ id: value.id, name: value.name, args: value.args, argsLen: value.argsLen, argsDelta: value.argsDelta });
  const compare = (frames: ToolDeltaFixture[], map: Map<string, string>) => {
    const expected = legacyToolCallDeltas(frames, map);
    const restore = createToolCallDeltaRestorer(map);
    const actual = frames.map((frame) => ({ ...frame, ...restore(frame) }));
    expect(actual.map(project)).toEqual(expected.map(project));
  };

  it('keeps every callback field byte-for-byte equal to the old implementation', () => {
    const escaped = 'Value"' + 'with\\slash\nand newline9';
    const ph = placeholderFor('API_KEY', KEY);
    const escapedPh = placeholderFor('SECRET', escaped);
    const map = new Map([[ph, KEY], [escapedPh, escaped]]);
    const argsText = JSON.stringify({ command: `echo ${ph}`, note: escapedPh });
    const first = JSON.stringify({ command: `echo ${ph}` });
    const second = JSON.stringify({ command: `printf ${escapedPh}` });
    const cumulativeParts = splitToolText(argsText, [2, 9, 1, 17]);
    let cumulativeAt = 0;
    const cumulative = cumulativeParts.map((part) => {
      cumulativeAt += part.argsDelta!.length;
      return { ...part, args: argsText.slice(0, cumulativeAt) };
    });
    const prefix = '{"command":"';
    const splitAt = prefix.length + Math.floor(ph.length / 2);
    const crossFrame = [
      { id: 'cross', name: 'Notes', argsLen: 0, argsDelta: argsText.slice(0, splitAt) },
      { id: 'cross', name: 'Notes', argsLen: 0, argsDelta: argsText.slice(splitAt) },
    ];
    const a = splitToolText(JSON.stringify({ a: ph }), [1, 4], 'notes', 'Notes');
    const b = splitToolText(JSON.stringify({ b: escapedPh }), [3, 2, 8], 'work', 'Work');
    const interleaved: ToolDeltaFixture[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i]) interleaved.push(a[i]);
      if (b[i]) interleaved.push(b[i]);
    }
    let seed = 7;
    const randomSizes = Array.from({ length: 32 }, () => {
      seed = (seed * 31 + 17) % 97;
      return seed % 19 + 1;
    });
    const cases: ToolDeltaFixture[][] = [
      splitToolText(argsText, [1]),
      splitToolText(argsText, randomSizes),
      crossFrame,
      cumulative,
      splitToolText(argsText, [5, 7, 11]),
      [
        { id: 'rewrite', name: 'Notes', argsLen: 0, args: first, argsDelta: first },
        { id: 'rewrite', name: 'Notes', argsLen: 0, args: second, argsDelta: second },
      ],
      [
        { id: 'rewrite-suffix', name: 'Notes', argsLen: 0, args: 'ab', argsDelta: 'ab' },
        { id: 'rewrite-suffix', name: 'Notes', argsLen: 0, args: 'XYcd', argsDelta: 'cd' },
      ],
      interleaved,
    ];
    for (const frames of cases) compare(frames, map);
    compare(splitToolText('{"command":"plain text"}', [1, 5, 2]), new Map());
  });

  it('only passes newly completed raw argument characters to restoration', () => {
    const ph = placeholderFor('API_KEY', KEY);
    const map = new Map([[ph, KEY]]);
    const size = 60 * 1024;
    const argsText = 'x'.repeat(size - ph.length) + ph;
    let restoredChars = 0;
    const restore = createToolCallDeltaRestorer(map, (part) => {
      restoredChars += part.length;
      return restoreText(part, map, (value) => JSON.stringify(value).slice(1, -1));
    });
    let at = 0;
    let last: ReturnType<typeof restore> | undefined;
    for (let i = 0; i < 10_000; i++) {
      const remaining = argsText.length - at;
      const sizeForFrame = i === 9_999 ? remaining : Math.ceil(remaining / (10_000 - i));
      const next = at + sizeForFrame;
      last = restore({ id: 'long', args: argsText.slice(0, next), argsDelta: argsText.slice(at, next) });
      at = next;
    }
    expect(at).toBe(argsText.length);
    expect(last?.argsLen).toBe(last?.args.length);
    expect(last?.args).toBe(argsText.replace(ph, KEY));
    expect(restoredChars).toBeLessThanOrEqual(argsText.length * 2);
  });

  it('routes cumulative and rewritten frames through the real masking wrapper', async () => {
    const ph = placeholderFor('API_KEY', KEY);
    const first = JSON.stringify({ command: `echo ${ph}` });
    const second = JSON.stringify({ command: `printf ${ph}` });
    const frames: ToolDeltaFixture[] = [
      { id: 'cumulative', name: 'Notes', argsLen: 0, args: first.slice(0, 9), argsDelta: first.slice(0, 9) },
      { id: 'cumulative', name: 'Notes', argsLen: 0, args: first, argsDelta: first.slice(9) },
      { id: 'cumulative', name: 'Notes', argsLen: 0, args: second, argsDelta: second },
    ];
    const seen: ToolDeltaFixture[] = [];
    const llm = {
      streamProviderCompletion: async (opts: StreamOpts) => {
        for (const frame of frames) opts.onToolCallDelta?.(frame as any);
        return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 0, completion_tokens: 0 } };
      },
    } as unknown as LlmBrain;
    await withOutboundMasking(llm, () => ON).streamProviderCompletion({
      apiKey: '', baseUrl: '', payload: { messages: [{ role: 'user', content: ENV }] },
      onToolCallDelta: (frame) => seen.push(frame),
    });
    const expected = legacyToolCallDeltas(frames, new Map([[ph, KEY]]));
    expect(seen.map(project)).toEqual(expected.map(project));
  });

  it('leaves tool callback frames untouched when the mapping table is empty', async () => {
    const frames: ToolDeltaFixture[] = [
      { id: 'plain', name: 'Notes', argsLen: 2, argsDelta: '{"' },
      { id: 'plain', name: 'Notes', argsLen: 8, args: '{"x":1}', argsDelta: 'x":1}' },
    ];
    const seen: ToolDeltaFixture[] = [];
    const llm = {
      streamProviderCompletion: async (opts: StreamOpts) => {
        for (const frame of frames) opts.onToolCallDelta?.(frame as any);
        return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 0, completion_tokens: 0 } };
      },
    } as unknown as LlmBrain;
    await withOutboundMasking(llm, () => ON).streamProviderCompletion({
      apiKey: '', baseUrl: '', payload: { messages: [{ role: 'user', content: 'plain text' }] },
      onToolCallDelta: (frame) => seen.push(frame),
    });
    expect(seen).toEqual(frames);
  });
});

describe('mask scan cache', () => {
  const CACHE_ON: MaskSettings = { ...ON, personal: true };
  const CACHE_KEY = 'sk-' + 'proj-CacheFixtureA1B2C3D4E5F6G7H8';
  const CACHE_PASSWORD = 'CachePw9FixtureX';
  const CACHE_EMAIL = 'cache-fixture-user@example.net';
  const CACHE_JSON_VALUE = 'JsonField9Cache';
  const CACHE_ALLOW = 'sk-' + 'or-CacheAllowA1B2C3D4E5F6G7H8';
  const CACHE_PHONE = '13812345678';
  const CACHE_CARD = '4111 1111 1111 1111';
  const CACHE_ID = '11010519491231002X';
  const CACHE_LATE = 'LaterPw9CacheFixture';
  const CACHE_EMAIL_2 = 'cache-fixture-second@example.net';
  const CACHE_JSON_2 = 'SecondJson9Cache';
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const serialized = (r: { payload: any; hits: unknown[]; map: Map<string, string> }): string => JSON.stringify({ payload: r.payload, hits: r.hits, map: [...r.map.entries()] });

  it('keeps the uncached output byte-for-byte equal over twenty appended steps and scans only new strings', () => {
    resetMaskScanCacheForTests();
    resetLegacyMaskState();
    const allow = allowValue(CACHE_ALLOW, 'API_KEY');
    try {
      const signed = { type: 'thinking', thinking: `signed ${CACHE_KEY}`, signature: 'sig' };
      const steps: Array<{ messages: any[]; tools?: any[] }> = [
        { messages: [{ role: 'user', content: `api ${CACHE_KEY}` }] },
        { messages: [{ role: 'user', content: `DB_PASSWORD=${CACHE_PASSWORD}` }] },
        { messages: [{ role: 'user', content: `contact ${CACHE_EMAIL}` }] },
        { messages: [{ role: 'user', content: `bare ${CACHE_JSON_VALUE}` }] },
        { messages: [{ role: 'user', content: JSON.stringify({ password: CACHE_JSON_VALUE }) }] },
        { messages: [{ role: 'user', content: [signed] }] },
        { messages: [{ role: 'user', content: `allowed ${CACHE_ALLOW}` }] },
        { messages: [{ role: 'user', content: `phone ${CACHE_PHONE}` }] },
        { messages: [{ role: 'user', content: `card ${CACHE_CARD}` }] },
        { messages: [{ role: 'user', content: `id ${CACHE_ID}` }] },
        { messages: [{ role: 'user', content: `the password is ${CACHE_LATE}` }] },
        { messages: [{ role: 'user', content: `DB_PASSWORD=${CACHE_LATE}` }] },
        {
          messages: [
            { role: 'system', content: `system ${CACHE_KEY}` },
            { role: 'assistant', content: `reply ${CACHE_KEY}` },
            { role: 'user', tool_calls: [{ id: 'call-cache', type: 'f', function: { name: 'x', arguments: JSON.stringify({ command: `cmd ${CACHE_KEY}` }) } }] },
          ],
          tools: [{ type: 'function', function: { name: 'cached-tool', description: `tool definition ${CACHE_KEY}` } }],
        },
        { messages: [{ role: 'user', content: `system ${CACHE_KEY}` }] },
        { messages: [{ role: 'user', content: 'cache-fixture-plain-new-value' }] },
        { messages: [{ role: 'user', content: `second contact ${CACHE_EMAIL_2}` }] },
        { messages: [{ role: 'user', content: JSON.stringify({ secret: CACHE_JSON_2 }) }] },
        { messages: [{ role: 'user', content: [{ type: 'thinking', thinking: `another signed ${CACHE_KEY}`, signature: 'sig-2' }] }] },
        { messages: [{ role: 'user', content: 'cache-fixture-final-new-value' }] },
        { messages: [{ role: 'user', content: JSON.stringify({ password: CACHE_JSON_VALUE }) }] },
      ];
      const expectedNewScans = [1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 4, 0, 1, 1, 1, 0, 1, 0];
      let messages: any[] = [];
      let tools: any[] = [];
      for (const [i, step] of steps.entries()) {
        messages = [...messages, ...step.messages];
        if (step.tools) tools = step.tools;
        const payload = { model: 'gpt', messages, ...(tools.length ? { tools } : {}) };
        const before = maskScanCacheStats().fullRuleScans;
        const modern = maskPayload(clone(payload), CACHE_ON);
        const after = maskScanCacheStats().fullRuleScans;
        const legacy = legacyMaskPayload(clone(payload), CACHE_ON);
        expect(serialized(modern), `step ${i + 1} payload and mapping`).toBe(serialized(legacy));
        expect(after - before, `step ${i + 1} full rule scans`).toBe(expectedNewScans[i]);
      }
    } finally {
      removeAllow(allow.hash);
    }
  });

  it('invalidates cached spans when settings or the allow list changes', () => {
    resetMaskScanCacheForTests();
    resetLegacyMaskState();
    const emailPayload = { messages: [{ role: 'user', content: `settings ${CACHE_EMAIL_2}` }] };
    const compare = (payload: any, settings: MaskSettings) => {
      const before = maskScanCacheStats().fullRuleScans;
      const modern = maskPayload(clone(payload), settings);
      const scans = maskScanCacheStats().fullRuleScans - before;
      const legacy = legacyMaskPayload(clone(payload), settings);
      expect(serialized(modern)).toBe(serialized(legacy));
      return scans;
    };
    expect(compare(emailPayload, { ...CACHE_ON, personal: false })).toBe(1);
    expect(compare(emailPayload, CACHE_ON)).toBe(1);
    expect(compare(emailPayload, { ...CACHE_ON, personal: false })).toBe(1);

    const secret = 'sk-' + 'proj-CacheAllowChangeA1B2C3D4E5F6G7H8';
    const secretPayload = { messages: [{ role: 'user', content: `allow-change ${secret}` }] };
    expect(compare(secretPayload, CACHE_ON)).toBe(1);
    const allow = allowValue(secret, 'API_KEY');
    try {
      expect(compare(secretPayload, CACHE_ON)).toBe(1);
    } finally {
      removeAllow(allow.hash);
    }
  });

  it('evicts old entries at the cache limit without changing the result', () => {
    resetMaskScanCacheForTests();
    resetLegacyMaskState();
    const repeated = Array.from({ length: 200 }, () => CACHE_KEY).join(' ');
    const first = { messages: [{ role: 'user', content: `eviction-cache-first ${repeated}` }] };
    maskPayload(first, CACHE_ON);
    for (let i = 0; i < 300; i++) {
      maskPayload({ messages: [{ role: 'user', content: `eviction-cache-${i} ${repeated}` }] }, CACHE_ON);
    }
    const stats = maskScanCacheStats();
    expect(stats.entries).toBeLessThan(300);
    expect(stats.bytes).toBeLessThanOrEqual(MASK_SCAN_CACHE_MAX_BYTES);
    const before = stats.fullRuleScans;
    const modern = maskPayload(clone(first), CACHE_ON);
    expect(maskScanCacheStats().fullRuleScans - before).toBe(1);
    const legacy = legacyMaskPayload(clone(first), CACHE_ON);
    expect(serialized(modern)).toBe(serialized(legacy));
  });
});

describe('review fixes', () => {
  it('stays fast on long unbroken input', () => {
    const t0 = Date.now();
    findSensitive('a'.repeat(200_000) + ' ' + 'x@'.repeat(50_000), { secrets: true, personal: true });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it('masks a JSON leaf by its field name, and a short data: string', () => {
    const p = { messages: [{ role: 'tool', content: JSON.stringify({ user: 'app', password: 'AbCd123456', next_page_token: 'Zz9yXx8wVv7u' }) }, { role: 'user', content: `data:text/plain,${KEY}` }] };
    const out = JSON.stringify(maskPayload(p, ON).payload);
    expect(out).not.toContain('AbCd123456');
    expect(out).toContain('Zz9yXx8wVv7u');
    expect(out).not.toContain(KEY);
  });
  it('keeps one placeholder per value and drops remembered personal values when personal is off', () => {
    const v = 'Qw3rTy7UiOp9';
    const a = maskPayload({ m: `postgres://u:${v}@h/db` }, ON);
    const b = maskPayload({ m: `client_secret=${v}` }, ON);
    expect(a.map.size && [...a.map.keys()]).toEqual([...b.map.keys()]);
    const mail = 'someone.real@forsion-demo.net';
    maskPayload({ m: `contact ${mail}` }, { ...ON, personal: true });
    expect(JSON.stringify(maskPayload({ m: `again ${mail}` }, ON).payload)).toContain(mail);
    expect(maskSpans(`again ${mail}`, ON)).toEqual([]);
  });
  it('flags spans in warn mode', () => {
    expect(maskSpans(ENV, { ...ON, action: 'warn' }).every((m) => m.warn)).toBe(true);
    expect(maskSpans(ENV, ON).some((m) => m.warn)).toBe(false);
  });
  it('restores \\u007b-escaped placeholders in args', () => {
    const { map } = maskPayload({ m: KEY }, ON);
    const ph = [...map.keys()][0];
    const esc = JSON.stringify({ k: ph }).replace(/\{/g, '\\u007b').replace('\\u007b"k"', '{"k"');
    expect(JSON.parse(restoreArgs(esc, map)).k).toBe(KEY);
  });
});

describe('误报语料(magpie 第三轮 18)', () => {
  const ALL = { secrets: true, personal: true };
  it.each(['tokenizer=cl100k_base', 'next_page_token=AbC123xyz789', 'csrf_token=Ab12Cd34Ef56', 'Started getty@tty1.service.', 'use x@pytest.fixture here', '{"size": 15728640000}', 'wrote 13800138000 bytes',
    '{"next_page_token": "CAEQAAx9"}', '{"element_token": "el_4f9a2b7c"}', 'Started systemd-fsck@dev-disk.service.', 'ssh user@host.local', 'bytes 13900000000'])('原样:%s', (t) => {
    expect(findSensitive(t, ALL)).toEqual([]);
  });
  it.each(['DB_PASSWORD=Xk9vQ2mLp7Rt', 'SECRET_KEY=Qw3rTy7UiOp9', 'JWT_SECRET=a1b2c3d4e5f6', 'refresh_token: Zq81Lm0Pp7Yt', '电话: 13800138000', 'mail ops-oncall@forsion-demo.net', '{"element_api_key": "Zq81Lm0Pp7Yt"}', 'PAGERDUTY_TOKEN=Qw3rTy7UiOp9'])('遮掉:%s', (t) => {
    expect(findSensitive(t, ALL).length).toBe(1);
  });
});

describe('出口', () => {
  it('直连本机的模型(Ollama)不出这台电脑:原样发', async () => {
    let sent: any;
    const llm = { streamProviderCompletion: async (o: StreamOpts) => { sent = o.payload; return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }; } } as unknown as LlmBrain;
    await withOutboundMasking(llm, () => ON).streamProviderCompletion({ apiKey: '', baseUrl: 'http://localhost:11434/v1', payload: { __tangu_direct: true, messages: [{ role: 'user', content: ENV }] } } as StreamOpts);
    expect(JSON.stringify(sent)).toContain(KEY);
    await withOutboundMasking(llm, () => ON).streamProviderCompletion({ apiKey: '', baseUrl: 'http://localhost:3001/api', payload: { messages: [{ role: 'user', content: ENV }] } } as StreamOpts);
    expect(JSON.stringify(sent)).not.toContain(KEY); // 本机跑的 Forsion 云端会再转给上游:照遮
  });
  it('行内补全(FIM):前后文先遮,补出来的换回', async () => {
    let got: any;
    const llm = {
      streamProviderCompletion: async () => ({}) as any,
      fimCompletion: async (o: any) => { got = o; const ph = /\{\{API_KEY_[a-z2-7]{8}\}\}/.exec(o.prefix)![0]; o.onToken?.(`use ${ph.slice(0, 5)}`); o.onToken?.(`${ph.slice(5)} ok`); return { content: `use ${ph} ok`, reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }; },
    } as unknown as LlmBrain;
    const toks: string[] = [];
    const r = await withOutboundMasking(llm, () => ON).fimCompletion!({ modelId: 'm', prefix: `const k = "${KEY}";\n`, suffix: '', onToken: (d) => toks.push(d) });
    expect(got.prefix).not.toContain(KEY);
    expect(r.content).toBe(`use ${KEY} ok`);
    expect(toks.join('')).toBe(`use ${KEY} ok`);
  });
});

describe('withOutboundMasking', () => {
  const fake = (capture: (o: StreamOpts) => void, reply: string, args: string): LlmBrain => ({
    resolveModelAndKey: async () => ({}) as any,
    buildProviderPayload: async () => ({}),
    streamProviderCompletion: async (o) => {
      capture(o);
      for (const ch of reply.match(/.{1,5}/gs) || []) o.onToken?.(ch);
      return { content: reply, reasoning: '', toolCalls: [{ id: 't', type: 'function', function: { name: 'bash', arguments: args } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    },
  });
  it('10 keeps split placeholders masked for speech while restoring the display', async () => {
    const ph = placeholderFor('API_KEY', KEY);
    const llm = withOutboundMasking(fake(() => {}, 'Value ' + ph + '.', '{}'), () => ON);
    let spoken = '', display = '';
    const result = await llm.streamProviderCompletion({ apiKey: '', baseUrl: '', payload: { messages: [{ content: ENV }] },
      onToken: (delta, speech) => { display += delta; spoken += speech ?? delta; } });
    expect(result.restoredText).toBe(true);
    expect(display).toContain(KEY);
    expect(spoken).not.toContain(KEY);
    expect(spoken).toContain(ph);
  });
  it('sends placeholders out and hands real values back to the loop', async () => {
    let sent: any;
    const ph = placeholderFor('API_KEY', KEY);
    const llm = withOutboundMasking(fake((o) => { sent = o.payload; }, `Set it to ${ph}.`, JSON.stringify({ command: `echo ${ph}` })), () => ON);
    let streamed = '';
    const hits: any[] = [];
    const res = await llm.streamProviderCompletion({ apiKey: '', baseUrl: '', payload: { messages: [{ content: ENV }] }, onToken: (d) => { streamed += d; }, onMasked: (h) => hits.push(...h), maskScope: 's1' });
    expect(JSON.stringify(sent)).not.toContain(KEY);
    expect(streamed).toBe(`Set it to ${KEY}.`);
    expect(res.content).toBe(`Set it to ${KEY}.`);
    expect(JSON.parse(res.toolCalls[0].function.arguments).command).toBe(`echo ${KEY}`);
    expect(hits.length).toBe(2);
    const log = readMaskLog();
    expect(log.at(-1)?.sid).toBe('s1');
    expect(readFileSync(join(home, 'masking', 'log.jsonl'), 'utf8')).not.toContain(KEY);
  });
  it('streams tool args that arrive as deltas only (hosted frames carry no cumulative args)', async () => {
    const ph = placeholderFor('API_KEY', KEY);
    const argsText = JSON.stringify({ command: `echo ${ph}` });
    const llm = withOutboundMasking({
      resolveModelAndKey: async () => ({}) as any,
      buildProviderPayload: async () => ({}),
      streamProviderCompletion: async (o) => {
        // 托管 SSE 的 tool 帧:只有 argsDelta,没有 args(server toolFrameOf)
        for (const d of argsText.match(/.{1,7}/gs) || []) o.onToolCallDelta?.({ id: 't', name: 'bash', argsLen: 0, argsDelta: d } as any);
        return { content: '', reasoning: '', toolCalls: [{ id: 't', type: 'function', function: { name: 'bash', arguments: argsText } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
      },
    }, () => ON);
    let preview = '';
    const res = await llm.streamProviderCompletion({ apiKey: '', baseUrl: '', payload: { messages: [{ content: ENV }] }, onToolCallDelta: (i) => { preview += i.argsDelta; } });
    expect(preview).toBe(JSON.stringify({ command: `echo ${KEY}` }));
    expect(JSON.parse(res.toolCalls[0].function.arguments).command).toBe(`echo ${KEY}`);
  });
  it('blocks the turn instead of sending it as written when masking cannot run', async () => {
    let called = false;
    const llm = withOutboundMasking(fake(() => { called = true; }, '', '{}'), () => { return { ...ON, get secrets() { throw new Error('boom'); } } as any; });
    await expect(llm.streamProviderCompletion({ apiKey: '', baseUrl: '', payload: { m: ENV } })).rejects.toThrow();
    const bad = withOutboundMasking(fake(() => { called = true; }, '', '{}'), () => ON);
    const circular: any = { m: ENV }; circular.self = circular;
    const err = await bad.streamProviderCompletion({ apiKey: '', baseUrl: '', payload: circular }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.message).toContain(MASKING_FAILED);
    expect(called).toBe(false);
  });
  it('never-mask list sends a value as written', async () => {
    const r = maskPayload({ m: ENV }, ON);
    expect(r.hits.some((h) => h.kind === 'API_KEY')).toBe(true);
    const spans = maskSpans(ENV);
    expect(spans.map((x) => ENV.slice(x.s, x.e))).toEqual([PW, KEY]);
    allowValue(KEY, 'API_KEY');
    expect(maskSpans(ENV).map((x) => ENV.slice(x.s, x.e))).toEqual([PW]);
    expect(maskPayload({ m: ENV }, ON).payload.m).toContain(KEY);
    expect(readFileSync(join(home, 'masking', 'allow.json'), 'utf8')).not.toContain(KEY);
  });
});

describe('每个出站入口都包住了', () => {
  // LlmBrain 新加一个会把内容发出去的方法时这里先红:要么在 withOutboundMasking 里包上，要么写明它不带内容
  const WRAPPED = ['streamProviderCompletion', 'fimCompletion'];
  const NO_CONTENT = ['resolveModelAndKey', 'buildProviderPayload' /* 惰性描述符，零网络;stream 时才发 */, 'refreshModelKey'];
  it('LlmBrain 的方法都归了类，包住的那几个确实换了实现', () => {
    const src = readFileSync(new URL('../seams/cloudBrain.ts', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('export interface LlmBrain'), src.indexOf('\n}', src.indexOf('export interface LlmBrain')));
    const methods = [...body.matchAll(/^\s{2}(\w+)\??\(/gm)].map((m) => m[1]);
    expect(methods.sort()).toEqual([...WRAPPED, ...NO_CONTENT].sort());
    const raw = Object.fromEntries(methods.map((k) => [k, async () => ({})])) as unknown as LlmBrain;
    const wrapped = withOutboundMasking(raw, () => DEFAULT_MASK_SETTINGS);
    for (const k of WRAPPED) expect((wrapped as any)[k]).not.toBe((raw as any)[k]);
  });
});
