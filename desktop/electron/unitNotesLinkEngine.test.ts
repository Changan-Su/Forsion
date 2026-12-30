/** The first note sync of a Unit that already holds notes, with the real signed account bundle against a stand-in cloud.
 *  Needs the package on disk (CI has none, so it is skipped there):
 *  FORSION_EXTEND_PACKAGE=~/.forsion-dev/plugins/forsion-extend npx vitest run electron/unitNotesLinkEngine.test.ts */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { build } from 'esbuild'
import { forsionAccountId } from '../shared/forsionAccount'

const PACKAGE = process.env.FORSION_EXTEND_PACKAGE
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const TOKEN = `h.${Buffer.from(JSON.stringify({ userId: 'u1', exp: 4102444800 })).toString('base64url')}.s`

/** The parts of the note API the engine uses: compare-and-set writes, a tree, a change list and its event stream. */
class Cloud {
  files = new Map<string, { bytes: Buffer; seq: number }>(); changes: any[] = []; hits: string[] = []; deletes: string[] = []; readDelay = 0
  private streams = new Set<http.ServerResponse>(); private server = http.createServer((q, s) => void this.handle(q, s).catch(() => { s.writeHead(500); s.end('{}') }))
  url = ''
  async start() { await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}` }
  async stop() { this.server.closeAllConnections(); await new Promise((r) => this.server.close(r)) }
  kind = (p: string) => p.endsWith('.md') ? 'page' : p.endsWith('.db') ? 'db' : 'binary'
  put(path: string, bytes: Buffer, client: string | null = null) {
    const seq = (this.files.get(path)?.seq ?? 0) + 1
    this.files.set(path, { bytes, seq })
    const change = { seq: this.changes.length + 1, type: this.kind(path), op: 'write', path, newPath: null, fileSeq: seq, origin: { client, actor: 'u1' } }
    this.changes.push(change)
    for (const s of this.streams) s.write(`id: ${change.seq}\nevent: change\ndata: ${JSON.stringify(change)}\n\n`)
    return seq
  }
  noteHits = () => this.hits.filter((h) => h.includes('/api/amadeus'))
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url!, 'http://x'), path = url.pathname, client = String(req.headers['x-amadeus-client'] ?? '')
    this.hits.push(`${req.method} ${path}`)
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer)
    let raw = Buffer.concat(chunks)
    if (req.headers['content-encoding'] === 'gzip') raw = gunzipSync(raw)
    if (path === '/api/amadeus/vaults') return send(200, { vaults: [{ id: 'v1', name: 'My Vault', lastChangeSeq: this.changes.length }] })
    const op = `${req.method} ${path.replace('/api/amadeus/vaults/v1/', '')}`, name = url.searchParams.get('path') ?? url.searchParams.get('ref') ?? ''
    if (op === 'GET tree') return send(200, { folders: [], seq: this.changes.length, maxFileBytes: 1e8, entries: [...this.files].map(([p, f]) => ({ path: p, kind: this.kind(p), seq: f.seq, hash: sha(f.bytes), size: f.bytes.length })) })
    if (op === 'GET changes') return send(200, { changes: this.changes.slice(Number(url.searchParams.get('since') ?? 0)), seq: this.changes.length })
    if (op === 'GET file/versions') return send(200, { versions: [] })
    if (op === 'GET events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`event: hello\ndata: {"seq":${this.changes.length}}\n\n`); this.streams.add(res); req.on('close', () => this.streams.delete(res)); return }
    if (op === 'GET file' || op === 'GET asset') {
      if (this.readDelay) await new Promise((r) => setTimeout(r, this.readDelay))
      const f = this.files.get(name)
      if (!f) return send(404, { detail: 'file not found' })
      if (op === 'GET asset') { res.writeHead(200, { 'content-length': f.bytes.length }); res.end(f.bytes); return }
      return send(200, { path: name, content: f.bytes.toString('utf8'), seq: f.seq, hash: sha(f.bytes) })
    }
    const write = (p: string, bytes: Buffer, base: number, force: boolean) => {
      const f = this.files.get(p)
      if (!force && (f?.seq ?? 0) !== base) return send(409, { code: base === 0 ? 'EXISTS' : 'CONFLICT', seq: f?.seq ?? 0, hash: f ? sha(f.bytes) : null, ...(this.kind(p) === 'binary' ? {} : { content: f?.bytes.toString('utf8') ?? '' }) })
      send(200, { path: p, size: bytes.length, seq: this.put(p, bytes, client), hash: sha(bytes) })
    }
    if (op === 'PUT file') { const b = JSON.parse(raw.toString('utf8')); return write(b.path, Buffer.from(b.content), Number(b.baseSeq ?? 0), b.force === true) }
    if (op === 'POST binary') {
      const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': req.headers['content-type']! } }).formData()
      return write(String(form.get('path')), Buffer.from(await (form.get('file') as File).arrayBuffer()), Number(form.get('baseSeq') ?? this.files.get(String(form.get('path')))?.seq ?? 0), false)
    }
    if (req.method === 'DELETE') this.deletes.push(name || path)
    send(404, { detail: 'not here' })
  }
}

let bundleDir: string, script: string, dir: string, vault: string, data: string, cloud: Cloud
const children = new Set<ChildProcess>()
let lastLogs: string[] = [], lastCall: ((what: string) => Promise<any>) | undefined
beforeAll(async () => {
  if (!PACKAGE) return
  bundleDir = await mkdtemp(join(tmpdir(), 'notes-link-child-')); script = join(bundleDir, 'child.mjs')
  await build({ entryPoints: [join(__dirname, 'unitNotesLinkEngine.fixture.ts')], outfile: script, bundle: true, platform: 'node', format: 'esm', target: 'node20', tsconfig: join(__dirname, '../tsconfig.json'), logLevel: 'error',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url)" } })
})
afterAll(async () => { if (bundleDir) await rm(bundleDir, { recursive: true, force: true }) })
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'notes-link-'))); vault = join(dir, 'vault'); data = join(dir, 'data'); cloud = new Cloud()
  await mkdir(vault); await mkdir(join(data, 'cloud'), { recursive: true }); await cloud.start()
  await writeFile(join(data, 'cloud', 'auth.json'), JSON.stringify({ cloudUrl: cloud.url, token: TOKEN }))
})
afterEach(async () => {
  for (const c of children) { c.kill('SIGKILL') }
  children.clear()
  await cloud.stop(); await rm(dir, { recursive: true, force: true })
})

async function unit(ask = true) {
  const child = fork(script, [PACKAGE!, data, vault, ask ? 'ask' : 'plain'], { env: { ...process.env, HOME: dir, FORSION_CLOUD_URL: cloud.url }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  children.add(child)
  const waiting = new Map<number, (m: any) => void>(), logs: string[] = []; let n = 0
  child.stderr!.on('data', (d) => logs.push(String(d)))
  await new Promise<void>((ok, fail) => {
    child.on('message', (m: any) => { if (m.ready) ok(); else if (m.log) logs.push(m.log); else waiting.get(m.id)?.(m) })
    child.once('exit', (code) => fail(new Error(`child exit ${code}: ${logs.join('\n')}`)))
  })
  const call = (what: string) => new Promise<any>((ok, fail) => { const id = ++n; waiting.set(id, (m) => m.error ? fail(new Error(m.error)) : ok(m.value)); child.send({ id, call: what }) })
  lastLogs = logs; lastCall = call
  const gone = () => new Promise<void>((r) => child.once('exit', () => { children.delete(child); r() }))
  return { call, logs, kill: async () => { const g = gone(); child.kill('SIGKILL'); await g }, close: async () => { await call('close'); const g = gone(); child.kill('SIGKILL'); await g } }
}
async function onDisk(): Promise<Record<string, Buffer>> {
  const out: Record<string, Buffer> = {}
  for (const e of await readdir(vault, { withFileTypes: true, recursive: true })) {
    const path = join(e.parentPath, e.name)
    if (!e.isFile() || path.includes('.sync-trash')) continue
    // A half-written download is renamed into place: it may be gone by the time it is read.
    const bytes = await readFile(path).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
    if (bytes) out[relative(vault, path).split(sep).join('/')] = bytes
  }
  return out
}
const inCloud = () => Object.fromEntries([...cloud.files].map(([p, f]) => [p, f.bytes]))
const hashes = (files: Record<string, Buffer>) => Object.fromEntries(Object.entries(files).map(([p, b]) => [p, sha(b)]).sort())
async function until(what: string, probe: () => Promise<unknown> | unknown, ms = Number(process.env.NOTES_LINK_WAIT ?? 40_000)) {
  const end = Date.now() + ms
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(`timed out: ${what}\n${[...new Set(cloud.hits)].join('\n')}\n${lastLogs.join('\n')}\n${JSON.stringify(await lastCall?.('account').catch(String))}`); await new Promise((r) => setTimeout(r, 100)) }
}

const LOCAL_ONLY = Buffer.from('# Written here before connecting\r\nno newline at the end'), SAME = Buffer.from('# Same on both sides\n')
const HERE = Buffer.from('# Plan\nwritten on this Unit\n'), THERE = Buffer.from('# Plan\nwritten on the laptop\n')
const PIC_HERE = Buffer.from([0, 255, 1, 2, 3]), PIC_THERE = Buffer.from([0, 255, 9, 9])
async function fill() {
  for (let i = 0; i < 40; i++) cloud.put(`Cloud/note ${i}.md`, Buffer.from(`# Note ${i}\nfrom the cloud\n`))
  cloud.put('Same.md', SAME); cloud.put('Plan.md', THERE); cloud.put('pic.png', PIC_THERE)
  for (const [p, b] of Object.entries({ 'Local/only.md': LOCAL_ONLY, 'Same.md': SAME, 'Plan.md': HERE, 'pic.png': PIC_HERE })) {
    await mkdir(dirname(join(vault, p)), { recursive: true }); await writeFile(join(vault, p), b)
  }
}
/** Everything that existed on either side still exists, byte for byte, on both. */
async function expectMerged() {
  const here = await onDisk()
  expect(hashes(here)).toEqual(hashes(inCloud()))
  expect(Object.keys(here).filter((p) => p.startsWith('Cloud/'))).toHaveLength(40)
  expect(here['Local/only.md']).toEqual(LOCAL_ONLY)
  expect(here['Same.md']).toEqual(SAME)
  expect(cloud.files.get('Same.md')!.seq).toBe(1)
  const have = Object.values(here).map(sha)
  for (const b of [HERE, THERE, PIC_HERE, PIC_THERE]) expect(have.filter((h) => h === sha(b))).toHaveLength(1)
  expect(Object.keys(here)).toHaveLength(40 + 2 + 2 + 2)
  expect(cloud.deletes).toEqual([])
}
const finished = (u: { call(w: string): Promise<any> }) => until('first sync', async () => { const s = await u.call('status'); return s.state === 'connected' && !s.merging })

