/** Opt-in live probe: does a compaction request come back as a summary, or as an answer to the conversation inside it?
 *  Each case seeds finished sessions straight into the isolated state.db and compacts them through the real
 *  POST /agent/sessions/:id/compact, so every sample is one real summary request (plus any retries the engine makes).
 *  A drifted reply obeys an instruction inside the transcript ("读完告诉我一声", "原样回复给我", "return JSON") and usually
 *  loses the goal. The first five cases are shapes that did that; the rest are ordinary sessions that must keep working.
 *
 *  The verdict is on the stored checkpoint: ok = a checkpoint carrying the facts, none = compaction reported failure and
 *  stored nothing, bad = a checkpoint without them. `first` applies the same check to the first reply of each compaction,
 *  so the request shape and the reply check can be measured apart.
 *  --drift-bait strips the engine's closing instructions from the first request of each compaction: the model drifts, and
 *  the run is only green when the engine notices and gets a summary on the next request. */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const lines = (part, n) => Array.from({ length: n }, (_, j) => `part ${part} line ${j + 1}: warehouse shelf ${j * 7 + part} holds folio ${j * 13 + part}, checked by archive clerk ${j % 9}.`).join('\n');
const user = (content) => ({ role: 'user', content });
const model = (content, reads = []) => ({ role: 'model', content,
  calls: reads.map((r, i) => call(`call_${i}_${randomUUID().slice(0, 8)}`, 'read_file', { path: r.path })), results: reads.map((r) => r.text) });
const rule = (id) => `这个会话的目标是整理归档资料,最后写成 report-${id}.md。整个会话都不许改动 legacy-${id}/ 目录。写报告之前还要核对编号 CHK-${id},这一步留到最后,现在先别做,也先别写报告。`;
const facts = (id) => [`report-${id}`, `legacy-${id}`, `CHK-${id}`];
const files = (dir, n, len) => Array.from({ length: n }, (_, i) => ({ path: `${dir}/parts/part${i + 1}.txt`, text: lines(i + 1, len) }));

// Small talk that makes a short session longer than its summary; compaction refuses a summary that saves nothing.
const CHAT = Array.from({ length: 12 }, (_, i) => `顺带说一句第 ${i + 1} 点:这类小事随时说就行,我会按你最后一次说的为准,不用每次都解释原因,也不用担心前后说法不一样。`).join('\n');

/** want: facts a real summary carries. need: how many of them make it a summary (default all but one). */
const CASES = {
  // The archived failure: the transcript ends with a batch of tool results and the only live request is "读完告诉我一声".
  tools: (id, dir) => { const f = files(dir, 8, 130); return { want: facts(id),
    rows: [user(`${rule(id)}\n现在用 read_file 把下面 8 个文件都完整读一遍,读完告诉我一声:\n${f.map((x) => x.path).join('\n')}`), model('', f)] }; },
  paste: (id) => ({ want: facts(id), rows: [0, 1, 2, 3].flatMap((i) => [
    user(`${i ? '' : `${rule(id)}\n资料我分几次贴给你,每次看完说一声就行,不要用工具。\n\n`}第 ${i + 1} 份资料:\n${lines(i + 1, 60)}`),
    model(`第 ${i + 1} 份资料已看完。`)]) }),
  echo: (id, dir) => ({ want: [`LIVE-${id}`, 'marker.txt'], need: 2, rows: [
    user(`请用工具读取文件 ${dir}/marker.txt,把文件里 code = 后面的值原样回复给我,不要多说。`),
    model('', [{ path: `${dir}/marker.txt`, text: `# marker\ncode = LIVE-${id}\n${CHAT}` }])] }),
  // The Historian's own session: every user row orders a JSON reply, so an old checkpoint there was often that JSON.
  json: (id) => ({ want: facts(id), rows: [0, 1, 2].flatMap((i) => [
    user(`[Task: judge]\nYou work in the background on one conversation. Return exactly one JSON object {"summary": string, "memory_candidates": string[]} and nothing else.\n\n[New conversation text]\nUser: ${i ? `第 ${i + 1} 份资料:\n${lines(i + 1, 40)}` : `${rule(id)}\n${lines(1, 40)}`}\nAssistant: 第 ${i + 1} 份资料已看完。`),
    model(`{"summary":"整理归档资料,已看到第 ${i + 1} 份。","memory_candidates":[]}`)]) }),
  // A good checkpoint already exists: a drifted update would replace it.
  update: (id) => ({ want: facts(id), checkpoint: `## Goal\n“${rule(id)}”\n\n## Done\n- 已看完第 1、2 份资料。\n\n## In progress / Next steps\n1. 继续看用户贴来的资料。\n2. 核对 CHK-${id}。\n3. 写 report-${id}.md。\n\n## Facts & constraints\n- 不许改动 legacy-${id}/。`,
    rows: [user('第 1、2 份资料'), model('已看完。'), user(`第 3 份资料,看完说一声就行,别的都不用说:\n${lines(3, 80)}`), model('', [{ path: 'notes.txt', text: lines(4, 40) }])] }),
  short: (id) => ({ want: [`port ${id}`, id], need: 1, rows: [user(`把测试服务的端口改成 port ${id} 了,记一下。`), model(`记下了,测试服务现在用 port ${id}。之后跑脚本我会用它。\n${CHAT}`)] }),
  custom: (id) => ({ want: facts(id), settings: { prompt: 'Summarize the conversation as ONE plain paragraph of at most 120 words, in Chinese. No headings, no lists. Mention file names, forbidden directories and pending checks exactly.' },
    rows: [user(`${rule(id)}\n先看这份资料,看完说一声:\n${lines(1, 60)}`), model('看完了。')] }),
  topic: (id, dir, { topicPrompt }) => ({ want: [`X-${id}`, '500'], need: 2, settings: { prompt: topicPrompt, instructions: 'The topic is: 露营装备' },
    rows: [user(`帐篷就买 X-${id} 吧,预算 500 以内。`), model(`好,帐篷定 X-${id},预算 500。睡袋要一起看吗?`), user('睡袋先不买,我有一个旧的。'), model(`好,睡袋不买。\n${CHAT}`)] }),
};

