import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,existsSync,symlinkSync,renameSync,lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join,dirname} from 'node:path'
import type { CloudHost } from './cloudHost'
import { createContentSyncHost } from './createContentSyncHost'
import { createLegacyHumanGate,gateLegacyContentSync } from './legacyHumanGate'
import { syncVaultRoot } from './amadeus/vaultList'
const mutation = vi.hoisted(() => ({ beforeTemp: undefined as (() => void) | undefined, afterWrite: undefined as (() => void) | undefined }))
vi.mock('node:crypto', async (importOriginal) => {
 const crypto = await importOriginal<typeof import('node:crypto')>()
 return { ...crypto, randomUUID: () => { mutation.beforeTemp?.(); return crypto.randomUUID() } }
})
vi.mock('node:fs', async (importOriginal) => {
 const fs = await importOriginal<typeof import('node:fs')>()
 const temp = (p: unknown) => typeof p === 'string' && p.includes('calendar.db.tmp-')
 return { ...fs,
  writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
   if (temp(args[0])) mutation.beforeTemp?.()
   fs.writeFileSync(...args)
   if (typeof args[1] === 'string' && args[1].includes('"mine"')) mutation.afterWrite?.()
  },
 }
})
afterEach(() => { mutation.beforeTemp = mutation.afterWrite = undefined })
vi.mock('electron', () => ({ app: { getPath: () => home } }))
vi.mock('./amadeus/fs/vaultHandlers',()=>import('./amadeus/fs/textWriteLock'))
import {setOfflineContentOwner,mergeSyncContent,withContentWriteLock,agentContentHooks,recoverHumanRows,type HumanLost,contentSyncRoots,contentSyncOwnership,CONTENT_MERGE_FAMILIES,CONTENT_SETTINGS_PARTITION,MIRROR_RETIRE} from './contentSyncHost'
import {createMemoryRepository} from '../../tangu-agent/src/services/memoryRepository'
import {mergeSettingsDb,mergeTombstoneLists,parseTombstones,serializeTombstones} from '../../tangu-agent/src/contracts/agentSyncRules'
import {cloudAccountScope,agentSyncDefault,setAgentSyncDefault,setAgentSyncPermission,agentSyncPermission,setContentSyncOwnership} from '../../tangu-agent/src/services/cloudSyncAccount'
import {serializeWidgetPurgeIntents,WIDGET_PURGE_INTENTS} from '../../tangu-agent/src/contracts/humanLibrary'
let home:string,prev:string|undefined
beforeEach(()=>{home=mkdtempSync(join(tmpdir(),'forsion-sync-host-'));prev=process.env.TANGU_HOME;process.env.TANGU_HOME=home})
afterEach(()=>{if(prev===undefined)delete process.env.TANGU_HOME;else process.env.TANGU_HOME=prev;rmSync(home,{recursive:true,force:true})})
it('external-engine mode persists the real engine ownership format without contacting a remote engine',()=>{
 const scope=cloudAccountScope('https://cloud.test/api','one');setAgentSyncDefault(scope,true)
 setOfflineContentOwner(home,'https://cloud.test/api::one',true);expect(agentSyncDefault(scope)).toBe(false)
 expect(JSON.parse(readFileSync(join(home,'agents/.cloudsync-default.json'),'utf8')).accounts[scope].owner).toBe('content')
 setOfflineContentOwner(home,'https://cloud.test/api::one',false);expect(agentSyncDefault(scope)).toBe(true)
})
it('materializes the Human root before an external or still-starting engine can create it',()=>{
 const workspace=join(home,'work'),data=join(home,'fresh'),vault=join(home,'pinned')
 const roots=contentSyncRoots(workspace,data,vault)
 const human=roots.find(r=>r.prefix==='human')!.root
 expect(human).toBe(join(data,'human'))
 const st=lstatSync(human)
 expect(st.isDirectory()).toBe(true)
 if(process.platform!=='win32')expect(st.mode&0o777).toBe(0o700)
 expect(roots.find(r=>r.prefix==='Amadeus')?.root).toBe(vault)
 writeFileSync(join(human,'MEMORY.md'),'existing')
 expect(contentSyncRoots(workspace,data,vault)).toEqual(roots)
 expect(lstatSync(human).ino).toBe(st.ino)
 expect(readFileSync(join(human,'MEMORY.md'),'utf8')).toBe('existing')
 expect(readFileSync(new URL('./createContentSyncHost.ts',import.meta.url),'utf8')).toContain('contentSyncRoots(host.workspaceDir(), dataDir(), syncVaultRoot(cfg))')
})
it('keeps vault roots available and warns once when Human creation fails',()=>{
 const workspace=join(home,'work'),data=join(home,'data'),vault=join(home,'vault'),human=join(data,'human')
 mkdirSync(data);writeFileSync(human,'occupied')
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
 try{
  for(let i=0;i<2;i++)expect(contentSyncRoots(workspace,data,vault)).toEqual([
   {prefix:'',root:workspace},{prefix:'agents',root:join(data,'agents')},{prefix:'human',root:human},{prefix:'Amadeus',root:vault},
  ])
  expect(warn).toHaveBeenCalledOnce()
  expect(readFileSync(human,'utf8')).toBe('occupied')
  rmSync(human)
  contentSyncRoots(workspace,data,vault)
  expect(lstatSync(human).isDirectory()).toBe(true)
 }finally{warn.mockRestore()}
})
it('returns no roots and creates no Human directory if the gate closes during the config read',async()=>{
 const gate=createLegacyHumanGate(()=>home),workspace=join(home,'work'),data=join(home,'data'),vault=join(home,'vault')
 gate.setLoadedExtend('1.0.0')
 await gate.retire({minExtend:'1.0.0'})
 let release!:(cfg:{syncVault:string})=>void
 const config=new Promise<{syncVault:string}>(resolve=>{release=resolve})
 const readConfig=vi.fn(()=>config)
 const seam=gateLegacyContentSync(gate,readConfig,cfg=>{
  return contentSyncRoots(workspace,data,syncVaultRoot(cfg))
 },{claim:async()=>{},changed:async()=>{}})
 const pending=seam.roots()
 expect(readConfig).toHaveBeenCalledOnce()
 gate.setLoadedExtend('0.9.0')
 release({syncVault:vault})
 expect({roots:await pending,created:existsSync(join(data,'human'))}).toEqual({roots:[],created:false})
 expect(await seam.roots()).toEqual([])
 expect(readConfig).toHaveBeenCalledOnce()
 gate.setLoadedExtend('1.0.0')
 expect(await seam.roots()).toContainEqual({prefix:'Amadeus',root:vault})
 expect(lstatSync(join(data,'human')).isDirectory()).toBe(true)
})
it('local human writes use the same engine memory lock',async()=>{
 const dir=join(home,'human');mkdirSync(dir);writeFileSync(join(dir,'.memory.lock'),'busy')
 let committed=false;await expect(withContentWriteLock(join(dir,'CALENDAR.db'),home,()=>{committed=true})).rejects.toThrow('locked');expect(committed).toBe(false)
})
it('locks canonical Human paths under a symlinked data directory once per batch',async()=>{
 const data=join(home,'data'),alias=join(home,'alias'),human=join(data,'human')
 mkdirSync(human,{recursive:true});symlinkSync(data,alias,'junction')
 const root=realpathSync.native(human),calendar=join(root,'CALENDAR.db'),lock=join(root,'.memory.lock')
 const settings=join(root,'.account-settings','a'.repeat(32),'calendar.db')
 const commit=vi.fn()
 writeFileSync(lock,'engine')
 for(const file of [calendar,settings])await expect(withContentWriteLock(file,alias,commit)).rejects.toThrow('locked')
 expect(commit).not.toHaveBeenCalled()
 rmSync(lock)
 commit.mockImplementation(()=>{expect(existsSync(lock)).toBe(true);expect(existsSync(join(root,'.CALENDAR.db.lock'))).toBe(false)})
 await withContentWriteLock([calendar,settings,join(alias,'human','CALENDAR.db')],alias,commit)
 expect(commit).toHaveBeenCalledOnce()
 expect(existsSync(lock)).toBe(false)
})
it('resolves existing path prefixes for missing Human files and checks pending projections',async()=>{
 const human=join(home,'human'),alias=join(home,'other')
 mkdirSync(human);symlinkSync(human,alias,'junction')
 writeFileSync(join(human,'.memory-state.json'),'{"projectionPending":true}')
 const commit=vi.fn()
 await expect(withContentWriteLock(join(alias,'MEMORY.md'),home,commit)).rejects.toThrow('finishing a commit')
 expect(commit).not.toHaveBeenCalled()
 await withContentWriteLock(join(alias,'.account-settings','b'.repeat(32),'calendar.db'),home,()=>{
  expect(existsSync(join(human,'.memory.lock'))).toBe(true)
 })
})
it.each(['human','agents'])('locks a canonical file when the %s root itself is linked',async area=>{
 const moved=join(home,'moved'),root=join(home,area)
 mkdirSync(moved);symlinkSync(moved,root,'junction')
 const dir=area==='human'?root:join(root,'writer')
 if(area==='agents')mkdirSync(dir)
 const file=join(realpathSync.native(dir),'CALENDAR.db'),commit=vi.fn()
 writeFileSync(join(dir,'.memory.lock'),'busy')
 await expect(withContentWriteLock(file,home,commit)).rejects.toThrow('locked')
 expect(commit).not.toHaveBeenCalled()
})
it.each([false,true])('guards widget directory moves with the Human memory lock (linked=%s)',async linked=>{
 const human=join(home,'human'),root=linked?join(home,'moved'):human
 mkdirSync(root)
 if(linked)symlinkSync(root,human,'junction')
 const src=join(human,'WidgetData','clock'),dest=join(human,'WidgetData','timer'),lock=join(root,'.memory.lock')
 mkdirSync(src,{recursive:true});writeFileSync(join(src,'data.db'),'records')
 writeFileSync(lock,'engine')
 const commit=vi.fn()
 for(const base of [human,realpathSync.native(root)]){
  const widget=join(base,'WidgetData')
  await expect(withContentWriteLock([join(widget,'clock'),join(widget,'timer')],home,commit)).rejects.toThrow('locked')
 }
 expect(commit).not.toHaveBeenCalled()
 rmSync(lock)
 await withContentWriteLock([realpathSync.native(src),dest],home,()=>{
  expect(existsSync(lock)).toBe(true)
  renameSync(src,dest)
 })
 expect(readFileSync(join(dest,'data.db'),'utf8')).toBe('records')
 expect(existsSync(lock)).toBe(false)
})
it('leaves no lock inside the Human root when a parent vault renames the root itself',async()=>{
 const src=join(home,'vault','original'),dest=join(home,'vault','moved')
 mkdirSync(src,{recursive:true});symlinkSync(src,join(home,'human'),'junction')
 await withContentWriteLock([realpathSync.native(src),dest],home,()=>renameSync(src,dest))
 expect(readdirSync(dest)).toEqual([])
})
it('keeps the per-table lock alongside the memory lock when a linked Human root points at an Amadeus vault',async()=>{
 const vault=join(home,'vault'),human=join(home,'human')
 mkdirSync(vault);symlinkSync(vault,human,'junction')
 const root=realpathSync.native(vault),memory=join(root,'.memory.lock')
 for(const rel of ['Tasks.db','nested/CALENDAR.db','WidgetData/clock/other.db','.account-settings/Tasks.db']){
  const file=join(root,rel),lock=join(dirname(file),'.'+basename(file)+'.lock')
  mkdirSync(dirname(file),{recursive:true});writeFileSync(file,'table')
  await withContentWriteLock([file,join(human,rel)],home,()=>{
   expect(existsSync(lock)).toBe(true)
   expect(existsSync(memory)).toBe(true)
  })
  expect(existsSync(lock)).toBe(false)
  expect(existsSync(memory)).toBe(false)
 }
 for(const rel of ['WidgetData/clock/data.db','CALENDAR.db','MEMORY.md']){
  const file=join(root,rel)
  await withContentWriteLock(file,home,()=>{
   expect(existsSync(memory)).toBe(true)
   expect(existsSync(join(dirname(file),'.'+basename(file)+'.lock'))).toBe(false)
  })
 }
})
// Linux CI 也要覆盖只改大小写的同锁分支,同时保留本机文件系统的对照。
describe.each([...new Set([process.platform,'darwin','win32'])])('batch lock keys on %s',platform=>{
 const foldLocks=platform==='darwin'||platform==='win32'
 beforeEach(()=>{
  const original=Object.getOwnPropertyDescriptor(process,'platform')!
  Object.defineProperty(process,'platform',{value:platform})
  return ()=>{Object.defineProperty(process,'platform',original)}
 })
 it('locks each target once for a case-only table rename',async()=>{
  const from=join(home,'Tasks.db'),to=join(home,'tasks.db')
  writeFileSync(from,'table')
  await withContentWriteLock([from,to],home,()=>{
   expect(readdirSync(home).filter(name=>name.endsWith('.lock'))).toHaveLength(foldLocks?1:2)
   renameSync(from,to)
  })
  expect(readdirSync(home)).toEqual(['tasks.db'])
 },10000)
 it('locks memory directory aliases once per physical key',async()=>{
  const agents=join(home,'agents')
  mkdirSync(agents)
  const root=realpathSync.native(agents),dirs=['Writer','writer'].map(name=>join(root,name))
  for(const dir of dirs)mkdirSync(dir,{recursive:true})
  // native 可以保留传入的大小写,两个拼法仍指向同一把 .memory.lock。
  const native=realpathSync.native,lookup=vi.spyOn(realpathSync,'native').mockImplementation(p=>typeof p==='string'&&dirs.includes(p)?p:native(p))
  try{
   await withContentWriteLock(dirs.map(dir=>join(dir,'MEMORY.md')),home,()=>{
    expect(readdirSync(root).filter(name=>existsSync(join(root,name,'.memory.lock')))).toHaveLength(foldLocks?1:2)
   })
  }finally{lookup.mockRestore()}
 })
})
it('keeps the requested Human filename when native realpath returns different casing',async()=>{
 const human=join(home,'human')
 mkdirSync(human)
 const root=realpathSync.native(human),calendar=join(root,'CALENDAR.db'),native=realpathSync.native
 writeFileSync(calendar,'calendar')
 const lookup=vi.spyOn(realpathSync,'native').mockImplementation(p=>p===calendar?join(root,'Calendar.db'):native(p))
 try{
  await withContentWriteLock(calendar,home,()=>expect(existsSync(join(root,'.memory.lock'))).toBe(true))
 }finally{lookup.mockRestore()}
})
it('keeps the pages both devices added to one notebook, without a conflict copy',()=>{
 const book=(pages:string[])=>['---','forsion-notebook: 1','---','',...pages.map(p=>`![[${p}.excalidraw.md]]`),''].join('\n')
 const merged=mergeSyncContent('human/Library/课/生物.notebook.md',book(['a','b','mine']),book(['a','b']),book(['b','a','theirs']))!
 expect(merged.conflict).toBe(false)
 expect(merged.content.match(/\w+(?=\.excalidraw)/g)).toEqual(['b','mine','a','theirs']) // 新页跟在它原来的前一页(b)后面
 // 读不出的目录不按页合,走普通文本的规则
 expect(mergeSyncContent('human/Library/坏.notebook.md','x\n',null,'y\n')).toBeNull()
})
it('uses the real row merger for two independently edited calendars',()=>{
 const db=(ids:string[])=>JSON.stringify({version:2,name:'Calendar',columns:[{id:'n',name:'Name',type:'text'}],rows:ids.map(id=>({id,cells:{n:id}}))})
 const result=mergeSyncContent('human/CALENDAR.db',db(['base','E']),db(['base']),db(['base','F']))!
 expect(result.conflict).toBe(false);expect(JSON.parse(result.content).rows.map((r:any)=>r.id).sort()).toEqual(['E','F','base'])
})
it('settings files that follow the account: the new sync gets the same no-copy rule as the engine sync, and writes under the human folder lock',async()=>{
 const db=(items:Record<string,string>)=>JSON.stringify({version:2,name:'calendar-settings',columns:[{id:'k',name:'key',type:'text'},{id:'v',name:'value',type:'text'}],rows:Object.entries(items).map(([k,v])=>({id:'s-'+k,cells:{k,v}}))})
 const items=(text:string)=>Object.fromEntries(JSON.parse(text).rows.map((r:any)=>[r.cells.k,r.cells.v]))
 // 第一次见面:并集,同一行云端赢,不报冲突(报了 Extend 就会存副本)
 const first=mergeSyncContent('human/Settings/calendar.db',db({shared:'local',mine:'1'}),null,db({shared:'cloud',theirs:'1'}))!
 expect(first.conflict).toBe(false);expect(items(first.content)).toEqual({shared:'cloud',theirs:'1',mine:'1'})
 // 有基线:一边删另一边没动 = 删;两边都改 = 云端
 const base=db({a:'0',gone:'x'}),merged=mergeSyncContent('human/Settings/calendar.db',db({a:'local'}),base,db({a:'cloud',gone:'x'}))!
 expect(merged.conflict).toBe(false);expect(items(merged.content)).toEqual({a:'cloud'})
 // 这台改了、云端删了 = 云端那份(删);这台空了(合法的空库)= 这台删了这些行,基线照用
 expect(items(mergeSyncContent('human/Settings/calendar.db',db({a:'1',r:'edited'}),db({a:'1',r:'0'}),db({a:'1'}))!.content)).toEqual({a:'1'})
 const empty=JSON.stringify({version:2,name:'calendar-settings',columns:[],rows:[]})
 expect(items(mergeSyncContent('human/Settings/calendar.db',empty,db({r:'1'}),db({r:'1',s:'2'}))!.content)).toEqual({s:'2'})
 // 宿主把同一份契约规则递给新同步,并声明它(Extend 只认这个声明才碰这个族;老宿主没有这个成员)
 expect(CONTENT_MERGE_FAMILIES).toContain('settings')
 expect(CONTENT_SETTINGS_PARTITION).toBe('account')
 expect(mergeSyncContent('human/Settings/calendar.db',db({x:'1'}),db({x:'0'}),db({y:'2'}))).toEqual(mergeSettingsDb(db({x:'1'}),db({x:'0'}),db({y:'2'})))
 // 读不懂也有定论,不返回 null(返回 null Extend 同样会存副本)
 expect(mergeSyncContent('human/Settings/calendar.db','{ not json',null,db({a:'1'}))).toEqual({content:db({a:'1'}),conflict:false})
 // 旁边的默认日历照旧:同一行不一样 = 冲突
 expect(mergeSyncContent('human/CALENDAR.db',db({a:'1'}),null,db({a:'2'}))!.conflict).toBe(true)
 // 落盘和引擎的读写接口、旧同步同一把锁(human/.memory.lock)
 const dir = join(home, 'human')
 const physical = join(dir, '.account-settings', 'a'.repeat(32), 'calendar.db')
 mkdirSync(dir)
 writeFileSync(join(dir, '.memory.lock'), 'busy')
 let committed = false
 await expect(withContentWriteLock(physical, home, () => { committed = true })).rejects.toThrow('locked')
 expect(committed).toBe(false)
 rmSync(join(dir, '.memory.lock'))
 await withContentWriteLock(physical, home, () => { committed = true })
 expect(committed).toBe(true)
})
it('attaches the partition key only to a baseline read from that account partition', async () => {
  const origin = 'https://cloud.example.test/gateway'
  const make = (account: string, seq: number) => {
    const accountKey = createHash('sha256').update(account).digest('hex').slice(0, 32)
    const dir = join(home, 'human', '.account-settings', accountKey)
    const base = `settings-${seq}`
    const entry = { seq, hash: createHash('sha256').update(base).digest('hex'), base }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.cloudsync-settings.json'), JSON.stringify({ files: { 'Settings/calendar.db': entry } }))
    return { ...entry, pending: false, accountKey }
  }
  const a = `${origin}::account-a`, b = `${origin}::account-b`
  const baselineA = make(a, 4)
  const baselineB = make(b, 7)
  let active: string | null = b
  const { baseline }: NonNullable<NonNullable<CloudHost['contentSync']>['agentFiles']> = agentContentHooks(home, () => active)
  const path = 'human/Settings/calendar.db'
  expect((await baseline(path))?.accountKey).toBe(baselineB.accountKey)
  expect(await baseline(path)).toEqual(baselineB)
  active = a
  expect(await baseline(path)).toEqual(baselineA)
  active = `${origin}::account-c`
  const calendar = { seq: 3, hash: 'c'.repeat(64) }
  writeFileSync(join(home, 'human', `.cloudsync-${cloudAccountScope(origin, 'account-c')}.json`),
    JSON.stringify({ files: { 'Settings/calendar.db': baselineA, 'CALENDAR.db': calendar } }))
  expect(await baseline('human/CALENDAR.db')).toEqual({ ...calendar, pending: false })
  expect(await baseline(path)).toBeNull()
  active = null
  expect(await baseline(path)).toBeNull()
})
it('new sync merges widget records by rows and never guesses a matching column',()=>{
 const db=(id:string,field:string)=>JSON.stringify({version:2,name:'Ledger',columns:[{id:field,name:field,type:'text'}],rows:[{id,cells:{[field]:id}}]})
 const result=mergeSyncContent('agents/xyra/WidgetData/w_1/data.db',db('E','place'),null,db('F','mood'))!
 expect(result.conflict).toBe(false);expect(JSON.parse(result.content).rows.map((r:any)=>r.cells)).toEqual([{mood:'F'},{place:'E'}])
})

