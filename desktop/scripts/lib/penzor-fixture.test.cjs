const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { copyFixtureFiles, copyBuild, linkDependency, contentSyncScenario, electronVersionFile } = require('./penzor-fixture.cjs')

function fixture(t, files) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'sync package '))
  t.after(() => fs.rmSync(src, { recursive: true, force: true }))
  const dest = path.join(src, 'copy')
  fs.mkdirSync(dest)
  fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ files }))
  return { src, dest }
}

test('the signature covers each shipped file once, including nested assets with portable names', (t) => {
  const { src, dest } = fixture(t, ['manifest.json', 'assets/reports', 'assets/reports/entry.js', 'SIGNATURE'])
  fs.mkdirSync(path.join(src, 'assets/reports/图 表'), { recursive: true })
  for (const file of ['manifest.json', 'assets/reports/entry.js', 'assets/reports/图 表/one.bin', 'SIGNATURE', 'assets/other']) {
    fs.writeFileSync(path.join(src, file), file)
  }
  const files = copyFixtureFiles(src, dest)
  assert.deepEqual(files.sort(), ['assets/reports/entry.js', 'assets/reports/图 表/one.bin', 'manifest.json', 'package.json'])
  for (const file of files) assert.deepEqual(fs.readFileSync(path.join(dest, file)), fs.readFileSync(path.join(src, file)))
  assert.equal(fs.existsSync(path.join(dest, 'SIGNATURE')), false)
  assert.equal(fs.existsSync(path.join(dest, 'assets/other')), false)
})

test('missing files and linked directories cannot silently drop out of the signature', (t) => {
  const { src, dest } = fixture(t, ['assets'])
  assert.throws(() => copyFixtureFiles(src, dest), { code: 'ENOENT' })
  fs.mkdirSync(path.join(src, 'assets'))
  fs.symlinkSync(dest, path.join(src, 'assets', 'link'), 'junction')
  assert.throws(() => copyFixtureFiles(src, dest), /link/)
})

test('an explicit package entry cannot reach a file through a directory link', (t) => {
  const { src, dest } = fixture(t, ['assets/current/chart.js'])
  fs.mkdirSync(path.join(src, 'assets'))
  fs.mkdirSync(path.join(src, 'external'))
  fs.writeFileSync(path.join(src, 'external/chart.js'), 'original')
  fs.symlinkSync(path.join(src, 'external'), path.join(src, 'assets/current'), 'junction')
  assert.throws(() => copyFixtureFiles(src, dest), /current/)
  assert.equal(fs.existsSync(path.join(dest, 'assets/current/chart.js')), false)
})

test('patchable build copies refuse links before a patch can reach the source', (t) => {
  const { src, dest } = fixture(t, [])
  const out = path.join(src, 'out')
  const main = path.join(src, 'original')
  fs.mkdirSync(out)
  fs.mkdirSync(main)
  fs.writeFileSync(path.join(main, 'main.js'), 'original')
  fs.symlinkSync(main, path.join(out, 'main'), 'junction')
  assert.throws(() => copyBuild(out, path.join(dest, 'out')), /main/)
  assert.equal(fs.existsSync(path.join(dest, 'out/main/main.js')), false)
  assert.equal(fs.readFileSync(path.join(main, 'main.js'), 'utf8'), 'original')
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(main, 'main.js'), path.join(main, 'alias.js'))
    assert.throws(() => copyBuild(main, path.join(dest, 'other')), /alias.js/)
  }
})

test('module directories remain linked and ordinary dependency metadata is copied', (t) => {
  const { src, dest } = fixture(t, [])
  fs.mkdirSync(path.join(src, 'module'))
  linkDependency(path.join(src, 'module'), path.join(dest, 'module'))
  linkDependency(path.join(src, 'package.json'), path.join(dest, 'package.json'))
  assert.equal(fs.realpathSync(path.join(dest, 'module')), fs.realpathSync(path.join(src, 'module')))
  assert.ok(fs.lstatSync(path.join(dest, 'package.json')).isFile())
})

test('select the available sync page by default and keep explicit scenarios', () => {
  assert.equal(contentSyncScenario('vaultsync:get', 'data-sealed'), 'human')
  assert.equal(contentSyncScenario('legacy', 'data-sealed'), 'sealed')
  assert.equal(contentSyncScenario('legacy', ''), 'rules')
  assert.equal(contentSyncScenario('legacy', '', 'firstrun'), 'firstrun')
  assert.equal(contentSyncScenario('vaultsync:get', 'data-sealed', 'rules'), 'rules')
  assert.throws(() => contentSyncScenario('legacy', '', 'ruels'), /SCN/)
})

test('the version is beside electron.exe or electron, and outside the macOS app bundle', () => {
  assert.equal(electronVersionFile('C:\\dev kits\\dist\\electron.exe', 'win32'), 'C:\\dev kits\\dist\\version')
  assert.equal(electronVersionFile('/kit/dist/electron', 'linux'), '/kit/dist/version')
  assert.equal(electronVersionFile('/kit/dist/Electron.app/Contents/MacOS/Electron', 'darwin'), '/kit/dist/version')
})
