import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotice } from './unitCompanion'
import { createOwnerCompanion, createUnitSideCompanion } from './unitCompanion'
import { unitLinkAddress, unitLinkFile } from './unitLink'
import type { OrgUnitEntry } from './orgBackground'
import type { UnitSwitch } from './unitSwitch'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
let dir: string, registryFile: string
const checkOrgs = vi.fn(async () => {})
const cleanup: Array<() => void> = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'unit-companion-')); registryFile = join(dir, 'local-units.json') })
afterEach(() => { for (const f of cleanup.splice(0)) f(); rmSync(dir, { recursive: true, force: true }) })

/** 一份 Forsion 的窗口那一面。 */
function face(visible: boolean) {
  const w = { visible, handed: false, away: false, takingOver: false }
  const posted: AppNotice[] = []
  const d = {
    registryFile, post: vi.fn((n: AppNotice) => { posted.push(n); return { close: vi.fn() } }), mainVisible: () => w.visible,
    showMain: vi.fn(() => { w.visible = true }), handOver: vi.fn(), log: () => {},
    unitSwitch: { handed: () => w.handed, away: () => w.away, takingOver: () => w.takingOver } as unknown as UnitSwitch,
  }
  return { w, d, posted }
}
async function pair(o: { owner: boolean; units: Record<string, boolean>; roster?: () => OrgUnitEntry[] }) {
  const me = face(o.owner)
  const owner = createOwnerCompanion({
    ...me.d, address: unitLinkAddress(registryFile, tmpdir()), nameOf: (id) => (id === A ? 'Alpha' : 'Beta'),
    checkOrgs,
    background: { units: o.roster ?? (() => []), account: () => 'acc', memberOf: () => null, stopped: () => false, spawn: () => true, onChange: () => {} },
  })
  owner.start()
  cleanup.push(() => owner.quitting())
  const units: Record<string, ReturnType<typeof face> & { c: ReturnType<typeof createUnitSideCompanion>; quit: ReturnType<typeof vi.fn>; hideMain: ReturnType<typeof vi.fn>; dock: ReturnType<typeof vi.fn>; applyLook: ReturnType<typeof vi.fn>; recheckOrg: ReturnType<typeof vi.fn> }> = {}
  await new Promise((r) => setTimeout(r, 30))
  const attach = (id: string, visible: boolean) => {
    const f = face(visible)
    const quit = vi.fn(), hideMain = vi.fn(() => { f.w.visible = false }), dock = vi.fn(), applyLook = vi.fn(), recheckOrg = vi.fn()
    const c = createUnitSideCompanion({ ...f.d, unitId: id, background: !visible, hideMain, dock, quit, applyLook, recheckOrg, idle: async () => id === A })
    c.start()
    c.setBusinessReady(true)
    cleanup.push(() => c.quitting())
    units[id] = { ...f, c, quit, hideMain, dock, applyLook, recheckOrg }
  }
  for (const [id, visible] of Object.entries(o.units)) attach(id, visible)
  await vi.waitFor(() => expect(owner.businessReady().size).toBe(Object.keys(units).length))
  return { me, owner, units, attach }
}

it('a locked organization is told to lock itself, in front or hidden; the others keep running', async () => {
  const org = { id: 'o', accountId: 'acc' }
  let locked = false
  const { owner, units } = await pair({ owner: false, units: { [A]: true, [B]: false }, roster: () => [{ id: A, org, ...(locked ? { locked: 'removed' as const } : {}) }, { id: B, org }] })
  owner.sync()
  locked = true
  owner.sync()
  await vi.waitFor(() => expect(units[A].recheckOrg).toHaveBeenCalledTimes(1))
  expect(units[A].quit).not.toHaveBeenCalled()
  expect(units[B].recheckOrg).not.toHaveBeenCalled()
  expect(units[B].quit).not.toHaveBeenCalled()
})

