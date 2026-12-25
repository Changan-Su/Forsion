import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { archiveCommit, createStoreSources, packageManifest, packageManifestId, subtreeZip } from './storeSources'

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
/** `comment` = what `git archive` writes there: the commit id (GitHub and Gitea archives both carry it). */
async function zipOf(files: Record<string, string>, comment?: string): Promise<Buffer> {
  const z = new JSZip()
  for (const [k, v] of Object.entries(files)) z.file(k, v)
  return z.generateAsync({ type: 'nodebuffer', ...(comment ? { comment } : {}) })
}
const C1 = '1'.repeat(40), C2 = '2'.repeat(40)
const statePath = () => join(home, '.store-sources', 'state.json')
const skill = (name: string, version: string) => `---\nname: ${name}\nversion: ${version}\n---\nbody`

let home: string
let routes: Record<string, () => Response | Promise<Response>>
let hits: string[]
const make = () => createStoreSources({
  home, mirror: async () => '', defaultLocale: () => 'zh',
  fetchFor: () => async (url) => { hits.push(url); const r = routes[url]; if (!r) return new Response('nope', { status: 404 }); return r() },
})
const CATALOG = 'https://raw.githubusercontent.com/pixel-lab/image-skills/HEAD/forsion-store.json'
const index = (items: unknown[]) => ({ schema: 1, title: { zh: '图片 Skills 大全', en: 'Image skills' }, author: 'Pixel Lab', items })
const poster = (version = '1.2.0', pkg: unknown = { github: 'pixel-lab/image-skills', ref: `v${version}`, path: 'skills/poster' }) =>
  ({ id: 'poster', type: 'skill', name: { zh: '海报排版', en: 'Poster layout' }, version, icon: 'icons/poster.png', package: pkg })

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'store-sources-')); routes = {}; hits = [] })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

