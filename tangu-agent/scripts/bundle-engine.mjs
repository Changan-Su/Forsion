#!/usr/bin/env node
/**
 * Bundles the standalone engine into one file, dist/bundle/standalone.js, so the desktop loads one file instead of
 * about 700. Input is the tsc output: run `npm run build` first (which also deletes the previous bundle, so a bundle
 * never outlives the dist it was made from).
 *
 *   node scripts/bundle-engine.mjs [--root <engine package root>]
 *
 * Desktop packaging (desktop/build/beforeBuild.cjs) and pack-engine.mjs run it themselves. The launcher
 * (src/boot/launch.ts) prefers the bundle and falls back to dist/standalone/main.js. The separate files stay in the
 * package: the terminal entry, the desktop main process, the schema check and older launchers all read them.
 *
 *  · One file, no code splitting: splitting moves shared modules into chunks and changes their evaluation order.
 *  · Every module keeps its own import.meta.url (rewritten relative to the bundle), so lookups such as
 *    ../../package.json or ./legacyPortraits resolve exactly as they do unbundled.
 *  · Packages in EXTERNAL load from node_modules at run time: native code, wasm, or files found by path. A package that
 *    starts to look for its own files fails the build until it is listed here.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const EXTERNAL = ['better-sqlite3', 'koffi', '@electric-sql/pglite', '@llamaindex/liteparse', 'quickjs-emscripten', 'libheif-js', 'pg-native']
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rootArg = process.argv.indexOf('--root')
// The real path: esbuild reports modules by it, and they are matched against `dist` below.
const root = realpathSync.native(rootArg > 0 ? path.resolve(process.argv[rootArg + 1]) : here)
const dist = path.join(root, 'dist')
const entry = path.join(dist, 'standalone', 'main.js')
const outDir = path.join(dist, 'bundle')
const outFile = path.join(outDir, 'standalone.js')
// The launcher runs whatever is there, so a failed build leaves nothing behind.
process.on('exit', (code) => { if (code) rmSync(outDir, { recursive: true, force: true }) })
const fail = (message) => {
  console.error(`::error::${message}`)
  process.exit(1)
}

if (!existsSync(entry)) fail(`${entry} is missing; run \`npm run build\` first.`)
rmSync(outDir, { recursive: true, force: true })

// esbuild comes from this repository: --root may be an installed engine, which ships no dev dependencies.
const { build } = createRequire(path.join(here, 'package.json'))('esbuild')
const pathLookups = []
const keepModuleUrl = {
  name: 'keep-module-url',
  setup(b) {
    b.onLoad({ filter: /\.[mc]?js$/ }, (args) => {
      const code = readFileSync(args.path, 'utf8')
      if (!args.path.startsWith(dist + path.sep)) {
        if (/\bimport\.meta\b|\b__dirname\b|\b__filename\b|\brequire\.resolve\(\s*['"`]\./.test(code)) pathLookups.push(path.relative(root, args.path))
        return null
      }
      if (!code.includes('import.meta.url')) return null
      const rel = path.relative(outDir, args.path).split(path.sep).join('/')
      return { contents: code.replaceAll('import.meta.url', `new URL(${JSON.stringify(rel)}, import.meta.url).href`), loader: 'js' }
    })
  },
}
const result = await build({
  absWorkingDir: root,
  entryPoints: [entry],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'esnext',
  external: EXTERNAL,
  nodePaths: [path.join(here, 'node_modules')], // for a --root without its own node_modules, such as an unpacked update
  metafile: true,
  legalComments: 'inline',
  logLevel: 'warning',
  // Bundled CommonJS packages still call require() for Node built-ins.
  banner: { js: "import { createRequire as __bundleRequire } from 'node:module';\nconst require = __bundleRequire(import.meta.url);" },
  plugins: [keepModuleUrl],
}).catch((e) => fail(`Cannot bundle the engine: ${e?.message || e}`))
if (pathLookups.length) fail(`These bundled files look for files next to themselves; add their packages to EXTERNAL in scripts/bundle-engine.mjs:\n  ${pathLookups.join('\n  ')}`)

// The npm engine package ships no node_modules, so the bundled packages' licenses travel next to the bundle.
const packages = new Map()
for (const input of Object.keys(result.metafile.inputs)) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)
  if (match) packages.set(match[1], path.resolve(root, match[1]))
}
const notices = [...packages.values()].map((dir) => {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const texts = readdirSync(dir).filter((n) => /^(licen[cs]e|copying|notice)/i.test(n)).map((n) => readFileSync(path.join(dir, n), 'utf8').trim())
  if (!pkg.license && !texts.length) fail(`${pkg.name}@${pkg.version} declares no license.`)
  return { id: `${pkg.name}@${pkg.version}`, text: `${pkg.name}@${pkg.version} (${pkg.license || 'see below'})\n\n${texts.join('\n\n')}`.trim() }
})
notices.sort((a, b) => (a.id < b.id ? -1 : 1))
writeFileSync(path.join(outDir, 'LICENSES.txt'), `Third-party packages included in standalone.js\n\n${[...new Set(notices.map((n) => n.text))].join(`\n\n${'-'.repeat(78)}\n\n`)}\n`)

// A bundle that cannot even load must never be packaged. Installed roots may hold modules built for Electron, but
// loading touches no native module. The engine reads (and may migrate) its config before it answers --version, so the
// check gets an empty home. A root without node_modules only runs behind the launcher, which supplies the packages.
if (existsSync(path.join(root, 'node_modules'))) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'bundle-engine-'))
  const probe = spawnSync(process.execPath, [outFile, '--version'], {
    encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, USERPROFILE: home, TANGU_HOME: path.join(home, 'tangu') },
  })
  rmSync(home, { recursive: true, force: true })
  if (probe.status !== 0 || !probe.stdout.startsWith('tangu-server ')) fail(`The bundle does not load (exit ${probe.status}):\n${(probe.stderr || probe.stdout || String(probe.error)).slice(-2000)}`)
}
console.log(`${path.relative(process.cwd(), outFile)}: ${(result.metafile.outputs[Object.keys(result.metafile.outputs)[0]].bytes / 1e6).toFixed(1)} MB, ${packages.size} third-party packages`)
