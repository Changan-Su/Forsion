const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { version } = require('../package.json')
const { artifactSuffix, updateChannel } = require('../build/distribution.cjs')
const { verify } = require('./check-mac-feed.cjs')

test('macOS updater feed must match the exact delivered archives', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'genesis-feed-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const entries = []
  for (const ext of ['zip', 'dmg']) {
    const url = 'Forsion' + artifactSuffix + '-' + version + '-arm64.' + ext
    await fs.writeFile(path.join(dir, url), ext)
    entries.push({ url, size: ext.length, sha512: createHash('sha512').update(ext).digest('base64') })
  }
  const [zip] = entries
  const feed = { version, path: zip.url, sha512: zip.sha512, files: entries }
  const write = () => fs.writeFile(path.join(dir, updateChannel + '-mac.yml'), JSON.stringify(feed))
  await write()
  await verify(dir)
  zip.url = 'other-distribution.zip'
  await write()
  await assert.rejects(verify(dir), assert.AssertionError)
  zip.url = feed.path
  await write()
  await fs.writeFile(path.join(dir, zip.url), 'bad')
  await assert.rejects(verify(dir), /SHA-512/)
})
