import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// A permit exists in memory for one run only. Recovered queued runs cannot use normal billing.
export type HeartbeatLease = {
  cycle:string; account:string; modelId:string; valid:()=>boolean;
  finish:(ok:boolean)=>Promise<void>;
};
const storage=new AsyncLocalStorage<HeartbeatLease | undefined>();
export const heartbeatLease=()=>storage.getStore();
export const runWithHeartbeat=<T>(lease:HeartbeatLease|undefined,fn:()=>T)=>storage.run(lease,fn);
export function heartbeatCall(modelId:string,account:string) {
  const lease=heartbeatLease();
  if(!lease)return;
  if(lease.account!==account || lease.modelId!==modelId || !lease.valid())throw new Error('heartbeat_unavailable');
  return {cycle:lease.cycle,call:randomUUID()};
}
const queued=new Map<string,HeartbeatLease>();
export function queueHeartbeat(id:string,lease:HeartbeatLease){
  queued.set(id,lease);
  setTimeout(()=>{
    const unused=takeHeartbeat(id);
    if(unused)void unused.finish(false);
  },900000).unref();
}
export function takeHeartbeat(id:string) {
  const lease=queued.get(id);
  queued.delete(id);
  return lease;
}
