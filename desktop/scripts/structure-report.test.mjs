import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { kindOf, linesOf, measure, netLines } from './lib/structure.mjs'
import { summary, validBaseline } from './structure-report.mjs'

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

test('maximal components stay within each layer and exclude lazy, type-only and test edges', () => {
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

test('summary reports signed changes, threshold crossings and unknown values without assuming zero', () => {
  const now = measure(files({ 'desktop/electron/main.ts': 'run()' }))
  now.largeFiles = { 'new|note.ts': 3000, 'work.js': 3100 }
  const base = { ...now, startup: { main: { files: 2, code: 0 } }, largeFiles: { 'gone.js': 3000, 'work.js': 3000 } }
  const body = summary(now, base, netLines(files({ 'a.ts': 'a' }), new Map()))
  assert.match(body, /Main process \| 1 \| -1 \| 1 \| \+1/)
  assert.match(body, /new%7Cnote.ts.*New/)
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

test('syntax errors and invalid path maps cannot become empty measurements', () => {
  assert.throws(() => measure(files({ 'note.ts': 'const =' })), /Invalid source syntax/)
  assert.throws(() => measure(files({ 'desktop/tsconfig.json': '{' })), /Invalid import paths/)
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
    unlinkSync(output)
    rmdirSync(dir)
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
