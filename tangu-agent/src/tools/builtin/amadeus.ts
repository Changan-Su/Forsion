import { VaultCutoverWriteError } from '../../core/amadeusWorkProtocol.js';
import { amadeusWorkLifecycle } from '../../services/amadeusWorkLifecycle.js';
/**
 * Amadeus 笔记库 + Calendar 日程工具(双后端:host 本地磁盘 / 云端 brain.amadeus)。
 *
 * host 形态:工具跑在 agent 进程里(node:fs),**够不到**渲染端的 window.amadeus / stores,
 * 所以直接读写磁盘上的 vault。Amadeus 数据格式很简单:
 *   - 笔记 = 带 `<!-- a N -->` HTML 注释块标记的 markdown(.md)。
 *   - 多维表 = 独立 .db JSON 文件。日程 = 某 .db 里 `calendarDate` 列的行,值 = 字符串
 *     `start[/end]`,每侧 `YYYY-MM-DD`(全天)或 `YYYY-MM-DDTHH:mm`(带时刻)。
 * 极小的格式助手在此就地实现(不 import desktop/shared —— agent 要独立可 vendor);写 .db
 * 保持与桌面 serializeDb 同款(2 空格缩进 + 尾换行),桌面 parseDb 才接受、git 可 diff。
 *
 * Desktop uses the pinned local vault or the scoped notes API for a verified independent online library.
 * Worker keeps its existing default-vault API for notes and calendars.
 * .db 读-改-写在云端带 baseSeq 乐观锁,409 冲突用服务端回带的最新内容重放一次。
 * 默认日历 human/CALENDAR.db 两个后端都有:本机是引擎家目录里的文件,云端是 server 的 `__human__`(版本比对写,409 重读重放一次)。
 *
 * 待办(11-07):用户的待办列表 = 带勾选列的日历表里的行(desktop TodoListView 收 calendarMembers 里有 checkboxCol 的成员,
 * 有没有日期都收,没日期的进「未排期」)。所以日历工具同时是待办工具:create 可以不给 start(= 无日期待办,日期格不写),
 * list 能列出无日期的行,create / edit 的 done 写第一个勾选列。待办是什么、怎么用,写在日历插件的 calendar-todos 技能里;
 * 这里只改工具定义(用户定:引擎系统提示不加待办段)。
 *
 * 缺省日历与过去的时间(11-09):一次真实会话里 Agent 面对三本日历挑了不是缺省的那本,还填了一个已经过去的时刻。
 * list_calendars 给缺省那本标 `default: true`(= 不带 calendar 时 create 实际落的那本,见 defaultCalOf);
 * create / edit 写进去的开始时间已经过去时,返回里带一句提示(只提示不拒绝,见 pastStartNote)。
 */
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import type { ToolProvider, ToolDef } from '../toolRegistry.js';
import type { AppProfile } from '../../seams/appProfile.js';
import type { ToolCapabilities, ToolContext } from '../toolTypes.js';
import { deps, isConfigured } from '../../seams/runtime.js';
import { AmadeusConflictError, AmadeusNotFoundError, HumanCalendarConflictError, type AmadeusBrain, type AmadeusNotes } from '../../seams/cloudBrain.js';
import { pageInstructionsForFile } from '../../services/pageInstructions.js';
import { isUntouchedCalendarSeed } from '../../contracts/dbRowMerge.js';
import { defaultCalendarFile, ensureHumanFolder, humanDir, tanguHome } from '../../core/tanguHome.js';
import { atomicSyncWrite, readSyncBytes } from '../../services/agentSyncPaths.js';
import { withMemoryDirectoryLock } from '../../services/memoryRepository.js';
import { detectZh } from '../../tui/i18n.js';
import { readAmadeusVault, type AmadeusVault } from '../../core/amadeusVault.js';
import { currentRunAmadeusVault, currentStandIn } from '../../seams/runContext.js';
import { phoneMode } from '../../core/phoneMode.js';

type VaultContext = Pick<ToolContext, 'amadeusVault'>;

export function selectedVault(ctx?: VaultContext): AmadeusVault {
  return ctx?.amadeusVault ?? currentRunAmadeusVault() ?? readAmadeusVault(() => cloudAmadeus()?.accountNamespace?.());
}

export function amadeusVaultPath(ctx?: VaultContext): string | null {
  const vault = selectedVault(ctx);
  return vault.kind === 'local' ? vault.root : null;
}

