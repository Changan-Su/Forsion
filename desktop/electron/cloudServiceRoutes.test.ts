import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, afterEach } from 'vitest'
import { CloudServiceRoutes } from './cloudServiceRoutes'
import { fetchCloudRoute, canonicalCloud, serviceEdge, selectNode, serviceStatus, routedService, type ServiceRouteState } from '../../tangu-agent/src/contracts/cloudServiceRoutes'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const ready = () => Response.json({ node:'hong-kong', ready:true }, {headers:{'X-Forsion-Service-Relay':'hk-api-v1'}})
const measured = {direct:400,hk:200,pairs:10,hkWins:7}
it('requires a meaningful paired advantage and keeps manual preferences when availability changes', () => {
  expect(selectNode('auto',measured)).toBe('hk')
  for (const change of [{pairs:5}, {hkWins:6}, {hk:355}]) expect(selectNode('auto',{...measured,...change})).toBe('direct')
  expect(selectNode('direct',measured)).toBe('direct')
  expect(selectNode('hk',{...measured,hk:null})).toBe('direct')
  expect(selectNode('direct',{...measured,direct:null})).toBe('hk')
  expect(selectNode('auto',{...measured,direct:null,hk:null})).toBe('offline')
})
it('routes each eligible request once, keeping credentials off discovery and preserving the body and signal',async () => {
  const state: ServiceRouteState={preferences:{tts:'direct'},readings:{chat:measured,tts:measured},measuredAt:Date.now()}
  const init = {method:'POST',headers:{Authorization:'Bearer test'},body:'{}',signal:new AbortController().signal}
  const send = vi.fn<typeof fetch>(async url => url===serviceStatus ? ready() : new Response('stream'))
  const read=async()=>state
  const p='/api/brain/llm/build-and-stream'
  expect(await (await fetchCloudRoute(canonicalCloud+p,init,read,send)).text()).toBe('stream')
  expect(send.mock.calls[0][1]?.headers).toBeUndefined()
  expect(send.mock.calls[1]).toEqual([serviceEdge+p,{...init,redirect:'error'}])
  await fetchCloudRoute(canonicalCloud+'/api/brain/tts',init,read,send)
  expect(send.mock.calls[2]).toEqual([canonicalCloud+'/api/brain/tts',init])
  for (const url of ['https://custom.example/api/brain/tts',canonicalCloud+'/api/auth/refresh']) {
    await fetchCloudRoute(url,init,read,send); expect(send.mock.calls.at(-1)).toEqual([url,init])
  }
  send.mockRejectedValueOnce(new Error('connection closed'))
  await expect(fetchCloudRoute(canonicalCloud+p,init,read,send)).rejects.toThrow('connection closed')
  expect(send.mock.calls.filter(([url])=>url===canonicalCloud+p)).toHaveLength(0)
  const unavailable = vi.fn<typeof fetch>(async url => url===serviceStatus ? new Response('offline') : new Response('direct'))
  await fetchCloudRoute(canonicalCloud+p,init,read,unavailable)
  expect(unavailable.mock.calls.at(-1)).toEqual([canonicalCloud+p,init])
  send.mockResolvedValueOnce(new Response('direct'))
  await fetchCloudRoute(canonicalCloud+p,init,read,send)
  expect(send.mock.calls.at(-1)).toEqual([canonicalCloud+p,init])
  expect(routedService(new URL(canonicalCloud+'/api/market/items'),'POST')).toBeUndefined()
})
it('preserves concurrent preferences across probes and restarts, and sends only anonymous read probes',async () => {
  vi.spyOn(performance, 'now').mockReturnValue(1)
  const dir=await mkdtemp(join(tmpdir(),'cloud-routes-')), file=join(dir,'routes.json')
  const send=vi.fn<typeof fetch>(async url => url===serviceStatus ? ready() : new Response(null,{headers:{
    'Content-Type':'application/json','X-Forsion-Relay-Edge':'hk-api-v1',
  }}))
  try {
    const routes=new CloudServiceRoutes(file,()=>true,send)
    await Promise.all([routes.refresh(),routes.refresh(),routes.set('market','hk'),routes.set('vault','direct')])
    const persisted=JSON.parse(await readFile(file,'utf8'))
    expect(persisted.preferences).toEqual({market:'hk',vault:'direct'})
    for(const id of ['chat','tts','catalog','market','connect']) expect(persisted.readings[id]).toMatchObject({pairs:2,hkWins:0})
    expect(send.mock.calls.filter(([,init]) => init?.method === 'HEAD')).toHaveLength(20)
    expect(Object.keys(persisted.readings)).toHaveLength(5)
    expect(send.mock.calls.filter(([url]) => String(url).includes('/api/models'))).toHaveLength(12)
    for(const [url,init] of send.mock.calls){
      expect(init?.headers).toBeUndefined()
      if(url!==serviceStatus) expect(init?.method).toBe('HEAD')
    }
    const restored=new CloudServiceRoutes(file,()=>true,send)
    expect((await restored.get()).preferences).toEqual(persisted.preferences)
    await expect(restored.set('market','arbitrary' as never)).rejects.toThrow()
  } finally { await rm(dir,{recursive:true,force:true}) }
})

