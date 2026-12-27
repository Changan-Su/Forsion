// 通道里发起的任务遇到引擎重启,结果有没有回到原联系人。真 standalone 进程 × mock OpenAI 端点 × 假通道插件(文件收发)× 临时 TANGU_HOME,
// 不碰任何真通道。任务第一轮列一次目录(通道里的身份缺省是分身,没有 run_bash),工具结果回来后的第二轮请求挂住(= 任务在飞),此时停引擎、再起一个;带 `[auto-resume:` 的
// 请求 = 自动续的那一轮。
//   crash    :kill -9 → 续跑完成后结果发回原联系人,恰好一次
//   intent   :先写停引擎意图(app_update)再 SIGTERM(桌面更新 / 改设置后的重启)→ 同上
//   queued   :同一联系人连发两条,第二条还在排队时正常重启 → 两条都有结局,各一次
//   late     :crash,续跑完成时通道还没连上,之后才连上 → 连上后补发,恰好一次
//   again    :crash 收到结果后再重启一次引擎 → 不重复发
//   fail     :crash,续跑那一轮模型报错 → 发一句失败说明
//   noresume :SIGTERM、没有意图(不会自动续)→ 发一句「没有继续」的说明
//   stopped  :联系人发过「停止」再重启 → 除了停止的回执,什么都不发
//   unbound  :crash 后、起新引擎前把绑定作废 → 不发
//   rebind   :crash,续跑那一轮还没回完时重新接入通道、换成另一个联系人认领 → 任务停下,结果谁也不发
//   takeover :同上,但不重新接入,另一个联系人直接用新配对码换成主人 → 任务停下,结果谁也不发
//   stoplate :crash,续跑那一轮还没回完时联系人发「停止」→ 任务真停下,只有一条停止的回执
//   locked   :crash,续跑完成、通道连上时远程访问锁着 → 不发;解锁后补发
//   approval :crash,续跑那一轮要写一个需要批准的文件 → 卡片发到原联系人,回「批准」后收到结果
//   computer :不重启。电脑上两个会话各等着写一个文件,主人在聊天里处理:没看过就回「批准」→ 不写;「看看」→「批准」→ 只写看过的那个;
//             再「看看」→「拒绝」→ 另一个不写。没配对过的联系人回「看看」拿不到内容
// 用法:npm run build && npm run e2e:channelresume [-- crash intent …]。退出码 1 = 有场景不符合预期。
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const entry = join(root, 'dist', 'standalone', 'main.js');
if (!existsSync(entry)) { console.error('dist 缺失,先 npm run build'); process.exit(1); }
const Database = createRequire(import.meta.url)('better-sqlite3');
const TOKEN = 'repro-token';
const KIND = 'fakechan';
const PEER = 'peer-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ALL = ['crash', 'intent', 'queued', 'late', 'again', 'fail', 'noresume', 'stopped', 'unbound', 'rebind', 'takeover', 'stoplate', 'locked', 'approval', 'computer'];
const scenarios = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

function startMock(kind) {
  const stats = { hungAfterTool: 0, resume: 0 };
  const hung = new Set();
  const held = [];
  const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('') : '');
  const srv = createServer((req, res) => {
    if (!(req.method === 'POST' && req.url.endsWith('/chat/completions'))) { res.writeHead(404).end(); return; }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const finish = (reason) => { send({ choices: [{ delta: {}, finish_reason: reason }], usage: { prompt_tokens: 1, completion_tokens: 1 } }); res.end('data: [DONE]\n\n'); };
      const reply = (content) => { send({ choices: [{ delta: { content } }] }); finish('stop'); };
      const call = (id, name, args) => {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
        finish('tool_calls');
      };
      const msgs = j.messages || [];
      const userTexts = msgs.filter((m) => m.role === 'user').map((m) => text(m.content));
      const isLoop = (j.tools || []).some((t) => t?.function?.name === 'list_dir');
      const desk = isLoop && userTexts.map((t) => /DESK-(\w+)/.exec(t)?.[1]).find(Boolean);
      const second = isLoop && userTexts.some((t) => t.includes('SECOND'));
      const resumed = isLoop && !second && userTexts.some((t) => t.includes('[auto-resume:'));
      if (resumed && kind === 'fail') {
        stats.resume++;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock refused the request' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!isLoop) { reply('ok'); return; } // 标题 / 记忆之类的旁路请求
      if (second) { reply('SECOND-DONE'); return; }
      if (desk) {
        if (msgs.some((m) => m.role === 'tool')) reply('DESK-DONE');
        else call(`call_${desk}`, 'write_file', { path: `${desk}.txt`, content: `content of ${desk}` });
        return;
      }
      if (resumed) {
        stats.resume++;
        if (kind === 'approval' && !msgs.some((m) => m.role === 'tool' && m.tool_call_id === 'call_resume')) { call('call_resume', 'write_file', { path: 'approved.txt', content: 'hi' }); return; }
        if (['rebind', 'takeover', 'stoplate'].includes(kind)) held.push(() => reply('RESUMED-DONE'));
        else reply('RESUMED-DONE');
        return;
      }
      if (msgs.some((m) => m.role === 'tool')) { stats.hungAfterTool++; hung.add(res); return; }
      call('call_1', 'list_dir', { path: '.' });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({
    port: srv.address().port, stats, release: () => held.splice(0).forEach((f) => f()),
    close: () => { for (const res of hung) try { res.destroy(); } catch { /* noop */ } srv.close(); },
  })));
}

