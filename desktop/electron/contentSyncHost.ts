import { SETTINGS_ACCOUNT_PARTITION, SETTINGS_SYNC_SHADOW, settingsAccountKeyOf } from '../../tangu-agent/src/contracts/forsionAccount'
import { readFileSync,existsSync,mkdirSync,writeFileSync,renameSync,realpathSync,openSync,closeSync,unlinkSync,lstatSync,statSync,fstatSync,readdirSync,constants,type Stats } from 'node:fs'
import { commitSettingsRecovery } from './settingsRecoveryCommit'
import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { basename,dirname,isAbsolute,join,relative,sep } from 'node:path'
import { diff3Merge } from 'node-diff3'
import { isNotebookPath, mergeNotebooks } from '../shared/amadeus/notebook'
import { withDbLock } from './amadeus/fs/dbLock'
import { withTextWriteLock } from './amadeus/fs/vaultHandlers'
import { canonRoot,normalizeOwnershipRoots } from './legacySyncOwnership'
import { realPathLoose } from './pathOverlap'
import { hasUnlocatedReservation, overlapsReserved, sameReservedDirectory, type ReservedRoot } from './pathOverlap' // not ./legacyCutoverRoots: that imports electron, and this module is bundled into the standalone Unit vault
import { mergeDbFile,type DbMergeDetails } from '../../tangu-agent/src/contracts/dbRowMerge'
import { mergeText3With,splitLogBlocks,mergeBlocks,mergeLogHeaders } from '../../tangu-agent/src/contracts/contentMerge'
import { isMemoryDetailPath } from '../../tangu-agent/src/contracts/memoryLayers'
import { contentOwnsOf,humanCutoverFence,withContentOwns,withLegacyContentOwner,type ContentOwns } from '../../tangu-agent/src/contracts/contentSyncOwner'
import type { MirrorRetirementPatch, SyncOwnershipV2 } from './amadeus/settings'
import { defaultSyncOwnership } from './amadeus/cloudSeam'
import { parseSyncShadow,syncShadowVersionOf,humanShadowKeyUsed,type SyncShadowVersion } from '../../tangu-agent/src/contracts/agentSyncShadow'
import { HUMAN_LIBRARY_MARKER,parseHumanLibraryMarker,serializeHumanLibraryMarker,parseWidgetPurgeIntents,WIDGET_PURGE_INTENTS,type WidgetPurgeIntent } from '../../tangu-agent/src/contracts/humanLibrary'
import { RETIRED_BUILTIN_AGENT_SLUGS,agentSlugLocalOnly,dropForgottenFacts,mergeAgentSyncContent,isSettingsPath,isWidgetDataPath,mergeTombstoneLists,parseAgentContentPath,parseTombstones,sameTombstones,serializeTombstones,validAgentSyncSlug,MEMORY_TOMBSTONES,type WireTombstone } from '../../tangu-agent/src/contracts/agentSyncRules'
import type { TanguCaller } from './legacyCutoverHost'
const mergeText3=(ours:string,base:string,theirs:string)=>mergeText3With(ours,base,theirs,diff3Merge)
const sha256=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')

export { canonRoot,contentSyncOwned,contentSyncOwnedStrict } from './legacySyncOwnership'

let warnedHumanRoot=false
export function contentSyncRoots(workspace:string,memoryBase:string,vault?:string){
  const human=join(memoryBase,'human')
  // external 没有本机引擎初始化目录,托管引擎也可能还没启动。Extend 拿到根就会核目录身份。
  try{mkdirSync(human,{recursive:true,mode:0o700})}
  catch(error){
    // 仍返回完整根清单,由 Extend 核验各根。每次都重试,只记一次错误码。
    if(!warnedHumanRoot){
      warnedHumanRoot=true
      console.warn('[content-sync] Cannot create Human directory',(error as NodeJS.ErrnoException).code)
    }
  }
  return [{prefix:'',root:workspace},{prefix:'agents',root:join(memoryBase,'agents')},
    {prefix:'human',root:human},{prefix:'Amadeus',root:vault??join(workspace,'Amadeus')}]
}

/** 这个账号的按根认领读成什么:v2 = 有 syncOwnershipV2;none = 没有(走老的 .owned);unknown = 配置读不了。 */
export type OwnershipRead={kind:'v2';value:SyncOwnershipV2}|{kind:'none'}|{kind:'unknown'}
/** 宿主递给 Extend 旧在线引擎的 readConfig 遮罩(amadeus/ipc.ts)。磁盘上的配置一条不动,只改这份读数。
 *  - 读不了(unknown)或老的全局认领(.owned)= 整份遮掉:镜像停、条目同步一个不起(和第 2 步之前新同步开着时一样);
 *  - 有 syncOwnershipV2:只滤掉接手的那几个根,镜像照 mirror(keep = 照用户的开关;off = enabled:false,旧引擎全停);
 *    mirror:'keep' + mirrorRetired(第 3 步,H3 定稿第 1 节)= 只加 cloudSync.mirror:false,enabled 不动:条目、与我共享照跑,只停镜像;
 *  - 都没有:原样。 */
export function maskAmadeusConfig<T extends {cloudSync?:{enabled?:boolean;mirror?:boolean};entrySync?:Array<{vaultRoot:string}>}>(cfg:T,own:OwnershipRead,legacyOwned:boolean,reserved:readonly (string|ReservedRoot)[]=[]):T{
  if(own.kind==='unknown'||legacyOwned)return {...cfg,cloudSync:{...cfg.cloudSync,enabled:false},entrySync:[]}
  return reserved.length?dropReservedRoots(maskOwned(cfg,own),reserved):maskOwned(cfg,own)
}
/** Device registry Q (legacyCutoverRoots): reserved roots belong to ANY account's cutover, so the filter is account-agnostic.
 *  A row goes when it overlaps a reserved path or is (or sits in) a reserved directory by identity (moved / renamed / linked).
 *  Whole rows go; never `entries: []`. No such row = the same object back. */
function dropReservedRoots<T extends {entrySync?:Array<{vaultRoot:string}>}>(cfg:T,reserved:readonly (string|ReservedRoot)[]):T{
  const rows=cfg.entrySync
  const list=reserved.map(r=>typeof r==='string'?{root:r}:r)
  if(hasUnlocatedReservation(list))return rows?.length?{...cfg,entrySync:[]}:cfg
  const paths=list.map(r=>r.root)
  const hit=(root:string)=>overlapsReserved(root,paths)||sameReservedDirectory(root,list)
  if(!rows?.length)return cfg
  const kept=rows.filter(v=>!hit(v.vaultRoot))
  return kept.length===rows.length?cfg:{...cfg,entrySync:kept}
}
function maskOwned<T extends {cloudSync?:{enabled?:boolean;mirror?:boolean};entrySync?:Array<{vaultRoot:string}>}>(cfg:T,own:Exclude<OwnershipRead,{kind:'unknown'}>):T{
  if(own.kind==='none')return cfg
  const roots=new Set(own.value.entryRoots.map(canonRoot))
  const mirror=own.value.mirror==='off'?{cloudSync:{...cfg.cloudSync,enabled:false}}:own.value.mirrorRetired===true?{cloudSync:{...cfg.cloudSync,mirror:false}}:{}
  return {...cfg,...mirror,entrySync:(cfg.entrySync??[]).filter(v=>!roots.has(canonRoot(v.vaultRoot)))}
}
/** 宿主递给旧引擎的 readConfig 由这些读拼成(amadeus/ipc.ts 只调 readMaskedAmadeusConfig)。 */
export interface MaskedConfigReads<T> {
  /** 宽松读(settings.readConfig)。 */
  readConfig():Promise<T>
  /** 上面那份宽松读的底稿来自一次读失败(缓存成了 {},看着像「什么都没配」)。 */
  looseReadFailed():boolean
  /** syncOwnershipV2 严格读:读不了 / 形状不对就抛。 */
  readV2(account:string|null):Promise<SyncOwnershipV2|null>
  /** 老的全局认领(新同步状态文件的 .owned)严格读:没有文件 = false,读不了 / 坏了就抛。 */
  legacyOwned(account:string|null):boolean
  /** Device registry Q roots (all accounts), with directory identities when Q has them. null / absent = no Q file;
   *  throws = unreadable ⇒ unknown ⇒ full mask. */
  reservedRoots?():readonly (string|ReservedRoot)[]|null
}
const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)
/** 旧引擎读得动的账号配置:cloudSync 是对象(enabled 在的话是 boolean),entrySync 是一列带字符串 vaultRoot 和 entries 数组的根。 */
const maskableShape=(c:{cloudSync?:unknown;entrySync?:unknown}):boolean=>
  (c.cloudSync===undefined||isRecord(c.cloudSync)&&(c.cloudSync.enabled===undefined||typeof c.cloudSync.enabled==='boolean'))
  &&(c.entrySync===undefined||Array.isArray(c.entrySync)&&c.entrySync.every(v=>isRecord(v)&&typeof v.vaultRoot==='string'&&Array.isArray(v.entries)))
