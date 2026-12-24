import { afterEach, describe, expect, it } from 'vitest'
import { FormulaError, LOOKUP_AGGS, computeLookup, evalFormula, evalRowFormulas, nowStr, renameColumnAndFormulas } from './formula'
import type { CellValue, DbColumn } from './schema'

const get = (cells: Record<string, CellValue>) => (name: string): CellValue => {
  if (!(name in cells)) throw new FormulaError(`未知列 {${name}}`)
  return cells[name]
}

it('keeps formulas bound to renamed columns across literals, functions and duplicate labels', () => {
  const cols: DbColumn[] = [
    { id: 'cost', name: '价格', type: 'number' }, { id: 'qty', name: '数量', type: 'number' },
    { id: 'calc', name: 'Total', type: 'formula', formula: '{价格} * 数量 + len("价格")' },
  ]
  const changed = renameColumnAndFormulas(cols, 'cost', '数量')
  expect(changed[2].formula).toBe('{数量} * {qty} + len("价格")')
  expect(evalRowFormulas(changed, { cost: 4, qty: 5 })).toEqual(evalRowFormulas(cols, { cost: 4, qty: 5 }))
  const moved = renameColumnAndFormulas(cols, 'qty', 'New key', 'New key')
  expect(moved[2].formula).toBe('{价格} * {New key} + len("价格")')
  expect(evalRowFormulas(moved, { cost: 4, 'New key': 5 }).calc).toBe(22)
})

it('can still address a column when both its label and ID are shadowed by labels', () => {
  const cols: DbColumn[] = [
    { id: 'a', name: 'Amount', type: 'number' }, { id: 'b', name: 'Amount', type: 'number' },
    { id: 'c', name: 'Third', type: 'number' }, { id: 'x', name: 'Result', type: 'formula', formula: '{b}' },
  ]
  const updated = renameColumnAndFormulas(cols, 'c', 'b')
  expect(updated[3].formula).toBe('{@id/b}')
  expect(evalRowFormulas(updated, { a: 1, b: 2, c: 3 }).x).toBe(2)
})

