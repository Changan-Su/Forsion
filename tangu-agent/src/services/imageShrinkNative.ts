import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FittedImage } from './imageShrink.js';

/**
 * Result of asking the optional native image worker to fit one image.
 * `fallback` means the TypeScript implementation remains authoritative for this
 * input. Cancellation is deliberately represented by an AbortError rejection,
 * rather than by this union.
 */
export type NativeImageFitResult =
  | { kind: 'fitted'; fit: FittedImage }
  | { kind: 'unchanged' }
  | { kind: 'fallback'; reason: NativeImageFallbackReason; detail?: string };

export type NativeImageFallbackReason =
  | 'not-configured'
  | 'spawn-error'
  | 'write-error'
  | 'worker-error'
  | 'protocol-error'
  | 'timeout'
  | 'input-too-large'
  | 'queue-overflow';

export interface NativeImageFitOptions {
  keepSize?: boolean;
  maxEdge?: number;
  maxPixels?: number;
  keepBytes?: number;
  minSaving?: number;
  maxDecodePixels?: number;
  jpegQuality?: number;
}

export interface NativeImageWorkerOptions {
  /** Worker executable. Defaults to TANGU_IMAGE_WORKER/FORSION_IMAGE_WORKER, then the bundled release binary. */
  command?: string;
  /** Arguments before the worker's JSONL stdin/stdout loop. */
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Maximum JSONL frame size accepted from the worker. */
  maxFrameBytes?: number;
  /** Maximum raw input bytes retained or sent to the native worker. */
  maxInputBytes?: number;
  /** Alias for maxInputBytes for callers that think in protocol frame limits. */
  maxRequestBytes?: number;
  /** Maximum requests sent to the persistent worker without a response. */
  maxInFlight?: number;
  /** Maximum raw bytes retained in the waiting queue. */
  maxQueuedBytes?: number;
  /** Maximum number of requests retained in the waiting queue. */
  maxQueueLength?: number;
}

