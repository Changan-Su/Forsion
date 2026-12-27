#!/usr/bin/env node
/**
 * Codex 订阅端点「过载 502 是否跟着 session_id 走」探针。
 *
 * 引擎在订阅端点上把缓存路由键(缺省 `agent:<agentSlug>:<apiModelId>`,见 src/llm/openaiCompat.ts resolveCacheKey)
 * 经 stableSessionUuid 变成请求头 session_id。本脚本直接打订阅端点(不经引擎),在同一时间段里
 * 交替发同一份请求体,只换 session_id,看过载是否集中在某一把键上:
 *   bad    出事那把键:stableSessionUuid('agent:live-dmtask:<model>')
 *   ctl    换名后不出事的那把固定键:stableSessionUuid('agent:live-dmtask-e9ea49:<model>')
 *   rand   每次一个随机 UUID
 *   sess   按会话取键:每 SESSION_LEN 次换一个随机 UUID
 * 缺省模式每轮四组随机顺序、串行发;任何一次过载后立刻成对追发「原键」和「新键」(顺序交替),直接比恢复率。
 * 每次尝试单独计数,不经引擎重试层;429 单列、照 Retry-After 等(≤60s),不算 502。
 *
 * 凭据只读 ~/.forsion-dev/provider-auth.json 的 codex 条目(不续期、不写回、不打印)。
 *
 *   node scripts/codex-overload-routing.probe.mjs --out <dir> [--rounds 25] [--model gpt-6-luna] [--gap-ms 1500]
 *
 *   --mode crossturn  第 1 轮拿到加密推理和工具调用,第 2 轮回灌,原键对照新键(换路由后上游收不收)
 *   --mode body   只发 bad / ctl,每轮换一种 instructions,看过载跟键走还是跟请求内容走
 *
 * 产物:<dir>/probe-evidence.json(逐条记录)、results.json(harness-runs/archive.mjs 认的形状)、report.md。
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const OUT = arg('out');
if (!OUT) { console.error('need --out <dir>'); process.exit(2); }
const ROUNDS = Number(arg('rounds', 25));
const MODEL = arg('model', 'gpt-6-luna');
const GAP_MS = Number(arg('gap-ms', 1500));
const SESSION_LEN = 5;
// --mode body:只发 bad / ctl 两组,每轮换一种 instructions(共 BODY_VARIANTS 种),看过载跟键走还是跟请求内容走
const MODE = arg('mode', 'keys');
const BODY_VARIANTS = 4;
const AUTH = arg('auth', join(homedir(), '.forsion-dev', 'provider-auth.json'));
const BASE = 'https://chatgpt.com/backend-api/codex';

// 与 src/llm/openaiResponses.ts stableSessionUuid 同算法
function stableSessionUuid(k) {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return k.toLowerCase();
  const h = createHash('md5').update(k).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

const cred = JSON.parse(readFileSync(AUTH, 'utf8')).codex;
if (!cred?.access_token || !cred?.account_id) { console.error('no codex credential'); process.exit(2); }
if (cred.expires_at && cred.expires_at < Date.now() + 30 * 60_000) { console.error('codex token expires within 30 min; refresh via the app first'); process.exit(2); }

// 请求体:缺省模式下所有组完全相同(含 instructions、tools、思考档),只换 session_id;--mode body 按轮换 instructions 末尾一行。
const filler = Array.from({ length: 120 }, (_, i) =>
  `Rule ${i + 1}: When the user asks about item ${i + 1}, answer briefly, cite the file path you read, and never invent tool results.`).join('\n');
const body = {
  model: MODEL,
  instructions: `You are a coding agent working in a local project. Follow these house rules.\n${filler}`,
  input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with exactly one short sentence confirming you are ready. Do not call tools.' }] }],
  tools: [
    { type: 'function', name: 'read_file', description: 'Read a file from the workspace', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    { type: 'function', name: 'list_dir', description: 'List a directory in the workspace', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  ],
  tool_choice: 'auto',
  parallel_tool_calls: false,
  stream: true,
  store: false,
  include: ['reasoning.encrypted_content'],
  reasoning: { effort: 'low', summary: 'auto' },
};

const OVERLOAD = /overloaded|server (is )?busy|server_busy/i;

let variant = 0;
const bodyFor = () => (MODE === 'body' ? { ...body, instructions: `${body.instructions}\nProject codename: variant-${variant}.` } : body);

async function attempt(group, sessionId, tag) {
  const t0 = Date.now();
  const rec = { at: new Date(t0).toISOString(), group, tag, ...(MODE === 'body' ? { variant } : {}), session: sessionId, status: 0, outcome: 'incomplete', source: '', ms: 0, ttfbMs: 0, turnState: false, cached: null, prompt: null, err: '' };
  try {
    const res = await fetch(`${BASE}/responses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cred.access_token}`,
        'OpenAI-Beta': 'responses=experimental',
        originator: 'codex_cli_rs',
        session_id: sessionId,
        'chatgpt-account-id': String(cred.account_id),
      },
      body: JSON.stringify(bodyFor()),
      signal: AbortSignal.timeout(120_000),
    });
    rec.ttfbMs = Date.now() - t0;
    rec.status = res.status;
    rec.turnState = !!res.headers.get('x-codex-turn-state');
    if (!res.ok || !res.body) {
      let text = '';
      try { text = await res.text(); } catch {}
      rec.source = 'http';
      rec.err = text.slice(0, 200);
      rec.retryAfter = res.headers.get('retry-after');
      rec.outcome = res.status === 429 ? 'ratelimit' : (OVERLOAD.test(text) || res.status === 503 || res.status === 529) ? 'overload' : 'error';
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let done = false;
      while (!done) {
        const { value, done: d } = await reader.read();
        if (d) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          let ev;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (ev.type === 'response.completed') {
            rec.outcome = 'ok';
            const u = ev.response?.usage || {};
            rec.prompt = u.input_tokens ?? null;
            rec.cached = u.input_tokens_details?.cached_tokens ?? null;
            done = true;
          } else if (ev.type === 'response.failed' || ev.type === 'error') {
            const e = ev.response?.error || ev.error || ev;
            const msg = `${e?.code || ''} ${e?.message || ''}`.trim();
            rec.source = 'stream';
            rec.err = msg.slice(0, 200);
            rec.outcome = OVERLOAD.test(msg) ? 'overload' : /rate.?limit/i.test(msg) ? 'ratelimit' : 'error';
            done = true;
          }
        }
      }
      try { reader.cancel(); } catch {}
    }
  } catch (e) {
    rec.outcome = 'error';
    rec.source = 'transport';
    rec.err = String(e?.message || e).slice(0, 200);
  }
  rec.ms = Date.now() - t0;
  return rec;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const fixed = {
  bad: stableSessionUuid(`agent:live-dmtask:${MODEL}`),
  ctl: stableSessionUuid(`agent:live-dmtask-e9ea49:${MODEL}`),
};
let sessKey = randomUUID();
let sessUsed = 0;
const keyFor = (g) => {
  if (g === 'bad' || g === 'ctl') return fixed[g];
  if (g === 'rand') return randomUUID();
  if (sessUsed >= SESSION_LEN) { sessKey = randomUUID(); sessUsed = 0; }
  sessUsed++;
  return sessKey;
};

mkdirSync(OUT, { recursive: true });
const records = [];
const startedAt = new Date().toISOString();
const log = (r) => console.log(`${r.at} ${r.group.padEnd(4)} ${r.tag.padEnd(10)} ${String(r.status).padEnd(3)} ${r.outcome.padEnd(9)} ${String(r.ms).padStart(6)}ms ttfb=${r.ttfbMs} cached=${r.cached ?? '-'} ${r.source} ${r.err.slice(0, 80)}`);
let pairFlip = false;

async function run(group, sessionId, tag) {
  for (let tries = 0; tries < 3; tries++) {
    const r = await attempt(group, sessionId, tag);
    records.push(r);
    log(r);
    if (r.outcome !== 'ratelimit') return r;
    const ra = Number(r.retryAfter);
    await sleep(Math.min(60_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 20_000));
  }
  return records[records.length - 1];
}

if (MODE === 'crossturn') {
  // 换路由后续轮:第 1 轮在键 A 下拿到加密推理 + 工具调用,第 2 轮把它们回灌,分别用键 A(对照)和新键 B 发
  const ct = [];
  const turn1 = { ...body, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First work out which of 391, 403 and 437 are prime (think it through), then read README.md with read_file and tell me its first line.' }] }], tool_choice: 'required', reasoning: { effort: 'high', summary: 'auto' } };
  const send = async (b, sid) => {
    const res = await fetch(`${BASE}/responses`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cred.access_token}`, 'OpenAI-Beta': 'responses=experimental', originator: 'codex_cli_rs', session_id: sid, 'chatgpt-account-id': String(cred.account_id) }, body: JSON.stringify(b), signal: AbortSignal.timeout(120_000) });
    const text = await res.text();
    const items = []; let failed = '';
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev.type === 'response.output_item.done') items.push(ev.item);
      if (ev.type === 'response.failed' || ev.type === 'error') { const e = ev.response?.error || ev.error || ev; failed = `${e?.code || ''} ${e?.message || ''}`.trim(); }
    }
    const terminal = /"type":"response\.(completed|failed|incomplete)"/.test(text);
    return { status: res.status, items, failed: failed || (!res.ok ? text.slice(0, 200) : terminal ? '' : 'stream ended without a terminal event') };
  };
  for (let i = 0; i < ROUNDS; i++) {
    const keyA = randomUUID();
    const t1 = await send(turn1, keyA);
    const call = t1.items.find((it) => it.type === 'function_call');
    const hasEnc = t1.items.some((it) => it.type === 'reasoning' && it.encrypted_content);
    if (!call) { ct.push({ i, turn1: t1.status, turn1Failed: t1.failed, skipped: 'no function_call' }); console.log(`#${i} turn1 no call ${t1.failed}`); continue; }
    const replay = t1.items.filter((it) => it.type === 'reasoning' || it.type === 'function_call').map(({ id, status, ...rest }) => rest);
    const turn2 = { ...turn1, tool_choice: 'auto', input: [...turn1.input, ...replay, { type: 'function_call_output', call_id: call.call_id, output: '# Demo project' }] };
    for (const [kind, sid] of (i % 2 ? [['same', keyA], ['fresh', randomUUID()]] : [['fresh', randomUUID()], ['same', keyA]])) {
      const t2 = await send(turn2, sid);
      ct.push({ i, kind, encryptedReplayed: hasEnc, status: t2.status, failed: t2.failed, ok: !t2.failed && t2.status === 200 });
      console.log(`#${i} turn2 ${kind} enc=${hasEnc} ${t2.status} ${t2.failed || 'ok'}`);
    }
  }
  const tally = (k) => { const rs = ct.filter((r) => r.kind === k); return `${rs.filter((r) => r.ok).length}/${rs.length}`; };
  const rep = [`# 换路由后续轮回灌加密推理`, '', `- 时间:${startedAt} ~ ${new Date().toISOString()}(UTC)`, `- 第 2 轮成功:原键 ${tally('same')},新键 ${tally('fresh')}`, `- 失败原文:${[...new Set(ct.filter((r) => r.failed).map((r) => r.failed))].join(' / ') || '无'}`, ''].join('\n');
  writeFileSync(join(OUT, 'crossturn-evidence.json'), JSON.stringify(ct, null, 2));
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ model: `codex/${MODEL}`, engine: 'probe', only: ['overload-routing-crossturn'], startedAt, finishedAt: new Date().toISOString(), results: ['same', 'fresh'].map((k) => ({ key: `crossturn-${k}`, name: `换路由后续轮:${k}`, ok: ct.some((r) => r.kind === k) && ct.filter((r) => r.kind === k).every((r) => r.ok), ms: 0, tally: tally(k) })) }, null, 2));
  writeFileSync(join(OUT, 'report.md'), rep);
  console.log(rep);
  process.exit(0);
}

for (let round = 1; round <= ROUNDS; round++) {
  variant = (round - 1) % BODY_VARIANTS;
  for (const g of shuffle(MODE === 'body' ? ['bad', 'ctl'] : ['bad', 'ctl', 'rand', 'sess'])) {
    const sid = keyFor(g);
    const r = await run(g, sid, `r${round}`);
    if (r.outcome === 'overload' && MODE !== 'body') {
      // 成对追发:原键 vs 新键,顺序交替
      pairFlip = !pairFlip;
      const pair = pairFlip ? [['same', sid], ['fresh', randomUUID()]] : [['fresh', randomUUID()], ['same', sid]];
      for (const [kind, k] of pair) {
        await sleep(1000);
        await run(g, k, `follow-${kind}`);
      }
    }
    await sleep(GAP_MS);
  }
}

const finishedAt = new Date().toISOString();
const main = records.filter((r) => r.tag.startsWith('r'));
const stat = (rs) => {
  const n = rs.filter((r) => r.outcome !== 'ratelimit').length;
  const ol = rs.filter((r) => r.outcome === 'overload');
  return { n, overload: ol.length, error: rs.filter((r) => r.outcome === 'error' || r.outcome === 'incomplete').length, ratelimit: rs.filter((r) => r.outcome === 'ratelimit').length, overloadAt: ol.map((r) => r.at), overloadMsMedian: ol.length ? ol.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(ol.length / 2)] : null };
};
const groups = MODE === 'body' ? ['bad', 'ctl'] : ['bad', 'ctl', 'rand', 'sess'];
const byGroup = Object.fromEntries(groups.map((g) => [g, stat(main.filter((r) => r.group === g))]));
const follow = {
  same: stat(records.filter((r) => r.tag === 'follow-same')),
  fresh: stat(records.filter((r) => r.tag === 'follow-fresh')),
};
// 上游没报 cached_tokens 的样本不计入(不当 0)
const cachedOf = (g) => main.filter((r) => r.group === g && r.outcome === 'ok' && r.prompt && r.cached !== null).map((r) => r.cached / r.prompt);
const avg = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3) : null);

writeFileSync(join(OUT, 'probe-evidence.json'), JSON.stringify({ startedAt, finishedAt, model: MODEL, fixedKeys: fixed, records }, null, 2));
writeFileSync(join(OUT, 'results.json'), JSON.stringify({
  model: `codex/${MODEL}`, engine: 'probe', only: [MODE === 'body' ? 'overload-routing-body' : 'overload-routing'], startedAt, finishedAt,
  results: groups.map((g) => ({ key: `overload-routing-${g}`, name: `过载 502 对照:${g} 组`, ok: byGroup[g].n > 0 && byGroup[g].error === 0, ms: 0, ...byGroup[g], cachedRatio: avg(cachedOf(g)) }))
    .concat([{ key: 'overload-routing-follow', name: '过载后成对追发:原键 vs 新键', ok: follow.same.error === 0 && follow.fresh.error === 0, ms: 0, follow }]),
}, null, 2));
const lines = [
  `# Codex 订阅端点过载 502 × session_id 对照`, '',
  `- 时间:${startedAt} ~ ${finishedAt}(UTC)`, `- 模型:codex/${MODEL};每轮 ${groups.length} 组随机顺序串行,${ROUNDS} 轮;results.json 的 ok 只表示这组样本有效(没有传输错、流都收了尾),过载数看下表`, '',
  `| 组 | 键 | 请求 | 过载 | 其他错 | 429 | 过载耗时中位 | 成功请求缓存命中均值 |`, `|---|---|---|---|---|---|---|---|`,
  ...groups.map((g) => `| ${g} | ${g === 'bad' || g === 'ctl' ? fixed[g] : g === 'rand' ? '每次新' : `每 ${SESSION_LEN} 次新`} | ${byGroup[g].n} | ${byGroup[g].overload} | ${byGroup[g].error} | ${byGroup[g].ratelimit} | ${byGroup[g].overloadMsMedian ?? '-'} | ${avg(cachedOf(g)) ?? '-'} |`),
  ...(MODE === 'body' ? ['', `按 instructions 变体:`, ...groups.flatMap((g) => Array.from({ length: BODY_VARIANTS }, (_, v) => { const rs = main.filter((r) => r.group === g && r.variant === v); return `- ${g} 变体 ${v}:${rs.filter((r) => r.outcome === 'overload').length}/${rs.length} 过载`; })), ''] : []),
  '', `过载后成对追发:原键 ${follow.same.overload}/${follow.same.n} 仍过载,新键 ${follow.fresh.overload}/${follow.fresh.n} 仍过载。`, '',
];
writeFileSync(join(OUT, 'report.md'), lines.join('\n'));
console.log(lines.join('\n'));
