import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { IPC } from '../shared/amadeus/ipc'
import { createAccountHttp } from '../../unit/accountHttp'
import { accountScheduler } from '../../unit/accountScheduler'
import { readConfig, writeConfig } from '../../unit/config'
import { installPackage } from '../../unit/install'
import { createLocalWorkspace } from '../../unit/localWorkspace'
import { createManagement } from '../../unit/management'
import { memberData } from '../../unit/memberData'

const io = vi.hoisted(() => ({
  steps: [] as string[],
  directories: [] as string[],
  fail: '',
  code: 'EIO',
  duringSync: undefined as (() => Promise<void>) | undefined,
  step(name: string) {
    this.steps.push(name)
    if (name === this.fail) throw Object.assign(new Error('Failed ' + name), { code: this.code })
  },
}))
vi.mock('../../unit/host', () => ({ startBasicUnit() { throw new Error('Unexpected host start') } }))
vi.mock('../../unit/control', async (original) => ({
  ...await original<typeof import('../../unit/control')>(),
  async sendControl() { throw Object.assign(new Error('Offline'), { code: 'ECONNREFUSED' }) },
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async readFile(...args: Parameters<typeof fs.readFile>) {
      if (basename(String(args[0])) === 'unit.json') io.step('read')
      return fs.readFile(...args)
    },
    async rm(...args: Parameters<typeof fs.rm>) {
      await fs.rm(...args)
      if (basename(String(args[0])) === '.install.lock') io.step('unlock')
    },
    async writeFile(...args: Parameters<typeof fs.writeFile>) {
      await fs.writeFile(...args)
      const options = args[2]
      if (typeof options === 'object' && options?.flush === true) io.step('flush')
    },
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1] === 'r' && io.fail === 'openDirectory') io.step('openDirectory')
      const handle = await fs.open(...args)
      const name = basename(String(args[0]))
      const configTemp = name.startsWith('unit.json.') && name.endsWith('.tmp')
      if (name === '.install.lock') io.step('lock')
      if (configTemp) {
        const write = handle.writeFile.bind(handle), close = handle.close.bind(handle)
        handle.writeFile = async (...args) => { await write(...args); io.step('write') }
        handle.close = async () => { await close(); io.step('close') }
      }
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        const info = await handle.stat()
        if (info.isDirectory()) io.directories.push(String(args[0]))
        io.step(info.isDirectory() ? 'directory' : info.size ? 'file' : 'empty')
        if (configTemp && io.duringSync) {
          const run = io.duringSync
          io.duringSync = undefined
          await run()
        }
        await sync()
      }
      return handle
    },
    async rename(...args: Parameters<typeof fs.rename>) {
      io.step('rename')
      await fs.rename(...args)
    },
  }
})

const directories = (count: number) => process.platform === 'win32' ? [] : Array(count).fill('directory')
const config = { instanceId: 'unit', name: 'Test', version: '1.0.0', port: 0, basePath: '/', webDist: 'web', plugins: [] }
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'unit-durable-'))
  io.steps.length = 0
  io.directories.length = 0
  io.fail = ''
  io.code = 'EIO'
  io.duringSync = undefined
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('preserves config formatting and permissions and flushes only the file before rename', async () => {
  const file = join(dir, 'unit.json')
  await writeConfig(file, config)
  expect(io.steps).toEqual(['write', 'file', 'close', 'rename'])
  expect(await readFile(file, 'utf8')).toBe(JSON.stringify(config, null, 2) + '\n')
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
})

it.each(['file', 'rename'])('keeps the original config and cleans up on %s failure', async (failure) => {
  const file = join(dir, 'unit.json')
  await writeFile(file, '{}')
  io.fail = failure
  await expect(writeConfig(file, config)).rejects.toThrow('Failed ' + failure)
  expect(await readFile(file, 'utf8')).toBe('{}')
  expect(await readdir(dir)).toEqual(['unit.json'])
})

