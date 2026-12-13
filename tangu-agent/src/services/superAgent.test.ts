import { describe,it,expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { initial,updatePreferences,choose,reserve,record,usage,visible,state } from './superAgent.js';
const now=1700000000000;
function setup(){
 const s=initial();
 for(const slug of ['aria','recita','xyra']) updatePreferences(s,slug,{enabled:true,social:true});
 return s;
}
const zero={billable:0,gross:0};
describe('Super Agent local runtime',()=>{
 it('does not wake unconfigured agents, preserves opt outs and keeps a stable identity',()=>{
  const s=setup();
  updatePreferences(s,'aria',{enabled:false});
  expect(choose(s,['aria','other'],now)).toEqual([]);
  expect(()=>updatePreferences(s,'__proto__',{enabled:true})).toThrow();
  expect(()=>updatePreferences(s,'aria',{life:99})).toThrow();
 });
 it('charges a single pool, protects personal time from work, and enforces caps before starting',()=>{
  const s=setup();
  expect(reserve(s,'aria','work',now,0,100,zero,71)).toBeUndefined();
  expect(reserve(s,'aria','life',now,0,100,{billable:70,gross:50},15)).toBeTruthy();
  expect(reserve(s,'xyra','life',now,0,100,zero,1)).toBeUndefined();
  expect(reserve(s,'xyra','social',now,0,100,{billable:86,gross:1},1)).toBeUndefined();
  expect(reserve(s,'xyra','social',now,0,100,{billable:0,gross:600},1)).toBeUndefined();
  updatePreferences(s,'xyra',{cap:10});
  expect(reserve(s,'xyra','social',now,0,100,zero,11)).toBeUndefined();
  expect(usage(s,now+1).total).toBe(0);
 });
 it('preserves relationships, wakes the recipient only, and suppresses echoes',()=>{
  const s=setup(),names=Object.keys(s.profiles);
  for(const name of names) reserve(s,name,'life',now,0,0,zero,500);
  const msg={kind:'chat',text:'How do you expose for moonlight?',to:['recita'],impression:'Knows optics'};
  const e=record(s,'aria',names,msg,now+1)!;
  expect(visible(e,'xyra')).toBe(false);
  expect(s.minds.aria.impressions.recita).toBe('Knows optics');
  expect([...new Set(choose(s,names,now+1000000).map(x=>x.slug))]).toEqual(['recita']);
  expect(record(s,'aria',names,msg,now+5)).toBeUndefined();
  updatePreferences(s,'recita',{social:false});
  expect(record(s,'xyra',names,{...msg,text:'another'},now+2)?.to).toEqual([]);
 });
 it('does not replace corrupted storage and keeps explicit settings across restarts',()=>{
  const dir=mkdtempSync(join(tmpdir(),'super-')),file=join(dir,'state.json');
  try {
   state(s=>updatePreferences(s,'aria',{enabled:true,model:'test'}),file);
   expect(state(undefined,file).profiles.aria.model).toBe('test');
   writeFileSync(file,'broken');
   expect(()=>state(s=>updatePreferences(s,'aria',{enabled:false}),file)).toThrow();
   expect(readFileSync(file,'utf8')).toBe('broken');
  } finally {rmSync(dir,{force:true,recursive:true});}
 });
});
