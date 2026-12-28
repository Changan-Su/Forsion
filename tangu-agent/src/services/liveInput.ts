import { maskSpans } from '../llm/outboundMask.js';

// Only extract an app from a direct command with an explicit app boundary.
// The window planner needs the entire utterance, including every restriction.
export function spokenAppRequest(first: unknown) {
  if (typeof first !== 'string' || first.length > 4000 || /[\r\n<>?？]/.test(first)) return;
  const text = first.trim().replace(/^(?:please\s+|请(?:帮我)?|帮我)\s*/i, '');
  if (/\b(?:if|unless|or|instead|without|not|never|stop|cancel|don['’]t|should|would|could|can)\b|如果|或者|还是|不要|不许|别|先不|取消|停止|吗|能否|如何|怎么|改成/i.test(text)) return;
  const app = /^在\s*([a-z][\w-]{1,47})\s*(?:里|中)\s*(?:给.{1,60}?发|发送|打开|播放|搜索|查找|点击|切换到)\S*/i.exec(text)?.[1]
    ?? /^打开\s*([a-z][\w-]{1,47})\s*的[^，。,.]+[，,]\s*(?:播放|点击|选择|搜索|切换到).+/i.exec(text)?.[1]
    ?? /^in\s+([a-z][\w-]{1,47}),\s*(?:send|message|tell|play|open|search|find|click|select)\s+\S/i.exec(text)?.[1]
    ?? /^open\s+([a-z][\w-]{1,47})\s+and\s+(?:play|click|select|search|find)\s+\S/i.exec(text)?.[1];
  if (!app || /^(?:it|this|that|here|there|the|my|your)$/i.test(app) || maskSpans(first).length) return;
  return { app, first };
}

interface Input { text: string; final: boolean; seq: number }
export interface LiveInput {
  /** The user speaks and hears the replies. False: they type. */
  voice: boolean;
  open(): { next(signal?: AbortSignal): Promise<Input>; close(): void };
}

interface Final {
  input: Input;
  taken(): void;
  unread(): void;
}

const closed = () => new Error('Live input is closed.');

// One reader owns a run until close. A write in flight still belongs to that reader.
class Reader {
  private finals: Final[] = [];
  private draft?: Input;
  private lastDraft = -1;
  private finalSeq = 0;
  private writing = 0;
  private waiting?: { resolve(value: Input): void; reject(reason: unknown): void };
  private ended = false;

  constructor(private onFinal: () => void) {}

  partial(text: string, seq: number): boolean {
    if (this.ended || seq <= this.lastDraft) return false;
    this.lastDraft = seq;
    this.draft = { text, final: false, seq };
    this.wake();
    return true;
  }

  reserve(text: string, taken: () => void, unread: () => void): Final {
    this.draft = undefined;
    this.writing++;
    this.finalSeq = Math.max(this.finalSeq + 1, this.lastDraft + 1);
    return { input: { text, final: true, seq: this.finalSeq }, taken, unread };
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
      this.onFinal();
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
  private writes = Promise.resolve();

  constructor(
    readonly emit: (callId: string, text: string) => Promise<unknown>,
    readonly hasUploads: (remote: boolean) => boolean,
    readonly voice = false,
  ) {}

  get active(): boolean { return !!this.reader; }

  open(signal: AbortSignal, onFinal: () => void) {
    signal.throwIfAborted();
    if (this.reader) throw new Error('A live input is already open for this run.');
    const reader = this.reader = new Reader(onFinal);
    const close = () => {
      if (this.reader !== reader) return;
      this.reader = undefined;
      signal.removeEventListener('abort', close);
      reader.close(signal.reason ?? closed());
    };
    signal.addEventListener('abort', close, { once: true });
    return { next: (s?: AbortSignal) => reader.next(s), close };
  }

  partial(text: string, seq: number): boolean {
    return this.reader?.partial(text, seq) ?? false;
  }

  offer(text: string, persist: () => Promise<void>, taken: () => void, unread: () => void): Promise<void> | undefined {
    const reader = this.reader;
    if (!reader) return;
    const row = reader.reserve(text, taken, unread);
    const commit = this.writes.then(persist).then(
      () => reader.finish(row),
      error => { reader.finish(); throw error; },
    );
    this.writes = commit.catch(() => {});
    return commit;
  }

  settled(): Promise<void> { return this.writes; }
}

export function bindLiveInput(run: LiveInputRun, callId: string, signal: AbortSignal) {
  const speech: string[] = [];
  const pending: Promise<unknown>[] = [];
  let turn = 0;
  let current: ReturnType<LiveInputRun['open']> | undefined;
  const liveInput: LiveInput = {
    voice: run.voice,
    open() {
      const reader = run.open(signal, () => { turn++; });
      current = reader;
      return {
        next: reader.next,
        close() {
          if (current === reader) current = undefined;
          reader.close();
        },
      };
    },
  };
  const say = (text: string) => {
    signal.throwIfAborted();
    if (typeof text !== 'string' || !text.trim() || text.length > 400) throw new Error('say needs 1 to 400 characters.');
    if (speech.length >= 60) throw new Error('say allows 60 messages per tool call.');
    for (const span of maskSpans(text).reverse()) {
      if (!span.warn) text = text.slice(0, span.s) + span.ph + text.slice(span.e);
    }
    speech.push(text);
    pending.push(run.emit(callId, text).catch(() => {}));
  };
  return {
    liveInput, say,
    modelTurn: () => current ? turn : undefined,
    suffix: () => speech.length ? '\n\n' + speech.join('\n') : '',
    settle: async () => { await Promise.all([run.settled(), ...pending]); },
  };
}
