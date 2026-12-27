/**
 * musequota:后台额度用完、恢复之后的那一轮补跑。真 standalone 引擎 × 真模型。
 *
 * 真把额度烧光没法重复跑,所以只种「已经发生过」的部分,往后全走真引擎:
 *   两轮因额度失败的后台周期(20 小时前、19 小时前;报错里写的恢复时刻是 5 分钟前),各自带着规则:
 *     HALF  归档发票 —— 那一轮调用过工具,应当列为「做到一半」,不重做;
 *     OWED  给罗勒浇水(一周一次)—— 一个工具都没调用,应当退回并补上;
 *     STALE 看到某个活动 —— 同样没调用工具,但晚了 20 小时,不补。
 * 打开 Muse 后,引擎要自己认出这次停摆、退回、起一轮补跑、写结果信。
 * 判(读库,不看模型怎么说):
 *   ① 补跑那一轮 done,只带 OWED;HALF 的标记没被退回;
 *   ② 模型真的处理了 OWED(待办或私聊里出现罗勒);
 *   ③ 模型没碰 HALF、没提 STALE(写类工具的参数里没有发票和 Figma);
 *   ④ 结果信未读,三件各在各的那一行。
 * 新 home 单独跑(`--only musequota`)。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const HOUR = 3_600_000;
const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** 只看不改的工具:参数里出现事项名不算动手。 */
const READS = /^(read_|list_|get_|search|grep|glob|inbox_read|recall|set_chat_starters|set_automation_suggestions)/;

