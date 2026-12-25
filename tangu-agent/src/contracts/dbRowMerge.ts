/** Amadeus 数据库文件(DbFile JSON,日历 CALENDAR.db / Calendar.db 就是它)的三方合并:按 id 对齐行(列、视图同理),
 *  两边改了不同的行 = 都留下;同一行两边改得不一样 = 冲突,取 theirs 那份并报 conflict(调用方把 ours 整份另存副本)。
 *  一边改、一边删 = 留改过的(和同步的「编辑胜删除」一个口径);一边删、另一边没动 = 删。
 *  base 为 null(第一次见面,不知道上次一致时是什么样)= 取并集:谁有的都留下,不把「对方没有」当成「对方删了」。
 *  两台设备各自播种的日历列 id 是随机的:第一次见面先把 ours 的列按「同类型同名」(其次「该类型两边各只剩一列」)对到 theirs 的 id 上,
 *  否则并出来是两套列、日历视图只认其中一套日期列,一半日程看不见。
 *  任何一份解析不了、或同一份里 id 重复 → 返回 null,调用方退回整份冲突副本(不冒险合)。
 *
 *  `cells: true`(按格合,2026-12-09 起只给日历:human/CALENDAR.db、agents/<slug>/CALENDAR.db、库根 Calendar.db 镜像、SCHEDULE.db 改名)
 *  在上面的基础上改三件事,别的 .db(智库数据库、小组件数据)不传这个开关,照旧按整行:
 *  - 同一行两边都有:格子(cells 的每个键)、body 等行字段各自三方合 —— 两边改了不同的格都留下;同一格两边改成不同的值才算冲突,
 *    取云端那份,本机被换掉的值记进 details.conflicts(调用方据此放进找回区)。null 和缺省当成一样。列、视图同理按属性合;
 *    列宽(列的 width、视图的 widths)撞了取云端、不算冲突;select 选项两边各加的都留。
 *    调用方给的 groups 里同一组的格(Agent 日历决定「什么时候跑、跑什么」的 date / repeat / auto / prompt)合成一处:
 *    两边各改了组里不同的格也算撞车、整组取云端 —— 不然「这边开了自动、那边把日期挪到过去」会拼出一个立刻到期、谁也没打算跑的任务。
 *  - 自动写的格(每一份里都是 'updated' 类型的修改时间列,和调用方给的 latestKeys,如 Agent 日历的 lastRun):两边都改取较晚的、不算冲突;
 *    判断「这一行改过没有」时也不算 —— 一边删了这行、另一边只是到点盖了 lastRun / 修改时间,删除生效。真改了内容的照旧改的赢(不丢字)。
 *    哪一份把这一列改成了别的类型,它就不再是自动格(那边可能在里面手填了东西)。
 *    删列:另一边没动这一列(只拖了列宽也算没动)= 删;另一边改过这一列或在这一列里填过值 = 列留下,删列那边清掉的格子按没动算。
 *  - 基线被放下时说出来:基线读不懂、或一边和基线一个行 id、一个列 id 都对不上(replaced)时,照旧按第一次见面合出并集,
 *    details.baseDropped 说明是哪一边,由调用方决定怎么办。不因此报 conflict:老调用方遇到 conflict 会整份留一边(Extend 接手旧基线那条按修改时间选),
 *    比并集丢得多(12-09 Codex 评审 P2)。
 *  - 字段只认对象自己的键(列 id 可以叫 constructor),合出来的对象不带原型。
 *  details 只在 cells 模式下给;不传 cells 时返回值、行为和以前一字不差。 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isIdList = (v: unknown): v is Obj[] => Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === 'string');

/** 键序无关的比较:两台设备写出同一份数据、键的先后不同,不算改动。 */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return v === undefined ? 'undefined' : JSON.stringify(v);
}
const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

function parse(text: string | null): Obj | null {
  if (text === null) return null;
  try { const v = JSON.parse(text); return isObj(v) && isIdList(v.rows) ? v : null; } catch { return null; }
}
function byId(list: Obj[]): Map<string, Obj> | null {
  const m = new Map<string, Obj>();
  for (const x of list) { if (m.has(x.id as string)) return null; m.set(x.id as string, x); }
  return m;
}

