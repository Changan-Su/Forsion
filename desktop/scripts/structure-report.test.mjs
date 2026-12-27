import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { isInput, kindOf, linesOf, measure, netLines } from './lib/structure.mjs'
import { createBaseline, globRegExp, measureKernel, summary, validBaseline } from './structure-report.mjs'

const files = entries => new Map(Object.entries(entries))
const frontend = 'desktop/frontend/src/'
const engine = 'tangu-agent/src/'
const aliases = '{"compilerOptions":{"paths":{"@/*":["frontend/src/*"]}}}'

test('counts physical and code lines separately across comments, templates and regular expressions', () => {
  const source = [
    '/* header', ' */', 'const x = /[/*]/', 'const y = `a ${{ x }.x} b`',
    '// comment', '', 'export { x, y } // end',
  ].join('\r\n')
  assert.deepEqual(linesOf('note.ts', source), { lines: 7, code: 3 })
  assert.deepEqual(linesOf('note.css', '/*\n */\n.note { color: red }\n'), { lines: 3, code: 1 })
  assert.deepEqual(linesOf('note.kt', '// note\n\nval n = 1'), { lines: 3, code: 1 })
  assert.deepEqual(linesOf('empty.js', ''), { lines: 0, code: 0 })
  assert.deepEqual(linesOf('note.ts', 'const text = `a\n\nb`\n// note'), { lines: 4, code: 3 })
})

test('classifies scripts before tests and leaves declarations, archives and generated output out of totals', () => {
  for (const file of ['a.spec.ts', 'a.check.js', 'a.probe.cjs', 'a.bench.mjs', 'a.e2e.ts', 'testing/a.kt', 'test/a.swift', '__tests__/a.tsx']) {
    assert.equal(kindOf(file, ''), 'test', file)
  }
  assert.equal(kindOf('app/scripts/a.test.ts', ''), 'scripts')
  assert.equal(kindOf('app/build/a.js', ''), 'src')
  assert.equal(kindOf('app/a.js', 'a'.repeat(5000)), 'src')
  assert.equal(kindOf('app/a.js', 'a'.repeat(5001)), 'generated')
  const ignored = ['a.md', 'a.d.ts', 'a.min.js', 'a.min.css', 'archived/a.ts', 'a.generated.ts', 'generated/a.ts',
    'node_modules/a.ts', 'out/a.ts', 'dist/a.ts', 'app/vendor/a.js', '__snapshots__/a.js', 'coverage/a.ts']
  assert.deepEqual(netLines(new Map(), new Map(ignored.map(file => [file, 'x']))), netLines(new Map(), new Map()))
})

test('net lines handle category moves, additions, deletions and comment-only edits', () => {
  const before = files({ 'note.ts': 'a\nb\n', 'scripts/run.js': 'run()', 'work.ts': '// note\nok()' })
  const after = files({ 'tests/note.ts': 'a\nb\n', 'work.ts': 'ok()', 'scripts/run.test.ts': 'a\nb\nc', 'new.ts': 'other()' })
  assert.deepEqual(netLines(before, after), {
    src: { code: -1, lines: -2 }, test: { code: 2, lines: 2 }, scripts: { code: 2, lines: 2 },
  })
})

test('startup follows static runtime imports once, including CSS, eager globs, aliases and re-exports', () => {
  const result = measure(files({
    'desktop/tsconfig.json': aliases,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: [
      "import { work as run } from '@/work'", 'run()', "import './work/index.js'",
      "import './style.css'", "import.meta.glob('./themes/*.css', { eager: true })",
      "import { Note } from './type'", 'let note: Note', "import type { X } from './type'",
      "export { type X } from './type'", "import('./later')", "import './later?raw'",
      "import.meta.glob('./later.*')", "// import './later'",
    ].join('\n'),
    [frontend + 'work/index.ts']: "export { work } from '../action.js'",
    [frontend + 'action.ts']: 'export function work() {}',
    [frontend + 'type.ts']: 'export type Note = string',
    [frontend + 'later.ts']: 'run()',
    [frontend + 'style.css']: '@import "base.css";',
    [frontend + 'base.css']: '.a {}',
    [frontend + 'themes/one.css']: '.b {}',
    'desktop/electron/main.ts': "require('./side.cjs')",
    'desktop/electron/side.cjs': 'start()',
    [engine + 'standalone/main.ts']: "import '../run.js'",
    [engine + 'run.ts']: 'run()',
    'desktop/frontend/dictation.html': '<script type="module">import "./src/small.ts"; import("./src/later")</script>',
    [frontend + 'small.ts']: 'start()',
  }))
  assert.deepEqual(result.startup, {
    renderer: { files: 6, code: 17 }, main: { files: 2, code: 2 }, engine: { files: 2, code: 2 },
    capsule: { files: 1, code: 1 }, mobile: null,
  })
})

