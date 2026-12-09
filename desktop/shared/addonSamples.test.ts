import { describe, expect, it } from 'vitest'
import {
  ADDON_SAMPLE_LIMITS, compareAddonSample, parseAddonSampleRun, parseAddonSamples, runAddonSampleCases, sampleValueText, sanitizeAddonSamplesPath,
  type AddonSampleStepAnswer,
} from './addonSamples'
import { parseSandboxCommandValue, toSandboxCommandValue, SANDBOX_COMMAND_VALUE_MAX } from '../../tangu-agent/src/contracts/pluginSandbox'

const one = (over: Record<string, unknown> = {}) => ({ name: 'case', steps: [{ command: 'a' }], expect: { equals: 1 }, ...over })
const err = (x: unknown) => { const r = parseAddonSamples(JSON.stringify(x)); return r.ok ? null : r.error }

describe('样例格式', () => {
  it('manifest samples:只认包里的相对 .json 路径', () => {
    expect(sanitizeAddonSamplesPath('samples.json')).toBe('samples.json')
    expect(sanitizeAddonSamplesPath('test/samples-v2.json')).toBe('test/samples-v2.json')
    for (const bad of ['../x.json', 'a/../x.json', './x.json', '/abs.json', 'a\\b.json', 'x.txt', 'x.json/', '', 'a//b.json', `${'a'.repeat(120)}.json`, 1, null]) {
      expect(sanitizeAddonSamplesPath(bad)).toBeUndefined()
    }
  })

  it('读得出来:用例名、步骤(参数可省、命令去空白)、二选一的期望', () => {
    const r = parseAddonSamples(JSON.stringify({ cases: [
      { name: ' a ', steps: [{ command: ' x ' }, { command: 'y', args: { n: 1 } }], expect: { contains: { days: 1 } } },
      { name: 'b', steps: [{ command: 'z' }], expect: { equals: null } },
    ] }))
    expect(r).toEqual({ ok: true, samples: { cases: [
      { name: 'a', steps: [{ command: 'x' }, { command: 'y', args: { n: 1 } }], expect: { contains: { days: 1 } } },
      { name: 'b', steps: [{ command: 'z' }], expect: { equals: null } },
    ] } })
  })

  it('读不了(每一支):不是 JSON / 没有 cases / 空 / 超条数 / 用例不是对象 / 没名字 / 名字太长 / 没步骤 / 超步数 / 步骤没命令 / 命令太长 / args 不是对象 / args 太大 / 期望两个都写或都没写 / 期望太大 / 文件太大', () => {
    expect(parseAddonSamples('{ nope')).toMatchObject({ ok: false, error: expect.stringMatching(/not valid JSON/) })
    expect(err([])).toMatch(/"cases" array/)
    expect(err({ cases: [] })).toMatch(/empty/)
    expect(err({ cases: Array.from({ length: ADDON_SAMPLE_LIMITS.cases + 1 }, () => one()) })).toMatch(/more than 10 cases/)
    expect(err({ cases: ['x'] })).toMatch(/case 1 is not an object/)
    expect(err({ cases: [one({ name: '  ' })] })).toMatch(/needs a "name"/)
    expect(err({ cases: [one({ name: 'n'.repeat(81) })] })).toMatch(/longer than 80/)
    expect(err({ cases: [one({ steps: [] })] })).toMatch(/non-empty "steps"/)
    expect(err({ cases: [one({ steps: Array.from({ length: 9 }, () => ({ command: 'a' })) })] })).toMatch(/more than 8 steps/)
    expect(err({ cases: [one(), one({ steps: [{ args: {} }] })] })).toMatch(/case 2, step 1 needs a "command"/)
    expect(err({ cases: [one({ steps: [{ command: 'c'.repeat(161) }] })] })).toMatch(/too long/)
    expect(err({ cases: [one({ steps: [{ command: 'a', args: [1] }] })] })).toMatch(/"args" must be an object/)
    expect(err({ cases: [one({ steps: [{ command: 'a', args: { s: 'x'.repeat(4096) } }] })] })).toMatch(/"args" is larger than 4 KB/)
    expect(err({ cases: [one({ expect: { equals: 1, contains: {} } })] })).toMatch(/exactly one/)
    expect(err({ cases: [one({ expect: {} })] })).toMatch(/exactly one/)
    expect(err({ cases: [one({ expect: 1 })] })).toMatch(/"expect" object/)
    expect(err({ cases: [one({ expect: { equals: 'x'.repeat(4096) } })] })).toMatch(/expected value is larger/)
    expect(parseAddonSamples(' '.repeat(ADDON_SAMPLE_LIMITS.fileBytes + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/larger than 64 KB/) })
  })
})

