import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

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