test('HTML attribute spacing does not change the entry or its stylesheet', () => {
  const result = measure(files({
    'desktop/frontend/index.html': '<link href = "/src/style.css"><script src = "/src/start.ts"></script>',
    [frontend + 'start.ts']: 'start()',
    [frontend + 'style.css']: '.note {}',
  }))
  assert.deepEqual(result.startup.renderer, { files: 2, code: 2 })
})

test('glob exclusions apply to all positive patterns in the same call only', () => {
  const result = measure(files({
    'desktop/electron/main.ts': [
      "import.meta.glob(['!./parts/b.ts', './parts/*.ts', './parts/b.*', '!./parts/c.ts'], { eager: true })",
      "import.meta.glob('./parts/c.ts', { eager: true })",
    ].join('\n'),
    'desktop/electron/parts/a.ts': 'a()',
    'desktop/electron/parts/b.ts': 'b()\nb()',
    'desktop/electron/parts/c.ts': 'c()',
  }))
  assert.deepEqual(result.startup.main, { files: 3, code: 4 })
})

test('Vite aliases extend and override TypeScript paths without executing the config', () => {
  const result = measure(files({
    'desktop/tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["wrong/*"],"@shared/*":["shared/*"]}}}',
    'desktop/frontend/vite.config.ts': `export default { resolve: { alias: [
      { find: '@notes', replacement: fileURLToPath(new URL('./src/notes', import.meta.url)) }
    ] } }`,
    'desktop/electron.vite.config.ts': `const src = resolve(__dirname, 'frontend/src')
      throw Error()
      export default { renderer: { resolve: { alias: { '@': src, '@work': resolve(src, 'work') } } } }`,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: "import '@/a'\nimport '@work/b'\nimport '@notes/c'\nimport '@shared/d'",
    [frontend + 'a.ts']: 'a()',
    [frontend + 'work/b.ts']: 'b()',
    [frontend + 'notes/c.ts']: 'c()',
    'desktop/shared/d.ts': 'd()',
  }))
  assert.deepEqual(result.startup.renderer, { files: 5, code: 8 })
})

test('mobile combines login and bootstrap dependencies and swaps out desktop hosts', () => {
  const result = measure(files({
    'mobile/index.html': '<script src="/src/boot.ts"></script>',
    'mobile/src/boot.ts': "import('./main')",
    'mobile/src/main.ts': "import './common'\nimport('./mobileEntry')",
    'mobile/src/mobileEntry.tsx': "import './common'\nimport '../../lcl/engine/Shell'\nimport '../../lcl/engine/workspaceStore'",
    'mobile/src/common.ts': 'run()',
    'lcl/engine/Shell.tsx': "import './unused'",
    'lcl/engine/unused.ts': 'run()',
    'lcl/engine/workspaceStore.ts': 'run()\nrun()',
    'mobile/src/engine/emptyHost.tsx': 'export {}',
    'lcl/engine/singleColumnStore.ts': 'export {}',
  }))
  assert.deepEqual(result.startup.mobile, { files: 6, code: 9 })
})

test('maximal components exclude lazy, type-only and test edges', () => {
  const result = measure(files({
    [frontend + 'a.ts']: "export * from './b'\nimport './c'\nimport('./later')\nimport './a.test'",
    [frontend + 'b.ts']: "import './a'\nimport { T } from './type'\nlet x: T",
    [frontend + 'c.ts']: "import './b'",
    [frontend + 'type.ts']: "import './a'",
    [frontend + 'later.ts']: "import './a'",
    [frontend + 'a.test.ts']: "import './a'",
    [engine + 'a.ts']: "import './b.js'",
    [engine + 'b.ts']: "import './a.js'",
  }))
  assert.deepEqual(result.cycles, { renderer: 3, engine: 2 })
})