/** 旧引擎看到的配置(H3 清单第 6 件):遮罩依赖的读任何一样读不出 = unknown = 整份遮掉,旧引擎按「不知道」停着,
 *  不拿一份看着像「没认领 / 什么都没配」的读数照跑。这份读数只读,不写回。
 *  配置本身读不出(读抛错)或账号那几项形状不对,也给停机配置、不 reject(Codex 12b 一轮第 4 条):enabled:false 下旧引擎
 *  三种引擎都不起,engine.ts 里拿这份读数写回 deviceId / vaultId 的两处走不到;形状不对时本机那几项(lastVault / localVault)照带上。 */
export async function readMaskedAmadeusConfig<T extends {cloudAccountId?:string|null;cloudSync?:{enabled?:boolean};entrySync?:Array<{vaultRoot:string}>}>(reads:MaskedConfigReads<T>):Promise<T>{
  let cfg:T
  try{cfg=await reads.readConfig()}catch{return {cloudSync:{enabled:false},entrySync:[]} as unknown as T}
  if(!maskableShape(cfg))return {...cfg,cloudSync:{enabled:false},entrySync:[]}
  const account=cfg.cloudAccountId??null
  let own:OwnershipRead,legacy=false,reserved:readonly (string|ReservedRoot)[]=[]
  try{
    if(reads.looseReadFailed())throw Error('amadeus-config-unreadable')
    // Keep a live claim across the async read: the ledger can move after V2 was opened but before it returns.
    legacy=reads.legacyOwned(account)
    const v2=await reads.readV2(account)
    own=v2?{kind:'v2',value:v2}:{kind:'none'}
    legacy ||= reads.legacyOwned(account)
    // Read Q after the last await: a reservation landing during readV2 is still seen by this mask.
    reserved=reads.reservedRoots?.()??[]
  }catch{own={kind:'unknown'}}
  return maskAmadeusConfig(cfg,own,legacy,reserved)
}
/** 宿主对新同步(Forsion Extend contentSync)的能力声明:这些可选族 merge() 会按它们自己的规则合并(契约 agentSyncRules)。
 *  'settings' = 随账号走的设置文件 human/Settings/<name>.db 走 mergeSettingsDb(恒有结果、不出冲突副本、本机独有的行不丢)。
 *  Extend 走 npm 单独更新、会跑在老桌面上:只有看到这里列了某个族才碰它;老宿主的 contentSync 里没有这个成员 = 没声明 = 那个族整个不动。
 *  只增不改:哪天规则换了不兼容的写法,换一个新名字,别改旧名字的意思。 */
export const CONTENT_MERGE_FAMILIES:readonly string[]=Object.freeze(['settings'])
/** Physical account partitions are required in addition to the settings merge family. */
export const CONTENT_SETTINGS_PARTITION = 'account'
/** 宿主认 Ownership.mirrorRetired(只停镜像,H3 定稿第 1 节)的声明:CloudHost.contentSync.mirrorRetire。 */
export const MIRROR_RETIRE:Readonly<{version:1}>=Object.freeze({version:1})
/** 新同步两边都改了:agents/、human/ 走和旧同步同一份规则(contracts/agentSyncRules.ts);memoryBase 给了的话,
 *  Agent 的记忆(和记忆详情)合完再按本机墓碑滤一遍(第一次见面取并集时,别把这台忘掉的事实从对方那份带回来、再传上云)。
 *  details(卡三 §10.1,12-09 起递给 Extend):按格合的日历(human/CALENDAR.db、Agent 的 CALENDAR.db)带 conflicts + baseDropped,别的文件没有。 */
export function mergeSyncContent(path:string,ours:string,base:string|null,theirs:string,memoryBase?:string):{content:string;conflict:boolean;details?:DbMergeDetails}|null {
  // 笔记本目录一行一页:两边各自加页、排序在按行合并里会撞在一起,按页合才能都留下。排在最前:库也可能就是 human/Library
  if(isNotebookPath(path)){const content=mergeNotebooks(ours,base,theirs);if(content!==null)return {content,conflict:false}}
  const agent=parseAgentContentPath(path)
  if(agent){
    // 记忆仓库提交到一半:盘上那份 MEMORY.md 是旧的,照它合出来的会先传上云(落盘那道检查在上传之后)。这一轮先不合,调用方记错、下一轮再来
    if(memoryBase&&agent.rel==='MEMORY.md'&&(agent.area==='human'||agent.slug&&validAgentSyncSlug(agent.slug)))refuseMidCommit(agent.area==='human'?join(memoryBase,'human'):join(memoryBase,'agents',agent.slug!))
    // 画像(human/SOUL.md)和记忆详情(Library/memory/*.md)按条合 —— 合并器在契约里,和引擎的旧同步同一份(11-09 记忆分层)
    const merged=mergeAgentSyncContent(path,ours,base,theirs,{diff3:diff3Merge})
    if(!merged||!memoryBase||agent.area!=='agents'||!agent.slug||!(agent.rel==='MEMORY.md'||isMemoryDetailPath(agent.rel))||!validAgentSyncSlug(agent.slug))return merged
    const forgotten=localTombstones(join(memoryBase,'agents',agent.slug))
    return forgotten.length?{...merged,content:dropForgottenFacts(merged.content,forgotten,sha256)}:merged
  }
  if(path.toLowerCase().endsWith('.db'))return mergeDbFile(ours,base,theirs,{fieldColumns:/(^|\/)WidgetData\/[^/]+\/data\.db$/.test(path)})
  if(/\/LOG\/\d{4}-\d{2}-\d{2}\.md$/.test(path)){
    const a=splitLogBlocks(ours),b=splitLogBlocks(theirs),blocks=mergeBlocks(a.blocks,b.blocks).merged,header=mergeLogHeaders(a.header,b.header).header
    return {content:header.trimEnd()+'\n\n'+blocks.map(x=>x+'\n').join('\n'),conflict:false}
  }
  if(!/\.(md|txt|toml|json|yaml|yml|csv|html|xml|js|ts|py)$/i.test(path)||base===null)return null
  const content=mergeText3(ours,base,theirs);return content===null?null:{content,conflict:false}
}

// 只改大小写的重命名也只能拿一次锁。去重、排序用同一份键,实际开锁保留路径原样。
function sortedLockTargets(paths:string[]):string[]{
  const fold=process.platform==='darwin'||process.platform==='win32'
  const targets=new Map<string,string>()
  for(const p of paths)targets.set(fold?p.toLowerCase():p,p)
  return [...targets.keys()].sort().map(key=>targets.get(key)!)
}
function humanDatabase(rel:string):boolean{
  if(rel==='CALENDAR.db'||isWidgetDataPath(rel))return true
  const [partition,account,...tail]=rel.split('/')
  return partition===SETTINGS_ACCOUNT_PARTITION&&/^[a-f0-9]{32}$/.test(account)&&isSettingsPath('Settings/'+tail.join('/'))
}
export async function withContentWriteLock(abs:string|string[],memoryBase:string,commit:()=>void):Promise<void>{
  const paths=[...new Set(typeof abs==='string'?[abs]:abs)].sort()
  // Extend 传真实路径,本机数据目录可能走软链。未创建的分区也按已有前缀解链,同一目录只拿一次锁。
  const rawHuman=join(memoryBase,'human'),rawAgents=join(memoryBase,'agents')
  const human=realPathLoose(rawHuman)??rawHuman,agents=realPathLoose(rawAgents)??rawAgents
  const memoryRoots:string[]=[],projections=new Set<string>(),databases:string[]=[]
  function inside(root:string,file:string){
    const rel=relative(root,file)
    return isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)?undefined:rel
  }
  for(const p of paths){
    // 和 dbLockPath 一样只解目录,保留写入名(Windows 解整个文件会改掉 CALENDAR.db 的大小写)。
    const physical=join(realPathLoose(dirname(p))??dirname(p),basename(p))
    const rel=(inside(human,p)??inside(rawHuman,p)??inside(human,physical))?.split(sep).join('/')
    // Human 下的目录移动也要锁。空串是根本身,父库改名会把锁文件一起搬走,不能在里面建锁。
    if(rel){
      memoryRoots.push(human)
      if(rel==='MEMORY.md')projections.add(human)
      // human 可能链接到智库,普通表还要和编辑器共用逐文件锁。
      if(/\.db$/i.test(p)&&!humanDatabase(rel))databases.push(physical)
      continue
    }
    const [slug,...rest]=(inside(agents,physical)??inside(rawAgents,p)??'').split(sep)
    const base=slug&&join(agents,slug)
    if(base&&existsSync(base)){
      const key=realPathLoose(base)??base
      memoryRoots.push(key)
      if(rest.join(sep)==='MEMORY.md')projections.add(key)
    }else if(/\.db$/i.test(p))databases.push(physical)
  }
  // 混合批次统一先拿文本锁,再按物理路径排序拿表锁,最后按目录排序拿记忆锁(引擎旧日历镜像也先表后记忆)。
  const tables=sortedLockTargets(databases),bases=sortedLockTargets(memoryRoots)
  // 记忆仓库提交到一半断了(状态写了、MEMORY.md 还没换):这时盘上那份是旧的,照它合出来的写下去,引擎下次读会判成要人工恢复。
  // 先不写,等引擎自己补完那半(它下次读记忆时就补),下一轮重读重合
  const memory=()=>bases.reduceRight<()=>void>((next,base)=>()=>withContentMemoryLock(base,next),()=>{for(const base of projections)refuseMidCommit(base);commit()})()
  const db=()=>tables.reduceRight<()=>Promise<void>>((next,p)=>()=>withDbLock(p,next),async()=>memory())()
  await withTextWriteLock(paths,db)
}