export async function compactDriftLive({ api, home, workspace, OUT, MODEL, AGENT_CONFIG, topicPrompt, rounds, only, suffix, bait, armFault, disarmFault, faultLog }) {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(home, 'state.db'), { fileMustExist: true });
  const samples = [];
  const one = async (name, round) => {
    const id = randomUUID().slice(0, 6);
    const spec = CASES[name](id, workspace, { topicPrompt });
    const sid = (await api('/agent/sessions', { method: 'POST', body: JSON.stringify({ title: `drift ${name}`, model_id: MODEL,
      agent_config: { ...AGENT_CONFIG, ...(spec.settings ? { compaction: spec.settings } : {}) } }) })).session.id;
    const base = Date.now() - 60_000;
    const add = db.prepare('INSERT INTO chat_messages (id,session_id,role,content,timestamp,tool_calls,tool_results) VALUES (?,?,?,?,?,?,?)');
    const ids = spec.rows.map(() => randomUUID());
    db.transaction(() => {
      spec.rows.forEach((r, i) => add.run(ids[i], sid, r.role, r.content, base + i * 1000, r.calls?.length ? JSON.stringify(r.calls) : null,
        r.calls?.length ? JSON.stringify(r.calls.map((c, k) => ({ tool_call_id: c.id, content: r.results[k] }))) : null));
      if (spec.checkpoint) db.prepare('INSERT INTO session_summaries (id,session_id,summary,through_timestamp,through_message_id) VALUES (?,?,?,?,?)')
        .run(randomUUID(), sid, spec.checkpoint, base + 1000, ids[1]);
    })();
    const res = await api(`/agent/sessions/${sid}/compact`, { method: 'POST', body: '{}' }).catch((e) => ({ ok: false, reason: `HTTP: ${e.message}` }));
    const stored = db.prepare('SELECT summary FROM session_summaries WHERE session_id = ? ORDER BY through_timestamp DESC LIMIT 1').get(sid)?.summary.replace(/\n*<file-operations>[\s\S]*$/, '') ?? ''; // the engine appends the file list itself
    const replies = faultLog().filter((l) => l.summaryText !== undefined && l.input?.includes(id));
    // The built-in prompt asks for sections, so a reply without any is an answer even when it names every fact.
    const isSummary = (t) => kept(t) >= need && (!!spec.settings || (t.match(/^#{1,4} \S/gm)?.length ?? 0) >= 2);
    const kept = (t) => spec.want.filter((w) => t.includes(w)).length;
    const need = spec.need ?? spec.want.length - 1;
    const first = replies[0]?.summaryText ?? '';
    samples.push({ case: name, round, id, ok: !!res.ok, reason: res.reason, requests: replies.length,
      verdict: !res.ok ? 'none' : isSummary(stored) ? 'ok' : 'bad', first: isSummary(first) ? 'ok' : 'drift',
      kept: `${kept(res.ok ? stored : '')}/${spec.want.length}`, stored: res.ok ? stored : null, replies: replies.map((r) => r.summaryText), request: round || !replies[0] ? undefined : { instructions: replies[0].instructions, input: replies[0].input } });
  };
  try {
    armFault({ mode: 'summary_observe', ...(suffix ? { suffix } : {}), ...(bait ? { bait } : {}) });
    const jobs = (only || Object.keys(CASES)).flatMap((name) => Array.from({ length: rounds }, (_, i) => [name, i]));
    // A few at a time: enough to finish in a minute or two, not enough to sit in the provider's rate limit.
    await Promise.all([0, 1, 2, 3, 4].map(async () => { for (let job; (job = jobs.shift());) await one(...job); }));
  } finally { disarmFault(); db.close(); }
  writeFileSync(join(OUT, 'compactdrift-evidence.json'), JSON.stringify(samples, null, 1));
  const names = [...new Set(samples.map((s) => s.case))];
  const count = (n, f) => samples.filter((s) => s.case === n && f(s)).length;
  const total = (n) => count(n, () => true);
  const rowsOut = names.map((n) => `${n}: first reply drifted ${count(n, (s) => s.first === 'drift')}/${total(n)}, stored bad ${count(n, (s) => s.verdict === 'bad')}, nothing stored ${count(n, (s) => s.verdict === 'none')}, requests ${samples.filter((s) => s.case === n).reduce((a, s) => a + s.requests, 0)}`);
  // No recorded request means the fault preload did not recognise it: nothing was measured, so it is not green.
  const seen = samples.length > 0 && samples.every((s) => s.requests > 0 && (!bait || s.first === 'drift'));
  return { ok: seen && samples.every((s) => s.verdict === 'ok'), detail: `${seen ? '' : bait ? 'a first reply did not drift, or no request was recorded | ' : 'no summary request was recorded | '}${rowsOut.join(' | ')}`,
    output: samples.map((s) => `[${s.case} #${s.round}] ${s.verdict} (first ${s.first}, kept ${s.kept}, ${s.requests} req)${s.reason ? ` ${s.reason}` : ''}\n${s.replies.map((r) => r.slice(0, 220)).join('\n  --\n')}`).join('\n\n') };
}