test('components span directories and belong to the package with the most members', () => {
  const result = measure(files({
    [frontend + 'a.ts']: "import '../../shared/bridge'",
    'desktop/shared/bridge.ts': "import '../frontend/src/b'",
    [frontend + 'b.ts']: "import './a'",
    [engine + 'a.ts']: "import '../../lcl/bridge'",
    'lcl/bridge.ts': "import '../tangu-agent/src/b'",
    [engine + 'b.ts']: "import './a'",
    [frontend + 'c.ts']: "import '../../../lcl/one'",
    'lcl/one.ts': "import './two'",
    'lcl/two.ts': "import './three'",
    'lcl/three.ts': "import '../desktop/frontend/src/c'",
  }))
  assert.deepEqual(result.cycles, { renderer: 3, engine: 3 })
  const mainOnly = measure(files({
    'desktop/electron/main.ts': "import './bridge'",
    'desktop/electron/bridge.ts': "import './main'",
  }))
  assert.equal(mainOnly.cycles.renderer, 0)
})

test('declarations resolve as type targets without adding runtime dependencies or lines', () => {
  const input = files({
    'desktop/frontend/index.html': '<script src="/src/amadeus/a.ts"></script>',
    [frontend + 'amadeus/a.ts']: "import type { T } from '../model'\nimport type { U } from '../types.js'\nimport '../model'",
    [frontend + 'model.d.ts']: "import './later'\nexport type T = string",
    [frontend + 'types.d.ts']: 'export type U = number',
    [frontend + 'later.ts']: 'start()',
  })
  const result = measure(input)
  assert.deepEqual(result.amadeus, { runtime: 0, typeOnly: 2 })
  assert.deepEqual(result.startup.renderer, { files: 1, code: 3 })
  assert.equal(netLines(new Map(), input).src.code, 4)
})

test('amadeus counts distinct file pairs, with runtime uses taking precedence over types', () => {
  const result = measure(files({
    'desktop/tsconfig.json': aliases,
    [frontend + 'amadeus/a.ts']: "import type { T } from '../a'\nimport '@/a'\nimport '../a'\nimport './b'\nimport('../later')",
    [frontend + 'amadeus/b.ts']: "import '../a'\nimport { T } from '../types'\nlet x: T\nimport '../../../shared/a'",
    [frontend + 'amadeus/b.test.ts']: "import '../types'",
    [frontend + 'a.ts']: "import './amadeus/a'",
    [frontend + 'later.ts']: 'run()',
    [frontend + 'types.ts']: 'export type T = string',
    'desktop/shared/a.ts': 'export {}',
  }))
  assert.deepEqual(result.amadeus, { runtime: 3, typeOnly: 1 })
})

test('large product files include exactly 3000 physical lines and exclude test and generated files', () => {
  const text = '// note\n'.repeat(3000)
  const result = measure(files({
    'large.ts': text, 'small.ts': text.slice(0, -8), 'scripts/helper.ts': text, 'large.test.ts': text,
    'note.generated.ts': text, 'large.js': text + 'a'.repeat(5001), 'other.java': text + 'class Work {}',
  }))
  assert.deepEqual(result.largeFiles, { 'large.ts': 3000, 'other.java': 3001 })
})

test('kernel manifest patterns all match product files and do not overlap kernel and module ownership', () => {
  const repo = fileURLToPath(new URL('../../', import.meta.url))
  const files = new Map()
  for (const file of spawnSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).stdout.trim().split('\n')) {
    if (file && isInput(file)) files.set(file, readFileSync(join(repo, file), 'utf8'))
  }
  const result = measureKernel(files, { isInput, kindOf, linesOf })
  assert.ok(result, 'every manifest pattern must match and ownership must be disjoint')
  assert.deepEqual(Object.keys(result.parts), [
    'engine', 'main-process', 'lcl-workbench', 'renderer-state-services', 'plugin-host', 'desktop-shared', 'unit',
  ])
  assert.ok(result.unclassified > 0)
})

