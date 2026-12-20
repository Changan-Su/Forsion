/** Check the actual packaged shell and plugin engine before the Windows installer is built. */
const assert = require('node:assert/strict')
const { existsSync, readFileSync } = require('node:fs')
const { join, normalize } = require('node:path')
const asar = require('@electron/asar')
const { stamp, readProductPlugin } = require('./product.cjs')

module.exports = function verifyIsolated({ product, digest, plugin }, resources, appId, platform) {
  assert.equal(platform, 'win32')
  assert.equal(product.isolated, true)
  assert.equal(product.appId, appId)
  assert.deepEqual(readProductPlugin(join(resources, 'product-plugin'), product.defaultSpace), plugin)
  const archive = join(resources, 'app.asar')
  const read = name => JSON.parse(asar.extractFile(archive, normalize(name)).toString('utf8'))
  const html = asar.extractFile(archive, normalize('out/renderer/index.html')).toString('utf8')
  assert(html.includes('<title>' + product.displayName + '</title>'))
  if (product.branding) {
    const { logo, motion } = product.branding
    assert(html.includes('data-product-motion="' + motion + '"') && html.includes(logo))
    assert(!html.includes('id="tree-mark"'))
    assert.equal('data:image/png;base64,' + readFileSync(join(resources, 'tray.png')).toString('base64'), logo)
  }
  for (const [part, source] of [['host/LICENSE', 'LICENSE'], ['host/NOTICE', 'NOTICE'], ['engine/LICENSE', 'tangu-agent/LICENSE']]) {
    assert.deepEqual(readFileSync(join(resources, 'licenses', part)), readFileSync(join(__dirname, '../..', source)))
  }
  const pkg = read('package.json')
  assert.equal(pkg.name, 'isolated-' + product.id)
  assert.equal(pkg.productName, product.productName)
  assert.equal(pkg.forsionBundleExtend, false)
  assert.equal(pkg.isolatedProduct, digest)
  for (const part of ['main', 'preload', 'renderer']) assert.equal(read('out/' + part + '/' + stamp), digest)
  for (const item of ['app-update.yml', 'bundled-plugins', 'unit-web', 'tangu-server/browser-extension', 'office', 'python', 'git', 'node']) {
    assert(!existsSync(join(resources, item)), 'Unexpected shared resource: ' + item)
  }
  for (const item of ['package.json', 'desktop-host.json', 'dist/boot/launch.js', 'node_modules/better-sqlite3/build/Release/better_sqlite3.node']) {
    assert(existsSync(join(resources, 'tangu-server', item)), 'Missing local plugin engine file: ' + item)
  }
}
