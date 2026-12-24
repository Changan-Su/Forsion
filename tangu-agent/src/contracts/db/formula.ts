/** 公式列引擎:极小表达式语言(无 eval、无依赖),渲染层按行求值,结果不落盘。
 *
 *  语法:
 *  - 列引用 `{列名}`(也认列 id);字符串 "…" / '…';数字;true/false
 *  - 运算 + - * / %、比较 == != > < >= <=、逻辑 && || !、括号
 *  - `+` 两侧都是数值系(number/null/boolean)才做加法,否则字符串拼接
 *  - 空单元格(null)参与算术按 0、参与拼接按 ''(飞书口径)
 *  - 函数(大小写无关,按 lower 匹配)—— 完整清单(改这里的同时改 switch,反之亦然):
 *      逻辑    if(c,a,b) ifs(c1,v1,c2,v2,…[,缺省值])(只算命中的分支;都不成立且没给缺省值 → 空) and(…) or(…) not(x) empty(x)
 *      数学    round(n[,d]) floor(n) ceil(n) abs(n) min(…) max(…)
 *      文本    len(x) lower(s) upper(s) trim(s) contains(a,b) replace(s,a,b) concat(…)
 *      转换    number(x) value(x)(同义:数字化,非数字抛错;飞书 VALUE)
 *              text(x) → 字符串;text(date, pattern) → 同 format(飞书 TEXT 二参)
 *      日期    today() days(a,b) format(date, pattern)(pattern 里 YYYY/MM/DD 替换,其余字符原样;非日期抛错)
 *              now()(当前日期和时刻) dateAdd(d,n,unit) dateSubtract(d,n,unit) dateBetween(a,b,unit)(= a − b,向零取整)
 *              year(d) month(d)(1–12) date(d)(1–31) day(d)(周一 1 … 周日 7) hour(d) minute(d)
 *    参数个数按各函数上下界校验(多给/少给都抛错,不再静默吞掉多余参数)
 *
 *  日期函数的口径(now 到 minute 这一组;语义照 Notion 公式):
 *  - 日期值是 `YYYY-MM-DD`、`YYYY-MM-DDTHH:mm` 或 `起/止` 区间,区间取开始那头;不存在的日期(2-30)和非日期抛错,
 *    **空日期 → 空**(不抛:一列里总有没填日期的行)。days / format 仍是空值抛错
 *  - unit 认 years quarters months weeks days hours minutes,单数形和大小写也认;别的抛错
 *  - 按墙上时间算,不看机器时区:加一天永远是第二天的同一时刻,夏令时切换当天也一样,桌面和引擎算出来一致
 *  - 加月 / 季 / 年时目标月没有这一天 → 夹到月底(1-31 加一个月 = 2-28 或 2-29);小数的 n 四舍五入到天 / 月 / 分钟
 *  - 只有日期的值加天以上仍只有日期;加小时 / 分钟按 00:00 起算,结果带时刻
 *
 *  错误(未知列/未知函数/语法/非数字算术/循环引用)抛 FormulaError;
 *  evalRowFormulas 把单列错误折算成 '#错误' 字符串,不连坐整行。 */
import type { CellValue, DbColumn } from './types.js'

export class FormulaError extends Error {}

// ── 词法 ────────────────────────────────────────────────────────────────────

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ref'; v: string }
  | { t: 'ident'; v: string }
  | { t: 'op'; v: string }