/** 按格合时被换掉的一处。list = 'rows' / 'columns' / 'views'(或别的带 id 的顶层数组),文件级的键(name 等)是 ''。
 *  field:行 = `cells.<键>` 或行上的键(`body`);列 / 视图 = 属性名;文件级 = 顶层键。值都是合并后的列 id 口径(第一次见面对过列的话已换成云端的 id)。
 *  ours = 本机被换掉的值(合并结果里没有了),theirs = 留下的云端的值,base = 基线里的值;undefined = 那一份里没有这个格 / 没有基线。 */
export interface DbMergeFieldConflict { list: string; id: string; field: string; base: unknown; ours: unknown; theirs: unknown }
export interface DbMergeDetails {
  conflicts: DbMergeFieldConflict[];
  /** 基线没用上、按第一次见面合的原因:'ours' / 'theirs' / 'both' = 那一边和基线一个行 id、一个列 id 都对不上;'unreadable' = 基线解析不了;null = 基线照常用了(或本来就没有)。 */
  baseDropped: 'ours' | 'theirs' | 'both' | 'unreadable' | null;
}
/** conflict = 合并结果里丢了本机的东西(同一格撞车)。details 只在 cells 模式下有。 */
export interface DbMergeResult { content: string; conflict: boolean; details?: DbMergeDetails }
export interface DbMergeOptions {
  fieldColumns?: boolean;
  /** 按格合(见文件头)。只给日历。 */
  cells?: boolean;
  /** cells 模式下的自动格:两边都改取较晚的(按字符串比,ISO 时间就是按时间比)、不算冲突,也不算「改过这一行」。type 为 'updated' 的列自动算进来。 */
  latestKeys?: readonly string[];
  /** cells 模式下要一起合的格:同一组里两边各改了不同的格也算撞车,整组取云端。 */
  groups?: readonly (readonly string[])[];
}

/** ours 里 theirs 没有的列,能对上就换成 theirs 的 id(cells 的键、视图里的引用一起换)。按「同类型同名」对;
 *  没有基线(第一次见面)时再按「该类型两边各只剩一列」对 —— 有基线时不这么猜:两边各自新加的两列同类型不同名,是两列。
 *  有基线也要对:第一次见面对齐之后,那段时间里用旧列 id 写进来的行(桌面重放挂起的改动)还会带着旧 id 回来。 */
function columnMap(O: Obj, T: Obj, firstContact: boolean): Map<string, string> {
  const oc = Array.isArray(O.columns) ? (O.columns as Obj[]) : [];
  const tc = Array.isArray(T.columns) ? (T.columns as Obj[]) : [];
  const oIds = new Set(oc.map((c) => c.id)), tIds = new Set(tc.map((c) => c.id));
  const freeO = oc.filter((c) => !tIds.has(c.id)), freeT = tc.filter((c) => !oIds.has(c.id));
  const map = new Map<string, string>();
  const take = (match: (o: Obj, t: Obj) => boolean): void => {
    for (const o of freeO) {
      if (map.has(o.id as string)) continue;
      const hits = freeT.filter((t) => ![...map.values()].includes(t.id as string) && match(o, t));
      const rivals = freeO.filter((x) => !map.has(x.id as string) && hits.length === 1 && match(x, hits[0]));
      if (hits.length === 1 && rivals.length === 1) map.set(o.id as string, hits[0].id as string);
    }
  };
  take((o, t) => o.type === t.type && o.name === t.name);
  if (firstContact) take((o, t) => o.type === t.type);
  return map;
}
/** 按文本换 `"id"`:列 id 是 8 位随机串,撞上别的值的概率可以忽略。 */
const remap = (text: string, map: Map<string, string>): string => {
  let out = text;
  for (const [from, to] of map) out = out.split(JSON.stringify(from)).join(JSON.stringify(to));
  return out;
};
const ids = (v: unknown): Set<unknown> => new Set(isIdList(v) ? v.map((x) => x.id) : []);
/** 和基线一个行 id、一个列 id 都对不上 = 整份换掉了(删了又重新播种、换了个库),不是「把原来的都删了」:按第一次见面合。 */
function replaced(X: Obj, B: Obj): boolean {
  const overlap = (a: Set<unknown>, b: Set<unknown>): boolean => [...a].some((x) => b.has(x));
  const br = ids(B.rows), bc = ids(B.columns);
  return (br.size > 0 || bc.size > 0) && !overlap(ids(X.rows), br) && !overlap(ids(X.columns), bc);
}
/** 种子日历的表头一点没动过,也没多出任何东西(改过名字、列,加过视图都算用户的)。桌面种中文,Unit 按语言种;
 *  老种子和 server 云库种子的「完成」列是 todo 类型。 */