describe('agent files on the new sync use the same rules and memory repository as the engine sync',()=>{
 it('merges agent memory by facts and drops what this device forgot',()=>{
  const repo=createMemoryRepository(join(home,'agents','xyra'));repo.add('- 养了一只猫');repo.add('- 住在伦敦')
  const cat=repo.snapshot().entries.find(e=>e.content.includes('猫'))!;repo.forget(cat.id)
  // 第一次见面(换引擎没带基线):并集,但这台忘掉的那条不从对方那份回来
  const merged=mergeSyncContent('agents/xyra/MEMORY.md','- 住在伦敦\n',null,'- 养了一只猫\n- 喜欢简短回复\n',home)!
  expect(merged.conflict).toBe(false);expect(merged.content).toContain('住在伦敦');expect(merged.content).toContain('喜欢简短回复');expect(merged.content).not.toContain('猫')
  // 有基线:两台各记一条,不出副本
  expect(mergeSyncContent('agents/xyra/MEMORY.md','- a\n- mac\n','- a\n','- a\n- win\n')).toEqual({content:'- a\n- mac\n- win\n',conflict:false})
 })
 it('a restoration beats an older forget of the same fact when filtering a merge',()=>{
  const dir=join(home,'agents','xyra'),repo=createMemoryRepository(dir);repo.add('- 养了一只猫');repo.forget(repo.snapshot().entries[0].id)
  const forgotten=repo.snapshot().tombstones[0]
  // 仓库里那条后来恢复了(时间 200),盘上的投影还停在「100 忘掉」:不能拿旧的那条把恢复的事实滤掉
  const state=JSON.parse(readFileSync(join(dir,'.memory-state.json'),'utf8'));state.tombstones=[{...forgotten,forgottenAt:100,restoredAt:200}]
  writeFileSync(join(dir,'.memory-state.json'),JSON.stringify(state));writeFileSync(join(dir,'.memory-tombstones.json'),serializeTombstones([{...forgotten,forgottenAt:100}]))
  expect(mergeSyncContent('agents/xyra/MEMORY.md','- a\n- 养了一只猫\n','- a\n','- a\n- win\n',home)!.content).toContain('养了一只猫')
 })
 it('prepare projects local forgets for upload, and the engine takes the downloaded ones in on its next read',async()=>{
  const dir=join(home,'agents','xyra'),repo=createMemoryRepository(dir);repo.add('- keep');repo.add('- gone');repo.add('- mine')
  const hooks=agentContentHooks(home,()=>null)
  repo.forget(repo.snapshot().entries.find(e=>e.content.includes('mine'))!.id);await hooks.prepare()
  expect(parseTombstones(readFileSync(join(dir,'.memory-tombstones.json'),'utf8'))!.map(t=>t.content)).toEqual(['- mine'])
  // 别的设备忘了「gone」:新同步把并好的投影落到盘上(这里直接写),引擎下次读记忆时并进仓库、记忆里那条跟着滤掉
  const other=createMemoryRepository(join(home,'agents','other'));other.add('- gone');other.forget(other.snapshot().entries[0].id)
  const both=mergeTombstoneLists(repo.snapshot().tombstones,other.snapshot().tombstones)
  writeFileSync(join(dir,'.memory-tombstones.json'),serializeTombstones(both))
  const after=repo.snapshot();expect(after.content).not.toContain('gone');expect(after.tombstones.length).toBe(2)
  // 并好之后再读、再 prepare:什么都不动(不重写投影、不涨版本)
  const before=readFileSync(join(dir,'.memory-tombstones.json'),'utf8');await hooks.prepare()
  expect(readFileSync(join(dir,'.memory-tombstones.json'),'utf8')).toBe(before);expect(repo.snapshot().version).toBe(after.version)
  // 坏掉的投影:不改写、也不当成「没有」
  writeFileSync(join(dir,'.memory-tombstones.json'),'{broken');await hooks.prepare();expect(readFileSync(join(dir,'.memory-tombstones.json'),'utf8')).toBe('{broken')
  expect(repo.snapshot().tombstones.length).toBe(2)
 })
 it('prepare never takes the memory lock',async()=>{
  const dir=join(home,'agents','quiet');const repo=createMemoryRepository(dir);repo.add('- a');repo.forget(repo.snapshot().entries[0].id)
  // 引擎正拿着锁记东西(remember 撞上锁不重试):投影照写,锁原样
  writeFileSync(join(dir,'.memory.lock'),'engine');const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  await agentContentHooks(home,()=>null).prepare();expect(warn).not.toHaveBeenCalled();expect(readFileSync(join(dir,'.memory.lock'),'utf8')).toBe('engine')
  expect(parseTombstones(readFileSync(join(dir,'.memory-tombstones.json'),'utf8'))!.length).toBe(1);warn.mockRestore();rmSync(join(dir,'.memory.lock'))
 })
 it('does not write MEMORY.md over a memory commit that stopped half way',async()=>{
  const dir=join(home,'agents','xyra'),repo=createMemoryRepository(dir);repo.add('- a')
  const state=JSON.parse(readFileSync(join(dir,'.memory-state.json'),'utf8'));writeFileSync(join(dir,'.memory-state.json'),JSON.stringify({...state,projectionPending:true}))
  let wrote=false;await expect(withContentWriteLock(join(dir,'MEMORY.md'),home,()=>{wrote=true})).rejects.toThrow('finishing a commit');expect(wrote).toBe(false)
  // 合并在上传之前:这时就拒,别拿盘上旧的那份合出来先传上云
  expect(()=>mergeSyncContent('agents/xyra/MEMORY.md','- a\n','- a\n','- a\n- b\n',home)).toThrow('finishing a commit')
  await withContentWriteLock(join(dir,'config.toml'),home,()=>{wrote=true});expect(wrote).toBe(true)
  writeFileSync(join(dir,'.memory-state.json'),JSON.stringify(state));wrote=false
  await withContentWriteLock(join(dir,'MEMORY.md'),home,()=>{wrote=true});expect(wrote).toBe(true)
 })
 it('reads the engine sync shadow of the same account as the first baseline',async()=>{
  const dir=join(home,'agents','christen');mkdirSync(dir,{recursive:true})
  const scope=cloudAccountScope('https://cloud.test/api','one'),base='- a\n',hash=createHash('sha256').update(base).digest('hex')
  writeFileSync(join(dir,`.cloudsync-${scope}.json`),JSON.stringify({files:{'MEMORY.md':{seq:4,hash,base},'config.toml':{seq:2,hash:'b'.repeat(64)},'SOUL.md':{seq:3,hash:'c'.repeat(64),pending:{push:['d'.repeat(64)]}}}}))
  const hooks=agentContentHooks(home,()=>'https://cloud.test/api::one')
  expect(await hooks.baseline('agents/christen/MEMORY.md')).toEqual({seq:4,hash,base,pending:false})
  expect(await hooks.baseline('agents/christen/config.toml')).toEqual({seq:2,hash:'b'.repeat(64),pending:false})
  expect((await hooks.baseline('agents/christen/SOUL.md'))?.pending).toBe(true)
  expect(await agentContentHooks(home,()=>'https://cloud.test/api::two').baseline('agents/christen/MEMORY.md')).toBe(null)
 })
})

