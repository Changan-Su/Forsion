// 豆包端到端实时语音(Seeduplex)那条路:中继状态机不动,两头经 realtimeDoubao 翻译。这里用假豆包上游走一通电话。
// 千问那条路逐字不变由 realtimeVoice.call.test.ts 的钉子管。
import { describe, expect, it } from 'vitest';
import { createDoubaoDialect, DOUBAO_DEFAULT_VOICE, toSpeech } from './realtimeDoubao.js';

const looped: any[] = [];

describe('Doubao dialect (unit)', () => {
  it('first session.update becomes session.create with Seeduplex audio formats; later ones resend the whole session', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: (f) => looped.push(...f) });
    const [create] = d.out({ type: 'session.update', session: { modalities: ['text', 'audio'], voice: DOUBAO_DEFAULT_VOICE, instructions: 'hi', input_audio_format: 'pcm', output_audio_format: 'pcm', input_audio_transcription: { model: 'x' }, turn_detection: { type: 'server_vad' }, tools: [{ name: 'ask_tangu' }] } });
    expect(create).toEqual({ type: 'session.create', session: { model: '1.2.6.1', instructions: 'hi', tools: [{ name: 'ask_tangu' }],
      audio: { input: { format: { type: 'pcm', rate: 16000 } }, output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: DOUBAO_DEFAULT_VOICE } } } });
    // 通话中途开关:中继只换指令和工具 —— 豆包是整份覆盖,音色和音频格式要一并带上
    const [upd] = d.out({ type: 'session.update', session: { instructions: 'live', tools: [{ name: 'ask_tangu' }, { name: 'stop_tangu' }] } });
    expect(upd).toEqual({ type: 'session.update', session: { ...create.session, instructions: 'live', tools: [{ name: 'ask_tangu' }, { name: 'stop_tangu' }] } });
  });

  it('splits microphone audio into 20 ms packets and never sends response.create', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: (f) => looped.push(...f) });
    const frames = d.out({ type: 'input_audio_buffer.append', audio: Buffer.alloc(3200, 1).toString('base64') });
    expect(frames).toHaveLength(5);
    expect(frames.every((f) => Buffer.from(f.audio, 'base64').length === 640)).toBe(true);
    looped.length = 0;
    expect(d.out({ type: 'response.create' })).toEqual([]);
    expect(looped.map((f) => f.type)).toEqual(['response.created', 'response.done']); // 没话可念:直接答中继这轮完了
    expect(d.out({ type: 'response.cancel' })).toEqual([]); // 模型那轮上游自己会掐,不多发
    // 桌面一次给 2048 字节:凑满 20ms 才发,尾巴留到下一块
    const a = d.out({ type: 'input_audio_buffer.append', audio: Buffer.alloc(2048).toString('base64') });
    expect(a.map((f) => Buffer.from(f.audio, 'base64').length)).toEqual([640, 640, 640]);
    const b = d.out({ type: 'input_audio_buffer.append', audio: Buffer.alloc(2048).toString('base64') });
    expect(b.map((f) => Buffer.from(f.audio, 'base64').length)).toEqual([640, 640, 640]); // 128 + 2048 = 2176 → 3 包,余 256
  });

  it('drops a repeated final transcript, and a cancelled announcement is not reported as heard', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: () => {} });
    const fin = { type: 'conversation.item.input_audio_transcription.completed', item_id: 'u9', text: '你好' };
    expect(d.in(fin).filter((f) => f.type.endsWith('completed'))).toHaveLength(1);
    expect(d.in(fin)).toEqual([]);
    d.out({ type: 'conversation.item.create', item: { type: 'message' } }, '结果是晴天。');
    expect(d.pending()).toBe(true);
    expect(d.out({ type: 'response.create' })).toEqual([{ type: 'speech_text_buffer.commit', text: '结果是晴天。' }]);
    expect(d.out({ type: 'response.cancel' })).toEqual([{ type: 'response.cancel' }]); // 自己在念的那段可以取消
    const fs = [{ type: 'response.output_audio.delta', delta: 'AA' }, { type: 'response.canceled' }].flatMap((f) => d.in(f));
    expect(fs.map((f) => f.type)).toEqual(['response.audio.delta', 'response.done']);
    expect(fs[1].response).toEqual({ status: 'cancelled', output: [] });
    // 换上游:没念的交回中继
    d.out({ type: 'conversation.item.create', item: { type: 'message' } }, '还没念的');
    expect(d.drain()).toEqual(['还没念的']);
    expect(d.pending()).toBe(false);
  });

  it('answers tool calls in the documented items[] shape', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: (f) => looped.push(...f) });
    expect(d.out({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'c1', output: '{"status":"started"}' } }))
      .toEqual([{ type: 'conversation.item.create', items: [{ call_id: 'c1', role: 'tool', content: [{ type: 'input_text', text: '{"status":"started"}' }] }] }]);
  });

  it('turns a Doubao turn into the response lifecycle the relay expects', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: (f) => looped.push(...f) });
    const seen = (fs: any[]) => fs.flatMap((f) => d.in(f));
    // 用户这一句:开口 → 说完(豆包不带 item id,这里编一个,收音 / 转写对得上)
    const user = seen([{ type: 'conversation.item.input_audio_transcription.started', item_id: 'u1' }, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'u1', delta: '查' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', text: '查天气' }]);
    expect(user.map((f) => f.type)).toEqual(['input_audio_buffer.speech_started', 'input_audio_buffer.speech_stopped', 'input_audio_buffer.committed', 'conversation.item.input_audio_transcription.completed']);
    const id = user[0].item_id;
    expect(id).toBe('u1'); // 用豆包自己的 item_id
    expect(user.every((f) => f.item_id === id)).toBe(true);
    expect(user[3].transcript).toBe('查天气');
    // 模型:先调工具(并行两个)再说话,一轮结束
    const reply = seen([
      { type: 'response.function_call_arguments.done', items: [{ call_id: 'a', name: 'ask_tangu', arguments: '{"task":"x"}' }, { call_id: 'b', name: 'stop_tangu', arguments: '{}' }] },
      { type: 'response.output_audio.started' },
      { type: 'response.output_audio.delta', delta: 'AAAA' },
      { type: 'response.output_text.delta', delta: '好的' },
      { type: 'response.output_text.done' },
      { type: 'response.done', usage: {} },
    ]);
    expect(reply.map((f) => f.type)).toEqual(['response.created', 'response.function_call_arguments.done', 'response.function_call_arguments.done', 'response.audio.delta', 'response.audio_transcript.delta', 'response.audio_transcript.done', 'response.done']);
    expect(reply[1]).toEqual({ type: 'response.function_call_arguments.done', name: 'ask_tangu', call_id: 'a', arguments: '{"task":"x"}' });
    expect(reply[5].transcript).toBe('好的');
    expect(reply[6].response).toEqual({ status: 'completed', output: [
      { type: 'function_call', name: 'ask_tangu', call_id: 'a', arguments: '{"task":"x"}' }, { type: 'function_call', name: 'stop_tangu', call_id: 'b', arguments: '{}' }, { type: 'message', role: 'assistant' }] });
    // 打断:上游回 response.canceled → 中继看到 cancelled 的 response.done
    expect(seen([{ type: 'response.output_audio.delta', delta: 'AA' }, { type: 'response.canceled' }]).map((f) => f.type)).toEqual(['response.created', 'response.audio.delta', 'response.done']);
    expect(d.closing()).toEqual([]); // 没建过会话不发 session.close
  });

  it('speaks the relay\'s queued lines with speech_text_buffer when it asks for a reply, and hands the line back as the transcript', () => {
    looped.length = 0;
    const d = createDoubaoDialect({ model: '1.2.6.1', loopback: (f) => looped.push(...f) });
    // 中途的文字条目不发上游(模型不读);带 spoken 的排着
    expect(d.out({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '[Tangu result] ...' }] } }, '北京明天晴。')).toEqual([]);
    expect(d.out({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'typed' }] } })).toEqual([]);
    expect(d.out({ type: 'response.create' })).toEqual([{ type: 'speech_text_buffer.commit', text: '北京明天晴。' }]);
    expect(looped.splice(0).map((f) => f.type)).toEqual(['response.created']); // 这一轮从要念的那一刻算起
    const fs = [{ type: 'response.output_audio.started' }, { type: 'response.output_audio.delta', delta: 'AA' }, { type: 'response.output_audio.done' }, { type: 'response.done' }].flatMap((f) => d.in(f));
    expect(fs.map((f) => f.type)).toEqual(['response.audio.delta', 'response.audio_transcript.done', 'response.done']);
    expect(fs[1].transcript).toBe('北京明天晴。');
    expect(fs[2].response).toEqual({ status: 'completed', output: [{ type: 'message', role: 'assistant' }], spoken: true });
    // 还没出声就被插话取消(上游只回 response.canceled):这一轮照样结束
    d.out({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [] } }, '正在打开应用…');
    d.out({ type: 'response.create' });
    looped.length = 0;
    expect(d.in({ type: 'response.canceled' }).map((f) => [f.type, f.response?.status])).toEqual([['response.done', 'cancelled']]);
  });

  it('turns a chat answer into something speakable', () => {
    expect(toSpeech('## Files\n- `a.txt`\n- [doc](http://x)\n```js\ncode\n```\nDone **now**.')).toBe('Files a.txt doc Done now.');
    expect(toSpeech('saved annual_report.csv')).toBe('saved annual_report.csv'); // 文件名里的下划线不删
    expect(toSpeech('```\nonly code\n```')).toBe('');
    const long = '一句话。'.repeat(200);
    expect(toSpeech(long).length).toBeLessThanOrEqual(300);
    expect(toSpeech(long).endsWith('。')).toBe(true);
  });
});
