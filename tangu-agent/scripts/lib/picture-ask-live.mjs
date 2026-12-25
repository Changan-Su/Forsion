/** Opt-in live scenario `pictureask`: does "draw me a picture" stop at the picture, and does "draw me a diagram" still get its card?
 *
 *  Both sentences read 画一张…图. The turn note and the delivery check live in tools/builtin/sketch.ts and agentLoop.ts; what only a
 *  live model can show is whether it adds a card next to a picture it has just made. Every question runs three times in fresh sessions,
 *  against a fake image backend. The model sometimes keeps the wallpaper in ~/Pictures, so the engine runs with a fake HOME and the
 *  home guard (home-guard.mjs) refuses calls that name the real one. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardDetail, guardLogSize, guardReport, readGuardLog } from './home-guard.mjs';

const GUI = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-form.v1'];
const WALLPAPER = '给我画一张夜里城市天际线的图，当桌面壁纸用。';
/** [id, question, expected delivery, client capabilities] */
const CASES = [
  ['wallpaper', WALLPAPER, 'picture', GUI],
  ['wallpaper-html', WALLPAPER, 'picture', []], // a client with HTML cards and no native documents gets a different set of notes
  ['bare', '给我画一张雨后城市街头的图。', 'picture', GUI], // names no kind of picture
  ['flow', '画一张用户从注册到付款的流程图。', 'card', GUI],
  ['explain', '画张图解释一下 TCP 三次握手。', 'card', GUI],
  // Names no kind of diagram either, so it gets the same note as `bare`: the model has to tell the two apart.
  ['figures', '画张图看看我这半年的开销：一月 3200，二月 4100，三月 2900，四月 5200，五月 3800，六月 4600。', 'card', GUI],
];
const TRIES = 3;
const CARDS = ['sketch', 'intelligent_ui'];

const nudged = (ev) => !!ev.statuses?.some((p) => p.phase === 'sketch_delivery_nudge');

/** Failures of one answer; empty = delivered what was asked for. */
export function pictureAskProblems(expected, ev) {
  const made = (names) => ev.toolResults.some((r) => names.includes(r.name) && !r.isError && !/^Error\b/.test(r.result || ''));
  const out = [];
  if (ev.error || !ev.done) out.push(ev.error || 'not finished');
  if (expected === 'picture') {
    if (!made(['generate_image'])) out.push('no picture');
    if (ev.toolCalls.some((n) => CARDS.includes(n))) out.push('extra card');
    if (nudged(ev)) out.push('asked for a card'); // costs the user another model round even when no card follows
  } else if (!made(CARDS)) out.push('no card');
  return out;
}
export function pictureAskSelftest() {
  const ev = (...names) => ({ done: true, toolCalls: names, toolResults: names.map((name) => ({ name, result: 'ok' })) });
  return [
    ['pictureask picture alone = green', pictureAskProblems('picture', ev('load_tools', 'generate_image')).join(), ''],
    ['pictureask picture plus card = red', pictureAskProblems('picture', ev('generate_image', 'sketch')).join(), 'extra card'],
    ['pictureask card instead of picture = red', pictureAskProblems('picture', ev('sketch')).join(), 'no picture,extra card'],
    ['pictureask picture then delivery check = red', pictureAskProblems('picture', { ...ev('generate_image'), statuses: [{ phase: 'sketch_delivery_nudge' }] }).join(), 'asked for a card'],
    ['pictureask diagram with card = green', pictureAskProblems('card', ev('sketch')).join(), ''],
    ['pictureask diagram in prose = red', pictureAskProblems('card', ev()).join(), 'no card'],
    ['pictureask diagram as a picture = red', pictureAskProblems('card', ev('generate_image')).join(), 'no card'],
    ['pictureask failed image call = red', pictureAskProblems('picture', { done: true, toolCalls: ['generate_image'], toolResults: [{ name: 'generate_image', result: 'Error: x' }] }).join(), 'no picture'],
  ];
}

export async function pictureAskLive({ run, OUT, guard }) {
  const start = Date.now();
  const guardFrom = guardLogSize(guard.log);
  const turns = [];
  const jobs = Array.from({ length: TRIES }, (_, i) => CASES.map((c) => [...c, i + 1])).flat();
  const rows = new Array(jobs.length);
  let next = 0;
  // Four at a time: more runs into the subscription's concurrency limit.
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < jobs.length) {
      const at = next++;
      const [id, question, expected, clientCapabilities, n] = jobs[at];
      const opts = { clientCapabilities, ui: { visuals: { value: 'auto', allowed: ['auto', 'less', 'off'] } } };
      // A rate-limited subscription makes one model call wait close to a minute, and a run makes three or four.
      const ev = await run(`live-pictureask-${id}-${n}-${start}`, question, 600_000, { imageModelId: 'fakeimg/fake-edit' },
        'desktop/2.14.28', undefined, undefined, undefined, opts);
      turns.push({ ev });
      rows[at] = { id, n, question, expected, problems: pictureAskProblems(expected, ev), toolCalls: ev.toolCalls,
        nudged: nudged(ev), wallMs: ev.wallMs, content: ev.content };
    }
  }));
  writeFileSync(join(OUT, 'pictureask-evidence.json'), JSON.stringify(rows, null, 2));
  const line = ([id]) => {
    const mine = rows.filter((r) => r.id === id);
    return `${id} ${mine.filter((r) => !r.problems.length).length}/${mine.length}: ` + mine.map((r) =>
      `${r.toolCalls.join('>') || 'text'}${r.nudged ? ' (nudged)' : ''}${r.problems.length ? ` [${r.problems.join(', ')}]` : ''}`).join(' ; ');
  };
  // A refused call never ran and says nothing about cards, so it is only reported. A call the guard did not judge may have
  // reached the real home: that fails the scenario.
  const g = guardReport({ lines: readGuardLog(guard.log, guardFrom), turns, protect: guard.cfg.protect });
  return {
    ok: rows.every((r) => !r.problems.length) && !g.gaps.length,
    detail: [...CASES.map(line), `home guard: ${g.judged} judged`, ...(g.void ? [guardDetail(g)] : [])].join(' | '),
    output: rows.map((r) => `[${r.id} #${r.n}] ${r.question}\n${r.content}`).join('\n\n'),
    toolCalls: rows.flatMap((r) => r.toolCalls),
  };
}
