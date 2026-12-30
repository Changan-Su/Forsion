import { describe, expect, it } from 'vitest';
import { fitImageUrlWithGeometryAsync } from './imageShrink.js';
import { NativeImageWorker } from './imageShrinkNative.js';
import { PNG } from 'pngjs';

const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

function workerScript(mode: 'fit' | 'unchanged' | 'no-id' | 'malformed' | 'null' | 'error' | 'hang' | 'slow-fit' | 'slow-echo-fit'): string {
  return `
    process.stdin.setEncoding('utf8');
    let pending = '';
    process.stdin.on('data', (chunk) => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (!line.trim()) continue;
        const request = JSON.parse(line);
        const mode = ${JSON.stringify(mode)};
        if (mode === 'hang') continue;
        if (mode === 'null') { process.stdout.write('null\\n'); continue; }
        let response;
        if (mode === 'fit' || mode === 'slow-fit') response = { ok: true, id: request.id, imageBase64: ${JSON.stringify(JPEG_BASE64)}, mime: 'image/jpeg', width: 1, height: 1, fromWidth: 2, fromHeight: 2 };
        else if (mode === 'slow-echo-fit') {
          const input = Buffer.from(request.imageBase64, 'base64');
          response = { ok: true, id: request.id, imageBase64: ${JSON.stringify(JPEG_BASE64)}, mime: 'image/jpeg', width: request.maxEdge || 1, height: 1, fromWidth: (input[0] || 0) + 1, fromHeight: 1 };
        }
        else if (mode === 'unchanged') response = { ok: true, id: request.id, unchanged: true };
        else if (mode === 'no-id') response = { ok: true, imageBase64: ${JSON.stringify(JPEG_BASE64)}, mime: 'image/jpeg', width: 1, height: 1, fromWidth: 2, fromHeight: 2 };
        else if (mode === 'error') response = { ok: false, id: request.id, error: 'fixture error' };
        else response = { ok: true, id: request.id };
        if (mode === 'slow-fit' || mode === 'slow-echo-fit') setTimeout(() => process.stdout.write(JSON.stringify(response) + '\\n'), 80);
        else process.stdout.write(JSON.stringify(response) + '\\n');
      }
    });
  `;
}

function makeWorker(mode: Parameters<typeof workerScript>[0], timeoutMs = 2_000, options: ConstructorParameters<typeof NativeImageWorker>[0] = {}): NativeImageWorker {
  return new NativeImageWorker({
    command: process.execPath,
    args: ['--input-type=module', '-e', workerScript(mode)],
    timeoutMs,
    ...options,
  });
}

