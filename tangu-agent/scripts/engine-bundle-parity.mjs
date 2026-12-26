#!/usr/bin/env node
/**
 * Does the single-file engine (dist/bundle) behave like the separate files? Starts each on the same empty home with the
 * same engine plugins and compares every GET route without parameters. Run `npm run build` first; the bundle is rebuilt.
 *
 *   node scripts/engine-bundle-parity.mjs [--exe <Electron binary to use as node>] [--resources <packaged Resources directory>]
 *
 * --resources checks a packaged app instead: its engine and its bundled plugins, with --exe as its executable.
 * The fixture plugin registers a tool and a model: both must show up in the host's own lists, which only happens when
 * plugins and routes share one copy of the registries. A stdio MCP server exercises the bundled MCP client.
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const resources = arg('--resources')
const root = resources ? path.resolve(resources, 'tangu-server') : repo
const exe = arg('--exe') || process.execPath
if (!resources) execFileSync(process.execPath, [path.join(root, 'scripts', 'bundle-engine.mjs')], { stdio: 'inherit' })

const routes = [...readFileSync(path.join(repo, '..', 'desktop', 'electron', 'engineRoutes.generated.ts'), 'utf8')
  .matchAll(/method: 'GET', path: '([^':*]+)'/g)].map((m) => m[1])
if (routes.length < 50) { console.error(`only ${routes.length} routes found in engineRoutes.generated.ts`); process.exit(1) }

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'engine-parity-')))
const home = path.join(tmp, 'home')
const template = path.join(tmp, 'template') // both starts get a copy of this home
const shared = path.join(template, '.forsion')
const plugin = path.join(shared, 'tangu', 'plugins', 'parity')
mkdirSync(plugin, { recursive: true })
writeFileSync(path.join(plugin, 'package.json'), '{"type":"module"}')
writeFileSync(path.join(plugin, 'tangu-plugin.json'), JSON.stringify({ id: 'parity', name: 'Parity', version: '1.0.0', apiVersion: 1, entry: 'index.js' }))
writeFileSync(path.join(plugin, 'index.js'), `export default { activate(ctx) {
  ctx.registerPlugin({ id: 'parity', name: 'Parity', description: 'fixture', defaultEnabled: true });
  ctx.registerToolProvider({ id: 'parity-tools', isAvailable: () => true, tools: () => [{ name: 'parity_tool', definition: { type: 'function', function: { name: 'parity_tool', description: 'Fixture.', parameters: { type: 'object', properties: {} } } }, execute: async () => 'ok' }] });
  ctx.registerModelProvider({ id: 'source', listModels: async () => [{ id: 'model', name: 'Parity model' }], resolveModel: async (id) => id === 'model' ? { id, name: 'Parity model' } : null, stream: async () => ({ content: '', reasoning: '', toolCalls: [], usage: {} }) });
} };\n`)
cpSync(resources ? path.join(resources, 'bundled-plugins') : path.join(repo, '..', 'extensions'), path.join(shared, 'plugins'), { recursive: true })
const mcpServer = path.join(tmp, 'mcp-server.mjs')
writeFileSync(mcpServer, `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'parity', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'parity_mcp_tool', description: 'Fixture.', inputSchema: { type: 'object', properties: {} } }] } : {}
  if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
})\n`)
writeFileSync(path.join(shared, 'config.json'), JSON.stringify({ mcp: { mcpServers: { parity: { command: process.execPath, args: [mcpServer] } } } }))

/** Volatile values become placeholders: ids, times, ports, sizes that follow time. */
const normalise = (text) => text
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/\b\d{4}-\d\d-\d\d( \d\d:\d\d(:\d\d)?)?\b/g, '<date>')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>').replace(/\b1[789]\d{11}(\.\d+)?\b/g, '<ms>')
  .replace(/127\.0\.0\.1:\d+/g, '<host>').replace(/\b[0-9a-f]{32,}\b/g, '<hex>')
  .replace(/"(rev|bootId)":"[0-9a-f]{8}/g, '"$1":"<boot>')

async function snapshot(bundle) {
  rmSync(home, { recursive: true, force: true })
  cpSync(template, home, { recursive: true })
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, TANGU_HOME: path.join(home, '.forsion', 'tangu'),
    TANGU_LOCAL_TOKEN: 'parity', TANGU_WECHAT_ENABLED: 'false', TANGU_BROWSER_CDP: 'off',
    TANGU_BROWSER_EXTENSION: '0', TANGU_ENGINE_OVERLAY: 'off', TANGU_ENGINE_BUNDLE: bundle ? 'on' : 'off', ELECTRON_RUN_AS_NODE: '1',
    TANGU_CLOUD_URL: 'http://127.0.0.1:9', // refuses connections: no account, no network
  }
  const child = spawn(exe, [path.join(root, 'dist', 'boot', 'launch.js'), 'standalone', '--port', '0', '--host', '127.0.0.1', '--sandbox', 'none'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise((resolve) => child.on('close', resolve))
  let out = ''
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`no start within 90 s:\n${out.slice(-2000)}`)) }, 90_000)
    const read = (d) => { out += d; const m = /已启动 http:\/\/127\.0\.0\.1:(\d+)/.exec(out); if (m) { clearTimeout(timer); resolve(Number(m[1])) } }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`exited ${code}:\n${out.slice(-2000)}`)) })
  })
  if (out.includes('single-file build') !== bundle) throw new Error(`expected the ${bundle ? 'bundle' : 'separate files'}:\n${out.slice(0, 500)}`)
  const answers = {}
  for (const route of routes) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${route}`, { headers: { Authorization: 'Bearer parity' }, signal: AbortSignal.timeout(15_000) })
      const body = r.headers.get('content-type')?.includes('event-stream') ? (await r.body?.cancel(), '<stream>') : await r.text()
      answers[route] = `${r.status} ${normalise(body)}`
    } catch (e) { answers[route] = `failed: ${e?.name}` }
  }
  child.kill('SIGTERM')
  await Promise.race([closed, new Promise((r) => setTimeout(r, 6000))])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  return answers
}

let failed = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) failed++ }
try {
  const separate = await snapshot(false)
  const single = await snapshot(true)
  for (const route of routes) {
    if (separate[route] === single[route]) continue
    const at = [...separate[route]].findIndex((c, i) => c !== single[route][i])
    check(false, `${route}\n    separate: ${separate[route].slice(Math.max(0, at - 60), at + 160)}\n    single:   ${single[route].slice(Math.max(0, at - 60), at + 160)}`)
  }
  const ok = routes.filter((r) => single[r].startsWith('200')).length
  check(!failed, `${routes.length} GET routes answer the same (${ok} with 200)`)
  check(ok > routes.length / 2, 'most routes were really exercised')
  const broken = routes.filter((r) => /^(failed|5(?!02))/.test(single[r])) // 502 = a route that asks the cloud, unreachable here
  check(!broken.length, `no route fails in both${broken.length ? `: ${broken.map((r) => `${r} ${single[r].slice(0, 120)}`).join('; ')}` : ''}`)
  check(single['/agent/models'].includes('Parity model'), '/agent/models lists the plugin model')
  check(single['/agent/tools'].includes('parity_tool'), '/agent/tools lists the plugin tool')
  check(single['/agent/tools'].includes('parity_mcp_tool'), '/agent/tools lists the MCP tool')
  const plugins = [...single['/agent/plugins'].matchAll(/"id":"([^"]+)"/g)].map((m) => m[1])
  check(plugins.includes(resources ? 'computer-use' : 'luoshu'), `/agent/plugins lists the real plugins: ${[...new Set(plugins)].join(', ')}`)
} finally { if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