it('recovers pinned HK after a missed probe and retries only ordinary reads',async()=>{
  const read=async(): Promise<ServiceRouteState> => ({preferences:{market:'hk'},readings:{market:{...measured,hk:null}},measuredAt:Date.now()})
  const send=vi.fn<typeof fetch>(async (url,init)=>{
    if(url===serviceStatus) return ready()
    if(init?.method==='HEAD') return new Response(null,{headers:{'X-Forsion-Relay-Edge':'hk-api-v1'}})
    if(String(url).startsWith(serviceEdge)) return new Response(null,{status:503})
    return Response.json({items:[]})
  })
  const list=canonicalCloud+'/api/market/items'
  expect(await (await fetchCloudRoute(list,{},read,send)).json()).toEqual({items:[]})
  expect(send.mock.calls.map(([u])=>u)).toEqual([serviceStatus,serviceEdge+'/api/market/items',serviceEdge+'/api/market/items',list])
  const metadata=list+'/plugin-id/install'
  const freshSend=vi.fn<typeof fetch>(send.getMockImplementation()!)
  expect((await fetchCloudRoute(metadata,{},read,freshSend)).status).toBe(503)
  expect(freshSend.mock.calls.some(([url])=>url===metadata)).toBe(false)
})

it('keeps filtered probes independent and collects all six pairs when HK can win', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'route-isolation-'))
  let elapsed = 0
  let marketRelayAttempts = 0
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  const send: typeof fetch = async url => {
    if (url === serviceStatus) return ready()
    if (url === serviceEdge + '/api/market/items' && ++marketRelayAttempts === 1) return new Response(null, { status: 503 })
    if (String(url).startsWith(canonicalCloud)) {
      // Finish the relay first, even when a failed direct response has no timing.
      await new Promise<void>(resolve => setImmediate(resolve))
      elapsed += 200
    }
    return new Response(null, {
      status: url === canonicalCloud + '/api/models' ? 503 : 200,
      headers: { 'Content-Type':'application/json', 'X-Forsion-Relay-Edge':'hk-api-v1' },
    })
  }
  try {
    const routes = new CloudServiceRoutes(join(dir, 'routes.json'), () => true, send)
    const { readings } = await routes.refresh()
    expect(readings.catalog?.direct).toBeNull()
    expect(selectNode('direct', readings.chat)).toBe('direct')
    expect(selectNode('direct', readings.tts)).toBe('direct')
    expect(marketRelayAttempts).toBe(2)
    expect(readings.market).toMatchObject({ pairs: 1, hkWins: 1 })
    expect(selectNode('auto', readings.market)).toBe('direct')
    for (const id of ['chat', 'tts', 'connect'] as const) expect(readings[id]?.pairs).toBe(6)
    expect(selectNode('auto', readings.chat)).toBe('hk')
  } finally { await rm(dir, { recursive:true, force:true }) }
})

it('only schedules automatic probes for ordinary installed profiles, and keeps manual refresh available', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'route-scheduler-'))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const normal = { isPackaged: true, harness: false, sandbox: false, customProfile: false }
    const routes = new CloudServiceRoutes(join(dir, 'routes.json'), () => false)
    const refresh = vi.spyOn(routes, 'refresh')
    for (const overrides of [{ isPackaged: false }, { harness: true }, { sandbox: true }, { customProfile: true }]) {
      routes.startAutomatic({ ...normal, ...overrides })
    }
    vi.advanceTimersByTime(240_000)
    expect(refresh).not.toHaveBeenCalled()
    await routes.refresh()
    expect(refresh).toHaveBeenCalledTimes(1)
    const stop = routes.startAutomatic(normal)
    expect(refresh).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(120_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    stop?.()
    vi.advanceTimersByTime(120_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    await Promise.all(refresh.mock.results.map(r => r.value))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it.each(['direct', 'hk'])('stops on a %s 429 without replacing the last complete measurements', async side => {
  const dir = await mkdtemp(join(tmpdir(), 'route-limited-'))
  const file = join(dir, 'routes.json')
  let limited = false
  const send = vi.fn<typeof fetch>(async url => {
    if (url === serviceStatus) return ready()
    const node = String(url).startsWith(serviceEdge) ? 'hk' : 'direct'
    return new Response(null, {
      status: limited && side === node && String(url).endsWith('?type=tts') ? 429 : 200,
      headers: { 'Content-Type': 'application/json', 'X-Forsion-Relay-Edge': 'hk-api-v1' },
    })
  })
  try {
    const routes = new CloudServiceRoutes(file, () => true, send)
    await routes.set('market', 'hk')
    const before = await routes.refresh()
    limited = true
    send.mockClear()
    expect(await routes.refresh()).toBe(before)
    expect(send.mock.calls.filter(([url]) => String(url).endsWith('?type=tts'))).toHaveLength(2)
    expect(send.mock.calls.every(([url]) => String(url).includes('?type='))).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(before)
    limited = false
    expect(await routes.refresh()).not.toBe(before)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
