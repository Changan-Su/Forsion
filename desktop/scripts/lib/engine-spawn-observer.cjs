// Windows has no `ps -E`. Preloaded into the harness's Electron main process (`-r <this file>`):
// whenever the desktop spawns the managed engine with the harness's TANGU_HOME, record its pid, port and
// local token to <FORSION_ENGINE_OBSERVATIONS>/engine-<pid>.json, and mark it exited when it goes away.
// Only engines whose env TANGU_HOME equals FORSION_ENGINE_OBSERVE_HOME are recorded (the harness's own one).
// Precedent: quit-resume-windows.cjs.
const fs = require('node:fs')
const path = require('node:path')
const childProcess = require('node:child_process')

const dir = process.env.FORSION_ENGINE_OBSERVATIONS
const want = process.env.FORSION_ENGINE_OBSERVE_HOME
const norm = (p) => path.resolve(p).toLowerCase()
const spawn = childProcess.spawn
process.argv = process.argv.filter((arg, index, args) => arg !== __filename && !((arg === '-r' || arg === '--require') && args[index + 1] === __filename))

let seq = 0
childProcess.spawn = function (file, args, options) {
  const child = spawn.apply(this, arguments)
  const env = options && options.env
  if (!dir || !want || !child.pid || !env || !env.TANGU_HOME || norm(env.TANGU_HOME) !== norm(want)) return child
  const portIndex = Array.isArray(args) ? args.indexOf('--port') : -1
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 0
  if (!port || !env.TANGU_LOCAL_TOKEN) return child
  const file_ = path.join(dir, `engine-${child.pid}.json`)
  const rec = { pid: child.pid, port, token: env.TANGU_LOCAL_TOKEN, seq: ++seq, at: Date.now(), exited: false }
  fs.writeFileSync(file_, JSON.stringify(rec))
  child.once('exit', () => { try { fs.writeFileSync(file_, JSON.stringify({ ...rec, exited: true })) } catch { /* harness dir gone */ } })
  return child
}
