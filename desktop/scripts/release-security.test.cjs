const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const YAML = require('yaml');
const root = path.resolve(__dirname, '../..');
const workflow = name => YAML.parse(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
test('engine candidate tests and sync checks precede access to signing key', () => {
  const steps = workflow('publish-engine.yml').jobs.publish.steps;
  const sign = steps.findIndex(s => s.env?.TANGU_ENGINE_SIGNING_KEY);
  const before = steps.slice(0, sign).map(s => s.run || '').join('\n');
  assert.ok(sign > 0);
  assert.match(before, /npm ci/); assert.match(before, /npm run typecheck/); assert.match(before, /npm test/);
  assert.match(before, /git rev-parse HEAD/); assert.match(before, /GITHUB_SHA/);
  assert.ok(steps.some(s => /engine-overlay.e2e/.test(s.run || '')));
});
test('required PR check is stable and cannot be skipped by a documentation path filter', () => {
  const workflowData = workflow('critical-contracts.yml');
  assert.equal(workflowData.on.pull_request.paths, undefined);
  assert.equal(workflowData.on.pull_request['paths-ignore'], undefined);
  assert.equal(workflowData.jobs['critical-contracts'].name, 'critical-contracts');
  assert.equal(workflowData.jobs['critical-contracts'].if, undefined);
});

function runContracts(...args) {
  const script = require.resolve('./critical-contracts.cjs');
  const argv = process.argv;
  try {
    process.argv = [process.execPath, script, ...args];
    require(script);
  } finally {
    process.argv = argv;
    delete require.cache[script];
  }
}

test('critical contracts check files and launch only the two Node test batches', t => {
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  runContracts();
  assert.equal(spawn.mock.callCount(), 2);
  const batches = spawn.mock.calls.map(call => call.arguments[1]);
  assert.deepEqual(batches.map(args => args[0]), ['--test', '--test']);
  assert.equal(new Set(batches.flatMap(args => args.slice(1))).size, 9);

  t.mock.method(fs, 'existsSync', () => false);
  assert.throws(() => runContracts(), /Missing required contract/);
  assert.equal(spawn.mock.callCount(), 2);
});

test('each full test job gets every registered path once without launching tests', t => {
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  const log = t.mock.method(console, 'log', () => {});
  runContracts('--list');
  const suites = Object.fromEntries(log.mock.calls.map(call => call.arguments));
  const jobs = workflow('unit-tests.yml').jobs;
  assert.deepEqual(Object.keys(suites).sort(), ['desktop', 'tangu-agent']);
  for (const [project, files] of Object.entries(suites)) {
    log.mock.resetCalls();
    runContracts('--list-files', project);
    const expected = [...new Set(files.map(file => path.resolve(root, project, file)))];
    assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), expected);
    const job = project === 'desktop' ? jobs.desktop : jobs.engine;
    assert.equal(job.defaults.run['working-directory'], project);
    const steps = job.steps.map(step => step.run || '');
    const full = steps.filter(run => run.startsWith('npm test'));
    assert.equal(full.length, 1);
    assert.match(full[0], /--reporter=json .*--outputFile\.json=vitest-report\.json/);
    const check = steps.find(run => run.includes(`critical-contracts.cjs --list-files ${project}`));
    assert.ok(steps.indexOf(check) > steps.indexOf(full[0]));
    assert.match(check, /assert-vitest-report\.mjs vitest-report\.json[\s\S]*--expect-files/);
    const allowSkip = new RegExp(check.match(/--allow-skip-file '([^']+)'/)[1]);
    assert.equal(expected.filter(file => allowSkip.test(file.replaceAll('\\', '/'))).length, 1);
  }
  assert.throws(() => runContracts('--list-files', 'unknown'), /Unknown contract suite/);
  assert.equal(spawn.mock.callCount(), 0);
});

test('a missing or entirely skipped contract fails even when other tests passed', t => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const report = path.join(dir, 'report.json');
  const list = path.join(dir, 'files.txt');
  const file = path.join(dir, 'Work', 'sample.test.ts');
  fs.writeFileSync(list, file + '\n');
  const check = (name, status, ...args) => {
    const testResults = [
      { name: path.join(dir, 'Notes', 'other.test.ts'), assertionResults: [{ status: 'passed' }] },
      { name, assertionResults: [{ status }] },
    ];
    fs.writeFileSync(report, JSON.stringify({ testResults }));
    return childProcess.spawnSync(process.execPath, [path.join(root, 'scripts/assert-vitest-report.mjs'),
      report, '--expect-files', list, ...args], { encoding: 'utf8' });
  };
  assert.equal(check(file, 'passed').status, 0);
  assert.equal(check(file, 'skipped').status, 1);
  const allow = ['--allow-skip-file', '/Work/sample\\.test\\.ts$'];
  assert.equal(check(file, 'skipped', ...allow).status, 0);
  const missing = check(path.join(dir, 'Notes', file), 'passed', ...allow);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /expected file not in the report/);
  fs.writeFileSync(list, '../Work/sample.test.ts\n');
  assert.equal(check(file, 'passed').status, 0);
});

test('release input policy freezes installs and limits write permissions to publishing', () => {
  const desktop = workflow('build-desktop.yml');
  assert.equal(desktop.permissions.contents, 'read');
  assert.equal(desktop.jobs.release.permissions.contents, 'write');
  assert.equal(desktop.jobs.build.env.FORSION_RELEASE_BUILD, '1');
  for (const name of ['build-desktop.yml','publish-engine.yml']) {
    for (const job of Object.values(workflow(name).jobs)) {
      for (const step of job.steps || []) {
        assert.doesNotMatch(step.run || '', /npm install --no-audit/);
        if (step.uses?.startsWith('actions/')) assert.match(step.uses, /@[a-f0-9]{40}$/);
      }
    }
  }
});