/** 卡三 §5 / §10.1:合并换掉的一格。present:false = 那格没有值(undefined 与 null 同口径)。 */
export type HumanCell={present:false}|{present:true;value:unknown}
export interface HumanLost{kind:'cell'|'field'|'row';row:string;column:string|null;ours:HumanCell;result:HumanCell;reason:'conflict'|'first-contact';oursIntent?:'deleted'}
/** 键序无关的比较(和 dbRowMerge 的 canon 同一口径)。 */
function canonJson(v:unknown):string{
  if(Array.isArray(v))return `[${v.map(canonJson).join(',')}]`
  if(isRecord(v))return `{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonJson(v[k])}`).join(',')}}`
  return v===undefined?'undefined':JSON.stringify(v)
}
const cellNow=(v:unknown):HumanCell=>v===undefined||v===null?{present:false}:{present:true,value:v}
/** 只认自己的属性(列 id 叫 constructor 之类时不读到原型上的;和合并器同一口径)。 */
const ownValue=(o:Record<string,unknown>|null,k:string):unknown=>o&&Object.hasOwn(o,k)?o[k]:undefined
const sameCell=(a:HumanCell,b:HumanCell):boolean=>a.present===b.present&&(!a.present||canonJson(a.value)===canonJson((b as {value:unknown}).value))
const validCell=(c:unknown):c is HumanCell=>isRecord(c)&&(c.present===false||(c.present===true&&'value' in c))
/** human/ 下按行合并的 .db(逻辑路径)→ 本机绝对路径与读写用的路径段。设置族落到当前账号的分区。 */
function humanDbTarget(memoryBase:string,path:string,identity:string|null):{abs:string;parts:string[]}{
  if(typeof path!=='string'||!path.startsWith('human/'))throw Error('unsupported_path')
  const rel=path.slice('human/'.length)
  if(rel==='CALENDAR.db'||/^WidgetData\/[a-z0-9][a-z0-9_-]{0,63}\/data\.db$/.test(rel)){const parts=['human',...rel.split('/')];return {abs:join(memoryBase,...parts),parts}}
  if(isSettingsPath(rel)){
    if(!identity)throw Error('account_changed')
    const parts=['human',SETTINGS_ACCOUNT_PARTITION,settingsAccountKeyOf(createHash('sha256').update(identity,'utf8').digest()),rel.slice('Settings/'.length)]
    return {abs:join(memoryBase,...parts),parts}
  }
  throw Error('unsupported_path')
}
export interface DirectoryIdentity { dev: number; ino: number; birthtimeMs?: number; volumeId?: string }
export interface HumanRecoveryRequest { path: string; lost: HumanLost[]; account?: string; expectSettingsIdentity?: DirectoryIdentity }

// A volume UUID can survive a reboot when st_dev does not. Resolve it before
// taking the write lock, then pin the current mount for the synchronous commit.
async function checkVolume(dir: string, expected: string): Promise<void> {
  if (process.platform !== 'darwin') throw Error('settings_changed')
  const run = promisify(execFile), opts = { timeout: 5000, maxBuffer: 256 * 1024 }
  const { stdout } = await run('/bin/df', ['-P', dir], opts)
  const device = stdout.split('\n').slice(1).map(line => line.trim().split(/\s+/)[0]).find(name => /^\/dev\/disk\d+(?:s\d+)*$/.test(name))
  if (!device) throw Error('settings_changed')
  const info = await run('/usr/sbin/diskutil', ['info', '-plist', device], opts)
  const uuid = info.stdout.match(/<key>VolumeUUID<\/key>\s*<string>([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})<\/string>/i)?.[1]
  if (!uuid || expected !== 'darwin:' + uuid.toLowerCase()) throw Error('settings_changed')
}

async function pinSettingsTarget(base: string, parts: string[], expected?: DirectoryIdentity): Promise<(directoryFd?: number) => void> {
  try {
    if (!isAbsolute(base) || !expected || !Number.isInteger(expected.dev) || expected.dev < 0 || !Number.isInteger(expected.ino) || expected.ino <= 0
      || (expected.birthtimeMs !== undefined && !(Number.isFinite(expected.birthtimeMs) && expected.birthtimeMs > 0))) throw Error()
    const dir = join(base, ...parts.slice(0, -1))
    const inspect = (directoryFd?: number) => {
      const chain = [base, ...parts.slice(0, -1).map((_, i) => join(base, ...parts.slice(0, i + 1)))]
      const pins = chain.map(p => {
        const st = lstatSync(p, { bigint: true })
        if (!st.isDirectory() || !st.ino) throw Error()
        if (p === dir && directoryFd !== undefined) {
          const opened = fstatSync(directoryFd, { bigint: true })
          if (!opened.isDirectory() || opened.dev !== st.dev || opened.ino !== st.ino || opened.birthtimeNs !== st.birthtimeNs) throw Error()
        }
        return [realpathSync.native(p), st.dev, st.ino, st.birthtimeNs].join(':')
      })
      const here = lstatSync(dir)
      if (here.ino !== expected.ino || (expected.volumeId === undefined && here.dev !== expected.dev)
        || (expected.birthtimeMs !== undefined && here.birthtimeMs !== expected.birthtimeMs)) throw Error()
      const file = lstatSync(join(base, ...parts), { throwIfNoEntry: false })
      if (file && (!file.isFile() || file.nlink !== 1)) throw Error()
      return JSON.stringify(pins)
    }
    const pin = inspect()
    if (expected.volumeId !== undefined) await checkVolume(dir, expected.volumeId)
    return directoryFd => {
      try { if (inspect(directoryFd) !== pin) throw Error() } catch { throw Error('settings_changed') }
    }
  } catch { throw Error('settings_changed') }
}

function putCell(target: Record<string, unknown>, key: string, cell: HumanCell): void {
  if (!cell.present) { delete target[key]; return }
  const json = JSON.stringify(cell.value)
  if (json === undefined || !isDeepStrictEqual(JSON.parse(json), cell.value)) throw Error('invalid_lost')
  // A missing __proto__ key must be created as ordinary, serializable data.
  Object.defineProperty(target, key, { value: cell.value, enumerable: true, writable: true, configurable: true })
}

/**
 * 卡三 §5「放回被换掉的那几条」(D8):在这份文件的写锁下逐条放回,回放回 / 跳过的条数。从不删行、从不补行补列、从不整份替换;
 * 写完是一次普通的本机编辑(下一轮三方合并只传这几处)。
 * - 格(kind 'cell'):那一行和那一列(按列 id)现在都还在,且当前值 = 合并写下的值(result)→ 写回本机原值(ours);否则跳过。
 * - 行上的键(kind 'field',如 body):那一行还在、当前值 = result → 写回;'id' / 'cells' 不收。
 * - 整行(kind 'row'):只能查看 / 另存,一律跳过。
 * account 给了就要等于当前账号(设置族落在它的分区里);对不上抛 account_changed。文件不在 = 全部跳过;读不懂抛 recover_unreadable。
 * 代次由调用方核验。设置族必须附事件分区身份，排队后在锁内重新核验。
 */
export async function recoverHumanRows(dataDir:string|(()=>string),identity:()=>string|null,o:HumanRecoveryRequest):Promise<{restored:number;skipped:number}>{
  const id=identity()
  if(o.account!==undefined&&o.account!==id)throw Error('account_changed')
  if(!Array.isArray(o.lost)||!o.lost.every(l=>isRecord(l)&&(l.kind==='cell'||l.kind==='field'||l.kind==='row')&&typeof l.row==='string'
    &&(l.column===null||typeof l.column==='string')&&validCell(l.ours)&&validCell(l.result)))throw Error('invalid_lost')
  const root=typeof dataDir==='function'?dataDir:()=>dataDir
  const memoryBase=root(), path=o.path, {abs,parts}=humanDbTarget(memoryBase,path,id)
  const settings=parts[1]===SETTINGS_ACCOUNT_PARTITION
  if(!settings&&o.expectSettingsIdentity!==undefined)throw Error('settings_changed')
  const checkPartition=settings?await pinSettingsTarget(memoryBase,parts,o.expectSettingsIdentity):undefined
  const checkTarget=(directoryFd?:number)=>{
    if(identity()!==id||o.account!==undefined&&o.account!==id)throw Error('account_changed')
    if(root()!==memoryBase||o.path!==path||humanDbTarget(memoryBase,path,id).abs!==abs)throw Error(settings?'settings_changed':'root_changed')
    checkPartition?.(directoryFd)
  }
  let restored=0,skipped=0
  // human/ 还不在:文件不可能在,全部跳过;不去拿逐文件的锁(那把不是引擎写 human/ 用的那把,Codex 评审)
  if(!settings&&!lstatSync(join(memoryBase,'human'),{throwIfNoEntry:false}))return {restored:0,skipped:o.lost.length}
  await withContentWriteLock(abs,memoryBase,()=>{
    checkTarget()
    let pending=0
    let bytes:Buffer|null
    try{bytes=readShadowBytes(memoryBase,parts)}catch{throw Error('recover_unreadable')}
    if(bytes===null){skipped=o.lost.length;return}
    let db:unknown
    try{db=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{throw Error('recover_unreadable')}
    if(!isRecord(db)||!Array.isArray(db.rows)||!Array.isArray(db.columns))throw Error('recover_unreadable')
    // 同一个行 id / 列 id 出现不止一次:分不清放回哪一行 / 哪一列,那几条一律跳过(Codex 评审)
    const rows=new Map<unknown,Record<string,unknown>|null>(),columns=new Map<unknown,number>()
    for(const r of (db.rows as unknown[]).filter(isRecord))rows.set(r.id,rows.has(r.id)?null:r)
    for(const c of (db.columns as unknown[]).filter(isRecord))columns.set(c.id,(columns.get(c.id)??0)+1)
    for(const l of o.lost){
      const row=rows.get(l.row)
      if(l.kind==='row'||!row||l.column===null){skipped++;continue}
      if(l.kind==='cell'){
        if(columns.get(l.column)!==1){skipped++;continue}
        const cells=isRecord(row.cells)?row.cells:null
        const now=cellNow(ownValue(cells,l.column))
        // 现在的值不是合并写下的 → 之后又改过;已经是本机原值 → 没什么可放回的(不改写文件)
        if(!sameCell(now,l.result)||sameCell(now,l.ours)){skipped++;continue}
        const next={...(cells??{})}
        putCell(next,l.column,l.ours)
        row.cells=next;pending++
      }else{
        if(l.column==='id'||l.column==='cells'){skipped++;continue}
        const now=cellNow(ownValue(row,l.column))
        if(!sameCell(now,l.result)||sameCell(now,l.ours)){skipped++;continue}
        putCell(row,l.column,l.ours)
        pending++
      }
    }
    if(pending){
      const text=JSON.stringify(db,null,2)+'\n'
      checkTarget()
      if(settings)commitSettingsRecovery(memoryBase,parts,text,checkTarget)
      else atomicWrite(abs,text)
      restored=pending
    }
  })
  return {restored,skipped}
}

/** External-engine mode has no running local engine. Persist the same ownership
 * flag before it can later start; never send a local ownership command remotely. */
const ownerScope=(identity:string):string=>{
  const split=identity.lastIndexOf('::');if(split<0)throw Error('Invalid cloud identity')
  return createHash('sha256').update(JSON.stringify([identity.slice(0,split),identity.slice(split+2)])).digest('hex')
}
/** owned = true / false:老 claim,两位一起,落盘形状和第 2 步之前一字不差(开 = 只有 owner:'content');{human?, agents?}:只改给的那位(契约 contracts/contentSyncOwner.ts)。 */
export function setOfflineContentOwner(memoryBase:string,identity:string,owned:boolean|Partial<ContentOwns>):void{
  const scope=ownerScope(identity),dir=join(memoryBase,'agents'),file=join(dir,'.cloudsync-default.json')
  mkdirSync(dir,{recursive:true});withContentMemoryLock(dir,()=>{
    let state:{accounts:Record<string,any>}={accounts:{}}
    try{state=JSON.parse(readFileSync(file,'utf8'))}catch(e:any){if(e.code!=='ENOENT')throw e}
    if(!state||typeof state!=='object'||!state.accounts||typeof state.accounts!=='object')throw Error('content sync owner file is malformed')
    state.accounts[scope]=typeof owned==='boolean'?withLegacyContentOwner(state.accounts[scope],owned):withContentOwns(state.accounts[scope],owned)
    const temp=file+`.tmp-${process.pid}-${Date.now()}`;writeFileSync(temp,JSON.stringify(state),{mode:0o600});renameSync(temp,file)
  })
}
/** Desktop and Tangu share the same lock for the fence check and the ledger write. */
export function verifyHumanReleaseFence(memoryBase:string,account:string,txId:string,commit?:()=>void):boolean{
  const dir=join(memoryBase,'agents')
  const verify=()=>{
    try{
      const entry=JSON.parse(readFileSync(join(dir,'.cloudsync-default.json'),'utf8'))?.accounts?.[ownerScope(account)]
      if(!isRecord(entry))return false
      if(entry.contentOwns!==undefined&&(!isRecord(entry.contentOwns)||typeof entry.contentOwns.human!=='boolean'))return false
      const fence=humanCutoverFence(entry)
      if(!contentOwnsOf(entry).human||fence?.txId!==txId||fence.mode!=='release')return false
    }catch{return false}
    commit?.()
    return true
  }
  return commit?withContentMemoryLock(dir,verify):verify()
}
/** external 引擎模式下的交接(卡三 §6.7):和引擎 markHumanLibrary 同一份标记(contracts/humanLibrary.ts),在翻 owner 位之前写。已经有、读得懂就不动。 */
export function markOfflineHumanLibrary(memoryBase:string,now=Date.now()):void{
  const dir=join(memoryBase,'human'),file=join(dir,HUMAN_LIBRARY_MARKER)
  let bytes:Buffer|null=null
  try{bytes=readFileSync(file)}catch(e:any){if(e?.code!=='ENOENT')throw e}
  if(parseHumanLibraryMarker(bytes)==='library')return
  mkdirSync(dir,{recursive:true});atomicWrite(file,serializeHumanLibraryMarker(now))
}
/** external 引擎模式下读回两位:没有文件 = 都归引擎;读不了 / 坏了就抛。 */
export function readOfflineContentOwns(memoryBase:string,identity:string):ContentOwns{
  const scope=ownerScope(identity),file=join(memoryBase,'agents','.cloudsync-default.json')
  let raw:string;try{raw=readFileSync(file,'utf8')}catch(e:any){if(e?.code==='ENOENT')return {human:false,agents:false};throw e}
  const state=JSON.parse(raw);if(!state||typeof state!=='object'||(state.accounts!==undefined&&(typeof state.accounts!=='object'||state.accounts===null)))throw Error('content sync owner file is malformed')
  return contentOwnsOf(state.accounts?.[scope])
}

export interface ContentSyncOwnershipHost {
  accountId(): string | null
  ensureBackend(): Promise<void>
  backendStatus(): { state: string; url: string | null }
  engineToken(): string
  loadConfig(): Promise<{ mode: string }>
  dataDir(): string
  stopSync(): Promise<void> | undefined
  restartSync(): Promise<void> | undefined
}

export function contentSyncOwnership(host: ContentSyncOwnershipHost) {
  function assertAccount(identity: string | null): asserts identity is string {
    if (!identity || host.accountId() !== identity) throw Error('account_changed')
  }

  function writeManagedOwner(url: string, owned: boolean, identity: string): Promise<Response> {
    assertAccount(identity)
    return fetch(url.replace(/\/+$/, '') + '/agent/sync/content-owner', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${host.engineToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: owned, expectedAccount: identity }),
      signal: AbortSignal.timeout(15000),
    })
  }

  return {
    async claim(owned: boolean, identity = host.accountId()) {
      assertAccount(identity)
      await host.ensureBackend()
      assertAccount(identity)
      const status = host.backendStatus()
      if (status.state !== 'ready' || !status.url) {
        const config = await host.loadConfig()
        assertAccount(identity)
        if (config.mode !== 'external') throw Error('Local engine unavailable')
        setOfflineContentOwner(host.dataDir(), identity, owned)
      } else {
        const response = await writeManagedOwner(status.url, owned, identity)
        assertAccount(identity)
        if (!response.ok) throw Error(`Content sync ownership failed (${response.status})`)
      }
      if (owned) await host.stopSync()
      else await host.restartSync()
      assertAccount(identity)
    },
    async changed(identity = host.accountId()) {
      assertAccount(identity)
      const status = host.backendStatus()
      if (status.state !== 'ready' || !status.url) return
      const response = await writeManagedOwner(status.url, true, identity)
      assertAccount(identity)
      if (!response.ok) throw Error('Content sync refresh failed')
    },
  }
}

/** 契约 §3.7 的按根认领(新 Extend 用,替代全局的 claim / changed)。宿主侧落盘在 amadeus-config 账号下的 syncOwnershipV2。 */
export interface SyncOwnershipHost extends ContentSyncOwnershipHost {
  readV2(account:string):Promise<SyncOwnershipV2|null>
  /** Recheck the ledger and report the effective mask from one queued config read. */
  foldLegacyOwnership(account:string):Promise<SyncOwnershipV2|null>
  writeV2(account:string,next:SyncOwnershipV2|null):Promise<void>
  patchMirrorRetired?(account:string,patch:MirrorRetirementPatch,canCommit:()=>boolean):Promise<boolean>
  /** Older adapters may still supply this. The queued fold reads roots together with V2. */
  entryRoots?(account:string):Promise<string[]>
  /** 老的全局认领(新同步状态文件的 .owned),严格读。 */
  legacyOwned(account:string):boolean
  /** 卡三:V2 记 human:'content'、交接代次 +1,回新代次(settings.bumpSyncOwnershipHumanGeneration)。没有 → 不提供 handoverHuman。 */
  bumpHumanGeneration?(account:string):Promise<number>
  /** 卡三 §7(D7):true = 这次装载的 Extend 低于宿主记下的最低版本,human 不许从新同步改回去(legacyHumanGate.blocked)。 */
  humanLocked?():boolean
  log?(m:string):void
}
/** 交接时引擎最多等在途那一轮多久(引擎 POST /agent/sync/human-handover 的 waitMs);宿主那次请求的超时比它多 15 秒。 */
export const HUMAN_HANDOVER_WAIT_MS=30_000

const validOwnership=(o:unknown):o is SyncOwnershipV2=>{
  const v=o as SyncOwnershipV2
  return !!v&&typeof v==='object'&&Array.isArray(v.entryRoots)&&v.entryRoots.every(r=>typeof r==='string'&&r.length>0)
    &&(v.mirror==='keep'||v.mirror==='off')&&(v.human==='engine'||v.human==='content')
}
/** get 只在退役时带 mirrorRetired:true;交接过才带 humanGeneration(写的时候宿主一律用盘上的,不看传来的)。 */
const ownershipView=(o:SyncOwnershipV2,retired=o.mirrorRetired===true):SyncOwnershipV2=>
  ({entryRoots:o.entryRoots,mirror:o.mirror,human:o.human,...(retired?{mirrorRetired:true}:{}),
    ...(typeof o.humanGeneration==='number'?{humanGeneration:o.humanGeneration}:{})})
const normalizeOwnership=(o:SyncOwnershipV2,retired?:boolean):SyncOwnershipV2=>
  ownershipView({...o,entryRoots:normalizeOwnershipRoots(o.entryRoots)},retired)

/** 12-13 起(旧同步退役交接):legacyCutoverHost 用的本机 Tangu 引擎调用器。和 handoverHuman 同一套拿地址的办法:
 *  引擎在 ready 就直接用(不重启,重启会带走在途请求);不在才 ensureBackend 一次,仍不 ready 就 reject。
 *  回 HTTP 状态码 + JSON 体(解析不了 body=null);传输失败 / 超时 reject。 */
export function tanguEngineCaller(host:Pick<ContentSyncOwnershipHost,'backendStatus'|'ensureBackend'|'engineToken'>, isLocal?:()=>boolean):TanguCaller{
  const up=(s:{state:string;url:string|null})=>s.state==='ready'&&!!s.url
  return async({method,path,body,timeoutMs})=>{
    if(!up(host.backendStatus()))await host.ensureBackend()
    if(isLocal&&!isLocal())throw Error('legacy-cutover-engine-external')
    const status=host.backendStatus()
    if(!up(status))throw Error('Local engine unavailable')
    const r=await fetch(status.url!.replace(/\/+$/,'')+path,{method,
      headers:{Authorization:`Bearer ${host.engineToken()}`,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
      ...(timeoutMs===undefined?{}:{signal:AbortSignal.timeout(timeoutMs)})})
    const text=await r.text()
    let parsed:unknown=null
    try{parsed=text?JSON.parse(text):null}catch{parsed=null}
    return {status:r.status,body:parsed}
  }
}

export function contentSyncOwnershipV2(host:SyncOwnershipHost){
  function assertAccount(identity:string|null|undefined):asserts identity is string{if(!identity||host.accountId()!==identity)throw Error('account_changed')}
  const ownerUrl=(url:string)=>url.replace(/\/+$/,'')+'/agent/sync/content-owner'
  const headers=()=>({Authorization:`Bearer ${host.engineToken()}`,'Content-Type':'application/json'})

  /** 引擎里两位的当前值。托管引擎走 GET(老引擎没有这个口 → 抛,不猜);external 模式直接读文件。 */
  async function engineOwns(identity:string):Promise<ContentOwns>{
    const status=host.backendStatus()
    if(status.state==='ready'&&status.url){
      const r=await fetch(ownerUrl(status.url)+'?expectedAccount='+encodeURIComponent(identity),{headers:headers(),signal:AbortSignal.timeout(15000)})
      assertAccount(identity)
      if(r.status===404)throw Error('engine_owner_unverifiable')
      if(!r.ok)throw Error(`Content sync ownership read failed (${r.status})`)
      const j=await r.json() as Partial<ContentOwns>
      if(typeof j?.human!=='boolean'||typeof j?.agents!=='boolean')throw Error('engine_owner_unverifiable')
      return {human:j.human,agents:j.agents}
    }
    const config=await host.loadConfig();assertAccount(identity)
    if(config.mode!=='external')throw Error('Local engine unavailable')
    return readOfflineContentOwns(host.dataDir(),identity)
  }
  /** 只改 human 那一位,改完**一律**读回核对,以读回的为准:PUT 报错 / 超时 / 500(引擎落了盘、镜像那步失败)都可能已经改了,
   *  读回正是想要的就算成了;读回对不上就抛(带上 PUT 那次的错);读不回也抛(不知道)。老引擎(404)不读回,直接抛。 */
  async function setEngineHuman(identity:string,human:boolean):Promise<void>{
    await host.ensureBackend();assertAccount(identity)
    const status=host.backendStatus()
    let failure:unknown=null
    if(status.state==='ready'&&status.url){
      try{
        const r=await fetch(ownerUrl(status.url),{method:'PUT',headers:headers(),body:JSON.stringify({human,expectedAccount:identity}),signal:AbortSignal.timeout(15000)})
        assertAccount(identity)
        if(r.status===404)throw Error('engine_owner_unverifiable')
        if(!r.ok)failure=Error(`Content sync ownership failed (${r.status})`)
      }catch(e){
        if(e instanceof Error&&(e.message==='account_changed'||e.message==='engine_owner_unverifiable'))throw e
        failure=e
      }
    }else{
      const config=await host.loadConfig();assertAccount(identity)
      if(config.mode!=='external')throw Error('Local engine unavailable')
      try{setOfflineContentOwner(host.dataDir(),identity,{human})}catch(e){failure=e}
    }
    let now:boolean
    try{now=(await engineOwns(identity)).human}
    catch(e){throw failure??e}
    if(now!==human)throw failure??Error('engine_owner_mismatch')
    if(failure)host.log?.(`[content-sync] engine owner bit is ${human} as asked; its reply failed afterwards: ${failure instanceof Error?failure.message:failure}`)
  }
  /** 同一个账号的 set 一个接一个(两个方向同时来时,后一个看到的是前一个做完的样子,不会拿旧读数各写各的)。 */
  const queues=new Map<string,Promise<unknown>>()
  function serialized<T>(key:string,fn:()=>Promise<T>):Promise<T>{
    const work=(queues.get(key)??Promise.resolve()).then(fn)
    const tail=work.then(()=>{},()=>{})
    queues.set(key,tail)
    void tail.then(()=>{if(queues.get(key)===tail)queues.delete(key)})
    return work
  }
  const logRollback=(err:unknown)=>host.log?.(`[content-sync] ownership rollback failed: ${err instanceof Error?err.message:err}`)

  // get() only reports the fold. Before moving the legacy ledger, the caller must persist it
  // via the handover bump, including on migration resume (Extend card 4 PR 3).
  async function get(identity:string|null|undefined=host.accountId()):Promise<SyncOwnershipV2>{
    assertAccount(identity)
    const wasOwned=host.legacyOwned(identity)
    let v2=await host.readV2(identity);assertAccount(identity)
    if(wasOwned||host.legacyOwned(identity)){
      // A V2 record may have appeared or the ledger may have moved during the first read.
      v2=await host.foldLegacyOwnership(identity);assertAccount(identity)
    }
    return v2?normalizeOwnership(v2):defaultSyncOwnership()
  }

  /** 卡三 §6.2 第 2–3 步(D1):把 human 交给新同步的 Human 库。每次都写(V2 已经是 content 也写),写完读回;
   *  引擎:先记 Human 库标记、再翻 human 那一位,不中止在途请求、不跑镜像,等它那一轮自然结束(最多 HUMAN_HANDOVER_WAIT_MS),
   *  回 drained 和 uncertain(发出了写云请求、影子没跟上的 human/… 路径);external 模式宿主直接写这两样文件,没有在途请求。
   *  然后 V2 记 human:'content'、代次 +1,读回核对。回包丢了 / 读回对不上就抛(不当成 uncertain 为空);老引擎(404)抛,不回落到 PUT content-owner(那条会中止请求、跑镜像)。
   *  引擎那位翻了、V2 没写成:不回滚 —— 两边都停着(没有写者),重试就补上。和 set() 同一个队列。 */
  async function handoverHuman(identity:string|null|undefined=host.accountId()):Promise<{generation:number;uncertain:string[];drained:boolean}>{
    assertAccount(identity)
    const account=identity
    const bump=host.bumpHumanGeneration!
    return serialized(account,async()=>{
      // 引擎在跑就别重启它(ensureBackend 会先停再起):停掉的进程带走在途请求和它记的 uncertain(Codex 复核)。没在跑才拉起来
      const up=(s:{state:string;url:string|null})=>s.state==='ready'&&!!s.url
      if(!up(host.backendStatus())){await host.ensureBackend();assertAccount(account)}
      const status=host.backendStatus()
      let uncertain:string[]=[]
      let drained:boolean
      if(status.state==='ready'&&status.url){
        const r=await fetch(status.url.replace(/\/+$/,'')+'/agent/sync/human-handover',{method:'POST',headers:headers(),
          body:JSON.stringify({expectedAccount:account,waitMs:HUMAN_HANDOVER_WAIT_MS}),signal:AbortSignal.timeout(HUMAN_HANDOVER_WAIT_MS+15000)})
        assertAccount(account)
        if(r.status===404)throw Error('engine_owner_unverifiable')
        if(!r.ok)throw Error(`Human handover failed (${r.status})`)
        const j=await r.json() as {human?:unknown;uncertain?:unknown;drained?:unknown}
        if(j?.human!==true||typeof j.drained!=='boolean'||!Array.isArray(j.uncertain)||!j.uncertain.every((p)=>typeof p==='string'&&p.startsWith('human/')))throw Error('engine_owner_unverifiable')
        drained=j.drained
        uncertain=[...new Set(j.uncertain as string[])].sort()
      }else{
        const config=await host.loadConfig();assertAccount(account)
        if(config.mode!=='external')throw Error('Local engine unavailable')
        markOfflineHumanLibrary(host.dataDir())
        setOfflineContentOwner(host.dataDir(),account,{human:true})
        drained=true
      }
      if(!(await engineOwns(account)).human)throw Error('engine_owner_mismatch')
      // drained=false 时所有权也已交接。Extend 先核对代次 +1,再保存 uncertain 等待重试。
      const generation=await bump(account);assertAccount(account)
      const back=await host.readV2(account);assertAccount(account)
      if(back?.human!=='content'||back.humanGeneration!==generation)throw Error('ownership_readback_mismatch')
      return {generation,uncertain,drained}
    })
  }

  const patch = host.patchMirrorRetired
  return {
    get,
    ...(host.bumpHumanGeneration && { handoverHuman }),
    ...(patch && {
      async patchMirrorRetired(account: string, change: MirrorRetirementPatch, canCommit: () => boolean): Promise<boolean> {
        // Strict config reads or shape checks may reject. Extend treats rejection like false.
        // Order the disk transaction with set(), which reads before entering the config write queue.
        const snapshot = { ...change }
        const changed = await serialized(account, () => patch(account, snapshot, canCommit))
        // Restart may read or update config through either queue.
        if (changed) await host.restartSync()
        return changed
      },
    }),
    /** 先撤掉失去所有权的一方,再给得到的一方;中途失败回滚已做的那半再抛,不留半截(契约 §3.7、实现期修订 H-1 第 5 条)。
     *  human 没变就不碰引擎(条目同步接手发生在启动那一刻,不能依赖引擎已经起来)。最后让旧引擎按新遮罩重建。
     *  同一个账号的 set 排队一个接一个;任何时候 human 最多一个写者:拿不准引擎那一位时宁可两边都停。 */
    async set(o:SyncOwnershipV2,identity:string|null|undefined=host.accountId()):Promise<void>{
      if(!validOwnership(o))throw Error('invalid ownership')
      assertAccount(identity)
      const account=identity
      let restartOnFailure=false
      await serialized(account,async()=>{
        assertAccount(account)
        const cur=await get(account)
        // Snapshot the stored record separately for rollback. cur can include a temporary legacy mask.
        const prevV2=await host.readV2(account);assertAccount(account)
        // Only patchMirrorRetired changes the bit. A caller may have an older get() snapshot.
        const next=normalizeOwnership(o,prevV2?.mirrorRetired===true)
        // 低于最低版本的 Extend 不懂 Human 库:不许它把 human 改回去(否则旧通道复工,和 Human 库两个写者)
        if(next.human!==cur.human&&host.humanLocked?.())throw Error('extend_too_old')
        // 交接过之后,要改 human 得带上当前代次:拿交接之前 get() 的快照(还写着 engine)来改库根,不能顺手把 human 还给旧通道(Codex 复核)
        if(next.human!==cur.human&&cur.humanGeneration!==undefined&&o.humanGeneration!==cur.humanGeneration)throw Error('ownership_stale')
        if(next.human!==cur.human){
          if(next.human==='content'){
            // 引擎 → 新同步:先停引擎(写位并读回),再给新同步。给不成就把引擎那位还回去;还不回去 = 两边都停着,没有两个写者
            await setEngineHuman(account,true)
            try{await host.writeV2(account,next)}
            catch(e){await setEngineHuman(account,false).catch(logRollback);throw e}
          }else{
            // 新同步 → 引擎:先撤新同步(v2 落 engine),再给引擎
            await host.writeV2(account,next)
            try{await setEngineHuman(account,false)}
            catch(e){
              // 引擎没接上(或接没接上不知道):先把引擎那位确认收回(写 true 并读回),确认了才把写权还给新同步;
              // 确认不了 = human 留在引擎名下(v2 里 human:'engine'、根和镜像照原样),新同步停着 —— 最多一个写者
              let engineBack=false
              try{await setEngineHuman(account,true);engineBack=true}catch(err){logRollback(err)}
              // A first 'off' survives rollback. Restore the legacy Human owner without granting any V2 roots.
              const previous=prevV2??(next.mirror==='off'?{...cur,entryRoots:[]}:null)
              restartOnFailure=cur.mirror==='keep'&&next.mirror==='off'
              await host.writeV2(account,engineBack?previous:{...cur,human:'engine'}).catch(err=>{
                restartOnFailure=true
                logRollback(err)
              })
              throw e
            }
          }
        }else await host.writeV2(account,next)
      }).catch(async err=>{
        // A sticky 'off' can outlive a failed transfer. Restart outside both queues and preserve the transfer error.
        if(restartOnFailure&&host.accountId()===account){
          try{await host.restartSync()}catch(restartError){logRollback(restartError)}
        }
        throw err
      })
      assertAccount(account)
      await host.restartSync()
      assertAccount(account)
    },
    /** 新同步动过盘:只通知,不写 owner(老 changed() 每次都把 owner 写成 true)。老引擎没有这个口 → 不报错。 */
    async touched(identity:string|null|undefined=host.accountId()):Promise<void>{
      assertAccount(identity)
      const status=host.backendStatus()
      if(status.state!=='ready'||!status.url)return
      const r=await fetch(status.url.replace(/\/+$/,'')+'/agent/sync/content-touched',{method:'POST',headers:headers(),body:JSON.stringify({expectedAccount:identity}),signal:AbortSignal.timeout(15000)})
      assertAccount(identity)
      if(r.status===404)return
      if(!r.ok)throw Error(`Content sync refresh failed (${r.status})`)
    },
  }
}

/** Mirrors the engine's .memory.lock protocol, like the existing dbLock host
 * adapter. Keep filename, exclusive/no-follow flags and fail-on-busy semantics aligned. */
function atomicWrite(abs:string,text:string):void{
  if(existsSync(abs)&&!lstatSync(abs).isFile())throw Error('Not a regular file')
  const temp=abs+`.tmp-${process.pid}-${Date.now()}`;writeFileSync(temp,text,{mode:0o600});renameSync(temp,abs)
}
function withContentMemoryLock<T>(base:string,fn:()=>T):T{
  mkdirSync(base,{recursive:true});const root=realpathSync(base),lock=join(root,'.memory.lock');let fd:number
  try{fd=openSync(lock,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600)}
  catch(e:any){if(e.code==='EEXIST')throw Error('Memory directory is locked by another writer');throw e}
  try{writeFileSync(fd,JSON.stringify({pid:process.pid,createdAt:Date.now()}));return fn()}
  finally{closeSync(fd);unlinkSync(lock)}
}

function refuseMidCommit(dir:string):void{
  let raw:string;try{raw=readFileSync(join(dir,'.memory-state.json'),'utf8')}catch(e:any){if(e?.code==='ENOENT')return;throw e}
  let pending:unknown;try{pending=JSON.parse(raw)?.projectionPending}catch{throw Error('Memory state unreadable; retry after the engine opens it')}
  if(pending!==false)throw Error('Memory is finishing a commit; retry next round')
}
/** 记忆仓库(.memory-state.json)里的墓碑:没有仓库 = [];读不了 / 坏了 = null(不知道)。 */
function stateTombstones(dir:string):WireTombstone[]|null{
  let raw:string;try{raw=readFileSync(join(dir,'.memory-state.json'),'utf8')}catch(e:any){return e?.code==='ENOENT'?[]:null}
  try{const t=JSON.parse(raw)?.tombstones;return Array.isArray(t)?parseTombstones(JSON.stringify({schemaVersion:1,tombstones:t})):null}catch{return null}
}
/** 盘上的投影 .memory-tombstones.json:没有 = [];读不了 / 坏了 = null。 */
function diskTombstones(dir:string):WireTombstone[]|null{
  let raw:string;try{raw=readFileSync(join(dir,MEMORY_TOMBSTONES),'utf8')}catch(e:any){return e?.code==='ENOENT'?[]:null}
  return parseTombstones(raw)
}
/** 这台已知的墓碑:仓库里的并上盘上的(同一条取较晚的那次、恢复时间取最晚,和引擎同一个口径)。读不到的那份当没有:只用来多滤几行。 */
function localTombstones(dir:string):WireTombstone[]{
  return mergeTombstoneLists(stateTombstones(dir)??[],diskTombstones(dir)??[])
}

/**
 * 新同步(Forsion Extend contentSync)对 Agent 文件夹多要的两件事(2026-11-05,方案 ⑤ 第 1–3 步)。老 Extend 不认这些成员。
 * - prepare:每轮扫描前,把每个 Agent 记忆仓库里的墓碑并进 agents/<slug>/.memory-tombstones.json(和旧同步上传的字节一样),
 *   新同步才看得见、传得上去。盘上已有的(别的设备传下来的)由引擎的记忆仓库下次读时并进去,这里不碰仓库、不拿记忆锁
 *   (引擎的 remember 撞上锁直接报错,不重试)。MEMORY.md 本身照常经 withContentWriteLock 落盘,引擎按外部修改收下、按墓碑滤。
 * - baseline:第一次接手账号时,旧同步(引擎 agentFileSync)记下的影子 .cloudsync-<账号>.json:本机没改过就直接拉云端,可合并文件拿它的原文当基线。
 * 宿主只引契约目录(check:tanguboundary):记忆仓库的文件格式在这里只读,写只写投影那一个文件。
 */
export interface AgentFileBaseline { seq:number; hash:string; base?:string; pending:boolean; accountKey?:string }
/** 引擎 agentRegistry 的 DEFAULT_AGENT_SLUG(core/tanguHome.ts):没单独设过同意时,总闸开着它就共享「我的资料」。 */
const DEFAULT_AGENT_SLUG='xyra'
/** 严格读一份本机 JSON(和影子同一套路径规矩):不在 = undefined;读坏 / 解析不了抛。 */
function readLocalJson(memoryBase:string,parts:string[]):unknown{
  const bytes=readShadowBytes(memoryBase,parts)
  if(bytes===null)return undefined
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
}
const optBool=(v:unknown):boolean=>v===undefined||typeof v==='boolean'
function readHumanConsent(memoryBase:string,scope:string):{master:boolean|null;agentShared:boolean}{
  let master:boolean|null=null
  try{
    const d=readLocalJson(memoryBase,['agents','.cloudsync-default.json']) as {accounts?:unknown}|undefined
    if(d!==undefined){
      if(!isRecord(d)||(d.accounts!==undefined&&!isRecord(d.accounts)))throw Error('malformed')
      const e=(d.accounts as Record<string,unknown>|undefined)?.[scope]
      if(e!==undefined&&(!isRecord(e)||!optBool(e.enabled)))throw Error('malformed')
      if(isRecord(e)&&typeof e.enabled==='boolean')master=e.enabled
    }
  }catch{throw Error('consent_unreadable')}
  const strict=master!==true
  let agentShared=false
  let names:string[]=[]
  try{
    const root=join(memoryBase,'agents')
    const st=lstatSync(root)
    if(st.isSymbolicLink()||!st.isDirectory())throw Error('agents folder is not a directory')
    names=readdirSync(root).sort()
  }catch(e:any){if(e?.code!=='ENOENT'&&strict)throw Error('consent_unreadable')}
  for(const slug of names){
    if(!validAgentSyncSlug(slug)||agentSlugLocalOnly(slug)||RETIRED_BUILTIN_AGENT_SLUGS.includes(slug))continue // 引擎 listAgents 不列退役的内置 Agent(Codex 评审)
    try{
      const dir=join(memoryBase,'agents',slug),st=lstatSync(dir)
      if(!st.isDirectory())continue // 和 listAgents 一样:不是目录(含符号链接)不算 Agent
      // 单账号的 listAgents / parseAgentFolder 跟随 config.toml 软链,但不跟随 Agent 目录软链。
      try{if(!statSync(join(dir,'config.toml')).isFile())continue}catch(e:any){if(e?.code==='ENOENT')continue;throw e}
      const f=readLocalJson(memoryBase,['agents',slug,'.cloudsync-accounts.json']) as {accounts?:unknown}|undefined
      if(f!==undefined&&(!isRecord(f)||(f.accounts!==undefined&&!isRecord(f.accounts))))throw Error('malformed')
      const p=(f?.accounts as Record<string,unknown>|undefined)?.[scope]
      if(p!==undefined&&(!isRecord(p)||!optBool(p.enabled)||!optBool(p.shared)||!optBool(p.follow)))throw Error('malformed')
      const shared=p===undefined?master===true&&slug===DEFAULT_AGENT_SLUG
        :(p as {follow?:boolean}).follow?master===true&&(p as {shared?:boolean}).shared===true
        :(p as {enabled?:boolean}).enabled===true&&(p as {shared?:boolean}).shared===true
      if(shared){agentShared=true;if(!strict)break}
    }catch{if(strict)throw Error('consent_unreadable')}
  }
  return {master,agentShared}
}
/** 卡三 §6.4 / §10.2a(12-09):B(引擎旧同步)两份影子严格读出来的版本号。
 *  键 = 逻辑路径(human/CALENDAR.db、human/WidgetData/<id>/data.db、human/Settings/<名>.db),只含引擎真拿来当过基线的键
 *  (contracts/agentSyncShadow.humanShadowKeyUsed:human 那份里分区之前的 Settings/* 旧账丢掉);seq / hash 有 null = 合法但缺字段的旧记录,不可比较。
 *  settings = null:这个 scope 不是当前账号,宿主找不到它的设置分区(分区按账号串算,scope 推不出来)。
 *  snapshot:冻结存档用 —— file = 影子文件绝对路径,sha256 = 这次判过的整份字节的哈希(文件不在 = null)。Extend 原样复制 file 后核这个哈希。 */
export interface HumanShadowVersions {
  human:Record<string,SyncShadowVersion>
  settings:Record<string,SyncShadowVersion>|null
  snapshot:{human:{file:string;sha256:string|null};settings:{file:string;sha256:string|null}|null}
}
/** 读一份影子的字节,和引擎 readSyncBytes(assertSyncPath)同一个规矩:从数据根本身起,路径上每一层不在 = null(还没有);
 *  是符号链接、不是目录 / 普通文件、读出错 = 抛(读坏)。数据根本身是链接也算(引擎拒同步这样的根,这里不能照读、更不能把断链读成空)。
 *  打开之后把每一层再核一遍:途中某一层被换成链接(还原备份时),O_NOFOLLOW 只管最后一层,读到的可能是链接那头 —— 换了就按读坏(Codex 复核)。 */
function readShadowBytes(memoryBase:string,parts:string[]):Buffer|null{
  const chain=[memoryBase,...parts.map((_,i)=>join(memoryBase,...parts.slice(0,i+1)))]
  /** null = 某一层不在;其余异常照抛。 */
  const walk=():'ok'|null=>{
    for(let i=0;i<chain.length;i++){
      let st:Stats
      try{st=lstatSync(chain[i])}catch(e:any){if(e?.code==='ENOENT')return null;throw e}
      if(st.isSymbolicLink())throw Error('shadow path contains a symlink')
      if(i<chain.length-1?!st.isDirectory():!st.isFile())throw Error('shadow path is not a regular file')
    }
    return 'ok'
  }
  if(walk()===null)return null
  const file=chain[chain.length-1]
  let fd:number|undefined,bytes:Buffer|null
  try{fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);bytes=readFileSync(fd)}
  catch(e:any){if(e?.code!=='ENOENT')throw e;bytes=null}
  finally{if(fd!==undefined)closeSync(fd)}
  // 再核一遍:读到的那份(或那次 ENOENT)要和一条干净的路径对得上
  const after=walk()
  if(after===null&&bytes===null)return null
  if(after===null||bytes===null)throw Error('shadow path changed while reading')
  return bytes
}
/** 账号串(`<origin>::<userId>`)对不对得上这个 scope。origin(IPv6 地址)和 userId 里都可能有 `::`,逐个切点试,不只认最后一个(Codex 复核)。 */
function accountMatchesScope(account:string,scope:string):boolean{
  for(let i=account.indexOf('::');i>=0;i=account.indexOf('::',i+1))
    if(sha256(JSON.stringify([account.slice(0,i),account.slice(i+2)]))===scope)return true
  return false
}
/** 严格读一份:读坏抛固定码 shadow_unreadable:<which>(不带文件内容)。 */
function readShadowVersions(memoryBase:string,parts:string[],which:'human'|'settings'):{entries:Record<string,SyncShadowVersion>;file:string;sha256:string|null}{
  const file=join(memoryBase,...parts)
  let bytes:Buffer|null
  try{bytes=readShadowBytes(memoryBase,parts)}catch{throw Error(`shadow_unreadable:${which}`)}
  const parsed=parseSyncShadow(bytes)
  if(!parsed.ok)throw Error(`shadow_unreadable:${which}`)
  const entries:Record<string,SyncShadowVersion>={}
  for(const [key,entry] of Object.entries(parsed.files))if(humanShadowKeyUsed(key,which))entries[`human/${key}`]=syncShadowVersionOf(entry)
  return {entries,file,sha256:bytes===null?null:sha256(bytes)}
}
export function agentContentHooks(memoryBase:string,identity:()=>string|null){
  const agentsRoot=join(memoryBase,'agents')
  /** 要写的投影;不用写 / 拿不准(读不了、坏了)= null。盘上那份已经包含仓库里的全部(语义上)就不写,省得每轮重传。 */
  const projection=(dir:string):string|null=>{
    const state=stateTombstones(dir),disk=diskTombstones(dir)
    if(!state||!disk)return null
    const merged=mergeTombstoneLists(state,disk)
    return merged.length&&!sameTombstones(merged,disk)?serializeTombstones(merged):null
  }
  return {
    /** 卡三 §6.4 / §10.2a:B 的两份影子(human/.cloudsync-<scope>.json + 设置分区那份)严格读,只回 {seq, hash, pending}。
     *  scope = B 的 scope(sha256(JSON.stringify([规范化 origin, userId])),同 cloudSyncAccount.cloudAccountScope);不是 64 位 hex 抛 invalid_scope。
     *  是当前账号的 scope 才读设置分区(分区按当前账号串算);别的 scope(根归属核别的账号的痕迹)settings 回 null。
     *  任一份读坏抛 shadow_unreadable:human / shadow_unreadable:settings,不回半份(读坏 = 不迁)。只有文件不在(ENOENT)算空。 */
    async shadowVersions(scope:string):Promise<HumanShadowVersions>{
      if(typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))throw Error('invalid_scope')
      const id=identity(),current=id!==null&&accountMatchesScope(id,scope)
      const human=readShadowVersions(memoryBase,['human',`.cloudsync-${scope}.json`],'human')
      const settings=current?readShadowVersions(memoryBase,['human',SETTINGS_ACCOUNT_PARTITION,settingsAccountKeyOf(createHash('sha256').update(id!,'utf8').digest()),SETTINGS_SYNC_SHADOW],'settings'):null
      return {human:human.entries,settings:settings?.entries??null,
        snapshot:{human:{file:human.file,sha256:human.sha256},settings:settings?{file:settings.file,sha256:settings.sha256}:null}}
    },
    async prepare():Promise<void>{
      let names:string[]=[];try{names=readdirSync(agentsRoot)}catch{return}
      for(const slug of names){
        if(!validAgentSyncSlug(slug)||agentSlugLocalOnly(slug))continue
        const dir=join(agentsRoot,slug),abs=join(dir,MEMORY_TOMBSTONES)
        try{
          if(!lstatSync(dir).isDirectory()||projection(dir)===null)continue
          await withTextWriteLock(abs,async()=>{const want=projection(dir);if(want!==null)atomicWrite(abs,want)}) // 和新同步落这个文件同一把锁
        }catch(e){console.warn('[content-sync] memory tombstones not projected:',slug,e instanceof Error?e.message:e)}
      }
    },
    /** 卡三 §10.2a:B 的同意(D5,四态里的三态 + 读不出抛)。master = 账号总闸存着的值(true / false / null = 没设过);
     *  agentShared = 任一 Agent 凭 human 共享在同步「我的资料」(和引擎 agentSyncPermission(slug, scope, 'human').shared 同一张表:
     *  follow 跟总闸、没单独设过的默认 Agent 跟总闸、只在本机的 slug 和没有 config.toml 的目录不算)。
     *  都读存着的值、不看 owner 位:交接后(引擎把它们读作关)再读,读数照旧,不会把「B 在同步」读成「关 + 问一次」。
     *  总闸文件读不出 → 抛;总闸不是 true 时某个 Agent 的许可文件读不出 → 抛(它可能正是给同意的那份);总闸是 true 时无关的坏文件不挡。 */
    async humanConsent(scope:string):Promise<{master:boolean|null;agentShared:boolean}>{
      if(typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))throw Error('invalid_scope')
      return readHumanConsent(memoryBase,scope)
    },
    /** 卡三 §10.2a:小组件数据的删除意图(引擎 30 天清理时记的,contracts/humanLibrary.ts)。id = 'WidgetData/<id>'。没有文件 = [];读不懂抛 widget_intents_unreadable。 */
    async widgetPurgeIntents():Promise<WidgetPurgeIntent[]>{
      let bytes:Buffer|null
      try{bytes=readShadowBytes(memoryBase,['human',WIDGET_PURGE_INTENTS])}catch{throw Error('widget_intents_unreadable')}
      const list=parseWidgetPurgeIntents(bytes)
      if(!list)throw Error('widget_intents_unreadable')
      return list
    },
    async baseline(path:string):Promise<AgentFileBaseline|null>{
      const id=identity(),split=id?.lastIndexOf('::')??-1;if(!id||split<0)return null
      const scope=sha256(JSON.stringify([id.slice(0,split),id.slice(split+2)]))
      const at=parseAgentContentPath(path);if(!at||!at.rel)return null
      if(at.area==='human'&&(at.rel===SETTINGS_ACCOUNT_PARTITION||at.rel.startsWith(SETTINGS_ACCOUNT_PARTITION+'/')))return null
      const dir=at.area==='human'?join(memoryBase,'human'):at.slug&&validAgentSyncSlug(at.slug)?join(agentsRoot,at.slug):null
      if(!dir)return null
      let raw:string
      let accountKey:string|undefined
      try{
        let file=join(dir,`.cloudsync-${scope}.json`)
        if(at.area==='human'&&isSettingsPath(at.rel)){
          const privateRoot=join(dir,SETTINGS_ACCOUNT_PARTITION)
          accountKey=settingsAccountKeyOf(createHash('sha256').update(id,'utf8').digest())
          const partition=join(privateRoot,accountKey)
          if(![dir,privateRoot,partition].every((p)=>lstatSync(p).isDirectory()))return null
          file=join(partition,SETTINGS_SYNC_SHADOW)
        }
        if(!lstatSync(file).isFile())return null
        raw=readFileSync(file,'utf8')
      }catch{return null}
      let entry:any;try{entry=JSON.parse(raw)?.files?.[at.rel]}catch{return null}
      if(!entry||!Number.isSafeInteger(entry.seq)||entry.seq<1||typeof entry.hash!=='string'||!/^[a-f0-9]{64}$/.test(entry.hash))return null
      const base=typeof entry.base==='string'&&sha256(Buffer.from(entry.base))===entry.hash?entry.base:undefined
      return {seq:entry.seq,hash:entry.hash,...(base!==undefined?{base}:{}),pending:entry.pending!=null,...(accountKey!==undefined?{accountKey}:{})}
    },
  }
}
