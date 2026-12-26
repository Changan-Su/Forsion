import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

// Every check starts Node processes, which can take seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 });
// They also block the worker. Vitest reports an error if its messages go unread for a minute, so read them after each test.
afterEach(() => setImmediate());

const root = fileURLToPath(new URL('../../', import.meta.url));
const { on, jobs } = parse(readFileSync(join(root, '.github/workflows/unit-tests.yml'), 'utf8'));
const commands = job => job.steps.map(step => step.run ?? '').join('\n');
const script = 'scripts/assert-vitest-report.mjs';
const suites = [['desktop', [1, 2, 3]], ['engine', [1, 2]]];

function requireSteps(job, condition) {
  expect(job.if).toBe(condition);
  expect(job['continue-on-error'] ?? false).toBe(false);
  for (const step of job.steps) {
    const sandbox = job === jobs['engine-shards'] && step.run?.includes('WORKSPACE_SANDBOX_REQUIRED=1');
    expect(step.if).toBe(sandbox ? 'matrix.shard == 1' : undefined);
    expect(step['continue-on-error'] ?? false).toBe(false);
  }
}

it('runs all five shards on every PR and keeps the aggregate checks mandatory', () => {
  expect(on).toHaveProperty('pull_request');
  expect(on.pull_request?.paths).toBeUndefined();
  expect(on.pull_request?.['paths-ignore']).toBeUndefined();
  expect(on.push.branches).toEqual(['main']);
  for (const [suite, ids] of suites) {
    const name = suite + '-shards';
    const shards = jobs[name];
    requireSteps(shards);
    expect(shards.strategy['fail-fast']).toBe(false);
    expect(shards.strategy.matrix).toEqual({ shard: ids });
    const runs = shards.steps.filter(step => step.run?.includes('--shard='));
    expect(runs).toHaveLength(1);
    expect(runs[0].run).toContain('--reporter=json');
    expect(runs[0].run).toContain('--shard=${{ matrix.shard }}/' + ids.length);
    expect(runs[0].run).not.toContain('||');
    const upload = shards.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload.with.name).toBe('unit-' + suite + '-${{ matrix.shard }}');
    expect(upload.with['if-no-files-found']).toBe('error');
    const raw = runs[0].run.match(/--outputFile\.json="([^"]+)"/)[1];
    expect(upload.with.path).toBe('${{ runner.temp }}/' + suite + '-${{ matrix.shard }}.json');
    const output = upload.with.path.replace('${{ runner.temp }}', '$RUNNER_TEMP');
    const prepare = shards.steps[shards.steps.indexOf(runs[0]) + 1];
    expect(prepare.run).toBe(`node ../${script} --prepare-shard "${raw}" "${output}"`);
    expect(shards.steps.indexOf(prepare)).toBeLessThan(shards.steps.indexOf(upload));
    const gate = jobs[suite];
    requireSteps(gate, '${{ !cancelled() }}');
    const download = gate.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
    expect(download.with).toMatchObject({ pattern: 'unit-' + suite + '-*', path: '${{ runner.temp }}/reports', 'merge-multiple': true });
    expect(gate.needs).toEqual([name, 'checks']);
    expect(gate.steps.at(-1).run).toBe('test "${{ needs.' + name + '.result }}" = success && test "${{ needs.checks.result }}" = success');
  }
});

it('runs each static check once, builds before testing and isolates the sandbox probe', () => {
  const checks = jobs.checks;
  requireSteps(checks);
  expect(checks.strategy).toBeUndefined();
  const types = checks.steps.filter(step => step.run === 'npm run typecheck');
  expect(types.map(step => step['working-directory'] ?? checks.defaults.run['working-directory'])).toEqual(['tangu-agent', 'desktop']);
  const desktop = JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8'));
  const staticChecks = checks.steps.filter(step => step.run?.includes('npm run check:'));
  expect(staticChecks).toHaveLength(1);
  expect(staticChecks[0].run.trim().split('\n')).toEqual(desktop.scripts.test.split(' && ').slice(0, -1));
  expect(commands(jobs['desktop-shards'])).not.toMatch(/npm test|npm run (check:|typecheck)/);
  const engine = jobs['engine-shards'];
  expect(commands(engine)).not.toContain('npm run typecheck');
  const builds = engine.steps.filter(step => step.run === 'npm run build');
  expect(builds).toHaveLength(1);
  const shard = engine.steps.findIndex(step => step.run?.includes('--shard='));
  expect(engine.steps.indexOf(builds[0])).toBeLessThan(shard);
  const probes = engine.steps.filter(step => step.run?.includes('WORKSPACE_SANDBOX_REQUIRED=1'));
  expect(probes).toHaveLength(1);
  expect(engine.steps.indexOf(probes[0])).toBeGreaterThan(shard);
  expect(probes[0].run).toContain('WORKSPACE_SANDBOX_REQUIRED=1 npx vitest run src/sandbox/workspaceSandbox src/workspace ');
});

