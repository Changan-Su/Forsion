// The two builds share one implementation. Keep the old CI command and
// standalone engine checkouts working, without copying algorithm sources.
import { existsSync, readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'

const desktop = new URL('../../desktop/shared/amadeus/db/', import.meta.url)
for (const name of ['backlink', 'formula', 'lookup']) {
  const service = 'db' + name[0].toUpperCase() + name.slice(1)
  const entries = [
    [new URL('../src/services/' + service + '.ts', import.meta.url), '../contracts/db/' + name + '.js'],
  ]
  if (existsSync(desktop)) entries.push([new URL(name + '.ts', desktop), '../../../../tangu-agent/src/contracts/db/' + name])
  for (const [file, target] of entries) {
    assert.equal(readFileSync(file, 'utf8').trim(), "export * from '" + target + "'", file.pathname)
  }
}
// No src/services entry for these: the engine imports contracts/db directly.
if (existsSync(desktop)) for (const name of ['calDate', 'coerce', 'columnOps', 'convert', 'fileCell', 'formSetup', 'formView', 'groupDate', 'groupRows', 'options', 'publishView', 'stamp', 'types', 'undo', 'viewCols', 'viewQuery']) {
  const file = new URL(name + '.ts', desktop)
  assert.equal(readFileSync(file, 'utf8').trim(), "export * from '../../../../tangu-agent/src/contracts/db/" + name + "'", file.pathname)
}
