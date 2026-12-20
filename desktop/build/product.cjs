/** Shared build input. External profiles stay outside the public product catalog. */
const { createHash } = require('node:crypto')
const { readFileSync, existsSync, lstatSync, readdirSync } = require('node:fs')
const { dirname, isAbsolute, join } = require('node:path')

const catalog = join(__dirname, '..', 'products')
const stamp = 'isolated-product.json'
const fields = ['id', 'productName', 'appId', 'artifactPrefix', 'defaultSpace']
const windowsDevice = /^(con|prn|aux|nul|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i

// The build input is a reviewed, unpacked distribution, never a live plugins directory.
// Bind the exact file list to the shell. Only main needs these relative paths and hashes.
function readProductPlugin(dir, defaultSpace) {
  const files = Object.create(null)
  const seen = new Set()
  const visit = (name) => {
    const file = join(dir, name)
    const stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const part of readdirSync(file).sort()) {
        const relative = name ? name + '/' + part : part
        const key = relative.toLowerCase()
        if (!/^[a-zA-Z0-9_@][a-zA-Z0-9_@.+-]*$/.test(part) || part.endsWith('.') ||
            windowsDevice.test(part) || seen.has(key) || seen.size >= 5000 || relative.length > 240) {
          throw new Error('Invalid product plugin entry')
        }
        seen.add(key)
        visit(relative)
      }
    } else if (stat.isFile() && stat.nlink === 1 && !/(?:^|\/)(?:runtime|credentials|auth|config|settings)\.json$|\.(?:pem|key|pfx|env|log|sqlite|db|pdf|docx?|xlsx?)$/i.test(name)) {
      files[name] = createHash('sha256').update(readFileSync(file)).digest('hex')
    } else throw new Error('Unexpected product plugin file or link')
  }
  visit('')
  const json = name => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  const manifest = json('manifest.json')
  const { id } = manifest
  if ('minAppVersion' in manifest) {
    const min = manifest.minAppVersion
    const host = require('../package.json').version.split('.').map(Number)
    if (typeof min !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(min) ||
        !host.every(Number.isInteger) || (min.split('.').map((part, i) => Number(part) - host[i]).find(n => n !== 0) ?? 0) > 0) {
      throw new Error('Unsupported product plugin minAppVersion')
    }
  }
  const space = json('spaces/' + defaultSpace + '/space.json')
  // Only the entry plugin is present. A layout referring to a hidden panel can fail at startup.
  const prefix = 'plugin:' + id + ':'
  const ownsViews = items => Array.isArray(items) && items.every(item =>
    typeof item?.type === 'string' && item.type.startsWith(prefix) && item.type.slice(prefix.length).trim())
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(id) || windowsDevice.test(id) ||
      id === 'forsion-luoshu' || require('../electron/builtinBundles.json').some(b => b.id === id) ||
      typeof manifest.version !== 'string' || !manifest.version || manifest.apiVersion !== 1 ||
      manifest.main !== 'main.js' || !files['main.js'] || 'desktop' in manifest || 'extends' in manifest ||
      space.id !== defaultSpace || !space.layout?.main?.length || !ownsViews(space.layout.main) ||
      ['left', 'right', 'bottom'].some(k => k in space.layout && !ownsViews(space.layout[k]))) {
    throw new Error('Expected a compatible product plugin providing the default Space')
  }
  return { id, files }
}

function selectProduct(env = process.env) {
  if (env.FORSION_PRODUCT_FILE === undefined) {
    const id = env.FORSION_PRODUCT || 'forsion'
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('Invalid product id')
    const product = JSON.parse(readFileSync(join(catalog, id + '.json'), 'utf8'))
    if (product.id !== id || product.isolated) throw new Error('Invalid catalog product: ' + id)
    return { product }
  }
  if (env.FORSION_PRODUCT || env.FORSION_BUNDLE_EXTEND === '1') {
    throw new Error('An isolated product cannot be combined with a catalog product or Extend')
  }
  const file = env.FORSION_PRODUCT_FILE
  if (!isAbsolute(file)) throw new Error('FORSION_PRODUCT_FILE must be absolute')
  const input = JSON.parse(readFileSync(file, 'utf8'))
  if (!input || typeof input !== 'object' || Object.keys(input).length !== fields.length ||
      fields.some(k => typeof input[k] !== 'string' || !input[k] || input[k].trim() !== input[k])) {
    throw new Error('Expected only these product fields: ' + fields.join(', '))
  }
  const { id, productName, appId, artifactPrefix, defaultSpace } = input
  const reserved = new Set(['agents', ...require('../products/forsion.json').spaces])
  if (!/^[a-z][a-z0-9-]{1,38}$/.test(id) || windowsDevice.test(id) || existsSync(join(catalog, id + '.json')) ||
      !/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){2,}$/.test(appId) || appId.length > 80 || windowsDevice.test(appId) ||
      !/^[A-Za-z][A-Za-z0-9-]{1,48}$/.test(artifactPrefix) || windowsDevice.test(artifactPrefix) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} .·_-]{0,59}$/u.test(productName) || productName.endsWith('.') || windowsDevice.test(productName) ||
      reserved.has(defaultSpace) || !/^[a-z][a-z0-9-]{0,63}$/.test(defaultSpace)) {
    throw new Error('Invalid isolated product identity')
  }
  for (const name of ['forsion', 'basic', 'amadeus']) {
    const other = require(join(catalog, name + '.json'))
    if ([appId, productName, artifactPrefix].some(value =>
      [other.appId, other.productName, other.artifactPrefix].some(existing => value.toLowerCase() === existing.toLowerCase()))) {
      throw new Error('Product identity already in use')
    }
  }
  const icon = join(dirname(file), 'icon.ico')
  const stat = lstatSync(icon)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw new Error('Invalid Windows product icon')
  const bytes = readFileSync(icon)
  if (bytes.length < 22 || bytes.readUInt32LE() !== 65536 || !bytes.readUInt16LE(4)) throw new Error('Invalid Windows product icon')
  // Only the constructed profile reaches Vite. Paths and arbitrary properties never enter the renderer.
  const product = {
    id, productName, displayName: productName, appId, artifactPrefix, defaultSpace,
    // No synchronous native Spaces. The plugin-only startup path restores the entry after its view registers.
    spaces: [], nativeFeatures: [], agentBackend: true, market: false,
    unit: false, onboarding: false, isolated: true,
  }
  const pluginDir = join(dirname(file), 'plugin')
  const plugin = readProductPlugin(pluginDir, defaultSpace)
  const branding = require('./branding.cjs').readBranding(dirname(file), bytes, plugin, defaultSpace)
  if (branding) product.branding = branding
  const digest = createHash('sha256').update(JSON.stringify({ product, plugin })).update(bytes).digest('hex')
  return { product, icon, digest, pluginDir, plugin, logo: branding && join(dirname(file), 'logo.png') }
}

// Check all three Vite outputs. Switching a profile only at packaging time must never
// put an ordinary shell (and its ordinary data root) inside a separately named installer.
function verifyProductBuild(selection, out, platform) {
  if (selection.product.isolated && platform !== 'win32') throw new Error('Isolated products target Windows only')
  for (const part of ['main', 'preload', 'renderer']) {
    let actual
    try { actual = JSON.parse(readFileSync(join(out, part, stamp), 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (selection.digest !== actual) throw new Error('Product mismatch in ' + part + '. Rebuild the desktop shell.')
  }
}

module.exports = { selectProduct, verifyProductBuild, readProductPlugin, stamp }