describe('比对', () => {
  const v = (value: unknown) => ({ kind: 'value' as const, value })
  it('equals:完全相等(多一个键、少一个键、类型不同都不过,说清哪一处)', () => {
    expect(compareAddonSample({ equals: { a: 1, b: [1, 2] } }, v({ a: 1, b: [1, 2] }))).toEqual({ pass: true })
    expect(compareAddonSample({ equals: { a: 1 } }, v({ a: 1, extra: 2 }))).toEqual({ pass: false, path: '$.extra', expected: '(no such key)', got: '2' })
    expect(compareAddonSample({ equals: { a: 1, b: 2 } }, v({ a: 1 }))).toEqual({ pass: false, path: '$.b', expected: '2', got: '(missing)' })
    expect(compareAddonSample({ equals: 1 }, v('1'))).toEqual({ pass: false, path: '$', expected: '1', got: '"1"' })
    expect(compareAddonSample({ equals: null }, v({}))).toMatchObject({ pass: false, path: '$' })
    expect(compareAddonSample({ equals: {} }, v([]))).toMatchObject({ pass: false, path: '$' })
  })
  it('contains:对象只比写了的键(逐层),数组一样长逐项,别的值完全相等', () => {
    expect(compareAddonSample({ contains: { days: 1 } }, v({ days: 1, at: 'x' }))).toEqual({ pass: true })
    expect(compareAddonSample({ contains: { card: { due: 1 } } }, v({ card: { due: 1, id: 'c' }, n: 2 }))).toEqual({ pass: true })
    expect(compareAddonSample({ contains: { list: [{ a: 1 }] } }, v({ list: [{ a: 1, b: 2 }] }))).toEqual({ pass: true })
    expect(compareAddonSample({ contains: { list: [{ a: 1 }] } }, v({ list: [{ a: 1 }, { a: 2 }] }))).toEqual({ pass: false, path: '$.list', expected: '1 items', got: '2 items' })
    expect(compareAddonSample({ contains: { days: 1 } }, v({ days: 86400000 }))).toEqual({ pass: false, path: '$.days', expected: '1', got: '86400000' })
    expect(compareAddonSample({ contains: { list: [1, 2] } }, v({ list: [1, 3] }))).toEqual({ pass: false, path: '$.list[1]', expected: '2', got: '3' })
    expect(compareAddonSample({ contains: 5 }, v(5))).toEqual({ pass: true })
    expect(compareAddonSample({ contains: { a: 1 } }, v(null))).toMatchObject({ pass: false, path: '$', got: 'null' })
  })
  it('没报返回值 / 什么都没返回 / 太大 / 不是纯数据:都不过,写明得到的是什么', () => {
    expect(compareAddonSample({ equals: 1 }, null)).toMatchObject({ pass: false, got: '(the sandbox did not report a return value)' })
    expect(compareAddonSample({ equals: 1 }, { kind: 'undefined' })).toMatchObject({ pass: false, got: '(the command returned nothing)' })
    expect(compareAddonSample({ equals: 1 }, { kind: 'too-large', bytes: 99999 })).toMatchObject({ pass: false, got: '(the return value is too large: 99999 bytes)' })
    expect(compareAddonSample({ equals: 1 }, { kind: 'not-serializable', reason: 'a Map is not plain data' })).toMatchObject({ pass: false, got: expect.stringMatching(/Map/) })
  })
  it('值写成短文字:截到上限带省略号', () => {
    expect(sampleValueText({ a: 1 })).toBe('{"a":1}')
    expect(sampleValueText(undefined)).toBe('undefined')
    const t = sampleValueText('x'.repeat(500))
    expect(t.length).toBe(160)
    expect(t.endsWith('…')).toBe(true)
  })
})

