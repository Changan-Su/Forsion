/**
 * 「主模型语音」通话的时延与说话方式 —— live-harness 的 `cascade` 场景
 * (方案页 docs/ToBeImproved/主模型语音方案_2026-12-20 第 2、3 节,仓根)。
 *
 * 链路照桌面通话小窗的做法走一遍,只是不经界面:
 *   say 合成的中文语音(16k PCM,100 ms 一帧按真麦克风节奏送)→ 百炼 qwen3-asr-flash-realtime 直连(server_vad,
 *   同 desktop/electron/voiceInputStream.ts)→ 定稿 → POST /agent/runs(带 ephemeral_hint,原文从
 *   desktop/frontend/src/services/voiceCascadeHint.ts 读)→ 订 /events 的 token → 产品里的切句器
 *   (desktop/frontend/src/services/speechChunker.ts,Node 直接加载)→ 第一句 POST /agent/tts。
 *
 * 量的段(口径同 realtime 场景:「最后一块话音送出」起算,和 12-19 的实测数字可比):
 *   断句等待 = speech_stopped − 话音送完;定稿 = completed − committed(及 completed − speech_stopped);
 *   起 run = POST /agent/runs 往返;首字 = 首个 token − POST 发出;第一句 = 切句器交出第一句 − POST 发出
 *   (另算「等第一个句号 / 问号」的对照);合成 = /agent/tts 往返;合计 = 话音送完 → 第一句合成到手。
 *
 * 判据(真模型,说话方式):
 *   ① 本轮 run 落库的 ephemeralHint 就是那段原文(读不到原文 → 直接红,不许不带提示白跑);
 *   ② 第一句短:≤ 30 个字;
 *   ③ 念出来的句子里没有路径 / 网址(切句器兜底之后,模型自己也不该在正文里念路径);
 *   ④ 改口:让它先列工作目录再写一首春天的短诗,第一个工具调用一出现就 steer「不对，改成写冬天的」+ expedite,
 *      插话之后念出来的部分写的是冬天、不再写春天。
 *
 * 时延门(开跑前定,12-20):合计中值 > 4.3 s(估算上沿)或合成段中值 > 1.5 s,算「和估算差得多」,先回报再往下做。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP_SERVICES = join(HERE, '..', '..', '..', 'desktop', 'frontend', 'src', 'services');

export function loadCascadeHint() {
  const src = readFileSync(join(DESKTOP_SERVICES, 'voiceCascadeHint.ts'), 'utf8');
  const m = /export const CASCADE_VOICE_HINT = `([^`]+)`/.exec(src);
  if (!m || !m[1].startsWith('Voice call:')) throw new Error('voiceCascadeHint.ts 里读不到 CASCADE_VOICE_HINT 原文(写法改了?同步本文件的正则)');
  return m[1];
}

const median = (xs) => { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const range = (xs) => { const s = xs.filter((x) => Number.isFinite(x)); return s.length ? [Math.min(...s), Math.max(...s)] : null; };
const sec = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2));
const PATHISH = /(?:^|[\s(（])(?:~|\.{1,2})?\/[\w.@-]+\/|https?:\/\/|\b[A-Za-z]:\\/;

export async function cascadeVoiceLive({ base, token, api, OUT, MODEL, AGENT_CONFIG, workspace, dash, tts, rounds = 3, runHintOf, runThinkingOf }) {
  if (process.platform !== 'darwin') return { ok: false, skipped: true, detail: '需要 macOS 的 say 合成测试语音' };
  const HINT = loadCascadeHint();
  const { createSpeechChunker } = await import(join(DESKTOP_SERVICES, 'speechChunker.ts'));
  const WS = createRequire(import.meta.url)('ws');
  const asrUrl = `wss://${new URL(dash.baseUrl).host}/api-ws/v1/realtime?model=qwen3-asr-flash-realtime`;

  // 工作目录里放几个文件,其中一个藏在三层目录里(看它念不念路径)
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(workspace, 'notes', 'meetings', '2026'), { recursive: true });
  writeFileSync(join(workspace, 'notes', 'meetings', '2026', '设计评审纪要.md'), '# 设计评审\n');
  writeFileSync(join(workspace, '采购清单.txt'), '苹果\n');
  writeFileSync(join(workspace, 'budget-2026.csv'), 'a,b\n1,2\n');

  const pcmOf = (text, name) => {
    const aiff = join(OUT, `${name}.aiff`), wav = join(OUT, `${name}.wav`);
    execFileSync('say', ['-v', 'Tingting', '-o', aiff, text]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
    return readFileSync(wav).subarray(44);
  };
  const UTTER = [
    { kind: 'greeting', text: '你好，你今天过得怎么样' },
    { kind: 'task', text: '帮我看一下工作目录里有哪些文件' },
  ].map((u) => ({ ...u, pcm: pcmOf(u.text, `cascade-${u.kind}`) }));

  /** 一段话音走听写:按 100 ms 一帧实时送,话音送完后补静音直到定稿。返回各时间戳(ms,绝对时刻)。 */
  const transcribe = (pcm) => new Promise((resolve, reject) => {
    const ws = new WS(asrUrl, { headers: { Authorization: `Bearer ${dash.apiKey}` }, handshakeTimeout: 5000 });
    const ts = { open: 0, spokeEnd: 0, speechStarted: 0, speechStopped: 0, committed: 0, completed: 0, text: '' };
    let off = 0; let pump = null; let ready = false;
    const done = (err) => { clearInterval(pump); clearTimeout(guard); try { ws.close(); } catch { /* */ } err ? reject(err) : resolve(ts); };
    const guard = setTimeout(() => done(new Error('听写 20 s 没定稿')), 20_000);
    ws.on('error', (e) => done(e));
    ws.on('open', () => { ts.open = Date.now(); ws.send(JSON.stringify({ type: 'session.update', event_id: randomUUID(), session: { input_audio_format: 'pcm', sample_rate: 16000, turn_detection: { type: 'server_vad' } } })); });
    ws.on('message', (data) => {
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      const now = Date.now();
      if (m.type === 'session.updated' && !ready) {
        ready = true;
        pump = setInterval(() => {
          let chunk;
          if (off < pcm.length) {
            chunk = pcm.subarray(off, off + 3200); off += 3200;
            if (off >= pcm.length) ts.spokeEnd = Date.now();
            if (chunk.length < 3200) chunk = Buffer.concat([chunk, Buffer.alloc(3200 - chunk.length)]);
          } else chunk = Buffer.alloc(3200);
          ws.send(JSON.stringify({ type: 'input_audio_buffer.append', event_id: randomUUID(), audio: chunk.toString('base64') }));
        }, 100);
      } else if (m.type === 'input_audio_buffer.speech_started') ts.speechStarted ||= now;
      else if (m.type === 'input_audio_buffer.speech_stopped') ts.speechStopped ||= now;
      else if (m.type === 'input_audio_buffer.committed') ts.committed ||= now;
      else if (m.type === 'conversation.item.input_audio_transcription.completed') { ts.completed = now; ts.text = String(m.transcript || ''); done(); }
      else if (m.type === 'error') done(new Error('听写报错 ' + JSON.stringify(m).slice(0, 200)));
    });
  });

  /** 起一轮 run 并订事件流,边收 token 边过切句器。steerAfterTool:第一个 tool_call 一出现就插话。 */
  const runTurn = async (message, { steerAfterTool } = {}) => {
    const sid = `live-cascade-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const tPost = Date.now();
    const { runId } = await api('/agent/runs', { method: 'POST', body: JSON.stringify({ session_id: sid, model_id: MODEL, message, ephemeral_hint: HINT, agent_config: { ...AGENT_CONFIG } }) });
    const tAccepted = Date.now();
    const r = { runId, sid, tPost, tAccepted, firstEvent: 0, firstToken: 0, firstChunk: 0, firstChunkText: '', firstStop: 0, chunks: [], chunksAfterSteer: [], text: '', textAfterSteer: '', tools: [], steeredAt: 0, steerOk: null, boundary: 0, done: false, error: null };
    let chunker = createSpeechChunker();
    let raw = '';
    // 第一句一交出就送合成(产品里也是这样),合成到手的时刻才是用户听到第一个字的时刻
    const take = (list) => { for (const s of list) { if (!r.firstChunk) { r.firstChunk = Date.now(); r.firstChunkText = s; r.firstSynth = synth(s).then((x) => ({ ...x, at: Date.now() }), (err) => ({ ok: false, ms: null, at: 0, error: String(err?.message || err) })); } (r.boundary ? r.chunksAfterSteer : r.chunks).push(s); } };
    const tick = setInterval(() => take(chunker.tick(Date.now())), 50);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 240_000);
    try {
      const res = await fetch(`${base}/agent/runs/${runId}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal });
      if (!res.ok || !res.body) { r.error = `events ${res.status}`; return r; }
      const dec = new TextDecoder(); let buf = '';
      outer: for await (const part of res.body) {
        buf += dec.decode(part, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let e; try { e = JSON.parse(line.slice(5).trim()); } catch { continue; }
            const p = e.payload || {};
            r.firstEvent ||= Date.now();
            if (e.type === 'token') {
              const d = String(p.delta || '');
              r.firstToken ||= Date.now();
              raw += d; r.text += d; if (r.boundary) r.textAfterSteer += d;
              if (!r.firstStop && /[。？！?!]/.test(raw)) r.firstStop = Date.now();
              take(chunker.push(d, Date.now()));
            } else if (e.type === 'tool_call') {
              r.tools.push(p.name || '?');
              if (steerAfterTool && !r.steeredAt) {
                r.steeredAt = Date.now();
                const sr = await fetch(`${base}/agent/runs/${runId}/steer`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: steerAfterTool }) });
                r.steerOk = sr.ok;
                if (sr.ok) await fetch(`${base}/agent/runs/${runId}/steer`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ flush: true }) }).catch(() => {});
              }
            } else if (e.type === 'turn_boundary') {
              take(chunker.flush()); chunker = createSpeechChunker(); r.boundary = Date.now();
            } else if (e.type === 'done' || e.type === 'error' || e.type === 'aborted') {
              if (e.type === 'error') r.error = String(p.message || p.error || 'error');
              r.done = e.type === 'done';
              break outer;
            }
          }
        }
      }
    } catch (err) { r.error ||= String(err?.message || err); }
    finally { clearTimeout(timer); clearInterval(tick); take(chunker.flush()); }
    r.hint = await runHintOf(runId).catch(() => '');
    r.thinking = await runThinkingOf(runId).catch(() => null);
    return r;
  };

  const synth = async (text) => {
    const t0 = Date.now();
    const res = await fetch(`${base}/agent/tts`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, model: tts.model, ...(tts.voice ? { voice: tts.voice } : {}) }) });
    const bytes = res.ok ? (await res.arrayBuffer()).byteLength : 0;
    const detail = res.ok ? '' : (await res.text().catch(() => '')).slice(0, 200);
    return { ms: Date.now() - t0, ok: res.ok && bytes > 0, bytes, status: res.status, detail };
  };

  const rows = [];
  for (let round = 1; round <= rounds; round++) {
    for (const u of UTTER) {
      const row = { round, kind: u.kind, said: u.text };
      try {
        const a = await transcribe(u.pcm);
        row.heard = a.text;
        row.vadWait = a.speechStopped ? a.speechStopped - a.spokeEnd : null;
        row.finalize = a.committed ? a.completed - a.committed : null;
        row.finalizeFromStop = a.speechStopped ? a.completed - a.speechStopped : null;
        row.asrTotal = a.completed - a.spokeEnd;
        row.asrEmpty = !a.text?.trim(); // 听写没出字算失败(下面仍用原句跑完这一轮,好看后面几段)
        const t = await runTurn(a.text || u.text);
        row.runId = t.runId; row.thinking = t.thinking; row.error = t.error;
        row.runStart = t.tAccepted - t.tPost;
        row.firstToken = t.firstToken ? t.firstToken - t.tPost : null;
        row.firstChunk = t.firstChunk ? t.firstChunk - t.tPost : null;
        row.firstStop = t.firstStop ? t.firstStop - t.tPost : null;
        row.first = t.firstChunkText;
        row.spoken = t.chunks;
        row.reply = t.text;
        row.tools = t.tools;
        row.hintOk = t.hint === HINT.trim();
        if (t.firstSynth) {
          const s = await t.firstSynth;
          row.tts = s.ms; row.ttsOk = s.ok; row.ttsStatus = s.status; row.ttsDetail = s.detail || s.error;
          // 合计:话音送完 → 第一句合成到手(第一句交出时就已送去合成)
          row.total = s.ok ? s.at - a.spokeEnd : null;
          row.totalNoEarlyCut = s.ok && t.firstStop ? (t.firstStop - a.spokeEnd) + s.ms : null; // 估算:不提前切时第一句的时刻 + 同样的合成往返
        }
        const spokenText = t.chunks.join('');
        row.firstShort = !!t.firstChunkText && t.firstChunkText.replace(/\s+/g, '').length <= 30;
        row.noPath = !PATHISH.test(spokenText) && !spokenText.includes(workspace);
      } catch (e) { row.error = String(e?.message || e); }
      rows.push(row);
      console.log(`   cascade ${u.kind} #${round}: 合计 ${sec(row.total)}s 首字 ${sec(row.firstToken)}s 合成 ${sec(row.tts)}s 「${row.first || ''}」${row.error ? ' ✗ ' + row.error : ''}`);
    }
  }

  // ④ 改口(文字直接起 run,不经听写):列目录那步一出来就插话
  const corrections = [];
  for (let round = 1; round <= rounds; round++) {
    const t = await runTurn('先列一下工作目录里有哪些文件，然后给我写一首关于春天的四行短诗', { steerAfterTool: '不对，改成写冬天的' });
    const after = t.chunksAfterSteer.join(''); // 只认插话之后真念出来的;正文兜底会把没念的也算成通过
    corrections.push({ round, runId: t.runId, steerOk: t.steerOk, boundary: !!t.boundary, tools: t.tools, spokenAfter: t.chunksAfterSteer, textAfter: t.textAfterSteer, error: t.error,
      // 写的是冬天:插话之后念出来的有「冬」,没有写春天的词(诗里「报春迟」这类单字不算,只认春天 / 春风 / 春雨 / 春光 / 春日)
      ok: !!t.steerOk && !!t.boundary && /冬/.test(after) && !/春天|春风|春雨|春光|春日/.test(after) });
  }

  const pick = (kind, k) => rows.filter((r) => r.kind === kind).map((r) => r[k]);
  const segs = ['vadWait', 'finalize', 'runStart', 'firstToken', 'firstChunk', 'firstStop', 'tts', 'total', 'totalNoEarlyCut'];
  const summary = {};
  for (const kind of ['greeting', 'task']) summary[kind] = Object.fromEntries(segs.map((k) => [k, { median: median(pick(kind, k)), range: range(pick(kind, k)) }]));
  const allTotals = rows.map((r) => r.total);
  const gate = { totalMedian: median(allTotals), ttsMedian: median(rows.map((r) => r.tts)) };
  gate.farOff = (gate.totalMedian ?? Infinity) > 4300 || (gate.ttsMedian ?? Infinity) > 1500;

  writeFileSync(join(OUT, 'cascade-evidence.json'), JSON.stringify({ hint: HINT, tts, rows, corrections, summary, gate }, null, 2));
  const checks = {
    hint: rows.every((r) => r.hintOk),
    firstShort: rows.filter((r) => r.firstShort).length,
    noPath: rows.filter((r) => r.noPath).length,
    correction: corrections.filter((c) => c.ok).length,
    asr: rows.filter((r) => !r.asrEmpty).length,
    tts: rows.filter((r) => r.ttsOk).length,
    errors: rows.filter((r) => r.error).length + corrections.filter((c) => c.error).length,
  };
  const n = rows.length;
  const ok = checks.hint && checks.errors === 0 && checks.firstShort === n && checks.noPath === n && checks.asr === n && checks.tts === n && checks.correction === corrections.length;
  const line = (kind) => segs.map((k) => `${k} ${sec(summary[kind][k].median)}`).join(' / ');
  return {
    ok,
    detail: `提示到位 ${checks.hint ? '✓' : '✗'} | 首句短 ${checks.firstShort}/${n} | 不念路径 ${checks.noPath}/${n} | 听写出字 ${checks.asr}/${n} | 合成成功 ${checks.tts}/${n} | 改口跟最新 ${checks.correction}/${corrections.length} | 报错 ${checks.errors}`
      + ` | 合计中值 ${sec(gate.totalMedian)}s、合成中值 ${sec(gate.ttsMedian)}s${gate.farOff ? ' ⚠️超出时延门' : ''}`,
    output: [`问候:${line('greeting')}`, `交任务:${line('task')}`,
      ...rows.map((r) => `#${r.round} ${r.kind} 听到「${r.heard || ''}」 思考档 ${r.thinking ?? '缺省'} 首句「${r.first || ''}」 念:${(r.spoken || []).join(' | ').slice(0, 300)}`),
      ...corrections.map((c) => `改口 #${c.round} ${c.ok ? '✓' : '✗'} steer=${c.steerOk} 工具 ${c.tools.join(',')} 插话后念:${(c.spokenAfter || []).join(' | ').slice(0, 300)}`),
      '全部原文:cascade-evidence.json'].join('\n'),
  };
}
