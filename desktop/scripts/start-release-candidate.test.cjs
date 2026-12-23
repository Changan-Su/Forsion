const { test } = require('node:test')
const assert = require('node:assert/strict')
const { startCandidate } = require('./start-release-candidate.cjs')

const target = { repo: 'org/repo', commit: 'new', before: 'old', branch: 'main' }
const run = { id: 7, event: 'workflow_dispatch', head_sha: 'new', head_branch: 'main',
  head_repository: { full_name: 'org/repo' }, status: 'completed', conclusion: 'success' }

function start(overrides = {}) {
  const calls = []
  const io = {
    version: ref => ({ old: '1.2.3', new: '1.2.4' })[ref],
    tagExists: () => false, runs: () => [], hasReceipt: () => true,
    gate: tag => calls.push('gate ' + tag), head: () => 'new',
    dispatch: branch => calls.push('dispatch ' + branch), ...overrides,
  }
  return { ...startCandidate(target, io), calls }
}

test('a new version on the default branch passes the gate, then starts the build', () => {
  const result = start()
  assert.equal(result.started, true)
  assert.deepEqual(result.calls, ['gate v1.2.4', 'dispatch main'])
})

test('an unchanged version or an existing tag starts nothing', () => {
  for (const io of [{ version: () => '1.2.3' }, { tagExists: tag => tag === 'v1.2.4' }]) {
    const result = start(io)
    assert.equal(result.started, false)
    assert.deepEqual(result.calls, [])
  }
})

test('a usable candidate is not built twice, and an unfinished run is reported for checking', () => {
  for (const [delta, warn] of [[{}, undefined], [{ head_branch: 'release/1.2.4' }, undefined],
    [{ status: 'in_progress', conclusion: null }, true]]) {
    const result = start({ runs: () => [{ ...run, ...delta }] })
    assert.deepEqual(result.calls, [])
    assert.equal(result.warn, warn)
  }
})

test('runs that cannot be promoted do not block a new build', () => {
  for (const delta of [{ conclusion: 'failure' }, { head_branch: 'feat/x' }, { head_sha: 'other' },
    { event: 'push' }, { head_repository: { full_name: 'fork/repo' } }]) {
    assert.equal(start({ runs: () => [{ ...run, ...delta }] }).started, true)
  }
  assert.equal(start({ runs: () => [run], hasReceipt: () => false }).started, true)
})

test('a rejected version and an unreadable previous version stop before the build', () => {
  const fail = () => { throw new Error('no') }
  for (const io of [{ gate: fail }, { version: fail }, { runs: fail }]) {
    assert.throws(() => start({ ...io, dispatch: () => assert.fail('must not start') }), /no/)
  }
})

test('a default branch that moves before or during the start fails the run', () => {
  assert.throws(() => start({ head: () => 'newer', dispatch: () => assert.fail('must not start') }), /not started/)
  const heads = ['new', 'newer']
  assert.throws(() => start({ head: () => heads.shift() }), /may have built another commit/)
})
