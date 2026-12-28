// cd desktop && node scripts/addon-grants-diff.cjs [origin/main]
// Use the same fixtures, DOM actions, real file store and scripted HTTP replies in both runs.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const desktop = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(desktop, '.grant-diff-'))
const git = (...args) => execFileSync('git', args, { cwd: desktop, encoding: 'utf8' })
const rev = git('rev-parse', '--verify', process.argv[2] || 'origin/main').trim()
const renderer = ['services/marketSubscriptions.ts', 'services/marketCollections.ts', 'components/MarketAddons.tsx',
  'components/MarketCollections.tsx', 'components/PluginAddonsSection.tsx', 'amadeus/plugins/addons/dataAccess.ts']
const files = ['electron/addonDataAccess.ts', 'shared/addonDataAccess.ts', ...renderer.map((file) => 'frontend/src/' + file)]
function run(side) {
  const dir = path.join(tmp, side)
  fs.mkdirSync(dir)
  const modules = {}
  if (side === 'main') {
    for (const file of files) {
      const original = path.join(dir, file.replaceAll('/', '-'))
      fs.writeFileSync(original, git('show', rev + ':desktop/' + file))
      modules[path.join(desktop, file)] = original
    }
  }
  const config = path.join(tmp, 'vitest.' + side + '.mjs')
  fs.writeFileSync(config, `
    import base from '../vitest.config.ts'
    import fs from 'node:fs'
    const modules = ${JSON.stringify(modules)}
    const seen = new Set()
    export default { ...base, plugins: [{
      name: 'grant-baseline', enforce: 'pre',
      load(id) {
        if (!modules[id]) return
        seen.add(id)
        fs.writeFileSync(${JSON.stringify(path.join(dir, 'loaded'))}, [...seen].join('\\n'))
        return fs.readFileSync(modules[id], 'utf8')
      },
    }] }
  `)
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', config, '--maxWorkers=1',
    'MarketAddons.subscribe.test.ts', 'MarketCollections.test.ts', 'PluginAddonsSection.data.test.ts', 'marketSubscriptions.grants.test.ts', '-t', 'I6 (settings|card|one-click|legacy|collection)'],
  { cwd: desktop, stdio: 'inherit', env: { ...process.env, ADDON_TRACE_DIR: dir } })
  if (side === 'main') {
    const loaded = fs.readFileSync(path.join(dir, 'loaded'), 'utf8').split('\n')
    for (const id of Object.keys(modules)) assert(loaded.includes(id), 'missing baseline module ' + id)
  }
  return dir
}
try {
  const a = run('main')
  const b = run('branch')
  let total = 0
  for (const name of ['settings-503', 'settings-400', 'settings-409', 'settings-not-subscribed', 'card-subscribe', 'card-install', 'collection',
    'restore', 'unsubscribe', 'migration', 'settings-merge', 'settings-detail-failure', 'collection-each', 'collection-dismiss']) {
    const read = (dir) => fs.readFileSync(path.join(dir, name + '.json'), 'utf8')
    const bytes = read(a)
    assert.equal(read(b), bytes, name)
    assert.notEqual(bytes, '[]', name)
    const n = JSON.parse(bytes).length
    console.log(name, n, 'requests identical')
    total += n
  }
  console.log(rev, total, 'requests, byte-identical methods, paths and JSON bodies')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
