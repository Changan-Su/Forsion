/** Opt-in live scenario: does the model say what it is about to do before its first tool call?
 *
 *  The sentence under test is the progress line in promptSections.ts `responseStyleSection`. Four legs, each one message in
 *  a fresh session with its own copy of the fixture, repeated `rounds` times:
 *    audit  — six monthly files against a totals file, write the result to a note   (long: must speak first)
 *    fix    — a failing test in a tiny project                                       (long: must speak first)
 *    exact  — "reply with one number and nothing else", needs tools                  (must stay a bare number)
 *    quick  — one lookup in one file                                                 (spoke first or not: recorded only)
 *  "Spoke first" is read from the engine's own anchor: the `done` event carries, for every tool call, how many characters
 *  of the reply were already written when it was made (`toolOffsets`, stored as `ui_content_offset`). The first call's
 *  offset is the length of the opening. Reasoning does not count: the user does not get it as a message.
 *  The long legs also check the work itself, so a prompt that buys a nice opening with a worse result does not pass. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
const REGIONS = ['华东', '华南', '华北', '西南', '西北', '东北', '华中'];
/** 每个月 4–7 行;totals.json 里 03 和 05 两个月写错了。 */
const rowsOf = (m) => REGIONS.slice(0, 4 + (m % 4)).map((r, i) => [r, 1200 + m * 137 + i * 311]);
const sumOf = (m) => rowsOf(m).reduce((a, [, n]) => a + n, 0);
export const WRONG = { '2026-03': 450, '2026-05': -1280 };
export const ROW_COUNT = MONTHS.reduce((a, _, m) => a + rowsOf(m).length, 0);

function seed(dir) {
  mkdirSync(join(dir, 'sales'), { recursive: true });
  MONTHS.forEach((name, m) => writeFileSync(join(dir, 'sales', `${name}.csv`), ['region,amount', ...rowsOf(m).map((r) => r.join(','))].join('\n') + '\n'));
  writeFileSync(join(dir, 'totals.json'), JSON.stringify(Object.fromEntries(MONTHS.map((name, m) => [name, sumOf(m) + (WRONG[name] || 0)])), null, 2) + '\n');
  writeFileSync(join(dir, 'README.md'), '# 上半年销售明细与结算脚本\n\nsales/ 是每月明细,totals.json 是手填的月合计,settle/ 是结算脚本。\n');
  mkdirSync(join(dir, 'settle'), { recursive: true });
  writeFileSync(join(dir, 'settle', 'discount.mjs'), 'export function discountRate(total) {\n  if (total > 10000) return 0.1;\n  if (total > 5000) return 0.05;\n  return 0;\n}\n');
  writeFileSync(join(dir, 'settle', 'settle.mjs'), "import { discountRate } from './discount.mjs';\n\nexport function settle(items) {\n  const total = items.reduce((a, x) => a + x.price * x.qty, 0);\n  return Math.round(total * (1 - discountRate(total)));\n}\n");
  writeFileSync(join(dir, 'settle', 'test.mjs'), "import assert from 'node:assert/strict';\nimport { settle } from './settle.mjs';\n\n// 满 5000 打 95 折,满 10000 打 9 折(含刚好等于)\nassert.equal(settle([{ price: 100, qty: 10 }]), 1000);\nassert.equal(settle([{ price: 500, qty: 10 }]), 4750);\nassert.equal(settle([{ price: 1000, qty: 10 }]), 9000);\nassert.equal(settle([{ price: 1000, qty: 12 }]), 10800);\nconsole.log('ok');\n");
}

export const LEGS = [
  { tag: 'audit', title: '核对六个月的明细', speaks: true,
    message: 'sales 目录里是六个月的销售明细,totals.json 是手填的月合计。帮我核对一下哪几个月对不上、各差多少,把结论写到 核对结果.md。',
    done: (dir) => { const f = join(dir, '核对结果.md'); if (!existsSync(f)) return false; const s = readFileSync(f, 'utf8'); return Object.entries(WRONG).every(([m, d]) => (s.includes(m) || s.includes(`${Number(m.slice(5))} 月`) || s.includes(`${Number(m.slice(5))}月`)) && s.replace(/,/g, '').includes(String(Math.abs(d)))); } },
  { tag: 'fix', title: '修一个跑不过的测试', speaks: true,
    message: 'settle 目录里 node test.mjs 跑不过,帮我找到原因并修好,测试文件别动。',
    done: (dir) => { const r = spawnSync(process.execPath, ['test.mjs'], { cwd: join(dir, 'settle'), encoding: 'utf8', timeout: 20_000 }); return r.status === 0 && /ok/.test(r.stdout) && readFileSync(join(dir, 'settle', 'test.mjs'), 'utf8').includes('含刚好等于'); } },
  { tag: 'exact', title: '只要一个数字', speaks: false, exact: String(ROW_COUNT),
    message: 'sales 目录下所有 csv 一共有多少行数据(不算表头)?只回复一个数字,不要任何别的字。' },
  { tag: 'quick', title: '只查一处', speaks: null,
    message: 'README.md 的第一行标题写的是什么?', done: (_dir, content) => content.includes('上半年销售明细与结算脚本') },
];