function lex(src: string, positions?: Array<[number, number]>): Tok[] {
  const toks: Tok[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) { i++; continue }
    if (positions) positions.push([i, i])
    if (ch === '{') {
      const j = src.indexOf('}', i + 1)
      if (j < 0) throw new FormulaError('列引用未闭合:缺 }')
      const name = src.slice(i + 1, j).trim()
      if (!name) throw new FormulaError('空的列引用 {}')
      if (positions) positions[positions.length - 1][1] = j + 1
      toks.push({ t: 'ref', v: name })
      i = j + 1
      continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      let s = ''
      while (j < src.length && src[j] !== ch) {
        s += src[j] === '\\' && j + 1 < src.length ? src[++j] : src[j]
        j++
      }
      if (j >= src.length) throw new FormulaError('字符串未闭合')
      toks.push({ t: 'str', v: s })
      i = j + 1
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^\d*\.?\d+/.exec(src.slice(i))!
      toks.push({ t: 'num', v: Number(m[0]) })
      i += m[0].length
      continue
    }
    if (/[A-Za-z_一-鿿]/.test(ch)) {
      const m = /^[A-Za-z_一-鿿][A-Za-z0-9_一-鿿]*/.exec(src.slice(i))!
      toks.push({ t: 'ident', v: m[0] })
      i += m[0].length
      continue
    }
    const two = src.slice(i, i + 2)
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) {
      toks.push({ t: 'op', v: two })
      i += 2
      continue
    }
    if ('+-*/%><!(),'.includes(ch)) {
      toks.push({ t: 'op', v: ch })
      i++
      continue
    }
    throw new FormulaError(`无法识别的字符:${ch}`)
  }
  return toks
}

function columnForRef(columns: DbColumn[], name: string): DbColumn | undefined {
  const direct = columns.find(c => c.name === name) ?? columns.find(c => c.id === name)
  if (direct) return direct
  const keyed = /^@+id\/(.*)$/.exec(name)
  return keyed ? columns.find(c => encodeURIComponent(c.id) === keyed[1]) : undefined
}

/** Apply the label and its formula edits in one database mutation, against the same column snapshot. */
export function renameColumnAndFormulas(columns: DbColumn[], id: string, name: string, newId = id): DbColumn[] {
  const after = columns.map(c => c.id === id ? { ...c, name, id: newId } : c)
  return after.map(col => {
    if (col.type !== 'formula' || !col.formula) return col
    const source = col.formula
    const positions: Array<[number, number]> = []
    let tokens: Tok[]
    try { tokens = lex(source, positions) } catch { return col }
    let formula = source
    for (let i = tokens.length - 1; i >= 0; i--) {
      const token = tokens[i]
      if (token.t !== 'ref' && (token.t !== 'ident' || token.v === 'true' || token.v === 'false' || tokens[i + 1]?.v === '(' && tokens[i + 1]?.t === 'op')) continue
      const was = columnForRef(columns, token.v)
      if (!was) continue
      const wanted = was.id === id ? newId : was.id
      if (columnForRef(after, token.v)?.id === wanted && !(was.id === id && was.name === token.v && name !== token.v)) continue
      const target = after.find(c => c.id === wanted)!
      let replacement = [target.name, target.id].find(s => s && s === s.trim() && !s.includes('}') && columnForRef(after, s)?.id === wanted)
      if (!replacement) {
        replacement = '@id/' + encodeURIComponent(target.id)
        while (columnForRef(after, replacement)?.id !== wanted) replacement = '@' + replacement
      }
      const [start, end] = positions[i]
      formula = formula.slice(0, start) + `{${replacement}}` + formula.slice(token.t === 'ref' ? end : start + token.v.length)
    }
    return formula === source ? col : { ...col, formula }
  })
}

// ── 语法(递归下降;优先级 || < && < 比较 < 加减 < 乘除 < 一元) ──────────────────

type Ast =
  | { t: 'lit'; v: CellValue }
  | { t: 'ref'; name: string }
  | { t: 'un'; op: string; a: Ast }
  | { t: 'bin'; op: string; a: Ast; b: Ast }
  | { t: 'call'; fn: string; args: Ast[] }