/** Resolve a relative path inside the selected local vault. */
function inVault(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const r = path.relative(root, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error(`path escapes the vault: ${rel}`);
  return abs;
}

// ── 笔记格式助手 ──────────────────────────────────────────────────────────
const FM_RE = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/; // 口径=desktop split.ts(空 fm 合法+收尾栅栏独占一行+容文件头 BOM)
const BLOCK_MARKER_RE = /^<!--\s*a\s+[A-Za-z0-9_-]+\s*-->\s*$/;
function toCleanMarkdown(md: string): string {
  const body = md.replace(FM_RE, '');
  return body
    .split('\n')
    .filter((l) => !BLOCK_MARKER_RE.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── .db / calendarDate 格式助手(镜像 desktop schema.ts / calDate.ts) ───────
type CellValue = string | number | boolean | string[] | null;
interface DbColumn {
  id: string;
  name: string;
  type: string;
  options?: string[];
}
interface DbRow {
  id: string;
  cells: Record<string, CellValue>;
}
interface DbFile {
  version: number;
  name: string;
  source?: { folder: string };
  columns: DbColumn[];
  rows: DbRow[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
function dbId(): string {
  return Math.random().toString(36).slice(2, 10);
}
function serializeDb(db: DbFile): string {
  return `${JSON.stringify(db, null, 2)}\n`;
}
function cellText(v: CellValue | undefined): string {
  if (v == null) return '';
  return Array.isArray(v) ? v.join(', ') : String(v);
}
function encodeCalDate(start: string, end?: string, allDay?: boolean): string {
  const s = allDay === true ? start.split('T')[0] : start;
  const e = end && allDay === true ? end.split('T')[0] : end;
  if (!DATE_RE.test(s)) throw new Error(`invalid start "${start}" (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)`);
  if (e && !DATE_RE.test(e)) throw new Error(`invalid end "${end}" (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)`);
  return e ? `${s}/${e}` : s;
}
function decodeCalDate(v: CellValue | undefined): { start: string; end?: string; allDay: boolean } | null {
  if (typeof v !== 'string' || !v) return null;
  const [start, end] = v.split('/');
  if (!DATE_RE.test(start)) return null;
  const cleanEnd = end && DATE_RE.test(end) ? end : undefined;
  return { start, end: cleanEnd, allDay: !start.includes('T') && !(cleanEnd ?? '').includes('T') };
}
/** 待办勾选列 = desktop isCheckboxCol(resolveBaseType(type) === 'checkbox'):primitive checkbox + 内置 todo 类型。
 *  引擎没有渲染端的属性注册表,插件注册的、baseType 为 checkbox 的自定义类型这里认不出(当作没有勾选列)。
 *  取第一个 = desktop firstCheckboxCol(默认日历和未单独配过的库,待办列表用的就是它)。 */
const isDoneCol = (c: DbColumn): boolean => c.type === 'checkbox' || c.type === 'todo';
const doneColOf = (db: DbFile): DbColumn | undefined => db.columns.find(isDoneCol);
/** 勾上 = true,取消 = 删掉这一格:和 desktop 勾待办的 setAggCell(next ? true : undefined) 同款,读按 `=== true`。 */
function setDone(cells: Record<string, CellValue>, col: DbColumn, done: boolean): void {
  if (done) cells[col.id] = true;
  else delete cells[col.id];
}
/** 可选字符串参数:没给 / null = undefined;给了就去掉首尾空白(空串 = 显式清空)。 */
function optStr(v: unknown): string | undefined {
  return v == null ? undefined : String(v).trim();
}
/** 可选布尔参数:模型偶尔把 true / false 写成字符串。 */
function optBool(v: unknown): boolean | undefined {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return undefined;
}
/** 没有勾选列的表不是待办来源:无日期的行在桌面哪儿都不显示(日历没日期,待办列表不收这张表),写进去 = 凭空消失。
 *  ⚠️别建议「那就给个日期」:带日期的行只上日历,照样进不了待办列表(Codex 评审);默认日历自己也可能没有勾选列(网页上收编来的旧日历)。 */
function noDoneCol(cal: Cal, what: string): Error {
  return new Error(
    `calendar "${cal.db.name}" has no checkbox column, so ${what}: it holds calendar events, not to-dos. ` +
      'Put to-dos in a calendar whose amadeus_list_calendars entry has a todoColumn (normally the default one, human://CALENDAR.db). ' +
      'If none has one, tell the user: a dated row in a calendar without a checkbox column shows on the calendar but never in the to-do list.',
  );
}

/** DATE_RE 只管写法;这里再核一遍是不是真有这一天、这个时刻。 */
function isRealCalTime(t: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(t);
  if (!m) return false;
  const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || day < 1 || day > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  return m[4] === undefined || (Number(m[4]) < 24 && Number(m[5]) < 60);
}
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** 云端认「已经过去」的余量:地球上最晚的时区是 UTC−12,早于「UTC 现在 − 12 小时」的时刻在哪个时区看都过去了。 */
const ANYWHERE_PAST_MS = 12 * 3_600_000;
/**
 * 刚写进去的开始时间已经过去时,给模型的一句提示;没过去 / 没日期 = 空串。只提示不拒绝:补记已发生的事是正当用法。
 * `value` 是写进日期格的值(encodeCalDate 之后的:allDay 去掉了时刻)。只看开始时间:结束时间还没到也照报
 * (晚上十点多写「20:00–23:00」正是要提醒的那种;真是进行中的事,提示里说了留着就行)。
 *
 * 「现在」用哪个钟:
 *  - host:引擎和用户在同一台机器上,用进程的本地时钟(和系统提示的 Current Date、get_datetime 同一个口径)。
 *  - 云端:请求里没有用户的时区,worker 的钟不代表用户。只在「哪个时区看都已经过去」时才报(UTC 现在 − 12 小时为界),
 *    提示里写明用的是 UTC、不知道用户时区。⚠️代价:同一天里晚了几小时的那种在云端报不出来,要等客户端随请求带上时区。
 *    别为了报得出来改成拿 worker 的钟直接比:UTC 的 worker 对东八区用户会把「今晚八点」在下午就报成过去。
 */
export function pastStartNote(value: CellValue | undefined, host: boolean, now: Date = new Date()): string {
  const d = decodeCalDate(value);
  // 写法对、但不是真实日期 / 时刻的(2 月 31 日、47 点)不判:桌面会把它归到别的日子,照字面比会把将来的事报成过去
  if (!d || !isRealCalTime(d.start) || (d.end && !isRealCalTime(d.end))) return '';
  const p2 = (n: number): string => String(n).padStart(2, '0');
  // 和 start 同一个写法(YYYY-MM-DDTHH:mm),字符串直接比大小
  const ref = host
    ? `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}T${p2(now.getHours())}:${p2(now.getMinutes())}`
    : new Date(now.getTime() - ANYWHERE_PAST_MS).toISOString().slice(0, 16);
  const isPast = (t: string): boolean => (t.includes('T') ? t < ref : t < ref.slice(0, 10));
  if (!isPast(d.start)) return '';
  const timed = d.start.includes('T');
  const clock = host
    ? `it is now ${timed ? ref : ref.slice(0, 10)} (${WEEKDAYS[now.getDay()]}, this machine's local time)`
    : `it is now ${now.toISOString().slice(0, 16)} UTC, and the user's timezone is not known here, so this is only reported once it is past in every timezone`;
  return (
    `\nNote: this ${timed ? 'start' : 'date'} (${d.start}) is already in the past: ${clock}. ` +
    'If the user meant a time still to come (for example "later today"), correct it with amadeus_edit_event. ' +
    'If they are recording something that already happened, leave it as it is.'
  );
}

// ── 磁盘枚举/读写(host 后端的底层)──────────────────────────────────────────
async function walk(dir: string, root: string, pred: (name: string) => boolean, out: string[]): Promise<void> {
  let ents: import('node:fs').Dirent[];
  try {
    ents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await walk(abs, root, pred, out);
    else if (e.isFile() && pred(e.name)) out.push(path.relative(root, abs));
  }
}
async function listVault(root: string, pred: (name: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  await walk(root, root, pred, out);
  return out.sort();
}

// ── 后端抽象:host=本地磁盘 vault;否则=deps().brain.amadeus(云 vault API)──────
interface AmadeusBackend {
  /** vault 是否存在(local=目录存在;cloud=facet 即在,空 vault 也算存在)。 */
  exists(): boolean;
  /** write_note 前置:local 确保 vault 目录存在;cloud 无需(服务端隐式建路径)。 */
  ensureVault(): Promise<void>;
  /** 按文件名(basename)谓词列 vault 相对路径(已排序)。 */
  list(pred: (name: string) => boolean): Promise<string[]>;
  /** 读文本;不存在时抛错。seq 仅 cloud 有(乐观锁票据)。 */
  read(rel: string): Promise<{ content: string; seq?: number; fileId?: string; scope?: import('../../core/amadeusWorkProtocol.js').VaultLibraryScope }>;
  /** 写文本;overwrite=无条件覆盖(cloud force),否则带 baseSeq 乐观锁(local 忽略、永不冲突)。 */
  write(rel: string, content: string, opts?: { baseSeq?: number; overwrite?: boolean; expectedFileId?: string }): Promise<void>;
  /** 库里日历的读-改-写(只有本机):整段在 amadeusDb 的写锁里,和桌面、自动化、多维表工具互斥。没有 = 走 read + write(云端带版本)。 */
  mutateCalendar?(rel: string, apply: CalMutation): Promise<string>;
  /** 默认日历 + 「库里这份只是它的旧位置」的判定;这里没有默认日历 / 文件坏了 = null(退回全库日历)。 */
  human(): Promise<{ cal: Cal; isMirror(rel: string, db: DbFile): boolean } | null>;
  /** 默认日历的读-改-写;文件还没有时第一次写才建。 */
  mutateHuman(apply: CalMutation): Promise<string>;
  /** A local legacy mirror stays hidden even when the phone cannot reach its account calendar. */
  isLocalHumanMirror?(rel: string): boolean;
}

function localBackend(root: string | null): AmadeusBackend {
  return {
    exists: () => !!root && existsSync(root),
    ensureVault: async () => {
      if (root && !existsSync(root)) await fs.mkdir(root, { recursive: true });
    },
    list: (pred) => root ? listVault(root, pred) : Promise.resolve([]),
    read: async (rel) => {
      if (!root) throw new Error('No local Amadeus vault is available');
      return { content: await fs.readFile(inVault(root, rel), 'utf8') };
    },
    write: async (rel, content) => {
      if (!root) throw new Error('No local Amadeus vault is available');
      const abs = inVault(root, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      // 原子写(tmp+rename):vault 同时还有渲染端与桌面 main 两个写者/读者,直接 writeFile 会让
      // 别人读到半截 JSON —— 桌面 main 的 writeTextFile 早就是原子的,这边一直是漏的。
      const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, content, 'utf8');
      await fs.rename(tmp, abs);
    },
    human: async () => {
      try {
        const cal = readHumanCal();
        return cal && { cal, isMirror: (rel) => !!root && isHumanMirror(root, rel) };
      } catch {
        return null; // 跳过损坏的,同全库 .db
      }
    },
    mutateHuman: (apply) => mutateHumanCal(apply, !!root && existsSync(root)),
    mutateCalendar: async (rel, apply) => {
      if (!root) throw new Error('No local Amadeus vault is available');
      // 动态 import:amadeusDb 静态引用本文件
      const { mutateDb } = await import('../../services/amadeusDb.js');
      let msg = '';
      await mutateDb(rel, (db) => {
        const cal = toCal(rel, db as DbFile);
        if (!cal) throw new Error(`"${rel}" no longer has a calendarDate column`);
        const r = apply(cal);
        msg = r.msg;
        return r.ok;
      }, root);
      return msg;
    },
  };
}

function cloudAmadeus(): AmadeusBrain | null {
  if (!isConfigured()) return null;
  return deps().brain.amadeus ?? null;
}

function cloudBackend(facet: AmadeusNotes & Pick<AmadeusBrain, 'readHumanCalendar' | 'writeHumanCalendar'>, locale?: string, phone?: { signal?: AbortSignal }): AmadeusBackend {
  const human: AmadeusBackend['human'] = async () => {
    phone?.signal?.throwIfAborted();
    const r = await facet.readHumanCalendar?.(phone);
    phone?.signal?.throwIfAborted();
    if (!r) return null;
    // worker 容器的系统语言不代表用户:第一次新建时的名字跟这次 run 客户端报的界面语言
    const db = (r.data as DbFile | null) ?? emptyHumanCal(locale ? locale === 'zh' : undefined);
    const cal = toCal(HUMAN_CAL, db);
    if (!cal) return null;
    const ids = new Set(db.rows.map((row) => row.id));
    return {
      cal: { ...cal, version: r.version },
      // 云端没有镜像,旧位置是首读抄走那一刻的快照:里面有默认日历没有的行(抄走之后旧 worker 写的)就还算一本日历,事件不能从 Agent 眼前消失
      isMirror: (rel, old) => !!r.legacy?.endsWith(`/${rel}`) && (old.rows.every((row) => ids.has(row.id)) || isUntouchedCalendarSeed(serializeDb(old))),
    };
  };
  return {
    human,
    // 409 = 读过之后被网页 / 桌面同步改了:重读再重放一次,再冲突上抛。apply 就地改 db,每轮都要新读一份
    mutateHuman: async (apply) => {
      for (let replayed = false; ; replayed = true) {
        const h = await human();
        if (!h) throw new Error('human/CALENDAR.db is not available');
        const r = apply(h.cal);
        if (!r.ok) return r.msg;
        try {
          phone?.signal?.throwIfAborted();
          await facet.writeHumanCalendar!(h.cal.db, h.cal.version ?? null, phone);
          return r.msg;
        } catch (e) {
          if (phone && (e instanceof TypeError || (e instanceof Error && /^human calendar write 5\d\d:/.test(e.message)))) {
            phone.signal?.throwIfAborted();
            throw new PhoneCalendarUnavailable(e);
          }
          if (replayed || !(e instanceof HumanCalendarConflictError)) throw e;
        }
      }
    },
    exists: () => true,
    ensureVault: async () => {},
    list: async (pred) => {
      const entries = await facet.list();
      return entries
        .map((e) => e.path)
        .filter((p) => pred(p.slice(p.lastIndexOf('/') + 1)))
        .sort();
    },
    read: (rel) => facet.read(rel),
    write: async (rel, content, opts) => {
      await facet.write(rel, content, opts?.overwrite ? { force: true } : { baseSeq: opts?.baseSeq, ...(opts?.expectedFileId ? { expectedFileId: opts.expectedFileId } : {}) });
    },
  };
}

/** execMode='host' → 本地磁盘(与旧 host-only 行为逐字节一致);否则 → 云端 facet;两者皆无 → null。 */
/** 这些扩展名的结构(frontmatter + `<!-- a id -->` 块标记)会被 read 剥掉、被 write 的线性覆盖抹平。
 *  云端目前没有无损的 raw 读写 API → **宁可失败,也不许覆盖**(codex:描述里写 "never use" 不是执行层保护)。 */
const STRUCTURED_RE = /\.(mindmap\.md|excalidraw\.md|db)$/i;
/** 原生画布笔记按**内容**认(它就是普通 `.md`):frontmatter 里的 `amadeus_canvas` 单行 JSON =
 *  卡片坐标/连线/白板元素。只在 frontmatter 区找(正文里出现同名字样不算)。
 *  ⚠️不能用一条正则一路扫(codex 2026-08-17 P3):`[\s\S]*?` 再懒也**不受 `---` 约束**,
 *  正文里一行顶格的 `amadeus_canvas:`(比如文档示例)会让整篇笔记被误判成画布 → 云端写入被永久拒绝。
 *  改成先切出 frontmatter 块,再只在块内匹配键。 */
// ⚠️ fm 块的切法**必须**与共享层逐字同口径 —— 直接复用上面的 FM_RE(= desktop/shared/amadeus/compiler/split.ts
//    stripFrontmatter 的正则;tangu-agent 不 import desktop,所以是抄过来的等价正则,改那边须同步这里)。
//    曾经这里另有一条 FRONTMATTER_RE(Codex g2#1):收尾栅栏后不容空格 / 制表符 → 共享层认得的画布 fm 这里认不出,
//    闸放行、整篇覆盖抹掉几何;还会越过那种栅栏懒匹配到正文里下一个 `---`,把正文的键当成 fm。BOM 也由 FM_RE 容下(D-01)。
//    键只在整块里找:栅栏行本身不可能匹配 CANVAS_KEY_RE。
const CANVAS_KEY_RE = /^[ \t]*["']?amadeus_canvas["']?[ \t]*:/m;
export const hasCanvasFrontmatter = (raw: string): boolean => {
  const fm = FM_RE.exec(raw ?? '');
  return !!fm && CANVAS_KEY_RE.test(fm[0]);
};
const canvasRefusal = (rel: string): string =>
  `"${rel}" is a canvas note: its card coordinates, connectors and whiteboard elements live in the ` +
  '`amadeus_canvas` frontmatter key, which a full-file overwrite would destroy. There is no lossless way to edit it ' +
  'from here — `amadeus_read_note` strips frontmatter, so you cannot read that geometry back to preserve it. ' +
  'Ask the user to edit it in the app, or open it on a machine where the vault is a real directory and use the ' +
  'ordinary file tools (see the `amadeus-note-format` skill).';
/** 白板(.excalidraw.md)另说:它有自己的工具(board_read 读、board_edit 经应用改,tools/builtin/board.ts)。
 *  云端写白板第一期照旧拒(board_edit 只在本机 vault + 桌面窗口时有)。 */
const WHITEBOARD_RE = /\.excalidraw\.md$/i;
const whiteboardRefusal = (rel: string): string =>
  `"${rel}" is a whiteboard: these note tools would strip and overwrite its drawing data. ` +
  'Read it with board_read and change it with board_edit where those tools are available; otherwise ask the user to change it in the app.';
/** 脑图 / 数据库的那句逐字不动(amadeus.test.ts 钉着)。 */
export const structuredRefusal = (rel: string): string =>
  WHITEBOARD_RE.test(rel) ? whiteboardRefusal(rel) :
  `"${rel}" is a structured Amadeus file (mind map / whiteboard / database): its content lives in frontmatter ` +
  'and inline block markers that these note tools strip and overwrite. There is no lossless cloud API for it yet, ' +
  'so this would destroy the file. Ask the user to edit it in the app, or open it on a machine where the vault is ' +
  'a real directory and use the ordinary file tools.';

const hostUseFileTools =
  'this tool is for cloud vaults only. On this machine the Amadeus vault is a real directory — ' +
  'find the note with amadeus_list_notes, then read/write it with the ordinary file tools at ' +
  '`<vault root>/<relative path>` (the vault root is in your Amadeus prompt section). Notes keep structure in ' +
  'frontmatter and inline block markers that this tool strips.';

function backendFor(ctx: ToolContext | undefined): AmadeusBackend | null {
  const vault = selectedVault(ctx);
  if (ctx?.execMode === 'host') return localBackend(vault.kind === 'local' ? vault.root : null);
  const facet = vault.managed ? null : cloudAmadeus();
  return facet ? cloudBackend(facet, ctx?.uiSettings?.locale?.value) : null;
}

/** 白板工具(tools/builtin/board.ts)要的无损原文读:本机 vault = 磁盘目录(board_edit / board_look / board_create 只认这种);
 *  否则走云端 / 在线库的笔记 API 只读原文(board_read 在云端 worker 上也要有)。没有 vault = null。 */
export type BoardVaultAccess =
  | { kind: 'local'; root: string }
  | { kind: 'remote'; read(rel: string): Promise<string> };

export function amadeusBoardVault(ctx: ToolContext | undefined): BoardVaultAccess | null {
  const vault = selectedVault(ctx);
  if (vault.kind === 'online') {
    const notes = vault.notes;
    return notes ? { kind: 'remote', read: async (rel) => (await notes.read(rel.normalize('NFC'))).content } : null;
  }
  if (ctx?.execMode === 'host') return vault.kind === 'local' ? { kind: 'local', root: vault.root } : null;
  const facet = vault.managed ? null : cloudAmadeus();
  return facet ? { kind: 'remote', read: async (rel) => (await facet.read(rel)).content } : null;
}

/** board_read 的门禁:与笔记工具(amadeus_list_notes)同口径 —— host 看 hostExec + 本机 / 在线库,云端看 facet。
 *  只看「选中了哪种 vault」,不看目录在不在盘上(工具定义快照要稳)。 */
export function amadeusBoardReadable(profile: AppProfile, ctx: ToolContext): boolean {
  const vault = selectedVault(ctx);
  if (vault.kind === 'online') return !!vault.notes && profile.capabilities.hostExec;
  if (ctx?.execMode === 'host') return profile.capabilities.hostExec && vault.kind === 'local';
  return !vault.managed && !!cloudAmadeus();
}

function onlineNotes(ctx?: VaultContext): AmadeusNotes | undefined {
  const vault = selectedVault(ctx);
  return vault.kind === 'online' ? vault.notes : undefined;
}

interface OnlineNoteTicket {
  seq: number;
  fileId: string;
  scope?: import('../../core/amadeusWorkProtocol.js').VaultLibraryScope;
}

// The pinned selection identifies the run, account and library. Keys use the server's normalized note path.
const onlineNoteTickets = new WeakMap<AmadeusVault, Map<string, OnlineNoteTicket>>();

function noteTickets(vault: AmadeusVault): Map<string, OnlineNoteTicket> {
  let tickets = onlineNoteTickets.get(vault);
  if (!tickets) {
    tickets = new Map();
    onlineNoteTickets.set(vault, tickets);
  }
  return tickets;
}

const onlineNoteReread = 'Error: The note changed or was replaced. Read it again with amadeus_read_note before deciding whether to overwrite it.';

async function writeOnlineNote(notes: AmadeusNotes, vault: AmadeusVault, rel: string, content: string, runId?: string): Promise<string> {
  const tickets = noteTickets(vault);
  const ticket = tickets.get(rel);
  let existing: string | undefined;
  try {
    existing = (await notes.read(rel)).content;
  } catch (e) {
    if (!(e instanceof AmadeusNotFoundError)) throw e;
  }
  if (existing !== undefined && hasOnlineNoteMetadata(existing)) {
    return 'Error: This note cannot currently be overwritten online because it contains frontmatter, layout metadata, or block anchors. Tell the user it needs to be edited in the app.';
  }
  if (existing !== undefined && !ticket) return 'Error: Read this note with amadeus_read_note before overwriting it.';
  if (existing === undefined && ticket) {
    if (tickets.get(rel) === ticket) tickets.delete(rel);
    return onlineNoteReread;
  }
  const lifecycle = amadeusWorkLifecycle();
  const observe = vault.kind === 'online' ? lifecycle?.observeWrite(vault.ref) : undefined;
  const publish = vault.kind === 'online' ? lifecycle?.writeBarrier(vault.ref, undefined, runId) : undefined;
  let observed = false;
  try {
    const { seq, receipt } = await notes.write(rel, content, {
      baseSeq: ticket?.seq ?? 0, expectedFileId: ticket?.fileId, expectedScope: ticket?.scope,
      ...(publish ? { publish } : {}),
      ...(observe ? { observe: (...args: Parameters<typeof observe>) => { observed = true; observe(...args); } } : {}),
    });
    if (!observed) observe?.(rel, receipt ? { seq, ...receipt } : null);
  } catch (e) {
    if (e instanceof AmadeusConflictError) return onlineNoteReread;
    if (e instanceof VaultCutoverWriteError) throw new VaultCutoverWriteError(e.committed, [rel]);
    if (!observed) observe?.(rel, null);
    throw e;
  } finally {
    if (tickets.get(rel) === ticket) tickets.delete(rel);
  }
  return `Saved note ${rel}.`;
}

function hasOnlineNoteMetadata(content: string): boolean {
  return /^\uFEFF?---[ \t]*\r?(?:\n|$)/.test(content) ||
    /^(?:[ \t]*["']?amadeus_(?:page|schema|layout|canvas|next_id)["']?[ \t]*:)/m.test(content) ||
    /<!--\s*a\s+[A-Za-z0-9_-]+\s*-->/.test(content);
}

function notesBackendFor(ctx: ToolContext): AmadeusBackend | null {
  const vault = selectedVault(ctx);
  if (vault.kind === 'online') return vault.notes ? cloudBackend(vault.notes) : null;
  if (ctx?.execMode === 'host' && vault.kind !== 'local') return null;
  return backendFor(ctx);
}

class PhoneCalendarUnavailable extends Error {
  constructor(cause?: unknown) {
    super('The cloud calendar is temporarily unavailable. Try again when this phone is online.', { cause });
  }
}

function calendarBackendFor(ctx: ToolContext): AmadeusBackend | null {
  const be = backendFor(ctx);
  if (!phoneMode()) return be;
  const facet = cloudAmadeus();
  const account = facet?.readHumanCalendar && facet.writeHumanCalendar
    ? cloudBackend(facet, ctx.uiSettings?.locale?.value, { signal: ctx.signal })
    : null;
  const root = ctx.execMode === 'host' ? amadeusVaultPath(ctx) : null;
  const isLocalHumanMirror = root ? (rel: string) => isHumanMirror(root, rel) : undefined;
  return {
    ...(be ?? localBackend(null)),
    isLocalHumanMirror,
    human: async () => {
      let human;
      try {
        human = await account?.human();
      } catch (error) {
        ctx.signal?.throwIfAborted();
        throw new PhoneCalendarUnavailable(error);
      }
      if (!human) throw new PhoneCalendarUnavailable();
      return isLocalHumanMirror ? { ...human, isMirror: isLocalHumanMirror } : human;
    },
    mutateHuman: async (apply) => {
      if (!account) throw new PhoneCalendarUnavailable();
      return account.mutateHuman(apply);
    },
  };
}

// ── 日历装配(后端无关)────────────────────────────────────────────────────
interface Cal {
  rel: string;
  db: DbFile;
  cal: DbColumn;
  /** cloud 读到的乐观锁票据(local 无)。 */
  seq?: number;
  /** cloud 默认日历的版本票据;null = 文件还没有。 */
  version?: string | null;
}
async function readDbBe(be: AmadeusBackend, rel: string): Promise<{ db: DbFile; seq?: number }> {
  const { content, seq } = await be.read(rel);
  const data = JSON.parse(content);
  if (!data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) throw new Error(`not a valid .db file: ${rel}`);
  return { db: data as DbFile, seq };
}
/** 把 .db 装配成 Cal(须含 calendarDate 列且非 note-view 库),否则 null。 */
function toCal(rel: string, db: DbFile, seq?: number): Cal | null {
  const cal = db.columns.find((c) => c.type === 'calendarDate');
  return cal && !db.source ? { rel, db, cal, seq } : null;
}

// 默认日历 human/CALENDAR.db 不在笔记库里:排第一,不带名字新建就落这里。下面是本机那半,云端那半在 cloudBackend。
/** 和桌面 dbStore 同一个 ref;不是笔记库路径,读写走 be.human / be.mutateHuman。 */
const HUMAN_CAL = 'human://CALENDAR.db';
const humanCalFile = (): string => path.join(humanDir(), 'CALENDAR.db');
/** 文件还没有 = 新用户的空日历,第一次写才落盘。列 id 固定,和桌面 humanCalendarIo 的 emptyCalendar 一致:
 *  两边同时首次建时,后写的重读后列还对得上。 */
function emptyHumanCal(zh = detectZh()): DbFile {
  return {
    version: 2,
    name: zh ? '我的日历' : 'My calendar',
    columns: [
      { id: 'name', name: zh ? '名称' : 'Name', type: 'text' },
      { id: 'date', name: zh ? '日期' : 'Date', type: 'calendarDate' },
      { id: 'done', name: zh ? '完成' : 'Done', type: 'checkbox' },
    ],
    rows: [],
  };
}
/** 坏文件在这里抛:绝不能当成「还没有」,新建一份把人的日历盖掉。 */
function readHumanCal(): Cal | null {
  const bytes = readSyncBytes(tanguHome(), humanCalFile());
  const db = bytes ? (JSON.parse(bytes.toString('utf8')) as DbFile) : emptyHumanCal();
  if (!db || !Array.isArray(db.columns) || !Array.isArray(db.rows)) throw new Error('human/CALENDAR.db is not a valid .db file');
  return toCal(HUMAN_CAL, db);
}
/** 读—改—写整段在 human/ 那把锁里,写完当场镜像:和日历视图的 PUT /agent/human/CALENDAR.db 同一个写法。 */
async function mutateHumanCal(apply: CalMutation, mirror: boolean): Promise<string> {
  ensureHumanFolder();
  const r = withMemoryDirectoryLock(humanDir(), () => {
    const cal = readHumanCal();
    if (!cal) throw new Error('human/CALENDAR.db has no calendarDate column');
    const res = apply(cal);
    if (res.ok) atomicSyncWrite(tanguHome(), humanCalFile(), serializeDb(cal.db));
    return res;
  });
  if (r.ok && mirror) {
    // 动态 import:humanFolder → amadeusDb → 本文件,静态引入成环
    const { mirrorLegacyHuman } = await import('../../agents/humanFolder.js');
    try { await mirrorLegacyHuman(); } catch (e) { console.warn('[human mirror]', e instanceof Error ? e.message : e); }
  }
  return r.msg;
}
/** 默认笔记库根上的 Calendar.db 是 human/ 的旧位置镜像,不算第二本日历(和日历视图的 withHumanCal 同一个口径)。 */
export function isHumanMirror(root: string, rel: string): boolean {
  const legacy = defaultCalendarFile();
  // The disks of macOS and Windows open `calendar.db` and `Calendar.db` as the same file.
  return !!legacy && path.resolve(legacy).toLowerCase() === inVault(root, rel).toLowerCase();
}

/** 默认日历 + 全库日历。全库 = 经典多维表里含 calendarDate 列的(note-view 库 v1 跳过)。 */
async function calendars(be: AmadeusBackend): Promise<Cal[]> {
  const human = await be.human();
  const vault = await vaultCalendars(be, human?.isMirror);
  return human ? [human.cal, ...vault] : vault;
}

async function vaultCalendars(be: AmadeusBackend, isMirror?: (rel: string, db: DbFile) => boolean): Promise<Cal[]> {
  const out: Cal[] = [];
  for (const rel of await be.list((n) => n.toLowerCase().endsWith('.db'))) {
    try {
      const { db, seq } = await readDbBe(be, rel);
      if (isMirror?.(rel, db)) continue;
      const c = toCal(rel, db, seq);
      if (c) out.push(c);
    } catch {
      /* 跳过损坏/非法 .db */
    }
  }
  return out;
}
/** 本机全部日历事件(给自动化「日历事件开始前」用:rel + 行 + 解析好的时间;整张表读不了的跳过)。 */
export async function localCalendarRows(root = amadeusVaultPath()): Promise<Array<{ rel: string; columns: DbColumn[]; row: DbRow; start: string; allDay: boolean }>> {
  const out: Array<{ rel: string; columns: DbColumn[]; row: DbRow; start: string; allDay: boolean }> = [];
  for (const c of await calendars(localBackend(root))) {
    for (const row of c.db.rows) {
      const d = decodeCalDate(row.cells[c.cal.id]);
      if (d) out.push({ rel: c.rel, columns: c.db.columns, row, start: d.start, allDay: d.allDay });
    }
  }
  return out;
}
/** 缺省日历 = calendars() 的第一本:有默认日历 human/CALENDAR.db 就是它;它读不出来(文件坏了 / 老云端没有这份)时是库里按路径排第一的那本。
 *  「不带 calendar 的 create 落在哪」和「list_calendars 标 default 的是谁」都从这里取,两边不会说岔。 */
const defaultCalOf = (cals: Cal[]): Cal | undefined => cals[0];
async function findCalendar(be: AmadeusBackend, nameOrPath?: string): Promise<Cal> {
  const q = nameOrPath?.trim();
  // On the phone an explicit vault path wins over an account calendar with the same display name and works offline.
  if (be.isLocalHumanMirror && q && q !== HUMAN_CAL && q.toLowerCase().endsWith('.db')) {
    const local = (await vaultCalendars(be, be.isLocalHumanMirror)).find((c) => c.rel === q);
    if (local) return local;
  }
  const cals = await calendars(be);
  if (!cals.length) {
    throw new Error('no calendar database found. A calendar is a multi-dimensional table with a "calendarDate" column; open the Calendar space in the app to create one.');
  }
  if (!nameOrPath) return defaultCalOf(cals)!;
  const found = cals.find(
    (c) => c.rel === q || c.db.name === q || path.basename(c.rel).replace(/\.db$/i, '') === q,
  );
  if (!found) throw new Error(`calendar "${nameOrPath}" not found. Available: ${cals.map((c) => c.db.name).join(', ')}`);
  return found;
}

type CalMutation = (cal: Cal) => { ok: boolean; msg: string };
/**
 * 日历读-改-写:找库 → 变更(apply 就地改 cal.db,ok=false 表「不写直接回话」)→ 回写
 * (cloud 带 baseSeq 乐观锁)。写冲突(409)= 服务端已前进:用冲突携带的最新内容**重放一次**
 * apply(等价重读重试;再冲突则上抛)。本机走 be.mutateCalendar:锁里重读再改,这里先读的那份只用来定位是哪本。
 */
async function mutateCalendar(be: AmadeusBackend, nameOrPath: string | undefined, apply: CalMutation): Promise<string> {
  const attempt = async (cal: Cal): Promise<string> => {
    const r = apply(cal);
    if (!r.ok) return r.msg;
    await be.write(cal.rel, serializeDb(cal.db), { baseSeq: cal.seq });
    return r.msg;
  };
  const cal = await findCalendar(be, nameOrPath);
  if (cal.rel === HUMAN_CAL) return be.mutateHuman(apply);
  if (be.mutateCalendar) return be.mutateCalendar(cal.rel, apply);
  try {
    return await attempt(cal);
  } catch (e) {
    if (e instanceof AmadeusConflictError) {
      let fresh: Cal | null = null;
      try {
        const db = JSON.parse(e.content);
        if (db && Array.isArray(db.columns) && Array.isArray(db.rows)) fresh = toCal(cal.rel, db as DbFile, e.seq);
      } catch {
        /* 冲突体不带合法内容 → 退回重读 */
      }
      if (!fresh) {
        const { db, seq } = await readDbBe(be, cal.rel);
        fresh = toCal(cal.rel, db, seq);
      }
      if (fresh) return await attempt(fresh);
    }
    throw e;
  }
}
function setNamedProps(db: DbFile, cells: Record<string, CellValue>, props?: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(props ?? {})) {
    const col = db.columns.find((c) => c.name === k || c.id === k);
    if (col) cells[col.id] = v as CellValue;
  }
}
interface CalRow {
  calendar: string;
  id: string;
  title: string;
  /** null = 没有日期(只有带勾选列的表才列出来:那是一条无日期待办)。 */
  start: string | null;
  end?: string;
  allDay: boolean | null;
  /** 只在表有勾选列时出现:有它 = 这一行在用户的待办列表里。 */
  done?: boolean;
  props: Record<string, string>;
}
function rowToEvent(cal: Cal, r: DbRow): CalRow {
  const cd = decodeCalDate(r.cells[cal.cal.id]);
  const nameCol = cal.db.columns[0];
  const doneCol = doneColOf(cal.db);
  const props: Record<string, string> = {};
  for (const c of cal.db.columns) {
    if (c.id === nameCol?.id || c.id === cal.cal.id || c.id === doneCol?.id) continue;
    const t = cellText(r.cells[c.id]);
    if (t) props[c.name] = t;
  }
  return {
    calendar: cal.db.name,
    id: r.id,
    title: (nameCol ? cellText(r.cells[nameCol.id]) : '') || '(untitled)',
    start: cd ? cd.start : null,
    end: cd?.end,
    allDay: cd ? cd.allDay : null,
    ...(doneCol ? { done: r.cells[doneCol.id] === true } : {}),
    props,
  };
}

// ── 工具装配 ──────────────────────────────────────────────────────────────
const READ_CAPS: ToolCapabilities = { sideEffect: 'read', parallel: true, defaultTimeoutMs: 15_000 };
const WRITE_CAPS: ToolCapabilities = { sideEffect: 'write', parallel: false, defaultTimeoutMs: 15_000 };

function mk(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  caps: ToolCapabilities,
  execute: (args: Record<string, any>, ctx: ToolContext) => Promise<string>,
  /** true = 云端 vault 专用:host 下**不进工具表**(本机 vault 是真目录,用通用文件工具读写)。 */
  cloudOnly = false,
  onlineDescription?: string,
): ToolDef {
  return {
    name,
    // 双后端:host 模式沿旧门禁(hostExec 能力,本地磁盘 vault);非 host 仅当云端 amadeus
    // facet 已装配(httpBrain)才可见——microserver 进程内/纯本地 sandbox 无 facet → 隐藏,零影响。
    mode: 'both',
    capabilities: caps,
    isEnabledFor: (profile: AppProfile, ctx: ToolContext) => {
      const vault = selectedVault(ctx);
      if (onlineDescription && vault.kind === 'online') return !!vault.notes && profile.capabilities.hostExec;
      if (ctx?.execMode === 'host') {
        return !cloudOnly && profile.capabilities.hostExec && (!onlineDescription || vault.kind === 'local');
      }
      return !vault.managed && !!cloudAmadeus();
    },
    ...(onlineDescription ? {
      definitionFor: (ctx: ToolContext) => ({
        type: 'function' as const,
        function: { name, description: onlineNotes(ctx) ? onlineDescription : description, parameters: { type: 'object', properties, required } },
      }),
    } : {}),
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } },
    execute,
  };
}
/** 日历族(list/create/edit/delete ×5)整族按需装载(E2,§五):60 天 prod 数据里 0% 的 run 用到,
 *  常驻 ~2.8KB defs 换不回来;目录仍留一行,load_tools 解锁其一即整组到位(deferGroup)。
 *  笔记族不动(amadeus_list_notes / read_note / write_note 是常用面)。 */
function deferCalendar(t: ToolDef, hint: string): ToolDef {
  return { ...t, deferred: true, deferGroup: 'calendar', deferHint: hint };
}

const noVault = 'No Amadeus vault found on this machine — the user may not have set up Amadeus notes/calendar yet.';
const noBackend = 'Amadeus is not available in this environment (no local vault access and no cloud vault connection).';

export const amadeusProvider: ToolProvider = {
  id: 'builtin:amadeus',
  tools: (): ToolDef[] => [
    // ── 笔记 ──
    mk(
      'amadeus_list_notes',
      "List the user's Amadeus notes (markdown files in the vault). Optionally filter by a substring of the note path/name.",
      { query: { type: 'string', description: 'Optional case-insensitive substring to filter note paths.' } },
      [],
      READ_CAPS,
      async (args, ctx) => {
        const be = notesBackendFor(ctx);
        if (!be) return noBackend;
        if (!be.exists()) return noVault;
        const q = String(args.query ?? '').trim().toLowerCase();
        let notes = await be.list((n) => n.toLowerCase().endsWith('.md'));
        if (q) notes = notes.filter((p) => p.toLowerCase().includes(q));
        if (!notes.length) return q ? `No notes match "${args.query}".` : 'The vault has no notes yet.';
        return notes.map((p) => `- ${p}`).join('\n');
      },
      false,
      'List markdown notes in the current online Amadeus library. Optionally filter by a substring of the note path or name.',
    ),
    mk(
      'amadeus_read_note',
      'CLOUD VAULTS ONLY. Read one cloud Amadeus note as plain markdown (frontmatter and internal block markers are stripped, so structured formats come back incomplete). On this machine the vault is a real directory — use the ordinary file tools instead.',
      { path: { type: 'string', description: 'Vault-relative note path, e.g. "Notes/ideas.md".' } },
      ['path'],
      READ_CAPS,
      async (args, ctx) => {
        if (ctx?.execMode === 'host' && selectedVault(ctx).kind === 'local') throw new Error(hostUseFileTools);
        const be = notesBackendFor(ctx);
        if (!be) return noBackend;
        if (!be.exists()) return noVault;
        let rel = String(args.path ?? '').trim();
        if (!rel) return 'Error: path is required';
        if (!/\.md$/i.test(rel)) rel += '.md';
        if (STRUCTURED_RE.test(rel)) throw new Error(structuredRefusal(rel));
        const notes = onlineNotes(ctx);
        if (notes) rel = rel.normalize('NFC');
        const { content: raw, seq, fileId, scope } = await be.read(rel);
        if (notes && seq && fileId) noteTickets(selectedVault(ctx)).set(rel, { seq, fileId, scope });
        return pageInstructionsForFile(raw, rel) + (toCleanMarkdown(raw) || '(empty note)');
      },
      true,
      'Read a note in the current online Amadeus library as plain markdown. Frontmatter and internal block markers are stripped, so structured notes are incomplete.',
    ),
    mk(
      'amadeus_write_note',
      'CLOUD VAULTS ONLY. Create or overwrite a cloud Amadeus note with plain markdown; overwriting RESETS the note to a simple linear layout (so never use it on `.mindmap.md` / `.excalidraw.md` / `.db`; read whiteboards with board_read). On this machine, write the file directly with the ordinary file tools instead.',
      {
        path: { type: 'string', description: 'Vault-relative note path, e.g. "Notes/ideas.md" (".md" appended if missing).' },
        content: { type: 'string', description: 'The full markdown content of the note.' },
      },
      ['path', 'content'],
      WRITE_CAPS,
      async (args, ctx) => {
        if (ctx?.execMode === 'host' && selectedVault(ctx).kind === 'local') throw new Error(hostUseFileTools);
        const be = notesBackendFor(ctx);
        if (!be) return noBackend;
        await be.ensureVault();
        let rel = String(args.path ?? '').trim();
        if (!rel) return 'Error: path is required';
        if (!/\.md$/i.test(rel)) rel += '.md';
        if (STRUCTURED_RE.test(rel)) throw new Error(structuredRefusal(rel));
        const notes = onlineNotes(ctx);
        if (notes) {
          if (typeof args.content !== 'string') return 'Error: content must be a string. Pass an explicit empty string to clear the note.';
          return writeOnlineNote(notes, selectedVault(ctx), rel.normalize('NFC'), args.content, ctx.runId);
        }
        // 扩展名之外还要看**内容**:原生画布笔记是普通 `.md`,几何存在 frontmatter 的
        // `amadeus_canvas` 单行 JSON 里,整篇覆盖会把它连同锚一起抹掉(Canvas 双模式方案 §6.1
        // 点名的运行时闸)。
        // ⚠️**这道闸必须 fail-closed**(codex 2026-08-17 P1)。原来是 `.catch(() => '')`:
        // 任何读失败(网络抖一下、5xx、超时)都被当成「文件不存在」→ 空串过闸 → 紧接着
        // force 覆盖,画布几何当场没了。只有明确的「不存在」才等于新建;其余错误一律抬出去,
        // 让模型看到失败去重试 —— 宁可写不进,也不能糊掉用户的画布。
        let existing = '';
        try {
          existing = (await be.read(rel)).content;
        } catch (e) {
          if (!(e instanceof AmadeusNotFoundError)) throw e;
        }
        if (hasCanvasFrontmatter(existing)) throw new Error(canvasRefusal(rel));
        await be.write(rel, String(args.content ?? ''), { overwrite: true });
        return `Saved note ${rel}.`;
      },
      true,
      'Create a plain markdown note in the current online Amadeus library, or overwrite one you read in this run. Notes with frontmatter, layout metadata, or block anchors cannot be overwritten online. Use an explicit empty string to clear a plain note.',
    ),

    // ── 日历(同时是待办:带勾选列的日历表里的行就是用户的待办)──
    deferCalendar(mk(
      'amadeus_list_calendars',
      "List the user's calendars (multi-dimensional tables that have a calendarDate column) with their names, paths, columns and counts. " +
        "The first entry, marked `default: true`, is the user's default calendar (normally path human://CALENDAR.db): new events and to-dos " +
        'belong there unless the user names another calendar. Every row of a calendar that has a checkbox column is also on the ' +
        "user's to-do list (the checkbox = done), whether or not it has a date.",
      {},
      [],
      READ_CAPS,
      async (_args, ctx) => {
        const be = calendarBackendFor(ctx);
        if (!be) return noBackend;
        const cals = await calendars(be);
        if (!cals.length) return 'No calendars found (a calendar is a table with a "calendarDate" column).';
        const dflt = defaultCalOf(cals);
        return JSON.stringify(
          cals.map((c) => {
            const dated = c.db.rows.filter((r) => decodeCalDate(r.cells[c.cal.id])).length;
            const doneCol = doneColOf(c.db);
            return {
              name: c.db.name,
              path: c.rel,
              // 只出现在缺省那本上:不带 calendar 的 create 就落在它里面
              ...(c === dflt ? { default: true } : {}),
              events: dated,
              // 有勾选列 = 待办来源:没有日期的那些行只在待办列表里,events 不数它们
              ...(doneCol ? { todoColumn: doneCol.name, undatedTodos: c.db.rows.length - dated } : {}),
              columns: c.db.columns.map((col) => ({ name: col.name, type: col.type })),
            };
          }),
          null,
          2,
        );
      },
    ), "List the user's calendars, where their events and to-dos live (start here; loads the whole calendar set)."),
    deferCalendar(mk(
      'amadeus_list_events',
      "List the user's calendar events and to-dos. Every row of a calendar that has a checkbox column is on the user's to-do list: " +
        '`done` is that checkbox (rows of a calendar without one have no `done`). A to-do may have no date: then `start` is null. ' +
        'Without from/to, undated to-dos are listed too (after the dated rows); with a range only dated rows in it are, unless include_undated is true. ' +
        "Returns each row's calendar, id, title, start, end, allDay, done and other properties.",
      {
        calendar: { type: 'string', description: 'Optional calendar name or path to restrict to.' },
        from: { type: 'string', description: 'Optional inclusive start date filter, YYYY-MM-DD.' },
        to: { type: 'string', description: 'Optional inclusive end date filter, YYYY-MM-DD.' },
        include_undated: { type: 'boolean', description: 'Optional; also list to-dos without a date. Defaults to true when neither from nor to is given, false otherwise.' },
      },
      [],
      READ_CAPS,
      async (args, ctx) => {
        const be = calendarBackendFor(ctx);
        if (!be) return noBackend;
        const all = args.calendar ? [await findCalendar(be, String(args.calendar))] : await calendars(be);
        if (!all.length) return 'No calendars found.';
        const from = String(args.from ?? '').slice(0, 10);
        const to = String(args.to ?? '').slice(0, 10);
        const undated = optBool(args.include_undated) ?? !(from || to);
        const dated: Array<CalRow & { path: string }> = [];
        const todos: Array<CalRow & { path: string }> = [];
        const seen = new Set<string>(); // 默认日历排在前:旧位置还列着时,抄过来的行只算默认日历那条
        for (const cal of all) {
          for (const r of cal.db.rows) {
            if (seen.has(r.id)) continue;
            const ev = rowToEvent(cal, r);
            if (ev.start === null) {
              // 没日期的行只有在带勾选列的表里才是「东西」(待办列表里的未排期);别的表里它哪儿都不显示,不列
              if (ev.done === undefined) continue;
              seen.add(r.id);
              if (undated) todos.push({ ...ev, path: cal.rel });
              continue;
            }
            seen.add(r.id);
            const d = ev.start.slice(0, 10);
            if (from && d < from) continue;
            if (to && d > to) continue;
            dated.push({ ...ev, path: cal.rel });
          }
        }
        dated.sort((a, b) => (a.start! < b.start! ? -1 : a.start! > b.start! ? 1 : 0));
        const events = [...dated, ...todos]; // 未排期沉底,和待办列表同一个排法
        if (!events.length) return 'No events or to-dos found for that query.';
        return JSON.stringify(events, null, 2);
      },
    ), "Read the user's events and to-dos (to-dos are calendar rows; checkbox = done; they may have no date)."),
    deferCalendar(mk(
      'amadeus_create_event',
      "Add an event or a to-do to the user's calendar. The user's to-dos are rows in their calendar, not notes. " +
        'Leave `calendar` out and the row goes into the default calendar (the one amadeus_list_calendars marks `default: true`); ' +
        'name a calendar only when the user asked for that one. ' +
        'A to-do may have no date: when the user gives no date or time, leave `start` out — do not invent one. ' +
        'Times are "YYYY-MM-DD" (all-day) or "YYYY-MM-DDTHH:mm" (with a time). One call adds one row.',
      {
        title: { type: 'string', description: 'Event or to-do title.' },
        start: { type: 'string', description: 'Optional start, YYYY-MM-DD or YYYY-MM-DDTHH:mm. Leave it out for a to-do without a date.' },
        end: { type: 'string', description: 'Optional end, same format as start (needs a start).' },
        allDay: { type: 'boolean', description: 'Optional; force all-day (drops any time component).' },
        done: { type: 'boolean', description: "Optional; true adds it already ticked (the calendar's checkbox column, e.g. 完成 / Done)." },
        calendar: { type: 'string', description: 'Optional calendar name/path. Leave it out unless the user named a calendar: the row then goes into the default calendar.' },
        props: { type: 'object', description: 'Optional extra column values, keyed by column name.' },
      },
      ['title'],
      WRITE_CAPS,
      async (args, ctx) => {
        const be = calendarBackendFor(ctx);
        if (!be) return noBackend;
        return mutateCalendar(be, args.calendar ? String(args.calendar) : undefined, (cal) => {
          const start = optStr(args.start);
          const end = optStr(args.end);
          const done = optBool(args.done);
          if (!start && end) throw new Error('an end needs a start: give start too, or leave both out for a to-do without a date.');
          const doneCol = doneColOf(cal.db);
          if (!start && !doneCol) throw noDoneCol(cal, 'a row without a date would not show anywhere');
          if (done === true && !doneCol) throw noDoneCol(cal, 'nothing can be ticked done in it');
          const value = start ? encodeCalDate(start, end || undefined, optBool(args.allDay)) : null;
          const nameCol = cal.db.columns[0];
          const cells: Record<string, CellValue> = {};
          if (value) cells[cal.cal.id] = value; // 无日期 = 日期格不写(和表格里从没填过日期的行一样)
          if (nameCol && nameCol.id !== cal.cal.id) cells[nameCol.id] = String(args.title ?? '');
          setNamedProps(cal.db, cells, args.props);
          if (doneCol && done !== undefined) setDone(cells, doneCol, done);
          const id = dbId();
          cal.db.rows.push({ id, cells });
          const ticked = doneCol && cells[doneCol.id] === true ? ', done' : '';
          return {
            ok: true,
            msg: value
              ? `Created event "${args.title}" (${value}${ticked}) in "${cal.db.name}". id=${id}`
                // 看最后落在日期格里的值(props 也能写这一列);加进来就勾上的 = 补记做完的事,不用提醒
                + (ticked ? '' : pastStartNote(cells[cal.cal.id], ctx?.execMode === 'host'))
              : `Created to-do "${args.title}" (no date${ticked}) in "${cal.db.name}"; it shows in the user's to-do list. id=${id}`,
          };
        });
      },
    ), "Add an event or a to-do to the user's calendar; a to-do may have no date (don't invent one)."),
    deferCalendar(mk(
      'amadeus_edit_event',
      'Edit an existing event or to-do by id. Only the fields you pass are changed. Tick a to-do with done: true (false unticks it); ' +
        'start: "" removes the date, leaving a to-do without a date.',
      {
        calendar: { type: 'string', description: 'Calendar name or path the row is in.' },
        eventId: { type: 'string', description: 'The event / to-do id (from amadeus_list_events).' },
        title: { type: 'string', description: 'New title.' },
        start: { type: 'string', description: 'New start, YYYY-MM-DD or YYYY-MM-DDTHH:mm; empty string removes the date.' },
        end: { type: 'string', description: 'New end, same format; pass empty string to clear.' },
        allDay: { type: 'boolean', description: 'Force all-day (drops time).' },
        done: { type: 'boolean', description: "true ticks it done (the calendar's checkbox column), false unticks it." },
        props: { type: 'object', description: 'Extra column values to set, keyed by column name.' },
      },
      ['calendar', 'eventId'],
      WRITE_CAPS,
      async (args, ctx) => {
        const be = calendarBackendFor(ctx);
        if (!be) return noBackend;
        return mutateCalendar(be, String(args.calendar), (cal) => {
          const row = cal.db.rows.find((r) => r.id === String(args.eventId));
          if (!row) return { ok: false, msg: `Error: event ${args.eventId} not found in "${cal.db.name}".` };
          const doneCol = doneColOf(cal.db);
          const start = optStr(args.start);
          const end = optStr(args.end);
          const done = optBool(args.done);
          if (start === '' && !doneCol) throw noDoneCol(cal, 'removing the date would make this row disappear');
          if (done !== undefined && !doneCol) throw noDoneCol(cal, 'nothing can be ticked done in it');
          const nameCol = cal.db.columns[0];
          const dateBefore = row.cells[cal.cal.id];
          if (args.title !== undefined && nameCol && nameCol.id !== cal.cal.id) row.cells[nameCol.id] = String(args.title);
          if (start === '') {
            delete row.cells[cal.cal.id]; // 去掉日期 = 变回未排期的待办(结束时间一并没了)
          } else if (start !== undefined) {
            const cur = decodeCalDate(row.cells[cal.cal.id]);
            const nextEnd = end !== undefined ? (end || undefined) : cur?.end;
            row.cells[cal.cal.id] = encodeCalDate(start, nextEnd, optBool(args.allDay));
          } else if (end !== undefined) {
            const cur = decodeCalDate(row.cells[cal.cal.id]);
            if (!cur && end) throw new Error(`"${cellText(nameCol ? row.cells[nameCol.id] : '') || args.eventId}" has no date yet: set start to schedule it.`);
            if (cur) row.cells[cal.cal.id] = encodeCalDate(cur.start, end || undefined);
          }
          setNamedProps(cal.db, row.cells, args.props);
          // props 写日期列也能把日期清掉:没有勾选列的表里,没日期的行日历不画、待办不列,和 start: "" 同一条规矩
          if (!doneCol && decodeCalDate(dateBefore) && !decodeCalDate(row.cells[cal.cal.id])) throw noDoneCol(cal, 'removing the date would make this row disappear');
          if (doneCol && done !== undefined) setDone(row.cells, doneCol, done);
          // 只在这次调用改了开始时间时看(start,或 props 写日期列):勾掉一条早就过期的待办、改标题、只动结束时间,不该被提醒「时间过去了」
          const startOf = (v: CellValue | undefined): string | undefined => decodeCalDate(v)?.start;
          const movedStart = startOf(row.cells[cal.cal.id]) !== startOf(dateBefore) && !(doneCol && row.cells[doneCol.id] === true);
          return {
            ok: true,
            msg: `Updated event ${args.eventId} in "${cal.db.name}".` + (movedStart ? pastStartNote(row.cells[cal.cal.id], ctx?.execMode === 'host') : ''),
          };
        });
      },
    ), "Change an event or a to-do on the user's calendar, or tick a to-do done."),
    deferCalendar(mk(
      'amadeus_delete_event',
      'Delete a calendar event or to-do by id.',
      {
        calendar: { type: 'string', description: 'Calendar name or path the row is in.' },
        eventId: { type: 'string', description: 'The event / to-do id to delete.' },
      },
      ['calendar', 'eventId'],
      WRITE_CAPS,
      async (args, ctx) => {
        const be = calendarBackendFor(ctx);
        if (!be) return noBackend;
        return mutateCalendar(be, String(args.calendar), (cal) => {
          const before = cal.db.rows.length;
          cal.db.rows = cal.db.rows.filter((r) => r.id !== String(args.eventId));
          if (cal.db.rows.length === before) return { ok: false, msg: `Error: event ${args.eventId} not found in "${cal.db.name}".` };
          return { ok: true, msg: `Deleted event ${args.eventId} from "${cal.db.name}".` };
        });
      },
    ), "Remove an event or a to-do from the user's calendar."),
  ],
};

/** 通用工具指引(local/cloud 两段共用;硬编码进模型的提示一律英文)。 */
const AMADEUS_TOOL_GUIDANCE =
  '- Notes: `amadeus_list_notes` finds them (vault-relative paths).\n' +
  '- A note `X.md` may own a sibling folder `X.fd/` holding its child notes/databases (Notion-style subpages); the parent\'s frontmatter `children:` list mirrors that folder. To add a subpage under `X.md`, write to `X.fd/<name>.md`.\n' +
  '- The user\'s calendars: `amadeus_list_calendars` lists them; `amadeus_list_events` reads events; `amadeus_create_event` / `amadeus_edit_event` / `amadeus_delete_event` manage them.\n' +
  '- Event times are `YYYY-MM-DD` (all-day) or `YYYY-MM-DDTHH:mm` (with a time); an event has a start and an optional end.\n' +
  '- Use these only when the user asks about their own notes, calendar, or to-dos, and prefer the calendar tools over hand-editing `.db` files.';

/** 多维表工具只在桌面(本机库和在线智库)有:云端那段、聊天预设、子代理和外部引擎的在线库段都不提。 */
const AMADEUS_TABLE_GUIDANCE =
  "- The user's tables (`.db`: expenses, trackers, lists): `amadeus_list_tables` finds them, `amadeus_query_table` reads and totals them, " +
  '`amadeus_add_rows` / `amadeus_edit_rows` / `amadeus_delete_rows` change rows, `amadeus_create_table` makes a new one, also a questionnaire or sign-up form, `amadeus_change_table` changes the columns, options, views and form questions of one that exists. Load them with load_tools when a table comes up; the raw file has no computed values, and a long one is cut off when read. ' +
  'When the user asked for rows, columns or questions to be deleted or changed and you have found them, call the tool right away: whatever loses content and larger changes show the user a card with exactly what is about to happen to approve or reject, so do not also ask in text.\n';

/**
 * 云端(非 host)系统提示段:云端 amadeus facet 已装配时输出「用户的 Amadeus 云笔记库」指引;
 * 由 promptSections 在 sandbox/云端分支追加(facet 未装配 → null,prompt 零变化)。
 */
export function amadeusCloudPromptSection(): string | null {
  if (!cloudAmadeus()) return null;
  return (
    '## Amadeus Notes & Calendar (cloud)\n' +
    "The user's Amadeus cloud note vault is available through the amadeus_* tools (reads and writes go to the user's cloud vault). " +
    'There is no filesystem access to the cloud vault, so `amadeus_read_note` / `amadeus_write_note` are the only way in here — ' +
    'but they strip frontmatter and reset layout, so they are lossless only for plain-markdown notes. ' +
    '`.mindmap.md` / `.excalidraw.md` / `.db` and canvas notes (frontmatter key `amadeus_canvas`) are refused outright; ' +
    'for those, ask the user to edit in the app (a whiteboard, `.excalidraw.md`, can still be read with `board_read`). ' +
    'A note whose frontmatter carries `amadeus_` keys is structured — ' +
    'overwriting it drops the user\'s columns and canvas geometry; load the `amadeus-note-format` skill before you try.\n' +
    AMADEUS_TOOL_GUIDANCE
  );
}

/** host 系统提示的 Amadeus 指引段(仅本机 vault 存在时);由 promptSections 在 host 模式追加。 */
export function amadeusPromptSection(ctx?: VaultContext): string | null {
  const root = amadeusVaultPath(ctx);
  if (!root || !existsSync(root)) return null;
  return (
    '## Amadeus Notes & Calendar (local)\n' +
    `The user keeps notes and calendars in a local Amadeus vault at \`${root}\`.\n` +
    '- **A note is a real file. Read and write it with the ordinary file tools** at ' +
    `\`${root}/<relative path>\`. There is deliberately no note read/write tool here — one that ` +
    '"helpfully" returned clean prose would destroy the structure some notes carry.\n' +
    '- **A new note is just plain markdown** — no frontmatter, no markers. That is the normal shape; write it and stop.\n' +
    '- **An existing note whose frontmatter carries `amadeus_` keys, or whose body carries `<!-- a id -->` anchors, ' +
    'is structured**: its column layout and canvas-card geometry live in frontmatter and the anchors delimit which ' +
    'text belongs to which. Rewriting such a file linearly silently deletes the user\'s columns and canvas. ' +
    'Load the `amadeus-note-format` skill before editing one.\n' +
    '- **Some extensions are not plain markdown even though they end in `.md`**: `.mindmap.md` (mind map) — load the ' +
    '`mindmap-format` skill first; `.excalidraw.md` (whiteboard) — never edit its JSON by hand: read it with `board_read` ' +
    'and change it with `board_edit` (load the `forsion-board` skill first); where `board_edit` is not available, ' +
    'ask the user to change it in the app; `.db` (table) — never edit the file: use the table tools.\n' +
    AMADEUS_TABLE_GUIDANCE +
    AMADEUS_TOOL_GUIDANCE
  );
}

/** The online selection has no local filesystem root or command environment. */
export function amadeusOnlinePromptSection(ctx?: VaultContext, notesAllowed = true, workRoot?: string, tables = false): string | null {
  const vault = selectedVault(ctx);
  if (vault.kind !== 'online' || currentStandIn()) return null;
  const name = JSON.stringify(vault.ref.name);
  const access = workRoot
    ? `For file tools and foreground commands use the temporary working copy at ${JSON.stringify(workRoot)}. Pass absolute paths to file tools, and use an explicit cd to this path in run_bash when the session has its own working directory. The copy downloads on first use and changes are saved online at the end of the turn. For work on the same note, stick with either the file tools or the note tools. Load the amadeus-note-format skill before editing a structured note with file tools. `
    : 'You cannot run commands or use filesystem tools in this library. Local project files and shell commands are independent of the online library. ';
  return '## Amadeus notes (online)\n' +
    `The current Amadeus library is ${name} (online). ` + access +
    (vault.notes && notesAllowed
      ? (workRoot ? '' : 'Use only the amadeus_* tools that are available in this session to access the library. ') + 'Use amadeus_list_notes to find notes and amadeus_read_note to read them. Read a plain note in this run before overwriting it with amadeus_write_note. Notes with metadata or block anchors cannot be overwritten online.' + (tables ? ` ${AMADEUS_TABLE_GUIDANCE.replace(/^- /, '').trimEnd()}` : '')
      : 'The note tools are unavailable for this library in this run.');
}
