/** 冻结件:2026-12-08 origin/main(407dd99ac)的 contracts/dbRowMerge.ts 原样,只给测试当「旧规则」用 ——
 *  负对照(新用例在旧规则上必须红)和「老合并 / 新合并轮流合同一份」的收敛用例。不要改它;tsc 不编 test/。 */
/** Amadeus 数据库文件(DbFile JSON,日历 CALENDAR.db / Calendar.db 就是它)的三方合并:按 id 对齐行(列、视图同理),
 *  两边改了不同的行 = 都留下;同一行两边改得不一样 = 冲突,取 theirs 那份并报 conflict(调用方把 ours 整份另存副本)。
 *  一边改、一边删 = 留改过的(和同步的「编辑胜删除」一个口径);一边删、另一边没动 = 删。
 *  base 为 null(第一次见面,不知道上次一致时是什么样)= 取并集:谁有的都留下,不把「对方没有」当成「对方删了」。
 *  两台设备各自播种的日历列 id 是随机的:第一次见面先把 ours 的列按「同类型同名」(其次「该类型两边各只剩一列」)对到 theirs 的 id 上,
 *  否则并出来是两套列、日历视图只认其中一套日期列,一半日程看不见。
 *  任何一份解析不了、或同一份里 id 重复 → 返回 null,调用方退回整份冲突副本(不冒险合)。 */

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

export interface DbMergeResult { content: string; conflict: boolean }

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
export function mergeDbFile(ours: string, base: string | null, theirs: string, opts: { fieldColumns?: boolean } = {}): DbMergeResult | null {
  const T = parse(theirs), O0 = parse(ours);
  if (!O0 || !T) return null;
  let B = parse(base);
  if (B && (replaced(O0, B) || replaced(T, B))) B = null;
  if (!B && untouchedSeed(O0)) return { content: theirs, conflict: false };
  if (!B && untouchedSeed(T)) return { content: ours, conflict: false };
  const map = opts.fieldColumns ? new Map<string, string>() : columnMap(O0, T, !B);
  const O = parse(remap(ours, map));
  if (B) B = parse(remap(base!, map));
  if (!O) return null;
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

/** 没有基线的两份文本取并集:theirs 原样,再接上 ours 里 theirs 没有的行(按 ours 的顺序)。一行都不丢;
 *  同一件事两边写法不同会两种都在,留给人收拾 —— 比整份二选一、把另一份藏进本机副本好。 */
export function unionLines(ours: string, theirs: string): string {
  const have = new Set(theirs.split('\n'));
  const extra = ours.split('\n').filter((line) => line.trim() && !have.has(line));
  if (!extra.length) return theirs;
  const head = theirs.replace(/\n+$/, '');
  return `${head}${head ? '\n' : ''}${extra.join('\n')}${theirs.endsWith('\n') || (!theirs && ours.endsWith('\n')) ? '\n' : ''}`;
}