describe('evalFormula', () => {
  it('算术与优先级', () => {
    expect(evalFormula('1+2*3', get({}))).toBe(7)
    expect(evalFormula('(1+2)*3', get({}))).toBe(9)
    expect(evalFormula('10%3', get({}))).toBe(1)
    expect(evalFormula('-2*3', get({}))).toBe(-6)
  })
  it('列引用:{名} 与裸单词', () => {
    const g = get({ 价格: 10, 数量: 3 })
    expect(evalFormula('{价格}*{数量}', g)).toBe(30)
    expect(evalFormula('价格*数量', g)).toBe(30)
  })
  it('空单元格按 0 参与算术、按空串参与拼接(飞书口径)', () => {
    const g = get({ a: null, b: 5, s: null })
    expect(evalFormula('{a}+{b}', g)).toBe(5)
    expect(evalFormula('{a}*{b}', g)).toBe(0)
    expect(evalFormula('"x"+{s}', g)).toBe('x')
  })
  it('+ 的双语义:双数值系加法,含字符串则拼接', () => {
    expect(evalFormula('1+2', get({}))).toBe(3)
    expect(evalFormula('"a"+"b"', get({}))).toBe('ab')
    expect(evalFormula('{t}+1', get({ t: 'v' }))).toBe('v1')
  })
  it('比较与逻辑', () => {
    expect(evalFormula('2>1 && 1==1', get({}))).toBe(true)
    expect(evalFormula('2<1 || "a"=="b"', get({}))).toBe(false)
    expect(evalFormula('!false', get({}))).toBe(true)
    expect(evalFormula('"b">"a"', get({}))).toBe(true)
  })
  it('函数族', () => {
    expect(evalFormula('if(2>1,"高","低")', get({}))).toBe('高')
    expect(evalFormula('round(3.14159, 2)', get({}))).toBe(3.14)
    expect(evalFormula('min(3,1,2)', get({}))).toBe(1)
    expect(evalFormula('max(3,1,2)', get({}))).toBe(3)
    expect(evalFormula('len("abc")', get({}))).toBe(3)
    expect(evalFormula('len({tags})', get({ tags: ['a', 'b'] }))).toBe(2)
    expect(evalFormula('upper("ab")+lower("CD")', get({}))).toBe('ABcd')
    expect(evalFormula('contains("hello","ell")', get({}))).toBe(true)
    expect(evalFormula('replace("a-b-c","-","+")', get({}))).toBe('a+b+c')
    expect(evalFormula('concat("a",1,true)', get({}))).toBe('a1true')
    expect(evalFormula('empty({x})', get({ x: null }))).toBe(true)
    expect(evalFormula('number("12")+1', get({}))).toBe(13)
    expect(evalFormula('text(12)+"!"', get({}))).toBe('12!')
  })
  it('日期:today 注入 + days 差值(calendarDate 区间取 start)', () => {
    const opts = { today: '2026-09-01' }
    expect(evalFormula('today()', get({}), opts)).toBe('2026-09-01')
    expect(evalFormula('days({due}, today())', get({ due: '2026-09-04' }), opts)).toBe(3)
    expect(evalFormula('days({due}, today())', get({ due: '2026-08-30T10:00/2026-08-31' }), opts)).toBe(-2)
  })
  it('format(date, pattern):YYYY/MM/DD 替换、其余字符原样、calendarDate 区间取前 10 位;非日期抛错', () => {
    const g = get({ d: '2026-09-02', r: '2026-01-05T10:00/2026-01-06T11:00', bad: '昨天', n: null })
    expect(evalFormula('format({d}, "YYYY-MM")', g)).toBe('2026-09')
    expect(evalFormula('format({d}, "YYYY年MM月DD日")', g)).toBe('2026年09月02日')
    expect(evalFormula('format({d}, "DD/MM/YYYY")', g)).toBe('02/09/2026')
    expect(evalFormula('format({r}, "MM-DD")', g)).toBe('01-05')
    expect(evalFormula('format({d}, "no placeholders")', g)).toBe('no placeholders')
    expect(() => evalFormula('format({bad}, "YYYY")', g)).toThrow(FormulaError)
    expect(() => evalFormula('format({n}, "YYYY")', g)).toThrow(FormulaError)
    expect(() => evalFormula('format({d})', g)).toThrow(FormulaError) // 缺 pattern
  })
  it('value(x):数字化(飞书 VALUE);非数字串抛错、空按 0', () => {
    const g = get({ s: '12.5', bad: 'abc', n: null, b: true })
    expect(evalFormula('value({s})+1', g)).toBe(13.5)
    expect(evalFormula('VALUE("7")*2', g)).toBe(14) // 大小写无关
    expect(evalFormula('value({n})', g)).toBe(0)
    expect(evalFormula('value({b})', g)).toBe(1)
    expect(() => evalFormula('value({bad})', g)).toThrow('不是数字')
    expect(() => evalFormula('value()', g)).toThrow('需要 1 个参数')
  })
  it('text(x) 单参转字符串;text(date, pattern) 二参 = format(飞书 TEXT 二参不再被静默吞掉)', () => {
    const g = get({ d: '2026-09-02T10:00', bad: '昨天' })
    expect(evalFormula('text(12)', g)).toBe('12')
    expect(evalFormula('text({d}, "YYYY-MM")', g)).toBe('2026-09')
    expect(evalFormula('TEXT({d}, "YYYY年MM月DD日")', g)).toBe('2026年09月02日')
    expect(evalFormula('text({d}, "YYYY-MM")', g)).not.toBe('2026-09-02T10:00') // 负对照:旧行为是返回整串
    expect(() => evalFormula('text({bad}, "YYYY")', g)).toThrow('不是日期')
    expect(() => evalFormula('text({d}, "YYYY", 1)', g)).toThrow('最多接受 2 个参数')
  })
  it('参数个数上界:多给参数抛错而非静默吞掉;变参函数不受限', () => {
    expect(() => evalFormula('abs(1, 2)', get({}))).toThrow('只接受 1 个参数')
    expect(() => evalFormula('today(1)', get({}))).toThrow('只接受 0 个参数')
    expect(() => evalFormula('round(1.234, 2, 9)', get({}))).toThrow('最多接受 2 个参数')
    expect(() => evalFormula('if(true, 1)', get({}))).toThrow('需要 3 个参数')
    expect(evalFormula('min(3,1,2,0)', get({}))).toBe(0)
    expect(evalFormula('max(3,1,2,9)', get({}))).toBe(9)
    expect(evalFormula('concat("a","b","c")', get({}))).toBe('abc')
  })
  it('错误:语法/未知列/未知函数/除零/非数字算术', () => {
    expect(() => evalFormula('1+', get({}))).toThrow(FormulaError)
    expect(() => evalFormula('{没有}', get({}))).toThrow('未知列')
    expect(() => evalFormula('nope(1)', get({}))).toThrow('未知函数')
    expect(() => evalFormula('1/0', get({}))).toThrow('除以 0')
    expect(() => evalFormula('1%0', get({}))).toThrow('除以 0') // NaN 会让 == 悄悄判相等,必须拒
    expect(() => evalFormula('{t}*2', get({ t: 'abc' }))).toThrow('不是数字')
    expect(() => evalFormula('{名', get({}))).toThrow('未闭合')
  })
})

