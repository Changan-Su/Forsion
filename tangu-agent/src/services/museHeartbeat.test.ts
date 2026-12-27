import { expect,it,vi } from 'vitest';
import { normalizeConfig } from './specialAgentsConfig.js';
import { effectiveHeartbeat } from './museHeartbeat.js';
import { heartbeatCall, runWithHeartbeat } from '../core/heartbeatContext.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createHash } from 'node:crypto';

const cfg=(muse:object)=>normalizeConfig({muse}).muse;
it('keeps the legacy hour, 120 minutes, disabled and custom schedules',()=>{
  expect(cfg({heartbeatHours:1}).heartbeatMinutes).toBe(60);
  expect(cfg({heartbeatMinutes:120}).heartbeatMode).toBe('fixed');
  expect(cfg({heartbeatMinutes:0,heartbeatMode:'cloud'}).heartbeatMode).toBe('off');
  expect(cfg({heartbeatMinutes:95,heartbeatMode:'off'}).heartbeatFixedMinutes).toBe(95);
  expect(cfg({cacheKeepalive:true}).cacheMode).toBe('manual');
  expect(cfg({cacheKeepalive:false}).cacheMode).toBe('off');
});
it('applies cloud cadence only to eligible settings and respects a separate cache opt-out',()=>{
  const a={active:true,minutes:60,cacheMinutes:20,reason:'steady',checkedAt:1};
  const m=cfg({heartbeatMode:'cloud',heartbeatMinutes:120,cacheMode:'cloud'});
  expect(effectiveHeartbeat(m,a)).toMatchObject({heartbeatMinutes:60,cacheKeepalive:true,cacheKeepaliveMinutes:20});
  expect(effectiveHeartbeat(m)).toMatchObject({heartbeatMinutes:0,cacheKeepalive:false});
  expect(effectiveHeartbeat(m,{...a,cacheMinutes:0}).cacheKeepalive).toBe(false);
  expect(effectiveHeartbeat(m,{...a,minutes:0}).cacheKeepalive).toBe(false);
  expect(effectiveHeartbeat({...m,cacheMode:'off'},a).cacheKeepalive).toBe(false);
  expect(effectiveHeartbeat({...m,heartbeatMode:'fixed'},a)).toMatchObject({heartbeatMinutes:120,cacheKeepalive:false});
  expect(m.heartbeatMinutes).toBe(120);
});
it('binds one permit to a model and account and isolates concurrent user runs',async()=>{
  const lease={account:'a',modelId:'m',cycle:'id',valid:()=>true,finish:async()=>{}};
  await runWithHeartbeat(lease,async()=>{
    expect(heartbeatCall('m','a')?.call).not.toBe(heartbeatCall('m','a')?.call);
    expect(()=>heartbeatCall('m','b')).toThrow();
    expect(()=>heartbeatCall('other','a')).toThrow();
    expect(runWithHeartbeat(undefined,()=>heartbeatCall('m','a'))).toBeUndefined();
  });
  expect(heartbeatCall('m','a')).toBeUndefined();
});
it('does not fall back to ordinary billing on legacy server 404',async()=>{
  const fetchMock=vi.fn(async()=>new Response('unavailable',{status:404}));
  vi.stubGlobal('fetch',fetchMock);
  try{
    const brain=createHttpBrain({cloudUrl:'https://example.invalid',token:'fixture'});
    const payload=await brain.llm.buildProviderPayload({model:{id:'m',provider:'test'},messages:[],projectSource:'tangu',client:'muse/1'} as any);
    const account=createHash('sha256').update('fixture').digest('hex');
    const lease={account,modelId:'m',cycle:'sample',valid:()=>true,finish:async()=>{}};
    await expect(runWithHeartbeat(lease,()=>brain.llm.streamProviderCompletion({payload,signal:new AbortController().signal} as any))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/api/brain/llm/heartbeat-stream');
  }finally{vi.unstubAllGlobals();}
});
