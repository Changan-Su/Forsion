/**
 * 豆包端到端实时语音(火山引擎 Seeduplex,session.model 1.2.6.1)⇄ 中继的转换层(12-19)。
 *
 * 中继(realtimeVoice.ts)的状态机按百炼 / OpenAI Realtime 的事件写:session.update、response.create、response.created / done(带 output[])、
 * input_audio_buffer.speech_started / committed(带 item_id)、response.audio.delta、response.audio_transcript.done、
 * response.function_call_arguments.done(一条一个调用)、conversation.item.create{item:function_call_output | message}。
 * 豆包的事件名与形状不同(wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue,X-Api-Key),这里两头翻译,中继状态机不动;
 * 千问那条路不经过这里(帧逐字不变,见 realtimeVoice.call.test.ts 的钉子)。
 *
 * 12-19 用探针(scripts/doubao-realtime.probe.mjs)对真上游实测定下的(文档没写或写得含糊):
 *   - 建会话 session.create;session.update 是整份覆盖(中途只换指令 / 工具时要把音频与音色一并带上),回 session.updated。
 *   - 音频:输入 16k s16le 20ms 一包;输出指定 pcm_s16le 24k。15 个音色逐个接通出声,编造的音色 ID 接得通但不出声(负对照)。
 *   - 用户转写 conversation.item.input_audio_transcription.{started,delta,completed},带真 item_id,字在 `text`(delta 是累计全文)。
 *     没有 speech_started / committed:.started(识别出首字)当用户开口,.completed 当说完。
 *   - 工具调用 response.function_call_arguments.done 带 items[];结果用 conversation.item.create 的 items[]{call_id, role:'tool',
 *     content:[{type:'input_text'}]} 回传,模型随即自己接着说(同一轮,最后一个 response.done)。
 *   - **没有 response.create**:发了上游报 45000000 并断开。**中途的文字条目(user / system,item 或 items[] 写法)模型既不答、也不当上下文**;
 *     成对注入(user + assistant)上游收下(conversation.item.added)但模型同样不用。工具调用先挂着不答、等结果出来再交,只在这期间
 *     谁都没说话时模型才会念结果(用户插一句 / 我们说一句,迟到的结果就没了)。
 *   - speech_text_buffer.commit{text} 原样合成这段话(不过模型),回 output_audio.* + response.done,没有字的事件。
 *   - response.cancel 说着时 / 空闲时都行(回 response.canceled);用户插话时上游自己掐断。
 * 所以:工具调用照千问那样立刻答 started(模型自己说「我来」,改口 / 喊停 / 新要求的判断和千问可比);Tangu 的结果、进度、状态
 * 由中继另给一段说给用户听的话(spoken),这里在中继要回复(response.create)时用 speech_text_buffer.commit 念出来 —— 不过通话模型。
 * 念完把那段话当成这一轮的转写交给中继(落库成助手消息),中继随后重发整份 session(指令里带最近的对话),模型之后才知道结果。
 * 打的字(Mini 输入框)在豆包上没有通道:丢掉(已知缺口)。
 */

export interface RealtimeDialect {
  /** 中继要发的一帧(OpenAI 形状)→ 实际发给上游的 0..n 帧。spoken:中途条目对应的那段给用户听的话(没有就是没有能念的)。 */
  out(frame: any, spoken?: string): any[];
  /** 上游来的一帧 → 交给中继状态机的 0..n 帧(OpenAI 形状)。 */
  in(frame: any): any[];
  /** 收线前发给上游的帧(豆包要先 session.close,直接断开算 ContextCanceled)。 */
  closing(): any[];
  /** 有没有排着要念的话(没有时中继别要回复:豆包没有 response.create,要了也没人答)。 */
  pending(): boolean;
  /** 换上游(重连)时把还没念的话交回中继,带到新连接上念。 */
  drain(): string[];
}

/** 没选音色时的缺省(官方示例里那个;豆包 vv)。 */
export const DOUBAO_DEFAULT_VOICE = 'zh_female_vv_jupiter_bigtts';

const AUDIO_PACKET = 640; // 20ms @16k s16le

/** 中继念给用户听的固定句(豆包:不过模型,按界面语言)。 */
export const doubaoLines = (locale?: 'zh' | 'en') => locale === 'en'
  ? { failed: (why: string) => `That didn't work: ${why}`, notStarted: (why: string) => `I couldn't start that: ${why}`, unconfirmed: "I couldn't confirm the task on the computer stopped. Please check the screen.", doneSeeChat: "It's done. The result is in the chat." }
  : { failed: (why: string) => `这件事没办成:${why}`, notStarted: (why: string) => `这件事没能开始:${why}`, unconfirmed: '没能确认电脑上的任务已经停下,请看一下屏幕。', doneSeeChat: '办完了,结果在聊天里。' };

