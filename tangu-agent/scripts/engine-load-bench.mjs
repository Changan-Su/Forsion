#!/usr/bin/env node
/**
 * How long the engine takes to load its own code: separate files against the single-file build, the latter with an empty
 * and with a filled compile cache. Run `npm run build && npm run build:bundle` first.
 *
 *   node scripts/engine-load-bench.mjs [--runs 5] [--exe <Electron binary to use as node>] [--root <engine package root>] [--full]
 *
 * By default each run stops at --version, which loads every module and starts nothing. --full starts the engine until it
 * listens and also reports the `load` figure and the total of its own boot line.
 * Variants alternate and the medians are printed. Read the CPU column first: wall time follows whatever else the machine
 * is doing. Each run uses a throwaway home; plugins, MCP servers and channels are off.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }
const root = path.resolve(arg('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
const exe = arg('--exe') || process.execPath
const runs = Number(arg('--runs') || 5)
const full = process.argv.includes('--full')
const launch = path.join(root, 'dist', 'boot', 'launch.js')
if (!existsSync(path.join(root, 'dist', 'bundle', 'standalone.js'))) { console.error('dist/bundle/standalone.js is missing; run `npm run build && npm run build:bundle` first.'); process.exit(1) }

const tmp = mkdtempSync(path.join(os.tmpdir(), 'engine-load-bench-'))
const report = path.join(tmp, 'usage.json')
const preload = path.join(tmp, 'usage.cjs')
writeFileSync(preload, `process.on('exit', () => { const c = process.cpuUsage(); require('fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({ cpu: (c.user + c.system) / 1000, wall: performance.now() })) })\n`)

function run(home, bundle) {
  rmSync(report, { force: true })
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, TANGU_HOME: path.join(home, '.forsion', 'tangu'),
    TANGU_LOCAL_TOKEN: 'bench', TANGU_PLUGINS: 'off', TANGU_WECHAT_ENABLED: 'false', TANGU_ENGINE_OVERLAY: 'off',
    TANGU_ENGINE_BUNDLE: bundle ? 'on' : 'off', ...(arg('--exe') ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
  const args = full ? ['--port', '0', '--host', '127.0.0.1', '--sandbox', 'none'] : ['--version']
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-r', preload, launch, 'standalone', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000)
    let out = ''
    const read = (d) => {
      const had = out.includes('启动耗时')
      out += d
      if (full && !had && /启动耗时.*\n/.test(out)) child.kill('SIGTERM')
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('close', () => {
      clearTimeout(timer)
      if (!existsSync(report) || !(full ? /启动耗时/ : /tangu-server /).test(out)) return reject(new Error(`the engine did not start:\n${out.slice(-1500)}`))
      if (bundle && !/single-file build; compile cache on/.test(out)) return reject(new Error(`the bundle or its compile cache was not used:\n${out.slice(0, 500)}`))
      const usage = JSON.parse(readFileSync(report, 'utf8'))
      const boot = /启动耗时 (\d+)ms.*?\bload (\d+)/.exec(out)
      resolve(full ? { load: Number(boot[2]), ready: Number(boot[1]), cpu: usage.cpu } : usage)
    })
  })
}

const results = { 'separate files': [], 'one file, empty cache': [], 'one file, filled cache': [] }
try {
  const plain = path.join(tmp, 'plain')
  for (let i = 0; i < runs; i++) {
    const bundled = path.join(tmp, `bundled-${i}`)
    results['separate files'].push(await run(plain, false))
    results['one file, empty cache'].push(await run(bundled, true))
    results['one file, filled cache'].push(await run(bundled, true))
  }
} finally { rmSync(tmp, { recursive: true, force: true }) }
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1]
console.log(`${runs} runs each, ${exe}, load average ${os.loadavg().map((n) => n.toFixed(0)).join(' ')}; medians in ms`)
for (const [name, list] of Object.entries(results)) {
  console.log(`${name.padEnd(24)}${Object.keys(list[0]).map((k) => `${k} ${String(Math.round(median(list.map((r) => r[k])))).padStart(5)}`).join('   ')}`)
}