interface PendingRequest {
  resolve: (result: NativeImageFitResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface QueuedRequest {
  id: string;
  buf: Buffer;
  options: NativeImageFitOptions;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: NativeImageFitResult) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface NativeResponse {
  id?: unknown;
  ok?: unknown;
  unchanged?: unknown;
  imageBase64?: unknown;
  mime?: unknown;
  width?: unknown;
  height?: unknown;
  fromWidth?: unknown;
  fromHeight?: unknown;
  error?: unknown;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_FRAME_BYTES = 64 * 1024 * 1024;
// A 16 MiB compressed image is already larger than the normal model upload
// budget.  Keeping the limit below the 64 MiB output-frame cap also bounds the
// base64 request expansion and the number of bytes retained by the adapter.
const DEFAULT_MAX_INPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_IN_FLIGHT = 4;
const DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_QUEUE_LENGTH = 16;
const WORKER_ENV_KEYS = ['TANGU_IMAGE_WORKER', 'FORSION_IMAGE_WORKER'] as const;

function detailOf(value: unknown): string | undefined {
  const message = value instanceof Error ? value.message : String(value ?? '');
  const clean = message.replace(/[\r\n]+/g, ' ').trim();
  return clean ? clean.slice(0, 240) : undefined;
}

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  const error = new Error(reason instanceof Error ? reason.message : 'Native image operation cancelled');
  error.name = 'AbortError';
  return error;
}

function configuredCommand(options: NativeImageWorkerOptions): string | undefined {
  if (options.command?.trim()) return options.command.trim();
  for (const key of WORKER_ENV_KEYS) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  const executable = process.platform === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker';
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bundled = resolve(packageRoot, 'native', 'image-worker', 'target', 'release', executable);
  return existsSync(bundled) ? bundled : undefined;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validFitResponse(response: NativeResponse): response is NativeResponse & {
  imageBase64: string;
  mime: 'image/jpeg';
  width: number;
  height: number;
  fromWidth: number;
  fromHeight: number;
} {
  return typeof response.imageBase64 === 'string'
    && response.imageBase64.length > 0
    && response.mime === 'image/jpeg'
    && positiveInteger(response.width)
    && positiveInteger(response.height)
    && positiveInteger(response.fromWidth)
    && positiveInteger(response.fromHeight);
}

/**
 * Persistent JSONL adapter for the optional Rust image worker.
 *
 * The process is started only when a command is supplied explicitly, through
 * TANGU_IMAGE_WORKER/FORSION_IMAGE_WORKER, or when the bundled release binary
 * exists. A worker failure never changes the TypeScript result by itself.
 * Callers receive `fallback` and can invoke
 * `fitImageForModel` with the original bytes. An aborted caller receives an
 * AbortError and the worker is terminated so a cancelled fit cannot continue
 * consuming CPU in the background. Other requests in the same worker resolve
 * as fallback results because the JSONL protocol has no cancellation frame.
 */
export class NativeImageWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = '';
  private readonly pending = new Map<string, PendingRequest>();
  private readonly command?: string;
  private readonly args: readonly string[];
  private readonly cwd?: string;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly maxFrameBytes: number;
  private readonly maxInputBytes: number;
  private readonly maxInFlight: number;
  private readonly maxQueuedBytes: number;
  private readonly maxQueueLength: number;
  private readonly queue: QueuedRequest[] = [];
  private queuedBytes = 0;
  private inFlight = 0;
  private writeBusy = false;
  private drainListener?: () => void;
  private drainChild: ChildProcessWithoutNullStreams | null = null;
  private stopping = false;

  constructor(options: NativeImageWorkerOptions = {}) {
    this.command = configuredCommand(options);
    this.args = options.args ?? [];
    this.cwd = options.cwd;
    this.env = options.env;
    this.timeoutMs = positiveInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    this.maxFrameBytes = positiveInteger(options.maxFrameBytes) ? options.maxFrameBytes : DEFAULT_MAX_FRAME_BYTES;
    this.maxInputBytes = positiveInteger(options.maxInputBytes)
      ? options.maxInputBytes
      : positiveInteger(options.maxRequestBytes)
        ? options.maxRequestBytes
        : DEFAULT_MAX_INPUT_BYTES;
    this.maxInFlight = positiveInteger(options.maxInFlight) ? options.maxInFlight : DEFAULT_MAX_IN_FLIGHT;
    this.maxQueuedBytes = positiveInteger(options.maxQueuedBytes) ? options.maxQueuedBytes : DEFAULT_MAX_QUEUED_BYTES;
    this.maxQueueLength = positiveInteger(options.maxQueueLength) ? options.maxQueueLength : DEFAULT_MAX_QUEUE_LENGTH;
  }

  get configured(): boolean {
    return !!this.command;
  }

  async fit(buf: Buffer, options: NativeImageFitOptions = {}, signal?: AbortSignal): Promise<NativeImageFitResult> {
    if (!this.command) return { kind: 'fallback', reason: 'not-configured' };
    if (signal?.aborted) throw abortError(signal);

    // Check the raw bytes before base64 encoding.  This is deliberately a
    // fallback result so the existing TypeScript path remains authoritative for
    // unusually large or unsupported inputs.
    if (buf.length > this.maxInputBytes) {
      return { kind: 'fallback', reason: 'input-too-large', detail: `Input exceeds ${this.maxInputBytes} bytes` };
    }
    // Callers commonly reuse a scratch Buffer and options object while several
    // image requests are queued. Snapshot both before retaining them so the
    // worker sees the bytes and options from this call, even if the caller
    // mutates its objects before dispatch reaches the queue head.
    const input = Buffer.from(buf);
    const requestOptions = { ...options };
    if (this.queue.length >= this.maxQueueLength || this.queuedBytes + input.length > this.maxQueuedBytes) {
      return { kind: 'fallback', reason: 'queue-overflow', detail: 'Native image worker queue is full' };
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensureChild();
    } catch (error) {
      return { kind: 'fallback', reason: 'spawn-error', detail: detailOf(error) };
    }

    return await new Promise<NativeImageFitResult>((resolve, reject) => {
      const id = randomUUID();
      let queued!: QueuedRequest;
      const timer = setTimeout(() => this.onTimeout(id), this.timeoutMs);
      queued = { id, buf: input, options: requestOptions, timer, resolve, reject, signal };
      if (signal) {
        queued.onAbort = () => {
          const index = this.queue.indexOf(queued);
          if (index < 0) return;
          this.queue.splice(index, 1);
          this.queuedBytes -= queued.buf.length;
          clearTimeout(queued.timer);
          this.removeQueuedAbortListener(queued);
          reject(abortError(signal));
          this.pump();
        };
        signal.addEventListener('abort', queued.onAbort, { once: true });
      }
      this.queue.push(queued);
      this.queuedBytes += input.length;
      this.pump(child);
    });
  }

  async dispose(): Promise<void> {
    this.stop(new Error('Native image worker disposed'));
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed) return this.child;
    this.stopping = false;
    const child = spawn(this.command!, [...this.args], {
      cwd: this.cwd,
      env: this.env ? { ...process.env, ...this.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk, child));
    child.stdin.on('error', (error) => this.onChildFailure('write-error', error, child));
    child.stderr.resume();
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      (stream as unknown as { unref?: () => void }).unref?.();
    }
    const cleanupOnExit = () => {
      if (!child.killed) {
        try { child.kill(); } catch { /* process is already exiting */ }
      }
    };
    process.once('exit', cleanupOnExit);
    child.on('error', (error) => this.onChildFailure('spawn-error', error, child));
    child.on('exit', (code, signal) => {
      process.removeListener('exit', cleanupOnExit);
      if (this.child === child && !this.stopping) {
        this.onChildFailure('worker-error', new Error(`Native image worker exited (${code ?? 'null'}, ${signal ?? 'none'})`), child);
      }
      if (this.child === child) this.child = null;
    });
    return child;
  }

  private onStdout(chunk: string, source?: ChildProcessWithoutNullStreams): void {
    if (source && this.child !== source) return;
    this.stdoutBuffer += chunk;
    if (Buffer.byteLength(this.stdoutBuffer, 'utf8') > this.maxFrameBytes) {
      this.onChildFailure('protocol-error', new Error('Native image worker frame exceeds the limit'), source);
      return;
    }
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n');
      if (newline < 0) return;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let response: unknown;
      try {
        response = JSON.parse(line);
      } catch (error) {
        this.onChildFailure('protocol-error', error, source);
        return;
      }
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        this.onChildFailure('protocol-error', new Error('Native image worker response is not an object'), source);
        return;
      }
      this.resolveResponse(response as NativeResponse);
    }
  }

  private removeAbortListener(pending: PendingRequest): void {
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener('abort', pending.onAbort);
      pending.onAbort = undefined;
    }
  }

  private removeQueuedAbortListener(queued: QueuedRequest): void {
    if (queued.signal && queued.onAbort) {
      queued.signal.removeEventListener('abort', queued.onAbort);
      queued.onAbort = undefined;
    }
  }

  private pump(source: ChildProcessWithoutNullStreams = this.child!): void {
    if (!source || this.child !== source || this.stopping || this.writeBusy) return;
    while (this.inFlight < this.maxInFlight && this.queue.length > 0 && !this.writeBusy) {
      const queued = this.queue.shift()!;
      this.queuedBytes -= queued.buf.length;
      this.removeQueuedAbortListener(queued);
      if (queued.signal?.aborted) {
        queued.reject(abortError(queued.signal));
        continue;
      }
      this.dispatch(source, queued);
    }
  }

  private dispatch(source: ChildProcessWithoutNullStreams, queued: QueuedRequest): void {
    const pending: PendingRequest = {
      resolve: queued.resolve,
      reject: queued.reject,
      timer: queued.timer,
      signal: queued.signal,
    };
    if (queued.signal) {
      pending.onAbort = () => {
        this.pending.delete(queued.id);
        this.inFlight = Math.max(0, this.inFlight - 1);
        clearTimeout(queued.timer);
        this.removeAbortListener(pending);
        const error = abortError(queued.signal);
        this.stop(error, queued.id);
        queued.reject(error);
      };
      queued.signal.addEventListener('abort', pending.onAbort, { once: true });
    }
    this.pending.set(queued.id, pending);
    this.inFlight++;
    let request: string;
    try {
      request = JSON.stringify({
        id: queued.id,
        op: 'fit_image',
        imageBase64: queued.buf.toString('base64'),
        keepSize: queued.options.keepSize === true,
        maxEdge: queued.options.maxEdge,
        maxPixels: queued.options.maxPixels,
        keepBytes: queued.options.keepBytes,
        minSaving: queued.options.minSaving,
        maxDecodePixels: queued.options.maxDecodePixels,
        jpegQuality: queued.options.jpegQuality,
      }) + '\n';
    } catch (error) {
      this.resolveFallback(queued.id, 'write-error', error);
      return;
    }
    try {
      const canContinue = source.stdin.write(request, (error) => {
        if (error) this.onChildFailure('write-error', error, source);
      });
      if (!canContinue) this.waitForDrain(source);
      else this.pump(source);
    } catch (error) {
      this.onChildFailure('write-error', error, source);
    }
  }

  private waitForDrain(source: ChildProcessWithoutNullStreams): void {
    this.writeBusy = true;
    this.drainChild = source;
    const onDrain = () => {
      if (this.drainListener !== onDrain) return;
      this.drainListener = undefined;
      this.drainChild = null;
      this.writeBusy = false;
      this.pump(source);
    };
    this.drainListener = onDrain;
    source.stdin.once('drain', onDrain);
  }

  private onTimeout(id: string): void {
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      this.inFlight = Math.max(0, this.inFlight - 1);
      this.removeAbortListener(pending);
      const error = new Error('Native image worker timed out');
      this.stop(error, undefined, 'timeout');
      pending.resolve({ kind: 'fallback', reason: 'timeout' });
      return;
    }
    const index = this.queue.findIndex((queued) => queued.id === id);
    if (index < 0) return;
    const [queued] = this.queue.splice(index, 1);
    this.queuedBytes -= queued.buf.length;
    this.removeQueuedAbortListener(queued);
    queued.resolve({ kind: 'fallback', reason: 'timeout' });
    this.pump();
  }

  private resolveResponse(response: NativeResponse): void {
    const id = typeof response.id === 'string' ? response.id : undefined;
    if (!id) {
      this.onChildFailure('protocol-error', new Error('Native image worker response has no id'));
      return;
    }
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    this.inFlight = Math.max(0, this.inFlight - 1);
    clearTimeout(pending.timer);
    this.removeAbortListener(pending);

    if (response.ok !== true) {
      pending.resolve({ kind: 'fallback', reason: 'worker-error', detail: detailOf(response.error) });
      this.pump();
      return;
    }
    if (response.unchanged === true) {
      pending.resolve({ kind: 'unchanged' });
      this.pump();
      return;
    }
    if (!validFitResponse(response)) {
      pending.resolve({ kind: 'fallback', reason: 'protocol-error', detail: 'Invalid fitted image response' });
      this.pump();
      return;
    }
    let output: Buffer;
    try {
      output = Buffer.from(response.imageBase64, 'base64');
    } catch (error) {
      pending.resolve({ kind: 'fallback', reason: 'protocol-error', detail: detailOf(error) });
      this.pump();
      return;
    }
    if (!output.length || output[0] !== 0xff || output[1] !== 0xd8) {
      pending.resolve({ kind: 'fallback', reason: 'protocol-error', detail: 'Worker output is not a JPEG' });
      this.pump();
      return;
    }
    pending.resolve({
      kind: 'fitted',
      fit: {
        buf: output,
        mime: 'image/jpeg',
        width: response.width,
        height: response.height,
        fromWidth: response.fromWidth,
        fromHeight: response.fromHeight,
      },
    });
    this.pump();
  }

  private resolveFallback(id: string, reason: NativeImageFallbackReason, error?: unknown): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    this.inFlight = Math.max(0, this.inFlight - 1);
    clearTimeout(pending.timer);
    this.removeAbortListener(pending);
    pending.resolve({ kind: 'fallback', reason, detail: detailOf(error) });
    this.pump();
  }

  private onChildFailure(reason: NativeImageFallbackReason, error: unknown, source?: ChildProcessWithoutNullStreams): void {
    if (source && this.child !== source) return;
    this.stopping = true;
    for (const [id] of this.pending) this.resolveFallback(id, reason, error);
    this.stop(error instanceof Error ? error : new Error(String(error)));
  }

  private stop(error: Error, rejectedId?: string, queuedReason: NativeImageFallbackReason = 'worker-error'): void {
    this.stopping = true;
    this.stdoutBuffer = '';
    if (this.drainListener && this.drainChild) {
      this.drainChild.stdin.removeListener('drain', this.drainListener);
    }
    this.drainListener = undefined;
    this.drainChild = null;
    this.writeBusy = false;
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      try { child.kill(); } catch { /* process already exited */ }
    }
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      this.removeAbortListener(pending);
      if (error.name === 'AbortError' && id === rejectedId) pending.reject(error);
      else pending.resolve({ kind: 'fallback', reason: 'worker-error', detail: detailOf(error) });
    }
    this.inFlight = 0;
    for (const queued of this.queue.splice(0)) {
      this.queuedBytes -= queued.buf.length;
      clearTimeout(queued.timer);
      this.removeQueuedAbortListener(queued);
      if (error.name === 'AbortError' && queued.id === rejectedId) queued.reject(error);
      else queued.resolve({ kind: 'fallback', reason: queuedReason, detail: detailOf(error) });
    }
    this.queuedBytes = 0;
  }
}

export function createNativeImageWorker(options: NativeImageWorkerOptions = {}): NativeImageWorker {
  return new NativeImageWorker(options);
}
