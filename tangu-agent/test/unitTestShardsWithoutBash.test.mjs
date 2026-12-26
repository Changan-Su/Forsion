import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));

// Runs unitTestShards.test.mjs with no programs on PATH and splits its results by whether they need Bash.
async function runWithoutBash(ci) {
  const dir = mkdtempSync(join(tmpdir(), 'unit-shards-no-bash-'));
  try {
    const bin = join(dir, 'bin');
    const setup = join(dir, 'platform.mjs');
    const config = join(dir, 'vitest.config.mjs');
    const output = join(dir, 'report.json');
    mkdirSync(bin);
    // Only the test worker reports Linux. Vitest itself still loads native modules for the real one.
    writeFileSync(setup, "Object.defineProperty(process, 'platform', { value: 'linux' });");
    writeFileSync(config, `export default ${JSON.stringify({
      root, test: { include: ['test/unitTestShards.test.mjs'], setupFiles: [setup], cache: false },
    })};`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(path|ci|vitest.*)$/i.test(key)));
    // Not spawnSync: Vitest reports an error when a worker stops responding for a minute.
    const status = await new Promise(resolve => execFile(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config,
      '--reporter=json', '--outputFile.json=' + output], { cwd: root, env: { ...env, PATH: bin, ...(ci && { CI: 'true' }) } },
    error => resolve(error ? error.code : 0)));
    const tests = JSON.parse(readFileSync(output, 'utf8')).testResults.flatMap(file => file.assertionResults);
    const needsBash = test => test.title.endsWith('with the workflow command');
    const others = tests.filter(test => !needsBash(test));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter(test => test.status !== 'passed')).toEqual([]);
    return { status, workflow: tests.filter(needsBash) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('skips only the workflow commands without Bash outside CI', { timeout: 180_000 }, async () => {
  const { status, workflow } = await runWithoutBash(false);
  expect(workflow.map(test => test.status)).toEqual(['skipped', 'skipped']);
  expect(status).toBe(0);
});

it('fails without Bash on Linux CI', { timeout: 180_000 }, async () => {
  const { status, workflow } = await runWithoutBash(true);
  expect(workflow.map(test => test.status)).toEqual(['failed', 'failed']);
  for (const test of workflow) expect(test.failureMessages.join('\n')).toContain('Linux CI needs Bash');
  expect(status).toBe(1);
});