const SEED_HEADS = new Set(['我的日历|text:名称|calendarDate:日期|checkbox:完成', 'Calendar|text:Name|calendarDate:Date|checkbox:Done']);
function seedHeader(X: Obj): boolean {
  const cols = Array.isArray(X.columns) ? (X.columns as Obj[]) : [];
  const only = (o: Obj, keys: string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
  if (typeof X.version !== 'number' || !only(X, ['version', 'name', 'columns', 'rows'])) return false;
  if (!cols.every((c) => isObj(c) && typeof c.id === 'string' && only(c, ['id', 'name', 'type']))) return false;
  return SEED_HEADS.has([X.name, ...cols.map((c) => `${c.type}:${c.name}`.replace(/^todo:/, 'checkbox:'))].join('|'));
}
/** 老版本首启播种、一点没动过的「我的日历」(三条示例):第一次见面时它就是「空的」,用另一边,
 *  不然每多一台设备,三条欢迎日程就在所有人的日历里多一份。日期相对播种当天(D、D+1、D+2),每一格都要和种子逐字一致:
 *  改过时间、打过勾的种子日程是用户的数据,照常并(10-20 Codex 复核:只比标题会把改过期的种子整份丢掉)。 */
function untouchedSeed(X: Obj): boolean {
  const rows = X.rows as Obj[];
  if (!seedHeader(X) || rows.length !== 3) return false;
  const cols = X.columns as Obj[];
  const [n, d, k] = cols.map((c) => c.id as string);
  const first = isObj(rows[0].cells) && typeof rows[0].cells[d] === 'string' ? /^(\d{4})-(\d{2})-(\d{2})T10:00\//.exec(rows[0].cells[d] as string) : null;
  if (!first) return false;
  const day = (plus: number): string => new Date(Date.UTC(+first[1], +first[2] - 1, +first[3] + plus)).toISOString().slice(0, 10);
  const seed = [
    { [n]: '欢迎使用 Calendar Space', [d]: `${day(0)}T10:00/${day(0)}T11:00`, [k]: true },
    { [n]: '整理本周任务', [d]: day(1) },
    { [n]: '项目评审', [d]: `${day(2)}T14:00/${day(2)}T15:30` },
  ];
  return rows.every((r, i) => Object.keys(r).every((key) => key === 'id' || key === 'cells') && same(r.cells, seed[i]));
}

/** 库根上的 Calendar.db 还是没人动过的种子(零行,或原样的三条示例):默认日历搬到 human/ 之后它没用了。
 *  解析不了 = 不知道,一律 false,当成用户的。 */
export function isUntouchedCalendarSeed(text: string | null): boolean {
  const X = parse(text);
  return !!X && (untouchedSeed(X) || (seedHeader(X) && (X.rows as Obj[]).length === 0));
}

/** 只增不减的顶层字段:表格式版本取大;intake(问卷链接 → 已并到第几份)按链接取大,一边缺了也留着另一边的。
 *  往回退的话,用户删掉的那几份答案会重新进表。别的字段回 undefined。 */
function forwardOnly(key: string, o: unknown, t: unknown): unknown {
  if (key === 'version') return typeof o === 'number' && typeof t === 'number' ? Math.max(o, t) : undefined;
  if (key !== 'intake') return undefined;
  const maps = [t, o].filter((x): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x));
  const out: Obj = {};
  for (const m of maps) for (const [k, v] of Object.entries(m)) if (typeof v === 'number') out[k] = Math.max(v, typeof out[k] === 'number' ? out[k] as number : 0);
  return maps.length ? out : undefined;
}

