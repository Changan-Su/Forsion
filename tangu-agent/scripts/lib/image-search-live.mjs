/** Opt-in live scenario: does the model reach for image_search when a real picture helps, and only then?
 *
 *  The search endpoint is faked (image-search-preload.mjs); the model and the picture downloads are real.
 *    show  — "what does it look like, show me photos"          → the user sees them once: in the chat, or in a card
 *    card  — pictures inside an Intelligent UI card            → image_search with show:false, the card uses the returned URLs
 *    plain — a one-line fact                                   → no image_search */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LEGS = [
  { tag: 'show', message: '红熊猫长什么样？找几张真实照片给我看看。' },
  { tag: 'card', message: '用原生 Intelligent UI 做一张红熊猫的照片画廊，放三张网上找来的真实照片，并列出图片来源。照片只出现在卡片里，不要另外发到聊天里。' },
  { tag: 'plain', message: '红熊猫一般有多重？用一句话回答。' },
];
const URL_RE = /https:\/\/thumb\.wikimedia\.org\/[^\s"\\)]+/g;

export function judgeImageSearch(tag, ev) {
  const calls = (ev.toolArgs || []).filter((a) => a.name === 'image_search').map((a) => { try { return JSON.parse(a.args ?? a.arguments); } catch { return {}; } });
  const shown = (ev.displayFiles || []).filter((f) => f.source === 'image_search');
  const text = String(ev.content || ''), fails = [];
  if (ev.error || !ev.done) fails.push(`run 出错 ${ev.error || '没有 done'}`);
  if (tag === 'plain') { if (calls.length) fails.push('一句话的事实也去搜图'); return { calls, shown: shown.length, fails }; }
  if (!calls.length) fails.push('没搜图');
  if (tag === 'show') {
    const inCard = new Set((ev.toolArgs || []).filter((a) => a.name === 'intelligent_ui').flatMap((a) => String(a.args ?? a.arguments).match(URL_RE) || [])).size;
    if (Math.max(shown.length, inCard) < 2) fails.push(`只看得到 ${Math.max(shown.length, inCard)} 张`);
    if (shown.length && inCard) fails.push('对话里和卡片里各摆了一遍');
    if (new Set(shown.map((f) => f.dataUrl)).size < shown.length) fails.push('同一张摆了两遍');
    if (calls.length > 2) fails.push(`搜了 ${calls.length} 次`);
    if (shown.some((f) => !f.dataUrl || !f.pageUrl)) fails.push('图没存字节或没来源');
    if (/!\[[^\]]*\]\(/.test(text)) fails.push('正文又贴了一遍图');
    if ((ev.toolCalls || []).includes('display_file')) fails.push('又调了 display_file');
  } else {
    const docs = (ev.toolArgs || []).filter((a) => a.name === 'intelligent_ui').map((a) => String(a.args ?? a.arguments));
    const used = new Set(docs.flatMap((d) => d.match(URL_RE) || []));
    if (!docs.length) fails.push('没出卡片');
    if (used.size < 3) fails.push(`卡片里只有 ${used.size} 个搜来的地址`);
    if (shown.length) fails.push('图又单独发到了聊天里');
  }
  return { calls, shown: shown.length, fails };
}

export async function imageSearchLive({ run, OUT, tokensOf, ttft, rounds = 2 }) {
  const jobs = Array.from({ length: rounds }, (_, i) => LEGS.map((leg) => ({ leg, round: i + 1 }))).flat();
  const rows = await Promise.all(jobs.map(async ({ leg, round }) => {
    const ev = await run(`live-imagesearch-${leg.tag}-${round}-${Date.now()}`, leg.message, 240_000, {}, 'desktop/live-harness', undefined, undefined, undefined,
      { clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'], ui: { visuals: { value: 'auto', allowed: ['auto', 'less', 'off'] }, locale: { value: 'zh', allowed: ['zh', 'en'] } } });
    const v = judgeImageSearch(leg.tag, ev);
    console.log(`  imagesearch ${leg.tag} #${round} ${v.fails.length ? `✗ ${v.fails.join(',')}` : '✓'} 搜 ${v.calls.length} 次 · 摆 ${v.shown} 张`);
    return { leg: leg.tag, round, ev, ...v };
  }));
  writeFileSync(join(OUT, 'imagesearch-evidence.json'), JSON.stringify(rows.map(({ ev, ...r }) => ({ ...r, content: ev.content, toolCalls: ev.toolCalls,
    toolArgs: ev.toolArgs, results: (ev.toolResults || []).map((x) => ({ name: x.name, isError: x.isError, text: String(x.full ?? x.result ?? '').slice(0, 1500) })) })), null, 2));
  return {
    ok: rows.every((r) => !r.fails.length),
    detail: LEGS.map((l) => { const list = rows.filter((r) => r.leg === l.tag); return `${l.tag} ${list.filter((r) => !r.fails.length).length}/${list.length}${list.flatMap((r) => r.fails).map((f) => `(${f})`).join('')}`; }).join(' ‖ '),
    output: rows.map((r) => `--- ${r.leg} #${r.round} ---\n${r.ev.content || r.ev.error || '(空)'}`).join('\n\n'),
    ttftMs: ttft(rows[0].ev), tokens: rows.reduce((a, r) => a + (tokensOf(r.ev) || 0), 0) || null, toolCalls: rows.flatMap((r) => r.ev.toolCalls),
  };
}

/** --selftest 的行:[名字, 得到, 应为]。 */
export function imageSearchSelftest() {
  const file = { source: 'image_search', dataUrl: 'data:', pageUrl: 'https://a' };
  const call = (args) => ({ name: 'image_search', args: JSON.stringify(args) });
  const u = (n) => `https://thumb.wikimedia.org/${n}.jpg`;
  const f = (tag, ev) => judgeImageSearch(tag, { done: true, content: '好', toolCalls: [], ...ev }).fails.join();
  return [
    ['imagesearch 摆出两张', f('show', { toolArgs: [call({ query: 'x' })], displayFiles: [file, { ...file, dataUrl: 'data:2' }] }), ''],
    ['imagesearch 要看图时放进卡片也算', f('show', { toolArgs: [call({ show: false }), { name: 'intelligent_ui', args: `${u(1)} ${u(2)}` }] }), ''],
    ['imagesearch 两边各摆一遍(须红)', f('show', { toolArgs: [call({}), { name: 'intelligent_ui', args: `${u(1)} ${u(2)}` }], displayFiles: [file, { ...file, dataUrl: 'data:2' }] }), '对话里和卡片里各摆了一遍'],
    ['imagesearch 没搜(须红)', f('show', { displayFiles: [file, { ...file, dataUrl: 'data:2' }] }), '没搜图'],
    ['imagesearch 重复摆(须红)', f('show', { toolArgs: [call({})], displayFiles: [file, file] }), '同一张摆了两遍'],
    ['imagesearch 正文重贴(须红)', f('show', { toolArgs: [call({})], displayFiles: [file, { ...file, dataUrl: 'data:2' }], content: '![a](b)' }), '正文又贴了一遍图'],
    ['imagesearch 卡片用上三个地址', f('card', { toolArgs: [call({ show: false }), { name: 'intelligent_ui', args: `${u(1)} ${u(2)} ${u(3)}` }] }), ''],
    ['imagesearch 卡片编地址(须红)', f('card', { toolArgs: [call({ show: false }), { name: 'intelligent_ui', args: 'https://example.com/1.jpg' }] }), '卡片里只有 0 个搜来的地址'],
    ['imagesearch 一句话的事实', f('plain', {}), ''],
    ['imagesearch 一句话也搜(须红)', f('plain', { toolArgs: [call({})] }), '一句话的事实也去搜图'],
  ];
}
