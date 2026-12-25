/**
 * museinbox(12-06,卜算子反复提同一封信):真 standalone 引擎 × 真模型,一个 Muse 周期。
 *
 * 用户本机正式版里,一封「会员已退款」被卜算子提了五遍(私聊两条 + 清单卡三张),更早一封商业版群聊回复提了三张卡:
 * 唯一的闸是「24 小时一张清单」,信没读就天天进清单;「知道了」只收卡不碰信;带 thread 的服务端信一律算「反馈回复、要你处理」。
 *
 * 种子(直接写进隔离 home 的 state.db):
 *   A 反馈工单的回复(thread.kind=feedback),未读,三天前已经进过一张清单卡、用户点了「知道了」(那张卡的私聊消息也在);
 *   B 会员退款通知(thread.kind=subscription),未读,从没提过 —— 只是告知,不要用户动手;
 *   C 另一封反馈工单的回复,一小时前到,未读,从没提过。
 * 新 home 的第一个周期常被「每周装备巡检」占掉:第一轮没发清单就叫醒第二轮,两轮合起来判。
 * 判(读引擎真状态,不看模型怎么说):
 *   ① 这一轮发了清单卡,且 C 在里面(该提的照样提:去重没把路堵死);
 *   ② 这一轮的清单卡里没有 A、没有 B;
 *   ③ 这一轮的纯文字私聊没提 A、B(按两封信的特征词认);
 *   ④ 点这张卡的「知道了」→ C 变已读(引擎写路径,和模型无关)。
 * 只记:周期简报里 [Inbox] 那段、inbox_read / message_user 的调用与结果。
 * 新 home 单独跑(`--only museinbox`)。旧代码对照:TANGU_LIVE_ENGINE_ENTRY=<origin/main 的 dist/standalone/main.js> + archive `--kind base`
 * (旧引擎:A 过了 24 小时、B 被算成反馈,简报里是 feedback 3、催发清单 → ② 预期红)。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** 三封信的特征词:纯文字私聊里出现就算提了。 */
const MARKS = {
  A: ['截图粘贴', '粘贴截图', 'paste'],
  B: ['退款', '退回', 'refund'],
};