const file = (name, ...statuses) => ({ name, status: 'passed', assertionResults: statuses.map(status => ({ status, title: 'Work' })) });

// These tests run the workflow's own Bash commands. A machine without Bash skips them, but Linux CI must have it.
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const requiresBash = Boolean(process.env.CI) && process.platform === 'linux';

it.skipIf(!hasBash && !requiresBash).each(suites)('checks every file in the %s Vitest config with the workflow command', (suite, ids) => {
  if (!hasBash) throw new Error('Linux CI needs Bash to check the workflow commands');
  const pkg = suite === 'desktop' ? 'desktop' : 'tangu-agent';
  // The engine job has no desktop dependencies, so read the literal include lists without loading desktop.
  const config = readFileSync(join(root, pkg, 'vitest.config.ts'), 'utf8');
  const patterns = parse(config.match(/\binclude:\s*(\[[^\]]+\])/)[1]).map(pattern => posix.join(pkg, pattern));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const files = tracked.filter(path => patterns.some(pattern => posix.matchesGlob(path, pattern)));
  const step = jobs[suite].steps.find(step => step.run?.includes('node ' + script));
  const contracts = jobs[suite].steps.find(step => step.run?.includes('critical-contracts.cjs --list-files'));
  for (const check of [step, contracts]) expect(check.shell).toBe('bash');
  const optIn = [...step.run.matchAll(/--allow-skip-file '([^']+)'/g)].map(match => match[1]);
  expect(optIn).toHaveLength(suite === 'desktop' ? 4 : 7);
  expect(files).toEqual(expect.arrayContaining(optIn));
  const dir = mkdtempSync(join(tmpdir(), 'unit-shards-'));
  const list = name => readFileSync(join(dir, name + '-tests.txt'), 'utf8').trimEnd().split('\n');
  function run(omit, partial, check = step) {
    const reports = ids.map(() => []);
    files.forEach((name, i) => {
      if (name === omit) return;
      const result = file(name, optIn.includes(name) ? 'skipped' : 'passed');
      if (name === partial) result.assertionResults.push({ status: 'skipped', title: 'Notes' });
      reports[i % ids.length].push(result);
    });
    ids.forEach((id, i) => writeFileSync(join(dir, 'reports', `${suite}-${id}.json`),
      JSON.stringify({ success: true, testResults: reports[i] })));
    return spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', check.run],
      { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, RUNNER_TEMP: dir, TMPDIR: tmpdir() } });
  }
  try {
    mkdirSync(join(dir, 'reports'));
    const complete = run();
    expect(complete.status, complete.stderr).toBe(0);
    expect(list(suite)).toEqual(files);
    const missing = files.find(path => suite === 'desktop' ? path.startsWith('lcl/') : path.endsWith('.test.mjs'));
    expect(missing).toBeDefined();
    const incomplete = run(missing);
    expect(incomplete.status).toBe(1);
    expect(incomplete.stderr).toContain('expected file not in the report (filter matched nothing / not included): ' + missing);
    // The registered files are spread over the shards, so this step needs every report.
    const registered = run(undefined, undefined, contracts);
    expect(registered.status, registered.stderr).toBe(0);
    const last = readFileSync(join(dir, 'contracts.txt'), 'utf8').trimEnd().split('\n').at(-1);
    const contract = relative(root, last).split(sep).join('/');
    expect(files).toContain(contract);
    const unregistered = run(contract, undefined, contracts);
    expect(unregistered.status).toBe(1);
    expect(unregistered.stderr).toContain('expected file not in the report (filter matched nothing / not included): ' + contract);
    if (suite === 'engine') {
      const distFiles = tracked.filter(path => /^tangu-agent\/(src|test)\/.*\.dist\.test\./.test(path));
      expect(list('dist')).toEqual(distFiles);
      const distCheck = step.run.replace(/\\\n\s*/g, ' ').split('\n').filter(line => line.includes('--no-skip'));
      expect(distCheck).toHaveLength(1);
      expect(distCheck[0]).toContain('--expect-files "$RUNNER_TEMP/dist-tests.txt"');
      const partial = run(undefined, distFiles[0]);
      expect(partial.status).toBe(1);
      expect(partial.stderr).toContain('1 skipped:');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    return spawnSync(process.execPath, [script, ...paths, '--expect-files', list, ...flags],
      { cwd: root, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const desktop = 'desktop/frontend/src/Notes.test.tsx';
const engine = 'tangu-agent/src/Work.test.ts';
const dist = 'tangu-agent/test/Notes.dist.test.mjs';
const lcl = 'lcl/engine/Work.test.ts';

it('uses the producing checkout even when its parent and the package have the same name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unit-shards-'));
  try {
    const workspace = join(dir, 'desktop', 'desktop');
    const input = join(dir, 'raw.json');
    const output = join(dir, 'shard.json');
    function prepare(name) {
      writeFileSync(input, JSON.stringify({ success: true, testResults: [file(name, 'passed')] }));
      return spawnSync(process.execPath, [script, '--prepare-shard', input, output],
        { cwd: root, encoding: 'utf8', env: { GITHUB_WORKSPACE: workspace } });
    }
    expect(prepare(join(dir, lcl)).status).toBe(1);
    expect(prepare(desktop).status).toBe(1);
    const valid = prepare(join(workspace, desktop));
    expect(valid.status, valid.stderr).toBe(0);
    const report = JSON.parse(readFileSync(output, 'utf8'));
    expect(report.testResults[0].name).toBe(desktop);
    expect(check([report.testResults, [file(lcl, 'passed')]], [desktop, lcl]).status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('merges all three reports by path, including LCL and opt-in tests', () => {
  const optIn = 'desktop/electron/Work.test.ts';
  const result = check([[file(desktop, 'passed')], [file(optIn, 'skipped')], [file(lcl, 'passed')]],
    [desktop, optIn, lcl], '--allow-skip-file', optIn, '--allow-skip-file', 'Other');
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('2 passed, 1 skipped in 3 file(s); 3 expected file(s)');
});

it('rejects a missing file even when another shard repeats a file and the count matches', () => {
  const result = check([[file(desktop, 'passed')], [file(desktop, 'passed')]], [desktop, lcl]);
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
  const result = check(reports, [desktop, lcl, optIn], '--allow-skip-file', optIn);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('expected file not in the report');
  expect(result.stderr).toContain(optIn);
});

it('does not extend a skip exception to a nested path with the same suffix', () => {
  const optIn = 'desktop/electron/Work.test.ts';
  const nested = 'desktop/electron/sub/' + optIn;
  const result = check([[file(desktop, 'passed')], [file(nested, 'skipped')]], [desktop, nested], '--allow-skip-file', optIn);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('expected file ran no passing test: ' + nested);
});

it('allows only skipped assertions in an opt-in file with no passes', () => {
  const result = check([[file(desktop, 'passed')], [file(lcl, 'todo')]], [desktop, lcl], '--allow-skip-file', lcl);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('expected file ran no passing test: ' + lcl);
});

it.each([
  ['no assertions', file(lcl)],
  ['failed assertion', file(lcl, 'failed')],
  ['pending assertion', file(lcl, 'pending')],
  ['pending alongside passed', file(lcl, 'passed', 'pending')],
  ['missing file status', { ...file(lcl, 'passed'), status: undefined }],
  ['pending file', { ...file(lcl, 'passed'), status: 'pending' }],
  ['non-string file name', file([lcl], 'passed')],
])('rejects a shard with %s even for a platform test', (_, invalid) => {
  const result = check([[file(desktop, 'passed')], [invalid]], [desktop, lcl], '--allow-skip-file', lcl);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('invalid shard result');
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
  const reports = [[file('/one/' + lcl, 'passed'), file('/one/desktop/electron/Notes.test.ts', 'skipped')]];
  expect(check(reports, ['../' + lcl, 'electron/Notes.test.ts'], '--allow-skip-file', 'electron/Notes\\.test\\.ts$',
    '--test', 'Work\\.test\\.ts$::Work').status).toBe(0);
  expect(check(reports, ['../' + lcl], '--test', 'Work\\.test\\.ts$::Other').status).toBe(1);
});