/** Tangu 的最终答复(聊天用的 markdown)→ 一段能念的话:去掉代码块、链接地址、标记符号,合成一段,截到 max 字附近的句末。 */
export function toSpeech(text: string, max = 300): string {
  let s = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/[*~|]+/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const chars = Array.from(s); // 按字符截,别切坏代理对
  if (chars.length <= max) return s;
  const cut = chars.slice(0, max).join('');
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  s = end > cut.length * 0.4 ? cut.slice(0, end + 1) : cut + '…';
  return s.trim();
}

export function createDoubaoDialect(o: { model: string; /** 不经上游、直接交回中继的帧(异步):没东西可念时答中继的 response.create。 */ loopback: (frames: any[]) => void }): RealtimeDialect {
  let created = false;
  /** 上一次发出去的整份 session(豆包的 session.update 是整份覆盖)。 */
  let session: Record<string, any> = {};
  // 一轮回复(中继眼里的一个 response):从第一帧音频 / 字 / 工具调用起,到 response.done / canceled 止
  let inResponse = false;
  let replyText = '';
  let calls: Array<{ type: 'function_call'; name: string; call_id: string; arguments: string }> = [];
  /** 中继排着要念的话(中途条目的 spoken),等它要回复时一起念。 */
  const queue: string[] = [];
  /** 正在念的那段(speech_text_buffer 没有字的事件,念完由这里交出转写)。 */
  let speaking: string | null = null;
  // 用户这一句的 id:豆包转写带 item_id;万一没带就编一个
  let seq = 0;
  let curItem: string | null = null;
  let committed = new Set<string>();
  /** 已经交给中继的最终转写(同一句上游重发不再落第二条)。 */
  const finals = new Set<string>();
  /** 麦克风凑不满 20ms 的尾巴:留到下一块一起发(桌面一次给 2048 字节,不留就会多出 128 字节的碎包)。 */
  let micRest: Buffer = Buffer.alloc(0);

  const toSession = (s: Record<string, any>): Record<string, any> => {
    const next: Record<string, any> = { ...session, model: o.model };
    if (typeof s.instructions === 'string') next.instructions = s.instructions;
    if (Array.isArray(s.tools)) next.tools = s.tools;
    const voice = typeof s.voice === 'string' && s.voice ? s.voice : session.audio?.output?.voice;
    next.audio = { input: { format: { type: 'pcm', rate: 16000 } }, output: { format: { type: 'pcm_s16le', rate: 24000 }, ...(voice ? { voice } : {}) } };
    return next;
  };

  const beginResponse = (out: any[], id?: string): void => {
    if (inResponse) return;
    inResponse = true; replyText = ''; calls = [];
    out.push({ type: 'response.created', ...(id ? { response: { id } } : {}) });
  };
  const finishResponse = (out: any[], status: 'completed' | 'cancelled'): void => {
    if (!inResponse) return;
    inResponse = false;
    // spoken:这轮是中继排着念的话(speech_text_buffer),不是模型说的 —— 中继据此在落库后重发 session
    // 被插话打断的那段不算用户听完了:不交转写(不落库、不进上下文)
    const wasSpoken = speaking !== null && status === 'completed';
    if (speaking !== null) { if (!replyText && status === 'completed') { replyText = speaking; out.push({ type: 'response.audio_transcript.done', transcript: speaking }); } speaking = null; }
    const output: any[] = [...calls];
    if (replyText.trim()) output.push({ type: 'message', role: 'assistant' });
    out.push({ type: 'response.done', response: { status, output, ...(wasSpoken ? { spoken: true } : {}) } });
    replyText = ''; calls = [];
  };
  const userItem = (m: any): string => {
    if (typeof m?.item_id === 'string' && m.item_id) curItem = m.item_id;
    return (curItem ??= `doubao-${Date.now().toString(36)}-${++seq}`); // 上游没给 id 时编一个,重连后也不会和上一条连接的撞
  };
  const commit = (out: any[], id: string): void => {
    if (committed.has(id)) return;
    committed.add(id);
    if (committed.size > 64) committed = new Set([...committed].slice(-32));
    out.push({ type: 'input_audio_buffer.committed', item_id: id });
  };

  return {
    out(f, spoken) {
      switch (f?.type) {
        case 'session.update': {
          session = toSession(f.session || {});
          if (created) return [{ type: 'session.update', session }];
          created = true;
          return [{ type: 'session.create', session }];
        }
        case 'input_audio_buffer.append': {
          const buf = Buffer.concat([micRest, Buffer.from(String(f.audio || ''), 'base64')]);
          const frames: any[] = [];
          let i = 0;
          for (; i + AUDIO_PACKET <= buf.length; i += AUDIO_PACKET) frames.push({ type: 'input_audio_buffer.append', audio: buf.subarray(i, i + AUDIO_PACKET).toString('base64') });
          micRest = Buffer.from(buf.subarray(i));
          return frames;
        }
        case 'conversation.item.create': {
          const item = f.item || {};
          if (item.type === 'function_call_output') {
            return [{ type: 'conversation.item.create', items: [{ call_id: item.call_id, role: 'tool', content: [{ type: 'input_text', text: String(item.output ?? '') }] }] }];
          }
          // 中途的文字条目:模型不答也不当上下文(见文件头),不发;有能念的话就排着,等中继要回复时念
          if (item.type === 'message') { if (spoken?.trim()) queue.push(spoken.trim()); return []; }
          return [f];
        }
        case 'response.create': {
          // 豆包没有这个事件(发了就断)。有排着的话就念出来;没有就直接答中继「这轮完了」,免得它一直以为有回复在路上
          // 要念:这一轮从此刻算起(立刻交给中继 response.created)。等上游出声再算的话,还没出声就被插话取消的那一轮(上游只回 response.canceled)
          // 在中继那边永远不结束,中继「这轮是念进度」的标记会落到下一轮 —— 用户的新要求被当成进度里冒出来的请求忽略掉(12-19 台架实测)。
          if (queue.length) {
            speaking = queue.splice(0).join(' ');
            inResponse = true; replyText = ''; calls = [];
            o.loopback([{ type: 'response.created' }]);
            return [{ type: 'speech_text_buffer.commit', text: speaking }];
          }
          // 中继不该在没话可念时要回复(见 pending);万一要了,照样当一轮空的答回去,别让它一直等
          o.loopback([{ type: 'response.created' }, { type: 'response.done', response: { status: 'completed', output: [] } }]);
          return [];
        }
        case 'response.cancel': {
          // 用户插话时上游自己会掐断模型那一轮(实测);只有我们自己在念的那段(speech_text_buffer)才要取消。多发的取消可能掐掉上游刚开始的新回答
          return speaking !== null ? [f] : [];
        }
        default:
          return [f];
      }
    },

    in(m) {
      const out: any[] = [];
      switch (m?.type) {
        case 'response.output_audio.started':
          beginResponse(out, m.response_id);
          break;
        case 'response.output_audio.delta':
          beginResponse(out, m.response_id);
          if (typeof m.delta === 'string') out.push({ type: 'response.audio.delta', delta: m.delta });
          break;
        case 'response.output_audio.done':
          // speech_text_buffer 念的那段没有字的事件:声音念完就把那段话当这轮的转写交出去
          if (inResponse && speaking !== null && !replyText) { replyText = speaking; out.push({ type: 'response.audio_transcript.done', transcript: speaking }); }
          break;
        case 'response.output_text.delta': {
          beginResponse(out, m.response_id);
          const d = typeof m.delta === 'string' ? m.delta : '';
          replyText += d;
          out.push({ type: 'response.audio_transcript.delta', delta: d });
          break;
        }
        case 'response.output_text.done': {
          beginResponse(out, m.response_id);
          const text = typeof m.text === 'string' && m.text ? m.text : replyText;
          replyText = text;
          out.push({ type: 'response.audio_transcript.done', transcript: text });
          break;
        }
        case 'response.function_call_arguments.done': {
          beginResponse(out, m.response_id);
          const items: any[] = Array.isArray(m.items) ? m.items : [m];
          for (const it of items) {
            const call = { type: 'function_call' as const, name: String(it?.name || ''), call_id: String(it?.call_id || ''), arguments: typeof it?.arguments === 'string' ? it.arguments : JSON.stringify(it?.arguments ?? {}) };
            calls.push(call);
            const responseId = it?.response_id ?? m.response_id;
            out.push({ type: 'response.function_call_arguments.done', name: call.name, call_id: call.call_id, arguments: call.arguments,
              ...(typeof responseId === 'string' ? { response_id: responseId } : {}) });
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
          curItem = null;
          out.push({ type: 'input_audio_buffer.speech_started', item_id: userItem(m) });
          break;
        case 'conversation.item.input_audio_transcription.delta':
          userItem(m); // delta 是累计全文,客户端不用,不转
          break;
        case 'conversation.item.input_audio_transcription.completed': {
          const id = userItem(m);
          curItem = null;
          if (finals.has(id)) break; // 同一句重发的最终稿:不再落第二条
          finals.add(id);
          if (finals.size > 128) { const keep = [...finals].slice(-64); finals.clear(); keep.forEach((x) => finals.add(x)); }
          out.push({ type: 'input_audio_buffer.speech_stopped', item_id: id });
          commit(out, id);
          out.push({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: String(m.text ?? m.transcript ?? '') });
          curItem = null;
          break;
        }
        case 'conversation.item.input_audio_transcription.failed': {
          const id = userItem(m);
          out.push({ type: 'input_audio_buffer.speech_stopped', item_id: id }); // 界面别一直停在「在听」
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
    pending: () => queue.length > 0,
    drain: () => queue.splice(0),
  };
}
