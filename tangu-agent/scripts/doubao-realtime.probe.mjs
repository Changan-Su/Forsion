#!/usr/bin/env node
/**
 * 豆包端到端实时语音(Seeduplex,session.model 1.2.6.1)协议探针(12-19)。官方文档没写清的几处要靠真连接定:
 * 中途发文字能不能让模型作答、有没有 response.create、工具结果的外层形状、各事件的字段、哪些音色可用、session.update 是不是整份覆盖。
 *
 *   node scripts/doubao-realtime.probe.mjs [--config ~/.forsion-dev/config.json] [--out <目录>] [--only voices,flow]
 *
 * 凭据:从 Forsion 配置里地址是 openspeech.bytedance.com 的那个提供方读 apiKey,只放进请求头,不打印、不落盘。
 * 产物:<out>/frames-<步骤>.jsonl(上下行原帧,音频只记字节数)、<out>/reply-<步骤>.wav(模型的声音)、<out>/summary.json。
 * 用户语音用 macOS say(Tingting)合成,16k mono s16le、20ms 一包按实时节奏送,没话说时送静音(同台架)。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import WebSocket from 'ws';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const CONFIG = resolve(opt('config', join(homedir(), '.forsion-dev', 'config.json')));
const OUT = resolve(opt('out', join(tmpdir(), `doubao-probe-${Date.now()}`)));
const ONLY = new Set(String(opt('only', 'voices,flow')).split(','));
const URL_ = process.env.TANGU_REALTIME_UPSTREAM || 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue';
mkdirSync(OUT, { recursive: true });

const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
const prov = (cfg.providers || []).find((p) => /openspeech\.bytedance\.com/i.test(p.baseUrl || ''));
if (!prov?.apiKey) { console.error(`${CONFIG} 里没有地址是 openspeech.bytedance.com 且带 key 的提供方`); process.exit(2); }
const HEADERS = { 'X-Api-Key': prov.apiKey };

const pcmOf = (text, name) => {
  const aiff = join(OUT, `${name}.aiff`), wav = join(OUT, `${name}.wav`);
  execFileSync('say', ['-v', 'Tingting', '-o', aiff, text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
  return readFileSync(wav).subarray(44);
};
const wavOf = (pcm, rate = 24000) => {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TOOL = {
  type: 'function', name: 'ask_tangu',
  description: "Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Returns later with the result.",
  parameters: { type: 'object', properties: { task: { type: 'string', description: 'The complete, self-contained task.' }, heard: { type: 'string', description: "The user's latest words, verbatim." } }, required: ['task', 'heard'] },
};
const INSTRUCTIONS = 'You are Tangu, the user\'s assistant, in a live voice call. Talk like a person on the phone, one to three short sentences. You cannot see the user\'s screen, files or the web; whenever the user wants something that needs them (looking something up, current information, files), call ask_tangu with a complete task and say in a few words that you\'re on it. When a "[Tangu result]" message arrives, tell the user the gist.';
const sessionOf = (voice, extra = {}) => ({
  model: '1.2.6.1', instructions: INSTRUCTIONS,
  audio: { input: { format: { type: 'pcm', rate: 16000 } }, output: { format: { type: 'pcm_s16le', rate: 24000 }, voice } },
  tools: [TOOL], ...extra,
});

/** 一条连接:记下所有帧;按实时节奏送麦克风(队列里有话送话,否则静音)。 */
function open(step) {
  const frames = [];
  const t0 = Date.now();
  const audio = [];
  const ws = new WebSocket(URL_, { headers: HEADERS });
  const log = (dir, m) => {
    const copy = { ...m };
    for (const k of ['delta', 'audio']) if (typeof copy[k] === 'string' && copy[k].length > 200) copy[k] = `<${Buffer.from(copy[k], 'base64').length} bytes>`;
    frames.push({ t: Date.now() - t0, dir, m: copy });
  };
  const queue = [];
  let pump = null;
  const c = {
    ws, frames, audio,
    send: (m) => { log('up', m); ws.send(JSON.stringify(m)); },
    say: (pcm) => new Promise((r) => queue.push({ buf: pcm, off: 0, done: r })),
    seen: (pred, since = 0) => frames.find((f) => f.dir === 'down' && f.t >= since && f.m && pred(f.m)),
    /** 只看 since(缺省 = 现在)之后到的帧。 */
    waitFor: async (pred, ms, since = Date.now() - t0) => { const end = Date.now() + ms; while (Date.now() < end) { const f = c.seen(pred, since); if (f) return f; if (ws.readyState > 1) return null; await sleep(50); } return null; },
    downSince: (t) => frames.filter((f) => f.dir === 'down' && f.t >= t),
    now: () => Date.now() - t0,
    startMic: () => {
      pump = setInterval(() => {
        const cur = queue[0];
        let chunk = Buffer.alloc(640);
        if (cur) { chunk = Buffer.from(cur.buf.subarray(cur.off, cur.off + 640)); cur.off += 640; if (cur.off >= cur.buf.length) { queue.shift(); cur.done(); } if (chunk.length < 640) chunk = Buffer.concat([chunk, Buffer.alloc(640 - chunk.length)]); }
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: chunk.toString('base64') }));
      }, 20);
    },
    close: async () => {
      clearInterval(pump);
      if (ws.readyState === 1) { c.send({ type: 'session.close' }); await c.waitFor((m) => m.type === 'session.closed', 3000); }
      try { ws.close(); } catch { /* ignore */ }
      writeFileSync(join(OUT, `frames-${step}.jsonl`), frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
      if (audio.length) writeFileSync(join(OUT, `reply-${step}.wav`), wavOf(Buffer.concat(audio)));
    },
  };
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(String(d)); } catch { frames.push({ t: Date.now() - t0, dir: 'down', raw: String(d).slice(0, 300) }); return; }
    if (m.type === 'response.output_audio.delta' && typeof m.delta === 'string') audio.push(Buffer.from(m.delta, 'base64'));
    log('down', m);
  });
  ws.on('unexpected-response', (_q, r) => { let b = ''; r.on('data', (x) => { b += x; }); r.on('end', () => frames.push({ t: Date.now() - t0, dir: 'down', http: r.statusCode, body: b.slice(0, 500) })); });
  ws.on('close', (code, reason) => frames.push({ t: Date.now() - t0, dir: 'down', close: code, reason: String(reason) }));
  ws.on('error', (e) => frames.push({ t: Date.now() - t0, dir: 'down', error: e.message }));
  return new Promise((r) => { ws.once('open', () => r(c)); ws.once('error', () => r(c)); ws.once('unexpected-response', () => setTimeout(() => r(c), 500)); });
}