describe('notifications', () => {
  it('Personal posts the organization\'s notice under its name; clicking hands the window over and runs the click there', async () => {
    const { me, units } = await pair({ owner: true, units: { [A]: false } })
    const onClick = vi.fn()
    units[A].c.notify({ title: 'Li', body: 'hi', onClick })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    expect(me.posted[0]).toMatchObject({ title: 'Alpha · Li', body: 'hi' })
    expect(units[A].posted).toHaveLength(0)
    me.posted[0].onClick!()
    expect(me.d.handOver).toHaveBeenCalledWith(A)
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(1))
    expect(units[A].d.showMain).not.toHaveBeenCalled()
  })
  it('the organization is already in front: it just comes up', async () => {
    const { me, units } = await pair({ owner: false, units: { [A]: true } })
    units[A].c.notify({ title: 't', body: '' })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    me.posted[0].onClick!()
    await vi.waitFor(() => expect(units[A].d.showMain).toHaveBeenCalled())
    expect(me.d.handOver).not.toHaveBeenCalled()
  })
  it('a notification left in the action center cannot open a different message after the Unit restarts', async () => {
    const { me, owner, units, attach } = await pair({ owner: true, units: { [A]: false } })
    units[A].c.notify({ title: 'first', body: '' })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    units[A].c.quitting()
    await vi.waitFor(() => expect(owner.businessReady().has(A)).toBe(false))
    attach(A, false)
    await vi.waitFor(() => expect(owner.businessReady().has(A)).toBe(true))
    const onClick = vi.fn()
    units[A].c.notify({ title: 'second', body: '', onClick })
    await vi.waitFor(() => expect(me.posted).toHaveLength(2))
    me.posted[0].onClick!()
    owner.setLook({ tangu_locale: 'zh' })
    await vi.waitFor(() => expect(units[A].applyLook).toHaveBeenCalled())
    expect(onClick).not.toHaveBeenCalled()
    expect(me.d.handOver).not.toHaveBeenCalled()
    units[A].c.setUnread(1)
    await vi.waitFor(() => expect(owner.unread(A)).toBe(1))
    me.posted[1].onClick!()
    expect(me.d.handOver).toHaveBeenCalledExactlyOnceWith(A)
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(1))
  })
  it('another organization is in front: that one hands over', async () => {
    const { me, units } = await pair({ owner: false, units: { [A]: false, [B]: true } })
    units[A].c.notify({ title: 't', body: '' })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    me.posted[0].onClick!()
    await vi.waitFor(() => expect(units[B].d.handOver).toHaveBeenCalledWith(A))
  })
  it('everything is in the tray: the organization comes up by itself', async () => {
    const { me, units } = await pair({ owner: false, units: { [A]: false } })
    units[A].c.notify({ title: 't', body: '' })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    me.posted[0].onClick!()
    await vi.waitFor(() => expect(units[A].d.showMain).toHaveBeenCalled())
  })
  it('Personal\'s own notice while the organization is in front takes the window back', async () => {
    const { me, owner, units } = await pair({ owner: false, units: { [A]: true } })
    owner.notify({ title: 'mine', body: '' })
    me.posted[0].onClick!()
    await vi.waitFor(() => expect(units[A].d.handOver).toHaveBeenCalledWith('default'))
    expect(me.d.showMain).not.toHaveBeenCalled()
  })
  it('a notice, sticky or not, can be withdrawn', async () => {
    const { me, units } = await pair({ owner: true, units: { [A]: false } })
    const h = units[A].c.notify({ title: 't', body: '' })
    await vi.waitFor(() => expect(me.posted).toHaveLength(1))
    h!.close()
    await vi.waitFor(() => expect(me.d.post.mock.results[0].value.close).toHaveBeenCalled())
  })
})

it('joining from inside an organization asks Personal to look', async () => {
  const { units } = await pair({ owner: true, units: { [A]: true } })
  checkOrgs.mockClear()
  await units[A].c.orgsChanged(60_000)
  await units[A].c.orgsChanged()
  await vi.waitFor(() => expect(checkOrgs).toHaveBeenCalledTimes(1))
})