describe('命令的返回值(沙箱带回去的那一份)', () => {
  it('纯数据原样带回;undefined 单列;超上限只报大小;类、Map、函数、循环、NaN、过深都说不是纯数据', () => {
    expect(toSandboxCommandValue({ a: [1, 'x', null, true], b: { c: 1 } })).toEqual({ kind: 'value', value: { a: [1, 'x', null, true], b: { c: 1 } } })
    expect(toSandboxCommandValue(undefined)).toEqual({ kind: 'undefined' })
    expect(toSandboxCommandValue({ a: undefined, b: 1 })).toEqual({ kind: 'value', value: { b: 1 } })
    expect(toSandboxCommandValue('x'.repeat(SANDBOX_COMMAND_VALUE_MAX))).toEqual({ kind: 'too-large', bytes: SANDBOX_COMMAND_VALUE_MAX + 2 })
    expect(toSandboxCommandValue('汉'.repeat(6000))).toMatchObject({ kind: 'too-large' }) // 按 UTF-8 字节数
    expect(toSandboxCommandValue(new Map())).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/Map/) })
    expect(toSandboxCommandValue(new Date(0))).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/Date/) })
    expect(toSandboxCommandValue({ f: () => 1 })).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/function/) })
    expect(toSandboxCommandValue([1, undefined])).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/undefined/) })
    expect(toSandboxCommandValue(NaN)).toMatchObject({ kind: 'not-serializable' })
    // 取值时抛错的 getter:只算不是纯数据,不往外抛(命令本身照旧算跑成了)
    expect(toSandboxCommandValue({ get x() { throw new Error('boom') } })).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/boom/) })
    const loop: Record<string, unknown> = {}; loop.self = loop
    expect(toSandboxCommandValue(loop)).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/cycle/) })
    let deep: unknown = 1; for (let i = 0; i < 40; i++) deep = [deep]
    expect(toSandboxCommandValue(deep)).toMatchObject({ kind: 'not-serializable', reason: expect.stringMatching(/deeper/) })
    const shared = { a: 1 }
    expect(toSandboxCommandValue([shared, shared])).toEqual({ kind: 'value', value: [{ a: 1 }, { a: 1 }] }) // 同一个对象出现两次不是循环
    expect(toSandboxCommandValue(Object.create(null))).toEqual({ kind: 'value', value: {} })
  })
  it('桌面回来的(不可信)再规整一遍:不像就当没报;值再过一遍检查', () => {
    expect(parseSandboxCommandValue({ kind: 'value', value: { a: 1 } })).toEqual({ kind: 'value', value: { a: 1 } })
    expect(parseSandboxCommandValue({ kind: 'value', value: 'x'.repeat(SANDBOX_COMMAND_VALUE_MAX) })).toMatchObject({ kind: 'too-large' })
    expect(parseSandboxCommandValue({ kind: 'value' })).toBeNull()
    expect(parseSandboxCommandValue({ kind: 'undefined' })).toEqual({ kind: 'undefined' })
    expect(parseSandboxCommandValue({ kind: 'too-large', bytes: 'x' })).toMatchObject({ kind: 'too-large' })
    expect(parseSandboxCommandValue({ kind: 'weird' })).toBeNull()
    expect(parseSandboxCommandValue(undefined)).toBeNull()
    expect(parseSandboxCommandValue([1])).toBeNull()
  })
})