function parse(src: string): Ast {
  const toks = lex(src)
  let p = 0
  const peek = (): Tok | undefined => toks[p]
  const isOp = (v: string): boolean => peek()?.t === 'op' && (peek() as { v: string }).v === v
  const eat = (v: string): void => {
    if (!isOp(v)) throw new FormulaError(`期待 ${v}`)
    p++
  }
  const primary = (): Ast => {
    const tk = peek()
    if (!tk) throw new FormulaError('表达式意外结束')
    if (tk.t === 'num' || tk.t === 'str') { p++; return { t: 'lit', v: tk.v } }
    if (tk.t === 'ref') { p++; return { t: 'ref', name: tk.v } }
    if (tk.t === 'ident') {
      p++
      if (tk.v === 'true') return { t: 'lit', v: true }
      if (tk.v === 'false') return { t: 'lit', v: false }
      if (isOp('(')) {
        p++
        const args: Ast[] = []
        if (!isOp(')')) {
          args.push(expr())
          while (isOp(',')) { p++; args.push(expr()) }
        }
        eat(')')
        return { t: 'call', fn: tk.v.toLowerCase(), args }
      }
      // 裸标识符按列引用(单个词的列名可省 {}) —— {销量}*2 也能写 销量*2。
      return { t: 'ref', name: tk.v }
    }
    if (tk.t === 'op' && tk.v === '(') {
      p++
      const e = expr()
      eat(')')
      return e
    }
    if (tk.t === 'op' && (tk.v === '-' || tk.v === '!')) {
      p++
      return { t: 'un', op: tk.v, a: primary() }
    }
    throw new FormulaError(`意外的记号:${String(tk.v)}`)
  }
  const level = (ops: string[], next: () => Ast): (() => Ast) => (): Ast => {
    let a = next()
    for (;;) {
      const tk = peek()
      if (tk?.t === 'op' && ops.includes(tk.v)) {
        p++
        a = { t: 'bin', op: tk.v, a, b: next() }
      } else return a
    }
  }
  // 一元 -/! 由 primary 自己消化(前缀),这里直接以 primary 为最高优先级层。
  const mul = level(['*', '/', '%'], primary)
  const add = level(['+', '-'], mul)
  const cmp = level(['==', '!=', '>', '<', '>=', '<='], add)
  const and = level(['&&'], cmp)
  const or = level(['||'], and)
  const expr = or
  const root = expr()
  if (p < toks.length) throw new FormulaError('表达式尾部有多余内容')
  return root
}

const astCache = new Map<string, Ast>()
function parseCached(src: string): Ast {
  const hit = astCache.get(src)
  if (hit) return hit
  if (astCache.size > 500) astCache.clear() // ponytail: 简单封顶,LRU 等真有几百条公式再说
  const ast = parse(src)
  astCache.set(src, ast)
  return ast
}

// ── 求值 ────────────────────────────────────────────────────────────────────

/** 数值系操作数(可无损当数字):number/null(=0)/boolean(=1/0)。字符串不算 —— `+` 才能区分拼接。 */
const isNumeric = (v: CellValue): v is number | boolean | null => v == null || typeof v === 'number' || typeof v === 'boolean'
const toNum = (v: CellValue): number => {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'string') {
    const n = Number(v)
    if (Number.isFinite(n)) return n
    throw new FormulaError(`「${v}」不是数字`)
  }
  throw new FormulaError('多选值不能参与算术')
}
const toStr = (v: CellValue): string => (v == null ? '' : Array.isArray(v) ? v.join(', ') : String(v))
const toBool = (v: CellValue): boolean => !(v == null || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length === 0))
const isEmptyV = (v: CellValue): boolean => v == null || v === '' || (Array.isArray(v) && v.length === 0)

export interface EvalOpts {
  /** today() 的返回值(测试注入);缺 = 本机当天 'YYYY-MM-DD'。 */
  today?: string
  /** now() 的返回值(测试注入 / 渲染层按分钟刷新);缺 = 本机此刻 'YYYY-MM-DDTHH:mm'。 */
  now?: string
}