describe('closing and quitting', () => {
  it('closing hides it, or goes back to Personal if that is where the window came from', async () => {
    const { units } = await pair({ owner: true, units: { [A]: true } })
    expect(units[A].c.closing()).toBe(true)
    expect(units[A].hideMain).toHaveBeenCalledTimes(1)
    units[A].w.handed = true
    expect(units[A].c.closing()).toBe(true)
    expect(units[A].d.handOver).toHaveBeenCalledWith('default')
    expect(units[A].hideMain).toHaveBeenCalledTimes(1)
  })
  it('Personal quits: every Unit quits, visible or not', async () => {
    const { owner, units } = await pair({ owner: true, units: { [A]: false, [B]: true } })
    owner.quitting()
    await vi.waitFor(() => { expect(units[A].quit).toHaveBeenCalledTimes(1); expect(units[B].quit).toHaveBeenCalledTimes(1) })
    expect(units[B].c.closing()).toBe(false)
  })
  /** Personal as a bare socket: it can vanish without asking anyone to quit. */
  const personal = async () => {
    const address = unitLinkAddress(registryFile, tmpdir())
    const socks: Socket[] = []
    const server = createServer((s) => { socks.push(s); s.on('error', () => {}); s.once('data', () => s.write('{"t":"ok"}\n')) })
    await new Promise<void>((r) => server.listen(address, r))
    writeFileSync(unitLinkFile(registryFile), JSON.stringify({ schema: 1, address, token: 'x' }))
    const crash = () => { server.close(); for (const s of socks) s.destroy() }
    cleanup.push(crash)
    return { crash, say: (m: object) => { for (const s of socks) s.write(`${JSON.stringify(m)}\n`) } }
  }
  const hidden = (takingOver: boolean, idle = true) => {
    const f = face(false), quit = vi.fn(), dock = vi.fn()
    f.w.takingOver = takingOver
    const c = createUnitSideCompanion({ ...f.d, unitId: A, background: true, hideMain: vi.fn(), dock, quit, applyLook: vi.fn(), recheckOrg: vi.fn(), idle: async () => idle })
    c.start(); cleanup.push(() => c.quitting())
    return { ...f, c, quit, dock }
  }
  it('Personal crashes: a hidden Unit quits, one that is taking over stays and keeps its Dock icon', async () => {
    const p = await personal()
    const idle = hidden(false), taking = hidden(true)
    await vi.waitFor(() => { expect(idle.c.staysInBackground()).toBe(true); expect(taking.c.staysInBackground()).toBe(true) })
    taking.dock.mockClear()
    p.crash()
    await vi.waitFor(() => expect(idle.quit).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(taking.c.staysInBackground()).toBe(false))
    expect(taking.quit).not.toHaveBeenCalled()
    taking.w.visible = true
    taking.w.takingOver = false
    taking.c.windowChanged()
    expect(taking.dock.mock.calls.map(([on]) => on)).toEqual([true, true])
    expect(taking.quit).not.toHaveBeenCalled()
  })
  it('Personal quits: a Unit that is taking over still follows', async () => {
    const p = await personal()
    const u = hidden(true)
    await vi.waitFor(() => expect(u.c.staysInBackground()).toBe(true))
    p.say({ t: 'quit' })
    await vi.waitFor(() => expect(u.quit).toHaveBeenCalledTimes(1))
  })
  it('asked to make way for an update: one that is taking over stays', async () => {
    const p = await personal()
    const idle = hidden(false), taking = hidden(true)
    await vi.waitFor(() => { expect(idle.c.staysInBackground()).toBe(true); expect(taking.c.staysInBackground()).toBe(true) })
    p.say({ t: 'leave' })
    await vi.waitFor(() => expect(idle.quit).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 30))
    expect(taking.quit).not.toHaveBeenCalled()
  })
  it('never reached Personal: a hidden Unit quits, one that is taking over stays', async () => {
    const idle = hidden(false), taking = hidden(true)
    await vi.waitFor(() => expect(idle.quit).toHaveBeenCalledTimes(1), { timeout: 7_000 })
    await new Promise((r) => setTimeout(r, 30))
    expect(taking.quit).not.toHaveBeenCalled()
  }, 10_000)
  it('without Personal it closes for real and posts its own notices', () => {
    const f = face(true)
    const c = createUnitSideCompanion({ ...f.d, unitId: A, background: false, hideMain: vi.fn(), dock: vi.fn(), quit: vi.fn(), applyLook: vi.fn(), recheckOrg: vi.fn(), idle: async () => true })
    c.start(); cleanup.push(() => c.quitting())
    expect(c.closing()).toBe(false)
    c.notify({ title: 't', body: '' })
    expect(f.posted).toHaveLength(1)
  })
  it('an organization joined while Personal is away is looked up once it is back', async () => {
    checkOrgs.mockClear()
    const f = face(true)
    const c = createUnitSideCompanion({ ...f.d, unitId: A, background: false, hideMain: vi.fn(), dock: vi.fn(), quit: vi.fn(), applyLook: vi.fn(), recheckOrg: vi.fn(), idle: async () => true })
    c.start(); cleanup.push(() => c.quitting())
    await c.orgsChanged()
    await pair({ owner: true, units: {} })
    await vi.waitFor(() => expect(checkOrgs).toHaveBeenCalledTimes(1), { timeout: 10_000 })
  }, 15_000)
  it('the window that was in front is gone: Personal comes back', async () => {
    const { me, units } = await pair({ owner: false, units: { [A]: true } })
    me.w.away = true
    units[A].c.quitting()
    await vi.waitFor(() => expect(me.d.showMain).toHaveBeenCalled(), { timeout: 4_000 })
  })
})

