// 豆包端到端实时语音(Seeduplex)那条路:中继状态机不动,两头经 realtimeDoubao 翻译。这里用假豆包上游走一通电话。
// 千问那条路逐字不变由 realtimeVoice.call.test.ts 的钉子管。
import { describe, expect, it } from 'vitest';
import { createDoubaoDialect, DOUBAO_DEFAULT_VOICE } from './realtimeDoubao.js';

describe('Doubao dialect (unit)', () => {
  it('first session.update becomes session.create with Seeduplex audio formats; later ones resend the whole session', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1' });
    const [create] = d.out({ type: 'session.update', session: { modalities: ['text', 'audio'], voice: DOUBAO_DEFAULT_VOICE, instructions: 'hi', input_audio_format: 'pcm', output_audio_format: 'pcm', input_audio_transcription: { model: 'x' }, turn_detection: { type: 'server_vad' }, tools: [{ name: 'ask_tangu' }] } });
    expect(create).toEqual({ type: 'session.create', session: { model: '1.2.6.1', instructions: 'hi', tools: [{ name: 'ask_tangu' }],
      audio: { input: { format: { type: 'pcm', rate: 16000 } }, output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: DOUBAO_DEFAULT_VOICE } } } });
    // 通话中途开关:中继只换指令和工具 —— 豆包是整份覆盖,音色和音频格式要一并带上
    const [upd] = d.out({ type: 'session.update', session: { instructions: 'live', tools: [{ name: 'ask_tangu' }, { name: 'stop_tangu' }] } });
    expect(upd).toEqual({ type: 'session.update', session: { ...create.session, instructions: 'live', tools: [{ name: 'ask_tangu' }, { name: 'stop_tangu' }] } });
  });

  it('splits microphone audio into 20 ms packets and never sends response.create', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1' });
    const frames = d.out({ type: 'input_audio_buffer.append', audio: Buffer.alloc(3200, 1).toString('base64') });
    expect(frames).toHaveLength(5);
    expect(frames.every((f) => Buffer.from(f.audio, 'base64').length === 640)).toBe(true);
    expect(d.out({ type: 'response.create' })).toEqual([]);
    expect(d.out({ type: 'response.cancel' })).toEqual([{ type: 'response.cancel' }]);
  });

  it('answers tool calls in the documented items[] shape', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1' });
    expect(d.out({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'c1', output: '{"status":"started"}' } }))
      .toEqual([{ type: 'conversation.item.create', items: [{ call_id: 'c1', role: 'tool', content: [{ type: 'input_text', text: '{"status":"started"}' }] }] }]);
  });

  it('turns a Doubao turn into the response lifecycle the relay expects', () => {
    const d = createDoubaoDialect({ model: '1.2.6.1' });
    const seen = (fs: any[]) => fs.flatMap((f) => d.in(f));
    // 用户这一句:开口 → 说完(豆包不带 item id,这里编一个,收音 / 转写对得上)
    const user = seen([{ type: 'conversation.item.input_audio_transcription.started' }, { type: 'conversation.item.input_audio_transcription.completed', transcript: '查天气' }]);
    expect(user.map((f) => f.type)).toEqual(['input_audio_buffer.speech_started', 'input_audio_buffer.speech_stopped', 'input_audio_buffer.committed', 'conversation.item.input_audio_transcription.completed']);
    const id = user[0].item_id;
    expect(user.every((f) => f.item_id === id)).toBe(true);
    expect(user[3].transcript).toBe('查天气');
    expect(seen([{ type: 'input_audio_buffer.committed' }])).toHaveLength(0 + 1); // 新一句的 committed(上一句已收)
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
});