describe.skipIf(!PACKAGE)('first sync with the real engine', () => {
  it('asks the cloud for nothing until connected, then merges without losing a byte', async () => {
    await fill()
    const u = await unit()
    await u.call('account'); await new Promise((r) => setTimeout(r, 1500))
    expect(cloud.noteHits()).toEqual([])
    const bytes = [...cloud.files.values()].reduce((n, f) => n + f.bytes.length, 0)
    expect(await u.call('status')).toEqual({ state: 'disconnected', localFiles: 4, cloud: { files: 43, bytes } })
    expect((await u.call('connect')).ok).toBe(true)
    await finished(u)
    await expectMerged()
    // Both directions stay live, and a deletion is still a deletion.
    await writeFile(join(vault, 'later.md'), 'later'); cloud.put('from-laptop.md', Buffer.from('hi'))
    await until('two-way sync', async () => cloud.files.has('later.md') && existsSync(join(vault, 'from-laptop.md')))
  }, 90_000)

  it('ends the same after being killed halfway', async () => {
    await fill()
    cloud.readDelay = 150
    const first = await unit()
    await first.call('connect')
    await until('part of the files', async () => { const n = Object.keys(await onDisk()).filter((p) => p.startsWith('Cloud/')).length; if (n >= 40) throw new Error('too fast to interrupt'); return n >= 5 })
    await first.kill()
    cloud.readDelay = 0
    const again = await unit()
    expect(await again.call('status')).toMatchObject({ state: 'connected', merging: true })
    await finished(again)
    await expectMerged()
  }, 90_000)

  it('control: without the first-sync mark the differing files stay undecided', async () => {
    await fill()
    await writeFile(join(data, 'cloud', 'vault-account.json'), JSON.stringify({ account: forsionAccountId(cloud.url, TOKEN), root: vault }))
    await unit()
    await until('the other files', async () => Object.keys(await onDisk()).length >= 43 && cloud.files.has('Local/only.md'))
    await new Promise((r) => setTimeout(r, 4000))
    expect((await onDisk())['Plan.md']).toEqual(HERE)
    expect(cloud.files.get('Plan.md')!.bytes).toEqual(THERE)
    expect([...cloud.files.values()].some((f) => sha(f.bytes) === sha(HERE))).toBe(false)
  }, 90_000)

  it('still syncs after storage dropped the sign-in files and they came back', async () => {
    await fill()
    const u = await unit()
    await u.call('connect'); await finished(u); await u.close()
    await rename(join(data, 'cloud', 'auth.json'), join(dir, 'auth.json'))
    const signedOut = await unit()
    expect(await signedOut.call('status')).toBeNull()
    await signedOut.close()
    await rename(join(dir, 'auth.json'), join(data, 'cloud', 'auth.json'))
    cloud.put('while-away.md', Buffer.from('hi'))
    const back = await unit()
    await until('a note written meanwhile', () => existsSync(join(vault, 'while-away.md')))
    expect(await back.call('status')).toEqual({ state: 'connected' })
    expect(cloud.deletes).toEqual([])
  }, 90_000)

  // Storage that packs and unpacks the folder gives it a new identity. The engine takes that for a replaced folder and
  // stops for good. That is the safe side, but such a Unit has to be looked after before its notes sync again.
  it('stops, and deletes nothing in the cloud, once the vault folder is a copy', async () => {
    await fill()
    const u = await unit()
    await u.call('connect'); await finished(u); await u.close()
    await cp(vault, join(dir, 'copy'), { recursive: true, preserveTimestamps: true }); await rm(vault, { recursive: true }); await rename(join(dir, 'copy'), vault)
    const before = hashes(inCloud()), back = await unit()
    await until('the engine to notice', async () => (await back.call('account')).sync?.error?.startsWith('vault-changed'))
    expect(hashes(inCloud())).toEqual(before)
    expect(cloud.deletes).toEqual([])
  }, 90_000)
})
