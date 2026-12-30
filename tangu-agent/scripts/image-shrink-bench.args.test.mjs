import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { BackpressureTracker, takePendingForResponse, updateStagePeak } from './image-shrink-bench.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'image-shrink-bench.mjs');

test('rejects an invalid concurrency list before starting a backend', () => {
  const result = spawnSync(process.execPath, [script, '--concurrency=bogus', '--skip-rust', '--only=jpeg-wide'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.match(`${result.stdout}\n${result.stderr}`, /--concurrency must be a comma-separated list/);
});

test('rejects an explicitly empty concurrency list instead of applying the default', () => {
  const result = spawnSync(process.execPath, [script, '--concurrency=', '--skip-rust', '--only=jpeg-wide'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.match(`${result.stdout}\n${result.stderr}`, /--concurrency must be a comma-separated list/);
});

test('routes only an exact response id and does not deliver a late id to a new request', () => {
  const old = { value: 'old' };
  const waiting = new Map([['old-id', old]]);
  assert.equal(takePendingForResponse(waiting, { id: 'old-id' }), old);
  const replacement = { value: 'replacement' };
  waiting.set('replacement-id', replacement);
  assert.equal(takePendingForResponse(waiting, { id: 'old-id' }), null);
  assert.equal(waiting.get('replacement-id'), replacement);
  assert.equal(takePendingForResponse(waiting, { ok: true }), null);
  assert.deepEqual([...waiting.keys()], ['replacement-id']);
  assert.equal(takePendingForResponse(waiting, { id: 'replacement-id' }), replacement);
  assert.equal(waiting.size, 0);
});

test('counts one drain per blocked-write cycle and resets each stage', () => {
  const tracker = new BackpressureTracker();
  tracker.begin();
  tracker.recordWrite(false);
  tracker.recordWrite(false);
  tracker.recordDrain();
  tracker.recordDrain();
  assert.deepEqual(tracker.snapshot(), { writesBlocked: 2, drainEvents: 1 });
  tracker.end();
  tracker.recordDrain();
  tracker.begin();
  assert.deepEqual(tracker.snapshot(), { writesBlocked: 0, drainEvents: 0 });
});

test('does not let an old async RSS sample update a newer stage', () => {
  const stage = { active: true, token: 2, peak: { rssBytes: 100 } };
  updateStagePeak(stage, 1, { rssBytes: 10_000, source: 'old', stageToken: 1 });
  assert.equal(stage.peak.rssBytes, 100);
  updateStagePeak(stage, 2, { rssBytes: 200, source: 'current', stageToken: 2 });
  assert.equal(stage.peak.rssBytes, 200);
});
