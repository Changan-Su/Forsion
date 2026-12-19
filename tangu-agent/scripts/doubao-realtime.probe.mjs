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
    seen: (pred) => frames.find((f) => f.dir === 'down' && pred(f.m)),
    waitFor: async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const f = c.seen(pred); if (f) return f; await sleep(50); } return null; },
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

// ② 一通完整的电话:打招呼 → 要求查东西(看工具调用的形状)→ 工具结果回传(两种外层)→ 中途发文字(几种写法)→ 中途 session.update(只换指令和工具)
if (ONLY.has('flow')) {
  const voice = opt('voice', 'zh_female_vv_jupiter_bigtts');
  const HELLO = pcmOf('你好，你叫什么名字', 'u-hello');
  const ASK = pcmOf('帮我查一下北京明天的天气', 'u-ask');
  const c = await open('flow');
  const S = summary.steps;
  c.send({ type: 'session.create', session: sessionOf(voice) });
  S.create = (await c.waitFor((m) => m.type === 'session.created' || m.type === 'error', 6000))?.m ?? 'timeout';
  c.startMic();
  await sleep(500);
  // 打招呼:事件顺序 + 各事件字段
  let t = c.now(); await c.say(HELLO);
  await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(800);
  S.hello = typesOf(c.downSince(t));
  // 要求查东西:等工具调用
  t = c.now(); await c.say(ASK);
  const fc = await c.waitFor((m) => m.type === 'response.function_call_arguments.done', 20000);
  S.functionCall = fc?.m ?? 'none';
  await sleep(1500);
  S.askEvents = typesOf(c.downSince(t));
  const calls = fc ? (Array.isArray(fc.m.items) ? fc.m.items : [fc.m]) : [];
  // 工具结果:先按文档(items[] + role tool + content input_text);报错再试 OpenAI 那种 item.function_call_output
  if (calls.length) {
    t = c.now();
    c.send({ type: 'conversation.item.create', items: calls.map((x) => ({ call_id: x.call_id, role: 'tool', content: [{ type: 'input_text', text: JSON.stringify({ status: 'started', note: 'Tangu is working on it; the result will arrive as a [Tangu result] message.' }) }] })) });
    await sleep(6000);
    S.toolReplyDocShape = typesOf(c.downSince(t));
    if (c.downSince(t).some((f) => f.m?.type === 'error')) {
      t = c.now();
      c.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: calls[0].call_id, output: JSON.stringify({ status: 'started' }) } });
      await sleep(6000);
      S.toolReplyOpenAiShape = typesOf(c.downSince(t));
    }
  }
  // 中途发文字:a) item user input_text,看会不会自己答;b) 再补 response.create;c) items[] 写法;d) role system
  const RESULT = '[Tangu result] (sent by Tangu, not said by the user) Task complete. Beijing tomorrow: sunny, 3 to 12 degrees.';
  const textTries = [
    ['textItemUser', { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: RESULT }] } }],
    ['responseCreate', { type: 'response.create' }],
    ['textItemsUser', { type: 'conversation.item.create', items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: RESULT }] }] }],
    ['textItemSystem', { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: RESULT }] } }],
  ];
  for (const [name, frame] of textTries) {
    t = c.now(); c.send(frame);
    await c.waitFor((m) => (m.type === 'response.done' || m.type === 'error') && true, 8000);
    await sleep(1500);
    const evs = c.downSince(t);
    S[name] = { events: typesOf(evs), spoke: evs.some((f) => f.m?.type === 'response.output_audio.delta'), text: evs.filter((f) => f.m?.type === 'response.output_text.done' || f.m?.type === 'response.output_text.delta').map((f) => f.m.text ?? f.m.delta ?? '').join('') };
  }
  // 中途 session.update 只给 instructions + tools(千问那条路这么换开关):看会不会把音色 / 音频格式冲掉
  t = c.now();
  c.send({ type: 'session.update', session: { instructions: INSTRUCTIONS + ' Live control is on.', tools: [TOOL] } });
  await sleep(1500);
  S.partialUpdate = typesOf(c.downSince(t));
  t = c.now(); await c.say(HELLO);
  await c.waitFor((m) => m.type === 'response.done', 15000); await sleep(800);
  S.afterPartialUpdate = { events: typesOf(c.downSince(t)), audioBytes: c.downSince(t).filter((f) => f.m?.type === 'response.output_audio.delta').length };
  // 插话:模型说着时再说一句,看服务端自己会不会掐掉(response.canceled / audio.done 提前)
  t = c.now();
  c.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Please tell me a long story about a cat, at least ten sentences.' }] } });
  c.send({ type: 'response.create' });
  await c.waitFor((m) => m.type === 'response.output_audio.delta', 8000);
  await sleep(1500);
  await c.say(HELLO);
  await sleep(6000);
  S.bargeIn = typesOf(c.downSince(t));
  await c.close();
}

writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`探针产物:${OUT}`);
console.log(JSON.stringify(summary.steps, null, 1).slice(0, 6000));
