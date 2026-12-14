import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, afterEach } from 'vitest'
import { CloudServiceRoutes } from './cloudServiceRoutes'
import { fetchCloudRoute, canonicalCloud, serviceEdge, selectNode, serviceStatus, routedService, type ServiceRouteState } from '../../tangu-agent/src/contracts/cloudServiceRoutes'

afterEach(() => { vi.restoreAllMocks() })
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
    for(const id of ['chat','tts','catalog']) expect(persisted.readings[id]).toMatchObject({pairs:2,hkWins:0})
    for(const id of ['market','connect']) expect(persisted.readings[id]).toMatchObject({pairs:6})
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
  let call = 0
  // Two starts followed by direct and relay completion for each pair.
  vi.spyOn(performance, 'now').mockImplementation(() => [0, 0, 200, 50][call++ % 4])
  const send: typeof fetch = async url => url === serviceStatus ? ready() : new Response(null, {
    status: url === canonicalCloud + '/api/models' ? 503 : 200,
    headers: { 'Content-Type':'application/json', 'X-Forsion-Relay-Edge':'hk-api-v1' },
  })
  try {
    const routes = new CloudServiceRoutes(join(dir, 'routes.json'), () => true, send)
    const { readings } = await routes.refresh()
    expect(readings.catalog?.direct).toBeNull()
    expect(selectNode('direct', readings.chat)).toBe('direct')
    expect(selectNode('direct', readings.tts)).toBe('direct')
    expect(readings.chat?.pairs).toBe(6)
    expect(selectNode('auto', readings.chat)).toBe('hk')
  } finally { await rm(dir, { recursive:true, force:true }) }
})
