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
 *  - 自动写的格(type 为 'updated' 的修改时间列,和调用方给的 latestKeys,如 Agent 日历的 lastRun):两边都改取较晚的、不算冲突;
 *    判断「这一行改过没有」时也不算 —— 一边删了这行、另一边只是到点盖了 lastRun / 修改时间,删除生效。真改了内容的照旧改的赢(不丢字)。
 *    删列:另一边没动这一列(只拖了列宽也算没动)= 删;另一边改过这一列或在这一列里填过值 = 列留下,删列那边清掉的格子按没动算。
 *  - 基线被放下不再悄悄并集:基线读不懂、或一边和基线一个行 id、一个列 id 都对不上(replaced)时,照旧按第一次见面合出并集,
 *    但 conflict = true、details.baseDropped 说明是哪一边,由调用方决定怎么办(镜像那边认这是库里重新播种,照旧合)。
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
/** conflict = 合并结果里丢了本机的东西(同一格撞车),或基线被放下了。details 只在 cells 模式下有。 */
export interface DbMergeResult { content: string; conflict: boolean; details?: DbMergeDetails }
export interface DbMergeOptions {
  fieldColumns?: boolean;
  /** 按格合(见文件头)。只给日历。 */
  cells?: boolean;
  /** cells 模式下的自动格:两边都改取较晚的(按字符串比,ISO 时间就是按时间比)、不算冲突,也不算「改过这一行」。type 为 'updated' 的列自动算进来。 */
  latestKeys?: readonly string[];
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
  if (opts.cells) return mergeByCell(O, B, T, map.size ? null : ours, theirs, opts.latestKeys ?? [], baseDropped);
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
    const v = pick(o, b, t, !!B);
    if (v !== undefined) out[k] = v;
  }
  return { content: `${JSON.stringify(out, null, 2)}\n`, conflict };
}

// ── 按格合(cells 模式,见文件头) ───────────────────────────────────────────

const blank = (v: unknown): boolean => v === undefined || v === null;
/** 格子 / 字段的比较:null 和缺省当成一样(数据库格子「缺 key 一律视为空」),其余键序无关。 */
const eqv = (a: unknown, b: unknown): boolean => (blank(a) && blank(b)) || same(a, b);
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
/** 字符串集合(select 选项)三方:两边都留的留、任一边删的删、任一边加的加;顺序 = 云端的,本机新加的接在后面。 */
function mergeStringSet(o: string[], b: string[], t: string[]): string[] {
  const O = new Set(o), B = new Set(b), T = new Set(t);
  return [...new Set([...t, ...o])].filter((x) => (O.has(x) && T.has(x)) || (O.has(x) && !B.has(x)) || (T.has(x) && !B.has(x)));
}
/** 键的顺序:云端的在前,本机独有的接在后面。 */
const keysOf = (t: Obj | undefined, o: Obj | undefined): string[] => [...Object.keys(t ?? {}), ...Object.keys(o ?? {}).filter((k) => !t || !(k in t))];
/** 撞了不算冲突、取云端的属性:拖出来的列宽。 */
const COSMETIC: Record<string, ReadonlySet<string>> = { columns: new Set(['width']), views: new Set(['widths']) };
const NONE: ReadonlySet<string> = new Set();
type Side = 'ours' | 'theirs';