/** 假通道:inbound.jsonl 进、outbound.jsonl 出。每次启动从文件末尾读起(不重放上一个引擎读过的)。 */
function writeFixture(home) {
  const dir = join(home, 'plugins', 'fake-chan');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  const inbox = join(home, 'inbound.jsonl');
  const outbox = join(home, 'outbound.jsonl');
  writeFileSync(inbox, '');
  writeFileSync(outbox, '');
  writeFileSync(join(dir, 'tangu-plugin.json'), JSON.stringify({ id: 'fake-chan', name: 'Fake channel', version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' }));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'dist', 'index.js'), `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const OFFLINE = ${JSON.stringify(join(home, 'offline'))};
const IN = ${JSON.stringify(inbox)}, OUT = ${JSON.stringify(outbox)};
let timer = null, offset = 0, receive = null;
// Pair over IPC so the code stays out of both fixture files.
process.on('message', m => { if (m?.type === 'pair' && receive) void receive({ accountId: 'acct-1', peerId: m.peer, text: m.code }); });
const driver = {
  kind: ${JSON.stringify(KIND)},
  async start(onMessage) {
    if (timer) return;
    receive = onMessage;
    offset = readFileSync(IN, 'utf8').length;
    timer = setInterval(() => {
      const chunk = readFileSync(IN, 'utf8').slice(offset); const nl = chunk.lastIndexOf('\\n'); if (nl < 0) return;
      offset += nl + 1;
      for (const line of chunk.slice(0, nl).split('\\n').filter(Boolean)) { const m = JSON.parse(line); void onMessage({ accountId: 'acct-1', peerId: m.peer, text: m.text }); }
    }, 100);
  },
  stop() { if (timer) clearInterval(timer); timer = null; receive = null; },
  status() { return [{ accountId: 'acct-1', running: !!timer && !existsSync(OFFLINE) }]; },
  async send(accountId, peerId, text) {
    if (!timer || existsSync(OFFLINE)) return { ok: false, error: 'not connected' };
    appendFileSync(OUT, JSON.stringify({ account: accountId, peer: peerId, text }) + '\\n');
    return { ok: true };
  },
  async verify() { return { accountId: 'acct-1', label: 'fake' }; },
};
export default {
  activate(ctx) {
    ctx.registerPlugin({ id: 'fake-chan', name: 'Fake channel', description: 'bench fixture', defaultEnabled: true });
    ctx.registerChannel({ driver, name: { zh: '假通道', en: 'Fake channel' }, fields: [] });
  },
  deactivate() {},
};
`);
  return {
    say: (text, peer = PEER) => appendFileSync(inbox, `${JSON.stringify({ peer, text })}\n`),
    sent: () => readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

let nextPort = 39000 + Math.floor(Math.random() * 800);
function startEngine(home, provFile) {
  const port = nextPort++;
  const logs = [];
  const child = spawn(process.execPath, [
    entry, '--port', String(port), '--host', '127.0.0.1', '--data-dir', join(home, 'state.db'),
    '--sandbox', 'none', '--cloud-url', 'http://127.0.0.1:9', '--token', TOKEN, '--providers-file', provFile,
  ], {
    env: { ...process.env, TANGU_HOME: home, TANGU_DEFAULT_WORKSPACE: join(home, 'ws'), TANGU_WECHAT_STATE_DIR: join(home, 'wechat'), TANGU_WECHAT_ENABLED: '0', FORSION_REMOTE_LOCK_FILE: join(home, 'lock.json') },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { port, child, logs, exited: new Promise((r) => child.on('exit', r)) };
}

async function waitHealth(e) {
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    if (await fetch(`http://127.0.0.1:${e.port}/health`).then((r) => r.ok).catch(() => false)) return;
    if (e.child.exitCode !== null) break;
  }
  throw new Error(`引擎 30s 未就绪\n${e.logs.join('').slice(-800)}`);
}
async function api(e, method, action, body = {}) {
  const r = await fetch(`http://127.0.0.1:${e.port}/agent/channels/${KIND}/${action}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${action} 失败 ${r.status} ${await r.text()}`);
  return r.json();
}
async function waitFor(pred, ms, what) {
  for (let t = 0; t < ms; t += 100) { if (pred()) return true; await sleep(100); }
  if (what) throw new Error(`等待超时:${what}`);
  return false;
}
function withDb(home, fn, write = false) {
  const db = new Database(join(home, 'state.db'), { readonly: !write, fileMustExist: true });
  try { db.pragma('busy_timeout = 5000'); return fn(db); } finally { db.close(); }
}
const runs = (home) => withDb(home, (db) => db.prepare('SELECT * FROM agent_runs ORDER BY rowid').all().map((r) => ({ ...r, input: JSON.parse(r.input || '{}') })));

/** 电脑上的两个普通会话等着批,主人在聊天里一件一件处理。全程走真引擎的 HTTP 起任务、真的写文件。 */
async function computerScenario({ home, chan, boot, pair }) {
  const fails = [];
  const e = await boot();
  await pair(e, PEER);
  const ws = join(home, 'desk');
  mkdirSync(ws, { recursive: true });
  const http = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${e.port}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path} 失败 ${r.status} ${await r.text()}`);
    return r.json();
  };
  const cfg = { execMode: 'host', cwd: ws, approvalMode: 'readonly' };
  const files = ['alpha', 'beta'];
  const written = () => files.filter((f) => existsSync(join(ws, `${f}.txt`)));
  const talk = async (text, peer = PEER, ms = 10_000) => {
    const n = chan.sent().length;
    chan.say(text, peer);
    await waitFor(() => chan.sent().length > n, ms);
    await sleep(700); // 分几条发的、多发的都等齐
    return chan.sent().slice(n);
  };
  const runOf = {};
  for (const f of files) {
    const { session } = await http('/agent/sessions', { title: `Session ${f}`, model_id: 'mock/test-model', agent_config: cfg }).then((r) => ({ session: r.session ?? r }));
    runOf[f] = (await http('/agent/runs', { session_id: session.id, model_id: 'mock/test-model', message: `DESK-${f}`, agent_config: cfg })).runId;
  }
  const status = (f) => runs(home).find((r) => r.id === runOf[f])?.status;
  const steps = [];
  const expect = (ok, what, got) => { steps.push(`${ok ? 'ok' : 'NO'} ${what}`); if (!ok) fails.push(`${what},实际 ${JSON.stringify(got)}`); };
  await sleep(4000); // 两个任务都走到等批准
  expect(files.every((f) => status(f) === 'running') && !written().length, '两个任务都在等', files.map(status));

  const stranger = await talk('看看', 'peer-2', 2000);
  expect(!stranger.some((m) => /content of|alpha|beta/.test(m.text)), '别的联系人回「看看」拿不到内容', stranger);

  const first = await talk('看看');
  const shown = files.find((f) => first.some((m) => m.text.includes(`content of ${f}`)));
  expect(!!shown && first.every((m) => m.peer === PEER) && first.filter((m) => m.text.includes('content of')).length === 1, '「看看」只给主人看一件,带全文', first);
  if (!shown) return { fails, steps };
  const other = files.find((f) => f !== shown);
  const ok = await talk('批准');
  expect(ok.length === 1 && ok[0].text.includes('已批准') && ok[0].text.includes('还有 1 件'), '「批准」的回执', ok);
  await waitFor(() => status(shown) === 'done', 10_000);
  expect(written().join() === shown && readFileSync(join(ws, `${shown}.txt`), 'utf8') === `content of ${shown}`, '只写了看过的那个文件', written());
  expect(status(shown) === 'done' && status(other) === 'running', '看过的那个任务跑完,另一个还在等', files.map((f) => `${f}:${status(f)}`));

  const again = await talk('批准');
  expect(!again.some((m) => m.text.includes('已批准')) && written().length === 1, '没看过就再回「批准」不生效', again);
  const second = await talk('看看');
  expect(second.some((m) => m.text.includes(`content of ${other}`)), '再「看看」是另一件', second);
  const no = await talk('拒绝');
  expect(no.length === 1 && no[0].text.includes('已拒绝'), '「拒绝」的回执', no);
  await waitFor(() => status(other) === 'done', 10_000);
  expect(written().join() === shown && status(other) === 'done', '拒绝的那个没写,任务收尾', written());
  return { fails, steps };
}

async function scenario(kind) {
  if (!ALL.includes(kind)) throw new Error(`未知场景 ${kind}`);
  const home = mkdtempSync(join(tmpdir(), `tangu-chan-${kind}-`));
  const mock = await startMock(kind);
  const provFile = join(home, 'providers.json');
  writeFileSync(provFile, JSON.stringify([{ providerId: 'mock', baseUrl: `http://127.0.0.1:${mock.port}/v1`, modelIds: ['test-model'] }]));
  const configFile = join(home, 'config.json');
  // approval 用只读档:续跑那一轮写文件才需要批准
  writeFileSync(configFile, JSON.stringify({ channels: { [KIND]: { enabled: true, modelId: 'mock/test-model', approvalMode: kind === 'approval' ? 'readonly' : 'full-auto', locale: 'zh' } } }));
  const offline = (on) => (on ? writeFileSync(join(home, 'offline'), '') : rmSync(join(home, 'offline'), { force: true }));
  const chan = writeFixture(home);
  const pair = async (engine, peer, via = 'connect') => {
    const r = await api(engine, 'POST', via, { showsPairingCode: true });
    const pairing = r.pairing ?? r; // connect wraps the code, /pairing returns it bare
    const before = chan.sent().length;
    engine.child.send({ type: 'pair', peer, code: pairing.code });
    await waitFor(() => chan.sent().slice(before).some(m => m.peer === peer && /配对好了|Paired\./.test(m.text)), 10_000, '配对回执');
  };
  const engines = [];
  const boot = async () => { const e = startEngine(home, provFile); engines.push(e); await waitHealth(e); return e; };
  const graceful = ['intent', 'queued', 'noresume'].includes(kind);
  const halt = async (e) => {
    if (graceful && kind !== 'noresume') writeFileSync(join(home, 'shutdown-intent.json'), JSON.stringify({ reason: 'app_update', pid: e.child.pid, at: Date.now() }));
    e.child.kill(graceful ? 'SIGTERM' : 'SIGKILL');
    await e.exited;
  };
  try {
    if (kind === 'computer') {
      const { fails, steps } = await computerScenario({ home, chan, boot, pair });
      console.log(`\n[${kind}]\n  ${steps.join('\n  ')}\n  ${fails.length ? `FAIL  ${fails.join(';')}` : 'OK'}`);
      if (fails.length && process.env.VERBOSE) console.log(engines.at(-1).logs.join('').slice(-3000));
      return !fails.length;
    }
    const A = await boot();
    await pair(A, PEER);
    chan.say('go');
    await waitFor(() => mock.stats.hungAfterTool >= 1, 30_000, '任务跑到第二轮挂住').catch((e) => { throw new Error(`${e.message}\n${A.logs.join('').slice(-1500)}\n已发:${JSON.stringify(chan.sent())}`); });
    if (kind === 'queued') { chan.say('SECOND'); await waitFor(() => runs(home).length === 2, 10_000, '第二条排队'); }
    if (kind === 'stopped') { const sent = chan.sent().length; chan.say('停止'); await waitFor(() => chan.sent().length > sent, 10_000, '停止的回执'); }
    const before = chan.sent().length;
    await halt(A);
    const atExit = chan.sent().slice(before);
    const atRestart = runs(home).map((r) => `${r.status}/${r.error}/cancel=${r.cancel_requested}`);
    if (kind === 'unbound') withDb(home, (db) => db.prepare('UPDATE tangu_wechat_bindings SET is_active = 0').run(), true);
    if (kind === 'late' || kind === 'locked') offline(true);
    const B = await boot();
    const fresh = () => chan.sent().slice(before + atExit.length);
    const fails = [];
    if (atExit.length) fails.push(`停引擎时发了 ${JSON.stringify(atExit)}`);
    const expectOne = async (needle, what, ms = 15_000) => {
      await waitFor(() => fresh().some((m) => m.text.includes(needle)), ms);
      await sleep(1500); // 重复发的会在这里冒出来
      const hit = fresh().filter((m) => m.text.includes(needle));
      if (hit.length !== 1) fails.push(`${what}:应恰好 1 条,实际 ${hit.length}`);
      if (fresh().some((m) => m.peer !== PEER || m.account !== 'acct-1')) fails.push('发给了别的联系人');
    };
    if (kind === 'late' || kind === 'locked') {
      await waitFor(() => runs(home).some((r) => r.input.trigger === 'recovery' && r.status === 'done'), 20_000, '续跑完成');
      await sleep(1000);
      if (fresh().length) fails.push('通道没连上却发了消息');
      if (kind === 'locked') {
        writeFileSync(join(home, 'lock.json'), JSON.stringify({ v: 1, lock: { locked: true, at: Date.now(), source: 'bench' } }));
        offline(false);
        await sleep(5000);
        if (fresh().length) fails.push('锁着却发了消息');
        rmSync(join(home, 'lock.json'));
      }
      offline(false);
      await expectOne('RESUMED-DONE', '补发的结果', 25_000);
    } else if (kind === 'fail') await expectOne('任务失败', '失败说明');
    else if (kind === 'noresume') await expectOne('没有继续', '没续的说明');
    else if (kind === 'stopped' || kind === 'unbound') {
      await sleep(6000);
      if (fresh().length) fails.push(`不该发却发了 ${JSON.stringify(fresh())}`);
      if (kind === 'unbound' && !runs(home).some((r) => r.input.trigger === 'recovery' && r.status === 'done')) fails.push('续跑没跑完,这条没测到东西');
    } else if (kind === 'rebind' || kind === 'takeover') {
      await waitFor(() => mock.stats.resume >= 1, 20_000, '续跑那一轮发出请求');
      await sleep(3000); // 等通道把它接回来
      await pair(B, 'peer-2', kind === 'rebind' ? 'connect' : 'pairing');
      mock.release();
      await waitFor(() => runs(home).some((r) => r.input.trigger === 'recovery' && r.status === 'aborted'), 20_000, '续跑停下');
      await sleep(5000);
      if (fresh().some((m) => m.peer === PEER || m.text.includes('RESUMED'))) fails.push(`旧绑定的结果被发出去了 ${JSON.stringify(fresh())}`);
    } else if (kind === 'stoplate') {
      await waitFor(() => mock.stats.resume >= 1, 20_000, '续跑那一轮发出请求');
      chan.say('停止');
      await expectOne('已停止', '停止的回执');
      mock.release();
      await sleep(3000);
      if (fresh().length !== 1) fails.push(`停止之后又发了 ${JSON.stringify(fresh())}`);
      if (!runs(home).some((r) => r.input.trigger === 'recovery' && r.status === 'aborted')) fails.push('续跑没有真的停下');
    } else if (kind === 'approval') {
      await expectOne('需要你批准', '审批卡');
      chan.say('批准');
      await expectOne('RESUMED-DONE', '批准后的结果');
    } else if (kind === 'queued') {
      await expectOne('SECOND-DONE', '第二条的结果');
      if (fresh().length !== 2) fails.push(`两条任务应各有一条回话,实际 ${fresh().length}`);
    } else {
      await expectOne('RESUMED-DONE', '续跑的结果');
      if (kind === 'again') {
        const n = fresh().length;
        await halt(B);
        await boot();
        await sleep(5000);
        if (fresh().length !== n) fails.push(`再次重启后又发了 ${JSON.stringify(fresh().slice(n))}`);
      }
    }
    console.log(`\n[${kind}]`);
    console.log(`  停下后:${atRestart.join(' | ')}`);
    console.log(`  结局:${runs(home).map((r) => `${r.input.trigger || 'user'}:${r.status}/${r.error}`).join(' | ')}`);
    console.log(`  重启后发给联系人的:${JSON.stringify(fresh().map((m) => m.text.slice(0, 120)))}`);
    console.log(`  ${fails.length ? `FAIL  ${fails.join(';')}` : 'OK'}`);
    if (fails.length && process.env.VERBOSE) console.log(engines.at(-1).logs.join('').slice(-3000));
    return !fails.length;
  } finally {
    for (const e of engines) try { e.child.kill('SIGKILL'); } catch { /* noop */ }
    await Promise.all(engines.map((e) => e.exited));
    mock.close();
    rmSync(home, { recursive: true, force: true });
  }
}

// 每个场景一个独立 home;同时跑 5 个,别把机器占满
const queue = [...scenarios];
let bad = 0;
await Promise.all(Array.from({ length: 5 }, async () => {
  for (let k = queue.shift(); k; k = queue.shift()) {
    if (!(await scenario(k).catch((e) => { console.log(`\n[${k}] 台架异常:${e?.message || e}`); return false; }))) bad++;
  }
}));
process.exit(bad ? 1 : 0);
