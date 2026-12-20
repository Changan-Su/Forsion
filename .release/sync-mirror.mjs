import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const npm = 'https://registry.npmjs.org'
const mirror = 'https://registry.npmmirror.com'
const stable = /^\d+\.\d+\.\d+$/
const digest = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')

export async function syncMirror({ name, version }, { artifact, request = fetch, wait = sleep, attempts = 80 } = {}) {
  if (!/^@forsion\/[a-z0-9-]+$/.test(name) || !stable.test(version)) throw Error('Expected a stable @forsion package')
  const expected = artifact && digest(readFileSync(artifact))
  const deadline = Date.now() + 30 * 60_000
  const label = name + '@' + version

  async function get(url, options = {}) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw Error('Verification timed out')
    const response = await request(url, { signal: AbortSignal.timeout(Math.min(60000, remaining)), ...options })
    if (!response.ok) throw Error(url + ' HTTP ' + response.status)
    return response
  }

  async function metadata(host) {
    // Match resolveLatest in Changan-Su/Forsion desktop/shared/npmRegistry.ts, including the CDN cache key.
    const response = await get(host + '/' + name.replace('/', '%2f'), {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
    })
    const doc = await response.json()
    const latest = doc['dist-tags']?.latest
    const sri = v => doc.versions?.[v]?.dist?.integrity?.split(/\s+/)[0]
    if (!stable.test(latest) ||
        !sri(version)?.startsWith('sha512-') || !sri(latest)?.startsWith('sha512-')) {
      throw Error(host + ' not ready for ' + label + ', latest=' + latest)
    }
    return { latest, sri }
  }

  async function download(host, v, integrity) {
    const url = host + '/' + name + '/-/' + name.split('/')[1] + '-' + v + '.tgz'
    const response = await get(url)
    const hash = createHash('sha512')
    for await (const chunk of response.body) hash.update(chunk)
    if ('sha512-' + hash.digest('base64') !== integrity) throw Error('SHA-512 mismatch: ' + url)
  }

  let synced = false
  const checked = new Map()
  let failure
  for (let i = 0; i < attempts; i++) {
    try {
      const source = await metadata(npm)
      if (expected && source.sri(version) !== expected) throw Error('npm differs from local artifact')
      for (const v of new Set([version, source.latest])) {
        if (checked.get(v) !== source.sri(v)) {
          await download(npm, v, source.sri(v))
          checked.set(v, source.sri(v))
        }
      }
      if (!synced || i % 8 === 0) {
        const response = await get(mirror + '/-/package/' + encodeURIComponent(name) + '/syncs', { method: 'PUT' })
        const task = await response.json()
        if (task.ok !== true || !task.id || task.state === 'fail' || task.state === 'failed') throw Error('Sync request rejected')
        console.log('npmmirror task', task.id)
        synced = true
      }
      // Sync a rollback too, but never report an older latest as an available update.
      if (source.latest.localeCompare(version, 'en', { numeric: true }) < 0) {
        throw Error('npm latest is older than ' + version)
      }
      const target = await metadata(mirror)
      if (target.latest !== source.latest) throw Error('latest differs from npm: ' + target.latest)
      for (const v of new Set([version, source.latest])) {
        if (target.sri(v) !== source.sri(v)) throw Error('Mirror integrity differs for ' + v)
        await download(mirror, v, source.sri(v))
      }
      console.log(label, 'verified on npm and npmmirror, latest=' + source.latest, source.sri(version))
      return
    } catch (error) {
      failure = error
      console.warn(label, i + 1, error.message)
      if (Date.now() >= deadline) break
      if (i + 1 < attempts) await wait(15000)
    }
  }
  throw failure
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href &&
    !(process.env.npm_lifecycle_event === 'postpublish' && ['true', '1'].includes(process.env.npm_config_dry_run))) {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const [, , version = pkg.version, artifact] = process.argv
  try {
    await syncMirror({ name: pkg.name, version }, { artifact })
  } catch (error) {
    console.error(error.message, 'npm may already be published. Retry only: node', process.argv[1], version, artifact ?? '')
    process.exitCode = 1
  }
}
