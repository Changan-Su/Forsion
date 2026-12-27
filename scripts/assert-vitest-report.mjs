#!/usr/bin/env node
// Assert that a vitest JSON report actually executed the tests a CI job exists for.
// A green `vitest run` proves nothing about tests that skipped themselves (dist tests skip when there is no build;
// darwin-only tests skip on Linux) or about files a path filter silently failed to match, so unit-tests.yml checks
// the report instead of trusting the exit code.
//
//   node scripts/assert-vitest-report.mjs --prepare-shard <report.json> <shard.json>
//   node scripts/assert-vitest-report.mjs <report.json>... [--label <name>] [--files <regex>] [--min <n>] [--no-skip]
//        [--expect-files <list>] [--allow-skip-file <path-or-regex>] [--test <file-regex>::<exact test title>]...
//
//   --prepare-shard    make file names relative to the producing runner's GITHUB_WORKSPACE before upload
//   --files            only count test files whose path matches <regex> (default: every file in the report)
//   --min              require at least <n> passed tests among those files (default 1)
//   --no-skip          fail if any test in those files was skipped / todo
//   --expect-files     one path per line. An absolute path must match exactly (with several shard reports, by its path inside
//                      this checkout). A relative path starts at the repo for shards or the package for a single report,
//                      with `../` allowed there. Each file must appear, and only --allow-skip-file can waive the
//                      ≥1 passed test requirement.
//   --allow-skip-file  allow a fully skipped file (exact repo path for shards, regex for a single report). Repeatable.
//   --test             require a passed test in a file matching <file-regex> whose title or full name is exactly
//                      <exact test title> (repeatable; pins a platform-gated case so a neighbour can't stand in for it)
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
let label = 'tests';
if (args[0] === '--prepare-shard' && args.length === 3) {
  const workspace = process.env.GITHUB_WORKSPACE;
  if (!workspace || !isAbsolute(workspace)) throw new Error('Expected an absolute GITHUB_WORKSPACE');
  const report = readReport(args[1]);
  for (const result of report.testResults) {
    if (typeof result?.name !== 'string' || !isAbsolute(result.name)) throw new Error('Expected an absolute Vitest file name');
    const path = relative(workspace, result.name);
    if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) {
      throw new Error(`Test file outside GITHUB_WORKSPACE: ${result.name}`);
    }
    result.name = path.split(sep).join('/');
  }
  writeFileSync(args[2], JSON.stringify(report));
  process.exit(0);
}
const reportPaths = [];
while (args.length && !args[0].startsWith('--')) reportPaths.push(args.shift());
const usage = 'usage: assert-vitest-report.mjs --prepare-shard input output | <report.json>... [--label n] [--files re] [--min n] [--no-skip] [--expect-files list] [--allow-skip-file path-or-regex] [--test file-re::title]';
if (!reportPaths.length) { console.error(usage); process.exit(2); }
const sharded = reportPaths.length > 1;
let files = null;
let min = 1;
let noSkip = false;
let expectList = null;
const allowSkip = [];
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
  else if (a === '--allow-skip-file') allowSkip.push(sharded ? value() : new RegExp(value()));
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
function readReport(reportPath) {
  try { return JSON.parse(readOrDie(reportPath, 'vitest report')); } catch (e) {
    console.error(`✗ ${label}: vitest report ${reportPath} is not JSON: ${e.message}`);
    process.exit(1);
  }
}
const norm = (p) => String(p).replace(/\\/g, '/');
const isSkip = (t) => t.status === 'skipped' || t.status === 'todo' || (!sharded && t.status === 'pending');
const byFile = new Map();
const fails = [];
const results = reportPaths.flatMap((reportPath) => {
  const report = readReport(reportPath);
  if (sharded && (report?.success !== true || !Array.isArray(report.testResults) || !report.testResults.length)) {
    console.error(`✗ ${label}: empty, invalid or unsuccessful vitest report ${reportPath}`);
    process.exit(1);
  }
  return (Array.isArray(report.testResults) ? report.testResults : []).map((r) => {
    const file = sharded ? r?.name : norm(r.name);
    const result = { ...r, path: file };
    if (sharded) {
      if (typeof file !== 'string' || !file || isAbsolute(file) || r.status !== 'passed'
        || !Array.isArray(r.assertionResults) || !r.assertionResults.length
        || r.assertionResults.some((t) => !t || (t.status !== 'passed' && !isSkip(t)))) {
        console.error(`✗ ${label}: invalid shard result for ${file} in ${reportPath}`);
        process.exit(1);
      }
      if (byFile.has(file)) fails.push(`duplicate file in shard reports: ${file}`);
      byFile.set(file, result);
    }
    return result;
  });
});
const tests = (r) => r.assertionResults ?? [];
const picked = results.filter((r) => !files || files.test(r.path));
let passed = 0;
const skipped = [];
for (const r of picked) {
  for (const t of tests(r)) {
    if (t.status === 'passed') passed++;
    else if (isSkip(t)) skipped.push(`${r.path} > ${t.fullName ?? t.title}`);
  }
}

if (picked.length === 0) fails.push(`no test file matched${files ? ` ${files}` : ''}`);
if (passed < min) fails.push(`${passed} passed, need at least ${min}`);
if (noSkip && skipped.length) fails.push(`${skipped.length} skipped:\n    ${skipped.join('\n    ')}`);

let expected = [];
if (expectList !== null) {
  // On POSIX a backslash is part of the filename, even in an absolute path.
  const exactPath = (p) => process.platform === 'win32' ? norm(p) : p;
  // Shard reports use repo paths, so an absolute path is looked up by its place in this checkout. A path outside
  // it stays unmatched and fails.
  const checkout = fileURLToPath(new URL('..', import.meta.url));
  const absolutePath = (p) => exactPath(sharded ? relative(checkout, p) || '.' : p);
  expected = readOrDie(expectList, 'expected file list').split(/\r?\n/)
    .map(line => isAbsolute(line) ? absolutePath(line) : norm(line.trim())).filter(Boolean);
  if (!expected.length) fails.push(`expected file list ${expectList} is empty`);
  const byPath = new Map(results.map((r) => [exactPath(r.name), r]));
  for (const want of expected) {
    const tail = '/' + want.replace(/^(\.\.\/)+/, '').replace(/^\.\//, '');
    const hit = sharded ? byFile.get(want) : isAbsolute(want) ? byPath.get(want) : results.find((r) => r.path.endsWith(tail));
    if (!hit) { fails.push(`expected file not in the report (filter matched nothing / not included): ${want}`); continue; }
    const ok = tests(hit).filter((t) => t.status === 'passed').length;
    const allowed = sharded
      ? allowSkip.includes(want) && tests(hit).every((t) => t.status === 'skipped')
      : allowSkip.some((re) => re.test(hit.path));
    if (ok === 0 && !allowed) {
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
for (const r of picked.slice(0, 20)) console.log(`  · ${sharded ? r.path : r.path.replace(/^.*?\/(tangu-agent|desktop|lcl)\//, '$1/')}`);
if (picked.length > 20) console.log(`  · … ${picked.length - 20} more`);
if (fails.length) {
  console.error(`✗ ${label}:\n  - ${fails.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✓ ${label}`);
