// Sign independent Python extension modules concurrently. The pinned builder still signs
// every enclosing bundle inside-out and performs its normal verification and notarization.
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const run = promisify(execFile)
const macho = new Set(['feedface','cefaedfe','feedfacf','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca'])

function header(file, offset = 0) {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(4)
    fs.readSync(fd, buf, 0, 4, offset)
    return buf.toString('hex')
  } finally { fs.closeSync(fd) }
}

// These resource formats are sealed in CodeResources by the enclosing signature.
// Require the format signature as well as its location. Unknown binaries keep the stock policy.
const resources = new Set(['545a6966', '774f4646', '774f4632', '89504e47', '47494638', '4f54544f', '25504446'])
// A DataPack belongs to Chromium's signed framework, and the other formats
// are distribution data. Require the expected resource location and file format.
function sealedResource(file, app, root) {
  if (!fs.statSync(file).isFile()) return false
  const relative = path.relative(app, file)
  if (/^Contents\/Frameworks\/Electron Framework\.framework\/Versions\/[^/]+\/Resources\/(?:[^/]+\.lproj\/locale|resources|chrome_\d+_percent)\.pak$/.test(relative)) {
    return header(file) === '05000000'
  }
  if (!file.startsWith(root + path.sep)) return false
  const magic = header(file)
  return resources.has(magic) ||
    (/\.(?:gz|tgz)$/i.test(file) && magic.startsWith('1f8b08')) ||
    (/\.ttf$/i.test(file) && magic === '00010000') ||
    (/\.pfb$/i.test(file) && magic.startsWith('8001') && header(file, 6) === '25215053') ||
    (/\.jpe?g$/i.test(file) && magic.startsWith('ffd8ff')) ||
    (/\.icns$/i.test(file) && magic === '69636e73') ||
    (/\.m4a$/i.test(file) && magic === '0000001c' && header(file, 4) === '66747970')
}

function nativeModules(dir, files = []) {
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory() && !/\.(app|framework|bundle)$/.test(entry.name)) nativeModules(file, files)
    if (entry.isFile() && /\.(so|dylib|node)$/.test(entry.name) && fs.statSync(file).nlink === 1 && macho.has(header(file))) files.push(file)
  }
  return files
}

// The upstream walker follows directory links before consulting its ignore callback.
function validateBundleLinks(app) {
  const done = new Set()
  const active = new Set()
  function visit(dir) {
    if (active.has(dir)) throw new Error('Directory link cycle in app: ' + dir)
    if (done.has(dir)) return
    active.add(dir)
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(file)
      if (entry.isSymbolicLink()) {
        const target = fs.realpathSync(file)
        if (!target.startsWith(app + path.sep)) throw new Error('Link outside the app: ' + file)
        if (fs.statSync(target).isDirectory()) visit(target)
      }
    }
    active.delete(dir)
    done.add(dir)
  }
  visit(app)
}

exports.sign = async function sign(opts) {
  const { sign: stockSign } = require('app-builder-lib/out/codeSign/macCodeSign')
  const start = Date.now()
  const input = path.resolve(opts.app)
  const app = fs.realpathSync(input)
  validateBundleLinks(app)
  const root = path.join(app, 'Contents', 'Resources')
  const signed = new Set()
  const modules = ['python', 'app.asar.unpacked/node_modules', 'tangu-server/node_modules']
    .flatMap(dir => nativeModules(path.join(root, dir)))
  const queue = modules.values()
  async function worker() {
    for (const file of queue) {
      if (opts.ignore?.(file)) continue
      const policy = opts.optionsForFile(file)
      // New per-file policies must run through the upstream signer.
      if (!policy.hardenedRuntime || !policy.entitlements || policy.requirements ||
          policy.timestamp || policy.additionalArguments?.length || policy.signatureFlags) continue
      const args = ['--force', '--sign', opts.identity, '--timestamp', '--options', 'runtime', '--entitlements', policy.entitlements]
      if (opts.keychain) args.push('--keychain', opts.keychain)
      for (let attempt = 1; ; attempt++) {
        try { await run('codesign', [...args, file]); break }
        catch (error) {
          if (attempt === 3) throw error
          await delay(1000 * attempt)
        }
      }
      signed.add(file)
    }
  }
  const workers = await Promise.allSettled(Array.from({length: 6}, worker))
  for (const result of workers) if (result.status === 'rejected') throw result.reason
  // System desktop widget: the extension and its helper need their own entitlements (sandbox + App Group);
  // the stock signer would apply entitlementsInherit to them. Sign them here and let the stock pass skip them.
  await require('./widget-macos.cjs').signDeveloperId({app, identity: opts.identity, keychain: opts.keychain, signed, run})
  let sealed = 0
  const ignore = file => {
    if (opts.ignore?.(file)) return true
    const canonical = fs.realpathSync(file)
    if (canonical === app) return false
    if (!canonical.startsWith(app + path.sep)) throw new Error('Signing target outside the application: ' + file)
    if (signed.has(canonical)) return true
    // The legacy walker also follows symlinks. The physical target inside this bundle
    // has its own visit; signing an alias again can invalidate a previously sealed parent.
    if (canonical !== path.resolve(app, path.relative(input, file))) return true
    if (!sealedResource(canonical, app, root)) return false
    sealed++
    return true
  }
  await stockSign({...opts, ignore})
  console.log('[mac-sign] Signed ' + signed.size + ' native modules concurrently; sealed ' + sealed + ' data resources; total ' + Math.round((Date.now()-start)/1000) + 's')
}
