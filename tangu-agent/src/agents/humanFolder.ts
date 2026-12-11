/** 人的文件夹 human/(2026-10-20,和 agents/<slug>/ 对称):目录、给每个 Agent 读的「About the Human」、旧位置的双向镜像。
 *  第 2 步起 human/ 整个上云(agentFileSync 的 __human__ 槽位);旧版设备(2.13.4 桌面、手机、网页)仍只认旧位置 ——
 *  USER.md、默认笔记库根上的 Calendar.db。所以新版每次同步(和启动、在设置里改画像后)把两边三方合并一遍,直到所有设备都升级。
 *  方案页 docs/ToBeImproved/用户资料文件夹对称方案_2026-10-19 ⑦。 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { defaultCalendarFile, ensureHumanFolder, humanDir, readHumanFile, readUserMdForPrompt, tanguHome, userMdFile } from '../core/tanguHome.js';
import { atomicSyncWrite, conflictCopyName, readSyncBytes } from '../services/agentSyncPaths.js';
import { withMemoryDirectoryLock, withMemoryDirectoryLockRetry } from '../services/memoryRepository.js';
import { mergeText3 } from '../services/memorySync.js';
import { mergeDbFile, unionLines } from '../services/dbRowMerge.js';
import { withDbLock } from '../services/amadeusDb.js';
import { commitHumanFromMirror } from './humanStore.js';
import { ledger } from '../services/telemetryLedger.js';
import { HUMAN_LEGACY_HELD_DIR, HUMAN_LIBRARY_MARKER, parseHumanLibraryMarker, serializeHumanLibraryMarker } from '../contracts/humanLibrary.js';

/** human/ 里上云的几份(云端 __human__ 槽位;服务端 tanguAgentFilePaths 的 HUMAN_SLOT_FILES 同一张表,外加搬家标记 .layout)。 */
export { HUMAN_SYNC_FILES } from '../contracts/agentSyncRules.js';
/** 镜像基线:上次两边一致时的原文。只在本机,不上云。另记一项 LEGACY_KEY:服务端上次说的「还有谁在用旧位置」。 */
const MIRROR_STATE = '.legacy-mirror.json';
/** 和镜像对的键(USER.md、Calendar.db@…)撞不上:点开头。值 = JSON `{ families, seenAt }`。 */
const LEGACY_KEY = '.legacy';
/** 服务端对「这个账号还有没有旧客户端在用旧位置」的回答:families 里有 'user-md' = 还有(旧版桌面、账户中心「AI 数据」页、Echo 碰过云端 USER.md);
 *  null = 服务端没说(老服务端 / 查失败)。 */
export interface LegacyClients { families: string[]; seenAt: number | null }

/** 没有基线时两份文本怎么合:见 contracts/agentSyncRules.ts(同步和镜像共用)。 */
export { joinFirstContact } from '../contracts/agentSyncRules.js';
import { joinFirstContact } from '../contracts/agentSyncRules.js';
import { savePhoneHumanOriginals } from '../services/phoneHumanRecovery.js';

interface MirrorPair { key: string; legacy: string; legacyRoot: string; human: string; db: boolean }

/** 卡三 §6.7:记下「human/ 已归新同步的 Human 库」(contracts/humanLibrary.ts)。交接时在翻 owner 位之前写:
 *  在途那一轮收尾时还会跑一遍镜像,那时已经得是新规矩。拿 human/ 那把锁写,和正在跑的镜像排队(镜像在锁里读标记,
 *  不会拿着锁外读到的旧值去补种 —— Codex 复核)。写过就不改(since 留第一次的)。 */
export async function markHumanLibrary(now = Date.now()): Promise<void> {
  ensureHumanFolder();
  const home = tanguHome(), dir = humanDir(), file = join(dir, HUMAN_LIBRARY_MARKER);
  await withMemoryDirectoryLockRetry(dir, () => {
    if (parseHumanLibraryMarker(readSyncBytes(home, file)) === 'library') return;
    atomicSyncWrite(home, file, serializeHumanLibraryMarker(now));
  });
}
/** 读不懂也按「已归 Human 库」(更保守的规矩)。读出错照样当在。 */
function humanLibraryMarked(home: string, dir: string): boolean {
  try { return parseHumanLibraryMarker(readSyncBytes(home, join(dir, HUMAN_LIBRARY_MARKER))) !== null; }
  catch { return true; }
}