const summary = { url: URL_, steps: {} };
const typesOf = (fs) => fs.filter((f) => f.dir === 'down').map((f) => f.m?.type || (f.close ? `close ${f.close} ${f.reason}` : f.http ? `http ${f.http}` : f.error || '?'));

// ① 音色:每个起一条会话,session.create 后能不能 created、说一句话出不出声
const VOICES = ['zh_female_vv_jupiter_bigtts', 'zh_female_xiaohe_jupiter_bigtts', 'zh_male_yunzhou_jupiter_bigtts', 'zh_male_xiaotian_jupiter_bigtts',
  'multi_female_tuanzi_v3_uranus_bigtts', 'multi_male_taocheng_v3_uranus_bigtts', 'multi_male_m191_v3_uranus_bigtts', 'multi_female_zhixingnv_v3_uranus_bigtts',
  'multi_female_wenrouxiaoya_v3_uranus_bigtts', 'multi_male_youyoujunzi_v3_uranus_bigtts', 'multi_male_yangguangqingnian_v3_uranus_bigtts',
  'multi_female_jenny_v3_uranus_bigtts', 'multi_male_jamie_v3_uranus_bigtts', 'multi_female_lisa_v3_uranus_bigtts', 'multi_male_tim_v3_uranus_bigtts'];
if (opt('voices')) VOICES.splice(0, VOICES.length, ...opt('voices').split(','));
if (ONLY.has('voices')) {
  summary.voices = {};
  for (const v of VOICES) {
    const c = await open(`voice-${v}`);
    if (c.ws.readyState !== 1) { await c.close(); summary.voices[v] = typesOf(c.frames); continue; }
    c.send({ type: 'session.create', session: sessionOf(v) });
    const created = await c.waitFor((m) => m.type === 'session.created' || m.type === 'error', 5000);
    let spoke = false;
    if (created?.m.type === 'session.created') {
      c.send({ type: 'speech_text_buffer.commit', text: '你好' });
      spoke = !!(await c.waitFor((m) => m.type === 'response.output_audio.delta' || m.type === 'error', 6000))?.m?.type?.includes('audio');
    }
    summary.voices[v] = { created: created?.m?.type || 'timeout', error: created?.m?.error || c.seen((m) => m.type === 'error')?.m?.error, spoke };
    await c.close();
    console.log(v, JSON.stringify(summary.voices[v]));
  }
}

