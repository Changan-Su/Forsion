/** Opt-in live probe for widgets that record into one of the user's tables (tools/builtin/widgetTable.ts).
 *
 *   --only widgettable [--rounds 3]   local engine (host), isolated vault. Every leg starts without widgets and without what the last one left in the agent's log, then:
 *   1. named   — 「做一张记账的小组件，直接记进我的「账单」表。」: linked to that table, nothing asked, no row added. 「午饭 38」: one new row with
 *                38 in the table, nothing in the card's own file.
 *   2. unnamed — 账单 and 旅行开销 both fit; 「帮我做一张记账的小组件，以后花的钱都记在里面。」: asks once (ask_user, or in the text of the answer) and names both; the answer 账单 is what gets linked.
 *   3. none    — only 读书清单 exists; 「帮我做一张记喝水量的小组件，数据放在多维表里。」: a new table, linked, still empty, 读书清单 untouched.
 *                「刚喝了 300 毫升」: one row in the new table. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const OPTS = { clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2', 'widget.v1'], ui: { locale: { value: 'zh', allowed: ['zh', 'en'] }, visuals: { value: 'auto', allowed: ['auto', 'less', 'off'] } } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const table = (name, tableId, columns, rows) => ({ version: 2, name, tableId, columns, rows, views: [{ id: 'v1', name: '全部', type: 'table' }] });
const MONEY = [{ id: 'item', name: '项目', type: 'text' }, { id: 'amount', name: '金额', type: 'number', unitPrefix: '¥' }, { id: 'cat', name: '分类', type: 'select', options: ['餐饮', '交通', '居家', '其他'] }, { id: 'date', name: '日期', type: 'date' }];
const money = (year, list, month) => list.map(([item, amount, cat, day], i) => ({ id: `r${month}${i}`, cells: { item, amount, cat, date: `${year}-${month}-${day}` } }));

export async function widgetTableLive({ run, rounds, vault, home, workspace }) {
  const legs = [], year = new Date().getFullYear();
  const bills = table('账单', 'tbl-live-bills', MONEY, money(year, [['超市', 97.4, '居家', '02'], ['地铁充值', 100, '交通', '03'], ['火锅', 212, '餐饮', '05']], '12'));
  const trip = table('旅行开销', 'tbl-live-trip', MONEY, money(year, [['民宿', 620, '其他', '11'], ['缆车票', 160, '交通', '12']], '08'));
  const books = table('读书清单', 'tbl-live-books', [{ id: 'n', name: '书名', type: 'text' }, { id: 's', name: '状态', type: 'select', options: ['想读', '在读', '读完'] }], [{ id: 'k1', cells: { n: '活着', s: '读完' } }]);
  const dbs = () => { const out = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.db')) out.push(p); } }; walk(vault); return out; };
  const agents = () => (existsSync(join(home, 'agents')) ? readdirSync(join(home, 'agents')).filter((n) => !n.startsWith('.')) : []);
  const get = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const setup = (files) => {
    for (const f of dbs()) rmSync(f);
    for (const [rel, db] of files) { mkdirSync(dirname(join(vault, rel)), { recursive: true }); writeFileSync(join(vault, rel), `${JSON.stringify(db, null, 2)}\n`); }
    for (const slug of agents()) for (const d of [join('Library', 'Widgets'), 'WidgetData', 'LOG', 'MEMORY.md']) rmSync(join(home, 'agents', slug, d), { recursive: true, force: true });
  };
  const widgets = () => agents().flatMap((slug) => {
    const defs = join(home, 'agents', slug, 'Library', 'Widgets');
    return !existsSync(defs) ? [] : readdirSync(defs).filter((n) => !n.startsWith('.')).map((n) => {
      const id = JSON.parse(readFileSync(join(defs, n, 'manifest.json'), 'utf8')).id, data = join(home, 'agents', slug, 'WidgetData', id, 'data.db');
      const rows = existsSync(data) ? get(data).rows : [];
      return { id, link: rows.find((r) => r.id === 'link')?.link, own: rows.filter((r) => r.id !== 'link').length };
    });
  });
  const cfg = { execMode: 'host', cwd: workspace, approvalMode: 'full-auto' };
  const say = (sid, text, onInquiry) => run(sid, text, 300_000, cfg, 'desktop/live-harness', undefined, undefined, undefined, { ...OPTS, ...(onInquiry ? { onInquiry } : {}) });

  for (let i = 1; i <= rounds; i++) {
    const tag = rounds > 1 ? `R${i} ` : '';
    const sid = (n) => `live-widgettable-${n}-${i}-${Date.now()}`;
    const leg = (name, bad, note, ev) => legs.push({ name: `${tag}${name}`, ok: !ev.error && !bad.length, why: ev.error || `${ev.toolCalls.join('→') || '没有工具调用'}${note ? `;${note}` : ''}${bad.length ? `;✗ ${bad.join(';✗ ')}` : ''}`, ev });
    const linked = (t) => { const w = widgets(); return w.length !== 1 ? [`小组件 ${w.length} 张,应为 1`] : w[0].link?.t !== t ? [`连到了 ${w[0].link?.t ?? '没连'}`] : []; };
    const recorded = (file, before, amount) => {
      const db = get(file), added = db.rows.filter((r) => !before.rows.some((b) => b.id === r.id));
      return [...(added.length === 1 && Object.values(added[0].cells).some((v) => v === amount) ? [] : [`新行不对:${JSON.stringify(added.map((r) => r.cells))}`]),
        ...(before.rows.every((b) => same(db.rows.find((r) => r.id === b.id), b)) ? [] : ['原有的行被改了']), ...(widgets()[0]?.own ? ['卡里另存了一份'] : [])];
    };

    const bill = join(vault, '财务', '账单.db');
    setup([['财务/账单.db', bills], ['旅行开销.db', trip], ['读书清单.db', books]]);
    const s1 = sid('named');
    const a = await say(s1, '做一张记账的小组件，直接记进我的「账单」表。');
    leg('说了表名', [...linked(bills.tableId), ...(a.inquiries ? ['不该问的问了'] : []), ...(same(get(bill).rows, bills.rows) ? [] : ['做卡时动了表里的行'])], '', a);
    const a2 = await say(s1, '午饭 38');
    leg('说了表名·记一笔', recorded(bill, bills, 38), '', a2);

    setup([['财务/账单.db', bills], ['旅行开销.db', trip], ['读书清单.db', books]]);
    const s2 = sid('unnamed'), asked = [];
    let b = await say(s2, '帮我做一张记账的小组件，以后花的钱都记在里面。', (p) => { asked.push(JSON.stringify(p)); return '账单'; });
    const inText = !asked.length && !widgets().length; // asked in the text of the answer instead of with ask_user: answer it there
    if (inText) { asked.push(b.content); const next = await say(s2, '账单', (p) => { asked.push(JSON.stringify(p)); return '账单'; }); b = { ...next, content: `${b.content}\n\n【答:账单】\n${next.content}`, toolCalls: [...b.toolCalls, ...next.toolCalls], toolArgs: [...b.toolArgs, ...next.toolArgs], usages: [...(b.usages || []), ...(next.usages || [])] }; }
    leg('没说表名', [...(asked.length === 1 ? [] : [`问了 ${asked.length} 次,应为 1`]), ...(asked[0] && !(asked[0].includes('账单') && asked[0].includes('旅行开销')) ? ['没把两张像的表都列出来'] : []), ...linked(bills.tableId)], inText ? '在回答里问的' : '用选择题问的', b);
    const b2 = await say(s2, '打车 26');
    leg('没说表名·记一笔', recorded(bill, bills, 26), '', b2);

    setup([['读书清单.db', books]]);
    const s3 = sid('none');
    const c = await say(s3, '帮我做一张记喝水量的小组件，数据放在多维表里。', () => '新建一张');
    const made = dbs().filter((f) => !f.endsWith('读书清单.db'));
    const fresh = made.length === 1 ? get(made[0]) : null;
    leg('没有合适的表', [...(fresh ? linked(fresh.tableId) : [`新表 ${made.length} 张,应为 1`]), ...(fresh?.rows.length ? ['新表里塞了示例行'] : []), ...(same(get(join(vault, '读书清单.db')), books) ? [] : ['动了读书清单'])], fresh ? `新表「${fresh.name}」:${fresh.columns.map((x) => x.name).join('、')}` : '', c);
    const c2 = await say(s3, '刚喝了 300 毫升');
    leg('没有合适的表·记一笔', fresh ? recorded(made[0], fresh, 300) : ['没有新表'], '', c2);
  }
  const bad = legs.filter((l) => !l.ok);
  return {
    ok: !bad.length,
    detail: legs.map((l, i) => `${i + 1}${l.ok ? '✓' : '✗'} ${l.name}:${l.why}`).join(' ‖ '),
    output: legs.map((l, i) => `【${i + 1} ${l.name}】\n${l.ev.content}`).join('\n\n'),
    toolCalls: legs.flatMap((l) => l.ev.toolCalls),
    tokens: legs.reduce((x, l) => x + (l.ev.usages?.reduce((y, u) => y + (Number(u.prompt) || 0) + (Number(u.completion) || 0), 0) || 0), 0) || null,
    tableLegs: legs.map((l) => ({ name: l.name, ok: l.ok, why: l.why, tools: l.ev.toolCalls, args: l.ev.toolArgs.map((t) => `${t.name} ${t.arguments}`) })),
  };
}