function mergeByCell(O: Obj, B: Obj | null, T: Obj, oursText: string | null, theirsText: string, latestKeys: readonly string[], baseDropped: DbMergeDetails['baseDropped']): DbMergeResult | null {
  const conflicts: DbMergeFieldConflict[] = [];
  const list = (X: Obj | null, k: string): Obj[] => (X && isIdList(X[k]) ? (X[k] as Obj[]) : []);
  const cellsOf = (r: Obj | undefined): Obj => (r && isObj(r.cells) ? r.cells : {});
  const auto = new Set<string>(latestKeys);
  for (const c of [...list(O, 'columns'), ...list(T, 'columns')]) if (c.type === 'updated') auto.add(c.id as string);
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
  /** 两边都有的一项(行 / 列 / 视图):按属性合,行的 cells 再按格合。 */
  const mergeItem = (name: string, o: Obj, b: Obj | undefined, t: Obj): Obj => {
    const hasBase = b !== undefined, id = t.id as string, cosmetic = COSMETIC[name] ?? NONE;
    const out: Obj = {};
    for (const k of keysOf(t, o)) {
      if (k === 'id') { out.id = t.id; continue; }
      if (name === 'rows' && k === 'cells' && isObj(o.cells) && isObj(t.cells) && (b?.cells === undefined || isObj(b.cells))) {
        const oc = o.cells, tc = t.cells, bc = cellsOf(b), cells: Obj = {};
        for (const ck of keysOf(tc, oc)) {
          const v = field({ list: name, id, field: `cells.${ck}` }, mask.ours.has(ck) ? bc[ck] : oc[ck], bc[ck], mask.theirs.has(ck) ? bc[ck] : tc[ck], hasBase, auto.has(ck) ? 'auto' : 'plain');
          if (v !== undefined) cells[ck] = v;
        }
        out.cells = cells;
        continue;
      }
      const v = field({ list: name, id, field: k }, o[k], b?.[k], t[k], hasBase, cosmetic.has(k) ? 'cosmetic' : name === 'columns' && k === 'options' ? 'set' : 'plain');
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  /** x 相对基线 b 改过没有;不算 skip 里的键、cellSkip 里的格子。 */
  const changed = (x: Obj, b: Obj, skip: ReadonlySet<string>, cellSkip: ReadonlySet<string>): boolean => {
    for (const k of keysOf(x, b)) {
      if (k === 'id' || skip.has(k)) continue;
      if (k === 'cells' && isObj(x.cells) && isObj(b.cells)) {
        const xc = x.cells, bc = b.cells;
        for (const ck of keysOf(xc, bc)) if (!cellSkip.has(ck) && !eqv(xc[ck], bc[ck])) return true;
        continue;
      }
      if (!eqv(x[k], b[k])) return true;
    }
    return false;
  };
  /** 这一边在这一列里填过 / 改过值没有(和基线里同一行的这一格比;新加的行有值就算)。 */
  const filledIn = (s: Side, col: string): boolean => {
    for (const [id, r] of rowsOf(s)) if (!eqv(cellsOf(r)[col], cellsOf(bRows.get(id))[col])) return true;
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
        const cells = { ...cellsOf(only) };
        for (const ck of mask[s]) if (cellsOf(bv)[ck] !== undefined) cells[ck] = cellsOf(bv)[ck];
        out.push({ ...only, cells });
        continue;
      }
      out.push(only);
    }
    return out;
  };

  const keys = keysOf(T, O), merged = new Map<string, unknown>();
  // 列先合:删列留不留,决定行里那一列的格子怎么合
  for (const k of [...keys.filter((x) => x === 'columns'), ...keys.filter((x) => x !== 'columns')]) {
    const o = O[k], t = T[k], b = B?.[k];
    if (isIdList(o) && isIdList(t) && (b === undefined || isIdList(b))) {
      const l = mergeList(k, o, (b as Obj[] | undefined) ?? null, t);
      if (!l) return null;
      merged.set(k, l);
      continue;
    }
    const v = k === 'version' && typeof o === 'number' && typeof t === 'number' ? Math.max(o, t) : field({ list: '', id: '', field: k }, o, b, t, !!B, 'plain');
    if (v !== undefined) merged.set(k, v);
  }
  const out: Obj = {};
  for (const k of keys) if (merged.has(k)) out[k] = merged.get(k);
  const conflict = conflicts.length > 0 || baseDropped !== null;
  const details: DbMergeDetails = { conflicts, baseDropped };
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
