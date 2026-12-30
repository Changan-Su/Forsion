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
test('documentation and UI scale checks run independently on pull requests only', () => {
  const data = workflow('static-checks.yml');
  assert.deepEqual(data.on, { pull_request: null });
  assert.equal(data.defaults.run['working-directory'], 'desktop');
  const commands = Object.values(data.jobs).map(job => {
    assert.equal(job.needs, undefined);
    assert.equal(job.if, undefined);
    assert.ok(!job['continue-on-error']);
    const checks = job.steps.filter(step => step.run?.startsWith('npm run '));
    assert.equal(checks.length, 1);
    assert.equal(checks[0].if, undefined);
    assert.ok(!checks[0]['continue-on-error']);
    return checks[0].run;
  });
  assert.deepEqual(commands.sort(), ['npm run check:docs', 'npm run check:uiscale']);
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
  assert.deepEqual(batches, [
    ['--test', 'build/runtime-policy.test.cjs', 'scripts/dependency-security.test.cjs', 'scripts/release-security.test.cjs',
      'scripts/find-release-candidate.test.cjs', 'scripts/detach-dmg.test.cjs', 'scripts/start-release-candidate.test.cjs'],
    ['--test', 'scripts/lib/intelligent-ui-probes.test.cjs', 'scripts/lib/palette-axes.test.cjs', 'scripts/lib/color-role.test.cjs',
      'scripts/lib/penzor-fixture.test.cjs', 'scripts/lib/addon-adapter-steps.test.cjs', 'scripts/lib/addon-final-table.test.cjs'],
  ]);

  t.mock.method(fs, 'existsSync', () => false);
  assert.throws(() => runContracts(), /Missing required contract/);
  assert.equal(spawn.mock.callCount(), 2);
});

function requiredCommands(step, { condition, shell } = {}) {
  assert.ok(step);
  assert.equal(step.if, condition);
  assert.equal(step['continue-on-error'], undefined);
  assert.equal(step['working-directory'], undefined);
  assert.equal(step.shell, shell);
  return step.run.trim().replace(/\\\n[ \t]*/g, '').split('\n');
}

test('each merged test report is checked for every registered path without launching tests', t => {
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  const log = t.mock.method(console, 'log', () => {});
  runContracts('--list');
  const suites = Object.fromEntries(log.mock.calls.map(call => call.arguments));
  const { on, jobs } = workflow('unit-tests.yml');
  assert.equal(on.pull_request, null);
  assert.deepEqual(Object.keys(suites).sort(), ['desktop', 'tangu-agent']);
  for (const [project, files] of Object.entries(suites)) {
    log.mock.resetCalls();
    runContracts('--list-files', project);
    const expected = [...new Set(files.map(file => path.resolve(root, project, file)))];
    assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), expected);
    const key = project === 'desktop' ? 'desktop' : 'engine';
    const job = jobs[key];
    assert.equal(job.if, '${{ !cancelled() }}');
    assert.equal(job['continue-on-error'], undefined);
    assert.equal(job.defaults, undefined);
    const shards = jobs[key + '-shards'].strategy.matrix.shard;
    const download = job.steps.findIndex(step => step.uses?.startsWith('actions/download-artifact@'));
    const check = job.steps.find(step => step.run?.includes('critical-contracts.cjs --list-files'));
    assert.ok(download >= 0 && job.steps.indexOf(check) > download);
    const skip = key === 'engine' ? 'tangu-agent/src/workspace/gitCopy.test.ts' : 'desktop/electron/humanHost.e2e.test.ts';
    const list = '"$RUNNER_TEMP/contracts.txt"';
    assert.deepEqual(requiredCommands(check, { shell: 'bash' }), [
      `node desktop/scripts/critical-contracts.cjs --list-files ${project} > ${list}`,
      `node scripts/assert-vitest-report.mjs "$RUNNER_TEMP"/reports/${key}-{${shards}}.json --label '${key} contracts' --expect-files ${list} --allow-skip-file '${skip}'`,
    ]);
    assert.ok(expected.includes(path.join(root, skip)));
  }
  assert.throws(() => runContracts('--list-files', 'unknown'), /Unknown contract suite/);
  assert.equal(spawn.mock.callCount(), 0);
});