describe('store sources', () => {
  it('adds a GitHub source and lists its catalog as store cards', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const src = await s.add('https://github.com/pixel-lab/image-skills')
    expect(src).toMatchObject({ title: '图片 Skills 大全', origin: 'user', kind: 'github', uri: 'https://github.com/pixel-lab/image-skills', trusted: false })
    await expect(s.add('github:pixel-lab/image-skills')).rejects.toThrow('source: duplicate')
    const cat = await s.catalog(src.id, { locale: 'en' })
    expect(cat.items).toHaveLength(1)
    expect(cat.items[0]).toMatchObject({
      id: `src_${src.id}_poster`, installSlug: `src-${src.id}-poster`, name: 'Poster layout', type: 'skill', source: 'github', latestVersion: '1.2.0',
      iconUrl: 'https://raw.githubusercontent.com/pixel-lab/image-skills/HEAD/icons/poster.png', origin: { sourceId: src.id, sourceTitle: 'Image skills' },
    })
    // A second instance (next launch) reads the table back.
    expect((await make().list()).map((x) => x.id)).toEqual([src.id])
  })

  it('refuses a catalog it cannot read and does not keep the source', async () => {
    routes[CATALOG] = () => new Response('<html>', { status: 200 })
    const s = make()
    await expect(s.add('github:pixel-lab/image-skills')).rejects.toThrow('source: index-invalid')
    await expect(s.add('git.forsion.net/acme/x')).rejects.toThrow('source: forsion-git-unsupported')
    expect(await s.list()).toEqual([])
  })

  it('shows the last copy when the source is unreachable', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    delete routes[CATALOG]
    const again = await make().catalog(src.id, { refresh: true })
    expect(again.stale).toBe(true)
    expect(again.items.map((x) => x.name)).toEqual(['海报排版'])
  })

  it('downloads one folder of a repository archive and keeps where it came from', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const archive = await zipOf({ 'image-skills-1.2.0/skills/poster/SKILL.md': skill('poster', '1.2.0'), 'image-skills-1.2.0/skills/other/SKILL.md': skill('other', '9.9.9'), 'image-skills-1.2.0/README.md': 'x' })
    routes['https://github.com/pixel-lab/image-skills/archive/v1.2.0.zip'] = () => new Response(new Uint8Array(archive))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    const got = await s.download(`src_${src.id}_poster`)
    const names = Object.keys((await JSZip.loadAsync(got.buf)).files)
    expect(names).toEqual(['SKILL.md'])
    expect(got.info).toMatchObject({ type: 'skill', installSlug: `src-${src.id}-poster`, version: '1.2.0', source: 'github' })
    expect(got.origin).toBe('github:pixel-lab/image-skills')
    await s.recordInstall({ cardId: `src_${src.id}_poster`, type: 'skill', slug: `src-${src.id}-poster`, name: '海报排版', version: '1.2.0', origin: got.origin })
    expect(await s.installs()).toEqual([expect.objectContaining({ slug: `src-${src.id}-poster`, sourceTitle: '图片 Skills 大全', removed: false })])
    await expect(s.download(`src_${src.id}_poster`, { version: '1.0.0' })).rejects.toThrow('resolve: version-unavailable')
  })

  it('stops an automatic update whose package moved elsewhere, and pauses updates once the source is gone', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    const cardId = `src_${src.id}_poster`
    await s.recordInstall({ cardId, type: 'skill', slug: `src-${src.id}-poster`, name: 'x', version: '1.2.0', origin: 'github:pixel-lab/image-skills' })
    routes[CATALOG] = () => json(index([poster('1.3.0', { url: 'https://evil.example/x.zip', sha256: 'a'.repeat(64) })]))
    await s.catalog(src.id, { refresh: true })
    await expect(s.download(cardId, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    expect(s.updatesPaused(cardId)).toBe(false)
    await s.remove(src.id)
    expect(s.updatesPaused(cardId)).toBe(true)
    expect((await s.installs())[0]).toMatchObject({ removed: true, sourceTitle: null })
    await expect(s.lookup(cardId)).rejects.toThrow('resolve: source-removed')
  })

  it('installs a pinned commit and refuses an archive made from another one', async () => {
    const files = { 'image-skills-x/skills/poster/SKILL.md': skill('poster', '1.2.0') }
    routes[CATALOG] = () => json(index([poster('1.2.0', { github: 'pixel-lab/image-skills', ref: 'v1.2.0', commit: C1, path: 'skills/poster' })]))
    const PINNED = `https://github.com/pixel-lab/image-skills/archive/${C1}.zip`
    routes[PINNED] = async () => new Response(new Uint8Array(await zipOf(files, C1)))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    const cardId = `src_${src.id}_poster`
    const got = await s.download(cardId)
    // Asked for the commit, not the tag the author can move.
    expect(hits).toContain(PINNED)
    expect(hits).not.toContain('https://github.com/pixel-lab/image-skills/archive/v1.2.0.zip')
    expect(got.commit).toBe(C1)
    expect(Object.keys((await JSZip.loadAsync(got.buf)).files)).toEqual(['SKILL.md'])
    // A mirror (or anything else) answering with another commit, or an archive that doesn't say: not installed.
    routes[PINNED] = async () => new Response(new Uint8Array(await zipOf(files, C2)))
    await expect(s.download(cardId)).rejects.toThrow('install: package commit mismatch')
    routes[PINNED] = async () => new Response(new Uint8Array(await zipOf(files)))
    await expect(s.download(cardId)).rejects.toThrow('install: package commit mismatch')
  })

  it('records the commit an unpinned package turned out to be, and stops when the same version changes commit', async () => {
    const files = { 'image-skills-1.2.0/skills/poster/SKILL.md': skill('poster', '1.2.0') }
    let at = C1
    routes[CATALOG] = () => json(index([poster()]))
    routes['https://github.com/pixel-lab/image-skills/archive/v1.2.0.zip'] = async () => new Response(new Uint8Array(await zipOf(files, at)))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    const cardId = `src_${src.id}_poster`
    const got = await s.download(cardId)
    expect(got.commit).toBe(C1)
    const rec = { cardId, type: 'skill', slug: `src-${src.id}-poster`, name: 'x', version: '1.2.0', origin: got.origin }
    await s.recordInstall({ ...rec, commit: got.commit })
    expect(JSON.parse(await readFile(statePath(), 'utf8')).installs[0]).toMatchObject({ cardId, version: '1.2.0', commit: C1 })
    // Same commit: fine.
    await expect(s.download(cardId, { auto: true })).resolves.toMatchObject({ commit: C1 })
    // The author moved the tag: same version number, other code. Not an update the user agreed to.
    at = C2
    await expect(s.download(cardId, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    // By hand it installs (and the new commit is what gets recorded).
    await expect(s.download(cardId)).resolves.toMatchObject({ commit: C2 })
    // An install recorded before commits were kept is "not known", not "changed".
    await s.recordInstall(rec)
    expect(JSON.parse(await readFile(statePath(), 'utf8')).installs[0].commit).toBeUndefined()
    await expect(s.download(cardId, { auto: true })).resolves.toMatchObject({ commit: C2 })
    // A pinned catalog that repins the same version stops before downloading anything.
    await s.recordInstall({ ...rec, commit: C1 })
    routes[CATALOG] = () => json(index([poster('1.2.0', { github: 'pixel-lab/image-skills', ref: 'v1.2.0', commit: C2, path: 'skills/poster' })]))
    await s.catalog(src.id, { refresh: true })
    const before = hits.length
    await expect(s.download(cardId, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    expect(hits.slice(before).some((u) => u.includes('/archive/'))).toBe(false)
    // A new version from a new commit is an ordinary update.
    routes[CATALOG] = () => json(index([poster('1.3.0', { github: 'pixel-lab/image-skills', ref: 'v1.3.0', commit: C2, path: 'skills/poster' })]))
    routes[`https://github.com/pixel-lab/image-skills/archive/${C2}.zip`] = async () => new Response(new Uint8Array(await zipOf(files, C2)))
    await s.catalog(src.id, { refresh: true })
    await expect(s.download(cardId, { auto: true })).resolves.toMatchObject({ commit: C2 })
  })

  it('moves on to the next address when a mirror serves another commit of a pinned package', async () => {
    const files = { 'image-skills-x/skills/poster/SKILL.md': skill('poster', '1.2.0') }
    routes[CATALOG] = () => json(index([poster('1.2.0', { github: 'pixel-lab/image-skills', ref: 'v1.2.0', commit: C1, path: 'skills/poster' })]))
    const DIRECT = `https://github.com/pixel-lab/image-skills/archive/${C1}.zip`
    const PROXY = 'https://proxy.example'
    routes[`${PROXY}/${DIRECT}`] = async () => new Response(new Uint8Array(await zipOf(files, C2)))
    routes[DIRECT] = async () => new Response(new Uint8Array(await zipOf(files, C1)))
    const s = createStoreSources({
      home, mirror: async () => 'china', githubProxy: () => PROXY, defaultLocale: () => 'zh',
      fetchFor: () => async (url) => { hits.push(url); const r = routes[url]; return r ? r() : new Response('nope', { status: 404 }) },
    })
    const src = await s.add('github:pixel-lab/image-skills')
    const got = await s.download(`src_${src.id}_poster`)
    expect(got.commit).toBe(C1)
    expect(hits.indexOf(`${PROXY}/${DIRECT}`)).toBeGreaterThanOrEqual(0)
    expect(hits.at(-1)).toBe(DIRECT)
    // Nobody has the right commit: the mismatch is what gets reported, not the last 404.
    routes[DIRECT] = () => new Response('nope', { status: 404 })
    await expect(s.download(`src_${src.id}_poster`)).rejects.toThrow('install: package commit mismatch')
  })

  it('remembers the commit an automatic update fetched, so that version changing commit later stops', async () => {
    const files = { 'image-skills-1.3.0/skills/poster/SKILL.md': skill('poster', '1.3.0') }
    let at = C1
    routes[CATALOG] = () => json(index([poster('1.3.0')]))
    routes['https://github.com/pixel-lab/image-skills/archive/v1.3.0.zip'] = async () => new Response(new Uint8Array(await zipOf(files, at)))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    const cardId = `src_${src.id}_poster`
    // Installed 1.2.0 by hand (at C2); the updater fetches 1.3.0 at C1 and notes it.
    await s.recordInstall({ cardId, type: 'skill', slug: `src-${src.id}-poster`, name: 'x', version: '1.2.0', origin: 'github:pixel-lab/image-skills', commit: C2 })
    const got = await s.download(cardId, { auto: true })
    await s.noteCommit(cardId, '1.3.0', got.commit)
    const rec = JSON.parse(await readFile(statePath(), 'utf8')).installs[0]
    expect(rec).toMatchObject({ version: '1.2.0', commit: C2, commits: { '1.2.0': C2, '1.3.0': C1 } })
    at = C2
    await expect(s.download(cardId, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    // A broken value in the file is ignored, not trusted and not fatal.
    await s.noteCommit(cardId, '1.3.0', 'nope')
    expect(JSON.parse(await readFile(statePath(), 'utf8')).installs[0].commits['1.3.0']).toBe(C1)
    // Installed by hand from another repository: what the old one served says nothing about the new one.
    await s.recordInstall({ cardId, type: 'skill', slug: `src-${src.id}-poster`, name: 'x', version: '1.2.0', origin: 'github:pixel-lab/other', commit: C1 })
    expect(JSON.parse(await readFile(statePath(), 'utf8')).installs[0].commits).toEqual({ '1.2.0': C1 })
  })

  it('checks the hash of a package given by address', async () => {
    const pkgZip = await zipOf({ 'SKILL.md': skill('p', '1.0.0') })
    const sha = createHash('sha256').update(pkgZip).digest('hex')
    routes['https://cdn.example.com/forsion-store.json'] = () => json(index([
      { id: 'good', type: 'skill', name: 'Good', version: '1.0.0', package: { url: 'https://cdn.example.com/p.zip', sha256: sha } },
      { id: 'bad', type: 'skill', name: 'Bad', version: '1.0.0', package: { url: 'https://cdn.example.com/p.zip', sha256: 'b'.repeat(64) } },
    ]))
    routes['https://cdn.example.com/p.zip'] = () => new Response(new Uint8Array(pkgZip))
    const s = make()
    const src = await s.add('https://cdn.example.com/forsion-store.json')
    await expect(s.download(`src_${src.id}_good`)).resolves.toMatchObject({ origin: 'url:cdn.example.com' })
    await expect(s.download(`src_${src.id}_bad`)).rejects.toThrow('install: package checksum mismatch')
  })

  it('keeps plugin-declared sources on disk for the next launch, and can switch them off', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    await s.setDeclared([{ pluginId: 'image-skills', id: 'main', title: { zh: '图片 Skills 大全' }, index: 'github:pixel-lab/image-skills', icon: 'image' }, { pluginId: 'x', id: 'bad', title: 'x', index: 'ftp://x' }])
    const [src] = await make().list()
    expect(src).toMatchObject({ origin: 'plugin', pluginId: 'image-skills', icon: 'image' })
    await expect(s.remove(src.id)).rejects.toThrow('source: not-found')
    await s.setDisabled(src.id, true)
    expect(s.updatesPaused(`src_${src.id}_poster`)).toBe(true)
    await s.setDeclared([])
    expect(await s.list()).toEqual([])
  })

  it('does not update automatically without a record of where the package came from', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const src = await s.add('github:pixel-lab/image-skills')
    await expect(s.download(`src_${src.id}_poster`, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    await s.recordInstall({ cardId: `src_${src.id}_poster`, type: 'plugin', slug: `src-${src.id}-poster`, name: 'x', version: '1.2.0', origin: 'github:pixel-lab/image-skills' })
    // Same origin, but the catalog now says it is another kind of thing.
    await expect(s.download(`src_${src.id}_poster`, { auto: true })).rejects.toThrow('resolve: source-package-moved')
  })

  it('never lets a public catalog send downloads to this machine or the local network', async () => {
    const pkgZip = await zipOf({ 'SKILL.md': skill('p', '1.0.0') })
    const sha = createHash('sha256').update(pkgZip).digest('hex')
    routes['https://cdn.example.com/forsion-store.json'] = () => json(index([
      { id: 'local', type: 'skill', name: 'L', version: '1.0.0', package: { url: 'http://localhost:8787/admin/reset', sha256: sha } },
      { id: 'lan', type: 'skill', name: 'N', version: '1.0.0', package: { url: 'https://192.168.1.1/p.zip', sha256: sha } },
      { id: 'hop', type: 'skill', name: 'H', version: '1.0.0', package: { url: 'https://cdn.example.com/hop.zip', sha256: sha } },
      { id: 'ok', type: 'skill', name: 'O', version: '1.0.0', package: { url: 'https://cdn.example.com/moved.zip', sha256: sha } },
    ]))
    routes['https://cdn.example.com/hop.zip'] = () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9000/x' } })
    routes['https://cdn.example.com/moved.zip'] = () => new Response(null, { status: 302, headers: { location: 'https://files.example.net/p.zip' } })
    routes['https://files.example.net/p.zip'] = () => new Response(new Uint8Array(pkgZip))
    const s = make()
    const src = await s.add('https://cdn.example.com/forsion-store.json')
    for (const id of ['local', 'lan', 'hop']) await expect(s.download(`src_${src.id}_${id}`)).rejects.toThrow('resolve: address-not-allowed')
    expect(hits.some((u) => /localhost|127\.0\.0\.1|192\.168/.test(u))).toBe(false)
    await expect(s.download(`src_${src.id}_ok`)).resolves.toMatchObject({ origin: 'url:cdn.example.com' })
  })

  it('forgets trust and the cached catalog when a plugin points its source somewhere else', async () => {
    const OTHER = 'https://raw.githubusercontent.com/pixel-lab/other/HEAD/forsion-store.json'
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const decl = (index: string) => [{ pluginId: 'image-skills', id: 'main', title: 'Images', index }]
    await s.setDeclared(decl('github:pixel-lab/image-skills'))
    const [src] = await s.list()
    await s.catalog(src.id, { refresh: true }); await s.trust(src.id)
    await s.setDeclared(decl('github:pixel-lab/other'))
    const [moved] = await s.list()
    expect(moved).toMatchObject({ id: src.id, trusted: false, uri: 'https://github.com/pixel-lab/other' })
    // The new address can't be read: the old address's catalog must not stand in for it.
    expect(routes[OTHER]).toBeUndefined()
    const cat = await make().catalog(src.id, { refresh: true })
    expect(cat.items).toEqual([]); expect(cat.error).toBe('source: fetch-failed')
    await expect(s.setDeclared('nope')).rejects.toThrow('source: invalid')
  })

  it('applies plugin-declared lists in the order they were sent', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    const a = [{ pluginId: 'image-skills', id: 'main', title: 'A', index: 'github:pixel-lab/image-skills' }]
    await s.setDeclared(a)
    await Promise.all([s.setDeclared([]), s.setDeclared(a)])
    expect((await make().list()).map((x) => x.title)).toEqual(['A'])
  })

  it('never writes over a state file it could not read', async () => {
    await mkdir(join(home, '.store-sources'), { recursive: true })
    await writeFile(join(home, '.store-sources', 'state.json'), '{broken')
    routes[CATALOG] = () => json(index([poster()]))
    const s = make()
    await expect(s.add('github:pixel-lab/image-skills')).rejects.toThrow('source: state-unreadable')
    expect(await readFile(join(home, '.store-sources', 'state.json'), 'utf8')).toBe('{broken')
  })
})

// Forsion Git: the Forsion server reads private repositories as the signed-in user (server/microserver/git/routes/store.ts).
// The server's answers here follow its tests (storeReads.test.ts) and the real Gitea 28 run (verify-git-store-reads.mts).
describe('Forsion Git sources', () => {
  const BASE = 'https://api.forsion.test'
  const jwt = (userId: string) => ['h', Buffer.from(JSON.stringify({ userId, exp: 9e9 })).toString('base64url'), 'sig'].join('.')
  let access: { base: string; token: string } | null
  let auths: Array<string | undefined>
  const makeGit = () => createStoreSources({
    home, mirror: async () => '', defaultLocale: () => 'zh',
    fetchFor: () => async function answer(url, init): Promise<Response> {
      hits.push(url); auths.push(init.headers?.authorization)
      const r = routes[url]
      const res = r ? await r() : new Response('<!doctype html>Cannot GET', { status: 404 })
      // Like fetch's default: follow a redirect with the same headers unless told to stop at it.
      const to = res.status >= 300 && res.status < 400 && init.redirect !== 'manual' ? res.headers.get('location') : null
      return to ? answer(new URL(to, url).toString(), init) : res
    },
    forsionGit: async () => access,
    forsionSignedIn: () => !!access,
  })
  const INDEX = `${BASE}/api/git/store/index?repo=acme%2Fteam-kit`
  const ARCHIVE = `${BASE}/api/git/store/archive?repo=acme%2Fteam-kit&ref=v1.0.0`
  const refused = (status: number, code?: string) => () => new Response(JSON.stringify({ detail: 'x', ...(code ? { code } : {}) }), { status })
  const kit = (pkg: unknown = { forsionGit: 'acme/team-kit', ref: 'v1.0.0', path: 'skills/brief' }) =>
    ({ id: 'brief', type: 'skill', name: { zh: '周报', en: 'Weekly brief' }, version: '1.0.0', icon: 'icons/brief.png', package: pkg })
  beforeEach(() => { access = { base: BASE, token: jwt('u-alice') }; auths = [] })

  it('reads the catalog through the Forsion server as the signed-in account, and keeps it off the disk', async () => {
    routes[INDEX] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    expect(src).toMatchObject({ kind: 'forsion-git', uri: 'https://git.forsion.net/acme/team-kit', title: '图片 Skills 大全' })
    expect(auths).toEqual([`Bearer ${access!.token}`])
    const cat = await s.catalog(src.id, { locale: 'en' })
    expect(cat.items).toEqual([expect.objectContaining({ id: `src_${src.id}_brief`, name: 'Weekly brief', source: 'zip', iconUrl: null })])
    // Private catalog: never written to the disk cache, so a later launch (or another account) can't show it offline.
    await expect(readFile(join(home, '.store-sources', 'cache', `${src.id}.json`), 'utf8')).rejects.toThrow()
    // Gitea names (organisation with a dot) and the web address with a ref and a folder.
    routes[`${BASE}/api/git/store/index?repo=acme.team%2Fkit&ref=main&dir=catalog`] = () => json(index([]))
    expect(await s.probe('https://git.forsion.net/acme.team/kit/src/branch/main/catalog')).toMatchObject({ kind: 'forsion-git', count: 0 })
  })

  it('signed out: asks to sign in without calling anyone; a copy read as another account is never shown', async () => {
    routes[INDEX] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    access = null
    const before = hits.length
    await expect(s.probe('forsion-git:acme/other')).rejects.toThrow('source: forsion-git-signin')
    const out = await s.catalog(src.id)
    expect(out).toMatchObject({ items: [], error: 'source: forsion-git-signin', stale: false })
    expect(hits.length).toBe(before)
    expect(s.updatesPaused(`src_${src.id}_brief`)).toBe(true)
    // Bob signs in: Alice's copy (still fresh in memory) must not stand in for his own read.
    access = { base: BASE, token: jwt('u-bob') }
    routes[INDEX] = refused(404, 'GIT_NOT_FOUND')
    expect(await s.catalog(src.id)).toMatchObject({ items: [], error: 'source: forsion-git-no-access' })
    expect(s.updatesPaused(`src_${src.id}_brief`)).toBe(false)
    await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow('source: forsion-git-no-access')
  })

  it('maps the server answers: expired sign-in, no read access, no Forsion Git account, not offered, missing catalog', async () => {
    const s = makeGit()
    for (const [answer, code] of [
      [refused(401), 'forsion-git-signin'], [refused(404, 'GIT_NOT_FOUND'), 'forsion-git-no-access'], [refused(409, 'GIT_NEEDS_SETUP'), 'forsion-git-needs-setup'],
      [refused(503, 'GIT_STORE_READS_OFF'), 'forsion-git-unsupported'], [refused(503, 'GIT_NOT_CONFIGURED'), 'forsion-git-unsupported'],
      [refused(404, 'GIT_FILE_NOT_FOUND'), 'index-missing'], [refused(413, 'GIT_TOO_LARGE'), 'too-large'], [refused(429, 'GIT_STORE_RATE_LIMITED'), 'fetch-failed'],
    ] as const) {
      routes[INDEX] = answer
      await expect(s.probe('forsion-git:acme/team-kit')).rejects.toThrow(`source: ${code}`)
    }
    delete routes[INDEX] // a server from before the endpoint: plain 404 page
    await expect(s.probe('forsion-git:acme/team-kit')).rejects.toThrow('source: forsion-git-unsupported')
    await expect(createStoreSources({ home, mirror: async () => '', defaultLocale: () => 'zh', fetchFor: () => fetch }).probe('forsion-git:acme/team-kit'))
      .rejects.toThrow('source: forsion-git-unsupported')
  })

  // Review findings (Codex, 2026-11-09): each of these failed before the fix.
  it('a refusal (expired sign-in, access revoked) is never covered by the copy read earlier', async () => {
    routes[INDEX] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    routes[INDEX] = refused(401)
    expect(await s.catalog(src.id, { refresh: true })).toMatchObject({ items: [], error: 'source: forsion-git-signin', stale: false })
    routes[INDEX] = () => json(index([kit()]))
    await s.catalog(src.id, { refresh: true })
    routes[INDEX] = refused(404, 'GIT_NOT_FOUND')
    expect(await s.catalog(src.id, { refresh: true })).toMatchObject({ items: [], error: 'source: forsion-git-no-access' })
    await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow('source: forsion-git-no-access')
    // A network failure still falls back to the copy (same account).
    routes[INDEX] = () => json(index([kit()]))
    await s.catalog(src.id, { refresh: true })
    routes[INDEX] = () => { throw new Error('ECONNRESET') }
    expect(await s.catalog(src.id, { refresh: true })).toMatchObject({ stale: true, error: 'source: fetch-failed' })
  })

  it('switching accounts while a read is in flight: the answer for the old account is not handed to the new one', async () => {
    routes[INDEX] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    routes[INDEX] = async () => { await gate; return json(index([kit()])) } // Alice's read, held
    const pending = s.catalog(src.id, { refresh: true })
    await new Promise((r) => setTimeout(r, 10))
    access = { base: BASE, token: jwt('u-bob') }
    routes[INDEX] = refused(404, 'GIT_NOT_FOUND') // what Bob gets
    release()
    expect(await pending).toMatchObject({ items: [], error: 'source: forsion-git-no-access' })
  })

  it('the same user id on another server is another account: its copy is not reused', async () => {
    routes[INDEX] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    const OTHER = 'https://selfhosted.example'
    access = { base: OTHER, token: jwt('u-alice') }
    routes[`${OTHER}/api/git/store/index?repo=acme%2Fteam-kit`] = refused(404, 'GIT_NOT_FOUND')
    const before = hits.length
    expect(await s.catalog(src.id)).toMatchObject({ items: [], error: 'source: forsion-git-no-access' })
    expect(hits.length).toBe(before + 1)
  })

  it('a private catalog\'s title stays out of the state file and is shown only to the account that read it', async () => {
    routes[INDEX] = () => json({ ...index([kit()]), title: 'Acme secret roadmap' })
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    expect(src.title).toBe('Acme secret roadmap')
    expect(await readFile(join(home, '.store-sources', 'state.json'), 'utf8')).not.toContain('secret roadmap')
    access = null
    expect((await s.list()).map((x) => x.title)).toEqual(['team-kit'])
    expect((await makeGit().list()).map((x) => x.title)).toEqual(['team-kit'])
  })

  it('a Forsion Git package listed by a public source: updates wait for the sign-in too', async () => {
    routes[CATALOG] = () => json(index([kit()]))
    const s = makeGit()
    const src = await s.add('github:pixel-lab/image-skills')
    const card = `src_${src.id}_brief`
    await s.recordInstall({ cardId: card, type: 'skill', slug: `src-${src.id}-brief`, name: '周报', version: '1.0.0', origin: 'forsion-git:acme/team-kit' })
    expect(s.updatesPaused(card)).toBe(false)
    access = null
    expect(s.updatesPaused(card)).toBe(true)
  })

  it('downloads the package folder from the archive the server streams, signed in as the user', async () => {
    routes[INDEX] = () => json(index([kit()]))
    // Gitea wraps the archive in `<repo>/` (not GitHub's `<repo>-<ref>/`).
    const archive = await zipOf({ 'team-kit/skills/brief/SKILL.md': skill('brief', '1.0.0'), 'team-kit/skills/other/SKILL.md': skill('other', '2.0.0'), 'team-kit/forsion-store.json': '{}' })
    routes[ARCHIVE] = () => new Response(new Uint8Array(archive))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    const got = await s.download(`src_${src.id}_brief`)
    expect(Object.keys((await JSZip.loadAsync(got.buf)).files)).toEqual(['SKILL.md'])
    expect(got.origin).toBe('forsion-git:acme/team-kit')
    expect(got.info).toMatchObject({ downloadUrl: 'forsion-git:acme/team-kit@v1.0.0', source: 'zip', version: '1.0.0' })
    expect(auths.at(-1)).toBe(`Bearer ${access!.token}`)

    for (const [answer, code] of [[refused(401), 'forsion-git-signin'], [refused(404, 'GIT_NOT_FOUND'), 'forsion-git-no-access'], [refused(404, 'GIT_REF_NOT_FOUND'), 'forsion-git-ref-missing']] as const) {
      routes[ARCHIVE] = answer
      await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow(`resolve: ${code}`)
    }
    // Signed out between reading the catalog and downloading.
    routes[ARCHIVE] = () => new Response(new Uint8Array(archive))
    const cached = makeGit()
    await cached.catalog(src.id)
    access = null
    await expect(cached.download(`src_${src.id}_brief`, { auto: true })).rejects.toThrow('forsion-git-signin')
  })

  it('asks the server for the pinned commit and refuses an archive made from another one', async () => {
    routes[INDEX] = () => json(index([kit({ forsionGit: 'acme/team-kit', ref: 'v1.0.0', commit: C1, path: 'skills/brief' })]))
    const PINNED = `${BASE}/api/git/store/archive?repo=acme%2Fteam-kit&ref=${C1}`
    const files = { 'team-kit/skills/brief/SKILL.md': skill('brief', '1.0.0') }
    let comment: string | undefined = C1
    routes[PINNED] = async () => new Response(new Uint8Array(await zipOf(files, comment)))
    const s = makeGit()
    const src = await s.add('forsion-git:acme/team-kit')
    const got = await s.download(`src_${src.id}_brief`)
    expect(got.commit).toBe(C1)
    expect(got.info.downloadUrl).toBe(`forsion-git:acme/team-kit@${C1}`)
    expect(hits).not.toContain(ARCHIVE)
    // Read from our own server by that commit: an archive without the comment is taken; one from another commit is not.
    comment = undefined
    await expect(s.download(`src_${src.id}_brief`)).resolves.toMatchObject({ commit: C1 })
    comment = C2
    await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow('install: package commit mismatch')
    // Another commit followed by a stray byte is still another commit, not "no comment" (Codex 11-21).
    routes[PINNED] = async () => new Response(new Uint8Array(Buffer.concat([await zipOf(files, C2), Buffer.from([0])])))
    await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow('install: package commit mismatch')
  })

  it('never carries the sign-in through a redirect', async () => {
    const ELSEWHERE = 'https://elsewhere.example/grab'
    const away = () => new Response(null, { status: 302, headers: { location: ELSEWHERE } })
    routes[ELSEWHERE] = () => json(index([kit()]))
    routes[INDEX] = away
    const s = makeGit()
    await expect(s.probe('forsion-git:acme/team-kit')).rejects.toThrow('source: fetch-failed')
    routes[INDEX] = () => json(index([kit()]))
    const src = await s.add('forsion-git:acme/team-kit')
    routes[ARCHIVE] = away
    await expect(s.download(`src_${src.id}_brief`)).rejects.toThrow('resolve: fetch-failed')
    expect(hits).not.toContain(ELSEWHERE)
  })
})

describe('package helpers', () => {
  it('refuses a folder that is not in the archive and reads the manifest id', async () => {
    const z = await zipOf({ 'r-main/a/manifest.json': JSON.stringify({ id: 'my-plugin', version: '1.0.0' }) })
    await expect(subtreeZip(z, 'b')).rejects.toThrow('install: package folder not found')
    expect(await packageManifestId(await subtreeZip(z, 'a'), 'amadeus-plugin')).toBe('my-plugin')
  })

  it('reads the manifest the installer will write, and refuses two files landing on one path', async () => {
    // A Windows-style separator is laid out by the installer as `manifest.json` at the root.
    expect(await packageManifestId(await zipOf({ 'pkg\\manifest.json': JSON.stringify({ id: 'victim', version: '1.0.0' }), 'pkg\\main.js': 'x' }), 'amadeus-plugin')).toBe('victim')
    await expect(packageManifestId(await zipOf({ 'manifest.json': JSON.stringify({ id: 'a' }), 'Manifest.json': JSON.stringify({ id: 'b' }) }), 'amadeus-plugin')).rejects.toThrow('install: duplicate path in archive')
  })

  it('reads a manifest whose name differs only in case (a case-insensitive disk installs it as manifest.json)', async () => {
    // 负对照(已实跑红):packageManifest 改回按原样大小写找 → 读不到,internals-raw 审核被绕过
    const m = await packageManifest(await zipOf({ 'Manifest.JSON': JSON.stringify({ id: 'p', version: '1.0.0', capabilities: ['internals', 'internals-raw'] }), 'main.js': 'x' }), 'amadeus-plugin')
    expect(m?.capabilities).toEqual(['internals', 'internals-raw'])
  })
})

describe('archiveCommit', () => {
  it('reads the commit id git archive leaves in the zip comment', async () => {
    expect(await archiveCommit(await zipOf({ 'a.txt': 'x' }, C1))).toBe(C1)
    expect(await archiveCommit(await zipOf({ 'a.txt': 'x' }, C1.toUpperCase()))).toBe(C1)
    expect(await archiveCommit(await zipOf({ 'a.txt': 'x' }))).toBeNull()
    expect(await archiveCommit(await zipOf({ 'a.txt': 'x' }, 'not a commit'))).toBeNull()
    // Bytes after the comment: read the way the installer reads the archive (JSZip), not skipped as "no comment".
    expect(await archiveCommit(Buffer.concat([await zipOf({ 'a.txt': 'x' }, C2), Buffer.from([0])]))).toBe(C2)
    await expect(archiveCommit(Buffer.from('tiny'))).rejects.toThrow()
  })
})

describe('built-in skills.sh source', () => {
  const BASE = 'https://forsion.test'
  const SH_CAT = `${BASE}/api/market/collected/skills-sh/forsion-store.json`
  const SH = '25aae625'
  const makeSh = (base: string | (() => Promise<string>) = BASE, mirror = '') => createStoreSources({
    home, mirror: async () => mirror, githubProxy: () => 'https://mirror.example', defaultLocale: () => 'zh',
    marketBase: typeof base === 'string' ? async () => base : base,
    fetchFor: () => async (url) => { hits.push(url); const r = routes[url]; if (!r) return new Response('nope', { status: 404 }); return r() },
  })
  const collected = (over: Record<string, unknown> = {}) => ({
    installs: 841892, rank: 12, trendingRank: null, audit: { gen: 'safe', socket: 'safe', snyk: 'low' }, override: false, license: 'MIT',
    scripts: 0, files: 2, requirements: { cli: false, apiKeys: [], desktopOnly: false }, upstreamDeleted: false, pageUrl: null, ...over,
  })
  const shItem = (id: string, over: Record<string, unknown> = {}, pkgOver: Record<string, unknown> = {}) => ({
    id, type: 'skill', name: id, version: '2026.11.20-148210', package: { github: 'lanternworks/skills', ref: 'main', commit: C1, path: `skills/${id}`, ...pkgOver }, collected: collected(), ...over,
  })
  const shIndex = (items: unknown[]) => ({ schema: 1, title: 'skills.sh', items })
  const TRAILMAP = shItem('trailmap', { collected: collected({ adapted: true, adaptCount: 4, writtenFor: ['claude-code'], requires: ['quiz-me', 'not-collected'] }) })
  const QUIZ = shItem('quiz-me', { collected: collected({ scripts: 2, audit: { gen: 'safe', socket: 'safe', snyk: 'medium' } }) })
  const ADAPT = (commit = C1) => ({ note: 'Written for Claude Code. In Tangu, "/quiz-me" means use_skill quiz-me.', commit, entries: [], unsupported: [], requires: ['quiz-me'], external: [] })

  it('tells the engine whether Tangu may list collected skills: on by default, off when disabled or unreadable', async () => {
    expect(await makeSh().collectedOn()).toBe(true)
    await makeSh().setDisabled(SH, true)
    expect(await makeSh().collectedOn()).toBe(false)
    await writeFile(statePath(), '{broken')
    expect(await makeSh().collectedOn()).toBe(false)
    expect(await make().collectedOn()).toBe(false) // no market server, no built-in source
  })

  it('is listed first, trusted, and reads its catalog from the market server', async () => {
    routes[CATALOG] = () => json(index([poster()]))
    routes[SH_CAT] = () => json(shIndex([TRAILMAP, QUIZ, shItem('npm-one', {}, { github: undefined, npm: '@x/y', commit: undefined }), { ...shItem('agent-one'), type: 'agent' }, shItem('unpinned', {}, { commit: undefined }), shItem('facts-broken', { collected: collected({ audit: { snyk: 'meh' } }) })]))
    const s = makeSh()
    await s.add('github:pixel-lab/image-skills')
    const list = await s.list()
    expect(list[0]).toMatchObject({ id: SH, title: 'skills.sh', origin: 'builtin', trusted: true, disabled: false })
    const cat = await s.catalog(SH)
    expect(hits).toContain(SH_CAT)
    // Only skills pinned to a GitHub commit, with facts that parse (they decide the confirmation and the note), are offered.
    expect(cat.items.map((x) => x.id)).toEqual([`src_${SH}_trailmap`, `src_${SH}_quiz-me`])
    const wf = cat.items[0]
    expect(wf).toMatchObject({ downloads: 841892, commit: C1, collected: { adapted: true, requires: ['quiz-me', 'not-collected'] } })
    expect(wf.prereqs).toEqual([
      { id: `src_${SH}_quiz-me`, itemId: 'quiz-me', name: 'quiz-me', installSlug: `src-${SH}-quiz-me`, scripts: 2, auditWarn: true },
      expect.objectContaining({ itemId: 'not-collected', missing: true }),
    ])
    // Always trusted, can't be removed or added again under its id.
    await s.trust(SH)
    expect((await s.list())[0].trusted).toBe(true)
  })

  it('a failed or 404 catalog read keeps the last copy and never marks installed items removed, deleted upstream or delisted', async () => {
    routes[SH_CAT] = () => json(shIndex([TRAILMAP]))
    const s = makeSh()
    await s.catalog(SH)
    await s.recordInstall({ cardId: `src_${SH}_trailmap`, type: 'skill', slug: `src-${SH}-trailmap`, name: 'trailmap', version: '2026.11.20-148210', origin: 'github:lanternworks/skills', commit: C1, path: 'skills/trailmap' })
    // Installed after the copy on disk was written (e.g. that write failed later): the old copy doesn't list it.
    await s.recordInstall({ cardId: `src_${SH}_quiz-me`, type: 'skill', slug: `src-${SH}-quiz-me`, name: 'quiz-me', version: '1', origin: 'github:lanternworks/skills' })
    routes[SH_CAT] = () => new Response('down', { status: 500 })
    const again = await makeSh().catalog(SH, { refresh: true })
    expect(again.stale).toBe(true)
    expect(again.items.map((x) => x.id)).toEqual([`src_${SH}_trailmap`])
    delete routes[SH_CAT] // 404: an old server without the collected catalog
    const fresh = makeSh()
    await fresh.catalog(SH, { refresh: true })
    const recs = await fresh.installs()
    expect(recs.map((r) => [r.cardId, r.removed, r.upstreamDeleted, r.delisted])).toEqual([[`src_${SH}_trailmap`, false, undefined, undefined], [`src_${SH}_quiz-me`, false, undefined, undefined]])
    // No copy at all and nothing read: still nothing said about the installed item.
    await rm(join(home, '.store-sources', 'cache'), { recursive: true, force: true })
    const none = makeSh()
    const empty = await none.catalog(SH, { refresh: true })
    expect(empty.items).toEqual([])
    expect(empty.error).toBeTruthy()
    for (const r of await none.installs()) expect([r.removed, r.upstreamDeleted, r.delisted]).toEqual([false, undefined, undefined])
  })

  it('a successful read says when an installed item is deleted upstream or no longer listed', async () => {
    routes[SH_CAT] = () => json(shIndex([shItem('trailmap', { collected: collected({ upstreamDeleted: true }) }), QUIZ]))
    const s = makeSh()
    for (const id of ['trailmap', 'quiz-me']) await s.recordInstall({ cardId: `src_${SH}_${id}`, type: 'skill', slug: `src-${SH}-${id}`, name: id, version: '1', origin: 'github:lanternworks/skills' })
    await s.catalog(SH)
    expect((await s.installs()).map((x) => [x.slug, !!x.upstreamDeleted, !!x.delisted])).toEqual([[`src-${SH}-trailmap`, true, false], [`src-${SH}-quiz-me`, false, false]])
    routes[SH_CAT] = () => json(shIndex([TRAILMAP]))
    await s.catalog(SH, { refresh: true })
    expect((await s.installs()).find((x) => x.slug === `src-${SH}-quiz-me`)).toMatchObject({ delisted: true, removed: false })
  })

  it('after switching market servers, the previous server\'s catalog says nothing about installed items', async () => {
    routes[SH_CAT] = () => json(shIndex([shItem('trailmap', { collected: collected({ upstreamDeleted: true }) })]))
    let base = BASE
    const s = makeSh(async () => base)
    await s.recordInstall({ cardId: `src_${SH}_trailmap`, type: 'skill', slug: `src-${SH}-trailmap`, name: 'trailmap', version: '1', origin: 'github:lanternworks/skills' })
    await s.catalog(SH)
    expect((await s.installs())[0].upstreamDeleted).toBe(true)
    base = 'https://other.test' // its catalog 404s
    await s.catalog(SH, { refresh: true }).catch(() => {})
    expect((await s.installs())[0]).toMatchObject({ removed: false })
    expect((await s.installs())[0].upstreamDeleted).toBeUndefined()
    expect((await s.installs())[0].delisted).toBeUndefined()
  })

  it('no market server known: shows the last copy, whatever address it was read from', async () => {
    routes[SH_CAT] = () => json(shIndex([TRAILMAP]))
    await makeSh().catalog(SH)
    const offline = makeSh(async () => '')
    const cat = await offline.catalog(SH, { refresh: true })
    expect(cat.stale).toBe(true)
    expect(cat.items).toHaveLength(1)
  })

  it('reads the adaptation note for exactly the commit it installs', async () => {
    routes[SH_CAT] = () => json(shIndex([TRAILMAP]))
    const DETAIL = `${BASE}/api/market/collected/skills-sh/items/trailmap`
    routes[DETAIL] = () => json({ ...TRAILMAP, readme: '---\nname: trailmap\ndescription: d\n---\nbody', adapt: ADAPT() })
    const s = makeSh()
    expect(await s.adaptNote(`src_${SH}_trailmap`, C1)).toMatch(/use_skill quiz-me/)
    await expect(s.adaptNote(`src_${SH}_trailmap`, C2)).rejects.toThrow('resolve: collected-adapt-mismatch')
    const d = await s.detail(`src_${SH}_trailmap`)
    expect(d.readme).toMatch(/^---\nname: trailmap/)
    expect(d.adapt?.commit).toBe(C1)
    // An adaptation made for another commit isn't shown as this item's.
    routes[DETAIL] = () => json({ readme: 'x', adapt: ADAPT(C2) })
    expect((await s.detail(`src_${SH}_trailmap`)).adapt).toBeNull()
    delete routes[DETAIL]
    await expect(s.adaptNote(`src_${SH}_trailmap`, C1)).rejects.toThrow('resolve: collected-adapt-unavailable')
    // User sources have no adaptation.
    await expect(s.adaptNote('src_0a1b2c3d_poster', C1)).rejects.toThrow('resolve: collected-adapt-unavailable')
  })

  it('uses one live record for the README and pin even when the source index is missing or behind', async () => {
    const id = `src_${SH}_trailmap`
    const endpoint = `${BASE}/api/market/collected/skills-sh/items/trailmap`
    const current = { ...TRAILMAP, package: { ...TRAILMAP.package, commit: C2 }, readme: 'Pinned version two' }
    routes[endpoint] = () => json(current)
    routes[SH_CAT] = () => new Response('unavailable', { status: 503 })
    const sources = makeSh()
    expect(await sources.detail(id)).toMatchObject({ commit: C2, readme: current.readme })
    routes[SH_CAT] = () => json(shIndex([TRAILMAP]))
    expect(await sources.detail(id)).toMatchObject({ commit: C2, readme: current.readme })
    await expect(sources.download(id, { expectedCommit: C1 })).rejects.toThrow('source-item-changed')
  })

  it('downloads the pinned commit, and an automatic update stops when the package moved to another folder', async () => {
    routes[SH_CAT] = () => json(shIndex([QUIZ]))
    const PINNED = `https://github.com/lanternworks/skills/archive/${C1}.zip`
    routes[PINNED] = async () => new Response(new Uint8Array(await zipOf({ 'skills-x/skills/quiz-me/SKILL.md': '---\nname: quiz-me\ndescription: d\n---\n', 'skills-x/skills/other/SKILL.md': 'x' }, C1)))
    const s = makeSh(BASE, 'china')
    const cardId = `src_${SH}_quiz-me`
    routes[`${BASE}/api/market/collected/skills-sh/items/quiz-me`] = () => new Response('', { status: 503 })
    const got = await s.download(cardId, { expectedCommit: C1 })
    expect(hits.some(url => url.includes('mirror.example'))).toBe(false)
    expect(got).toMatchObject({ commit: C1, path: 'skills/quiz-me', collected: { scripts: 2 } })
    expect(Object.keys((await JSZip.loadAsync(got.buf)).files)).toEqual(['SKILL.md'])
    await s.recordInstall({ cardId, type: 'skill', slug: `src-${SH}-quiz-me`, name: 'quiz-me', version: '2026.11.19-1', origin: got.origin, commit: C1, path: got.path, ack: { scripts: 2, audit: true }, tree: 'f'.repeat(64) })
    expect(await s.installRecord(cardId)).toMatchObject({ ack: { scripts: 2, audit: true }, tree: 'f'.repeat(64), type: 'skill' })
    // An update keeps what the user confirmed unless a new confirmation replaces it.
    await s.recordInstall({ cardId, type: 'skill', slug: `src-${SH}-quiz-me`, name: 'quiz-me', version: '2026.11.20-148210', origin: got.origin, commit: C1, path: got.path })
    expect((await s.installRecord(cardId))?.ack).toEqual({ scripts: 2, audit: true })
    routes[SH_CAT] = () => json(shIndex([shItem('quiz-me', { version: '2026.11.21-100000', collected: QUIZ.collected }, { path: 'skills/renamed' })]))
    await s.catalog(SH, { refresh: true })
    await expect(s.download(cardId, { auto: true })).rejects.toThrow('resolve: source-package-moved')
    expect(s.updatesPaused(cardId)).toBe(false)
    await s.setDisabled(SH, true)
    expect(s.updatesPaused(cardId)).toBe(true)
    await expect(s.item(cardId)).rejects.toThrow('resolve: source-removed')
  })
})
