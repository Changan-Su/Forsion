import { randomUUID } from 'node:crypto';
import { maskSpans } from '../llm/outboundMask.js';

// A dictation break can split a playlist request into two sentences. Accept only
// the complete playback forms below. Never join arbitrary commands or change the transcript.
function playbackApp(text: string): string | undefined {
  return /^在\s*([a-z][\w-]{1,47})\s*(?:里|中)\s*连按(?:两|2)次(?:底栏的)?下一首(?:歌)?[。.!！]*$/i.exec(text)?.[1]
    ?? /^打开\s*([a-z][\w-]{1,47})\s*的(?:每日推荐|推荐歌单|歌单|专辑|播放列表|我喜欢的音乐)\s*[。.]\s*播放第[，,]?\s*(?:[1-9]\d{0,3}|[一二三四五六七八九两]|[二三四五六七八九]?十[一二三四五六七八九]?)\s*首(?:歌)?[。.!！]*$/i.exec(text)?.[1]
    ?? /^in\s+([a-z][\w-]{1,47}),\s*press (?:the )?next (?:track|song)(?: button)? twice[.!]*$/i.exec(text)?.[1];
}

// Only extract an app from a direct command with an explicit app boundary.
// The window planner needs the entire utterance, including every restriction.
export function spokenAppRequest(first: unknown) {
  if (typeof first !== 'string' || first.length > 4000 || /[\r\n<>?？]/.test(first)) return;
  const text = first.trim().replace(/^(?:please\s+|请(?:帮我)?|帮我)\s*/i, '');
  if (/\b(?:if|unless|or|instead|without|not|never|stop|cancel|don['’]t|should|would|could|can)\b|如果|或者|还是|不要|不许|别|先不|取消|停止|吗|能否|如何|怎么|改成/i.test(text)) return;
  const app = /^在\s*([a-z][\w-]{1,47})\s*(?:里|中)\s*(?:给.{1,60}?发|发送|打开|播放|搜索|查找|点击|切换到)\S*/i.exec(text)?.[1]
    ?? /^打开\s*([a-z][\w-]{1,47})\s*的[^，。,.]+[，,]\s*(?:播放|点击|选择|搜索|切换到).+/i.exec(text)?.[1]
    ?? /^in\s+([a-z][\w-]{1,47}),\s*(?:send|message|tell|play|open|search|find|click|select)\s+\S/i.exec(text)?.[1]
    ?? /^open\s+([a-z][\w-]{1,47})\s+and\s+(?:play|click|select|search|find)\s+\S/i.exec(text)?.[1]
    ?? playbackApp(text);
  if (!app || /^(?:it|this|that|here|there|the|my|your)$/i.test(app) || maskSpans(first).length) return;
  return { app, first };
}

interface Input { text: string; final: boolean; seq: number }
export interface LiveInput {
  /** Whether the initial request or the last final read came from a chat-model call. */
  voice: boolean;
  /** What the user sent in this run, oldest first. Tool arguments are the model's wording, not the user's. */
  readonly said: readonly string[];
  open(): { next(signal?: AbortSignal): Promise<Input>; close(): void };
}

interface Final {
  messageId?: string;
  input: Input;
  taken(): void;
  unread(): void;
}

const closed = () => new Error('Live input is closed.');

// One reader owns a run until close. A write in flight still belongs to that reader.
class Reader {
  private finals: Final[] = [];
  private draft?: Input;
  readonly id = randomUUID();
  private draftId?: string;
  private finished = new Set<string>();
  private lastDraft = -1;
  private finalSeq = 0;
  private writing = 0;
  private waiting?: { resolve(value: Input): void; reject(reason: unknown): void };
  private ended = false;

  constructor(private onFinal: (messageId: string | undefined, text: string) => void) {}

  withdraw(id: string): void {
    this.finished.add(id);
    if (this.draftId === id) this.draft = undefined;
  }

  partial(text: string, seq: number, id: string): boolean {
    if (this.ended || this.finished.has(id)) return false;
    if (this.draftId === id && seq <= this.lastDraft) return false;
    if (this.draftId && this.draftId !== id) this.withdraw(this.draftId);
    this.lastDraft = seq;
    this.draftId = id;
    this.draft = { text, final: false, seq };
    this.wake();
    return true;
  }

  reserve(text: string, taken: () => void, unread: () => void, messageId?: string, utteranceId?: string): Final {
    const id = utteranceId ?? this.draftId;
    if (id) this.withdraw(id);
    this.writing++;
    this.finalSeq = Math.max(this.finalSeq + 1, this.lastDraft + 1);
    return { input: { text, final: true, seq: this.finalSeq }, taken, unread, messageId };
  }

  finish(row?: Final): void {
    this.writing--;
    if (row) {
      if (this.ended) row.unread();
      else this.finals.push(row);
    }
    this.wake();
  }

  private wake(): void {
    if (!this.waiting) return;
    const row = this.finals.shift();
    if (row) {
      this.onFinal(row.messageId, row.input.text);
      row.taken();
      this.waiting.resolve(row.input);
    } else if (!this.writing && this.draft) {
      this.waiting.resolve(this.draft);
      this.draft = undefined;
    }
  }

  async next(signal?: AbortSignal): Promise<Input> {
    signal?.throwIfAborted();
    if (this.ended) throw closed();
    if (this.waiting) throw new Error('Only one next() may wait at a time.');
    return new Promise<Input>((resolve, reject) => {
      const clear = () => {
        signal?.removeEventListener('abort', abort);
        this.waiting = undefined;
      };
      const abort = () => { clear(); reject(signal!.reason); };
      this.waiting = {
        resolve: value => { clear(); resolve(value); },
        reject: reason => { clear(); reject(reason); },
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.wake();
    });
  }

  close(reason: unknown): void {
    this.ended = true;
    this.waiting?.reject(reason);
    this.draft = undefined;
    for (const row of this.finals.splice(0)) row.unread();
  }
}

export class LiveInputRun {
  private reader?: Reader;
  private closeReader?: () => void;
  private writes = Promise.resolve();
  private words: string[] = [];

  constructor(
    readonly emit: (callId: string, text: string, userMessageId?: string) => Promise<unknown>,
    readonly hasUploads: (remote: boolean) => boolean,
    public voice = false,
    private readonly readerChanged?: (readerId: string | null) => void,
    private readonly superseded?: () => boolean,
  ) {}

  get said(): readonly string[] { return this.words; }

  heard(text: string): void { this.words = [...this.words, text].slice(-20); }

  get active(): boolean { return !!this.reader; }

  get readerId(): string | undefined { return this.reader?.id; }

  endReader(): void { this.closeReader?.(); }

  open(signal: AbortSignal, onFinal: (messageId: string | undefined, text: string) => void, onClose?: () => void) {
    if (this.superseded?.()) throw closed();
    signal.throwIfAborted();
    if (this.reader) throw new Error('A live input is already open for this run.');
    const reader = this.reader = new Reader(onFinal);
    const close = () => {
      if (this.reader !== reader) return;
      this.reader = undefined;
      this.closeReader = undefined;
      this.readerChanged?.(null);
      onClose?.();
      signal.removeEventListener('abort', close);
      reader.close(signal.reason ?? closed());
    };
    this.closeReader = close;
    this.readerChanged?.(reader.id);
    signal.addEventListener('abort', close, { once: true });
    return { next: (s?: AbortSignal) => reader.next(s), close };
  }

  partial(text: string, seq: number, readerId: string, utteranceId: string): boolean {
    const reader = this.reader;
    if (!reader || reader.id !== readerId) return false;
    if (!text) { reader.withdraw(utteranceId); return true; }
    return reader.partial(text, seq, utteranceId);
  }

  offer(text: string, persist: () => Promise<void>, taken: () => void, unread: () => void, messageId?: string, utteranceId?: string): Promise<void> | undefined {
    const reader = this.reader;
    if (!reader) return;
    const row = reader.reserve(text, taken, unread, messageId, utteranceId);
    const commit = this.writes.then(persist).then(
      () => reader.finish(row),
      error => { reader.finish(); throw error; },
    );
    this.writes = commit.catch(() => {});
    return commit;
  }

  settled(): Promise<void> { return this.writes; }
}

export function bindLiveInput(run: LiveInputRun, callId: string, signal: AbortSignal, turnSignal?: AbortSignal, privateResult = false): {
  liveInput: LiveInput;
  say(text: string): void;
  userTurnSignal?: AbortSignal;
  modelTurn(): number | undefined;
  suffix(): string;
  settle(): Promise<void>;
} {
  const speech: string[] = [];
  let lines = 0;
  const pending: Promise<unknown>[] = [];
  let turn = 0;
  // The loop adds consumed messages to run.said after the tool returns. The reader needs them at delivery.
  let delivered: readonly string[] | undefined;
  let userMessageId: string | undefined;
  let current: ReturnType<LiveInputRun['open']> | undefined;
  // Only the tool holding the reader keeps its turn while taking corrections.
  const permission = new AbortController();
  const revoke = () => { if (!current) permission.abort(); };
  if (turnSignal?.aborted) revoke();
  else turnSignal?.addEventListener('abort', revoke, { once: true });
  signal.addEventListener('abort', () => turnSignal?.removeEventListener('abort', revoke), { once: true });
  const liveInput: LiveInput = {
    get voice() { return run.voice; },
    get said() { return delivered ?? run.said; },
    open() {
      const reader = run.open(signal, (id, text) => {
        turn++;
        userMessageId = id;
        delivered = [...(delivered ?? run.said), text].slice(-20);
      }, () => {
        current = undefined;
        if (turnSignal?.aborted) revoke();
      });
      current = reader;
      return reader;
    },
  };
  const say = (text: string) => {
    signal.throwIfAborted();
    if (typeof text !== 'string' || !text.trim() || text.length > 400) throw new Error('say needs 1 to 400 characters.');
    if (lines >= 60) throw new Error('say allows 60 messages per tool call.');
    lines++;
    if (privateResult) return;
    for (const span of maskSpans(text).reverse()) {
      if (!span.warn) text = text.slice(0, span.s) + span.ph + text.slice(span.e);
    }
    speech.push(text);
    pending.push(run.emit(callId, text, userMessageId).catch(() => {}));
  };
  return {
    liveInput, say, userTurnSignal: turnSignal && permission.signal,
    modelTurn: () => current ? turn : undefined,
    suffix: () => speech.length ? '\n\n' + speech.join('\n') : '',
    settle: async () => { await Promise.all([run.settled(), ...pending]); },
  };
}