test('the Linux sandbox run requires a passing gitCopy test in its own report', () => {
  const { steps } = workflow('unit-tests.yml').jobs['engine-shards'];
  const sandbox = steps.find(step => step.run?.includes('WORKSPACE_SANDBOX_REQUIRED=1'));
  const commands = requiredCommands(sandbox, { condition: 'matrix.shard == 1' });
  assert.deepEqual(commands.slice(-3), [
    'WORKSPACE_SANDBOX_REQUIRED=1 npx vitest run src/sandbox/workspaceSandbox src/workspace --reporter=default --reporter=json --outputFile.json=workspace-report.json',
    "printf '%s\\n' \"$PWD/src/workspace/gitCopy.test.ts\" > \"$RUNNER_TEMP/git-copy.txt\"",
    "node ../scripts/assert-vitest-report.mjs workspace-report.json --label 'workspace git copy' --expect-files \"$RUNNER_TEMP/git-copy.txt\"",
  ]);
});

test('contract exports reject line breaks and trailing whitespace in a path', t => {
  const resolve = path.resolve;
  t.mock.method(console, 'log', () => {});
  for (const file of ['sample.test.ts ', 'a\nb.test.ts', 'a\rb.test.ts']) {
    const mock = t.mock.method(path, 'resolve', (...args) =>
      args[0] === root && args[1] === 'desktop' ? resolve(root, 'desktop', file) : resolve(...args));
    assert.throws(() => runContracts('--list-files', 'desktop'), /Invalid contract path/);
    mock.mock.restore();
  }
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
  const otherPaths = [file + ' '];
  if (path.sep === '/') otherPaths.push(path.join(dir, 'Work\\sample.test.ts'));
  for (const other of otherPaths) {
    fs.writeFileSync(list, file + '\n' + other + '\n');
    const distinct = check(file, 'passed');
    assert.equal(distinct.status, 1);
    assert.match(distinct.stderr, /expected file not in the report/);
  }
  fs.writeFileSync(list, '../Work/sample.test.ts\n');
  assert.equal(check(file, 'passed').status, 0);
});

test('registered paths are found in whichever shard ran them, and only at the same place in the repository', t => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const list = path.join(dir, 'files.txt');
  const work = 'desktop/electron/Work.test.ts';
  const notes = 'lcl/engine/Notes.test.ts';
  const check = (files, wanted, ...args) => {
    const reports = files.map(([name, status], index) => {
      const report = path.join(dir, index + '.json');
      fs.writeFileSync(report, JSON.stringify({ success: true, testResults: [
        { name, status: 'passed', assertionResults: [{ status }] }] }));
      return report;
    });
    fs.writeFileSync(list, wanted.join('\n'));
    return childProcess.spawnSync(process.execPath, [path.join(root, 'scripts/assert-vitest-report.mjs'),
      ...reports, '--expect-files', list, ...args], { encoding: 'utf8' });
  };
  const wanted = [work, notes].map(file => path.join(root, file));
  const complete = check([[work, 'passed'], [notes, 'passed']], wanted);
  assert.equal(complete.status, 0, complete.stderr);
  assert.equal(check([[work, 'passed'], [notes, 'skipped']], wanted).status, 1);
  assert.equal(check([[work, 'passed'], [notes, 'skipped']], wanted, '--allow-skip-file', notes).status, 0);
  for (const other of [path.join(root, 'web', notes), path.join(path.dirname(root), notes), root]) {
    const missing = check([[work, 'passed'], [notes, 'passed']], [wanted[0], other], '--allow-skip-file', notes);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /expected file not in the report/);
  }
});

test('the installed macOS image worker is verified against the same team as packaging', () => {
  const steps = workflow('build-desktop.yml').jobs.build.steps;
  const installer = steps.find(s => s.run?.includes('package-signed-mac.sh'));
  const smoke = steps.find(s => s.run?.includes('penzor-packaged.check.cjs --image-worker-only'));
  assert.equal(installer.env.FORSION_MAC_TEAM, '${{ steps.macsign.outputs.team }}');
  assert.equal(smoke.env.VERIFY_MAC_DMG_SIGNATURE, '1');
  assert.equal(smoke.env.FORSION_MAC_TEAM, installer.env.FORSION_MAC_TEAM);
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