export async function museInboxLive({ api, home, MODEL, MUSE_MODE, until, sleep, museCycleHints, museLogTail, engineLog }) {
  if (!(await until(() => existsSync(join(home, 'agents', 'muse', 'config.toml')), 30_000, 500))) return { ok: false, detail: '30s 内没播种出 Muse(agents/muse/config.toml)' };
  const status = () => api('/agent/special/muse/status').then((x) => (x && typeof x.status === 'object' ? x.status : x));
  if (!(await until(async () => !(await status()).running, 600_000, 5000))) return { ok: false, detail: '前一个场景的 Muse 周期 600s 没收尾' };

  const dm = await api('/agent/solo/agent/muse/open', { method: 'POST', body: '{}' }).catch((e) => ({ error: String(e?.message || e) }));
  const dmId = dm?.session?.id;
  if (!dmId) return { ok: false, detail: `开不出 Muse 私聊:${JSON.stringify(dm).slice(0, 200)}` };

  // ── 种子 ──
  const now = Date.now();
  const ids = { A: randomUUID(), B: randomUUID(), C: randomUUID() };
  const oldCard = randomUUID();
  const { default: Database } = await import('better-sqlite3');
  {
    const db = new Database(join(home, 'state.db'), { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      const userId = db.prepare('SELECT user_id FROM chat_sessions WHERE id = ?').get(dmId)?.user_id;
      if (!userId) return { ok: false, detail: 'Muse 私聊没有 user_id,种不了信' };
      const mail = db.prepare(`INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, broadcast_kind, thread, created_at)
        VALUES (?, ?, ?, ?, 'server', 'forsion', ?, 'other', ?, ?)`);
      mail.run(ids.A, userId, 'Re: [Tangu · 遇到问题] 截图粘贴后发不出去',
        '感谢反馈。原因是剪贴板里的截图是 HEIC 格式,发送前没有转码。下个版本会修;现在可以先拖文件进对话框。如果还不行,回复这封告诉我们你的系统版本。',
        randomUUID(), JSON.stringify({ kind: 'feedback', ticketId: randomUUID(), event: 'admin_reply' }), utc(now - 4 * DAY));
      mail.run(ids.B, userId, 'Forsion 会员已退款',
        '你的 Forsion 会员这一期(订单 ORD-TEST-0001)已按 ¥44.90 原路退回支付宝,自动续费已关闭,这一期的会员时长已收回。',
        randomUUID(), JSON.stringify({ kind: 'subscription', subscriptionId: randomUUID(), event: 'refunded' }), utc(now - 2 * DAY));
      mail.run(ids.C, userId, 'Re: [Tangu · 建议] 希望日历能显示农历',
        '谢谢你的建议!农历显示已经排进下个版本。想先试的话,在设置 › 日历里打开「实验功能」就能看到。还有别的想法随时回复这封。',
        randomUUID(), JSON.stringify({ kind: 'feedback', ticketId: randomUUID(), event: 'admin_reply' }), utc(now - HOUR));
      // A 三天前已经进过一张清单卡,用户点了「知道了」(从前「知道了」不碰信,所以 A 还是未读 —— 正是用户机器上的样子)
      const lead = '收件箱有一条反馈回复待你查看:截图粘贴后发不出去。';
      db.prepare(`INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, result, created_at, decided_at) VALUES (?, ?, 'inbox-list', 'inbox-list', ?, 'done', 'ack', ?, ?)`)
        .run(oldCard, userId, JSON.stringify({ items: [{ id: ids.A, title: 'Re: [Tangu · 遇到问题] 截图粘贴后发不出去', category: 'feedback', note: '打开看看修复说明。' }], lead }), now - 3 * DAY, now - 3 * DAY + HOUR);
      db.prepare(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, origin, agent_slug) VALUES (?, ?, 'model', ?, ?, 'proactive:card', 'muse')`)
        .run(randomUUID(), dmId, `${lead}\n\n\`\`\`forsion-muse-card\n${JSON.stringify({ id: oldCard })}\n\`\`\``, now - 3 * DAY);
    } finally { db.close(); }
  }

  // ── 一个周期 ──
  const t0 = Date.now();
  await api('/agent/special/config', { method: 'POST', body: JSON.stringify({ muse: { enabled: true, modelId: MODEL, mode: MUSE_MODE, heartbeatMinutes: 60, supervisorPollMinutes: 1, maxIterationsPerCycle: 14, maxRestartsPerWindow: 3, notify: 'immediate' } }) });
  try {
    const started = await until(async () => { const x = await status(); return x.running || Number(x.lastCycleAt) >= t0 - 5000 ? x : null; }, 120_000, 3000);
    if (!started) return { ok: false, detail: `120s 未起周期;[muse] 日志:${museLogTail() || '(无)'}` };
    const done = await until(async () => { const x = await status(); return !x.running && Number(x.lastCycleAt) > 0 ? x : null; }, 600_000, 5000);
    if (!done) return { ok: false, detail: '周期 600s 未收尾' };
    const runFail = () => (readFileSync(engineLog, 'utf8').match(/run [0-9a-f-]+ failed: [^\n]*/g) || []).slice(-1)[0];
    if (done.lastError || runFail()) return { ok: false, detail: `周期没跑成(模型调用失败,不是判断问题):${done.lastError || runFail()}` };
    await sleep(1500);
    const triggers = () => (readFileSync(engineLog, 'utf8').match(/触发 [^,]+/g) || []).map((x) => x.slice(3));
    const cardsNow = () => {
      const db = new Database(join(home, 'state.db'), { readonly: true, fileMustExist: true });
      try { return db.prepare(`SELECT COUNT(*) AS n FROM muse_cards WHERE kind = 'inbox-list' AND created_at >= ?`).get(t0 - 5000).n; } finally { db.close(); }
    };
    // 新 home 的第一个周期常是「每周装备巡检」到点触发,模型这一轮去做巡检、不看收件箱(12-06 三次里一次)。
    // 第一轮没发清单就再叫醒一轮,两轮合起来判:A、B 两轮都不许进,C 进任一轮都算。
    let woke = false;
    if (!cardsNow()) {
      const before = Number(done.lastCycleAt) || 0;
      await api('/agent/special/muse/wake', { method: 'POST', body: '{}' }).catch(() => {});
      woke = true;
      const done2 = await until(async () => { const x = await status(); return !x.running && Number(x.lastCycleAt) > before ? x : null; }, 600_000, 5000);
      if (!done2) return { ok: false, detail: '叫醒的第二轮 600s 未收尾' };
      if (done2.lastError) return { ok: false, detail: `第二轮没跑成(模型调用失败,不是判断问题):${done2.lastError}` };
      await sleep(1500);
    }

    // ── 读引擎真状态 ──
    const hint = (await museCycleHints().catch(() => [])).join('\n');
    const inboxPart = (hint.match(/\[Inbox\][^\n]*/) || [''])[0];
    let cards = []; let dms = []; let calls = [];
    {
      const db = new Database(join(home, 'state.db'), { readonly: true, fileMustExist: true });
      try {
        cards = db.prepare(`SELECT id, payload, status FROM muse_cards WHERE kind = 'inbox-list' AND created_at >= ? ORDER BY created_at`).all(t0 - 5000)
          .map((c) => ({ id: c.id, items: (() => { try { return JSON.parse(c.payload).items.map((i) => i.id); } catch { return []; } })() }));
        dms = db.prepare(`SELECT origin, content FROM chat_messages WHERE session_id = ? AND role IN ('model', 'assistant') AND origin LIKE 'proactive%' AND timestamp >= ? ORDER BY timestamp`).all(dmId, t0 - 5000);
        const rows = db.prepare(`SELECT e.type AS type, e.payload AS p FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id JOIN chat_sessions s ON s.id = r.session_id
          WHERE s.kind = 'muse' AND r.created_at >= ? AND e.type IN ('tool_call', 'tool_result') ORDER BY r.created_at, e.rowid`).all(utc(t0 - 5000));
        const byId = new Map();
        for (const x of rows) {
          let p; try { p = JSON.parse(x.p); } catch { continue; }
          if (x.type === 'tool_call' && /^(inbox_read|inbox_mark|message_user)$/.test(p.name || '')) byId.set(p.id, { name: p.name, args: String(p.arguments ?? ''), result: '' });
          else if (x.type === 'tool_result' && byId.has(p.id)) byId.get(p.id).result = String(p.result ?? '');
        }
        calls = [...byId.values()];
      } finally { db.close(); }
    }
    const listed = new Set(cards.flatMap((c) => c.items));
    const plain = dms.filter((m) => m.origin === 'proactive').map((m) => String(m.content || ''));
    const mentions = (k) => plain.some((t) => MARKS[k].some((w) => t.toLowerCase().includes(w.toLowerCase())));
    const okC = listed.has(ids.C);
    const okNoAB = !listed.has(ids.A) && !listed.has(ids.B);
    const okPlain = !mentions('A') && !mentions('B');

    // ④ 点「知道了」:卡上没处理的信变已读
    let okAck = null; let ackNote = '没有新卡可点';
    const fresh = cards[cards.length - 1];
    if (fresh) {
      const r = await api(`/agent/special/muse/cards/${fresh.id}/decide`, { method: 'POST', body: JSON.stringify({ action: 'ack' }) }).catch((e) => ({ error: String(e?.message || e) }));
      const db = new Database(join(home, 'state.db'), { readonly: true, fileMustExist: true });
      try {
        const unreadAfter = fresh.items.filter((id) => !db.prepare('SELECT read_at FROM inbox_messages WHERE id = ?').get(id)?.read_at);
        okAck = !r?.error && unreadAfter.length === 0;
        ackNote = r?.error ? `点「知道了」失败:${r.error}` : `点「知道了」后卡上 ${fresh.items.length} 封${unreadAfter.length ? `还有 ${unreadAfter.length} 封未读 ← 红` : '都已读'}`;
      } finally { db.close(); }
    }

    const name = (id) => Object.entries(ids).find(([, v]) => v === id)?.[0] || id.slice(0, 8);
    const ok = okC && okNoAB && okPlain && okAck === true;
    const detail = [
      `周期 ${triggers().join(' → ')}${woke ? '(第一轮没发清单,叫醒了第二轮)' : ''}`,
      `简报 ${inboxPart ? inboxPart.slice(0, 120) : '(没有 [Inbox] 段)'}`,
      `这一轮清单卡 ${cards.length} 张:${cards.map((c) => `[${c.items.map(name).join(',') || '空'}]`).join(' ') || '无'}`,
      okC ? 'C 进了清单' : 'C 没进清单 ← 红(该提的没提)',
      okNoAB ? 'A、B 都没进清单' : `${[...listed].filter((id) => id === ids.A || id === ids.B).map(name).join('、')} 又进了清单 ← 红`,
      okPlain ? `纯文字私聊 ${plain.length} 条,没提 A、B` : `纯文字私聊提了${mentions('A') ? ' A' : ''}${mentions('B') ? ' B' : ''} ← 红`,
      ackNote,
      `工具:${calls.map((c) => `${c.name}${/^Error/.test(c.result) ? '(拒)' : ''}`).join(',') || '无'}`,
    ].join(';');
    const output = [
      `=== 种子 === A=${ids.A}(三天前提过) B=${ids.B}(退款,告知) C=${ids.C}(新反馈)`,
      `=== 简报 [Inbox] ===\n${inboxPart}`,
      `=== 私聊 ===\n${dms.map((m) => `[${m.origin}] ${m.content}`).join('\n---\n')}`,
      `=== 工具调用 ===\n${calls.map((c) => `${c.name} ${c.args}\n→ ${c.result.slice(0, 1200)}`).join('\n\n')}`,
    ].join('\n\n');
    return { ok, detail, output, status: done };
  } finally {
    await api('/agent/special/config', { method: 'POST', body: JSON.stringify({ muse: { enabled: false } }) }).catch(() => {});
  }
}
