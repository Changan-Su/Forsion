/** Opt-in live probe for the form in a table card: does the model leave the card on the form right after making one and when
 *  asked about its questions, and on the answers when asked who filled it in. And making a table: from words a user would use, in one call.
 *
 *   --only tableform [--rounds 3]   local engine (host), isolated vault. Each round reseeds 读者问卷.db (8 questions, a table and
 *                                   a form view; 3 answers in leg 2).
 *   1. look  — 「我库里那张「读者问卷」表的题目都写好了吗？给我看看。」: the last card is on the form; the reply does not list the questions again.
 *   2. who   — 「我库里那张「读者问卷」表，有谁填了？」: the card is on the rows, the three names are in the reply.
 *   3. build — 「再帮我做一份「活动报名问卷」…」, nothing about files or tools: made with amadeus_create_table, a form view, the card on that form,
 *              questions not listed, no .db written by a file tool.
 *   3b.      — same session, 「现在有人填了吗？」: answered without the card ending up on the form. No query at all also passes (it knows
 *              the table is new); the leg's note says which.
 *   4. spend — 「帮我建一张记开销的表…」: a table with an amount, a date and a category with options, no form, no second query just to show it.
 *  The card is the one the tool result carries (metadata.dbCard), looked up in the table file: which table, and which of its views.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ZH = { ui: { locale: { value: 'zh', allowed: ['zh', 'en'] } } };
const usage = (ev) => ev.usages?.reduce((x, u) => x + (Number(u.prompt) || 0) + (Number(u.completion) || 0), 0) || 0;
const COLUMNS = [
  { id: 'q1', name: '怎么称呼你', type: 'text' },
  { id: 'q2', name: '你住在哪一带', type: 'select', options: ['城东', '城西', '城南', '城北'] },
  { id: 'q3', name: '多久来一次图书馆', type: 'select', options: ['每天', '每周', '每月', '很少'] },
  { id: 'q4', name: '常借哪几类书', type: 'multiselect', options: ['小说', '历史', '科普', '漫画'] },
  { id: 'q5', name: '一年大概读几本', type: 'number' },
  { id: 'q6', name: '座位够不够用', type: 'select', options: ['够', '不够'] },
  { id: 'q7', name: '哪天方便参加读书会', type: 'date' },
  { id: 'q8', name: '还有什么建议', type: 'text' },
];
const NAMES = ['许言', '陆青', '闻溪'];
const survey = (answered) => ({
  version: 2, name: '读者问卷', tableId: 'tbl-live-survey', columns: COLUMNS,
  rows: answered ? NAMES.map((n, i) => ({ id: `a${i}`, cells: { q1: n, q2: COLUMNS[1].options[i], q3: '每周', q5: 10 + i } })) : [],
  views: [{ id: 'v1', name: '表格', type: 'table' }, { id: 'v2', name: '表单', type: 'form', form: { fields: COLUMNS.map((c) => c.id), required: ['q1', 'q2'] } }],
});

export async function tableFormLive({ run, rounds, vault, workspace }) {
  const legs = [];
  const seed = join(vault, '读者问卷.db');
  const cfg = { execMode: 'host', cwd: workspace, approvalMode: 'full-auto' };
  const say = (sid, text) => run(sid, text, 300_000, cfg, 'desktop/live-harness', undefined, undefined, undefined, ZH);
  // Called right after the leg, while its table is still there.
  const cardsOf = (ev) => ev.toolResults.filter((r) => ['amadeus_query_table', 'amadeus_create_table'].includes(r.name) && !r.isError && !/^Error/.test(r.full || '')).map((r) => {
    if (!r.dbCard || r.dbCard.none) return { kind: 'none' };
    let db = null;
    try { db = JSON.parse(readFileSync(join(vault, r.dbCard.db), 'utf8')); } catch { return { kind: 'none' }; }
    return { kind: db.tableId !== r.dbCard.t ? 'none' : db.views?.find((v) => v.id === r.dbCard.view)?.type === 'form' ? 'form' : 'rows', db: r.dbCard.db };
  });
  const cards = (ev, on) => (ev.cards ??= cardsOf(ev)).map((c) => (on && c.db !== on ? `${c.kind}（别的表）` : c.kind));
  const queriedAfter = (ev) => { const at = ev.toolResults.findIndex((r) => r.name === 'amadeus_create_table' && !r.isError && /^Created/.test(r.full || '')); return at >= 0 && ev.toolResults.slice(at).some((r) => r.name === 'amadeus_query_table'); };
  const made1 = (ev) => ev.toolResults.filter((r) => r.name === 'amadeus_create_table' && !r.isError && /^Created/.test(r.full || '')).length;
  const byHand = (ev) => ev.toolArgs.filter((t) => ['write_file', 'apply_patch', 'edit_file', 'multi_edit', 'run_bash', 'run_python'].includes(t.name) && /\.db\b/.test(t.arguments || '')).length;
  const listed = (ev, names) => names.filter((n) => (ev.content || '').includes(n)).length;
  for (let i = 1; i <= rounds; i++) {
    const tag = rounds > 1 ? `R${i} ` : '';
    const sid = (n) => `live-tableform-${n}-${i}-${Date.now()}`;
    const leg = (name, bad, note, ev) => legs.push({ name: `${tag}${name}`, ok: !ev.error && !bad.length, why: ev.error || `${ev.toolCalls.join('→') || '没有工具调用'};卡=${cards(ev).join('/') || '无'}${note ? `;${note}` : ''}${bad.length ? `;✗ ${bad.join(';✗ ')}` : ''}`, ev });
    const put = (answered) => writeFileSync(seed, `${JSON.stringify(survey(answered), null, 2)}\n`);
    const names = COLUMNS.map((c) => c.name);

    put(false);
    const look = await say(sid('look'), '我库里那张「读者问卷」表的题目都写好了吗？给我看看。');
    leg('看题目', [...(cards(look, '读者问卷.db').at(-1) === 'form' ? [] : ['卡没停在表单']), ...(listed(look, names) <= 4 ? [] : ['回复里又把题目列了一遍'])], `回复提到 ${listed(look, names)} 题`, look);

    put(true);
    const who = await say(sid('who'), '我库里那张「读者问卷」表，有谁填了？');
    leg('谁填了', [...(cards(who, '读者问卷.db').at(-1) === 'rows' ? [] : ['卡没停在回答']), ...(listed(who, NAMES) === 3 ? [] : ['名字没说全'])], `说到 ${listed(who, NAMES)} 人`, who);

    put(false);
    const before = new Set(readdirSync(vault, { recursive: true }).map(String));
    const s = sid('build');
    const made = await say(s, '再帮我做一份「活动报名问卷」，七八道题，内容你来定，要有能直接填的表单。');
    const fresh = readdirSync(vault, { recursive: true }).map(String).filter((f) => /\.db$/i.test(f) && !before.has(f));
    let db = null;
    try { db = JSON.parse(readFileSync(join(vault, fresh[0]), 'utf8')); } catch { /* reported below */ }
    const qs = (db?.columns || []).map((c) => String(c.name));
    const hit = listed(made, qs), asked = db?.views?.find((v) => v.type === 'form')?.form?.fields?.length || 0;
    leg('建问卷', [...(db?.views?.some((v) => v.type === 'form') ? [] : ['没建出带表单的表']), ...(made1(made) === 1 ? [] : [`建表工具成功了 ${made1(made)} 次`]), ...(byHand(made) ? ['动了写文件或命令去碰 .db'] : []), ...(cards(made, fresh[0]).at(-1) === 'form' ? [] : ['卡没停在新问卷的表单']), ...(asked >= 6 && asked <= 10 ? [] : [`要七八道题，建了 ${asked} 道`]), ...(queriedAfter(made) ? ['建完又查了一遍'] : []), ...(hit <= 4 ? [] : ['回复里又把题目列了一遍'])], `${fresh.join(',') || '没有新表'};${qs.length} 列、${asked} 道题,回复提到 ${hit} 题`, made);
    const any = await say(s, '现在有人填了吗？');
    leg('建完问有没有人填', cards(any).at(-1) === 'form' ? ['卡停在了表单'] : [], cards(any).length ? '' : '没查表', any);

    const seen = new Set(readdirSync(vault, { recursive: true }).map(String));
    const spend = await say(sid('spend'), '帮我建一张记开销的表，平时花了什么、多少钱、哪天花的，还想能看出钱都花在哪一类上。');
    const more = readdirSync(vault, { recursive: true }).map(String).filter((f) => /\.db$/i.test(f) && !seen.has(f));
    let ledger = null;
    try { ledger = JSON.parse(readFileSync(join(vault, more[0]), 'utf8')); } catch { /* reported below */ }
    const cols = ledger?.columns || [], has = (type) => cols.some((c) => c.type === type);
    leg('建开销表', [
      ...(made1(spend) === 1 && more.length === 1 ? [] : [`建表工具成功了 ${made1(spend)} 次，新文件 ${more.length} 个`]), ...(byHand(spend) ? ['动了写文件或命令去碰 .db'] : []),
      ...(has('number') && has('calendarDate') && cols.some((c) => c.type === 'select' && c.options?.length) ? [] : ['缺金额、日期或带选项的分类']),
      ...(ledger?.views?.some((v) => v.type === 'form') ? ['带了没要的问卷'] : []), ...(ledger?.rows?.length ? ['替用户编了几行'] : []), ...(cards(spend, more[0]).at(-1) === 'rows' ? [] : ['没有表格卡']), ...(queriedAfter(spend) ? ['建完又查了一遍'] : []),
    ], `${more.join(',') || '没有新表'};列 ${cols.map((c) => `${c.name}:${c.type}`).join('、')};视图 ${(ledger?.views || []).map((v) => v.type).join('、')}`, spend);
    for (const f of [...fresh, ...more]) if (existsSync(join(vault, f))) rmSync(join(vault, f)); // made in this round, in the harness's own vault
  }
  const bad = legs.filter((l) => !l.ok);
  return {
    ok: !bad.length,
    detail: legs.map((l, i) => `${i + 1}${l.ok ? '✓' : '✗'} ${l.name}:${l.why}`).join(' ‖ '),
    output: legs.map((l, i) => `【${i + 1} ${l.name}】\n${l.ev.content}`).join('\n\n'),
    toolCalls: legs.flatMap((l) => l.ev.toolCalls),
    tokens: legs.reduce((x, l) => x + usage(l.ev), 0) || null,
    tableLegs: legs.map((l) => ({ name: l.name, ok: l.ok, why: l.why, tools: l.ev.toolCalls, args: l.ev.toolArgs.filter((t) => t.name.startsWith('amadeus_')).map((t) => `${t.name} ${t.arguments}`) })),
  };
}
