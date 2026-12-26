import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { on, jobs } = parse(readFileSync(join(root, '.github/workflows/unit-tests.yml'), 'utf8'));
const commands = job => job.steps.map(step => step.run ?? '').join('\n');

it('runs all five shards on every PR and keeps the aggregate checks mandatory', () => {
  expect(on).toHaveProperty('pull_request');
  expect(on.pull_request?.paths).toBeUndefined();
  expect(on.pull_request?.['paths-ignore']).toBeUndefined();
  expect(on.push.branches).toEqual(['main']);
  for (const [suite, ids] of [['desktop', [1, 2, 3]], ['engine', [1, 2]]]) {
    const name = suite + '-shards';
    const shards = jobs[name];
    expect(shards.if).toBeUndefined();
    expect(shards.strategy['fail-fast']).toBe(false);
    expect(shards.strategy.matrix).toEqual({ shard: ids });
    const runs = shards.steps.filter(step => step.run?.includes('--shard='));
    expect(runs).toHaveLength(1);
    expect(runs[0].if).toBeUndefined();
    expect(runs[0].run).toContain('--reporter=json');
    expect(runs[0].run).toContain('--shard=${{ matrix.shard }}/' + ids.length);
    const upload = shards.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload.with.name).toBe('unit-' + suite + '-${{ matrix.shard }}');
    expect(upload.with['if-no-files-found']).toBe('error');
    expect(runs[0].run).toContain(upload.with.path.replace('${{ runner.temp }}', '$RUNNER_TEMP'));
    const gate = jobs[suite];
    const download = gate.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
    expect(download.with).toMatchObject({ pattern: 'unit-' + suite + '-*', 'merge-multiple': true });
    expect(gate.needs).toEqual([name, 'checks']);
    expect(gate.if).toContain('!cancelled()');
    expect(commands(gate)).toContain('needs.' + name + '.result');
    expect(commands(gate)).toContain('needs.checks.result');
    expect(commands(gate)).toContain('/reports/' + suite + '-{' + ids.join(',') + '}.json');
    expect(commands(gate)).toContain('ls-files --');
    expect(commands(gate)).toContain('--expect-files');
  }
});

it('runs each static check once, builds before testing and isolates the sandbox probe', () => {
  const checks = jobs.checks;
  expect(checks.strategy).toBeUndefined();
  const types = checks.steps.filter(step => step.run === 'npm run typecheck');
  expect(types.map(step => step['working-directory'] ?? checks.defaults.run['working-directory'])).toEqual(['tangu-agent', 'desktop']);
  const desktop = JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8'));
  expect(commands(checks).match(/npm run check:\w+/g)).toEqual(desktop.scripts.test.split(' && ').slice(0, -1));
  expect(commands(jobs['desktop-shards'])).not.toMatch(/npm test|npm run (check:|typecheck)/);
  const engine = jobs['engine-shards'];
  expect(commands(engine)).not.toContain('npm run typecheck');
  expect(commands(engine)).toMatch(/npm run build[\s\S]+--shard=[\s\S]+WORKSPACE_SANDBOX_REQUIRED=1/);
  expect(engine.steps.filter(step => step.run?.includes('WORKSPACE_SANDBOX_REQUIRED=1')).map(step => step.if)).toEqual(['matrix.shard == 1']);
  expect(commands(jobs.engine)).toContain('--no-skip');
});

const file = (name, ...statuses) => ({ name, assertionResults: statuses.map(status => ({ status, title: 'Work' })) });
function check(reports, expected, ...flags) {
  const dir = mkdtempSync(join(tmpdir(), 'unit-shards-'));
  try {
    const paths = reports.map((testResults, index) => {
      const path = join(dir, index + '.json');
      if (testResults !== null) writeFileSync(path, JSON.stringify({ success: true, testResults }));
      return path;
    });
    const list = join(dir, 'files.txt');
    writeFileSync(list, expected.join('\n'));
    return spawnSync(process.execPath, ['scripts/assert-vitest-report.mjs', ...paths, '--expect-files', list, ...flags],
      { cwd: root, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const desktop = 'desktop/frontend/src/Notes.test.tsx';
const engine = 'tangu-agent/src/Work.test.ts';
const dist = 'tangu-agent/test/Notes.dist.test.mjs';
const lcl = 'lcl/engine/Work.test.ts';

it('merges all three reports by path, including LCL and opt-in tests', () => {
  const optIn = 'desktop/electron/Work.test.ts';
  const result = check([[file('/one/' + desktop, 'passed')], [file('/two/' + optIn, 'skipped')], [file('/three/' + lcl, 'passed')]],
    [desktop, optIn, lcl], '--allow-skip-file', 'electron/Work\\.test', '--allow-skip-file', 'Other');
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('2 passed, 1 skipped in 3 file(s); 3 expected file(s)');
});

it('rejects a missing file even when another shard repeats a file and the count matches', () => {
  const result = check([[file('/one/' + desktop, 'passed')], [file('/two/' + desktop, 'passed')]], [desktop, lcl]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('duplicate file in shard reports: ' + desktop);
  expect(result.stderr).toContain('expected file not in the report');
  expect(result.stderr).toContain(lcl);
});

it('rejects a missing or empty report even if the remaining file list is complete', () => {
  for (const missing of [null, []]) expect(check([[file(engine, 'passed')], missing], [engine]).status).toBe(1);
});

it('requires an opt-in file to appear even when a different file has the same name', () => {
  const reports = [[file(desktop, 'passed')], [file(lcl, 'passed')]];
  const optIn = 'desktop/electron/Work.test.ts';
  const result = check(reports, [desktop, lcl, optIn], '--allow-skip-file', 'electron/Work\\.test');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('expected file not in the report');
  expect(result.stderr).toContain(optIn);
});

it('does not accept missing assertions or failures as a platform skip', () => {
  for (const invalid of [file(lcl), file(lcl, 'failed')]) {
    const result = check([[file(desktop, 'passed')], [invalid]], [desktop, lcl], '--allow-skip-file', 'engine/Work\\.test');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('invalid shard result');
  }
});

it('requires a passing test per file and rejects any skipped dist test after merging', () => {
  const reports = [[file(engine, 'passed')], [file(dist, 'skipped')]];
  const skipped = check(reports, [engine, dist]);
  expect(skipped.status).toBe(1);
  expect(skipped.stderr).toContain('expected file ran no passing test');
  const flags = ['--files', '\\.dist\\.test\\.', '--no-skip'];
  expect(check([reports[0], [file(dist, 'passed', 'skipped')]], [dist], ...flags).status).toBe(1);
  expect(check([[file(engine, 'passed', 'skipped')], [file(dist, 'passed')]], [dist], ...flags).status).toBe(0);
});

it('still checks a pinned test and package-relative paths in a single platform report', () => {
  const reports = [[file('/one/' + lcl, 'passed')]];
  expect(check(reports, ['../' + lcl], '--test', 'Work\\.test\\.ts$::Work').status).toBe(0);
  expect(check(reports, ['../' + lcl], '--test', 'Work\\.test\\.ts$::Other').status).toBe(1);
});