describe('逐条跑', () => {
  const samples = { cases: [
    { name: 'a', steps: [{ command: 'x' }, { command: 'y' }], expect: { equals: 2 } },
    { name: 'b', steps: [{ command: 'y' }], expect: { equals: 3 } },
    { name: 'c', steps: [{ command: 'boom' }, { command: 'y' }], expect: { equals: 2 } },
  ] }
  const call = (seen: string[], over: Record<string, AddonSampleStepAnswer> = {}) => async (st: { command: string }): Promise<AddonSampleStepAnswer> => {
    seen.push(st.command)
    if (over[st.command]) return over[st.command]
    return st.command === 'boom' ? { kind: 'answer', ok: false, error: 'kaboom', result: null } : { kind: 'answer', ok: true, result: { kind: 'value', value: st.command === 'y' ? 2 : 0 } }
  }
  it('全部跑完(Tangu 试的时候):每条一个结论,拿最后一步的返回值比;某一步抛错 = 出错,后面的步骤不跑', async () => {
    const seen: string[] = []
    expect(await runAddonSampleCases(samples, call(seen), { stopAtFirstFailure: false })).toEqual({ cases: [
      { name: 'a', outcome: 'passed' },
      { name: 'b', outcome: 'failed', step: 1, expected: '3', got: '2' },
      { name: 'c', outcome: 'error', step: 1, expected: '2', got: 'error: kaboom' },
    ] })
    expect(seen).toEqual(['x', 'y', 'y', 'boom'])
  })
  it('第一条没过就停(宿主自动跑);某一步没拿到回答 → 整轮停下带 infra(哪条哪步),不判没过', async () => {
    const seen: string[] = []
    expect((await runAddonSampleCases(samples, call(seen), { stopAtFirstFailure: true })).cases).toHaveLength(2)
    expect(seen).toEqual(['x', 'y', 'y'])
    const r = await runAddonSampleCases(samples, call([], { y: { kind: 'infra', error: 'did not finish', timeout: true } }), { stopAtFirstFailure: false })
    expect(r).toEqual({ cases: [], infra: { error: 'did not finish', timeout: true, case: 'a', step: 2 } })
  })
  it('嵌套的没过:写明路径', async () => {
    const r = await runAddonSampleCases({ cases: [{ name: 'n', steps: [{ command: 'x' }], expect: { contains: { card: { due: 1 } } } }] },
      async () => ({ kind: 'answer', ok: true, result: { kind: 'value', value: { card: { due: 1000 } } } }), { stopAtFirstFailure: true })
    expect(r.cases[0]).toEqual({ name: 'n', outcome: 'failed', step: 1, expected: '$.card.due = 1', got: '$.card.due = 1000' })
  })
})

describe('一轮的结果经 IPC 回来', () => {
  it('规整:三种结果原样;字段截短;不像就当跑不起来(error)', () => {
    expect(parseAddonSampleRun({ result: 'passed', cases: 2 })).toEqual({ result: 'passed', cases: 2 })
    expect(parseAddonSampleRun({ result: 'failed', case: 'c', index: 1, step: 2, expected: 'e', got: 'g' })).toEqual({ result: 'failed', case: 'c', index: 1, step: 2, expected: 'e', got: 'g' })
    expect(parseAddonSampleRun({ result: 'failed', case: 'c', expected: 'x'.repeat(999), got: 1 })).toMatchObject({ index: 0, got: '' })
    expect((parseAddonSampleRun({ result: 'failed', case: 'c', expected: 'x'.repeat(999) }) as { expected: string }).expected.length).toBe(200)
    expect(parseAddonSampleRun({ result: 'unrunnable', reason: 'timeout', detail: 'slow' })).toEqual({ result: 'unrunnable', reason: 'timeout', detail: 'slow' })
    expect(parseAddonSampleRun({ result: 'unrunnable', reason: 'nope' })).toEqual({ result: 'unrunnable', reason: 'error' })
    expect(parseAddonSampleRun(null)).toMatchObject({ result: 'unrunnable', reason: 'error' })
    expect(parseAddonSampleRun({ result: 'failed' })).toMatchObject({ result: 'unrunnable', reason: 'error' })
  })
})