test('kernel references count distinct runtime and type-only file pairs', () => {
  const manifest = { groups: [
    { kind: 'kernel', id: 'core', label: 'Core', patterns: ['desktop/frontend/src/kernel.ts'], matchers: [globRegExp('desktop/frontend/src/kernel.ts')] },
    { kind: 'module', id: 'feature', label: 'Feature', patterns: ['desktop/frontend/src/feature.ts'], matchers: [globRegExp('desktop/frontend/src/feature.ts')] },
    { kind: 'module', id: 'types', label: 'Types', patterns: ['desktop/frontend/src/types.ts'], matchers: [globRegExp('desktop/frontend/src/types.ts')] },
  ] }
  const files = new Map([
    ['desktop/frontend/src/kernel.ts', "import { feature } from './feature'\nimport { T } from './types'\nlet value: T\nfeature()\n"],
    ['desktop/frontend/src/feature.ts', 'export const feature = () => {}\n'],
    ['desktop/frontend/src/types.ts', 'export type T = string\n'],
  ])
  const result = measureKernel(files, { isInput, kindOf, linesOf }, manifest)
  assert.deepEqual(result.references['core\0feature'], { kernel: 'core', module: 'feature', runtime: 1, typeOnly: 0 })
  assert.deepEqual(result.references['core\0types'], { kernel: 'core', module: 'types', runtime: 0, typeOnly: 1 })
})

