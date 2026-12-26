#!/usr/bin/env node
// Assert that a vitest JSON report actually executed the tests a CI job exists for.
// A green `vitest run` proves nothing about tests that skipped themselves (dist tests skip when there is no build;
// darwin-only tests skip on Linux) or about files a path filter silently failed to match, so unit-tests.yml checks
// the report instead of trusting the exit code.
//
//   node scripts/assert-vitest-report.mjs <report.json> [--label <name>] [--files <regex>] [--min <n>] [--no-skip]
//        [--expect-files <list>] [--allow-skip-file <regex>] [--test <file-regex>::<exact test title>]...
//
//   --files            only count test files whose path matches <regex> (default: every file in the report)
//   --min              require at least <n> passed tests among those files (default 1)
//   --no-skip          fail if any test in those files was skipped / todo
//   --expect-files     newline-separated test paths (absolute for exact matches, or package-relative with `../` allowed).
//                      Every file must appear in the report. Only --allow-skip-file can waive the ≥1 passed test requirement.
//   --allow-skip-file  files (regex) that may run with every test skipped, e.g. an opt-in real-machine check
//   --test             require a passed test in a file matching <file-regex> whose title or full name is exactly
//                      <exact test title> (repeatable; pins a platform-gated case so a neighbour can't stand in for it)
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const args = process.argv.slice(2);
const reportPath = args.shift();
const usage = 'usage: assert-vitest-report.mjs <report.json> [--label n] [--files re] [--min n] [--no-skip] [--expect-files list] [--allow-skip-file re] [--test file-re::title]';
if (!reportPath || reportPath.startsWith('--')) { console.error(usage); process.exit(2); }
let label = 'tests';
let files = null;
let min = 1;
let noSkip = false;
let expectList = null;
let allowSkip = null;
const pinned = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const value = () => {
    if (i + 1 >= args.length) { console.error(`${a} needs a value\n${usage}`); process.exit(2); }
    return args[++i];
  };
  if (a === '--label') label = value();
  else if (a === '--files') files = new RegExp(value());
  else if (a === '--min') min = Number(value());
  else if (a === '--no-skip') noSkip = true;
  else if (a === '--expect-files') expectList = value();
  else if (a === '--allow-skip-file') allowSkip = new RegExp(value());
  else if (a === '--test') {
    const spec = value();
    const cut = spec.indexOf('::');
    if (cut < 0 || cut === spec.length - 2) { console.error(`--test needs <file-regex>::<title>, got ${spec}`); process.exit(2); }
    pinned.push({ file: new RegExp(spec.slice(0, cut)), title: spec.slice(cut + 2), spec });
  } else { console.error(`unknown argument ${a}\n${usage}`); process.exit(2); }
}
if (!Number.isInteger(min) || min < 0) { console.error('--min must be a non-negative integer'); process.exit(2); }

// A missing or unreadable input is "don't know", never "nothing to check".
function readOrDie(path, what) {
  try { return readFileSync(path, 'utf8'); } catch (e) {
    console.error(`✗ ${label}: cannot read ${what} ${path}: ${e.message}`);
    process.exit(1);
  }
}
let report;
try { report = JSON.parse(readOrDie(reportPath, 'vitest report')); } catch (e) {
  console.error(`✗ ${label}: vitest report ${reportPath} is not JSON: ${e.message}`);
  process.exit(1);
}

const norm = (p) => String(p).replace(/\\/g, '/');
const results = (Array.isArray(report.testResults) ? report.testResults : []).map((r) => ({ ...r, path: norm(r.name) }));
const tests = (r) => r.assertionResults ?? [];
const isSkip = (t) => t.status === 'skipped' || t.status === 'pending' || t.status === 'todo';
const picked = results.filter((r) => !files || files.test(r.path));
let passed = 0;
const skipped = [];
for (const r of picked) {
  for (const t of tests(r)) {
    if (t.status === 'passed') passed++;
    else if (isSkip(t)) skipped.push(`${r.path} > ${t.fullName ?? t.title}`);
  }
}

const fails = [];
if (picked.length === 0) fails.push(`no test file matched${files ? ` ${files}` : ''}`);
if (passed < min) fails.push(`${passed} passed, need at least ${min}`);
if (noSkip && skipped.length) fails.push(`${skipped.length} skipped:\n    ${skipped.join('\n    ')}`);

let expected = [];
if (expectList !== null) {
  // On POSIX a backslash is part of the filename, even in an absolute path.
  const exactPath = (p) => process.platform === 'win32' ? norm(p) : p;
  expected = readOrDie(expectList, 'expected file list').split(/\r?\n/)
    .map(line => isAbsolute(line) ? exactPath(line) : norm(line.trim())).filter(Boolean);
  if (!expected.length) fails.push(`expected file list ${expectList} is empty`);
  const byPath = new Map(results.map((r) => [exactPath(r.name), r]));
  for (const want of expected) {
    const tail = '/' + want.replace(/^(\.\.\/)+/, '').replace(/^\.\//, '');
    const hit = isAbsolute(want) ? byPath.get(want) : results.find((r) => r.path.endsWith(tail));
    if (!hit) { fails.push(`expected file not in the report (filter matched nothing / not included): ${want}`); continue; }
    const ok = tests(hit).filter((t) => t.status === 'passed').length;
    if (ok === 0 && !(allowSkip && allowSkip.test(hit.path))) {
      fails.push(`expected file ran no passing test: ${want} (${tests(hit).map((t) => t.status).join(', ') || 'no tests'})`);
    }
  }
}

for (const p of pinned) {
  const hit = results.some((r) => p.file.test(r.path)
    && tests(r).some((t) => t.status === 'passed' && (t.title === p.title || t.fullName === p.title)));
  if (!hit) fails.push(`pinned test did not pass: ${p.spec}`);
}

console.log(`${label}: ${passed} passed, ${skipped.length} skipped in ${picked.length} file(s)${expectList !== null ? `; ${expected.length} expected file(s)` : ''}`);
for (const r of picked.slice(0, 20)) console.log(`  · ${r.path.replace(/^.*?\/(tangu-agent|desktop|lcl)\//, '$1/')}`);
if (picked.length > 20) console.log(`  · … ${picked.length - 20} more`);
if (fails.length) {
  console.error(`✗ ${label}:\n  - ${fails.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✓ ${label}`);
