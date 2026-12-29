const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { runAdapterStep } = require('./addon-adapter-steps.cjs')

const pending = () => new Promise(() => {})
const flush = () => new Promise(resolve => setImmediate(resolve))

function fixture(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const progress = []
  const signals = []
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    kill(signal) {
      signals.push(signal)
      if (!overrides.hold) child.emit('exit', null, signal)
      return true
    },
  })
  const app = { process: () => child, close: t.mock.fn(overrides.close || (async () => {})) }
  const ready = t.mock.fn(overrides.ready || (async instance => ({ app: instance })))
  const check = t.mock.fn(overrides.check || (async ({ app: instance }) => {
    assert.equal(instance, app)
    return { passed: true }
  }))
  const run = () => runAdapterStep('upgrade', async () => app, ready, check, line => progress.push(line), overrides.platform || 'linux')
  return { child, app, progress, check, signals, run }
}

test('does not publish results while closing the profile shared with the next launch', async t => {
  let release
  const closing = new Promise(resolve => { release = resolve })
  const f = fixture(t, { close: () => closing })
  let published = false
  const run = f.run().then(r => { published = true; return r })
  await flush()
  t.mock.timers.tick(119_999)
  await flush()
  assert.equal(published, false)
  release()
  assert.deepEqual(await run, { passed: true })
  t.mock.timers.tick(2 * 3600_000)
  assert.deepEqual(f.signals, [])
  assert.deepEqual(f.progress, ['launch', 'workspace', 'checks', 'close', 'closed'].map(p => '[adapters] upgrade ' + p))
})

for (const [operation, phase, ms] of [['ready', 'workspace', 300_000], ['check', 'checks', 600_000]]) {
  test(`stalled ${phase} fails its own phase and closes the test desktop`, async t => {
    const f = fixture(t, { [operation]: pending })
    const failed = assert.rejects(f.run(), new RegExp('upgrade ' + phase + ' timed out after ' + ms))
    await flush()
    t.mock.timers.tick(ms)
    await failed
    assert.equal(f.app.close.mock.callCount(), 1)
    assert.equal(f.check.mock.callCount(), operation === 'ready' ? 0 : 1)
    assert.deepEqual(f.signals, [])
  })
}

for (const state of ['running', 'exited', 'signalled']) {
  test(`a close timeout fails even if all checks passed (child ${state})`, async t => {
    const f = fixture(t, { close: pending })
    if (state === 'exited') f.child.exitCode = 0
    if (state === 'signalled') f.child.signalCode = 'SIGTERM'
    const failed = assert.rejects(f.run(), /upgrade close timed out after 120000 ms/)
    await flush()
    t.mock.timers.tick(120_000)
    await failed
    assert.equal(f.app.close.mock.callCount(), 1)
    assert.deepEqual(f.signals, state === 'running' ? ['SIGKILL'] : [])
    assert.equal(f.progress.at(-1), '[adapters] upgrade close')
  })
}

test('a rejected close fails the step and prevents the next launch', async t => {
  const f = fixture(t, { close: async () => { throw new Error('simulated rejection') } })
  f.child.exitCode = 0
  await assert.rejects(async () => { await f.run(); await f.run() }, /upgrade close failed/)
  assert.equal(f.check.mock.callCount(), 1)
  assert.deepEqual(f.signals, [])
})

test('a failed check followed by a successful close permits profile cleanup', async t => {
  const f = fixture(t, { check: async () => { throw new Error('fixture-only') } })
  await assert.rejects(f.run(), error => error.exitConfirmed && error.message === '[adapters] upgrade checks failed')
  assert.equal(f.app.close.mock.callCount(), 1)
})

test('a rejected launch has no handle to confirm and drops arbitrary codes and paths', async () => {
  const start = async () => { throw Object.assign(new Error('private diagnostic'), { code: 'unknown value' }) }
  await assert.rejects(runAdapterStep('wait', start, pending, pending, () => {}), error => {
    assert.equal(error.message, '[adapters] wait launch failed')
    return error.exitConfirmed === false
  })
})

