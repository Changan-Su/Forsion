#!/usr/bin/env node
// Assert that a vitest JSON report actually executed the tests a CI job exists for.
// A green `vitest run` proves nothing about tests that skipped themselves (dist tests skip when there is no build;
// darwin-only tests skip on Linux), so unit-tests.yml checks the report instead of trusting the exit code.
//
//   node scripts/assert-vitest-report.mjs <report.json> [--label <name>] [--files <regex>] [--min <n>] [--no-skip]
//                                         [--test <file-regex>::<title-substring>]...
//
//   --files    only count test files whose path matches <regex> (default: every file in the report)
//   --min      require at least <n> passed tests among those files (default 1)
//   --no-skip  fail if any test in those files was skipped / todo
//   --test     require one passed test whose file matches <file-regex> and whose full title contains <title-substring>
//              (repeatable; use it to pin a platform-gated case such as tray.test.ts's darwin-only one)
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const reportPath = args.shift();
if (!reportPath || reportPath.startsWith('--')) {
  console.error('usage: assert-vitest-report.mjs <report.json> [--label n] [--files re] [--min n] [--no-skip] [--test file-re::title]');
  process.exit(2);
}
let label = 'tests';
let files = null;
let min = 1;
let noSkip = false;
const pinned = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--label') label = args[++i];
  else if (a === '--files') files = new RegExp(args[++i]);
  else if (a === '--min') min = Number(args[++i]);
  else if (a === '--no-skip') noSkip = true;
  else if (a === '--test') {
    const spec = args[++i] ?? '';
    const cut = spec.indexOf('::');
    if (cut < 0) { console.error(`--test needs <file-regex>::<title>, got ${spec}`); process.exit(2); }
    pinned.push({ file: new RegExp(spec.slice(0, cut)), title: spec.slice(cut + 2), spec });
  } else { console.error(`unknown argument ${a}`); process.exit(2); }
}
if (!Number.isInteger(min) || min < 0) { console.error(`--min must be a non-negative integer`); process.exit(2); }

let report;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'));
} catch (e) {
  // A missing or unreadable report is "don't know", never "nothing to check".
  console.error(`✗ ${label}: cannot read vitest report ${reportPath}: ${e.message}`);
  process.exit(1);
}

const results = Array.isArray(report.testResults) ? report.testResults : [];
const norm = (p) => String(p).replace(/\\/g, '/');
const picked = results.filter((r) => !files || files.test(norm(r.name)));
let passed = 0;
const skipped = [];
for (const r of picked) {
  for (const t of r.assertionResults ?? []) {
    if (t.status === 'passed') passed++;
    else if (t.status === 'skipped' || t.status === 'pending' || t.status === 'todo') skipped.push(`${norm(r.name)} > ${t.fullName ?? t.title}`);
  }
}

const fails = [];
if (picked.length === 0) fails.push(`no test file matched${files ? ` ${files}` : ''}`);
if (passed < min) fails.push(`${passed} passed, need at least ${min}`);
if (noSkip && skipped.length) fails.push(`${skipped.length} skipped:\n    ${skipped.join('\n    ')}`);
for (const p of pinned) {
  const hit = results.some((r) => p.file.test(norm(r.name))
    && (r.assertionResults ?? []).some((t) => t.status === 'passed' && String(t.fullName ?? t.title).includes(p.title)));
  if (!hit) fails.push(`pinned test did not pass: ${p.spec}`);
}

console.log(`${label}: ${passed} passed, ${skipped.length} skipped in ${picked.length} file(s)`);
for (const r of picked.slice(0, 20)) console.log(`  · ${norm(r.name).replace(/^.*?\/(tangu-agent|desktop|lcl)\//, '$1/')}`);
if (picked.length > 20) console.log(`  · … ${picked.length - 20} more`);
if (fails.length) {
  console.error(`✗ ${label}:\n  - ${fails.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✓ ${label}`);