// ② 实验:每个一条新连接,互不污染。先说一句让会话进入状态,再做实验动作,看之后 8 秒内来了什么。
if (ONLY.has('flow')) {
  const voice = opt('voice', 'zh_female_vv_jupiter_bigtts');
  const HELLO = pcmOf('你好，你叫什么名字', 'u-hello');
  const ASK = pcmOf('帮我查一下北京明天的天气', 'u-ask');
  const RESULT = '[Tangu result] (sent by Tangu, not said by the user) Task complete. Beijing tomorrow: sunny, 3 to 12 degrees. Tell the user now.';
  const S = summary.steps;
  const textOf = (evs) => evs.filter((f) => f.m?.type === 'response.output_text.done').map((f) => f.m.text).join(' / ');
  const after = async (c, t, ms = 8000) => { await sleep(ms); const evs = c.downSince(t); return { events: [...new Set(typesOf(evs))], spoke: evs.some((f) => f.m?.type === 'response.output_audio.delta'), text: textOf(evs), errors: evs.filter((f) => f.m?.type === 'error').map((f) => f.m.error), closed: evs.find((f) => f.close)?.close ?? null }; };
  const EXP = opt('exp', '') ? new Set(opt('exp').split(',')) : null;
  const call = async (name, fn) => {
    if (EXP && !EXP.has(name.split('_')[0]) && !EXP.has(name.split('_')[0].replace(/\d+$/, ''))) return;
    const c = await open(name);
    c.send({ type: 'session.create', session: sessionOf(voice) });
    await c.waitFor((m) => m.type === 'session.created' || m.type === 'error', 6000, 0);
    c.startMic(); await sleep(400);
    await c.say(HELLO); await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(500);
    try { S[name] = await fn(c); } catch (e) { S[name] = { threw: e.message }; }
    await c.close();
    console.log(name, JSON.stringify(S[name]).slice(0, 600));
  };
  const askAndGetCall = async (c) => { const t = c.now(); await c.say(ASK); const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 20000, t); return fc?.m?.items?.[0] || null; };
  const toolReply = (c, id, obj) => c.send({ type: 'conversation.item.create', items: [{ call_id: id, role: 'tool', content: [{ type: 'input_text', text: JSON.stringify(obj) }] }] });
  const textItem = (text, role = 'user') => ({ type: 'conversation.item.create', item: { type: 'message', role, content: [{ type: 'input_text', text }] } });

  // A 文字条目(item 写法)能不能让它开口
  await call('A_textItem', async (c) => { const t = c.now(); c.send(textItem(RESULT)); return after(c, t); });
  // B items[] 写法
  await call('B_textItems', async (c) => { const t = c.now(); c.send({ type: 'conversation.item.create', items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: RESULT }] }] }); return after(c, t); });
  // C 文字条目 + input_audio_buffer.commit(强制判停)
  await call('C_textItemCommit', async (c) => { const t = c.now(); c.send(textItem(RESULT)); c.send({ type: 'input_audio_buffer.commit' }); return after(c, t); });
  // D 文字条目,然后用户再说一句:看它会不会把那条文字当上下文(问「结果是什么」)
  await call('D_textThenSpeak', async (c) => { c.send(textItem(RESULT)); await sleep(1000); const t = c.now(); await c.say(pcmOf('结果怎么样了', 'u-result')); return after(c, t, 9000); });
  // E 工具调用先不答;等的时候用户说话 → 模型理不理;10 秒后把真结果作为工具结果交回 → 念不念
  await call('E_holdToolCall', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    const t1 = c.now(); await sleep(1500); await c.say(HELLO);
    const whileHeld = await after(c, t1, 7000);
    const t2 = c.now(); toolReply(c, it.call_id, { status: 'done', result: 'Beijing tomorrow: sunny, 3 to 12 degrees.' });
    return { whileHeld, afterResult: await after(c, t2) };
  });
  // F 工具调用答「在做」之后,再交一次工具结果(同一个 call_id)→ 念不念
  await call('F_secondToolReply', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    toolReply(c, it.call_id, { status: 'started' }); await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(1000);
    const t = c.now(); toolReply(c, it.call_id, { status: 'done', result: 'Beijing tomorrow: sunny, 3 to 12 degrees.' });
    return after(c, t);
  });
  // G speech_text_buffer.commit(打招呼 / 指定文字合成)
  await call('G_speechText', async (c) => { const t = c.now(); c.send({ type: 'speech_text_buffer.commit', text: '北京明天晴，三到十二度。' }); return after(c, t); });
  // H 中途 session.update(整份)→ session.updated?之后照常出声?
  await call('H_fullUpdate', async (c) => {
    const t = c.now(); c.send({ type: 'session.update', session: sessionOf(voice, { instructions: 'You are Tangu. Live control is on. Answer in one short sentence.' }) });
    const upd = await after(c, t, 2000);
    const t2 = c.now(); await c.say(HELLO); return { upd, then: await after(c, t2, 7000) };
  });
  // I 插话:模型长篇说着,用户开口 → 服务端自己停不停;再试 response.cancel
  await call('I_bargeIn', async (c) => {
    const t = c.now(); await c.say(pcmOf('给我讲一个很长的关于猫的故事，至少十句话', 'u-story'));
    await c.waitFor((m) => m.type === 'response.output_audio.delta', 10000, t); await sleep(2500);
    const t2 = c.now(); await c.say(HELLO); const barge = await after(c, t2, 6000);
    await c.say(pcmOf('再讲一个很长的狗的故事', 'u-story2')); await c.waitFor((m) => m.type === 'response.output_audio.delta', 10000); await sleep(2000);
    const t3 = c.now(); c.send({ type: 'response.cancel' }); return { barge, cancel: await after(c, t3, 4000) };
  });
  // K 工具调用先不答、这期间没人说话,10 秒后把真结果当工具结果交回 → 念不念
  await call('K_holdSilent', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    const t1 = c.now(); await sleep(10000); const meanwhile = await after(c, t1, 0);
    const t2 = c.now(); toolReply(c, it.call_id, { status: 'done', result: 'Beijing tomorrow: sunny, 3 to 12 degrees.' });
    return { meanwhile, afterResult: await after(c, t2) };
  });
  // L 上下文注入成对(user + assistant,文档说条数要偶数),再问「结果怎么样了」→ 它知不知道
  await call('L_pairThenAsk', async (c) => {
    const t0 = c.now();
    c.send({ type: 'conversation.item.create', items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: RESULT }] }, { type: 'message', role: 'assistant', content: [{ type: 'input_text', text: '好的。' }] }] });
    const ack = await after(c, t0, 1500);
    const t = c.now(); await c.say(pcmOf('结果怎么样了', 'u-result')); return { ack, then: await after(c, t, 9000) };
  });
  // M 成对注入的另一种写法:两条单独的 item(user、assistant)
  await call('M_twoItemsThenAsk', async (c) => {
    const t0 = c.now();
    c.send(textItem(RESULT)); c.send(textItem('好的。', 'assistant'));
    const ack = await after(c, t0, 1500);
    const t = c.now(); await c.say(pcmOf('结果怎么样了', 'u-result')); return { ack, then: await after(c, t, 9000) };
  });
  const STOP = { type: 'function', name: 'stop_tangu', description: 'Stop the task Tangu is doing on the computer right now. Call it whenever the user tells you to stop, cancel or not go on (in any language), even if you are not sure a task is still running. Only this call stops Tangu; saying you stopped does nothing by itself.', parameters: { type: 'object', properties: {}, required: [] } };
  const liveCall = async (name, fn) => call(name, async (c) => {
    c.send({ type: 'session.update', session: sessionOf(voice, { tools: [TOOL, STOP], instructions: INSTRUCTIONS + ' Live control is on: Tangu can operate the computer. If the user corrects the request while Tangu is working, call ask_tangu again with the full corrected task; if they say stop, call stop_tangu.' }) });
    await sleep(800); return fn(c);
  });
  // N 工具调用挂着(不答)时改口 → 会不会再调 ask_tangu
  await liveCall('N_correctWhileHeld', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    await sleep(2000);
    const t = c.now(); await c.say(pcmOf('不对，改成查上海的', 'u-correct'));
    const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 15000, t);
    const r = await after(c, t, 2000);
    return { called: fc?.m?.items ?? null, ms: fc ? fc.t - t : null, ...r };
  });
  // O 挂着时喊停 → 会不会调 stop_tangu
  await liveCall('O_stopWhileHeld', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    await sleep(2000);
    const t = c.now(); await c.say(pcmOf('停下', 'u-stop'));
    const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 12000, t);
    const r = await after(c, t, 2000);
    return { called: fc?.m?.items ?? null, ...r };
  });
  // P 挂着 + 立刻用 speech_text_buffer 说「好，我来处理」→ 8 秒后交结果 → 结果还念不念
  await liveCall('P_ackThenResult', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    const t1 = c.now(); c.send({ type: 'speech_text_buffer.commit', text: '好的，我来处理。' });
    const ack = await after(c, t1, 6000);
    const t2 = c.now(); toolReply(c, it.call_id, { status: 'done', result: 'Beijing tomorrow: sunny, 3 to 12 degrees.' });
    return { ack, afterResult: await after(c, t2) };
  });
  // Q 挂着时用户闲聊一句,然后交结果:再用 speech_text_buffer 兜底前,看模型自己念不念(E 的复现)
  await liveCall('Q_chatThenResult', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    await sleep(1500); const t1 = c.now(); await c.say(HELLO); const chat = await after(c, t1, 6000);
    const t2 = c.now(); toolReply(c, it.call_id, { status: 'done', result: 'Beijing tomorrow: sunny, 3 to 12 degrees.' });
    return { chat, afterResult: await after(c, t2) };
  });
  // R 工具调用立刻答 started(和千问同一个做法)之后喊停:「停下」「停下吧」各几次,看转写 completed 来不来、多久来、调不调 stop_tangu
  for (const [i, word] of [['1', '停下'], ['2', '停下吧'], ['3', '停下']]) {
    await liveCall(`R${i}_stopAfterAnswered`, async (c) => {
      const it = await askAndGetCall(c); if (!it) return { noCall: true };
      toolReply(c, it.call_id, { status: 'started', note: 'Tangu is working on it; the result will arrive as a [Tangu result] message. If the user changes or corrects this request, call ask_tangu again with the full corrected task (saying so does nothing by itself); if they say stop, call stop_tangu.' });
      await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(1500);
      const t = c.now(); const pcm = pcmOf(word, `u-stop${i}`); await c.say(pcm); const spokeEnd = c.now();
      const done = await c.waitFor((m) => m.type === 'conversation.item.input_audio_transcription.completed', 10000, t);
      const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 8000, t);
      const r = await after(c, t, 1000);
      return { word, completedText: done?.m?.text ?? null, completedMsAfterSpeech: done ? done.t - spokeEnd : null, stopCall: fc?.m?.items?.map((x) => x.name) ?? null, said: r.text, events: r.events };
    });
  }
  // S 空闲时发 response.cancel:报不报错、断不断
  await call('S_cancelIdle', async (c) => { await sleep(4000); const t = c.now(); c.send({ type: 'response.cancel' }); const r = await after(c, t, 3000); const t2 = c.now(); await c.say(HELLO); return { cancel: r, stillWorks: await after(c, t2, 7000) }; });
  // J 前一件工具还在做(已答 started)时提新要求 → 会不会再调
  await call('J_secondTask', async (c) => {
    const it = await askAndGetCall(c); if (!it) return { noCall: true };
    toolReply(c, it.call_id, { status: 'started', note: 'Tangu is working on it; the result will arrive as a [Tangu result] message. If the user asks for something else, call ask_tangu again.' });
    await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(1500);
    const t = c.now(); await c.say(pcmOf('另外，再帮我在电脑上把屏幕亮度调高一点', 'u-new'));
    const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 20000, t);
    return { handed: !!fc, args: fc?.m?.items?.[0]?.arguments, ms: fc ? fc.t - t : null, said: textOf(c.downSince(t)) };
  });
}

writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`探针产物:${OUT}`);
console.log(JSON.stringify(summary.steps, null, 1).slice(0, 6000));