async function plugin(id: string) {
  const path = join(dir, id)
  await mkdir(path)
  await writeFile(join(path, 'manifest.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, main: 'main.js' }))
  await writeFile(join(path, 'main.js'), 'export default {}')
  return path
}

async function enabledPlugins() {
  const file = join(dir, 'unit.json')
  const ids = ['first', 'second']
  for (const id of ids) await plugin(id)
  await writeFile(file, JSON.stringify({ ...config, plugins: ids.map(path => ({ path, enabled: true })) }))
  return file
}

// Each import runs one command. A nested command must restore the paused command's arguments and output.
async function toggle(file: string, action: 'enable' | 'disable', id: string) {
  const { argv, exitCode } = process, { log, error } = console
  let stdout = '', stderr = ''
  try {
    process.argv = [...argv.slice(0, 2), action, file, id]
    process.exitCode = 0
    console.log = line => { stdout += line }
    console.error = line => { stderr += line }
    vi.resetModules()
    await import('../../unit/main')
    return { code: process.exitCode, stdout, stderr }
  } finally {
    process.argv = argv
    process.exitCode = exitCode
    console.log = log
    console.error = error
  }
}

it.each(['changed', 'unreadable'])('rejects an offline toggle if the config is %s after flushing', async failure => {
  const file = await enabledPlugins()
  let second: Awaited<ReturnType<typeof toggle>> | undefined, committed: Buffer | undefined
  io.duringSync = async () => {
    second = await toggle(file, 'disable', 'second')
    committed = await readFile(file)
    if (failure === 'unreadable') io.fail = 'read'
  }
  const first = await toggle(file, 'disable', 'first')
  io.fail = ''
  expect(second).toEqual({ code: 0, stdout: JSON.stringify({ id: 'second', enabled: false }, null, 2), stderr: '' })
  expect(first).toEqual({ code: 1, stdout: '', stderr: expect.stringMatching(failure === 'changed' ? /conflict/i : /Failed read/) })
  expect(io.steps.filter(step => step === 'rename')).toHaveLength(1)
  expect(await readFile(file)).toEqual(committed)
  expect((await readConfig(file)).plugins).toMatchObject([{ enabled: true }, { enabled: false }])
  expect((await readdir(dir)).sort()).toEqual(['first', 'second', 'unit.json'])
})

it('saves offline disable and enable commands against an unchanged config', async () => {
  const file = await enabledPlugins()
  for (const action of ['disable', 'enable'] as const) {
    const enabled = action === 'enable'
    expect(await toggle(file, action, 'first')).toEqual({ code: 0, stdout: JSON.stringify({ id: 'first', enabled }, null, 2), stderr: '' })
    expect((await readConfig(file)).plugins).toMatchObject([{ enabled }, { enabled: true }])
  }
})

it('publishes an offline install under the install lock without syncing its directory', async () => {
  const file = join(dir, 'unit.json')
  await writeFile(file, JSON.stringify(config))
  const installed = await installPackage(file, await plugin('example'))
  expect(io.steps).toEqual(['lock', 'read', 'write', 'file', 'close', 'read', 'rename', 'unlock'])
  const saved = { ...config, webDist: join(dir, 'web'), plugins: [{ path: installed.path, enabled: true }], dataDir: join(dir, 'data') }
  expect(await readFile(file, 'utf8')).toBe(JSON.stringify(saved, null, 2) + '\n')
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readFile(join(installed.path, 'main.js'), 'utf8')).toBe('export default {}')
  expect((await readdir(dir)).sort()).toEqual(['example', 'plugins', 'unit.json'])
})

it.each(['flush', 'conflict'])('rolls back the offline install and releases the lock when saving fails (%s)', async failure => {
  const file = join(dir, 'unit.json'), original = JSON.stringify(config)
  await writeFile(file, original)
  if (failure === 'flush') io.fail = 'file'
  else io.duringSync = () => writeFile(file, original + '\n')
  await expect(installPackage(file, await plugin('example'))).rejects.toThrow(failure === 'flush' ? /Failed file/ : /conflict/i)
  expect(io.steps).not.toContain('rename')
  expect(await readFile(file)).toEqual(Buffer.from(failure === 'flush' ? original : original + '\n'))
  expect(await readdir(join(dir, 'plugins', 'example'))).toEqual([])
  expect((await readdir(dir)).sort()).toEqual(['example', 'plugins', 'unit.json'])
})

it('flushes the interrupted job journal before management starts', async () => {
  const file = join(dir, 'management-jobs.json')
  await writeFile(file, '[{"state":"running"}]')
  io.fail = 'directory'
  const management = await createManagement({ enabled: true, dataDir: dir, version: '1.0.0',
    provider: () => undefined, status: () => ({ plugins: [] }) })
  await management.close()
  expect(io.steps).toEqual(['file', 'rename', ...directories(1)])
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject([{ state: 'interrupted' }])
})

it('keeps local preferences through a failed flush and accepts the next queued write', async () => {
  const workspace = await createLocalWorkspace(dir, join(dir, 'Work'), () => null)
  const file = join(dir, 'preferences.json')
  await writeFile(file, '{"notesDailyFolder":"Notes"}')
  const files = await readdir(dir)
  io.fail = 'file'
  await expect(workspace.writeConfig({ notesDailyFolder: 'Work' })).rejects.toThrow('Failed file')
  expect(await readdir(dir)).toEqual(files)
  io.fail = ''
  await workspace.writeConfig({ notesImportPreview: false })
  expect(io.steps).toEqual(['file', 'file', 'rename', ...directories(1)])
  expect(await readFile(file, 'utf8')).toBe('{"notesDailyFolder":"Notes","notesImportPreview":false}')
})

it('returns the new local preferences when directory sync fails after rename', async () => {
  const workspace = await createLocalWorkspace(dir, join(dir, 'Work'), () => null)
  await writeFile(join(dir, 'preferences.json'), '{"notesDailyFolder":"Notes"}')
  io.fail = 'directory'
  const saved = await workspace.writeConfig({ notesDailyFolder: 'Work' })
  expect(io.steps).toEqual(['file', 'rename', ...directories(1)])
  expect(saved).toMatchObject({ notesDailyFolder: 'Work' })
  expect(await workspace.readConfig()).toEqual(saved)
})

async function visitorRequest(handle: ReturnType<typeof createAccountHttp>, path: string, input?: object) {
  const req = new IncomingMessage(new Socket())
  req.method = input ? 'PUT' : 'GET'
  req.headers.authorization = 'Bearer test'
  if (input) req.push(Buffer.from(JSON.stringify(input)))
  req.push(null)
  const res = new ServerResponse(req)
  const end = vi.spyOn(res, 'end')
  await handle(path, req, res)
  return { status: res.statusCode, body: JSON.parse(String(end.mock.calls[0][0])) }
}

it('checks visitor access after flushing and discards the temp file on revocation', async () => {
  let revoke = false
  const account = { resolve: async () => revoke && io.steps.includes('file') ? null : { userId: 'user', username: 'user', role: 'USER' } }
  const handle = createAccountHttp({ dataDir: dir, provider: () => ({ id: 'host', account }), pluginActive: () => true })
  const put = (folder: string) => visitorRequest(handle, '/unit/config', { notesDailyFolder: folder })
  expect((await put('Notes')).status).toBe(200)
  expect(io.steps).toEqual(['file', 'rename', ...directories(3)])
  io.steps.length = 0
  revoke = true
  expect((await put('Work')).status).toBe(401)
  expect(io.steps).toEqual(['file'])
  const accounts = join(dir, 'accounts')
  const home = join(accounts, (await readdir(accounts))[0])
  expect(await readdir(home)).toEqual(['preferences.json'])
  expect(await readFile(join(home, 'preferences.json'), 'utf8')).toBe('{"notesDailyFolder":"Notes"}')
})

it.each([
  { path: '/unit/config', input: { notesDailyFolder: 'Notes' }, saved: { config: { notesDailyFolder: 'Notes' } } },
  { path: '/unit/plugin-data/example', input: { data: 'Notes' }, saved: { ok: true } },
])('acknowledges visitor writes to $path even if directory sync fails', async ({ path, input, saved }) => {
  const account = { resolve: async () => ({ userId: 'user', username: 'user', role: 'USER' }) }
  const handle = createAccountHttp({ dataDir: dir, provider: () => ({ id: 'host', account }), pluginActive: () => true })
  io.fail = 'directory'
  expect(await visitorRequest(handle, path, input)).toEqual({ status: 200, body: saved })
  expect(io.steps).toEqual(['file', 'rename', ...directories(1)])
  expect(await visitorRequest(handle, path)).toEqual({ status: 200, body: path === '/unit/config' ? saved : input })
})

it('rejects a visitor save if the plugin stops during the final identity check', async () => {
  let active = true, disable = false
  const account = { resolve: async () => {
    if (disable && io.steps.includes('file')) active = false
    return { userId: 'user', username: 'user', role: 'USER' }
  } }
  const handle = createAccountHttp({ dataDir: dir, provider: () => ({ id: 'host', account }), pluginActive: () => active })
  const path = '/unit/plugin-data/example'
  expect((await visitorRequest(handle, path, { data: 'Notes' })).status).toBe(200)
  const accounts = join(dir, 'accounts')
  const home = join(accounts, (await readdir(accounts))[0])
  const files = await readdir(home)
  io.steps.length = 0
  disable = true
  expect(await visitorRequest(handle, path, { data: 'Work' })).toEqual({ status: 404, body: { error: 'Plugin is not active' } })
  expect(io.steps).toEqual(['file'])
  expect(await readdir(home)).toEqual(files)
  active = true
  disable = false
  expect(await visitorRequest(handle, path)).toEqual({ status: 200, body: { data: 'Notes' } })
})

it('flushes the schedule registration and its directories before dispatching', async () => {
  const stop = new AbortController()
  const clock = accountScheduler(dir, 'unit', stop.signal, async () => true, () => true, async () => new Response())
  const save = () => clock.save('user', 'a'.repeat(64), async () => { io.step('dispatch'); return new Response() })
  try {
    io.fail = 'file'
    await expect(save()).rejects.toThrow('Failed file')
    expect(await readdir(join(dir, 'member-schedules'))).toEqual([])
    io.fail = ''
    await save()
    expect(io.steps).toEqual(['file', 'file', 'rename', ...directories(2), 'dispatch'])
    if (process.platform !== 'win32') {
      io.steps.length = 0
      io.fail = 'directory'
      await expect(save()).rejects.toMatchObject({ code: 'EIO' })
      expect(io.steps).toEqual(['file', 'rename', 'directory'])
      io.steps.length = 0
      io.fail = 'openDirectory'
      io.code = 'EACCES'
      await expect(save()).rejects.toMatchObject({ code: 'EACCES' })
      expect(io.steps).toEqual(['file', 'rename', 'openDirectory'])
    }
  } finally { stop.abort() }
})

it.each(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])('allows %s only for unsupported schedule directory sync', async code => {
  const stop = new AbortController()
  const clock = accountScheduler(dir, 'unit', stop.signal, async () => true, () => true, async () => new Response())
  const save = () => clock.save('user', 'a'.repeat(64), async () => { io.step('dispatch'); return new Response() })
  try {
    io.code = code
    io.fail = 'file'
    await expect(save()).rejects.toMatchObject({ code })
    io.fail = code === 'ENOSYS' ? 'openDirectory' : 'directory'
    await save()
    const sync = process.platform === 'win32' ? [] : [io.fail]
    expect(io.steps).toEqual(['file', 'file', 'rename', ...sync, 'dispatch'])
  } finally { stop.abort() }
})

