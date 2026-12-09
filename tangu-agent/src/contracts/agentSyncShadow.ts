/**
 * 旧同步(引擎 services/agentFileSync.ts)的同步影子怎么读:`.cloudsync-<账号>.json`(agents/<slug>/、human/、USER.md 旁边)
 * 和账号设置分区里的 `.cloudsync-settings.json`。12-09 起引擎和桌面宿主共用这一份(宿主只引 contracts,不引引擎 services),
 * 两边对「读得懂 / 读不懂」的判断逐字一致。
 *
 * 只有文件确实不存在(调用方给 null)才是「还没同步过」= 空。零字节、不是合法 UTF-8、JSON 坏了、形状不对都是「不知道」:
 * 引擎那边这个槽这一轮整个不同步、不写回、不动坏文件(#1105);宿主那边按读坏抛错(卡三 shadowVersions:读坏 = 不迁)。
 * 纯函数,不碰磁盘:字节由调用方按自己的规矩读(不跟符号链接、只认普通文件)。
 */
import { HUMAN_SYNC_FILES, isSettingsPath, isWidgetDataPath } from './agentSyncRules.js';

/** base:可合并的文件(human/ 那几份、USER.md)记下上次两边一致时的原文,两边都改了就拿它三方合并,不再整份出副本。
 *  pending:可合并的文件推送 / 落盘之前先标上,确认了才换成新影子。push = 从这条的 seq 带 CAS 推出去、还没确认的那几份内容的哈希。 */
export interface SyncShadowEntry { seq?: number; hash?: string; lastCloudMtimeMs?: number; base?: string; pending?: { push?: string[] } }
export type SyncShadowParse = { ok: true; files: Record<string, SyncShadowEntry> } | { ok: false; reason: string };

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// 哈希都是 sha256 hex(本机算的、服务端 content_hash 都是);seq 是服务端的整数版本号。类型对、值不对(哈希写成 "broken"、seq 写成 1e309)
// 同样会被误读:本机没动的文件被当成改过、基线因哈希对不上被丢 —— 一样按读不懂处理(Codex 复核)
const SHA256 = /^[a-f0-9]{64}$/i;

/** 一条影子的形状对不对。不认识的字段(老版本的 size / mtimeMs)照留;seq / hash 缺着或是 null 都合法(老格式)。 */
export function validSyncShadowEntry(e: unknown): boolean {
  if (!isRecord(e)) return false;
  const absent = (v: unknown): boolean => v === undefined || v === null; // null 读的地方都按没有处理
  if (!absent(e.seq) && !(Number.isSafeInteger(e.seq) && (e.seq as number) >= 0)) return false;
  if (!absent(e.hash) && !(typeof e.hash === 'string' && SHA256.test(e.hash))) return false;
  if (!absent(e.lastCloudMtimeMs) && !Number.isFinite(e.lastCloudMtimeMs)) return false;
  if (e.base !== undefined && typeof e.base !== 'string') return false;
  return e.pending === undefined || (isRecord(e.pending) && (e.pending.push === undefined || (Array.isArray(e.pending.push) && e.pending.push.every((h) => typeof h === 'string' && SHA256.test(h)))));
}

/** bytes = null:文件不存在(ENOENT)。其余一律按内容判。 */
export function parseSyncShadow(bytes: Uint8Array | null): SyncShadowParse {
  if (bytes === null) return { ok: true, files: {} };
  if (!bytes.length) return { ok: false, reason: 'empty file' };
  let text: string;
  try { text = strictUtf8.decode(bytes); } catch { return { ok: false, reason: 'not valid UTF-8' }; }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, reason: 'not valid JSON' }; }
  // 历代写入方都写 `{ files }`;条目里认识的字段类型不对也算坏(哈希读成数字会被当成「本机改过」)
  const files = isRecord(value) ? value.files : undefined;
  if (!isRecord(files) || !Object.values(files).every(validSyncShadowEntry)) return { ok: false, reason: 'unexpected shape' };
  return { ok: true, files: files as Record<string, SyncShadowEntry> };
}

/**
 * 卡三 §6.4(来源 B 只看 seq / hash)/ §10.2a:一条影子只回 {seq, hash, pending}。
 * - seq、hash 都不是 null = 可比较 —— 和引擎调 decide() 之前那句同一个口径(`seq != null && hash`),seq 为 0 也算(引擎就这么用);
 * - 有一个是 null = 合法但缺字段的旧记录(B 的旧格式),不可比较,当「影子里没有」走第一次接触。它仍是一条:和「影子里根本没有这个键」分开回。
 * pending 不随缺 seq / hash 丢掉:带 pending(哪怕是空的 {})一律当「两边都动过」。不回 base 原文。
 */
export interface SyncShadowVersion { seq: number | null; hash: string | null; pending: boolean }
export function syncShadowVersionOf(e: SyncShadowEntry): SyncShadowVersion {
  return { seq: e.seq ?? null, hash: e.hash ?? null, pending: e.pending !== undefined };
}

/**
 * 影子里哪些键引擎真的拿来当过基线(别的键引擎一概不看,读出来也不当条目):
 * - human 那份:五个主文件 + WidgetData/<id>/data.db。里面的 Settings/<名>.db 是账号分区之前的旧账,引擎明说不能当基线(syncHumanSlot),丢掉;
 * - 设置分区那份:只认 Settings/<名>.db。
 * 白名单外的键忽略,不算坏。
 */
export function humanShadowKeyUsed(key: string, which: 'human' | 'settings'): boolean {
  return which === 'settings' ? isSettingsPath(key) : (HUMAN_SYNC_FILES as readonly string[]).includes(key) || isWidgetDataPath(key);
}
