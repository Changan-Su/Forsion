/**
 * The single-file engine behaves like the separate files (scripts/engine-bundle-parity.mjs): it is built from dist/, both
 * are started, and every GET route without parameters answers the same.
 *
 * Runs against dist/ (npm run build first); skipped when there is none, like the other dist checks.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

describe.skipIf(!existsSync(at('../dist/standalone/main.js')))('single-file engine (dist)', () => {
  it('answers like the separate files', () => {
    const r = spawnSync(process.execPath, [at('../scripts/engine-bundle-parity.mjs')], { encoding: 'utf8', timeout: 280_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  }, 300_000);
});