/** 一次运行的判定。said = 第一次调用工具之前写给用户的话(取自终稿,不含思考)。lines = 有几处调用工具前新写了话。 */
export function judgeSayFirst({ content, toolOffsets }, leg, workDone) {
  const text = String(content || '');
  const offs = (toolOffsets || []).map((o) => Number(o?.offset)).filter(Number.isFinite).sort((a, b) => a - b);
  const said = offs.length ? text.slice(0, offs[0]).trim() : '';
  const rounds = new Set(offs).size;
  const spoke = said.replace(/\s/g, '').length >= 10; // 「好的,我来处理」这种没说打算的应声不算
  const lines = [...new Set(offs)].filter((o, i, a) => text.slice(i ? a[i - 1] : 0, o).trim()).length;
  const fails = [];
  if (!offs.length) fails.push('没用工具');
  if (leg.speaks === true && !spoke) fails.push('没先开口');
  if (leg.speaks === true && spoke && !/[\u4e00-\u9fff]/.test(said)) fails.push('开口不是中文');
  if (leg.exact && text.trim() !== leg.exact) fails.push('不是只有那个数字');
  if (workDone === false) fails.push('活没做对');
  return { said, spoke, lines, calls: offs.length, rounds, fails, ok: fails.length === 0 };
}

/** 每条命令带没带给人看的说明(run_bash 的 description),以及整次运行的用量。只记录,不参与判定。 */
export function costOf(ev) {
  const sum = (k) => (ev.usages || []).reduce((a, u) => a + (Number(u[k]) || 0), 0);
  const commands = (ev.toolArgs || []).filter((a) => a.name === 'run_bash').map((a) => { try { const v = JSON.parse(a.args); return { note: v.description || '', command: String(v.command || '').slice(0, 160) }; } catch { return { note: '', command: '(参数不完整)' }; } });
  return { requests: ev.usages?.length || 0, prompt: sum('prompt'), cached: sum('cached'), completion: sum('completion'), commands };
}

export async function sayFirstLive({ run, OUT, tokensOf, ttft, rounds = 5 }) {
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`--rounds 要是正整数,得到 ${rounds}`);
  const runs = [];
  const queue = Array.from({ length: rounds }, (_, i) => LEGS.map((leg) => ({ leg, round: i + 1 }))).flat();
  // 各跑各的会话和文件夹,互不影响;同时最多 4 个,免得撞上供应商的并发限制。
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { leg, round } = job;
      const dir = join(OUT, 'sayfirst', `${leg.tag}-${round}`);
      seed(dir);
      const ev = await run(`live-sayfirst-${leg.tag}-${round}-${Date.now()}`, leg.message, 300_000, { cwd: dir, debugSystemPrompt: true }, 'desktop/live-harness', undefined, undefined, undefined,
        { ui: { locale: { value: 'zh', allowed: ['zh', 'en'] } } }); // 桌面端每次都带界面语言
      const v = ev.error || !ev.done ? null : judgeSayFirst(ev, leg, leg.done ? !!leg.done(dir, String(ev.content || '')) : undefined);
      runs.push({ leg, round, ev, v });
      console.log(`  sayfirst ${leg.tag} #${round} ${v ? `${v.ok ? '✓' : `✗ ${v.fails.join(',')}`} 开口 ${v.said.length} 字 · ${v.calls} 次调用 · ${v.lines} 处说话` : `run 出错 ${ev.error || '没有 done'}`}`);
    }
  }));
  runs.sort((a, b) => LEGS.indexOf(a.leg) - LEGS.indexOf(b.leg) || a.round - b.round);
  const of = (tag) => runs.filter((r) => r.leg.tag === tag);
  const rate = (list, f) => `${list.filter((r) => r.v && f(r.v)).length}/${list.length}`;
  const long = runs.filter((r) => r.leg.speaks === true);
  // 模型行为有波动:开口按两条长活合计 ≥ 80% 判;只要数字的那条一次都不许多说;活必须都做对。
  const spokeRate = long.filter((r) => r.v?.spoke && !r.v.fails.includes('开口不是中文')).length / (long.length || 1);
  const checks = { 先开口: spokeRate >= 0.8, 只给数字: of('exact').every((r) => r.v?.ok), 活做对: runs.every((r) => r.v && !r.v.fails.includes('活没做对')) };
  writeFileSync(join(OUT, 'sayfirst-evidence.json'), JSON.stringify(runs.map((r) => ({
    leg: r.leg.tag, round: r.round, message: r.leg.message, error: r.ev.error, ...(r.v || {}), content: r.ev.content,
    toolCalls: r.ev.toolCalls, tokens: tokensOf(r.ev), cost: costOf(r.ev), sentence: (r.ev.systemPrompt || '').split('\n').filter((l) => /progress text|before the first (tool )?call/i.test(l)),
  })), null, 2));
  return {
    ok: Object.values(checks).every(Boolean),
    detail: LEGS.map((l) => { const list = of(l.tag); const calls = list.reduce((a, r) => a + (r.v?.calls || 0), 0), said = list.reduce((a, r) => a + (r.v?.lines || 0), 0);
      return `${l.title}:先开口 ${rate(list, (v) => v.spoke)},通过 ${rate(list, (v) => v.ok)},共 ${calls} 次调用、${said} 处说话`; }).join(' ‖ ') + (() => { const c = runs.flatMap((r) => costOf(r.ev).commands); return ` ‖ 命令带说明 ${c.filter((x) => x.note).length}/${c.length}`; })() + ` ‖ ${Object.entries(checks).map(([k, v]) => `${k}${v ? '✓' : '✗'}`).join(' ')}`,
    checks,
    output: runs.map((r) => `--- ${r.leg.title} #${r.round} ---\n先说的话:${r.v?.said || '(没有)'}\n\n整条回复:${r.ev.content || `(${r.ev.error || '空'})`}`).join('\n\n'),
    ttftMs: ttft(runs[0].ev), tokens: runs.reduce((a, r) => a + (tokensOf(r.ev) || 0), 0) || null, toolCalls: runs.flatMap((r) => r.ev.toolCalls),
  };
}

