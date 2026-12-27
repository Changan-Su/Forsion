import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { syncMirror } from './sync-mirror.mjs'

const pkg = { name: '@forsion/example', version: '1.2.3' }
const integrity = 'sha512-' + createHash('sha512').update('archive').digest('base64')
function fixture(fault = '') {
  const calls = []
  const request = async (url, options) => {
    calls.push(url)
    const cn = url.includes('npmmirror')
    if (options.method === 'PUT') {
      assert.equal(url, 'https://registry.npmmirror.com/-/package/%40forsion%2Fexample/syncs')
      return Response.json({ ok: fault !== 'rejected', id: 'task' })
    }
    if (url.endsWith('.tgz')) {
      if (cn && fault === 'missing') return new Response('', { status: 404 })
      return new Response(fault === (cn ? 'bad mirror' : 'bad source') ? 'wrong' : 'archive')
    }
    assert.ok(url.endsWith('/@forsion%2fexample'))
    assert.equal(options.headers.accept, 'application/vnd.npm.install-v1+json')
    const stale = cn && fault === 'stale'
    const latest = stale ? '1.2.2' : '1.2.3'
    const versions = { '1.2.3': { dist: { integrity: cn && fault === 'metadata' ? 'sha512-wrong' : integrity } } }
    return Response.json({ 'dist-tags': { latest }, versions })
  }
  return { calls, request, attempts: 1, wait: async () => { fault = '' } }
}

test('wait for the desktop cache to refresh after PUT', async () => {
  const f = fixture('stale')
  await syncMirror(pkg, { ...f, attempts: 2 })
  assert.equal(f.calls.filter(url => url.endsWith('/syncs')).length, 1)
  assert.equal(f.calls.at(-1), 'https://registry.npmmirror.com/@forsion/example/-/example-1.2.3.tgz')
})

for (const fault of ['rejected', 'stale', 'metadata', 'bad source', 'bad mirror', 'missing']) {
  test('fail closed: ' + fault, async () => {
    await assert.rejects(syncMirror(pkg, fixture(fault)), /rejected|not ready|differs|mismatch|HTTP 404/)
  })
}
