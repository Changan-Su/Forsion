/** Preloaded into every node process of the Unit under test: event loop delay and CPU per second, and an optional CPU profile.
 *   PROBE_DIR      where to write <pid>-<name>.jsonl
 *                  and <pid>-<name>.blocks.jsonl, one line per synchronous fs call or GC pause that held the main thread for 100 ms or more
 *   PROBE_PROFILE  "<from>-<to>": profile the process between these seconds after it started */
const fs = require('node:fs'), path = require('node:path'), { monitorEventLoopDelay } = require('node:perf_hooks'), { isMainThread } = require('node:worker_threads')
const dir = process.env.PROBE_DIR
if (dir && isMainThread) {
  const script = path.basename(process.argv[1] || 'eval'), sub = script === 'main.mjs' ? (process.argv[2] === 'run' ? 'unit' : /engine/.test(process.argv[1]) ? 'engine' : `cli-${process.argv[2]}`) : script
  if (!sub.startsWith('cli-')) {
    const file = path.join(dir, `${process.pid}-${sub}.jsonl`), started = Date.now()
    const loop = monitorEventLoopDelay({ resolution: 10 })
    loop.enable()
    let cpu = process.cpuUsage(), last = started
    setInterval(() => {
      const now = Date.now(), used = process.cpuUsage(cpu), memory = process.memoryUsage()
      cpu = process.cpuUsage()
      fs.appendFileSync(file, JSON.stringify({ t: now, wall: now - last, cpu: Math.round((used.user + used.system) / 1000), sys: Math.round(used.system / 1000), loopMax: Math.round(loop.max / 1e6), loopP50: Math.round(loop.percentile(50) / 1e6), rss: Math.round(memory.rss / 1e6), heap: Math.round(memory.heapUsed / 1e6), ext: Math.round(memory.external / 1e6) }) + '\n')
      last = now; loop.reset()
    }, 1000).unref()
    const blocks = file.replace('.jsonl', '.blocks.jsonl'), append = fs.appendFileSync
    const note = (what, ms, detail) => append(blocks, JSON.stringify({ t: Date.now(), what, ms: Math.round(ms), detail }) + '\n')
    for (const name of Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function')) {
      const original = fs[name]
      fs[name] = Object.assign(function (...callArgs) {
        const from = performance.now()
        try { return original.apply(this, callArgs) } finally {
          const ms = performance.now() - from
          if (ms >= 100) note(name, ms, { path: String(callArgs[0]).slice(-120), stack: new Error().stack.split('\n').slice(2, 9).map((l) => l.trim()) })
        }
      }, original)
    }
    require('node:module').syncBuiltinESMExports()
    new (require('node:perf_hooks').PerformanceObserver)((list) => { for (const e of list.getEntries()) if (e.duration >= 100) note('gc', e.duration, { kind: e.detail?.kind }) }).observe({ entryTypes: ['gc'] })
    // libuv runs file work on a few threads: a stat that waits means they are all taken, even while the event loop is free
    let waiting = 0
    setInterval(() => { if (waiting) return; const from = waiting = performance.now(); fs.stat('/', () => { const ms = performance.now() - from; waiting = 0; if (ms >= 100) note('fs-threads', ms, {}) }) }, 250).unref()
    fs.promises.open('/dev/null').then((h) => { // flushing to a busy disk is the slowest thing a file thread can do
      const proto = Object.getPrototypeOf(h)
      for (const name of ['sync', 'datasync']) { const original = proto[name]; proto[name] = async function () { const from = performance.now(), stack = new Error().stack.split('\n').slice(2, 7).map((l) => l.trim()); try { return await original.call(this) } finally { note(`handle.${name}`, performance.now() - from, { stack }) } } }
      return h.close()
    })
    const range = (process.env.PROBE_PROFILE || '').match(/^(\d+)-(\d+)$/)
    if (range) {
      const { Session } = require('node:inspector'), session = new Session()
      session.connect()
      setTimeout(() => session.post('Profiler.enable', () => session.post('Profiler.start')), range[1] * 1000).unref()
      setTimeout(() => session.post('Profiler.stop', (error, r) => { if (!error) fs.writeFileSync(file.replace('.jsonl', '.cpuprofile'), JSON.stringify(r.profile)) }), range[2] * 1000).unref()
    }
  }
}
