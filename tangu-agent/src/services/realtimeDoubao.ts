/**
 * 豆包端到端实时语音(火山引擎 Seeduplex,session.model 1.2.6.1)⇄ 中继的转换层(12-19)。
 *
 * 中继(realtimeVoice.ts)的状态机按百炼 / OpenAI Realtime 的事件写:session.update、response.create、response.created / done(带 output[])、
 * input_audio_buffer.speech_started / committed(带 item_id)、response.audio.delta、response.audio_transcript.done、
 * response.function_call_arguments.done(一条一个调用)、conversation.item.create{item:function_call_output}。
 * 豆包的事件名与形状不同(wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue,X-Api-Key):
 *   - 建会话是 session.create(之后 session.update 是整份覆盖),音频格式 / 音色在 session.audio.{input,output} 里;没有 VAD 参数(服务端判停);
 *   - 输入 16k s16le,要求 20ms 一包;输出指定 pcm_s16le 24k(缺省是 ogg_opus,裸 pcm 是 32 位);
 *   - 模型的声音 response.output_audio.delta、字 response.output_text.delta / done;用户转写 conversation.item.input_audio_transcription.*,
 *     .started = 识别出首字(当作「用户开口」),.completed = 判定说完;
 *   - 工具调用 response.function_call_arguments.done 带 items[](可并行多个);结果用 conversation.item.create 的 items[]
 *     {call_id, role:'tool', content:[{type:'input_text', text}]} 回传,全部回传后模型自己接着说(不要 response.create)。
 * 这里两头翻译,中继状态机不动;千问那条路不经过这里(帧逐字不变,见 realtimeVoice.call.test.ts 的钉子)。
 * 文档没写清、由探针(scripts/doubao-realtime.probe.mjs)实测定下的几处,见 DOUBAO_WIRE。
 */

export interface RealtimeDialect {
  /** 中继要发的一帧(OpenAI 形状)→ 实际发给上游的 0..n 帧。 */
  out(frame: any): any[];
  /** 上游来的一帧 → 交给中继状态机的 0..n 帧(OpenAI 形状)。 */
  in(frame: any): any[];
  /** 收线前发给上游的帧(豆包要先 session.close,直接断开算 ContextCanceled)。 */
  closing(): any[];
}

/** 探针实测定下的上行写法(文档没写清的几处)。 */
export const DOUBAO_WIRE = {
  /** 中途的文字条目(打字、[Tangu result] / 进度 / 状态):豆包没有 system 角色的中途消息,一律按 user 发。 */
  textRole: 'user' as const,
  /** response.create:豆包没有这个事件 —— 发了的话上游报错。中继要回复时由文字条目自己触发。 */
  sendResponseCreate: false,
};

/** 没选音色时的缺省(官方示例里那个;豆包 vv)。 */
export const DOUBAO_DEFAULT_VOICE = 'zh_female_vv_jupiter_bigtts';

const AUDIO_PACKET = 640; // 20ms @16k s16le