describe('日期函数', () => {
  const run = (src: string, cells: Record<string, CellValue> = {}): CellValue =>
    evalFormula(src, get(cells), { today: '2026-03-08', now: '2026-03-08T01:30' })

  it('now() 可注入;缺省是本机此刻,精确到分钟', () => {
    expect(run('now()')).toBe('2026-03-08T01:30')
    expect(evalFormula('now()', get({}))).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(nowStr(new Date(2026, 0, 5, 7, 9, 59))).toBe('2026-01-05T07:09')
  })
  it('dateAdd / dateSubtract:只有日期的仍只有日期,带时刻的保留时刻,区间取开始那头', () => {
    expect(run('dateAdd({d}, 1, "days")', { d: '2026-12-31' })).toBe('2027-01-01')
    expect(run('dateAdd({d}, 2, "weeks")', { d: '2026-01-20T09:15' })).toBe('2026-02-03T09:15')
    expect(run('dateSubtract({d}, 1, "years")', { d: '2026-05-06' })).toBe('2025-05-06')
    expect(run('dateAdd({d}, 1, "days")', { d: '2026-01-10T10:00/2026-01-12T11:00' })).toBe('2026-01-11T10:00')
    expect(run('dateAdd({d}, 90, "minutes")', { d: '2026-01-10' })).toBe('2026-01-10T01:30')
    expect(run('dateAdd({d}, 1.5, "hours")', { d: '2026-01-10T23:00' })).toBe('2026-01-11T00:30')
  })
  it('加月 / 季 / 年夹到月底,跨年进位', () => {
    expect(run('dateAdd("2026-01-31", 1, "months")')).toBe('2026-02-28')
    expect(run('dateAdd("2028-01-31", 1, "months")')).toBe('2028-02-29')
    expect(run('dateSubtract("2026-03-31T08:00", 1, "months")')).toBe('2026-02-28T08:00')
    expect(run('dateAdd("2026-11-30", 1, "quarters")')).toBe('2027-02-28')
    expect(run('dateAdd("2028-02-29", 1, "years")')).toBe('2029-02-28')
    expect(run('dateAdd("2026-06-15", 0.5, "years")')).toBe('2026-12-15')
    expect(run('dateSubtract("2026-06-15", 0.5, "quarters")')).toBe('2026-04-15') // 与加同样远:1.5 个月取 2
  })
  it('dateBetween = a − b,向零取整;整月按加回去不越过终点算', () => {
    expect(run('dateBetween("2026-09-09", "2026-09-07", "days")')).toBe(2)
    expect(run('dateBetween("2026-09-07", "2026-09-09", "days")')).toBe(-2)
    expect(run('dateBetween("2026-09-09T08:00", "2026-09-07T09:00", "days")')).toBe(1)
    expect(Object.is(run('dateBetween("2026-09-07T00:00", "2026-09-07T01:00", "days")'), 0)).toBe(true) // 不是 -0
    expect(run('dateBetween("2026-09-07T01:59", "2026-09-07", "hours")')).toBe(1)
    expect(run('dateBetween("2026-09-07T01:30", "2026-09-07", "minutes")')).toBe(90)
    expect(run('dateBetween("2026-09-21", "2026-09-07", "weeks")')).toBe(2)
    expect(run('dateBetween("2026-03-14", "2026-01-15", "months")')).toBe(1)
    expect(run('dateBetween("2026-02-28", "2026-01-31", "months")')).toBe(1)
    expect(run('dateBetween("2027-01-01", "2026-01-01", "quarters")')).toBe(4)
    expect(run('dateBetween("2026-09-06", "2020-09-07", "years")')).toBe(5)
  })
  it('取年月日时分;day 周一 1、周日 7', () => {
    const d = { d: '2026-12-24T19:05' }
    expect(['year', 'month', 'date', 'day', 'hour', 'minute'].map((fn) => run(`${fn}({d})`, d))).toEqual([2026, 12, 24, 4, 19, 5])
    expect(run('day("2026-12-27")')).toBe(7)
    expect(run('day("2026-12-28")')).toBe(1)
    expect(run('hour("2026-12-24")')).toBe(0)
  })
  it('函数名和单位大小写不敏感,单位单复数都认', () => {
    expect(run('DATEADD("2026-01-01", 1, "Day")')).toBe('2026-01-02')
    expect(run('dateadd("2026-01-01", 1, "MONTHS")')).toBe('2026-02-01')
  })
  it('空日期 → 空;非日期、不存在的日期、未知单位、结果超出四位年份都报错', () => {
    for (const src of ['dateAdd({d}, 1, "days")', 'dateBetween({d}, today(), "days")', 'dateBetween(today(), {d}, "days")', 'year({d})', 'minute({d})']) {
      expect(run(src, { d: null })).toBe(null)
      expect(run(src, { d: '' })).toBe(null)
    }
    for (const bad of ['昨天', '2026-02-30', '2026-13-01', '2026-01-01T25:00', '0050-01-01']) {
      expect(() => run('dateAdd({d}, 1, "days")', { d: bad })).toThrow('不是日期')
    }
    expect(() => run('dateAdd("2026-01-01", 1, "fortnights")')).toThrow('未知日期单位')
    expect(() => run('dateAdd({d}, 1, "constructor")', { d: null })).toThrow('未知日期单位')
    expect(() => run('dateAdd("2026-01-01", 9000, "years")')).toThrow('超出范围')
    expect(() => run('dateAdd("2026-01-01", 1)')).toThrow('需要 3 个参数')
  })
  it('ifs:取第一个成立的,只算命中的分支;都不成立取缺省值,没有缺省值 → 空', () => {
    expect(run('ifs(false, 1, true, 2, 3)')).toBe(2)
    expect(run('ifs(false, 1, false, 2, 3)')).toBe(3)
    expect(run('ifs(false, 1, false, 2)')).toBe(null)
    expect(run('ifs(true, "ok", 1/0, 2, 1/0)')).toBe('ok')
    expect(() => run('ifs(true)')).toThrow('需要 2 个参数')
  })

  describe('夏令时(纽约 2026-03-08 02:00 跳到 03:00,11-01 退回)', () => {
    const zone = process.env.TZ
    afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })
    it('按墙上时间算,与机器时区无关', () => {
      const results = ['America/New_York', 'Asia/Shanghai', 'UTC'].map((tz) => {
        process.env.TZ = tz
        expect(new Date(2026, 2, 8, 2, 30).getHours()).toBe(tz === 'America/New_York' ? 3 : 2) // 时区真的换过去了,下面的相等才算数
        return [
          run('dateAdd("2026-03-07T02:30", 1, "days")'), run('dateAdd("2026-03-08T01:30", 1, "hours")'),
          run('dateBetween("2026-03-09", "2026-03-08", "days")'), run('dateBetween("2026-03-09", "2026-03-08", "hours")'),
          run('dateBetween("2026-11-02", "2026-11-01", "hours")'), run('day("2026-11-01")'),
        ]
      })
      expect(results[0]).toEqual(['2026-03-08T02:30', '2026-03-08T02:30', 1, 24, 24, 7])
      expect(results[1]).toEqual(results[0])
      expect(results[2]).toEqual(results[0])
    })
  })
})