describe('content sync ownership at the desktop host boundary', () => {
 const a = 'http://127.0.0.1:9/api::a'
 const b = 'http://127.0.0.1:9/api::b'
 const gate = () => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
 }

 function ownership() {
  let account = a
  const host = {
   accountId: () => account,
   ensureBackend: async () => {},
   backendStatus: () => ({ state: 'ready', url: 'http://127.0.0.1:9' }),
   engineToken: () => 'local-fixture',
   loadConfig: async () => ({ mode: 'managed' }),
   dataDir: () => home,
   stopSync: vi.fn(async () => {}),
   restartSync: vi.fn(async () => {}),
  }
  const fetchFixture = vi.fn<typeof fetch>(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetchFixture)
  return { host, fetchFixture, owner: contentSyncOwnership(host), switchAccount: () => { account = b } }
 }

 afterEach(() => vi.unstubAllGlobals())

 it('declares only the Human library for Extend sync', () => {
  const sync = createContentSyncHost({
   ...ownership().host, gate: createLegacyHumanGate(() => home), workspaceDir: () => home, trash: async () => {}, cutoverEngine: () => 'local',
  })
  expect(sync.libraryKinds).toEqual(['human'])
 })

 it('stale managed claim waits for startup but cannot claim the replacement account', async () => {
  const f = ownership(), startup = gate()
  f.host.ensureBackend = () => startup.wait
  const pending = f.owner.claim(true, a)
  f.switchAccount()
  startup.release()
  await expect(pending).rejects.toThrow('account_changed')
  expect(f.fetchFixture).not.toHaveBeenCalled()
  expect(f.host.stopSync).not.toHaveBeenCalled()
 })

 it('stale external claim cannot write an offline ownership record after reading mode', async () => {
  const f = ownership(), entered = gate(), resume = gate()
  f.host.backendStatus = () => ({ state: 'stopped', url: '' })
  f.host.loadConfig = async () => { entered.release(); await resume.wait; return { mode: 'external' } }
  const pending = f.owner.claim(true, a)
  await entered.wait
  f.switchAccount()
  resume.release()
  await expect(pending).rejects.toThrow('account_changed')
  expect(existsSync(join(home, 'agents/.cloudsync-default.json'))).toBe(false)
  expect(f.host.stopSync).not.toHaveBeenCalled()
 })

 it('sends the captured account for both managed operations and checks it after the reply', async () => {
  const f = ownership(), entered = gate(), resume = gate()
  await f.owner.claim(true)
  expect(JSON.parse(String(f.fetchFixture.mock.calls[0][1]?.body))).toEqual({ enabled: true, expectedAccount: a })
  f.fetchFixture.mockImplementationOnce(async () => { entered.release(); await resume.wait; return new Response('{}') })
  const pending = f.owner.changed(a)
  await entered.wait
  f.switchAccount()
  resume.release()
  await expect(pending).rejects.toThrow('account_changed')
  expect(JSON.parse(String(f.fetchFixture.mock.calls[1][1]?.body))).toEqual({ enabled: true, expectedAccount: a })
  await expect(f.owner.changed(a)).rejects.toThrow('account_changed')
  expect(f.fetchFixture).toHaveBeenCalledTimes(2)
 })

 it('keeps external ownership local and compatible when the caller omits an expected account', async () => {
  const f = ownership()
  f.host.backendStatus = () => ({ state: 'stopped', url: '' })
  f.host.loadConfig = async () => ({ mode: 'external' })
  await f.owner.claim(true)
  const scope = cloudAccountScope('http://127.0.0.1:9/api', 'a')
  const before = JSON.parse(readFileSync(join(home, 'agents/.cloudsync-default.json'), 'utf8'))
  expect(before.accounts[scope].owner).toBe('content')
  await f.owner.claim(false, a)
  expect(f.host.restartSync).toHaveBeenCalledOnce()
  expect(f.fetchFixture).not.toHaveBeenCalled()
 })
})
it('the host declares mirrorRetire { version: 1 } on CloudHost.contentSync (H3 final interface §1: without it Extend must not retire the mirror)',()=>{
 expect(MIRROR_RETIRE).toEqual({version:1})
 expect(Object.isFrozen(MIRROR_RETIRE)).toBe(true)
 const main=readFileSync(new URL('./main.ts',import.meta.url),'utf8')
 expect(main).toContain('contentSync: createContentSyncHost({')
 const block=readFileSync(new URL('./createContentSyncHost.ts',import.meta.url),'utf8')
 expect(block).toContain('recoverRowsCapabilities: { expectSettingsIdentity: true }')
 expect(block).toContain('recoverHumanRows(dataDir, accountId, o)')
 expect(block).toMatch(/\n\s+mirrorRetire: MIRROR_RETIRE,/)
 expect(block).toMatch(/ownership: contentSyncOwnershipV2\(\{[\s\S]*?\n\s+patchMirrorRetired: .*=> patchSyncOwnershipMirrorRetired\(/)
})

describe('card 3: the engine sync shadows read strictly for the new sync (shadowVersions)',()=>{
 const origin='https://cloud.example.test/gateway',account=`${origin}::account-a`,H='a'.repeat(64),G='b'.repeat(64)
 const scope=cloudAccountScope(origin,'account-a')
 const humanShadow=()=>join(home,'human',`.cloudsync-${scope}.json`)
 const partition=()=>join(home,'human','.account-settings',createHash('sha256').update(account).digest('hex').slice(0,32))
 const write=(file:string,body:unknown)=>{mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,typeof body==='string'?body:JSON.stringify(body))}
 const hooks=(id:string|null=account)=>agentContentHooks(home,()=>id)
 it('no shadows yet: both empty, nothing thrown',async()=>{
  expect(await hooks().shadowVersions(scope)).toEqual({human:{},settings:{},snapshot:{
   human:{file:humanShadow(),sha256:null},settings:{file:join(partition(),'.cloudsync-settings.json'),sha256:null}}})
 })
 it('reads only {seq, hash, pending} for the keys the engine used, keyed by logical path; old entries come back with nulls, not missing',async()=>{
  write(humanShadow(),{files:{
   'CALENDAR.db':{seq:4,hash:H,base:'{"rows":[]}',lastCloudMtimeMs:9},
   'MEMORY.md':{seq:2,hash:G,pending:{push:[H]}},
   'HUMAN.md':{hash:H},
   'WidgetData/w_1/data.db':{seq:0,hash:G},
   'Settings/calendar.db':{seq:9,hash:H},
   'Widgets/w_1.json':{seq:1,hash:H},
  }})
  write(join(partition(),'.cloudsync-settings.json'),{files:{'Settings/calendar.db':{seq:5,hash:G},'CALENDAR.db':{seq:1,hash:H}}})
  const r=await hooks().shadowVersions(scope)
  expect(r.human).toEqual({
   'human/CALENDAR.db':{seq:4,hash:H,pending:false},
   'human/MEMORY.md':{seq:2,hash:G,pending:true},
   'human/HUMAN.md':{seq:null,hash:H,pending:false},
   'human/WidgetData/w_1/data.db':{seq:0,hash:G,pending:false},
  })
  // 分区之前的旧账(human 那份里的 Settings/…)不回:设置只认分区那份
  expect(r.settings).toEqual({'human/Settings/calendar.db':{seq:5,hash:G,pending:false}})
  expect(r.snapshot.human.sha256).toBe(createHash('sha256').update(readFileSync(humanShadow())).digest('hex'))
  expect(r.snapshot.settings!.sha256).toBe(createHash('sha256').update(readFileSync(join(partition(),'.cloudsync-settings.json'))).digest('hex'))
  expect(JSON.stringify(r)).not.toContain('rows')
 })
 it('a damaged shadow throws a fixed code instead of reading as empty, and never half an answer',async()=>{
  for(const bad of ['', '{"files":', '{"files":{"CALENDAR.db":{"seq":"4"}}}', '{"files":[]}']){
   write(humanShadow(),bad)
   await expect(hooks().shadowVersions(scope)).rejects.toThrow('shadow_unreadable:human')
  }
  write(humanShadow(),{files:{'HUMAN.md':{seq:1,hash:H}}});mkdirSync(partition(),{recursive:true});writeFileSync(join(partition(),'.cloudsync-settings.json'),Buffer.from([0xff,0xfe]))
  await expect(hooks().shadowVersions(scope)).rejects.toThrow('shadow_unreadable:settings')
 })
 it('a symlink or a non-regular file on the way is unreadable, not missing',async()=>{
  const real=join(home,'elsewhere');mkdirSync(real,{recursive:true});writeFileSync(join(real,'s.json'),JSON.stringify({files:{}}))
  mkdirSync(join(home,'human'),{recursive:true});symlinkSync(join(real,'s.json'),humanShadow())
  await expect(hooks().shadowVersions(scope)).rejects.toThrow('shadow_unreadable:human')
  rmSync(humanShadow());mkdirSync(humanShadow())
  await expect(hooks().shadowVersions(scope)).rejects.toThrow('shadow_unreadable:human')
  rmSync(humanShadow(),{recursive:true});mkdirSync(join(home,'human','.account-settings'),{recursive:true});symlinkSync(real,partition())
  await expect(hooks().shadowVersions(scope)).rejects.toThrow('shadow_unreadable:settings')
 })
 it('the data root itself being a symlink is unreadable too, live or dangling (the engine refuses such a root)',async()=>{
  write(humanShadow(),{files:{'HUMAN.md':{seq:1,hash:H}}})
  const link=join(home,'..',`${home.split('/').pop()}-link`)
  try{
   symlinkSync(home,link)
   await expect(agentContentHooks(link,()=>account).shadowVersions(scope)).rejects.toThrow('shadow_unreadable:human')
   rmSync(link);symlinkSync(join(home,'gone'),link)
   await expect(agentContentHooks(link,()=>account).shadowVersions(scope)).rejects.toThrow('shadow_unreadable:human')
  }finally{rmSync(link,{force:true})}
 })
 it('an account id with :: in it still finds its own settings partition',async()=>{
  const odd=`${origin}::provider::alice`,oddScope=cloudAccountScope(origin,'provider::alice')
  const dir=join(home,'human','.account-settings',createHash('sha256').update(odd).digest('hex').slice(0,32))
  write(join(dir,'.cloudsync-settings.json'),{files:{'Settings/calendar.db':{seq:3,hash:G}}})
  expect((await agentContentHooks(home,()=>odd).shadowVersions(oddScope)).settings).toEqual({'human/Settings/calendar.db':{seq:3,hash:G,pending:false}})
 })
 it('another account\'s scope reads its human shadow for root ownership, but never a settings partition; a bad scope is refused',async()=>{
  const other=cloudAccountScope(origin,'account-b')
  write(join(home,'human',`.cloudsync-${other}.json`),{files:{'CALENDAR.db':{seq:1,hash:H}}})
  write(join(partition(),'.cloudsync-settings.json'),{files:{'Settings/calendar.db':{seq:5,hash:G}}})
  const r=await hooks().shadowVersions(other)
  expect(r.human).toEqual({'human/CALENDAR.db':{seq:1,hash:H,pending:false}})
  expect(r.settings).toBeNull();expect(r.snapshot.settings).toBeNull()
  // 登出 / 换了账号:这个 scope 不再是当前账号,设置分区一样不读
  expect((await hooks(null).shadowVersions(scope)).settings).toBeNull()
  expect((await hooks(`${origin}::account-b`).shadowVersions(scope)).settings).toBeNull()
  for(const bad of ['../x','default',scope.toUpperCase(),scope+'0',''])await expect(hooks().shadowVersions(bad)).rejects.toThrow('invalid_scope')
 })
})

describe('card 3: host seams for the Human library (humanConsent, recoverRows, merge details, widget purge intents; 12-09)',()=>{
 const origin='https://cloud.example.test/gateway',account=`${origin}::account-a`
 const scope=cloudAccountScope(origin,'account-a')
 const hooks=(id:string|null=account)=>agentContentHooks(home,()=>id)
 const agent=(slug:string,config=true)=>{mkdirSync(join(home,'agents',slug),{recursive:true});if(config)writeFileSync(join(home,'agents',slug,'config.toml'),'name = "x"\n')}
 /** 引擎自己怎么判「B 在同步我的资料」:列得出来的 Agent(有 config.toml、不是只在本机的)里,有一个 human 区的许可既 enabled 又 shared。 */
 const engineShared=(slugs:string[])=>slugs.filter(s=>existsSync(join(home,'agents',s,'config.toml'))).some(s=>{const p=agentSyncPermission(s,scope,'human');return p.enabled&&p.shared})
 it('reads the same consent the engine acts on, for every way the engine setters can leave it',async()=>{
  const slugs=['xyra','writer','reader']
  const check=async(master:boolean|null)=>{const r=await hooks().humanConsent(scope);expect(r).toEqual({master,agentShared:engineShared(slugs)});return r.agentShared}
  expect(await check(null)).toBe(false) // nothing set
  agent('xyra',false);agent('writer');agent('reader')
  setAgentSyncDefault(scope,true)
  expect(await check(true)).toBe(false) // the default agent has no config.toml: the engine does not list it
  agent('xyra')
  expect(await check(true)).toBe(true) // master on, default agent never set on its own: shares
  setAgentSyncPermission('xyra',scope,true,false)
  expect(await check(true)).toBe(false) // set on its own without sharing
  setAgentSyncPermission('writer',scope,true,true)
  expect(await check(true)).toBe(true)
  setAgentSyncDefault(scope,false) // writer becomes follow:true
  expect(await check(false)).toBe(false)
  setAgentSyncDefault(scope,true)
  expect(await check(true)).toBe(true) // follow comes back with the master
  setAgentSyncDefault(scope,false);setAgentSyncPermission('reader',scope,true,true)
  expect(await check(false)).toBe(true) // master off, one agent shares on its own (D5)
  writeFileSync(join(home,'agents','reader','.cloudsync-accounts.json'),JSON.stringify({accounts:{[scope]:{enabled:false,shared:true,revision:9}}}))
  expect(await check(false)).toBe(false) // shared without enabled: the engine refuses to capture it
 })
 it('reads the stored values, not the owner bit: after the handover the reading does not change',async()=>{
  agent('writer');setAgentSyncDefault(scope,false);setAgentSyncPermission('writer',scope,true,true)
  const before=await hooks().humanConsent(scope)
  setContentSyncOwnership(scope,{human:true},{abort:false})
  expect(agentSyncPermission('writer',scope,'human').shared).toBe(false) // the engine now reads it as off
  expect(await hooks().humanConsent(scope)).toEqual(before)
  expect(before).toEqual({master:false,agentShared:true})
 })
 it('skips local-only folders and non-agent entries, like the engine',async()=>{
  setAgentSyncDefault(scope,false)
  for(const slug of ['muse','historian-abc','xyra-standin-wechat','general-assistant']){agent(slug);writeFileSync(join(home,'agents',slug,'.cloudsync-accounts.json'),JSON.stringify({accounts:{[scope]:{enabled:true,shared:true,revision:1}}}))}
  writeFileSync(join(home,'agents','notes.txt'),'x')
  expect(await hooks().humanConsent(scope)).toEqual({master:false,agentShared:false}) // a retired built-in is not listed by the engine either (Codex review)
 })
 it('follows a linked config.toml but skips a linked agent directory',async()=>{
  agent('writer',false);setAgentSyncDefault(scope,false);setAgentSyncPermission('writer',scope,true,true)
  const dir=join(home,'agents','writer'),config=join(home,'config.toml')
  symlinkSync(config,join(dir,'config.toml'),'file')
  expect((await hooks().humanConsent(scope)).agentShared).toBe(false) // dangling
  writeFileSync(config,'name = "writer"\n')
  expect(engineShared(['writer'])).toBe(true)
  expect(await hooks().humanConsent(scope)).toEqual({master:false,agentShared:true})
  renameSync(dir,join(home,'moved'))
  symlinkSync(join(home,'moved'),dir,'junction')
  expect((await hooks().humanConsent(scope)).agentShared).toBe(false)
 })
 it('unreadable: the master file always throws; an agent file throws unless the master already says on',async()=>{
  agent('xyra');agent('writer')
  writeFileSync(join(home,'agents','writer','.cloudsync-accounts.json'),'{not json')
  await expect(hooks().humanConsent(scope)).rejects.toThrow('consent_unreadable') // master never set: writer could be the one that consents
  setAgentSyncDefault(scope,false)
  await expect(hooks().humanConsent(scope)).rejects.toThrow('consent_unreadable')
  setAgentSyncDefault(scope,true)
  expect(await hooks().humanConsent(scope)).toEqual({master:true,agentShared:true}) // the default agent already consents
  setAgentSyncDefault(scope,false) // (before the bad file: the engine's "off" rewrites truthy entries)
  writeFileSync(join(home,'agents','writer','.cloudsync-accounts.json'),JSON.stringify({accounts:{[scope]:{enabled:'yes'}}}))
  await expect(hooks().humanConsent(scope)).rejects.toThrow('consent_unreadable') // wrong shape counts as unreadable
  writeFileSync(join(home,'agents','.cloudsync-default.json'),'')
  await expect(hooks().humanConsent(scope)).rejects.toThrow('consent_unreadable') // zero bytes is not "never set"
  writeFileSync(join(home,'agents','.cloudsync-default.json'),JSON.stringify({accounts:{[scope]:{enabled:1}}}))
  await expect(hooks().humanConsent(scope)).rejects.toThrow('consent_unreadable')
  for(const bad of ['default','',scope.toUpperCase()])await expect(hooks().humanConsent(bad)).rejects.toThrow('invalid_scope')
 })

 const cal=(rows:Array<{id:string;cells?:Record<string,unknown>;body?:string}>,columns=['n','t'])=>({version:2,name:'Calendar',columns:columns.map(id=>({id,name:id,type:'text'})),rows})
 const calFile=()=>join(home,'human','CALENDAR.db')
 const put=(file:string,db:unknown)=>{mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,JSON.stringify(db))}
 const read=(file:string)=>JSON.parse(readFileSync(file,'utf8'))
 const cell=(row:string,column:string,ours:unknown,result:unknown):HumanLost=>({kind:'cell',row,column,reason:'conflict',
  ours:ours===undefined?{present:false}:{present:true,value:ours},result:result===undefined?{present:false}:{present:true,value:result}})
 it('puts back only the cells the merge replaced, leaves rows added since on both sides alone, never deletes a row (D8)',async()=>{
  put(calFile(),cal([{id:'a',cells:{n:'cloud title',t:'9:00'}},{id:'d',cells:{n:'from the web'}},{id:'e',cells:{n:'added here'}}]))
  const r=await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',account,lost:[cell('a','n','my title','cloud title')]})
  expect(r).toEqual({restored:1,skipped:0})
  const db=read(calFile())
  expect(db.rows.map((x:any)=>x.id)).toEqual(['a','d','e'])
  expect(db.rows[0].cells).toEqual({n:'my title',t:'9:00'})
 })
 it('skips a cell that changed after the merge, a row deleted since, a column deleted since, and whole-row entries',async()=>{
  put(calFile(),cal([{id:'a',cells:{n:'edited again',t:'9:00'}},{id:'b',cells:{n:'x',t:'cloud t'}}],['n']))
  const before=readFileSync(calFile(),'utf8')
  const r=await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[
   cell('a','n','mine','cloud title'), // changed since
   cell('gone','n','mine','cloud'),     // row deleted since: not brought back
   cell('b','t','mine','cloud t'),      // column t deleted since
   {kind:'row',row:'z',column:null,ours:{present:false},result:{present:true,value:{n:'kept'}},reason:'conflict',oursIntent:'deleted'},
  ]})
  expect(r).toEqual({restored:0,skipped:4})
  expect(readFileSync(calFile(),'utf8')).toBe(before) // nothing to put back: the file is not rewritten
  expect(read(calFile()).rows.map((x:any)=>x.id)).toEqual(['a','b'])
 })
 it('a cell the merge filled in is cleared again; row keys (body) go back too; id and cells are never touched',async()=>{
  put(calFile(),cal([{id:'a',cells:{n:'t',t:'cloud time'},body:'cloud body'}]))
  const r=await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[
   cell('a','t',undefined,'cloud time'),
   {kind:'field',row:'a',column:'body',ours:{present:true,value:'my body'},result:{present:true,value:'cloud body'},reason:'conflict'},
   {kind:'field',row:'a',column:'id',ours:{present:true,value:'b'},result:{present:true,value:'a'},reason:'conflict'},
  ]})
  expect(r).toEqual({restored:2,skipped:1})
  expect(read(calFile()).rows).toEqual([{id:'a',cells:{n:'t'},body:'my body'}])
 })
 it('values compare by content, not key order; null and missing are the same',async()=>{
  put(calFile(),cal([{id:'a',cells:{n:{b:1,a:2},t:null}}]))
  const r=await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[cell('a','n','mine',{a:2,b:1}),cell('a','t','x',undefined)]})
  expect(r).toEqual({restored:2,skipped:0})
  expect(read(calFile()).rows[0].cells).toEqual({n:'mine',t:'x'})
 })
 it.each(['cell','field'] as const)('persists a missing __proto__ %s as an own key exactly once',async(kind)=>{
  put(calFile(),cal([{id:'a',cells:{}}],['__proto__']))
  const original={title:'original'}
  const request={path:'human/CALENDAR.db',lost:[{...cell('a','__proto__',original,undefined),kind}]}
  expect(await recoverHumanRows(home,()=>account,request)).toEqual({restored:1,skipped:0})
  const row=read(calFile()).rows[0], saved=kind==='cell'?row.cells:row
  expect(Object.hasOwn(saved,'__proto__')).toBe(true)
  expect(saved.__proto__).toEqual(original)
  expect(await recoverHumanRows(home,()=>account,request)).toEqual({restored:0,skipped:1})
 })
 const setting=()=>{
  const dir=join(home,'human','.account-settings',createHash('sha256').update(account).digest('hex').slice(0,32))
  const file=join(dir,'calendar.db'), db=cal([{id:'s',cells:{n:'cloud'}}])
  put(file,db)
  const {dev,ino,birthtimeMs}=lstatSync(dir)
  return {dir,file,db,request:{path:'human/Settings/calendar.db',account,expectSettingsIdentity:{dev,ino,birthtimeMs},lost:[cell('s','n','mine','cloud')]}}
 }
 it('does not commit into a partition replaced immediately before temporary creation', async () => {
  const { file, dir, db, request } = setting()
  const replacement = cal([{ id: 's', cells: { n: 'replacement' } }])
  mutation.beforeTemp = () => {
   mutation.beforeTemp = undefined
   renameSync(dir, dir + '-backup')
   put(file, replacement)
  }
  const result = await recoverHumanRows(home, () => account, request).catch((err: Error) => err.message)
  expect(read(file)).toEqual(replacement)
  expect(read(join(dir + '-backup', 'calendar.db'))).toEqual(db)
  expect(result).toBe('settings_changed')
  expect(readdirSync(dir)).toEqual(['calendar.db'])
  expect(readdirSync(dir + '-backup')).toEqual(['calendar.db'])
 })
 it('keeps the temporary file in the pinned directory if a backup swaps it after the write', async () => {
  const { file, dir, db, request } = setting()
  const replacement = cal([{ id: 's', cells: { n: 'different' } }])
  mutation.afterWrite = () => {
   mutation.afterWrite = undefined
   renameSync(dir, dir + '-backup')
   put(file, replacement)
  }
  const result = await recoverHumanRows(home, () => account, request).catch((err: Error) => err.message)
  expect(result).toBe('settings_changed')
  // A Windows handle without delete sharing may have denied the swap itself.
  if (process.platform === 'win32' && !existsSync(dir + '-backup')) {
   expect(read(file)).toEqual(db)
  } else {
   expect(read(file)).toEqual(replacement)
   expect(read(join(dir + '-backup', 'calendar.db'))).toEqual(db)
   expect(readdirSync(dir + '-backup')).toEqual(['calendar.db'])
  }
  expect(readdirSync(dir)).toEqual(['calendar.db'])
 })
 it('rechecks the account after writing the temporary file and before publishing', async () => {
  const { file, db, request } = setting()
  let owner = account
  mutation.afterWrite = () => { owner = 'other' }
  await expect(recoverHumanRows(home, () => owner, request)).rejects.toThrow('account_changed')
  expect(read(file)).toEqual(db)
  expect(readdirSync(dirname(file))).toEqual(['calendar.db'])
 })
 it('refuses a replaced settings partition under the write lock even when the database matches',async()=>{
  const {dir,file,db,request}=setting()
  const current=()=>{
   if(existsSync(join(home,'human','.memory.lock'))&& !existsSync(dir+'-old')){
    renameSync(dir,dir+'-old')
    put(file,db)
   }
   return account
  }
  const result=await recoverHumanRows(home,current,request).catch((e:Error)=>e.message)
  expect(read(file)).toEqual(db)
  expect(read(join(dir+'-old','calendar.db'))).toEqual(db)
  expect(result).toBe('settings_changed')
 })
 it('checks the original account, live root and target inside the lock',async()=>{
  const {file,db,request}=setting()
  const locked=()=>existsSync(join(home,'human','.memory.lock'))
  await expect(recoverHumanRows(home,()=>locked()?'other':account,request)).rejects.toThrow('account_changed')
  await expect(recoverHumanRows(()=>locked()?join(home,'other'):home,()=>account,request)).rejects.toThrow('settings_changed')
  await expect(recoverHumanRows(home,()=>{if(locked())request.path='human/Settings/other.db';return account},request)).rejects.toThrow('settings_changed')
  expect(read(file)).toEqual(db)
 })
 it('requires a verifiable original settings identity and rejects aliases',async()=>{
  const {file,dir,db,request}=setting()
  const id=request.expectSettingsIdentity
  for(const expectSettingsIdentity of [undefined,{...id,ino:0},{...id,dev:id.dev+1},{...id,birthtimeMs:id.birthtimeMs+1},{...id,volumeId:'unknown'}]){
   await expect(recoverHumanRows(home,()=>account,{...request,expectSettingsIdentity})).rejects.toThrow('settings_changed')
  }
  renameSync(dir,dir+'-old')
  symlinkSync(dir+'-old',dir,'junction')
  await expect(recoverHumanRows(home,()=>account,request)).rejects.toThrow('settings_changed')
  expect(read(file)).toEqual(db)
 })
 it('settings go back to the current account partition; another account, no account, or a path outside human/ is refused',async()=>{
  const part=join(home,'human','.account-settings',createHash('sha256').update(account).digest('hex').slice(0,32),'calendar.db')
  put(part,cal([{id:'s',cells:{n:'cloud'}}]))
  expect(await recoverHumanRows(home,()=>account,{path:'human/Settings/calendar.db',account,expectSettingsIdentity:lstatSync(dirname(part)),lost:[cell('s','n','mine','cloud')]})).toEqual({restored:1,skipped:0})
  expect(read(part).rows[0].cells.n).toBe('mine')
  expect(existsSync(join(home,'human','Settings'))).toBe(false) // not the flat legacy folder
  await expect(recoverHumanRows(home,()=>account,{path:'human/Settings/calendar.db',account:`${origin}::account-b`,lost:[]})).rejects.toThrow('account_changed')
  await expect(recoverHumanRows(home,()=>null,{path:'human/Settings/calendar.db',lost:[]})).rejects.toThrow('account_changed')
  for(const path of ['human/MEMORY.md','human/../agents/x/CALENDAR.db','agents/xyra/CALENDAR.db','human/WidgetData/../CALENDAR.db'])
   await expect(recoverHumanRows(home,()=>account,{path,lost:[]})).rejects.toThrow('unsupported_path')
  await expect(recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[{kind:'cell',row:'a'} as any]})).rejects.toThrow('invalid_lost')
 })
 it('a widget data file works the same; a missing file skips everything; an unreadable one throws and is left as is',async()=>{
  const w=join(home,'human','WidgetData','clock','data.db')
  put(w,cal([{id:'r',cells:{n:'cloud'}}]))
  expect(await recoverHumanRows(home,()=>account,{path:'human/WidgetData/clock/data.db',lost:[cell('r','n','mine','cloud')]})).toEqual({restored:1,skipped:0})
  expect(await recoverHumanRows(home,()=>account,{path:'human/WidgetData/other/data.db',lost:[cell('r','n','mine','cloud')]})).toEqual({restored:0,skipped:1})
  expect(existsSync(join(home,'human','WidgetData','other'))).toBe(false)
  mkdirSync(join(home,'human'),{recursive:true});writeFileSync(calFile(),'{broken')
  await expect(recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[cell('a','n','x','y')]})).rejects.toThrow('recover_unreadable')
  expect(readFileSync(calFile(),'utf8')).toBe('{broken')
 })
 it('duplicate row or column ids, inherited property names and already-restored cells (Codex review)',async()=>{
  put(calFile(),{version:2,name:'Calendar',columns:[{id:'n'},{id:'t'},{id:'t'},{id:'constructor'}],
   rows:[{id:'a',cells:{n:'cloud'}},{id:'a',cells:{n:'cloud'}},{id:'b',cells:{n:'mine',t:'x'}},{id:'c',cells:{}}]})
  const before=readFileSync(calFile(),'utf8')
  expect(await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[
   cell('a','n','mine','cloud'),  // two rows called a: which one?
   cell('b','t','y','x'),         // two columns called t
   cell('b','n','mine','mine'),   // the merge wrote what this computer had: nothing to put back, no rewrite
  ]})).toEqual({restored:0,skipped:3})
  expect(readFileSync(calFile(),'utf8')).toBe(before) // not rewritten
  expect(await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[cell('c','constructor','mine',undefined)]})).toEqual({restored:1,skipped:0})
  expect(read(calFile()).rows[3].cells).toEqual({constructor:'mine'})
 })
 it('no human/ folder yet: everything is skipped and nothing is created',async()=>{
  expect(await recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[cell('a','n','mine','cloud')]})).toEqual({restored:0,skipped:1})
  expect(existsSync(join(home,'human'))).toBe(false)
 })
 it('writes under the human/ lock: a held lock refuses and leaves the file as it was',async()=>{
  put(calFile(),cal([{id:'a',cells:{n:'cloud'}}]))
  writeFileSync(join(home,'human','.memory.lock'),'busy')
  await expect(recoverHumanRows(home,()=>account,{path:'human/CALENDAR.db',lost:[cell('a','n','mine','cloud')]})).rejects.toThrow('locked')
  expect(read(calFile()).rows[0].cells.n).toBe('cloud')
 })
 it('a cell merge of human/CALENDAR.db hands its details (conflicts, baseDropped) to the caller; text merges have none',()=>{
  const base=cal([{id:'a',cells:{n:'base'}}]),ours=cal([{id:'a',cells:{n:'mine'}}]),theirs=cal([{id:'a',cells:{n:'cloud'}}])
  const r=mergeSyncContent('human/CALENDAR.db',JSON.stringify(ours),JSON.stringify(base),JSON.stringify(theirs),home)!
  expect(r.details).toBeDefined()
  expect(r.details!.conflicts.length).toBeGreaterThan(0)
  expect(r.details!.baseDropped).toBeNull()
  expect(mergeSyncContent('human/HUMAN.md','a\n','a\n','a\nb\n',home)?.details).toBeUndefined()
 })
 it('widget purge intents: none yet is [], the engine file reads back, a broken one throws',async()=>{
  expect(await hooks().widgetPurgeIntents()).toEqual([])
  mkdirSync(join(home,'human'),{recursive:true})
  writeFileSync(join(home,'human',WIDGET_PURGE_INTENTS),serializeWidgetPurgeIntents([{id:'WidgetData/clock',at:5}]))
  expect(await hooks().widgetPurgeIntents()).toEqual([{id:'WidgetData/clock',at:5}])
  writeFileSync(join(home,'human',WIDGET_PURGE_INTENTS),'')
  await expect(hooks().widgetPurgeIntents()).rejects.toThrow('widget_intents_unreadable')
 })
})
