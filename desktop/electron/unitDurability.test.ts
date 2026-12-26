import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccountHttp } from '../../unit/accountHttp'
import { accountScheduler } from '../../unit/accountScheduler'
import { writeConfig } from '../../unit/config'
import { createLocalWorkspace } from '../../unit/localWorkspace'
import { createManagement } from '../../unit/management'
import { memberData } from '../../unit/memberData'

const io = vi.hoisted(() => ({
  steps: [] as string[],
  fail: '',
  step(name: string) {
    this.steps.push(name)
    if (name === this.fail) throw new Error('Failed ' + name)
  },
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        const info = await handle.stat()
        io.step(info.isDirectory() ? 'directory' : info.size ? 'file' : 'empty')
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
  io.fail = ''
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('keeps a published config committed even if syncing the directory fails', async () => {
  const file = join(dir, 'unit.json')
  io.fail = 'directory'
  await writeConfig(file, config)
  expect(io.steps).toEqual(['file', 'rename', ...directories(1)])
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

it('checks visitor access after flushing and discards the temp file on revocation', async () => {
  let revoke = false
  const account = { resolve: async () => revoke && io.steps.includes('file') ? null : { userId: 'user', username: 'user', role: 'USER' } }
  const handle = createAccountHttp({ dataDir: dir, provider: () => ({ id: 'host', account }), pluginActive: () => true })
  const put = async (folder: string) => {
    const req = new IncomingMessage(new Socket())
    req.method = 'PUT'
    req.headers.authorization = 'Bearer test'
    req.push(Buffer.from(JSON.stringify({ notesDailyFolder: folder })))
    req.push(null)
    const res = new ServerResponse(req)
    await handle('/unit/config', req, res)
    return res.statusCode
  }
  expect(await put('Notes')).toBe(200)
  expect(io.steps).toEqual(['file', 'rename', ...directories(3)])
  io.steps.length = 0
  revoke = true
  expect(await put('Work')).toBe(401)
  expect(io.steps).toEqual(['file'])
  const accounts = join(dir, 'accounts')
  const home = join(accounts, (await readdir(accounts))[0])
  expect(await readdir(home)).toEqual(['preferences.json'])
  expect(await readFile(join(home, 'preferences.json'), 'utf8')).toBe('{"notesDailyFolder":"Notes"}')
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
      await expect(save()).rejects.toThrow('Failed directory')
      expect(io.steps).toEqual(['file', 'rename', 'directory'])
    }
  } finally { stop.abort() }
})

it('syncs the member directory chain after the authorized rename and before returning a revision', async () => {
  const data = memberData(dir, 'unit', async () => ({ spaces: [{ id: 'notes', plugin: 'example' }] }), () => undefined)
  const signal = new AbortController().signal
  const read = { ticket: 'read', user: 'user', channel: 'preferences.get', args: [] }
  const { revision } = (await data(read, signal)).body as { revision: string }
  const result = await data({ ...read, channel: 'preferences.patch', args: [{ notesDailyFolder: 'Notes' }], revision, commit: 'commit' }, signal)
  expect(result.status).toBe(200)
  expect(io.steps).toEqual(['rename', ...directories(4)])
})