/** fieldColumns:列 id 就是字段名(小组件的记录),两边不一样就是两列,不做日历那种对列 —— 猜错了会把一个字段的值改记到另一个字段上。 */
export function mergeDbFile(ours: string, base: string | null, theirs: string, opts: DbMergeOptions = {}): DbMergeResult | null {
  const T = parse(theirs), O0 = parse(ours);
  if (!O0 || !T) return null;
  let B = parse(base);
  let baseDropped: DbMergeDetails['baseDropped'] = base !== null && !B ? 'unreadable' : null;
  if (B) {
    const ro = replaced(O0, B), rt = replaced(T, B);
    if (ro || rt) { baseDropped = ro && rt ? 'both' : ro ? 'ours' : 'theirs'; B = null; }
  }
  const settled = (content: string): DbMergeResult => opts.cells ? { content, conflict: false, details: { conflicts: [], baseDropped } } : { content, conflict: false };
  if (!B && untouchedSeed(O0)) return settled(theirs);
  if (!B && untouchedSeed(T)) return settled(ours);
  const map = opts.fieldColumns ? new Map<string, string>() : columnMap(O0, T, !B);
  const O = parse(remap(ours, map));
  if (B) B = parse(remap(base!, map));
  if (!O) return null;
  if (opts.cells) return mergeByCell(O, B, T, map.size ? null : ours, theirs, opts, baseDropped);
  let conflict = false;
  const pick = (o: unknown, b: unknown, t: unknown, hasBase: boolean): unknown => {
    if (same(o, t)) return t;
    if (hasBase && same(o, b)) return t;
    if (hasBase && same(t, b)) return o;
    conflict = true;
    return t;
  };
  const mergeList = (o: Obj[], b: Obj[] | null, t: Obj[]): Obj[] | null => {
    const om = byId(o), tm = byId(t), bm = b ? byId(b) : new Map<string, Obj>();
    if (!om || !tm || !bm) return null;
    const one = (id: string): Obj | undefined => {
      const ov = om.get(id), tv = tm.get(id), bv = bm.get(id);
      if (ov && tv) return pick(ov, bv, tv, bv !== undefined) as Obj;
      const only = (ov ?? tv)!;
      return bv !== undefined && same(only, bv) ? undefined : only; // 对面删了、这边没动 → 删;这边改过 / 新加的 → 留
    };
    // ponytail: 顺序 = theirs 的顺序,ours 独有的接在末尾;要保留插入位置再按前驱插
    const order = [...tm.keys(), ...[...om.keys()].filter((id) => !tm.has(id))];
    return order.map(one).filter((x): x is Obj => x !== undefined);
  };
  const out: Obj = {};
  for (const k of [...Object.keys(T), ...Object.keys(O).filter((k) => !(k in T))]) {
    const o = O[k], t = T[k], b = B?.[k];
    if (isIdList(o) && isIdList(t) && (b === undefined || isIdList(b))) {
      const merged = mergeList(o, (b as Obj[] | undefined) ?? null, t);
      if (!merged) return null;
      out[k] = merged;
      continue;
    }
    // Schema versions only advance. A simultaneous page body (v2) and combined view (v3)
    // must retain the forward-read guard in either merge direction, just like cell mode.
    const v = forwardOnly(k, o, t) ?? pick(o, b, t, !!B);
    if (v !== undefined) out[k] = v;
  }
  return { content: `${JSON.stringify(out, null, 2)}\n`, conflict };
}

// ── 按格合(cells 模式,见文件头) ───────────────────────────────────────────

const blank = (v: unknown): boolean => v === undefined || v === null;
/** 只认对象自己的键:列 id / 格子键可以叫 constructor、toString,不能读到原型上的东西。 */
const own = (o: Obj | undefined, k: string): unknown => (o && Object.hasOwn(o, k) ? o[k] : undefined);
/** 不带原型的空对象:往里写 __proto__ 这种键也只是一个普通的键。 */
const bare = (): Obj => Object.create(null) as Obj;
/** 格子 / 字段的比较:null 和缺省当成一样(数据库格子「缺 key 一律视为空」),其余键序无关。 */
const eqv = (a: unknown, b: unknown): boolean => (blank(a) && blank(b)) || same(a, b);
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
/** 字符串集合(select 选项)三方:两边都留的留、任一边删的删、任一边加的加;顺序 = 云端的,本机新加的接在后面。 */
function mergeStringSet(o: string[], b: string[], t: string[]): string[] {
  const O = new Set(o), B = new Set(b), T = new Set(t);
  return [...new Set([...t, ...o])].filter((x) => (O.has(x) && T.has(x)) || (O.has(x) && !B.has(x)) || (T.has(x) && !B.has(x)));
}
/** 键的顺序:云端的在前,本机独有的接在后面。 */
const keysOf = (t: Obj | undefined, o: Obj | undefined): string[] => [...Object.keys(t ?? {}), ...Object.keys(o ?? {}).filter((k) => !t || !Object.hasOwn(t, k))];
/** 撞了不算冲突、取云端的属性:拖出来的列宽。 */
const COSMETIC: Record<string, ReadonlySet<string>> = { columns: new Set(['width']), views: new Set(['widths']) };
const NONE: ReadonlySet<string> = new Set();
type Side = 'ours' | 'theirs';