test('a refused signal still waits for exit and removes the listener when the deadline passes', async t => {
  const f = fixture(t, { close: async () => { throw new Error('fixture-only') } })
  f.child.kill = () => { throw new Error('permission denied') }
  const failed = assert.rejects(f.run(), error => !error.exitConfirmed && error.message.endsWith('process exit unconfirmed'))
  await flush()
  assert.equal(f.child.listenerCount('exit'), 1)
  t.mock.timers.tick(5_000)
  await failed
  assert.equal(f.child.listenerCount('exit'), 0)
})

test('waits for process exit after signalling without exposing either raw error', async t => {
  const f = fixture(t, {
    check: async () => { throw new Error('fixture detail '.repeat(100)) },
    close: async () => { throw Object.assign(new Error('local path'), { code: 'EPIPE' }) },
    hold: true,
  })
  let settled = false
  const failed = assert.rejects(f.run(), error => {
    settled = true
    assert.equal(error.exitConfirmed, true)
    assert.deepEqual(error.message.split('\n'), ['[adapters] upgrade checks failed', '[adapters] upgrade close failed (EPIPE), process exited'])
    return true
  })
  await flush()
  assert.equal(settled, false)
  assert.equal(f.child.listenerCount('exit'), 1)
  f.child.emit('exit', null, 'SIGKILL')
  await failed
  assert.equal(f.child.listenerCount('exit'), 0)
})

test('when exit cannot be confirmed, keeps both failures and prevents cleanup or another launch', async t => {
  const f = fixture(t, { check: async () => { throw new Error('private diagnostic') }, close: pending, hold: true })
  const failed = assert.rejects(f.run(), error => {
    assert.equal(error.exitConfirmed, false)
    assert.deepEqual(error.message.split('\n'), ['[adapters] upgrade checks failed',
      '[adapters] upgrade close timed out after 120000 ms, process exit unconfirmed'])
    return true
  })
  await flush()
  t.mock.timers.tick(120_000)
  await flush()
  t.mock.timers.tick(5_000)
  await failed
  assert.equal(f.child.listenerCount('exit'), 0)
  assert.equal(f.check.mock.callCount(), 1)
})

for (const launcherState of ['running', 'exited']) {
  test(`Windows keeps the profile when close hangs and the launcher is ${launcherState}`, async t => {
    let release
    const closing = new Promise(resolve => { release = resolve })
    const f = fixture(t, { close: () => closing, platform: 'win32' })
    if (launcherState === 'exited') f.child.exitCode = 0
    const outcome = f.run().catch(error => error)
    await flush()
    t.mock.timers.tick(120_000)
    await flush()
    if (launcherState === 'running') f.child.emit('exit', 0, null)
    t.mock.timers.tick(5_000)
    const error = await outcome
    release()
    await flush()
    assert.equal(error.exitConfirmed, false)
    assert.match(error.message, /close timed out.*process exit unconfirmed/)
    assert.equal(f.app.close.mock.callCount(), 1)
    assert.equal(f.child.listenerCount('exit'), 0)
    assert.deepEqual(f.signals, [])
  })
}

test('Windows permits cleanup after a late close while the step still fails', async t => {
  let release
  const closing = new Promise(resolve => { release = resolve })
  const f = fixture(t, { close: () => closing, platform: 'win32' })
  let settled = false
  const outcome = f.run().catch(error => error).finally(() => { settled = true })
  await flush()
  t.mock.timers.tick(120_000)
  await flush()
  assert.equal(settled, false)
  t.mock.timers.tick(4_999)
  release()
  const error = await outcome
  assert.equal(error.exitConfirmed, true)
  assert.match(error.message, /close timed out.*process exited/)
  assert.equal(f.app.close.mock.callCount(), 1)
  assert.deepEqual(f.signals, [])
})

test('Windows preserves the profile after a rejected close', async t => {
  const f = fixture(t, { close: async () => { throw new Error('fixture-only') }, platform: 'win32' })
  f.child.exitCode = 0
  await assert.rejects(f.run(), error => {
    assert.equal(error.exitConfirmed, false)
    assert.match(error.message, /close failed.*process exit unconfirmed/)
    return true
  })
  assert.deepEqual(f.signals, [])
})
