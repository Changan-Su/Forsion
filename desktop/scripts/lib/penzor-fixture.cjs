/** Isolated acceptance signing: a temporary build copy trusts a one-use test key.
 * Never reads production signing credentials or edits source/build output in place. */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { generateKeyPairSync } = require('node:crypto')
const { pathToFileURL } = require('node:url')

function copyFixtureFiles(extend, pkg) {
  const files = new Set()
  function copy(rel) {
    if (rel === 'SIGNATURE' || files.has(rel)) return
    const parts = rel.split('/')
    if (/[\\:]/.test(rel) || parts.some(p => !p || p === '.' || p === '..')) {
      throw Error(`Invalid fixture path: ${rel}`)
    }
    // An explicit nested entry may cross a junction even when its last component is a file.
    let parent = extend
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part)
      if (!fs.lstatSync(parent).isDirectory()) throw Error('Expected a regular fixture directory: ' + rel)
    }
    const source = path.join(extend, rel)
    const stat = fs.lstatSync(source)
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(source)) copy(`${rel}/${name}`)
      return
    }
    if (!stat.isFile()) throw Error(`Expected a regular fixture file: ${rel}`)
    const dest = path.join(pkg, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(source, dest)
    files.add(rel)
  }
  copy('package.json')
  const meta = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'))
  for (const entry of meta.files) copy(entry)
  return [...files]
}

// Files patched by negative controls or test signing must be independent of the original build.
function copyBuild(source, dest) {
  fs.cpSync(source, dest, {
    recursive: true,
    filter(file) {
      const stat = fs.lstatSync(file)
      if (!stat.isDirectory() && !stat.isFile()) throw Error('Unexpected link or special file in build: ' + file)
      return true
    },
  })
}

function linkDependency(source, dest) {
  if (fs.statSync(source).isDirectory()) fs.symlinkSync(path.resolve(source), dest, 'junction')
  else fs.copyFileSync(source, dest)
}

function electronVersionFile(binary, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix
  return paths.join(paths.dirname(binary), platform === 'darwin' ? '../../../version' : 'version')
}

function contentSyncScenario(runtime, renderer, requested) {
  // Use the same runtime marker as sync-release.e2e.cjs. Full mode moved sync controls into Settings.
  if (!requested) {
    if (runtime.includes('vaultsync:get')) return 'human'
    return renderer.includes('data-sealed') ? 'sealed' : 'rules'
  }
  if (!['human', 'rules', 'sealed', 'firstrun'].includes(requested)) throw Error(`Unknown SCN: ${requested}`)
  return requested
}

async function preparePenzorFixture(desktop, extend, patchCopy) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'penzor-signed-fixture-'))
  try {
    return await buildFixture(root, desktop, extend, patchCopy)
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true })
    throw error
  }
}

async function buildFixture(root, desktop, extend, patchCopy) {
  const app = path.join(root, 'desktop'), pkg = path.join(root, 'extend')
  fs.mkdirSync(app); fs.mkdirSync(pkg)
  const files = copyFixtureFiles(extend, pkg)
  patchCopy?.(pkg)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ format: 'pem', type: 'spki' })
  const { signFiles, verifySignatureFile } = await import(pathToFileURL(path.join(extend, 'scripts/signature.mjs')))
  fs.writeFileSync(path.join(pkg, 'SIGNATURE'), JSON.stringify(await signFiles(pkg, files, privateKey)))
  if (!(await verifySignatureFile(pkg, pem, ['manifest.json','dist/desktop.mjs'])).ok) throw Error('Fixture signature failed')
  fs.copyFileSync(path.join(desktop, 'package.json'), path.join(app, 'package.json'))
  copyBuild(path.join(desktop, 'out'), path.join(app, 'out'))
  const bundle = JSON.parse(fs.readFileSync(path.join(desktop, 'electron/builtinBundles.json'), 'utf8')).find(b => b.id === 'forsion-extend')
  const main = path.join(app, 'out/main/main.js')
  const src = fs.readFileSync(main, 'utf8'), from = JSON.stringify(bundle.desktop.signingKey), to = JSON.stringify(pem)
  if (!src.includes(from)) throw Error('Pinned key absent in copied build; rebuild first')
  fs.writeFileSync(main, src.replaceAll(from, to))
  const modules = path.join(app, 'node_modules')
  fs.mkdirSync(modules)
  for (const name of fs.readdirSync(path.join(desktop, 'node_modules'))) {
    if (name === '@forsion') continue
    linkDependency(path.resolve(desktop, 'node_modules', name), path.join(modules, name))
  }
  fs.mkdirSync(path.join(modules, '@forsion'))
  for (const name of fs.readdirSync(path.join(desktop, 'node_modules/@forsion'))) {
    linkDependency(name === 'extend' ? pkg : path.resolve(desktop, 'node_modules/@forsion', name), path.join(modules, '@forsion', name))
  }
  return { app, extend: pkg, root }
}

module.exports = { copyFixtureFiles, copyBuild, linkDependency, electronVersionFile, contentSyncScenario, preparePenzorFixture }