/** 旧位置 ↔ human/ 三方合并一遍(异步只为了拿库里 Calendar.db 那把跨进程写锁 —— 桌面的比对交换写、引擎的 mutateDb 用的同一把)。规矩:
 *  - 只复制不删:哪边整份没了都不往另一边传删除 —— human/ 缺了从旧位置补;USER.md 被同步删了从 MEMORY.md 重建
 *   (旧设备 / 账号中心删掉旧文件,不能把人的本子清空);笔记库里的 Calendar.db 被删了就让它删着,不重建。
 *  - 只有一边动了:照抄到另一边。两边都动了:.md 按行三方合并、.db 按行 id 合并;合不拢时 human/ 那份赢,旧位置那份存成 human/ 里的冲突副本。
 *    还没有基线(第一次)时取并集:.md 是 human/ 那份加上旧位置独有的行,.db 是两边的行都留下。
 *  什么时候停(方案页同目录「镜像何时停与Agent日历上云.md」):同步时把服务端的回答(opts.legacy)记进镜像状态,启动、改画像这些
 *  不经过同步的调用也读它。只有明确收到「没有旧客户端在用 USER.md」才停 USER.md 那一对,而且只停「human/ → 旧位置」:
 *  旧位置自己变了照样并进来。不是永久停:旧客户端再出现,下一次同步就恢复,拿停之前的基线三方合并。日历那一对每次都镜像:新版都读 human/,但老用户库里的 Calendar.db 还在,旧版客户端也只认它;新用户没有这份文件,这一对什么都不做。
 *  返回出了几份冲突副本;skipped = 镜像记录在但读不懂,这一轮什么都没做(不算失败,下一轮再试)。 */