function mergeByCell(O: Obj, B: Obj | null, T: Obj, oursText: string | null, theirsText: string, opts: DbMergeOptions, baseDropped: DbMergeDetails['baseDropped']): DbMergeResult | null {
  const conflicts: DbMergeFieldConflict[] = [];
  const list = (X: Obj | null, k: string): Obj[] => { const v = X ? own(X, k) : undefined; return isIdList(v) ? v : []; };
  const cellsOf = (r: Obj | undefined): Obj => { const c = own(r, 'cells'); return isObj(c) ? c : {}; };
  // 自动格:调用方给的 + 每一份里(有这一列的)都是修改时间类型的列。哪一份把它改成了别的类型,那边可能在里面手填了东西,不能按时间戳取较晚的
  const auto = new Set<string>(opts.latestKeys ?? []);
  const types = new Map<string, Set<unknown>>();
  for (const X of [O, T, B]) for (const c of list(X, 'columns')) { const id = c.id as string; if (!types.has(id)) types.set(id, new Set()); types.get(id)!.add(own(c, 'type')); }
  for (const [id, ts] of types) if (ts.size === 1 && ts.has('updated')) auto.add(id);
  const groupOf = new Map<string, readonly string[]>();
  for (const g of opts.groups ?? []) for (const k of g) groupOf.set(k, g);
  const later = (a: unknown, b: unknown): unknown => (blank(a) ? b : blank(b) ? a : String(a) > String(b) ? a : b);
  const oRows = byId(list(O, 'rows')), tRows = byId(list(T, 'rows')), bRows = byId(list(B, 'rows'));
  if (!oRows || !tRows || !bRows) return null;
  const rowsOf = (s: Side): Map<string, Obj> => (s === 'ours' ? oRows : tRows);
  // 基线里的列,哪一边删了;删了的列因为另一边动过而留下时,删列那边清掉的格子按没动算(用基线的值)
  const colIds = (X: Obj | null): Set<string> => new Set(list(X, 'columns').map((c) => c.id as string));
  const bCols = colIds(B), oCols = colIds(O), tCols = colIds(T);
  const droppedCols: Record<Side, Set<string>> = { ours: new Set([...bCols].filter((id) => !oCols.has(id))), theirs: new Set([...bCols].filter((id) => !tCols.has(id))) };
  const mask: Record<Side, Set<string>> = { ours: new Set(), theirs: new Set() };

  /** 一处三方:一边改了取改的;同一处两边改成不同的 → 自动格取较晚的、列宽取云端、选项取并集,其余取云端并记一条冲突。 */
  const field = (at: { list: string; id: string; field: string }, o: unknown, b: unknown, t: unknown, hasBase: boolean, kind: 'plain' | 'auto' | 'cosmetic' | 'set'): unknown => {
    if (eqv(o, t)) return t;
    if (hasBase) { if (eqv(o, b)) return t; if (eqv(t, b)) return o; } else { if (blank(o)) return t; if (blank(t)) return o; }
    if (kind === 'auto') return later(o, t);
    if (kind === 'cosmetic') return t;
    if (kind === 'set' && (o === undefined || strList(o)) && (t === undefined || strList(t)) && (b === undefined || strList(b))) {
      return mergeStringSet(o ?? [], hasBase && strList(b) ? b : [], t ?? []);
    }
    conflicts.push({ ...at, base: hasBase ? b : undefined, ours: o, theirs: t });
    return t;
  };
  /** 一行的格子按格合;mask 掉的(这一边删了、却留下来的列)按基线算;同一组的格一起合。 */
  const mergeCells = (id: string, oc: Obj, bc: Obj, tc: Obj, hasBase: boolean): Obj => {
    const cells = bare(), done = new Set<string>();
    const side = (s: Side, c: Obj, k: string): unknown => (mask[s].has(k) ? own(bc, k) : own(c, k));
    for (const ck of keysOf(tc, oc)) {
      if (done.has(ck)) continue;
      const g = groupOf.get(ck);
      if (!g) {
        const v = field({ list: 'rows', id, field: `cells.${ck}` }, side('ours', oc, ck), own(bc, ck), side('theirs', tc, ck), hasBase, auto.has(ck) ? 'auto' : 'plain');
        if (v !== undefined) cells[ck] = v;
        continue;
      }
      // 一组格子当一处合:各自取值时空的不算(null 和缺省一样)
      for (const k of g) done.add(k);
      const pack = (get: (k: string) => unknown): Obj => { const x = bare(); for (const k of g) { const v = get(k); if (!blank(v)) x[k] = v; } return x; };
      const og = pack((k) => side('ours', oc, k)), tg = pack((k) => side('theirs', tc, k)), bg = pack((k) => own(bc, k));
      let from: Side = 'theirs';
      if (eqv(og, tg)) from = 'theirs';
      else if (hasBase && eqv(og, bg)) from = 'theirs';
      else if (hasBase && eqv(tg, bg)) from = 'ours';
      else if (!hasBase && !Object.keys(tg).length) from = 'ours';
      else if (!hasBase && Object.keys(og).length) {
        for (const k of g) if (!eqv(own(og, k), own(tg, k))) conflicts.push({ list: 'rows', id, field: `cells.${k}`, base: undefined, ours: own(og, k), theirs: own(tg, k) });
      } else if (hasBase) {
        // 只记这边真改过(和基线不同)、又被云端换掉的那几格;这边没动的格,换成云端的不算丢
        for (const k of g) if (!eqv(own(og, k), own(bg, k)) && !eqv(own(og, k), own(tg, k))) conflicts.push({ list: 'rows', id, field: `cells.${k}`, base: own(bg, k), ours: own(og, k), theirs: own(tg, k) });
      }
      const src = from === 'ours' ? oc : tc;
      for (const k of g) { const v = side(from, src, k); if (v !== undefined) cells[k] = v; }
    }
    return cells;
  };
  /** 两边都有的一项(行 / 列 / 视图):按属性合,行的 cells 再按格合。 */
  const mergeItem = (name: string, o: Obj, b: Obj | undefined, t: Obj): Obj => {
    const hasBase = b !== undefined, id = t.id as string, cosmetic = COSMETIC[name] ?? NONE;
    const out = bare();
    for (const k of keysOf(t, o)) {
      if (k === 'id') { out.id = t.id; continue; }
      const ov = own(o, k), tv = own(t, k), bv = own(b, k);
      if (name === 'rows' && k === 'cells' && isObj(ov) && isObj(tv) && (bv === undefined || isObj(bv))) {
        out.cells = mergeCells(id, ov, isObj(bv) ? bv : {}, tv, hasBase);
        continue;
      }
      const v = field({ list: name, id, field: k }, ov, bv, tv, hasBase, cosmetic.has(k) ? 'cosmetic' : name === 'columns' && k === 'options' ? 'set' : 'plain');
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  /** x 相对基线 b 改过没有;不算 skip 里的键、cellSkip 里的格子。 */
  const changed = (x: Obj, b: Obj, skip: ReadonlySet<string>, cellSkip: ReadonlySet<string>): boolean => {
    for (const k of keysOf(x, b)) {
      if (k === 'id' || skip.has(k)) continue;
      const xv = own(x, k), bv = own(b, k);
      if (k === 'cells' && isObj(xv) && isObj(bv)) {
        for (const ck of keysOf(xv, bv)) if (!cellSkip.has(ck) && !eqv(own(xv, ck), own(bv, ck))) return true;
        continue;
      }
      if (!eqv(xv, bv)) return true;
    }
    return false;
  };
  /** 这一边在这一列里填过 / 改过值没有(和基线里同一行的这一格比;新加的行有值就算)。 */
  const filledIn = (s: Side, col: string): boolean => {
    for (const [id, r] of rowsOf(s)) if (!eqv(own(cellsOf(r), col), own(cellsOf(bRows.get(id)), col))) return true;
    return false;
  };
  const mergeList = (name: string, o: Obj[], b: Obj[] | null, t: Obj[]): Obj[] | null => {
    const om = byId(o), tm = byId(t), bm = b ? byId(b) : new Map<string, Obj>();
    if (!om || !tm || !bm) return null;
    const out: Obj[] = [];
    // ponytail: 顺序 = theirs 的顺序,ours 独有的接在末尾(同整行模式)
    for (const id of [...tm.keys(), ...[...om.keys()].filter((x) => !tm.has(x))]) {
      const ov = om.get(id), tv = tm.get(id), bv = bm.get(id);
      if (ov && tv) { out.push(mergeItem(name, ov, bv, tv)); continue; }
      const s: Side = ov ? 'ours' : 'theirs', only = (ov ?? tv)!;
      if (bv === undefined) { out.push(only); continue; } // 新加的 / 第一次见面:留
      // 一边删了、另一边还在:另一边真改过才留(编辑赢删除)。只动了自动格、列宽,或只是删列连带清掉的格子,都不算改过 → 删
      const keep = name === 'rows' ? changed(only, bv, NONE, new Set([...auto, ...droppedCols[s]]))
        : changed(only, bv, COSMETIC[name] ?? NONE, NONE) || (name === 'columns' && filledIn(s, id));
      if (!keep) continue;
      if (name === 'columns') { mask[s === 'ours' ? 'theirs' : 'ours'].add(id); out.push(only); continue; }
      if (name === 'rows' && mask[s].size) { // 这一边删过、但留下来的列:这一行那一格取基线的值
        const cells = Object.assign(bare(), cellsOf(only));
        for (const ck of mask[s]) { const v = own(cellsOf(bv), ck); if (v !== undefined) cells[ck] = v; }
        out.push(Object.assign(bare(), only, { cells }));
        continue;
      }
      out.push(only);
    }
    return out;
  };

  const keys = keysOf(T, O), merged = new Map<string, unknown>();
  // 列先合:删列留不留,决定行里那一列的格子怎么合
  for (const k of [...keys.filter((x) => x === 'columns'), ...keys.filter((x) => x !== 'columns')]) {
    const o = own(O, k), t = own(T, k), b = B ? own(B, k) : undefined;
    if (isIdList(o) && isIdList(t) && (b === undefined || isIdList(b))) {
      const l = mergeList(k, o, (b as Obj[] | undefined) ?? null, t);
      if (!l) return null;
      merged.set(k, l);
      continue;
    }
    const v = forwardOnly(k, o, t) ?? field({ list: '', id: '', field: k }, o, b, t, !!B, 'plain');
    if (v !== undefined) merged.set(k, v);
  }
  const out = bare();
  for (const k of keys) if (merged.has(k)) out[k] = merged.get(k);
  const details: DbMergeDetails = { conflicts, baseDropped };
  const conflict = conflicts.length > 0;
  // 结果和某一份一样就原样给回那份的字节:两台合出来一样,下一轮是空转,不为排版互推
  if (same(out, T)) return { content: theirsText, conflict, details };
  if (oursText !== null && same(out, O)) return { content: oursText, conflict, details };
  return { content: `${JSON.stringify(out, null, 2)}\n`, conflict, details };
}

/** 没有基线的两份文本取并集:theirs 原样,再接上 ours 里 theirs 没有的行(按 ours 的顺序)。一行都不丢;
 *  同一件事两边写法不同会两种都在,留给人收拾 —— 比整份二选一、把另一份藏进本机副本好。 */
export function unionLines(ours: string, theirs: string): string {
  const have = new Set(theirs.split('\n'));
  const extra = ours.split('\n').filter((line) => line.trim() && !have.has(line));
  if (!extra.length) return theirs;
  const head = theirs.replace(/\n+$/, '');
  return `${head}${head ? '\n' : ''}${extra.join('\n')}${theirs.endsWith('\n') || (!theirs && ours.endsWith('\n')) ? '\n' : ''}`;
}
