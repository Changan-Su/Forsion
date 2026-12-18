// check-cases.cjs 的参数解析与选择;打错字必须红,--list 不起应用,一项抛错不拖垮其余。
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseArgs, select, runCases } = require('./check-cases.cjs')

const quiet = async (fn) => {
  const { log, error } = console
  console.log = console.error = () => {}
  const code = process.exitCode
  try { return await fn() } finally { console.log = log; console.error = error; process.exitCode = code }
}

test('--only 的几种写法', () => {
  assert.deepEqual(parseArgs([]), { only: null, list: false })
  assert.deepEqual(parseArgs(['--only', 'a,b']).only, ['a', 'b'])
  assert.deepEqual(parseArgs(['--only=a', '--only', 'c', '--attach=9333']).only, ['a', 'c'])
  assert.deepEqual(parseArgs(['--only=']).only, [''])
  assert.deepEqual(parseArgs(['--only', 'a', '--only']).only, ['a', ''])
  assert.deepEqual(parseArgs(['--only', '--list']), { only: [''], list: true })
  assert.equal(parseArgs(['--list']).list, true)
})

test('按登记顺序选,选了不存在的名字要报出来', () => {
  assert.deepEqual(select(['x', 'y', 'z'], null), { run: ['x', 'y', 'z'], unknown: [] })
  assert.deepEqual(select(['x', 'y', 'z'], ['z', 'x']), { run: ['x', 'z'], unknown: [] })
  assert.deepEqual(select(['x'], ['x', 'nope']).unknown, ['nope'])
})

test('名字写错或一个都没选中 → 非零,且不起应用', async () => {
  let setups = 0
  const spec = { setup: async () => { setups++ }, fresh: async () => ({}), cases: { a: async () => {} } }
  assert.equal(await quiet(() => runCases({ ...spec, argv: ['--only', 'nope'] })), 2)
  assert.equal(await quiet(() => runCases({ ...spec, argv: ['--only='] })), 2)
  assert.equal(await quiet(() => runCases({ ...spec, argv: ['--list', '--only', 'nope'] })), 2)
  assert.equal(await quiet(() => runCases({ ...spec, argv: ['--list'] })), 0)
  assert.equal(setups, 0)
  await assert.rejects(() => runCases({ cases: { a: async () => {} }, argv: [] }), /fresh/)
})

test('抛什么都算失败;忘了 await 的 Promise、用例结束后才记的结果也算失败', async () => {
  const fresh = async () => ({})
  assert.equal(await quiet(() => runCases({ fresh, cases: { a: async () => { throw 0 } }, argv: [] })), 1)
  assert.equal(await quiet(() => runCases({ fresh, cases: { a: () => Promise.reject() } , argv: [] })), 1)
  assert.equal(await quiet(() => runCases({ fresh, cases: { a: async (_c, t) => { t.check('x', Promise.resolve(false)) } }, argv: [] })), 1)
  let late
  assert.equal(await quiet(() => runCases({ fresh, cases: { a: async (_c, t) => { late = t } }, argv: [] })), 0)
  await quiet(async () => { process.exitCode = 0; late.check('late', true); assert.equal(process.exitCode, 1) })
})

test('cleanup 同步抛错记这一项 FAIL,不拖垮后面的用例;teardown 同步抛错照样出汇总', async () => {
  const ran = []
  const code = await quiet(() => runCases({
    fresh: async () => ({}),
    cleanup: () => { throw new Error('sync') },
    cases: { a: async () => { ran.push('a') }, b: async () => { ran.push('b') } },
    teardown: () => { throw new Error('sync') },
    argv: [],
  }))
  assert.equal(code, 1)
  assert.deepEqual(ran, ['a', 'b'])
})

test('每项各自 fresh;一项抛错记 FAIL,其余照跑,teardown 照调', async () => {
  const seen = []
  let torn = false
  const code = await quiet(() => runCases({
    setup: async () => ({ n: 0 }),
    fresh: async (s, name) => { s.n++; seen.push(`fresh:${name}`); return { s } },
    cases: {
      boom: async () => { throw new Error('x') },
      ok: async (_ctx, t) => { t.check('fine', true) },
      bad: async (_ctx, t) => { t.check('nope', false) },
    },
    teardown: async () => { torn = true },
    argv: [],
  }))
  assert.equal(code, 1)
  assert.deepEqual(seen, ['fresh:boom', 'fresh:ok', 'fresh:bad'])
  assert.equal(torn, true)
  assert.equal(await quiet(() => runCases({ fresh: async () => ({}), cases: { boom: async () => { throw new Error('x') }, ok: async () => {} }, argv: ['--only', 'ok'] })), 0)
})
