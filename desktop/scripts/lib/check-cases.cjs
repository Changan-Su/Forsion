/**
 * 界面检查的用例登记:一个检查文件里的各项是具名用例,能只跑其中一项。
 *
 * 为什么要有:老的大检查脚本(unified-page / unified-canvas / market-addons …)是一条顺序流水账,后一项接着前一项
 * 留下的界面往下做,新加的一项只能追加在末尾,验证它得先等前面所有步骤重放一遍。这里每个用例自己从干净状态起步
 * (`fresh`),互不依赖,于是 `--only <名>` 能直接跑到它。写法见 scripts/README.md,模板是 scripts/example-cases.check.cjs。
 *
 *   const { runCases } = require('./lib/check-cases.cjs')
 *   runCases({
 *     setup: async () => shared,                 // 整轮一次:起应用 / 附着;只在真有用例要跑时才调(--list 不起应用)
 *     fresh: async (shared) => ctx,              // 每个用例一次:回到干净状态,返回交给用例的 ctx
 *     cases: {
 *       'ribbon-spaces': async (ctx, t) => { t.check('Ribbon 上有 Space', n > 0, `n=${n}`) },
 *     },
 *     cleanup: async (ctx, shared) => {},        // 每个用例之后(可省)
 *     teardown: async (shared) => {},            // 整轮之后(可省),失败也会调
 *   })
 *
 * 命令行:不带参数全跑;`--only a,b`(或 `--only=a,b`,可重复)只跑这些;`--list` 只列名字不起应用(带 --only 时列选中的)。
 * 名字写错 / 一个都没选中 → 退出码 2 并列出可选的名字(否则打错字也是绿的)。`fresh` 必填。
 * 用例里抛错(抛什么都算)、`fresh` / `cleanup` 抛错都记这一项 FAIL,其余照跑;`t.check` 传 Promise(忘了 await)、
 * 用例结束后才记的结果也算 FAIL。每项与整轮都打 `[timing]`(整轮另给从 node 进程启动算起的时间)。
 */

/** 只认本 helper 的参数,其余原样留给检查文件自己读。`--only` 后面空着或紧跟另一个 `--` 参数 → 记成一个空名字,下面按写错处理。 */
function parseArgs(argv) {
  const only = []
  let list = false
  let onlyGiven = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--list') list = true
    else if (a === '--only' || a.startsWith('--only=')) {
      onlyGiven = true
      let v = a.slice('--only='.length)
      if (a === '--only') v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : ''
      const parts = v.split(',').map((n) => n.trim())
      only.push(...(parts.some(Boolean) ? parts.filter(Boolean) : ['']))
    }
  }
  return { only: onlyGiven ? only : null, list }
}

/** 按 --only 选出要跑的名字(保持登记顺序);unknown = 选了但没有这个用例(含空名字)。 */
function select(names, only) {
  if (!only) return { run: [...names], unknown: [] }
  const want = new Set(only)
  return { run: names.filter((n) => want.has(n)), unknown: only.filter((n) => !names.includes(n)) }
}

const secs = (ms) => `${(ms / 1000).toFixed(1)}s`
const call = (fn, ...args) => Promise.resolve().then(() => fn(...args))
const isThenable = (v) => !!v && typeof v.then === 'function'

async function runCases({ setup, fresh, cases, cleanup, teardown, argv = process.argv.slice(2) }) {
  if (typeof fresh !== 'function') throw new Error('runCases 要一个 fresh:每个用例都从它给的干净状态起步,不能接着上一个用例的界面往下做')
  const names = Object.keys(cases)
  const { only, list } = parseArgs(argv)
  const { run, unknown } = select(names, only)
  if (unknown.length || !run.length) {
    const bad = unknown.map((n) => n || '(空)').join(', ')
    console.error(`${unknown.length ? `没有这些用例:${bad}` : '一个用例都没选中'}\n可选:${names.join(', ')}`)
    process.exitCode = 2
    return 2
  }
  if (list) {
    for (const n of run) console.log(n)
    return 0
  }

  // 先按失败记:用例卡在一个永远不来的事件上、事件循环空了进程自己退出时,退出码不能是 0。
  const prior = process.exitCode
  process.exitCode = 1
  const results = []
  let shared
  let current = null
  const t0 = Date.now()
  try {
    shared = setup ? await setup() : undefined
    console.log(`[timing] setup ${secs(Date.now() - t0)}`)
    for (const name of run) {
      const c0 = Date.now()
      const r = { name, ok: true }
      current = r
      const t = {
        check(label, ok, detail) {
          let pass = !!ok
          if (isThenable(ok)) { pass = false; detail = `传进来的是 Promise,忘了 await?${detail ? ' ' + detail : ''}` }
          if (current !== r) { pass = false; process.exitCode = 1; detail = `用例 ${name} 已经结束后才记的结果${detail ? ' ' + detail : ''}` }
          if (!pass) r.ok = false
          console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? '  | ' + detail : ''}`)
        },
        note(label, detail) { console.log(`  NOTE  ${label}${detail ? '  | ' + detail : ''}`) },
      }
      console.log(`▶ ${name}`)
      let ctx
      let failure = null
      try {
        ctx = await fresh(shared, name)
        await cases[name](ctx, t)
      } catch (e) {
        failure = e instanceof Error ? e.stack : `抛出了 ${JSON.stringify(e)}`
      }
      if (cleanup && ctx !== undefined) {
        await call(cleanup, ctx, shared).catch((e) => { failure = failure || `cleanup 出错:${e?.stack || e}` })
      }
      current = null
      if (failure) r.ok = false
      results.push(r)
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name} [timing] ${secs(Date.now() - c0)}${failure ? `  | ${failure}` : ''}`)
    }
  } catch (e) {
    console.error(`setup 失败:${e?.stack || e}`)
    results.push({ name: '(setup)', ok: false })
  } finally {
    if (teardown) await call(teardown, shared).catch((e) => console.log(`NOTE  teardown 出错  | ${e?.stack || e}`))
  }
  // 结束之后才记进来的失败(回调里迟到的 t.check)改写 r.ok,这里再看一遍。
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过  [timing] 本轮 ${secs(Date.now() - t0)},进程启动到出结果 ${secs(process.uptime() * 1000)}`)
  const code = failed.length ? 1 : 0
  process.exitCode = code || prior || 0
  return code
}

module.exports = { runCases, parseArgs, select }