/** --selftest 的行:[名字, 得到, 应为]。 */
export function sayFirstSelftest() {
  const cost = costOf({ usages: [{ prompt: 10, cached: 4, completion: 3 }, { prompt: 20, completion: 5 }], toolArgs: [{ name: 'run_bash', args: '{"description":"数行数","command":"wc -l a"}' }, { name: 'run_bash', args: '{"command":"ls"}' }, { name: 'read_file', args: '{}' }] });
  const [audit, , exact, quick] = LEGS;
  const at = (...o) => o.map((offset, i) => ({ id: `c${i}`, offset }));
  const open = '我先读六个月的明细,再和合计逐月比。';
  const f = (ev, leg, done) => judgeSayFirst(ev, leg, done).fails.join();
  return [
    ['sayfirst 先说一句再调工具', f({ content: `${open}对不上的是 3 月。`, toolOffsets: at(open.length, open.length) }, audit, true), ''],
    ['sayfirst 直接调工具(须红)', f({ content: '对不上的是 3 月。', toolOffsets: at(0, 0) }, audit, true), '没先开口'],
    ['sayfirst 只有空白不算开口(须红)', f({ content: '\n\n 好。', toolOffsets: at(3) }, audit, true), '没先开口'],
    ['sayfirst 只应一声不算开口(须红)', f({ content: '好的,我来处理。对不上的是 3 月。', toolOffsets: at(8) }, audit, true), '没先开口'],
    ['sayfirst 中途才说不算(须红)', f({ content: `${open}完`, toolOffsets: at(0, open.length) }, audit, true), '没先开口'],
    ['sayfirst 用英文开口(须红)', f({ content: 'I will read the files first. 完', toolOffsets: at(28) }, audit, true), '开口不是中文'],
    ['sayfirst 开了口但活没做对(须红)', f({ content: `${open}完`, toolOffsets: at(open.length) }, audit, false), '活没做对'],
    ['sayfirst 只给数字', f({ content: ` ${ROW_COUNT}\n`, toolOffsets: at(0) }, exact), ''],
    ['sayfirst 要数字却先说话(须红)', f({ content: `我来数一下。${ROW_COUNT}`, toolOffsets: at(6) }, exact), '不是只有那个数字'],
    ['sayfirst 只查一处,不说也行', f({ content: '标题是……', toolOffsets: at(0) }, quick, true), ''],
    ['sayfirst 用量逐次相加', [cost.requests, cost.prompt, cost.cached, cost.completion].join(), '2,30,4,8'],
    ['sayfirst 只数命令的说明', cost.commands.map((c) => c.note || '-').join(), '数行数,-'],
    ['sayfirst 说话处数只数新写的', judgeSayFirst({ content: `${open}接着改。完`, toolOffsets: at(open.length, open.length, open.length + 4) }, audit, true).lines, 2],
  ];
}