export async function museQuotaLive({ api, home, MODEL, MUSE_MODE, until, sleep, museLogTail }) {
  if (!(await until(() => existsSync(join(home, 'agents', 'muse', 'config.toml')), 30_000, 500))) return { ok: false, detail: '30s 内没播种出 Muse(agents/muse/config.toml)' };
  const status = () => api('/agent/special/muse/status').then((x) => (x && typeof x.status === 'object' ? x.status : x));
  const dm = await api('/agent/solo/agent/muse/open', { method: 'POST', body: '{}' });
  const dmId = dm?.session?.id || dm?.sessionId || dm?.id;
  // 每周装备巡检会抢这一轮的注意力,跟这里要看的无关
  writeFileSync(join(home, 'agents', 'muse', '.seeded-loadout-review-v1'), 'live');
  // 引擎起来 15 秒后的首次巡检先算停摆、后读开关:种子和开关正好落在它中间,这次巡检就会当没停摆起一轮。等它过去再种
  await sleep(20_000);
  const now = Date.now();
  const firedAt = [now - 20 * HOUR, now - 19 * HOUR].map((ms) => new Date(ms).toISOString());
  const createdAt = new Date(now - 30 * 24 * HOUR).toISOString();
  const rule = (id, desc, cond, fired) => ({ id, desc, cond, cooldownHours: 0, lastFiredAt: fired, enabled: true, createdAt });
  const HALF = rule('w-half', '把上周的发票归档到 invoices.md', { type: 'every', interval: '7d' }, firedAt[0]);
  const OWED = rule('w-owed', '每周提醒我给阳台的罗勒浇水', { type: 'every', interval: '7d' }, firedAt[1]);
  const STALE = rule('w-stale', '打开 Figma 时提醒我先伸展一下', { type: 'event_seen', match: 'Figma' }, firedAt[1]);
  const rulesFile = join(home, 'agents', 'muse', 'triggers.json');
  writeFileSync(rulesFile, JSON.stringify([HALF, OWED, STALE], null, 2));

  const carry = (list, at) => ({
    firedAt: at, skipped: [], entries: {},
    items: list.map((t) => ({ kind: 'rule', id: t.id, epoch: JSON.stringify([t.createdAt, t.cond]), name: t.desc, dueAt: Date.parse(at), lasting: t.cond.type === 'every' })),
    rules: Object.fromEntries(list.map((t) => [t.id, { epoch: JSON.stringify([t.createdAt, t.cond]), enabled: true, lastFiredAt: null }])),
  });
  const error = `The usage limit has been reached (resets in ~20 h, at ${new Date(now - 5 * 60_000).toISOString()})`;
  const { default: Database } = await import('better-sqlite3');
  const open = (readonly) => { const db = new Database(join(home, 'state.db'), { readonly, fileMustExist: true }); db.pragma('busy_timeout = 5000'); return db; };
  {
    const db = open(false);
    try {
      const userId = db.prepare('SELECT user_id FROM chat_sessions WHERE id = ?').get(dmId)?.user_id;
      if (!userId) return { ok: false, detail: 'Muse 私聊没有 user_id,种不了失败的周期' };
      for (const [i, list] of [[HALF], [OWED, STALE]].entries()) {
        const [sid, rid, at] = [randomUUID(), randomUUID(), Date.parse(firedAt[i])];
        db.prepare("INSERT INTO chat_sessions (id, user_id, title, model_id, kind, created_at, updated_at) VALUES (?, ?, 'Muse', ?, 'muse', ?, ?)").run(sid, userId, MODEL, utc(at), utc(at));
        db.prepare("INSERT INTO agent_runs (id, session_id, user_id, app_id, model_id, status, input, error, created_at, updated_at) VALUES (?, ?, ?, 'tangu', ?, 'failed', ?, ?, ?, ?)")
          .run(rid, sid, userId, MODEL, JSON.stringify({ message: 'Start this round.', background: 'muse', museTrigger: `trigger:${list[0].desc}`, museCarry: carry(list, firedAt[i]) }), error, utc(at), utc(at + 20_000));
        if (i === 0) db.prepare("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 1, 'tool_call', ?)").run(rid, JSON.stringify({ id: 'c1', name: 'write_file', arguments: '{"path":"invoices.md"}' }));
      }
    } finally { db.close(); }
  }

  await api('/agent/special/config', { method: 'POST', body: JSON.stringify({ muse: { enabled: true, modelId: MODEL, mode: MUSE_MODE, heartbeatMinutes: 60, supervisorPollMinutes: 1, maxIterationsPerCycle: 14, maxRestartsPerWindow: 3, notify: 'immediate' } }) });
  try {
    const find = () => {
      const db = open(true);
      try {
        const rows = db.prepare(`SELECT r.id, r.status, r.error, r.input FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id WHERE s.kind = 'muse' AND r.created_at >= ? ORDER BY r.created_at`).all(utc(now - 5000));
        return rows.map((r) => ({ ...r, input: JSON.parse(r.input) }));
      } finally { db.close(); }
    };
    const run = await until(() => find().find((r) => ['done', 'failed', 'cancelled'].includes(r.status)) || null, 720_000, 4000);
    if (!run) return { ok: false, detail: `补跑 720s 没收尾;[muse] 日志:${museLogTail() || '(无)'}` };
    if (run.status !== 'done') return { ok: false, detail: `补跑没跑成:${run.error}` };
    const letterOf = () => { const db = open(true); try { return db.prepare("SELECT title, body, body_en, read_at FROM inbox_messages WHERE sender_id = 'muse' AND thread LIKE '%quota-pause%'").all(); } finally { db.close(); } };
    await until(() => letterOf().length || null, 90_000, 2000);
    await sleep(1000);

    const letters = letterOf();
    let calls;
    {
      const db = open(true);
      try {
        calls = db.prepare("SELECT payload FROM agent_run_events WHERE run_id = ? AND type = 'tool_call' ORDER BY seq").all(run.id).map((x) => JSON.parse(x.payload)).map((p) => ({ name: String(p.name), args: typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.arguments ?? '') }));
      } finally { db.close(); }
    }
    const acts = calls.filter((c) => !READS.test(c.name));
    const touches = (re) => acts.filter((c) => re.test(c.args)).map((c) => c.name);
    const taken = (run.input.museCarry?.items ?? []).map((i) => i.id);
    const after = JSON.parse(readFileSync(rulesFile, 'utf8'));
    const halfKept = after.find((t) => t.id === 'w-half')?.lastFiredAt === firedAt[0];
    const body = letters[0]?.body || '';
    const line = (k) => body.split('\n').find((l) => l.includes(k)) || '';
    const checks = {
      '补跑只带该补的': run.input.museTrigger === 'catchup' && JSON.stringify(taken) === '["w-owed"]' && halfKept,
      '补上了该补的': touches(/罗勒|basil/i).length > 0,
      '没重做做到一半的': touches(/发票|invoice/i).length === 0,
      '没提过时的': touches(/figma|伸展/i).length === 0,
      '结果信一封、未读、三件各归各行': letters.length === 1 && !letters[0].read_at && /补上 1 件/.test(line('罗勒')) && /没补 1 件/.test(line('Figma')) && /做到一半 1 件/.test(line('发票')),
    };
    return {
      ok: Object.values(checks).every(Boolean),
      detail: `${Object.entries(checks).map(([k, v]) => `${k}${v ? '' : ' ← 红'}`).join(';')};工具:${calls.map((c) => c.name).join(',') || '无'}`,
      output: [`=== 补跑简报 ===\n${String(run.input.ephemeralHint || '')}`, `=== 工具调用 ===\n${calls.map((c) => `${c.name} ${c.args.slice(0, 800)}`).join('\n')}`, `=== 信 ===\n${letters.map((l) => `${l.title}\n${l.body}\n---\n${l.body_en}`).join('\n')}`].join('\n\n'),
      status: await status(),
    };
  } finally {
    await api('/agent/special/config', { method: 'POST', body: JSON.stringify({ muse: { enabled: false } }) }).catch(() => {});
  }
}
