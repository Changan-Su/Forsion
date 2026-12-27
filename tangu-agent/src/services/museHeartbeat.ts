import { deps } from '../seams/runtime.js';
import type { HeartbeatLease } from '../core/heartbeatContext.js';
import { DIRECT_MARK } from '../llm/openaiCompat.js';
import { effectiveMuseConfig } from './effectiveMuse.js';
import { controlAccount } from './museControl.js';
import { completeFirstHeartbeat, isWithinActiveHours, resolveBackgroundModelId, type MuseConfig } from './specialAgentsConfig.js';
import { state, statePath } from './superAgent.js';
import { paused } from './superQuota.js';

export interface Advice {
  active:boolean; minutes:number; cacheMinutes:number; reason:string; checkedAt:number;
  tier?:string; reserve?:number; used?:number; limit?:number; held?:number;
  history?:number[]; forecast?:number|null; candidatePct?:number|null; nextWeekPct?:number|null;
}
type RecordView={key:string; advice:Advice; binding:string; version:number};
let last:RecordView|undefined;
let generation=0;
export function resetHeartbeat(){last=undefined;pending=undefined;generation++;}
const unavailable=(reason:string):Advice=>({active:false,minutes:0,cacheMinutes:0,reason,checkedAt:Date.now()});
const owner=()=>deps().brain.amadeus?.accountNamespace?.();
const account=()=>deps().brain.cloud?.accountBinding?.();
const reserve=()=>Math.ceil(state().protection?.background??0);
function keyOf(cfg:MuseConfig) {
  return JSON.stringify([statePath(),account(),owner(),reserve(),cfg.modelId,cfg.heartbeatMode,cfg.heartbeatOwner,
    cfg.enabled,cfg.cacheMode,cfg.cacheKeepaliveMinutes]);
}

export function effectiveHeartbeat(cfg:MuseConfig,a?:Advice):MuseConfig {
  const cloud=cfg.heartbeatMode==='cloud';
  const heartbeatMinutes=cfg.heartbeatMode==='off'?0:cloud?(a?.active?a.minutes:0):cfg.heartbeatMinutes;
  const follow=cfg.cacheMode==='cloud';
  const cacheKeepaliveMinutes=follow?(cloud&&a?.active?a.cacheMinutes:0):cfg.cacheKeepaliveMinutes;
  return {...cfg,heartbeatMinutes,cacheKeepaliveMinutes,cacheKeepalive:
    (follow||cfg.cacheKeepalive)&&cacheKeepaliveMinutes>0&&cacheKeepaliveMinutes<heartbeatMinutes};
}

async function post(action:string,body:Record<string,unknown>){
  const response=await deps().brain.cloud?.request({method:'POST',path:'/api/token-quota/heartbeat/'+action,body,timeoutMs:4500});
  if(response?.status!==200 || !response.json || typeof response.json!=='object')throw new Error('heartbeat_unavailable');
  return response.json as Record<string,any>;
}

function parse(r:Record<string,any>):Advice {
  if(r.active!==true)return unavailable(r.reason==='model'?'model':'disabled');
  if(typeof r.binding!=='string'||!Number.isInteger(r.version)||![0,30,60,120,240,480].includes(r.minutes)||
     !Number.isInteger(r.cacheMinutes)||r.cacheMinutes<0||r.cacheMinutes>240||
     (r.cacheMinutes>0&&(r.cacheMinutes<5||r.cacheMinutes>=r.minutes)))throw new Error('heartbeat_invalid');
  const {minutes,cacheMinutes,tier,reason,reserve,used,limit,held,history,forecast,candidatePct,nextWeekPct}=r;
  return {active:true,minutes,cacheMinutes,tier,reason,reserve,used,limit,held,history,forecast,candidatePct,nextWeekPct,checkedAt:Date.now()};
}