describe('evalRowFormulas', () => {
  const cols = (defs: Array<Partial<DbColumn> & { id: string }>): DbColumn[] =>
    defs.map((d) => ({ name: d.id, type: 'text', ...d }) as DbColumn)

  it('按列名解析引用;错误折算 #错误 不连坐', () => {
    const columns = cols([
      { id: 'c1', name: '单价', type: 'number' },
      { id: 'c2', name: '数量', type: 'number' },
      { id: 'f1', name: '小计', type: 'formula', formula: '{单价}*{数量}' },
      { id: 'f2', name: '坏的', type: 'formula', formula: '{不存在}+1' },
    ])
    const out = evalRowFormulas(columns, { c1: 4, c2: 5 })
    expect(out.f1).toBe(20)
    expect(out.f2).toBe('#错误')
  })
  it('公式引用公式(递归);循环引用 → #循环', () => {
    const chain = cols([
      { id: 'n', name: '基数', type: 'number' },
      { id: 'a', name: '倍', type: 'formula', formula: '{基数}*2' },
      { id: 'b', name: '再倍', type: 'formula', formula: '{倍}*2' },
    ])
    expect(evalRowFormulas(chain, { n: 3 })).toEqual({ a: 6, b: 12 })
    const cyc = cols([
      { id: 'a', name: 'A', type: 'formula', formula: '{B}+1' },
      { id: 'b', name: 'B', type: 'formula', formula: '{A}+1' },
    ])
    const out = evalRowFormulas(cyc, {})
    expect(out.a).toBe('#循环')
    expect(out.b).toBe('#循环')
  })
  it('引用列算不出来时,用到它的公式也报错,不把占位字符串当值', () => {
    const columns = cols([
      { id: 'k', name: '汇总', type: 'lookup' },
      { id: 'f', name: '加一', type: 'formula', formula: '{汇总}+1' },
      { id: 't', name: '文本' },
      { id: 'g', name: '引用文本', type: 'formula', formula: '{文本}+"!"' },
    ])
    expect(evalRowFormulas(columns, { k: '#错误', t: '#错误' })).toEqual({ f: '#错误', g: '#错误!' }) // 文本列里恰好写着这几个字不算错
    expect(evalRowFormulas(columns, { k: '#循环', t: 'a' }).f).toBe('#循环')
  })
  it('空表达式 → null;非公式列不出现在结果里', () => {
    const columns = cols([
      { id: 't', name: '文本' },
      { id: 'f', name: '空公式', type: 'formula', formula: '' },
    ])
    const out = evalRowFormulas(columns, { t: 'x' })
    expect(out).toEqual({ f: null })
  })
})

