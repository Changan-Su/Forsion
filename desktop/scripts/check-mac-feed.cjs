// Confirm the updater will download the exact archives produced by this job.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createReadStream, promises: fs } = require('node:fs')
const path = require('node:path')
const { parse } = require('yaml')
const { version } = require('../package.json')
const { artifactPrefix } = require('../products/forsion.json')
const { artifactSuffix, updateChannel } = require('../build/distribution.cjs')

async function verify(directory) {
  const feed = parse(await fs.readFile(path.join(directory, updateChannel + '-mac.yml'), 'utf8'))
  const base = artifactPrefix + artifactSuffix + '-' + version + '-arm64'
  const zip = base + '.zip'
  assert.equal(feed.version, version)
  assert.equal(feed.path, zip)
  assert.deepEqual(feed.files.map(file => file.url).sort(), [base + '.dmg', zip])
  for (const file of feed.files) {
    const archive = path.join(directory, file.url)
    assert.equal(file.size, (await fs.stat(archive)).size, file.url + ' size')
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    assert.equal(file.sha512, hash.digest('base64'), file.url + ' SHA-512')
    if (file.url === zip) assert.equal(feed.sha512, file.sha512, 'legacy updater ZIP digest')
  }
}

if (require.main === module) verify('dist').catch(error => { console.error(error); process.exitCode = 1 })
module.exports = { verify }