describe('NativeImageWorker', () => {
  it('returns a fitted image and keeps the worker available for another request', async () => {
    const worker = makeWorker('fit');
    try {
      const first = await worker.fit(Buffer.from('source'), { keepSize: true, maxEdge: 1568 });
      const second = await worker.fit(Buffer.from('source'));
      expect(first.kind).toBe('fitted');
      expect(second.kind).toBe('fitted');
      if (first.kind === 'fitted') {
        expect(first.fit.buf).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        expect(first.fit.mime).toBe('image/jpeg');
        expect(first.fit.width).toBe(1);
        expect(first.fit.fromWidth).toBe(2);
      }
    } finally {
      await worker.dispose();
    }
  });

  it('accepts an unchanged response', async () => {
    const unchanged = makeWorker('unchanged');
    try {
      expect((await unchanged.fit(Buffer.from('source'))).kind).toBe('unchanged');
    } finally {
      await unchanged.dispose();
    }
  });

  it('turns worker errors and malformed success responses into TypeScript fallback signals', async () => {
    const errorWorker = makeWorker('error');
    const malformedWorker = makeWorker('malformed');
    const missingIdWorker = makeWorker('no-id');
    try {
      const error = await errorWorker.fit(Buffer.from('source'));
      const malformed = await malformedWorker.fit(Buffer.from('source'));
      const missingId = await missingIdWorker.fit(Buffer.from('source'));
      expect(error).toMatchObject({ kind: 'fallback', reason: 'worker-error' });
      expect(malformed).toMatchObject({ kind: 'fallback', reason: 'protocol-error' });
      expect(missingId).toMatchObject({ kind: 'fallback', reason: 'protocol-error' });
    } finally {
      await errorWorker.dispose();
      await malformedWorker.dispose();
      await missingIdWorker.dispose();
    }
  });

  it('returns a spawn fallback when the configured executable is unavailable', async () => {
    const worker = new NativeImageWorker({ command: 'forsion-image-worker-that-does-not-exist' });
    const result = await worker.fit(Buffer.from('source'));
    expect(result.kind).toBe('fallback');
    if (result.kind === 'fallback') expect(result.reason).toBe('spawn-error');
    await worker.dispose();
  });

  it('does not turn cancellation into fallback', async () => {
    const worker = makeWorker('hang', 5_000);
    const controller = new AbortController();
    try {
      const pending = worker.fit(Buffer.from('source'), {}, controller.signal);
      controller.abort(new Error('caller cancelled'));
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await worker.dispose();
    }
  });

  it('falls back unrelated requests when one cancellation stops the shared worker', async () => {
    const worker = makeWorker('hang', 5_000);
    const controller = new AbortController();
    try {
      const cancelled = worker.fit(Buffer.from('first'), {}, controller.signal);
      const other = worker.fit(Buffer.from('second'));
      controller.abort(new Error('caller cancelled'));
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      await expect(other).resolves.toMatchObject({ kind: 'fallback', reason: 'worker-error' });
    } finally {
      await worker.dispose();
    }
  });

  it('treats a JSON null response as a protocol fallback', async () => {
    const worker = makeWorker('null');
    try {
      await expect(worker.fit(Buffer.from('source'))).resolves.toMatchObject({ kind: 'fallback', reason: 'protocol-error' });
    } finally {
      await worker.dispose();
    }
  });

  it('falls back after the worker deadline', async () => {
    const worker = makeWorker('hang', 80);
    try {
      const result = await worker.fit(Buffer.from('source'));
      expect(result).toMatchObject({ kind: 'fallback', reason: 'timeout' });
    } finally {
      await worker.dispose();
    }
  });

  it('returns a bounded-input fallback before starting the worker', async () => {
    const worker = makeWorker('fit', 2_000, { maxInputBytes: 4 });
    try {
      await expect(worker.fit(Buffer.alloc(5))).resolves.toMatchObject({
        kind: 'fallback',
        reason: 'input-too-large',
      });
      expect((worker as unknown as { child: unknown }).child).toBeNull();
    } finally {
      await worker.dispose();
    }
  });

  it('bounds in-flight work and rejects an overfull waiting queue', async () => {
    const worker = makeWorker('slow-fit', 2_000, { maxInFlight: 1, maxQueueLength: 1 });
    try {
      const first = worker.fit(Buffer.from('first'));
      const second = worker.fit(Buffer.from('second'));
      const third = worker.fit(Buffer.from('third'));
      await new Promise((resolve) => setImmediate(resolve));
      const state = worker as unknown as { pending: Map<unknown, unknown>; queue: unknown[] };
      expect(state.pending.size).toBe(1);
      expect(state.queue).toHaveLength(1);
      await expect(third).resolves.toMatchObject({ kind: 'fallback', reason: 'queue-overflow' });
      await expect(first).resolves.toMatchObject({ kind: 'fitted' });
      await expect(second).resolves.toMatchObject({ kind: 'fitted' });
    } finally {
      await worker.dispose();
    }
  });

  it('removes an aborted queued request and continues with later work', async () => {
    const worker = makeWorker('slow-fit', 2_000, { maxInFlight: 1, maxQueueLength: 2 });
    const controller = new AbortController();
    try {
      const first = worker.fit(Buffer.from('first'));
      const cancelled = worker.fit(Buffer.from('cancelled'), {}, controller.signal);
      const third = worker.fit(Buffer.from('third'));
      controller.abort(new Error('queued cancellation'));
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      await expect(first).resolves.toMatchObject({ kind: 'fitted' });
      await expect(third).resolves.toMatchObject({ kind: 'fitted' });
    } finally {
      await worker.dispose();
    }
  });

  it('snapshots input bytes and options before a request waits in the queue', async () => {
    const worker = makeWorker('slow-echo-fit', 2_000, { maxInFlight: 1, maxQueueLength: 1 });
    const input = Buffer.from([0x10]);
    const options = { maxEdge: 77 };
    try {
      const first = worker.fit(Buffer.from('first'));
      const second = worker.fit(input, options);
      input[0] = 0x20;
      options.maxEdge = 99;
      await expect(first).resolves.toMatchObject({ kind: 'fitted' });
      const result = await second;
      expect(result).toMatchObject({ kind: 'fitted' });
      if (result.kind === 'fitted') {
        expect(result.fit.width).toBe(77);
        expect(result.fit.fromWidth).toBe(0x11);
      }
    } finally {
      await worker.dispose();
    }
  });

  it('uses the timeout reason for queued requests cleared by an in-flight timeout', async () => {
    const worker = makeWorker('hang', 80, { maxInFlight: 1, maxQueueLength: 1 });
    try {
      const first = worker.fit(Buffer.from('first'));
      const second = worker.fit(Buffer.from('second'));
      await expect(first).resolves.toMatchObject({ kind: 'fallback', reason: 'timeout' });
      await expect(second).resolves.toMatchObject({ kind: 'fallback', reason: 'timeout' });
    } finally {
      await worker.dispose();
    }
  });

  it('waits for stdin drain before dispatching the next request', async () => {
    const worker = makeWorker('fit', 2_000, { maxInFlight: 2 });
    try {
      const child = (worker as unknown as {
        ensureChild: () => {
          stdin: {
            _writableState?: { highWaterMark: number };
            write: (...args: unknown[]) => boolean;
            emit: (event: string, ...args: unknown[]) => boolean;
          };
        };
      }).ensureChild();
      if (!child.stdin._writableState) throw new Error('test child stdin state is unavailable');
      // A one-byte high-water mark makes the first JSONL write report
      // backpressure. Hold the real drain event behind a test gate so the
      // second frame's write is observable before and after the release.
      child.stdin._writableState.highWaterMark = 1;
      const originalWrite = child.stdin.write.bind(child.stdin);
      const originalEmit = child.stdin.emit.bind(child.stdin);
      const writes: string[] = [];
      let firstWrite!: () => void;
      const firstWriteObserved = new Promise<void>((resolve) => { firstWrite = resolve; });
      let holdDrain = true;
      let heldDrainArgs: unknown[] | undefined;
      child.stdin.emit = ((event: string, ...args: unknown[]) => {
        if (event === 'drain' && holdDrain) {
          heldDrainArgs = args;
          return true;
        }
        return originalEmit(event, ...args);
      }) as typeof child.stdin.emit;
      child.stdin.write = ((chunk: unknown, ...args: unknown[]) => {
        writes.push(String(chunk));
        if (writes.length === 1) firstWrite();
        // Force the adapter down its backpressure path even when the host
        // stream flushes the frame immediately. The real write still reaches
        // the worker, while the test gate owns the drain notification.
        originalWrite(chunk, ...args);
        return writes.length === 1 ? false : true;
      }) as typeof child.stdin.write;
      const first = worker.fit(Buffer.alloc(128, 7));
      const second = worker.fit(Buffer.from('second'));
      await firstWriteObserved;
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain('"op":"fit_image"');
      holdDrain = false;
      originalEmit('drain', ...(heldDrainArgs ?? []));
      await expect(first).resolves.toMatchObject({ kind: 'fitted' });
      await expect(second).resolves.toMatchObject({ kind: 'fitted' });
      expect(writes).toHaveLength(2);
    } finally {
      await worker.dispose();
    }
  });

  it('removes a timed-out request abort listener before restarting the worker', async () => {
    const worker = makeWorker('hang', 80);
    const controller = new AbortController();
    try {
      await expect(worker.fit(Buffer.from('first'), {}, controller.signal))
        .resolves.toMatchObject({ kind: 'fallback', reason: 'timeout' });
      const second = worker.fit(Buffer.from('second'));
      controller.abort(new Error('late cancellation'));
      await expect(second).resolves.toMatchObject({ kind: 'fallback', reason: 'timeout' });
    } finally {
      await worker.dispose();
    }
  });

  it('ignores an exit event from an old worker after a new worker starts', async () => {
    const worker = makeWorker('hang', 80);
    const first = worker.fit(Buffer.from('first'));
    const oldChild = (worker as unknown as { child: { emit: (event: string, ...args: unknown[]) => boolean } }).child;
    expect(oldChild).toBeTruthy();
    const disposed = worker.dispose();
    const second = worker.fit(Buffer.from('second'));
    oldChild.emit('exit', 0, null);
    await expect(first).resolves.toMatchObject({ kind: 'fallback', reason: 'worker-error' });
    await expect(second).resolves.toMatchObject({ kind: 'fallback', reason: 'timeout' });
    await disposed;
  });

  it('keeps the existing MIME normalization on the async path', async () => {
    const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 0, 0, 255]) });
    const url = `data:image/jpeg;base64,${png.toString('base64')}`;
    const result = await fitImageUrlWithGeometryAsync(url);
    expect(result.url).toMatch(/^data:image\/png;base64,/);
  });
});