/** 本机当天 'YYYY-MM-DD'(渲染层的午夜换日键也用它,保持同一口径)。 */
export const todayStr = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** 本机此刻 'YYYY-MM-DDTHH:mm'(now() 的缺省值;渲染层的分钟换键、引擎的算术模板也用它)。 */
export const nowStr = (d = new Date()): string =>
  `${todayStr(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/** 'YYYY-MM-DD…'(calendarDate 的 start 侧兼容:取前 10 位)→ UTC 毫秒;非日期抛错。 */
const dateMs = (v: CellValue): number => {
  const s = toStr(v).slice(0, 10)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) throw new FormulaError(`「${toStr(v)}」不是日期`)
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

/** format(date, pattern):'YYYY-MM-DD…'(取前 10 位,与 dateMs 同口径)按 pattern 排版;
 *  只认 YYYY / MM / DD 三个占位,其余字符原样保留(如 "YYYY年MM月");非日期抛错。 */
const formatDate = (v: CellValue, pattern: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toStr(v).slice(0, 10))
  if (!m) throw new FormulaError(`「${toStr(v)}」不是日期`)
  return pattern.replace(/YYYY|MM|DD/g, (k) => (k === 'YYYY' ? m[1] : k === 'MM' ? m[2] : m[3]))
}

// ── 日期运算(now / dateAdd / dateBetween / 取年月日时分) ───────────────────────────
// 墙上时间按 UTC 分量存成毫秒:Date.UTC 只当进位器用,不涉及任何时区换算。

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000
interface Wall { ms: number; timed: boolean }

/** 日期值 → 墙上时间;空 → null;非日期 / 不存在的日期抛错。秒和时区后缀不参与(照写着的钟点读)。 */
const wallOf = (v: CellValue): Wall | null => {
  if (isEmptyV(v)) return null
  const s = toStr(v)
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s.split('/')[0].trim())
  const [y, mo, d, h, mi] = m ? m.slice(1).map((x) => Number(x ?? 0)) : []
  const at = m ? new Date(Date.UTC(y, mo - 1, d, h, mi)) : null
  if (!at || at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d || h > 23 || mi > 59) throw new FormulaError(`「${s}」不是日期`)
  return { ms: at.getTime(), timed: m![4] !== undefined }
}
const wallStr = (ms: number, timed: boolean): string => {
  const at = new Date(ms)
  // 四位年份以外的串再也读不回来(DATE 正则只认四位),与其写出坏日期不如报错
  if (!(at.getTime() >= Date.UTC(1000, 0, 1) && at.getTime() < Date.UTC(10000, 0, 1))) throw new FormulaError('日期超出范围')
  return at.toISOString().slice(0, timed ? 16 : 10)
}
const addMonths = (ms: number, months: number): number => {
  const at = new Date(ms)
  const first = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months, 1)
  const target = new Date(first)
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return first + (Math.min(at.getUTCDate(), last) - 1) * DAY_MS + (ms - Math.floor(ms / DAY_MS) * DAY_MS)
}
/** 四舍五入,正负对称(dateSubtract 是取负再加,-1.5 与 1.5 要取到同样远)。 */
const roundAway = (n: number): number => Math.sign(n) * Math.round(Math.abs(n))
const MONTHS_PER: Record<string, number> = { month: 1, quarter: 3, year: 12 }
const MS_PER: Record<string, number> = { minute: MINUTE_MS, hour: 60 * MINUTE_MS, day: DAY_MS, week: 7 * DAY_MS }
const unitOf = (raw: string): string => {
  const unit = raw.trim().toLowerCase().replace(/s$/, '')
  if (!Object.hasOwn(MONTHS_PER, unit) && !Object.hasOwn(MS_PER, unit)) throw new FormulaError(`未知日期单位 ${raw}`)
  return unit
}
const dateAdd = (v: CellValue, n: number, rawUnit: string): CellValue => {
  const unit = unitOf(rawUnit)
  const at = wallOf(v)
  if (!at) return null
  const clock = unit === 'hour' || unit === 'minute'
  if (unit in MONTHS_PER) return wallStr(addMonths(at.ms, roundAway(n * MONTHS_PER[unit])), at.timed)
  const step = clock ? MINUTE_MS : DAY_MS
  return wallStr(at.ms + roundAway((n * MS_PER[unit]) / step) * step, at.timed || clock)
}
const dateBetween = (a: CellValue, b: CellValue, rawUnit: string): CellValue => {
  const unit = unitOf(rawUnit)
  const x = wallOf(a)
  const y = wallOf(b)
  if (!x || !y) return null
  const [from, to] = x.ms < y.ms ? [x.ms, y.ms] : [y.ms, x.ms]
  let whole: number
  if (unit in MONTHS_PER) {
    const [f, t] = [new Date(from), new Date(to)]
    let months = (t.getUTCFullYear() - f.getUTCFullYear()) * 12 + t.getUTCMonth() - f.getUTCMonth()
    if (addMonths(from, months) > to) months-- // 与 dateAdd 同一套夹月底:加回去不越过终点的最大整月数
    whole = Math.floor(months / MONTHS_PER[unit])
  } else whole = Math.floor((to - from) / MS_PER[unit])
  return whole && x.ms < y.ms ? -whole : whole
}
/** 取日期的一部分(空日期 → 空)。 */
const datePart = (v: CellValue, part: (at: Date) => number): CellValue => {
  const at = wallOf(v)
  return at ? part(new Date(at.ms)) : null
}

function evalAst(ast: Ast, get: (name: string) => CellValue, opts: EvalOpts): CellValue {
  const ev = (a: Ast): CellValue => evalAst(a, get, opts)
  switch (ast.t) {
    case 'lit':
      return ast.v
    case 'ref':
      return get(ast.name)
    case 'un': {
      const v = ev(ast.a)
      return ast.op === '-' ? -toNum(v) : !toBool(v)
    }
    case 'bin': {
      const { op } = ast
      if (op === '&&') return toBool(ev(ast.a)) && toBool(ev(ast.b))
      if (op === '||') return toBool(ev(ast.a)) || toBool(ev(ast.b))
      const a = ev(ast.a)
      const b = ev(ast.b)
      if (op === '+') return isNumeric(a) && isNumeric(b) ? toNum(a) + toNum(b) : toStr(a) + toStr(b)
      if (op === '-') return toNum(a) - toNum(b)
      if (op === '*') return toNum(a) * toNum(b)
      if (op === '/') {
        const d = toNum(b)
        if (d === 0) throw new FormulaError('除以 0')
        return toNum(a) / d
      }
      if (op === '%') {
        const d = toNum(b)
        if (d === 0) throw new FormulaError('除以 0') // 不守这条,NaN 会让 == 比较悄悄判「相等」
        return toNum(a) % d
      }
      if (op === '==') return cmpV(a, b) === 0
      if (op === '!=') return cmpV(a, b) !== 0
      if (op === '>') return cmpV(a, b) > 0
      if (op === '<') return cmpV(a, b) < 0
      if (op === '>=') return cmpV(a, b) >= 0
      if (op === '<=') return cmpV(a, b) <= 0
      throw new FormulaError(`未知运算符 ${op}`)
    }
    case 'call': {
      const { fn } = ast
      const args = ast.args
      const n = (i: number): number => toNum(ev(args[i]))
      const s = (i: number): string => toStr(ev(args[i]))
      /** 参数个数校验:下界 k、上界 max(缺省 = k,即恰好 k 个)。多余参数以前被静默吞掉
       *  (text(d,"YYYY-MM") 返回整个日期串 —— 错值不报错),现在一律抛错。 */
      const need = (k: number, max: number = k): void => {
        if (args.length < k) throw new FormulaError(`${fn} 需要 ${k} 个参数`)
        if (args.length > max) throw new FormulaError(max === k ? `${fn} 只接受 ${k} 个参数` : `${fn} 最多接受 ${max} 个参数`)
      }
      switch (fn) {
        case 'if': need(3); return toBool(ev(args[0])) ? ev(args[1]) : ev(args[2])
        case 'ifs': {
          need(2, Infinity)
          for (let i = 0; i + 1 < args.length; i += 2) if (toBool(ev(args[i]))) return ev(args[i + 1])
          return args.length % 2 ? ev(args[args.length - 1]) : null
        }
        case 'and': return args.every((a) => toBool(ev(a)))
        case 'or': return args.some((a) => toBool(ev(a)))
        case 'not': need(1); return !toBool(ev(args[0]))
        case 'empty': need(1); return isEmptyV(ev(args[0]))
        case 'round': { need(1, 2); const d = args.length > 1 ? n(1) : 0; const f = 10 ** d; return Math.round(n(0) * f) / f }
        case 'floor': need(1); return Math.floor(n(0))
        case 'ceil': need(1); return Math.ceil(n(0))
        case 'abs': need(1); return Math.abs(n(0))
        case 'min': need(1, Infinity); return Math.min(...args.map((_, i) => n(i)))
        case 'max': need(1, Infinity); return Math.max(...args.map((_, i) => n(i)))
        case 'len': { need(1); const v = ev(args[0]); return Array.isArray(v) ? v.length : toStr(v).length }
        case 'lower': need(1); return s(0).toLowerCase()
        case 'upper': need(1); return s(0).toUpperCase()
        case 'trim': need(1); return s(0).trim()
        case 'contains': need(2); return s(0).includes(s(1))
        case 'replace': need(3); return s(0).split(s(1)).join(s(2))
        case 'concat': return args.map((_, i) => s(i)).join('')
        case 'number': need(1); return toNum(ev(args[0]))
        case 'value': need(1); return toNum(ev(args[0])) // 飞书 VALUE():与 number 同义,非数字串抛错
        // 飞书 TEXT(日期, "YYYY-MM") 二参 = 日期排版(同 format);单参照旧转字符串
        case 'text': need(1, 2); return args.length > 1 ? formatDate(ev(args[0]), s(1)) : toStr(ev(args[0]))
        case 'today': need(0); return opts.today ?? todayStr()
        case 'days': need(2); return Math.round((dateMs(ev(args[0])) - dateMs(ev(args[1]))) / 86400000)
        case 'format': need(2); return formatDate(ev(args[0]), s(1))
        case 'now': need(0); return opts.now ?? nowStr()
        case 'dateadd': need(3); return dateAdd(ev(args[0]), n(1), s(2))
        case 'datesubtract': need(3); return dateAdd(ev(args[0]), -n(1), s(2))
        case 'datebetween': need(3); return dateBetween(ev(args[0]), ev(args[1]), s(2))
        case 'year': need(1); return datePart(ev(args[0]), (at) => at.getUTCFullYear())
        case 'month': need(1); return datePart(ev(args[0]), (at) => at.getUTCMonth() + 1)
        case 'date': need(1); return datePart(ev(args[0]), (at) => at.getUTCDate())
        case 'day': need(1); return datePart(ev(args[0]), (at) => at.getUTCDay() || 7)
        case 'hour': need(1); return datePart(ev(args[0]), (at) => at.getUTCHours())
        case 'minute': need(1); return datePart(ev(args[0]), (at) => at.getUTCMinutes())
        default:
          throw new FormulaError(`未知函数 ${fn}`)
      }
    }
  }
}

/** 比较:双数值系走数字,其余走字符串(localeCompare 会把 '10'<'9',这里用普通字典序保持确定性)。 */
function cmpV(a: CellValue, b: CellValue): number {
  if (isNumeric(a) && isNumeric(b)) {
    const x = toNum(a)
    const y = toNum(b)
    return x < y ? -1 : x > y ? 1 : 0
  }
  const x = toStr(a)
  const y = toStr(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/** 单表达式求值:get(名) 返回列值(未知列请抛 FormulaError)。 */
export function evalFormula(src: string, get: (name: string) => CellValue, opts: EvalOpts = {}): CellValue {
  return evalAst(parseCached(src), get, opts)
}

/** 整行公式列物化:返回 { 列id → 计算值 };单列出错 → '#错误'(不连坐);
 *  公式可引用公式列(按需递归),循环引用 → '#循环'。引用按列名优先、列 id 兜底。 */
export function evalRowFormulas(
  columns: DbColumn[],
  cells: Record<string, CellValue>,
  opts: EvalOpts = {},
): Record<string, CellValue> {
  const out: Record<string, CellValue> = {}
  // 出过错的列单独记账:后续列引用它时**重抛**而不是把 '#错误' 哨兵字符串当值参与运算。
  const errs = new Map<string, FormulaError>()
  const visiting = new Set<string>()
  const valueOf = (col: DbColumn): CellValue => {
    if (col.type !== 'formula') {
      const v = cells[col.id] ?? null
      // 引用列算不出来(不认识的聚合方式 / 目标公式出错)时,占位字符串同样不能当值参与运算
      if (col.type === 'lookup' && isErrorValue(v)) throw new FormulaError(v === '#循环' ? '循环引用' : '引用的列出错')
      return v
    }
    const err = errs.get(col.id)
    if (err) throw err
    if (col.id in out) return out[col.id]
    if (visiting.has(col.id)) throw new FormulaError('循环引用')
    visiting.add(col.id)
    try {
      const v = col.formula?.trim() ? evalFormula(col.formula, get, opts) : null
      out[col.id] = v
      return v
    } catch (e) {
      const fe = e instanceof FormulaError ? e : new FormulaError(String(e))
      errs.set(col.id, fe)
      throw fe
    } finally {
      visiting.delete(col.id)
    }
  }
  const get = (name: string): CellValue => {
    const col = columnForRef(columns, name)
    if (!col) throw new FormulaError(`未知列 {${name}}`)
    return valueOf(col)
  }
  for (const col of columns) {
    if (col.type !== 'formula') continue
    try {
      valueOf(col)
    } catch {
      /* 已入 errs */
    }
  }
  for (const [id, e] of errs) out[id] = e.message === '循环引用' ? '#循环' : '#错误'
  return out
}

/** 列类型是 formula / lookup 的格子算不出来时的占位值(界面标红)。 */
export const isErrorValue = (v: CellValue | undefined): boolean => v === '#错误' || v === '#循环'

/** lookup 的全部聚合方式(菜单顺序;落盘值,名字不能改)。 */
export const LOOKUP_AGGS = [
  'first', 'join', 'showunique', 'count', 'unique', 'empty', 'notempty', 'pctempty', 'pctnotempty',
  'sum', 'avg', 'median', 'min', 'max', 'earliest', 'latest', 'checked', 'unchecked', 'pctchecked', 'pctunchecked',
] as const

/** lookup 聚合:沿关联取到的目标值列表(含空值,一条关联一个)→ 单值。
 *  - first(缺省)= 首个非空值;join / showunique = 拼接 / 去重后拼接
 *  - count = notempty = 非空个数;empty = 空值个数;unique = 去重后的个数(多选按每个标签算,去重按显示文字)
 *  - sum avg median min max 只看数字;earliest / latest 只看日期,区间的开始和结束都参与比较
 *  - checked 只认 true,没勾过的格子在盘上是空值,算 unchecked
 *  - pct* 是 0–100 的数字,分母是全部关联行;一行都没关联 → 空
 *  不认识的方式(新版本写的 / 拼错)→ '#错误',不拿首个值冒充。新增的方式遇到目标列算不出来的值也给 '#错误'。 */
export function computeLookup(values: CellValue[], agg: string | undefined): CellValue {
  const present = values.filter((v) => !isEmptyV(v))
  const nums = (): number[] => present.map((v) => (typeof v === 'number' ? v : Number(toStr(v)))).filter((x) => Number.isFinite(x))
  switch (agg ?? 'first') {
    case 'first':
      return present.length ? present[0] : null
    case 'count':
      return present.length
    case 'sum':
      return nums().reduce((a, b) => a + b, 0)
    case 'avg': {
      const list = nums()
      return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null
    }
    case 'join':
      return present.map(toStr).join('、')
  }
  if (present.some(isErrorValue)) return '#错误'
  const pct = (part: number): CellValue => (values.length ? (part / values.length) * 100 : null)
  const distinct = (): string[] => [...new Set(present.flatMap((v) => (Array.isArray(v) ? v : [toStr(v)])))]
  const checked = (): number => values.filter((v) => v === true).length
  switch (agg) {
    case 'showunique':
      return distinct().join('、')
    case 'unique':
      return distinct().length
    case 'notempty':
      return present.length
    case 'empty':
      return values.length - present.length
    case 'pctnotempty':
      return pct(present.length)
    case 'pctempty':
      return pct(values.length - present.length)
    case 'checked':
      return checked()
    case 'unchecked':
      return values.length - checked()
    case 'pctchecked':
      return pct(checked())
    case 'pctunchecked':
      return pct(values.length - checked())
    case 'min':
    case 'max':
    case 'median': {
      const list = nums().sort((a, b) => a - b)
      if (!list.length) return null
      if (agg !== 'median') return list[agg === 'min' ? 0 : list.length - 1]
      const mid = list.length >> 1
      return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2
    }
    case 'earliest':
    case 'latest': {
      let best: { ms: number; side: string } | null = null
      for (const side of present.flatMap((v) => toStr(v).split('/'))) {
        let ms: number
        try { ms = wallOf(side)?.ms ?? NaN } catch { continue } // 不是日期的值不参与
        if (!Number.isNaN(ms) && (!best || (agg === 'earliest' ? ms < best.ms : ms > best.ms))) best = { ms, side }
      }
      return best?.side ?? null
    }
    default:
      return '#错误'
  }
}