describe('making way for an update', () => {
  it('a hidden idle Unit leaves; a busy one and the one in front stay', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const { owner, units } = await pair({ owner: true, units: { [A]: false, [B]: false, [C]: true } })
    void owner.makeWayForUpdate(true)
    await vi.waitFor(() => expect(units[A].quit).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(units[B].quit).not.toHaveBeenCalled()
    expect(units[C].quit).not.toHaveBeenCalled()
  })
})

describe('language and appearance', () => {
  it('hidden Units follow Personal; the one in front is left alone until it is hidden', async () => {
    const { owner, units } = await pair({ owner: true, units: { [A]: false, [B]: true } })
    owner.setLook({ tangu_locale: 'zh' })
    await vi.waitFor(() => expect(units[A].applyLook).toHaveBeenCalledWith({ tangu_locale: 'zh' }))
    expect(units[B].applyLook).not.toHaveBeenCalled()
    owner.setLook({ tangu_locale: 'zh' })
    units[B].w.visible = false
    units[B].c.windowChanged()
    await vi.waitFor(() => expect(units[B].applyLook).toHaveBeenCalledTimes(1))
    expect(units[A].applyLook).toHaveBeenCalledTimes(1)
  })
})

it('an organization\'s unread count reaches Personal, follows it down, and goes with its process', async () => {
  const { owner, units } = await pair({ owner: true, units: { [A]: false, [B]: false } })
  units[A].c.setUnread(3)
  units[B].c.setUnread(true)
  await vi.waitFor(() => expect([owner.unread(A), owner.unread(B)]).toEqual([3, true]))
  units[A].c.windowChanged() // the window moving does not lose it
  units[B].c.setUnread(0)
  await vi.waitFor(() => expect(owner.unread(B)).toBe(0))
  expect(owner.unread(A)).toBe(3)
  units[A].c.quitting()
  await vi.waitFor(() => expect(owner.unread(A)).toBe(0))
})