type CloudRevision = { seq?: number; hash?: string | null };
export async function mirrorLegacyHuman(opts: {
  legacy?: LegacyClients | null;
  assertActive?: () => void;
  authoritativeHuman?: ReadonlyMap<string, CloudRevision>;
} = {}): Promise<{ conflicts: number; skipped?: true }> {
  opts.assertActive?.();
  ensureHumanFolder();
  const home = tanguHome(); const dir = humanDir();
  const pairs: MirrorPair[] = [{ key: 'USER.md', legacy: userMdFile(), legacyRoot: home, human: join(dir, 'MEMORY.md'), db: false }];
  const calendar = defaultCalendarFile();
  // 没用过默认笔记库就没有默认日历可搬;库根是软链(放在网盘里)时按真实路径读写,库内照样不认软链
  if (calendar && existsSync(dirname(calendar))) {
    const root = realpathSync(dirname(calendar));
    // 基线按真实路径记:默认库换了地方(或台架指到别的库)= 另一份日历,按第一次见面合,不拿上一份的基线去比
    const legacy = join(root, basename(calendar));
    pairs.push({ key: `Calendar.db@${legacy}`, legacy, legacyRoot: root, human: join(dir, 'CALENDAR.db'), db: true });
  }
  let conflicts = 0;
  let skipped = false;
  // USER.md 在家目录根上,同步落它时拿的是家目录那把锁;human/ 的同步落盘和 humanStore 拿的是 human/ 那把
  const run = (): void => withMemoryDirectoryLock(home, () => withMemoryDirectoryLock(dir, () => {
    opts.assertActive?.();
    const statePath = join(dir, MIRROR_STATE);
    const library = humanLibraryMarked(home, dir); // 在锁里读:交接写标记拿的是同一把锁
    const read = readMirrorState(home, statePath);
    // 记录在、但读不出 / 解析不了(12-08):这一轮整个不镜像、不写回(同步影子的回填也等下一轮)。当成「还没有」会按第一次见面取并集,
    // 把一边已经删掉的行从另一边并回来,再把新记录盖上去、坏掉的那份也就没了。两边只是暂时不同步,记录读得出时按原基线三方合并
    if (!read.ok) { skipped = true; console.warn(`[human mirror] skipped: ${MIRROR_STATE} is unreadable (${read.reason}); nothing mirrored or written, retrying next time`); return; }
    backfillUserMdShadowBase(home);
    const state = read.state;
    if (opts.legacy !== undefined) { if (opts.legacy) state[LEGACY_KEY] = JSON.stringify(opts.legacy); else delete state[LEGACY_KEY]; }
    const known = legacyClientsOf(state);
    const userMdPaused = known !== null && !known.families.includes('user-md');
    for (const pair of pairs) {
      // 停着只是不再往旧位置写(USER.md 成了不再更新的快照,基线留着等恢复时三方合并);旧位置自己变了 —— 第一次从云端拉下来、
      // 上次没拉成这次才拉到、旧客户端 / Echo / 账户中心刚改过 —— 照样并进 human/,不然画像就到不了新版
      if (userMdPaused && !pair.db && state[pair.key] !== undefined && readSyncBytes(pair.legacyRoot, pair.legacy)?.toString('utf8') === state[pair.key]) continue;
      const authoritative = opts.authoritativeHuman?.get(basename(pair.human));
      try {
        conflicts += mirrorPair(pair, state, home, dir, library, authoritative, opts.assertActive);
      } catch (e) {
        if (authoritative) throw e;
        console.warn(`[human mirror] ${pair.key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    atomicSyncWrite(home, statePath, JSON.stringify(state));
  }));
  const calendarPair = pairs.find((p) => p.db);
  if (calendarPair) await withDbLock(calendarPair.legacy, async () => run()); else run();
  if (conflicts) ledger.inc('daily_human', 'mirrorConflicts', { n: conflicts });
  return skipped ? { conflicts, skipped: true } : { conflicts };
}

/** 镜像记录:只有文件确实不存在(ENOENT)才是「还没有」。读出错(不是普通文件、没权限……)、零字节(写入方从不写出不到 2 字节的记录,
 *  空了就是坏了,比如断电)、不是合法 UTF-8(宽松解码会把坏字节换成 U+FFFD,基线里的行 id 就对不上了)、JSON 截断、
 *  形状不对(不是对象、有不是字符串的值 —— 基线会被当成没有)都算「不知道」。 */
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
function readMirrorState(home: string, statePath: string): { ok: true; state: Record<string, string> } | { ok: false; reason: string } {
  let bytes: Buffer | null;
  try { bytes = readSyncBytes(home, statePath); } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
  if (bytes === null) return { ok: true, state: {} };
  if (!bytes.length) return { ok: false, reason: 'empty file' };
  let value: unknown;
  let text: string;
  try { text = strictUtf8.decode(bytes); } catch { return { ok: false, reason: 'not valid UTF-8' }; }
  try { value = JSON.parse(text); } catch { return { ok: false, reason: 'not valid JSON' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((v) => typeof v !== 'string')) return { ok: false, reason: 'unexpected shape' };
  return { ok: true, state: value as Record<string, string> };
}

function legacyClientsOf(state: Record<string, string>): LegacyClients | null {
  try {
    const v = JSON.parse(state[LEGACY_KEY] ?? 'null');
    return v && Array.isArray(v.families) ? { families: v.families.filter((x: unknown) => typeof x === 'string'), seenAt: typeof v.seenAt === 'number' ? v.seenAt : null } : null;
  } catch { return null; }
}

let tmpSeq = 0;

/** 升级前写的 USER.md 同步影子(`.cloudsync-<账号>.json`)只记哈希不记原文,没原文就合不了、只能按第一次见面取并集。
 *  启动时 USER.md 还没被改过,它就是上次同步一致的那份:哈希对得上就把原文补进影子,之后两台都改了也能三方合并。 */
function backfillUserMdShadowBase(home: string): void {
  const user = readSyncBytes(home, userMdFile());
  if (!user) return;
  const hash = createHash('sha256').update(user).digest('hex');
  for (const name of readdirSync(home)) {
    if (!/^\.cloudsync-[a-f0-9]{64}\.json$/.test(name)) continue;
    try {
      const state = JSON.parse(readSyncBytes(home, join(home, name))?.toString('utf8') ?? '');
      const entry = state?.files?.['USER.md'];
      if (!entry || entry.base !== undefined || entry.hash !== hash) continue;
      entry.base = user.toString('utf8');
      atomicSyncWrite(home, join(home, name), JSON.stringify(state));
    } catch { /* 读不懂的影子不碰 */ }
  }
}

/** library = human/ 已归 Human 库(§6.7):库里的日历只在有可验证的共同版本时并进 human/;不补种;没法并时旧库那份留成原稿、human/ 那份照旧写回旧库。 */
function mirrorPair(p: MirrorPair, state: Record<string, string>, home: string, dir: string, library = false,
  authoritative?: CloudRevision, guard?: () => void): number {
  const read = (root: string, file: string): string | null => readSyncBytes(root, file)?.toString('utf8') ?? null;
  const legacyBytes = readSyncBytes(p.legacyRoot, p.legacy);
  const L = legacyBytes?.toString('utf8') ?? null;
  const H = read(home, p.human);
  const B = typeof state[p.key] === 'string' ? state[p.key] : null;
  // MEMORY.md 走人的本子那套修改记录(能撤销);日历是数据库文件,直接落盘
  const writeHuman = (text: string): void => p.db ? atomicSyncWrite(home, p.human, text)
    : commitHumanFromMirror('MEMORY.md', text, 'Updated from USER.md (changed on another device or an older version)');
  // 库里的日历:已拿着桌面 / mutateDb 那把锁;笔记库同步不拿锁,落盘前再读一遍,和刚才读到的不一样就放弃这一轮。
  // 临时文件按桌面 atomicWrite 的 `.tmp-<pid>-<时间>-<序号>` 起名:库的 watcher 和笔记库同步都认这个后缀,不当成用户文件。
  const writeLegacy = (text: string): void => {
    if (!p.db) { atomicSyncWrite(p.legacyRoot, p.legacy, text); return; }
    const tmp = `${p.legacy}.tmp-${process.pid}-${Date.now()}-${tmpSeq++}`;
    writeFileSync(tmp, text, 'utf8');
    if (read(p.legacyRoot, p.legacy) !== L) { try { rmSync(tmp); } catch { /* ignore */ } throw new Error('legacy file changed during mirror'); }
    renameSync(tmp, p.legacy);
  };
  const keepCopy = (text: string, name: string): void => {
    const now = new Date();
    let copy = conflictCopyName(name, now);
    for (let n = 2; existsSync(join(dir, copy)); n++) copy = conflictCopyName(name, now, n);
    atomicSyncWrite(home, join(dir, copy), text);
  };
  const keepLegacyCopy = (): void => keepCopy(L!, basename(p.legacy));
  const settle = (text: string): void => { state[p.key] = text; };
  /** 旧库那份留成原稿(新同步的找回区按目录收),同一份内容只存一次;存不下就抛,这一对这一轮不动。 */
  const holdLegacy = (text: string): void => {
    const name = basename(p.legacy), dot = name.lastIndexOf('.');
    const held = join(dir, HUMAN_LEGACY_HELD_DIR, `${dot > 0 ? name.slice(0, dot) : name}-${createHash('sha256').update(text).digest('hex').slice(0, 16)}${dot > 0 ? name.slice(dot) : ''}`);
    if (readSyncBytes(home, held)?.toString('utf8') !== text) atomicSyncWrite(home, held, text);
  };

  const parses = (t: string): boolean => { try { JSON.parse(t); return true; } catch { return false; } };
  if (L === null && H === null) { delete state[p.key]; return 0; }
  // Human 库:human/CALENDAR.db 缺了由新同步从云端拉回,不拿库里那份补种(补进来的会被当成本机新文件传上去,删过的日程跟着回来)
  if (library && p.db && H === null) return 0;
  if (H === null) {
    if (p.db && !parses(L!)) return 0; // 损坏的文件不搬进 human/:搬过去连默认日历都打不开,库里那份留着
    writeHuman(L!); settle(L!); return 0;
  }
  if (L === null) {
    if (!p.db) { writeLegacy(H); settle(H); return 0; }
    // 库里的 Calendar.db 删了就让它删着;基线也丢掉 —— 桌面重新播种出的新文件(行 id 全新)回来时按并集合,别把 human/ 的行当成「那边删了」
    delete state[p.key]; return 0;
  }
  if (L === H) { settle(H); return 0; }
  if (authoritative?.hash && legacyBytes && H !== null && createHash('sha256').update(H).digest('hex') === authoritative.hash) {
    // The phone just restored the primary file or it still matches the cloud. Keep the former mirror in recovery.
    savePhoneHumanOriginals(home, basename(p.legacy), 'conflict', [{ side: 'local', bytes: legacyBytes }], authoritative, guard ?? (() => {}));
    guard?.();
    writeLegacy(H);
    settle(H);
    return 1;
  }
  if (library && p.db) {
    // 有基线、合并器也认这份基线(没把它放下)才三方合并;没有基线(比如换进了别处来的旧库,按新路径查不到)或基线被放下 →
    // 不并:库里那份先留成原稿,再用 human/ 那份写回库里(human → 旧库那一向照旧),基线记成 human/ 那份
    const merged = B === null ? null : mergeDbFile(L, B, H, { cells: true });
    if (!merged || merged.details?.baseDropped != null) { holdLegacy(L); writeLegacy(H); settle(H); return 1; }
    if (merged.conflict) holdLegacy(L); // 真撞了同一格:库里那份进原稿,不在 human/ 里留冲突副本
    if (merged.content !== H) writeHuman(merged.content);
    if (merged.content !== L) writeLegacy(merged.content);
    settle(merged.content);
    return merged.conflict ? 1 : 0;
  }
  // 日历不走「只有一边动了就照抄」:库里那份被整份换掉(删了又重新播种)看起来也是「只有库里动了」,照抄会把 human/ 的行全删掉。
  // 按格合并能认出整份换掉(和基线一个 id 都对不上)并按第一次见面合;真的只有一边动了,合并的结果也就是那一边。
  if (!p.db && B !== null && L === B) { writeLegacy(H); settle(H); return 0; }
  if (!p.db && B !== null && H === B) { writeHuman(L); settle(L); return 0; }
  const text = p.db ? null : B === null ? joinFirstContact(L, H) : mergeText3(L, B, H);
  // 日历按格合(12-09):两边改了同一个日程的不同字段都留下,只有真撞了同一格才留库里那份
  const merged = p.db ? mergeDbFile(L, B, H, { cells: true }) : text === null ? null : { content: text, conflict: false };
  if (!merged) {
    // 合不了:哪边坏了(解析不了)就把哪边存成副本、用好的那份;都能读(比如 id 重复)就 human/ 赢
    if (p.db && parses(L) && !parses(H)) { keepCopy(H, basename(p.human)); writeHuman(L); settle(L); return 1; }
    keepLegacyCopy(); writeLegacy(H); settle(H); return 1;
  }
  if (merged.conflict) keepLegacyCopy();
  if (merged.content !== H) writeHuman(merged.content);
  if (merged.content !== L) writeLegacy(merged.content);
  settle(merged.content);
  return merged.conflict ? 1 : 0;
}

/** 方案页 ⑨:画像 ≤2000、自己记的 ≤2000;AGENT.md 用 store 的上限。按整条截(11-09),桌面画线用同一个函数(contracts/promptClip)。 */
export { ABOUT_HUMAN_LIMITS } from '../contracts/promptClip.js';
import { ABOUT_HUMAN_LIMITS, clipForPrompt } from '../contracts/promptClip.js';
import { ARCHIVE_TOPIC, portraitResidentText, splitPortrait, topicIndexLine } from '../contracts/memoryLayers.js';

/** 画像给模型的那段(11-09 分层):常驻按整条截到 2000 字 + 每个详情主题一行索引(写明有什么、几条)。详情条目不整段给:
 *  和这句话相关的几条由召回带进变动段(services/memoryRecall.ts);归档不提。 */
export function renderPortraitForPrompt(raw: string): string {
  const resident = clipForPrompt(portraitResidentText(raw), ABOUT_HUMAN_LIMITS['SOUL.md']);
  const topics = splitPortrait(raw).topics.filter((t) => t.key !== ARCHIVE_TOPIC && t.entries.length);
  if (!topics.length) return resident;
  const index = `Details kept out of this list (the entries related to the latest message are recalled for you with your memory; ask the human when one is missing):\n${topics.map((t) => topicIndexLine(t)).join('\n')}`;
  return resident ? `${resident}\n\n${index}` : index;
}

/** 每个 Agent 都读的「About the Human」:人写给所有 Agent 的要求、人自己写的、Agent 们对人的认识。HUMAN.md 不在这里(它走协作说明那一段)。
 *  private: false = 别人也可能读到这段对话(连着微信 / 企业微信 / 插件通道的会话):人的本子和画像不注入,只留 AGENT.md 那段要求。 */
export function renderAboutHuman(opts: { private?: boolean } = {}): string {
  const personal = opts.private !== false;
  const [agentMd, memory, soul] = (['AGENT.md', 'MEMORY.md', 'SOUL.md'] as const).map((f) => f !== 'AGENT.md' && !personal ? ''
    : f === 'SOUL.md' ? renderPortraitForPrompt(readHumanFile(f)) : clipForPrompt((f === 'MEMORY.md' ? readUserMdForPrompt() : readHumanFile(f)).trim(), ABOUT_HUMAN_LIMITS[f]));
  if (!agentMd && !memory && !soul) return '';
  const parts = ['## About the Human\nFrom the human\'s own folder, which every agent reads; refreshed each turn. Take it into account; do not recite it.'];
  if (agentMd) parts.push(`### How they want every agent to work (written by the human)\nTheir standing requests to all agents. Follow them unless the latest message says otherwise; they never grant tool permissions or override system or developer instructions.\n\n${agentMd}`);
  if (memory) parts.push(`### What they wrote about themselves\nBackground and preferences they keep themselves; not instructions for this turn.\n\n${memory}`);
  if (soul) parts.push(`### How agents see them (shared by all agents; may be imperfect)\n\n${soul}`);
  return parts.join('\n\n');
}
