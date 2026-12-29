const { test } = require('node:test')
const assert = require('node:assert/strict')
const { UNIT_FILES, unitDetails } = require('./addon-final-table.cjs')

test('distinguishes failures from skipped assertions and keeps per-file ordinals', () => {
  const file = UNIT_FILES.absorbs[1]
  const rows = [
    { file, status: 'passed' },
    { file: UNIT_FILES.rebase[1], status: 'failed' },
    { file, status: 'pending' },
    { file, status: 'passed' },
    { file, status: 'skipped' },
    { file, status: 'todo' },
  ]
  const original = structuredClone(rows)
  assert.deepEqual(unitDetails('desktop', rows), [
    'UNIT desktop/rebase #1 failed',
    'UNIT desktop/absorbs #2 pending',
    'UNIT desktop/absorbs #4 skipped',
    'UNIT desktop/absorbs #5 todo',
  ])
  assert.deepEqual(rows, original)
  assert.deepEqual(unitDetails('desktop', rows.slice(0, 1)), [])
})

test('never prints arbitrary test names, paths, error messages or status text', () => {
  const row = { file: 'fixture-output', status: 'untrusted', title: 'fixture-title', message: 'fixture-message' }
  assert.deepEqual(unitDetails('desktop', [row]), ['UNIT desktop/unknown #1 unknown'])
  assert.deepEqual(unitDetails('agent', [{ ...row, file: UNIT_FILES.absorbs[1], status: 'failed' }]),
    ['UNIT agent/unknown #1 failed'])
  assert.deepEqual(unitDetails('mobile', [{ ...row, file: 'scripts/plugin-host.test.cjs', status: 'failed' }]),
    ['UNIT mobile/pluginHost #1 failed'])
})
