import { describe, expect, it } from 'vitest';
import { fitImageUrlWithGeometryAsync } from './imageShrink.js';
import { NativeImageWorker } from './imageShrinkNative.js';
import { PNG } from 'pngjs';

const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

function workerScript(mode: 'fit' | 'unchanged' | 'no-id' | 'malformed' | 'null' | 'error' | 'hang'): string {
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
        if (mode === 'fit') response = { ok: true, id: request.id, imageBase64: ${JSON.stringify(JPEG_BASE64)}, mime: 'image/jpeg', width: 1, height: 1, fromWidth: 2, fromHeight: 2 };
        else if (mode === 'unchanged') response = { ok: true, id: request.id, unchanged: true };
        else if (mode === 'no-id') response = { ok: true, imageBase64: ${JSON.stringify(JPEG_BASE64)}, mime: 'image/jpeg', width: 1, height: 1, fromWidth: 2, fromHeight: 2 };
        else if (mode === 'error') response = { ok: false, id: request.id, error: 'fixture error' };
        else response = { ok: true, id: request.id };
        process.stdout.write(JSON.stringify(response) + '\\n');
      }
    });
  `;
}

function makeWorker(mode: Parameters<typeof workerScript>[0], timeoutMs = 2_000): NativeImageWorker {
  return new NativeImageWorker({
    command: process.execPath,
    args: ['--input-type=module', '-e', workerScript(mode)],
    timeoutMs,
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