test('missing kernel manifest leaves the report available and marks new tables unknown', () => {
  const now = measure(files({ 'desktop/electron/main.ts': 'run()' }))
  now.kernel = null
  const body = summary(now, null)
  assert.match(body, /Kernel sections/)
  assert.match(body, /Kernel sections[\s\S]*未知 \/ Unknown/)
  assert.match(body, /Unclassified files: 未知 \/ Unknown/)
  assert.equal(body.match(/^### /gm)?.length, 7)
})

test('summary reports signed changes, threshold crossings and unknown values without assuming zero', () => {
  const now = measure(files({ 'desktop/electron/main.ts': 'run()' }))
  now.largeFiles = { 'new|note.ts': 3000, 'work.js': 3100, 'note##[warning]work.ts': 3000 }
  const base = { ...now, startup: { main: { files: 2, code: 0 } }, largeFiles: { 'gone.js': 3000, 'work.js': 3000 } }
  const body = summary(now, base, netLines(files({ 'a.ts': 'a' }), new Map()))
  assert.match(body, /Main process \| 1 \| -1 \| 1 \| \+1/)
  assert.match(body, /new%7Cnote.ts.*New/)
  assert.doesNotMatch(body, /##\[/)
  assert.match(body, /note.*warning.*work\.ts.*3000/)
  assert.match(body, /gone.js.*Off list/)
  assert.match(body, /work.js.*\+100/)
  assert.match(body, /Product \| -1 \| -1/)
  assert.match(summary(now, null), /Baseline unavailable/)
  assert.match(summary(now, null), /Product .*Unknown/)
  assert.equal(validBaseline(now), false)
  const saved = JSON.parse(readFileSync(new URL('./structure-baseline.json', import.meta.url)))
  assert.equal(validBaseline(saved), true)
  assert.equal(validBaseline({ ...saved, cycles: {} }), false)
})

test('unresolved local and aliased imports identify affected metrics without inventing zeroes', () => {
  const now = measure(files({
    'desktop/tsconfig.json': aliases,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: "import '@/missing'",
    [frontend + 'amadeus/a.ts']: "import type { Note } from '../unknown'",
    'desktop/electron/main.ts': "import 'external'\nimport './data.json'",
  }))
  assert.equal(now.startup.renderer, null)
  assert.deepEqual(now.startup.main, { files: 1, code: 2 })
  const body = summary(now, null)
  assert.match(body, /Renderer \| 未知 \/ Unknown \|/)
  assert.match(body, /Total \| 未知 \/ Unknown \|/)
  assert.match(body, /start\.ts.*Main window/)
  assert.match(body, /amadeus\/a\.ts.*amadeus/)
})

test('bad syntax and invalid path maps preserve independent measurements and identify the failed file', () => {
  for (const [file, text] of [
    ['desktop/electron/main.ts', 'const ='], ['desktop/tsconfig.json', '{'],
    ['desktop/scripts/fixtures/setup.generated.js', 'const ='],
  ]) {
    const input = files({ 'note.ts': 'note()\n'.repeat(3000), 'desktop/electron/main.ts': 'run()', [file]: text })
    const now = measure(input)
    const body = summary(now, null, netLines(new Map(), input))
    assert.ok(body.includes(file))
    assert.match(body, /note\.ts.*3000/)
    assert.match(body, /Product \| \+3001 \| \+3001/)
    if (file.includes('/scripts/')) assert.deepEqual(now.startup.main, { files: 1, code: 1 })
    else {
      assert.match(body, /Main process \| 未知 \/ Unknown \|/)
      assert.match(body, /Renderer \| 未知 \/ Unknown \|/)
      assert.equal(validBaseline(now), false)
    }
  }
})

test('baseline creation publishes complete files only and never replaces an existing file', () => {
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const file = join(dir, 'baseline.json')
  const data = JSON.parse(readFileSync(new URL('./structure-baseline.json', import.meta.url)))
  try {
    assert.throws(() => createBaseline(file, { ...data, toJSON() {
      assert.equal(readdirSync(dir).includes('baseline.json'), false)
      throw Error('Interrupted')
    } }), /Interrupted/)
    assert.deepEqual(readdirSync(dir), [])
    createBaseline(file, data)
    assert.throws(() => createBaseline(file, { ...data, largeFiles: {} }), { code: 'EEXIST' })
    assert.deepEqual(JSON.parse(readFileSync(file)), data)
    assert.deepEqual(readdirSync(dir), ['baseline.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the command appends seven sections and compares divergent commits at their merge base', () => {
  const script = fileURLToPath(new URL('./structure-report.mjs', import.meta.url))
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const output = join(dir, 'summary.md')
  try {
    writeFileSync(output, 'Notes\n')
    // The base branch alone added 53 script lines. A direct comparison would report -53.
    const result = spawnSync(process.execPath, [script, '--base', 'f4dc504ac6c33963d502f77f4bb6561bbf59a009',
      '--head', '03bb71566a219e02c9c6b792f69b688b20e448fc'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: output },
    })
    assert.equal(result.status, 0, result.stderr)
    const body = readFileSync(output, 'utf8')
    assert.match(body, /^Notes\n## .*Structure report/)
    assert.equal(body.match(/^### /gm)?.length, 7)
    assert.match(body, /Main window \| 1681 /)
    assert.match(body, /Renderer \| 89 /)
    assert.match(body, /Product files .*\(17\)/)
    assert.match(body, /Total \| 450 /)
    assert.match(body, /Product \| \+114 \| \+168/)
    assert.match(body, /Tests \| \+142 \| \+151/)
    assert.match(body, /Scripts \| 0 \| 0/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the command exits successfully on an unreadable commit or an unwritable job summary', () => {
  const script = fileURLToPath(new URL('./structure-report.mjs', import.meta.url))
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const output = join(dir, 'summary.md')
  try {
    for (const target of [output, dir]) {
      const result = spawnSync(process.execPath, [script, '--head', 'missing..ref'], {
        encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: target },
      })
      assert.equal(result.status, 0)
      assert.match(result.stdout, /Measurement unavailable/)
      if (target === output) assert.match(readFileSync(output, 'utf8'), /Measurement unavailable/)
      else assert.match(result.stderr, /Summary unavailable/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workflow runs only on pull requests and compares the checked out head with the event base', () => {
  const workflow = parse(readFileSync(new URL('../../.github/workflows/structure-report.yml', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(workflow.on), ['pull_request'])
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  const job = workflow.jobs.report
  assert.equal(job['continue-on-error'], true)
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with['fetch-depth'], 0)
  assert.equal(checkout.with['persist-credentials'], false)
  assert.match(checkout.with.ref, /pull_request\.head\.sha/)
  const report = job.steps.find(step => step.run?.includes('structure-report.mjs'))
  assert.match(report.env.PR_BASE, /pull_request\.base\.sha/)
  assert.match(report.run, /--base "\$PR_BASE"/)
  assert.doesNotMatch(report.run, /--write-baseline/)
})