// Refresh asynchronously. A manual wake never waits on a policy read.
let pending:{key:string;task:Promise<Advice>}|undefined;
export async function readHeartbeat(cfg:MuseConfig,force=false):Promise<Advice|undefined> {
  if(cfg.heartbeatMode!=='cloud'&&!cfg.heartbeatFirstRun)return;
  const key=keyOf(cfg);
  const age=Date.now()-(last?.advice.checkedAt??0);
  if(!force&&last?.key===key&&age>=0&&age<(last.advice.active?900000:60000))return last.advice;
  if(pending?.key===key)return pending.task;
  const seq=generation;
  const first=cfg.heartbeatFirstRun;
  const task=(async()=>{
    let a=unavailable('offline');
    let r:Record<string,any>={};
    try{
      if(!owner()||!account()||(!first&&cfg.heartbeatOwner!==owner()))a=unavailable('account');
      else if(!cfg.modelId||deps().brain.models?.hasDirectModel?.(cfg.modelId))a=unavailable('model');
      else {
        r=await post('advice',{modelId:cfg.modelId,reserve:reserve()});
        a=parse(r);
      }
    }catch { /* Unknown balance suspends execution. */ }
    if(seq!==generation||keyOf(cfg)!==key)return unavailable('changed');
    if(first) {
      completeFirstHeartbeat(a.active&&r.newAccounts===true?owner()??undefined:undefined);
      resetHeartbeat();
      return a;
    }
    if(last?.advice.reason!==a.reason||last.advice.minutes!==a.minutes)
      console.info('[muse] heartbeat',last?.advice.minutes??0,'→',a.minutes,a.reason);
    last={key,advice:a,binding:r.binding,version:r.version};
    return a;
  })();
  pending={key,task};
  try{return await task;}finally{if(pending?.task===task)pending=undefined;}
}

/** A queued heartbeat starts only if the account, the managed settings and the interval are still the ones it was queued under. */
export function fixedStillAllowed(minutes?:number,queued?:{owner?:string|null;control?:string}){
  try{
    const fresh=effectiveMuseConfig();
    if(queued?.control!==fresh.controlledBy)return false;
    if(queued?.owner && queued.owner!==controlAccount())return false;
    return fresh.enabled && !paused(state(),'muse') && fresh.heartbeatMode==='fixed' && fresh.heartbeatMinutes===minutes && isWithinActiveHours(fresh,new Date().getHours());
  }catch{return false;}
}

export function withinHoursNow(){
  try{return isWithinActiveHours(effectiveMuseConfig(),new Date().getHours());}catch{return false;}
}

export async function claimHeartbeat(cfg:MuseConfig,kind:'heartbeat'|'cache'):Promise<HeartbeatLease|undefined>{
  if(cfg.heartbeatMode!=='cloud')return;
  const entry=last;
  const selected=effectiveMuseConfig();
  const binding=account(),seq=generation;
  const same=()=>{
    const current=effectiveMuseConfig();
    return !!binding && seq===generation && current.enabled && current.modelId===selected.modelId &&
      keyOf({...current,modelId:cfg.modelId})===entry?.key && !paused(state(),'muse');
  };
  if(!binding||!entry?.advice.active||!same()||await resolveBackgroundModelId(selected.modelId)!==cfg.modelId)throw new Error('heartbeat_changed');
  const {model}=await deps().brain.llm.resolveModelAndKey(cfg.modelId);
  if(!same()||model[DIRECT_MARK]||model.id!==cfg.modelId)throw new Error('heartbeat_model');
  const r=await post('start',{modelId:cfg.modelId,kind,binding:entry.binding,version:entry.version,reserve:reserve()});
  let ended=false;
  const finish=async(completed:boolean)=>{
    if(ended)return;
    ended=true;
    if(r.cycle&&account()===binding)await post('finish',{cycle:r.cycle,completed}).catch(()=>{});
  };
  if(!same()||!r.active||!r.cycle||r.binding!==entry.binding||r.version!==entry.version||
     r.minutes!==cfg.heartbeatMinutes||(kind==='cache'&&cfg.cacheMode==='cloud'&&r.cacheMinutes!==cfg.cacheKeepaliveMinutes)){
    resetHeartbeat();await finish(false);throw new Error('heartbeat_changed');
  }
  const end=Date.now()+900000;
  return {cycle:r.cycle,modelId:cfg.modelId,account:binding,valid:()=>!ended&&Date.now()<end&&same(),finish};
}

export async function heartbeatStatus(cfg:MuseConfig){
  if(cfg.heartbeatMode!=='cloud')return;
  try {
    const modelId=await resolveBackgroundModelId(cfg.modelId);
    return await readHeartbeat({...cfg,modelId});
  }catch{return unavailable('offline');}
}
