/** What the page decides about a share that arrives on iOS (src/shareInboxFiles.ts), and that the caps written in Swift are
 *  the page's and Android's. `npm run test:shareinbox`, no build needed. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { build } = require('esbuild')

const at = (p) => path.resolve(__dirname, '..', p)
const load = async (entry) => {
  const out = (await build({ entryPoints: [at(entry)], bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs' })).outputFiles[0].text
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', out)(mod, mod.exports, require)
  return mod.exports
}
// What Capacitor's iOS bridge does with a file address.
const toUrl = (uri) => uri.replace('file://', 'capacitor://localhost/_capacitor_file_')

;(async () => {
  const { staysInShareInbox, withSubject } = await load('src/shareInboxFiles.ts')
  const { loadPickedFiles, PICK_MAX_FILES, PICK_MAX_FILE_BYTES, PICK_MAX_TOTAL_BYTES } = await load('src/pickedFiles.ts')
  const group = 'file:///private/var/mobile/Containers/Shared/AppGroup/0A1B-2C'
  const good = `${group}/ShareInbox/1766600000000-9F8E/0`
  const evil = [
    `${group}/ShareInbox/../Library/Preferences/x.plist`, `${group}/ShareInbox/a/../../secret/0`, `${group}/../ShareInbox/a/0`,
    `${group}/ShareInbox/%2e%2e/0`, `${group}/%2e%2e/ShareInbox/a/0`, `${group}/ShareInbox/a/share.json`, `${group}/ShareInbox/a\\..\\0`,
    `${group}/ShareInbox/a/0?x`, `${group}/ShareInbox/a/0#x`, 'file:///private/var/mobile/Containers/Data/Application/X/Library/Preferences/0',
    `file://host/ShareInbox/a/0`, 'content://p/ShareInbox/a/0', 'https://evil.test/ShareInbox/a/0',
  ]

  // Only the documents the extension wrote, and the refused ones are not even asked for.
  assert.equal(staysInShareInbox(good, toUrl(good)), true)
  assert.equal(staysInShareInbox(good, 'capacitor://localhost/_capacitor_file_/etc/passwd'), false)
  assert.equal(staysInShareInbox(good, toUrl(good).replace('capacitor://localhost', 'https://evil.test')), false)
  for (const uri of evil) assert.equal(staysInShareInbox(uri, toUrl(uri)), false, uri)
  const asked = []
  const deps = { toUrl, fetch: async (url) => { asked.push(url); return new Response('bytes') } }
  const source = { prefix: 'file://', stays: staysInShareInbox }
  const out = await loadPickedFiles([good, ...evil].map((uri, i) => ({ uri, name: `f${i}.txt`, type: 'text/plain', size: 5 })), { ...deps, source })
  assert.deepEqual([out.files.map((f) => [f.name, f.type, f.size]), asked], [[['f0.txt', 'text/plain', 5]], [toUrl(good)]])
  // Without the source (Android) a file address is never fetched.
  assert.deepEqual(await loadPickedFiles([{ uri: good, name: 'x' }], deps), { files: [], skipped: [] })

  // The cases of SharedContentTest.kt
  assert.equal(withSubject(' Forsion ', 'https://forsion.net'), 'Forsion\nhttps://forsion.net')
  assert.equal(withSubject(undefined, ' plain text '), 'plain text')
  assert.equal(withSubject('Forsion', 'Forsion — https://forsion.net'), 'Forsion — https://forsion.net')
  assert.equal(withSubject('Forsion', 'see below\nForsion\nhttps://forsion.net'), 'see below\nForsion\nhttps://forsion.net')
  assert.equal(withSubject('news', 'https://example.org/news'), 'news\nhttps://example.org/news')
  assert.equal(withSubject('photo.jpg', ''), '')

  // The numbers written three times
  const read = (file, name) => {
    const src = fs.readFileSync(at(file), 'utf8')
    const value = new RegExp(`(?:let|val) ${name} = ([\\d_L* ]+)`).exec(src)?.[1]
    assert.ok(value, `${name} in ${file}`)
    return value.replace(/[_L]/g, '').split('*').reduce((n, part) => n * Number(part), 1)
  }
  const swift = 'ios/App/Shared/ShareInbox.swift'
  const kt = (f) => `android/app/src/main/java/com/forsion/tangu/${f}.kt`
  assert.deepEqual(['maxFiles', 'maxFileBytes', 'maxTotalBytes'].map((n) => read(swift, n)), [PICK_MAX_FILES, PICK_MAX_FILE_BYTES, PICK_MAX_TOTAL_BYTES])
  assert.deepEqual(['MAX_FILES', 'MAX_FILE_BYTES', 'MAX_TOTAL_BYTES'].map((n) => read(kt('FilePickPlan'), n)), [PICK_MAX_FILES, PICK_MAX_FILE_BYTES, PICK_MAX_TOTAL_BYTES])
  assert.deepEqual(['maxText', 'maxReported'].map((n) => read(swift, n)), ['MAX_TEXT', 'MAX_REPORTED'].map((n) => read(kt('ShareInboxPlugin'), n)))
  console.log('share inbox: ok')
})().catch((e) => { console.error(e); process.exit(1) })