it('syncs the member directory chain after the authorized rename and before returning a revision', async () => {
  const data = memberData(dir, 'unit', async () => ({ spaces: [{ id: 'notes', plugin: 'example' }] }), () => undefined)
  const signal = new AbortController().signal
  const read = { ticket: 'read', user: 'user', channel: 'preferences.get', args: [] }
  const { revision } = (await data(read, signal)).body as { revision: string }
  const result = await data({ ...read, channel: 'preferences.patch', args: [{ notesDailyFolder: 'Notes' }], revision, commit: 'commit' }, signal)
  expect(result).toMatchObject({ status: 200, body: { result: { notesDailyFolder: 'Notes' }, revision: expect.stringMatching(/^[a-f0-9]{64}$/) } })
  const accounts = join(dir, 'accounts'), members = join(accounts, 'members')
  const home = join(members, (await readdir(members))[0])
  expect(io.steps).toEqual(['flush', 'rename', ...directories(4)])
  expect(io.directories).toEqual(process.platform === 'win32' ? [] : [home, members, accounts, dir])
  expect((await data(read, signal)).body).toMatchObject(result.body)
})

it.each(['preferences', 'plugin'])('keeps the committed member %s revision on directory sync failure', async kind => {
  const data = memberData(dir, 'unit', async () => ({ spaces: [{ id: 'notes', plugin: 'example' }] }), () => undefined)
  const signal = new AbortController().signal
  const plugin = kind === 'plugin'
  const read = { ticket: 'read', user: 'user', channel: plugin ? IPC.pluginDataRead : 'preferences.get', args: plugin ? ['example'] : [] }
  const save = (revision: string, folder: string) => data({ ...read, revision, commit: 'commit',
    channel: plugin ? IPC.pluginDataWrite : 'preferences.patch',
    args: plugin ? ['example', JSON.stringify({ folder })] : [{ notesDailyFolder: folder }] }, signal)
  const { revision } = (await data(read, signal)).body as { revision: string }
  io.fail = 'directory'
  const saved = await save(revision, 'Notes')
  expect(io.steps).toEqual(['flush', 'rename', ...directories(1)])
  expect(saved).toMatchObject({ status: 200, body: { revision: expect.stringMatching(/^[a-f0-9]{64}$/) } })
  const next = (saved.body as { revision: string }).revision
  expect(next).not.toBe(revision)
  io.fail = ''
  expect((await save(revision, 'Work')).status).toBe(409)
  expect((await data(read, signal)).body).toMatchObject(saved.body)
  expect((await save(next, 'Work')).status).toBe(200)
})