describe('computeLookup', () => {
  it('first/count/sum/avg/join;空值剔除', () => {
    const vs: CellValue[] = ['a', null, 'b', '']
    expect(computeLookup(vs, undefined)).toBe('a')
    expect(computeLookup(vs, 'count')).toBe(2)
    expect(computeLookup(vs, 'join')).toBe('a、b')
    expect(computeLookup([1, 2, null, 3], 'sum')).toBe(6)
    expect(computeLookup([1, 2, 3], 'avg')).toBe(2)
    expect(computeLookup([], 'avg')).toBe(null)
    expect(computeLookup([], undefined)).toBe(null)
  })
  it('显式 first 与缺省相同;不认识的方式显示错误,不拿首个冒充', () => {
    expect(computeLookup(['a', 'b'], 'first')).toBe('a')
    expect(computeLookup(['a', 'b'], 'someday')).toBe('#错误')
    expect(computeLookup([], 'someday')).toBe('#错误')
  })
  it('最小 / 最大 / 中位数只看数字,没有数字 → 空', () => {
    const vs: CellValue[] = [5, null, 1, '3', 'x', 10]
    expect(['min', 'max', 'median'].map((a) => computeLookup(vs, a))).toEqual([1, 10, 4])
    expect(computeLookup([3, 1, 2], 'median')).toBe(2)
    expect(computeLookup(['x', null], 'max')).toBe(null)
  })
  it('去重:多选按每个标签算,数字与文本同字算一个', () => {
    const vs: CellValue[] = [['a', 'b'], ['b', 'c'], null, 'a']
    expect(computeLookup(vs, 'unique')).toBe(3)
    expect(computeLookup(vs, 'showunique')).toBe('a、b、c')
    expect(computeLookup([1, '1', 2], 'unique')).toBe(2)
    expect(computeLookup([], 'showunique')).toBe('')
  })
  it('空值计数和百分比按全部关联行算;一行都没关联 → 百分比为空', () => {
    const vs: CellValue[] = ['a', null, '', []]
    expect(['empty', 'notempty', 'pctempty', 'pctnotempty'].map((a) => computeLookup(vs, a))).toEqual([3, 1, 75, 25])
    expect(['empty', 'notempty', 'pctempty', 'pctnotempty', 'pctchecked', 'pctunchecked'].map((a) => computeLookup([], a))).toEqual([0, 0, null, null, null, null])
  })
  it('勾选:没勾过的格子(盘上没有值)算未勾选', () => {
    const vs: CellValue[] = [true, false, null, true]
    expect(['checked', 'unchecked', 'pctchecked', 'pctunchecked'].map((a) => computeLookup(vs, a))).toEqual([2, 2, 50, 50])
  })
  it('最早 / 最晚:区间的开始和结束都参与;非日期不参与;原样返回那一头', () => {
    const vs: CellValue[] = ['2026-01-10/2026-01-31', '2026-01-15T09:00', null, '待定', '2026-01-15']
    expect(computeLookup(vs, 'earliest')).toBe('2026-01-10')
    expect(computeLookup(vs, 'latest')).toBe('2026-01-31')
    expect(computeLookup(['2026-01-15', '2026-01-15T09:00'], 'latest')).toBe('2026-01-15T09:00')
    expect(computeLookup(['待定', null], 'earliest')).toBe(null)
  })
  it('目标公式算不出来 → 新增的方式给错误,不拿剩下的值算一个', () => {
    for (const agg of LOOKUP_AGGS.filter((a) => !['first', 'count', 'sum', 'avg', 'join'].includes(a))) {
      expect(computeLookup([1, '#错误', 3], agg)).toBe('#错误')
    }
  })
})