export function createDoubaoDialect(o: { model: string }): RealtimeDialect {
  let created = false;
  /** 上一次发出去的整份 session(豆包的 session.update 是整份覆盖:中继只换指令 / 工具时要把音频与音色一并带上)。 */
  let session: Record<string, any> = {};
  // 一轮回复(中继眼里的一个 response):从第一帧音频 / 字 / 工具调用起,到 response.done / canceled 止
  let inResponse = false;
  let replyText = '';
  let calls: Array<{ type: 'function_call'; name: string; call_id: string; arguments: string }> = [];
  // 用户这一句的 id:豆包事件不带 item id,这里编一个,让中继把「收音 → 转写 → 委派」对得上
  let seq = 0;
  let curItem: string | null = null;
  let committed = new Set<string>();

  const toSession = (s: Record<string, any>): Record<string, any> => {
    const next: Record<string, any> = { ...session, model: o.model };
    if (typeof s.instructions === 'string') next.instructions = s.instructions;
    if (Array.isArray(s.tools)) next.tools = s.tools;
    const voice = typeof s.voice === 'string' && s.voice ? s.voice : session.audio?.output?.voice;
    next.audio = { input: { format: { type: 'pcm', rate: 16000 } }, output: { format: { type: 'pcm_s16le', rate: 24000 }, ...(voice ? { voice } : {}) } };
    return next;
  };

  const beginResponse = (out: any[]): void => {
    if (inResponse) return;
    inResponse = true; replyText = ''; calls = [];
    out.push({ type: 'response.created' });
  };
  const finishResponse = (out: any[], status: 'completed' | 'cancelled'): void => {
    if (!inResponse) return;
    inResponse = false;
    const output: any[] = [...calls];
    if (replyText.trim()) output.push({ type: 'message', role: 'assistant' });
    out.push({ type: 'response.done', response: { status, output } });
    replyText = ''; calls = [];
  };
  const userItem = (): string => (curItem ??= `doubao-${++seq}`);
  const commit = (out: any[], id: string): void => {
    if (committed.has(id)) return;
    committed.add(id);
    if (committed.size > 64) committed = new Set([...committed].slice(-32));
    out.push({ type: 'input_audio_buffer.committed', item_id: id });
  };

  return {
    out(f) {
      switch (f?.type) {
        case 'session.update': {
          session = toSession(f.session || {});
          if (created) return [{ type: 'session.update', session }];
          created = true;
          return [{ type: 'session.create', session }];
        }
        case 'input_audio_buffer.append': {
          const buf = Buffer.from(String(f.audio || ''), 'base64');
          const frames: any[] = [];
          for (let i = 0; i < buf.length; i += AUDIO_PACKET) frames.push({ type: 'input_audio_buffer.append', audio: buf.subarray(i, i + AUDIO_PACKET).toString('base64') });
          return frames;
        }
        case 'conversation.item.create': {
          const item = f.item || {};
          if (item.type === 'function_call_output') {
            return [{ type: 'conversation.item.create', items: [{ call_id: item.call_id, role: 'tool', content: [{ type: 'input_text', text: String(item.output ?? '') }] }] }];
          }
          if (item.type === 'message') {
            const text = (item.content || []).map((c: any) => c?.text || '').join('');
            return [{ type: 'conversation.item.create', item: { type: 'message', role: DOUBAO_WIRE.textRole, content: [{ type: 'input_text', text }] } }];
          }
          return [f];
        }
        case 'response.create':
          return DOUBAO_WIRE.sendResponseCreate ? [f] : [];
        default:
          return [f];
      }
    },

    in(m) {
      const out: any[] = [];
      switch (m?.type) {
        case 'response.output_audio.started':
          beginResponse(out);
          break;
        case 'response.output_audio.delta':
          beginResponse(out);
          if (typeof m.delta === 'string') out.push({ type: 'response.audio.delta', delta: m.delta });
          break;
        case 'response.output_text.delta': {
          beginResponse(out);
          const d = typeof m.delta === 'string' ? m.delta : typeof m.text === 'string' ? m.text : '';
          replyText += d;
          out.push({ type: 'response.audio_transcript.delta', delta: d });
          break;
        }
        case 'response.output_text.done': {
          beginResponse(out);
          const text = typeof m.text === 'string' && m.text ? m.text : replyText;
          replyText = text;
          out.push({ type: 'response.audio_transcript.done', transcript: text });
          break;
        }
        case 'response.function_call_arguments.done': {
          beginResponse(out);
          const items: any[] = Array.isArray(m.items) ? m.items : [m];
          for (const it of items) {
            const call = { type: 'function_call' as const, name: String(it?.name || ''), call_id: String(it?.call_id || ''), arguments: typeof it?.arguments === 'string' ? it.arguments : JSON.stringify(it?.arguments ?? {}) };
            calls.push(call);
            out.push({ type: 'response.function_call_arguments.done', name: call.name, call_id: call.call_id, arguments: call.arguments });
          }
          break;
        }
        case 'response.done':
          finishResponse(out, 'completed');
          break;
        case 'response.canceled':
        case 'response.cancelled':
          finishResponse(out, 'cancelled');
          break;
        case 'conversation.item.input_audio_transcription.started':
          out.push({ type: 'input_audio_buffer.speech_started', item_id: userItem() });
          break;
        case 'conversation.item.input_audio_transcription.delta':
          out.push({ type: 'conversation.item.input_audio_transcription.delta', item_id: userItem(), delta: m.delta ?? m.text ?? '' });
          break;
        case 'input_audio_buffer.committed':
          // 豆包在判停时发:这句的 id 此刻定下(转写 completed 可能在它前后到)
          commit(out, userItem());
          break;
        case 'conversation.item.input_audio_transcription.completed': {
          const id = userItem();
          out.push({ type: 'input_audio_buffer.speech_stopped', item_id: id });
          commit(out, id);
          out.push({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: String(m.transcript ?? m.text ?? '') });
          curItem = null;
          break;
        }
        case 'conversation.item.input_audio_transcription.failed': {
          const id = userItem();
          commit(out, id);
          out.push({ type: 'conversation.item.input_audio_transcription.failed', item_id: id, error: m.error });
          curItem = null;
          break;
        }
        case 'error':
          out.push({ type: 'error', error: { message: String(m.error?.message ?? m.message ?? JSON.stringify(m.error ?? m)), code: m.error?.code ?? m.code } });
          break;
        default:
          // session.created / updated / closed、conversation.item.added 等:原样给客户端(中继不认的类型只转发)
          out.push(m);
      }
      return out;
    },

    closing: () => (created ? [{ type: 'session.close' }] : []),
  };
}
