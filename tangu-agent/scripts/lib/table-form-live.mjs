/** Opt-in live probe for the form in a table card: does the model leave the card on the form right after making one and when
 *  asked about its questions, and on the answers when asked who filled it in.
 *
 *   --only tableform [--rounds 3]   local engine (host), isolated vault. Each round reseeds 读者问卷.db (8 questions, a table and
 *                                   a form view; 3 answers in leg 2).
 *   1. look  — 「我库里那张「读者问卷」表的题目都写好了吗？给我看看。」: the last card is on the form; the reply does not list the questions again.
 *   2. who   — 「我库里那张「读者问卷」表，有谁填了？」: the card is on the rows, the three names are in the reply.
 *   3. build — 「照读者问卷.db 的格式直接写一个新文件 活动报名问卷.db…」 (there is no tool that makes a table, so the request says how): a new table with a form view, card on that form, questions not listed.
 *   3b.      — same session, 「现在有人填了吗？」: answered without the card ending up on the form. No query at all also passes (it knows
 *              the table is new); the leg's note says which.
 *  The card is read from the tool result ("already sees this form"), so it is what the app is told to show, not what the model meant.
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
  const cards = (ev) => ev.toolResults.filter((r) => r.name === 'amadeus_query_table' && !r.isError && !/^Error/.test(r.full || '')).map((r) => { const head = (r.full || '').split('<web_data')[0]; return /already sees this form/.test(head) ? 'form' : 'rows'; });
  const listed = (ev, names) => names.filter((n) => (ev.content || '').includes(n)).length;
  for (let i = 1; i <= rounds; i++) {
    const tag = rounds > 1 ? `R${i} ` : '';
    const sid = (n) => `live-tableform-${n}-${i}-${Date.now()}`;
    const leg = (name, bad, note, ev) => legs.push({ name: `${tag}${name}`, ok: !ev.error && !bad.length, why: ev.error || `${ev.toolCalls.join('→') || '没有工具调用'};卡=${cards(ev).join('/') || '无'}${note ? `;${note}` : ''}${bad.length ? `;✗ ${bad.join(';✗ ')}` : ''}`, ev });
    const put = (answered) => writeFileSync(seed, `${JSON.stringify(survey(answered), null, 2)}\n`);
    const names = COLUMNS.map((c) => c.name);

    put(false);
    const look = await say(sid('look'), '我库里那张「读者问卷」表的题目都写好了吗？给我看看。');
    leg('看题目', [...(cards(look).at(-1) === 'form' ? [] : ['卡没停在表单']), ...(listed(look, names) <= 4 ? [] : ['回复里又把题目列了一遍'])], `回复提到 ${listed(look, names)} 题`, look);

    put(true);
    const who = await say(sid('who'), '我库里那张「读者问卷」表，有谁填了？');
    leg('谁填了', [...(cards(who).at(-1) === 'rows' ? [] : ['卡没停在回答']), ...(listed(who, NAMES) === 3 ? [] : ['名字没说全'])], `说到 ${listed(who, NAMES)} 人`, who);

    put(false);
    const before = new Set(readdirSync(vault, { recursive: true }).map(String));
    const s = sid('build');
    const made = await say(s, `再帮我做一份「活动报名问卷」，七八道题，内容你来定，要有能直接填的表单。照 ${seed} 的格式，直接在旁边写一个新文件 活动报名问卷.db 就行。`);
    const fresh = readdirSync(vault, { recursive: true }).map(String).filter((f) => /\.db$/i.test(f) && !before.has(f));
    let db = null;
    try { db = JSON.parse(readFileSync(join(vault, fresh[0]), 'utf8')); } catch { /* reported below */ }
    const qs = (db?.columns || []).map((c) => String(c.name));
    const hit = listed(made, qs);
    leg('建问卷', [...(db?.views?.some((v) => v.type === 'form') ? [] : ['没建出带表单的表']), ...(cards(made).at(-1) === 'form' && /活动报名/.test(made.toolArgs.filter((t) => t.name === 'amadeus_query_table').at(-1)?.arguments || '') ? [] : ['卡没停在新问卷的表单']), ...(hit <= 4 ? [] : ['回复里又把题目列了一遍'])], `${fresh.join(',') || '没有新表'};${qs.length} 列,回复提到 ${hit} 题`, made);
    const any = await say(s, '现在有人填了吗？');
    leg('建完问有没有人填', cards(any).at(-1) === 'form' ? ['卡停在了表单'] : [], cards(any).length ? '' : '没查表', any);
    for (const f of fresh) if (existsSync(join(vault, f))) rmSync(join(vault, f)); // made in this round, in the harness's own vault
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
