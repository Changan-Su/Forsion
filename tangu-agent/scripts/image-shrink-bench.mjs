#!/usr/bin/env node
/**
 * Compare the current TypeScript image fitting path with the optional Rust worker.
 *
 * This is a local benchmark. It does not send images to a provider and it does not
 * modify the source fixture or the user's data. Rust is optional so the TypeScript
 * baseline remains useful on machines without a native build.
 *
 * Run from tangu-agent after dependencies are installed and the TypeScript package
 * has been built, or pass --ts-module to a compiled imageShrink.js file.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { cpus, platform, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const execFileAsync = promisify(execFile);

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const AGENT_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_TS_MODULES = [
  join(AGENT_ROOT, 'dist/services/imageShrink.js'),
];
const DEFAULT_RUST = join(
  AGENT_ROOT,
  'native',
  'image-worker',
  'target',
  'release',
  process.platform === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker',
);

const argv = process.argv.slice(2);
const valueOf = (name, fallback = undefined) => {
  const prefix = `--${name}=`;
  const hit = argv.find((arg) => arg.startsWith(prefix));
  return hit === undefined ? fallback : hit.slice(prefix.length);
};
const has = (name) => argv.includes(`--${name}`);
const numberOf = (name, fallback, min = 1) => {
  const n = Number(valueOf(name, fallback));
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

const ITERATIONS = numberOf('iterations', 20);
const WARMUP = numberOf('warmup', 3, 0);
const REQUEST_TIMEOUT_MS = numberOf('timeout-ms', 30_000);
const COLD_ITERATIONS = numberOf('cold-iterations', Math.min(5, ITERATIONS), 0);
const ONLY = valueOf('only');
const JSON_PATH = valueOf('json');
const REPORT_PATH = valueOf('report');
const RUST_PATH = valueOf('rust', DEFAULT_RUST);
const TS_MODULE_PATH = valueOf('ts-module');
const RAW_CONCURRENCY_ARGUMENT = valueOf('concurrency');
const CONCURRENCY_ARGUMENT = RAW_CONCURRENCY_ARGUMENT === undefined ? '1,2,4,8' : RAW_CONCURRENCY_ARGUMENT;
const CONCURRENCY_TOKENS = CONCURRENCY_ARGUMENT.split(',').map((value) => value.trim());
const CONCURRENCY_VALUES = CONCURRENCY_TOKENS.map((value) => Number(value));
const CONCURRENCY_INVALID = CONCURRENCY_TOKENS.some((value, index) => !value || !Number.isSafeInteger(CONCURRENCY_VALUES[index]) || CONCURRENCY_VALUES[index] <= 0 || CONCURRENCY_VALUES[index] > 32);
const CONCURRENCIES = [...new Set(CONCURRENCY_VALUES.filter((value) => Number.isSafeInteger(value) && value > 0 && value <= 32))].sort((a, b) => a - b);
const CONCURRENCY_ERROR = CONCURRENCY_INVALID || !CONCURRENCIES.length
  ? `--concurrency must be a comma-separated list of integers from 1 to 32, got ${JSON.stringify(CONCURRENCY_ARGUMENT)}`
  : null;
const BACKEND_ONLY = valueOf('backend');
const SKIP_RUST = has('skip-rust');
const QUIET = has('quiet');

const MAX_EDGE = 1568;
const MAX_PIXELS = 1_150_000;
const KEEP_BYTES = 100 * 1024;
const MIN_SAVING = 0.8;
const JPEG_QUALITY = 80;

const log = (...parts) => { if (!QUIET) console.log(...parts); };
const fail = (message) => { console.error(`image-shrink-bench: ${message}`); process.exitCode = 2; };

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index];
}

function summarize(values) {
  if (!values.length) return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    count: values.length,
    min: Math.min(...values),
    mean,
    p50: percentile(values, 0.50),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    max: Math.max(...values),
  };
}

function deterministicRgba(width, height, seed = 12345) {
  const px = Buffer.alloc(width * height * 4);
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const left = x < width / 2;
      const top = y < height / 2;
      const color = top
        ? (left ? [220, 30, 30] : [30, 180, 60])
        : (left ? [40, 60, 210] : [128, 128, 128]);
      const i = (y * width + x) * 4;
      if (x > width * 0.6 && y > height * 0.6) {
        px[i] = next(); px[i + 1] = next(); px[i + 2] = next();
      } else {
        px[i] = color[0]; px[i + 1] = color[1]; px[i + 2] = color[2];
      }
      px[i + 3] = 255;
    }
  }
  return px;
}

function pngOf(width, height, seed) {
  const image = new PNG({ width, height });
  deterministicRgba(width, height, seed).copy(image.data);
  return PNG.sync.write(image);
}

function jpegOf(width, height, seed, quality = 95) {
  return jpeg.encode({ data: deterministicRgba(width, height, seed), width, height }, quality).data;
}

function fixtures() {
  const all = [
    { id: 'png-screenshot', mime: 'image/png', width: 1800, height: 1500, bytes: pngOf(1800, 1500, 1) },
    { id: 'png-photo', mime: 'image/png', width: 2400, height: 1600, bytes: pngOf(2400, 1600, 2) },
    { id: 'jpeg-large', mime: 'image/jpeg', width: 2400, height: 1800, bytes: jpegOf(2400, 1800, 3) },
    { id: 'jpeg-wide', mime: 'image/jpeg', width: 4000, height: 900, bytes: jpegOf(4000, 900, 4) },
  ];
  return all.filter((fixture) => !ONLY || fixture.id === ONLY);
}

function hash(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function outputOf(value, input) {
  if (!value) return { unchanged: true, fallback: false, bytes: input.length, mime: null, width: null, height: null, fromWidth: null, fromHeight: null, hash: hash(input), valid: true };
  const width = Number(value.width);
  const height = Number(value.height);
  return {
    unchanged: false,
    fallback: false,
    bytes: value.buf.length,
    mime: value.mime || 'image/jpeg',
    width,
    height,
    fromWidth: Number(value.fromWidth),
    fromHeight: Number(value.fromHeight),
    hash: hash(value.buf),
    valid: validJpeg(value.buf, width, height),
  };
}

function validJpeg(bytes, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return false;
  try {
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false });
    return decoded.width === width && decoded.height === height;
  } catch {
    return false;
  }
}

function normalizedRustOutput(value, input) {
  if (!value || value.ok === false) {
    return {
      unchanged: false,
      fallback: true,
      bytes: input.length,
      mime: null,
      width: null,
      height: null,
      fromWidth: null,
      fromHeight: null,
      hash: hash(input),
      valid: true,
      error: value?.error || 'Rust worker returned an invalid response',
    };
  }
  if (value.unchanged === true || value.imageBase64 == null) {
    return { unchanged: true, fallback: false, bytes: input.length, mime: null, width: null, height: null, fromWidth: null, fromHeight: null, hash: hash(input), valid: true };
  }
  const bytes = Buffer.from(String(value.imageBase64), 'base64');
  const width = Number(value.width);
  const height = Number(value.height);
  return {
    unchanged: false,
    fallback: false,
    bytes: bytes.length,
    mime: value.mime || 'image/jpeg',
    width,
    height,
    fromWidth: Number(value.fromWidth),
    fromHeight: Number(value.fromHeight),
    hash: hash(bytes),
    valid: validJpeg(bytes, width, height),
  };
}

function cpuMsFromUsage(usage) {
  return (Number(usage.userCPUTime || 0) + Number(usage.systemCPUTime || 0)) / 1000;
}

function rssBytesFromResourceUsage(usage) {
  const max = Number(usage.maxRSS || 0);
  // Node documents maxRSS in KiB. Keep a guard for older runtimes that reported bytes.
  return max > 0 && max < 10_000_000 ? max * 1024 : max;
}

let linuxClockTicks;
function linuxClockTicksPerSecond() {
  if (linuxClockTicks !== undefined) return linuxClockTicks;
  linuxClockTicks = 100;
  if (process.platform !== 'linux') return linuxClockTicks;
  try {
    const result = spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' });
    const value = Number(result.stdout?.trim());
    if (Number.isFinite(value) && value > 0) linuxClockTicks = value;
  } catch { /* keep the POSIX default when getconf is unavailable */ }
  return linuxClockTicks;
}

async function importTypeScriptImageModule() {
  const candidates = TS_MODULE_PATH ? [resolve(TS_MODULE_PATH)] : DEFAULT_TS_MODULES;
  const errors = [];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      return { module: await import(pathToFileURL(candidate).href), path: candidate };
    } catch (error) {
      errors.push(`${candidate}: ${error?.message || error}`);
    }
  }
  throw new Error(`TypeScript image module unavailable. Run npm run build or pass --ts-module=<compiled imageShrink.js>. ${errors.join(' | ')}`);
}

async function runTsBackend(cases) {
  const imported = await importTypeScriptImageModule();
  const fit = imported.module.fitImageForModel;
  if (typeof fit !== 'function') throw new Error(`fitImageForModel is missing from ${imported.path}`);
  const result = { available: true, module: imported.path, cases: {}, measurement: 'process.resourceUsage() around fit and process.memoryUsage() snapshots' };
  for (const fixture of cases) {
    for (let i = 0; i < WARMUP; i++) fit(fixture.bytes);
    const latencies = [];
    const outputs = [];
    const beforeRss = process.memoryUsage().rss;
    let cpuTotal = 0;
    for (let i = 0; i < ITERATIONS; i++) {
      const beforeUsage = process.resourceUsage();
      const started = performance.now();
      const value = fit(fixture.bytes);
      latencies.push(performance.now() - started);
      const afterUsage = process.resourceUsage();
      cpuTotal += Math.max(0, cpuMsFromUsage(afterUsage) - cpuMsFromUsage(beforeUsage));
      outputs.push(outputOf(value, fixture.bytes));
    }
    const afterRss = process.memoryUsage().rss;
    // `maxRSS` is process-wide and would make later fixtures inherit an earlier
    // fixture's peak. The before/after snapshots keep the table case-local.
    const observedPeak = Math.max(beforeRss, afterRss);
    result.cases[fixture.id] = {
      input: { mime: fixture.mime, width: fixture.width, height: fixture.height, bytes: fixture.bytes.length, sha256: hash(fixture.bytes) },
      latencyMs: summarize(latencies),
      cpuMs: { total: cpuTotal, perRun: cpuTotal / ITERATIONS, source: 'node process resourceUsage around fit' },
      rssBytes: { before: beforeRss, after: afterRss, observedPeak, observedDelta: Math.max(0, observedPeak - beforeRss), source: 'node memoryUsage before/after snapshots' },
      output: summarizeOutputs(outputs),
    };
  }
  return result;
}

function summarizeOutputs(outputs) {
  const sizes = outputs.map((value) => value.bytes);
  const geometries = [...new Set(outputs.map((value) => `${value.width}x${value.height}/${value.fromWidth}x${value.fromHeight}/${value.mime || 'unchanged'}`))];
  const signatures = outputs.map((value) => JSON.stringify({
    unchanged: value.unchanged,
    fallback: value.fallback === true,
    mime: value.mime,
    width: value.width,
    height: value.height,
    fromWidth: value.fromWidth,
    fromHeight: value.fromHeight,
    valid: value.valid,
  }));
  return {
    unchanged: outputs.filter((value) => value.unchanged && value.fallback !== true).length,
    transformed: outputs.filter((value) => !value.unchanged).length,
    fallbacks: outputs.filter((value) => value.fallback === true).length,
    valid: outputs.every((value) => value.valid && value.fallback !== true),
    stable: new Set(outputs.map((value) => value.hash)).size <= 1,
    bytes: summarize(sizes),
    mime: [...new Set(outputs.map((value) => value.mime || 'unchanged'))],
    geometries,
    signatures,
    first: outputs[0],
  };
}

/** Return only the pending request named by a response. Unknown, missing and late ids are ignored. */
function takePendingForResponse(waiting, value) {
  const id = value && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string'
    ? value.id
    : null;
  if (!id) return null;
  const pending = waiting.get(id);
  if (!pending) return null;
  waiting.delete(id);
  return pending;
}

/** Track one stdin backpressure stage. A drain event closes one blocked-write cycle. */
class BackpressureTracker {
  constructor() {
    this.active = false;
    this.stageToken = null;
    this.writesBlocked = 0;
    this.drainEvents = 0;
    this.waitingForDrain = false;
  }

  begin(stageToken = null) {
    this.active = true;
    this.stageToken = stageToken;
    this.writesBlocked = 0;
    this.drainEvents = 0;
    this.waitingForDrain = false;
  }

  end() {
    this.active = false;
    this.stageToken = null;
    this.waitingForDrain = false;
  }

  recordWrite(accepted) {
    if (this.active && !accepted) {
      this.writesBlocked++;
      this.waitingForDrain = true;
    }
  }

  recordDrain(stageToken = null) {
    if (!this.active || this.stageToken !== stageToken || !this.waitingForDrain) return;
    this.waitingForDrain = false;
    this.drainEvents++;
  }

  snapshot() {
    return { writesBlocked: this.writesBlocked, drainEvents: this.drainEvents };
  }
}

function updateStagePeak(stage, token, current) {
  if (!stage.active || stage.token !== token || !current || current.stageToken !== token) return;
  if (!stage.peak || current.rssBytes > stage.peak.rssBytes) stage.peak = { ...current };
}

class RustClient {
  constructor(command) {
    this.command = command;
    this.child = null;
    this.buffer = '';
    this.waiting = new Map();
    this.stderr = '';
    this.backpressure = new BackpressureTracker();
    this.drainListener = null;
    this.backpressureStageToken = 0;
    this.unknownResponses = 0;
    this.protocolErrors = 0;
    this.retiredIds = new Set();
  }

  beginBackpressureStage() {
    this.endBackpressureStage();
    const stageToken = ++this.backpressureStageToken;
    this.backpressure.begin(stageToken);
    if (this.child?.stdin) {
      this.drainListener = () => this.backpressure.recordDrain(stageToken);
      this.child.stdin.on('drain', this.drainListener);
    }
  }

  endBackpressureStage() {
    if (this.drainListener && this.child?.stdin) this.child.stdin.removeListener('drain', this.drainListener);
    this.drainListener = null;
    this.backpressure.end();
  }

  backpressureSnapshot() {
    return this.backpressure.snapshot();
  }

  async start() {
    this.child = spawn(this.command, [], { cwd: AGENT_ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => { this.stderr += chunk; });
    this.child.on('exit', () => {
      for (const [id, pending] of this.waiting.entries()) {
        this.retiredIds.add(id);
        pending.reject(new Error('Rust worker exited'));
      }
      this.waiting.clear();
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let value;
        try { value = JSON.parse(line); } catch (error) {
          this.protocolErrors++;
          const protocolError = new Error(`Rust worker emitted invalid JSON: ${line.slice(0, 200)}`);
          for (const [id, pending] of this.waiting.entries()) {
            this.retiredIds.add(id);
            pending.reject(protocolError);
          }
          this.waiting.clear();
          continue;
        }
        const responseId = value && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string'
          ? value.id
          : null;
        const pending = takePendingForResponse(this.waiting, value);
        if (!pending) {
          if (responseId) this.retiredIds.add(responseId);
          this.unknownResponses++;
          continue;
        }
        this.retiredIds.add(responseId);
        pending.resolve(value);
      }
    });
    await new Promise((resolveStart, rejectStart) => {
      const timer = setTimeout(() => rejectStart(new Error(`Rust worker did not start within ${REQUEST_TIMEOUT_MS}ms`)), 5000);
      this.child.once('spawn', () => { clearTimeout(timer); resolveStart(); });
      this.child.once('error', (error) => { clearTimeout(timer); rejectStart(error); });
      this.child.once('exit', (code, signal) => { clearTimeout(timer); rejectStart(new Error(`Rust worker exited during start (${code ?? 'null'}/${signal ?? 'null'})`)); });
    });
  }

  request(payload) {
    if (!this.child || this.child.killed) return Promise.reject(new Error('Rust worker is not running'));
    const id = typeof payload?.id === 'string' ? payload.id : randomUUID();
    if (this.waiting.has(id)) return Promise.reject(new Error(`Rust worker request id is already pending: ${id}`));
    if (this.retiredIds.has(id)) return Promise.reject(new Error(`Rust worker request id was already completed or timed out: ${id}`));
    const request = { ...payload, id };
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return;
        this.retiredIds.add(id);
        rejectRequest(new Error(`Rust worker request timed out after ${REQUEST_TIMEOUT_MS}ms`));
      }, REQUEST_TIMEOUT_MS);
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolveRequest(value); },
        reject: (error) => { clearTimeout(timer); rejectRequest(error); },
      });
      try {
        const accepted = this.child.stdin.write(`${JSON.stringify(request)}\n`, (error) => {
          if (!error) return;
          const pending = this.waiting.get(id);
          if (!pending) return;
          this.waiting.delete(id);
          this.retiredIds.add(id);
          pending.reject(error);
        });
        if (!accepted) {
          this.backpressure.recordWrite(false);
        }
      } catch (error) {
        const pending = this.waiting.get(id);
        if (!pending) return;
        this.waiting.delete(id);
        this.retiredIds.add(id);
        pending.reject(error);
      }
    });
  }

  async close() {
    const child = this.child;
    if (!child) return;
    this.endBackpressureStage();
    for (const [id, pending] of this.waiting.entries()) {
      this.retiredIds.add(id);
      pending.reject(new Error('Rust worker closed'));
    }
    this.waiting.clear();
    if (child.exitCode !== null || child.signalCode !== null) {
      this.child = null;
      return;
    }
    child.stdin.end();
    await new Promise((resolveClose) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveClose();
      };
      const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } finish(); }, 2000);
      child.once('exit', finish);
    });
    if (this.child === child) this.child = null;
  }
}

async function readRustProcessStatsAsync(pid, stageToken = 0) {
  if (!pid) return null;
  const tagged = (stats) => stats ? { ...stats, stageToken } : null;
  try {
    if (process.platform === 'linux') {
      const [status, statText] = await Promise.all([
        readFileAsync(`/proc/${pid}/status`, 'utf8'),
        readFileAsync(`/proc/${pid}/stat`, 'utf8'),
      ]);
      const rss = Number(/VmRSS:\s+(\d+)\s+kB/i.exec(status)?.[1] || 0) * 1024;
      const stat = statText.split(' ');
      const ticks = Number(stat[13] || 0) + Number(stat[14] || 0);
      return tagged({ rssBytes: rss, cpuMs: ticks * 1000 / linuxClockTicksPerSecond(), source: 'procfs + getconf CLK_TCK' });
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('ps', ['-o', 'rss=,cputime=', '-p', String(pid)]);
      const m = /^(\d+)\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(stdout.trim());
      if (!m) return null;
      const cpu = ((Number(m[2] || 0) * 60 + Number(m[3])) * 60 + Number(m[4] || 0)) * 1000;
      return tagged({ rssBytes: Number(m[1]) * 1024, cpuMs: cpu, source: 'ps' });
    }
    if (process.platform === 'win32') {
      const script = `(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,@{Name='CpuMs';Expression={$_.TotalProcessorTime.TotalMilliseconds}} | ConvertTo-Json -Compress)`;
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
      if (!stdout.trim()) return null;
      const value = JSON.parse(stdout.trim());
      return tagged({ rssBytes: Number(value.WorkingSet64 || 0), cpuMs: Number(value.CpuMs || 0), source: 'powershell Get-Process' });
    }
  } catch { return null; }
  return null;
}

function readRustProcessStats(pid) {
  if (!pid) return null;
  try {
    if (process.platform === 'linux') {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)\s+kB/i.exec(status)?.[1] || 0) * 1024;
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
      const ticks = Number(stat[13] || 0) + Number(stat[14] || 0);
      return { rssBytes: rss, cpuMs: ticks * 1000 / linuxClockTicksPerSecond(), source: 'procfs + getconf CLK_TCK' };
    }
    if (process.platform === 'darwin') {
      const out = spawnSync('ps', ['-o', 'rss=,cputime=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
      const m = /^(\d+)\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(out);
      if (!m) return null;
      const cpu = ((Number(m[2] || 0) * 60 + Number(m[3])) * 60 + Number(m[4] || 0)) * 1000;
      return { rssBytes: Number(m[1]) * 1024, cpuMs: cpu, source: 'ps' };
    }
    if (process.platform === 'win32') {
      const script = `(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,@{Name='CpuMs';Expression={$_.TotalProcessorTime.TotalMilliseconds}} | ConvertTo-Json -Compress)`;
      const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout.trim();
      if (!out) return null;
      const value = JSON.parse(out);
      return { rssBytes: Number(value.WorkingSet64 || 0), cpuMs: Number(value.CpuMs || 0), source: 'powershell Get-Process' };
    }
  } catch { return null; }
  return null;
}

async function runRustBackend(cases) {
  if (!existsSync(RUST_PATH)) return { available: false, path: RUST_PATH, error: 'Rust worker binary not found', cases: {} };
  const client = new RustClient(RUST_PATH);
  try {
    await client.start();
  } catch (error) {
    return { available: false, path: RUST_PATH, error: String(error?.message || error), stderr: client.stderr, cases: {} };
  }
  const result = { available: true, path: RUST_PATH, cases: {}, measurement: 'child-process OS sampling' };
  const pid = client.child.pid;
  const stage = { token: 0, active: false, peak: null };
  let sampleBusy = false;
  const sampleTimer = setInterval(() => {
    if (sampleBusy) return;
    sampleBusy = true;
    const token = stage.token;
    void readRustProcessStatsAsync(pid, token).then((current) => {
      updateStagePeak(stage, token, current);
    }).finally(() => { sampleBusy = false; });
  }, 100);
  try {
    for (const fixture of cases) {
      const payloadBase = { op: 'fit_image', imageBase64: fixture.bytes.toString('base64'), maxEdge: MAX_EDGE, maxPixels: MAX_PIXELS, keepBytes: KEEP_BYTES, minSaving: MIN_SAVING, jpegQuality: JPEG_QUALITY };
      client.unknownResponses = 0;
      client.protocolErrors = 0;
      stage.active = false;
      stage.peak = null;
      client.beginBackpressureStage();
      for (let i = 0; i < WARMUP; i++) await client.request({ ...payloadBase, id: randomUUID() });
      const warmupBackpressure = client.backpressureSnapshot();
      client.endBackpressureStage();
      if (client.unknownResponses || client.protocolErrors) throw new Error(`Rust worker emitted ${client.unknownResponses} unknown and ${client.protocolErrors} protocol responses during warmup`);
      client.unknownResponses = 0;
      client.protocolErrors = 0;
      const latencies = [];
      const outputs = [];
      const before = readRustProcessStats(pid);
      const token = ++stage.token;
      stage.active = true;
      stage.peak = before ? { ...before, stageToken: token } : null;
      client.beginBackpressureStage();
      for (let i = 0; i < ITERATIONS; i++) {
        const started = performance.now();
        const value = await client.request({ ...payloadBase, id: randomUUID() });
        latencies.push(performance.now() - started);
        outputs.push(normalizedRustOutput(value, fixture.bytes));
      }
      const after = readRustProcessStats(pid);
      updateStagePeak(stage, token, after ? { ...after, stageToken: token } : null);
      client.endBackpressureStage();
      const cpuTotal = before && after ? Math.max(0, after.cpuMs - before.cpuMs) : null;
      const beforeRss = before?.rssBytes ?? null;
      const peakRss = stage.peak?.rssBytes ?? after?.rssBytes ?? null;
      const measuredBackpressure = client.backpressureSnapshot();
      stage.active = false;
      if (client.unknownResponses || client.protocolErrors) throw new Error(`Rust worker emitted ${client.unknownResponses} unknown and ${client.protocolErrors} protocol responses`);
      result.cases[fixture.id] = {
        input: { mime: fixture.mime, width: fixture.width, height: fixture.height, bytes: fixture.bytes.length, sha256: hash(fixture.bytes) },
        latencyMs: summarize(latencies),
        cpuMs: { total: cpuTotal, perRun: cpuTotal == null ? null : cpuTotal / ITERATIONS, source: stage.peak?.source || 'unavailable' },
        rssBytes: { before: beforeRss, after: after?.rssBytes ?? null, observedPeak: peakRss, observedDelta: beforeRss == null || peakRss == null ? null : Math.max(0, peakRss - beforeRss), source: stage.peak?.source || 'unavailable' },
        backpressure: { writesBlocked: measuredBackpressure.writesBlocked, drainEvents: measuredBackpressure.drainEvents, warmupWritesBlocked: warmupBackpressure.writesBlocked, warmupDrainEvents: warmupBackpressure.drainEvents, source: 'persistent Rust worker stdin.write/drain observations for measured fixture stage' },
        output: summarizeOutputs(outputs),
      };
    }
  } catch (error) {
    result.error = String(error?.message || error);
    result.stderr = client.stderr;
  } finally {
    clearInterval(sampleTimer);
    await client.close();
  }
  return result;
}

function payloadFor(fixture) {
  return {
    op: 'fit_image',
    imageBase64: fixture.bytes.toString('base64'),
    maxEdge: MAX_EDGE,
    maxPixels: MAX_PIXELS,
    keepBytes: KEEP_BYTES,
    minSaving: MIN_SAVING,
    jpegQuality: JPEG_QUALITY,
  };
}

/** Measure the synchronous TypeScript implementation when callers issue batches concurrently.
 * The function is intentionally kept in-process because it is the fallback that the engine uses.
 * Its synchronous codec serializes on the event loop, so the concurrency rows also document that
 * behavior instead of pretending that Promise.all creates parallel CPU work. */
async function runTsConcurrency(cases) {
  const imported = await importTypeScriptImageModule();
  const fit = imported.module.fitImageForModel;
  if (typeof fit !== 'function') throw new Error(`fitImageForModel is missing from ${imported.path}`);
  const result = { available: true, module: imported.path, levels: {}, measurement: 'in-process Promise.all batches; synchronous fallback remains event-loop serialized' };
  for (const concurrency of CONCURRENCIES) {
    const level = { concurrency, cases: {} };
    for (const fixture of cases) {
      for (let i = 0; i < WARMUP; i++) {
        for (let lane = 0; lane < concurrency; lane++) fit(fixture.bytes);
      }
      const latencies = [];
      const outputs = [];
      const beforeRss = process.memoryUsage().rss;
      const beforeCpu = cpuMsFromUsage(process.resourceUsage());
      const wallStart = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        const jobs = Array.from({ length: concurrency }, () => {
          const started = performance.now();
          const value = fit(fixture.bytes);
          return { value, latency: performance.now() - started };
        });
        await Promise.all(jobs.map(async (job) => {
          latencies.push(job.latency);
          outputs.push(outputOf(job.value, fixture.bytes));
        }));
      }
      const wallMs = performance.now() - wallStart;
      const afterRss = process.memoryUsage().rss;
      const afterCpu = cpuMsFromUsage(process.resourceUsage());
      const cpuTotal = Math.max(0, afterCpu - beforeCpu);
      level.cases[fixture.id] = {
        input: { mime: fixture.mime, width: fixture.width, height: fixture.height, bytes: fixture.bytes.length, sha256: hash(fixture.bytes) },
        latencyMs: summarize(latencies),
        throughputRps: outputs.length / Math.max(0.001, wallMs / 1000),
        wallMs,
        requests: outputs.length,
        errors: 0,
        fallbacks: 0,
        fallbackRatio: 0,
        cpuMs: { total: cpuTotal, perRun: cpuTotal / Math.max(1, outputs.length), source: 'node process resourceUsage around concurrent batch' },
        rssBytes: { before: beforeRss, after: afterRss, observedPeak: Math.max(beforeRss, afterRss), observedDelta: Math.max(0, afterRss - beforeRss), source: 'node memoryUsage before/after snapshots' },
        backpressure: { writesBlocked: 0, drainEvents: 0, source: 'not applicable to synchronous TypeScript fallback' },
        output: summarizeOutputs(outputs),
      };
    }
    result.levels[String(concurrency)] = level;
  }
  return result;
}

async function runRustConcurrency(cases) {
  if (!existsSync(RUST_PATH)) return { available: false, path: RUST_PATH, error: 'Rust worker binary not found', levels: {} };
  const result = { available: true, path: RUST_PATH, levels: {}, measurement: 'one persistent JSONL worker with concurrent request batches and OS sampling' };
  for (const concurrency of CONCURRENCIES) {
    const client = new RustClient(RUST_PATH);
    try {
      await client.start();
    } catch (error) {
      result.available = false;
      result.error = String(error?.message || error);
      result.stderr = client.stderr;
      return result;
    }
    const level = { concurrency, cases: {} };
    const pid = client.child.pid;
    const stage = { token: 0, active: false, peak: null };
    const sampleTimer = setInterval(() => {
      const current = readRustProcessStats(pid);
      updateStagePeak(stage, stage.token, current ? { ...current, stageToken: stage.token } : null);
    }, 50);
    try {
      for (const fixture of cases) {
        const payloadBase = payloadFor(fixture);
        client.unknownResponses = 0;
        client.protocolErrors = 0;
        stage.active = false;
        stage.peak = null;
        client.beginBackpressureStage();
        for (let i = 0; i < WARMUP; i++) {
          await Promise.all(Array.from({ length: concurrency }, () => client.request({ ...payloadBase, id: randomUUID() })));
        }
        const warmupBackpressure = client.backpressureSnapshot();
        client.endBackpressureStage();
        if (client.unknownResponses || client.protocolErrors) throw new Error(`Rust worker emitted ${client.unknownResponses} unknown and ${client.protocolErrors} protocol responses during warmup`);
        client.unknownResponses = 0;
        client.protocolErrors = 0;
        const latencies = [];
        const outputs = [];
        let errors = 0;
        let fallbacks = 0;
        const before = readRustProcessStats(pid);
        const token = ++stage.token;
        stage.active = true;
        stage.peak = before ? { ...before, stageToken: token } : null;
        client.beginBackpressureStage();
        const wallStart = performance.now();
        for (let i = 0; i < ITERATIONS; i++) {
          const batch = await Promise.all(Array.from({ length: concurrency }, async () => {
            const started = performance.now();
            try {
              const value = await client.request({ ...payloadBase, id: randomUUID() });
              return { value: normalizedRustOutput(value, fixture.bytes), latency: performance.now() - started };
            } catch (error) {
              return { error: String(error?.message || error), latency: performance.now() - started };
            }
          }));
          for (const item of batch) {
            latencies.push(item.latency);
            if (item.error) {
              errors++;
              fallbacks++;
              outputs.push({ ...outputOf(null, fixture.bytes), fallback: true, valid: false, error: item.error });
            } else {
              outputs.push(item.value);
              if (item.value.fallback) fallbacks++;
            }
          }
        }
        const wallMs = performance.now() - wallStart;
        const after = readRustProcessStats(pid);
        updateStagePeak(stage, token, after ? { ...after, stageToken: token } : null);
        client.endBackpressureStage();
        const measuredBackpressure = client.backpressureSnapshot();
        stage.active = false;
        if (client.unknownResponses || client.protocolErrors) {
          errors += client.unknownResponses + client.protocolErrors;
          fallbacks += client.unknownResponses + client.protocolErrors;
        }
        level.cases[fixture.id] = {
          input: { mime: fixture.mime, width: fixture.width, height: fixture.height, bytes: fixture.bytes.length, sha256: hash(fixture.bytes) },
          latencyMs: summarize(latencies),
          throughputRps: outputs.length / Math.max(0.001, wallMs / 1000),
          wallMs,
          requests: outputs.length,
          errors,
          fallbacks,
          fallbackRatio: outputs.length ? fallbacks / outputs.length : 0,
          cpuMs: { total: before && after ? Math.max(0, after.cpuMs - before.cpuMs) : null, perRun: before && after ? Math.max(0, after.cpuMs - before.cpuMs) / Math.max(1, outputs.length) : null, source: after?.source || stage.peak?.source || 'unavailable' },
          rssBytes: { before: before?.rssBytes ?? null, after: after?.rssBytes ?? null, observedPeak: stage.peak?.rssBytes ?? null, observedDelta: before?.rssBytes == null || stage.peak?.rssBytes == null ? null : Math.max(0, stage.peak.rssBytes - before.rssBytes), source: stage.peak?.source || 'unavailable' },
          backpressure: { writesBlocked: measuredBackpressure.writesBlocked, drainEvents: measuredBackpressure.drainEvents, warmupWritesBlocked: warmupBackpressure.writesBlocked, warmupDrainEvents: warmupBackpressure.drainEvents, source: 'persistent Rust worker stdin.write/drain observations for measured fixture stage' },
          output: summarizeOutputs(outputs),
        };
      }
    } finally {
      clearInterval(sampleTimer);
      await client.close();
    }
    result.levels[String(concurrency)] = level;
  }
  return result;
}

async function runRustColdStart(cases) {
  if (!existsSync(RUST_PATH) || COLD_ITERATIONS === 0) return { available: false, path: RUST_PATH, iterations: COLD_ITERATIONS, error: COLD_ITERATIONS === 0 ? 'disabled by --cold-iterations=0' : 'Rust worker binary not found', cases: {} };
  const result = { available: true, path: RUST_PATH, iterations: COLD_ITERATIONS, cases: {}, measurement: 'new worker process per request, including spawn and JSONL startup' };
  for (const fixture of cases) {
    const latencies = [];
    const outputs = [];
    let errors = 0;
    let fallbacks = 0;
    for (let i = 0; i < COLD_ITERATIONS; i++) {
      const client = new RustClient(RUST_PATH);
      const started = performance.now();
      try {
        await client.start();
        const value = await client.request({ ...payloadFor(fixture), id: randomUUID() });
        outputs.push(normalizedRustOutput(value, fixture.bytes));
        if (outputs.at(-1).fallback) fallbacks++;
      } catch (error) {
        errors++;
        fallbacks++;
        outputs.push({ ...outputOf(null, fixture.bytes), fallback: true, valid: false, error: String(error?.message || error) });
      } finally {
        latencies.push(performance.now() - started);
        await client.close();
      }
    }
    result.cases[fixture.id] = {
      input: { mime: fixture.mime, width: fixture.width, height: fixture.height, bytes: fixture.bytes.length, sha256: hash(fixture.bytes) },
      latencyMs: summarize(latencies),
      requests: outputs.length,
      errors,
      fallbacks,
      fallbackRatio: outputs.length ? fallbacks / outputs.length : 0,
      output: summarizeOutputs(outputs),
    };
  }
  return result;
}

function runBackendIsolated(backend) {
  const args = [
    fileURLToPath(import.meta.url),
    `--backend=${backend}`,
    `--iterations=${ITERATIONS}`,
    `--warmup=${WARMUP}`,
    `--cold-iterations=${COLD_ITERATIONS}`,
    `--concurrency=${CONCURRENCIES.join(',')}`,
    `--timeout-ms=${REQUEST_TIMEOUT_MS}`,
    '--quiet',
  ];
  if (ONLY) args.push(`--only=${ONLY}`);
  if (RUST_PATH) args.push(`--rust=${RUST_PATH}`);
  if (TS_MODULE_PATH) args.push(`--ts-module=${TS_MODULE_PATH}`);
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, { cwd: AGENT_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', rejectRun);
    child.once('exit', (code, signal) => {
      if (code !== 0) {
        rejectRun(new Error(`${backend} benchmark child exited (${code ?? 'null'}/${signal ?? 'null'}): ${stderr.trim() || stdout.trim()}`));
        return;
      }
      try {
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
        resolveRun(JSON.parse(line));
      } catch (error) {
        rejectRun(new Error(`Could not parse isolated ${backend} benchmark: ${error?.message || error}; ${stderr.trim()}`));
      }
    });
  });
}

function compare(ts, rust, cases) {
  return cases.map((fixture) => {
    const t = ts.cases?.[fixture.id];
    const r = rust.cases?.[fixture.id];
    const parity = { checked: false, match: null, reason: null };
    if (t?.output?.first && r?.output?.first) {
      parity.checked = true;
      const a = t.output.first;
      const b = r.output.first;
      const tsSignatures = Array.isArray(t.output.signatures) ? t.output.signatures : [];
      const rustSignatures = Array.isArray(r.output.signatures) ? r.output.signatures : [];
      const sameSignatures = tsSignatures.length === rustSignatures.length
        && tsSignatures.every((signature, index) => signature === rustSignatures[index]);
      parity.match = t.output.valid === true && r.output.valid === true
        && (t.output.fallbacks || 0) === 0 && (r.output.fallbacks || 0) === 0
        && t.output.stable === true && r.output.stable === true
        && sameSignatures
        && a.unchanged === b.unchanged && a.width === b.width && a.height === b.height
        && a.fromWidth === b.fromWidth && a.fromHeight === b.fromHeight && a.mime === b.mime;
      if (!parity.match) parity.reason = `TS ${JSON.stringify(a)} vs Rust ${JSON.stringify(b)}`;
    }
    return {
      id: fixture.id,
      tsP95Ms: t?.latencyMs?.p95 ?? null,
      rustP95Ms: r?.latencyMs?.p95 ?? null,
      speedupP95: t?.latencyMs?.p95 && r?.latencyMs?.p95 ? t.latencyMs.p95 / r.latencyMs.p95 : null,
      tsCpuMsPerRun: t?.cpuMs?.perRun ?? null,
      rustCpuMsPerRun: r?.cpuMs?.perRun ?? null,
      tsObservedRssDeltaBytes: t?.rssBytes?.observedDelta ?? null,
      rustObservedRssDeltaBytes: r?.rssBytes?.observedDelta ?? null,
      parity,
    };
  });
}

function reportText(data) {
  const lines = [];
  lines.push('# Rust image shrink benchmark');
  lines.push('');
  lines.push(`Generated ${data.generatedAt}`);
  lines.push(`Environment ${data.environment.node} · ${data.environment.platform}/${data.environment.arch} · ${data.environment.cpu}`);
  lines.push(`Iterations ${data.config.iterations} · warmup ${data.config.warmup}`);
  lines.push('');
  for (const backendName of ['ts', 'rust']) {
    const backend = data.backends[backendName];
    lines.push(`## ${backendName === 'ts' ? 'TypeScript baseline' : 'Rust worker'}`);
    if (!backend.available) {
      lines.push(`Unavailable ${backend.error || 'unknown error'}`);
      lines.push('');
      continue;
    }
    lines.push('| Case | p50 ms | p95 ms | p99 ms | CPU ms/run | observed RSS delta | output |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const [id, value] of Object.entries(backend.cases)) {
      const outputShape = value.output?.first?.unchanged ? 'unchanged' : `${value.output?.first?.width}×${value.output?.first?.height}, ${value.output?.first?.bytes} bytes`;
      const output = `${outputShape}${value.output?.valid === false ? ', invalid JPEG' : ''}${value.output?.stable === false ? ', unstable' : ''}`;
      const rss = value.rssBytes?.observedDelta == null ? 'n/a' : `${(value.rssBytes.observedDelta / 1024 / 1024).toFixed(1)} MiB`;
      lines.push(`| ${id} | ${value.latencyMs.p50?.toFixed(2) ?? 'n/a'} | ${value.latencyMs.p95?.toFixed(2) ?? 'n/a'} | ${value.latencyMs.p99?.toFixed(2) ?? 'n/a'} | ${value.cpuMs.perRun?.toFixed(2) ?? 'n/a'} | ${rss} | ${output} |`);
    }
    lines.push('');
  }
  if (data.comparison.length) {
    lines.push('## Comparison');
    lines.push('| Case | p95 speedup | CPU TS/Rust ms/run | parity |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const value of data.comparison) {
      const cpu = value.tsCpuMsPerRun == null || value.rustCpuMsPerRun == null ? 'n/a' : `${value.tsCpuMsPerRun.toFixed(2)} / ${value.rustCpuMsPerRun.toFixed(2)}`;
      lines.push(`| ${value.id} | ${value.speedupP95?.toFixed(2) ?? 'n/a'}× | ${cpu} | ${value.parity.checked ? (value.parity.match ? 'pass' : `fail: ${value.parity.reason}`) : 'not checked'} |`);
    }
    lines.push('');
  }
  if (data.concurrency) {
    lines.push('## Persistent concurrency');
    lines.push('| Backend | Concurrency | Case | p95 ms | CPU ms/run | throughput req/s | RSS delta | fallback ratio | backpressure |');
    lines.push('| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const backendName of ['ts', 'rust']) {
      const backend = data.concurrency[backendName];
      for (const [level, levelValue] of Object.entries(backend?.levels || {})) {
        for (const [id, value] of Object.entries(levelValue.cases || {})) {
          const rss = value.rssBytes?.observedDelta == null ? 'n/a' : `${(value.rssBytes.observedDelta / 1024 / 1024).toFixed(1)} MiB`;
          const backpressure = value.backpressure
            ? `${value.backpressure.writesBlocked ?? 0}/${value.backpressure.drainEvents ?? 0} writes/drains`
            : 'n/a';
          lines.push(`| ${backendName} | ${level} | ${id} | ${value.latencyMs?.p95?.toFixed(2) ?? 'n/a'} | ${value.cpuMs?.perRun?.toFixed(2) ?? 'n/a'} | ${value.throughputRps?.toFixed(2) ?? 'n/a'} | ${rss} | ${((value.fallbackRatio || 0) * 100).toFixed(1)}% | ${backpressure} |`);
        }
      }
    }
    lines.push('');
  }
  if (data.coldStart) {
    lines.push('## Rust cold start');
    lines.push('| Case | p50 ms | p95 ms | requests | fallback ratio |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const [id, value] of Object.entries(data.coldStart.cases || {})) {
      lines.push(`| ${id} | ${value.latencyMs?.p50?.toFixed(2) ?? 'n/a'} | ${value.latencyMs?.p95?.toFixed(2) ?? 'n/a'} | ${value.requests ?? 0} | ${((value.fallbackRatio || 0) * 100).toFixed(1)}% |`);
    }
    lines.push('');
  }
  lines.push('## Measurement notes');
  for (const note of data.notes) lines.push(`- ${note}`);
  lines.push('');
  return lines.join('\n');
}

function appendConcurrencyGateFailures(gateFailures, backendName, backend, cases) {
  for (const concurrency of CONCURRENCIES) {
    const levelName = String(concurrency);
    const level = backend?.levels?.[levelName];
    if (!level) {
      gateFailures.push(`${backendName}/concurrency=${levelName} level missing`);
      continue;
    }
    for (const fixture of cases) {
      const value = level.cases?.[fixture.id];
      if (!value) {
        gateFailures.push(`${backendName}/concurrency=${levelName}/${fixture.id} case missing`);
        continue;
      }
      const expectedRequests = ITERATIONS * concurrency;
      if (value.requests !== expectedRequests) {
        gateFailures.push(`${backendName}/concurrency=${levelName}/${fixture.id} recorded ${value.requests ?? 0} requests, expected ${expectedRequests}`);
      }
      if (value.output?.valid !== true || (value.errors || 0) > 0 || (value.fallbacks || 0) > 0 || (value.fallbackRatio || 0) > 0) {
        gateFailures.push(`${backendName}/concurrency=${levelName}/${fixture.id} failed output or fallback gate`);
      }
    }
  }
}

async function main() {
  if (CONCURRENCY_ERROR) throw new Error(CONCURRENCY_ERROR);
  const cases = fixtures();
  if (!cases.length) throw new Error(`No fixtures selected${ONLY ? ` for ${ONLY}` : ''}`);
  if (BACKEND_ONLY === 'ts' || BACKEND_ONLY === 'rust') {
    const sequential = BACKEND_ONLY === 'ts' ? await runTsBackend(cases) : await runRustBackend(cases);
    const concurrency = BACKEND_ONLY === 'ts' ? await runTsConcurrency(cases) : await runRustConcurrency(cases);
    const coldStart = BACKEND_ONLY === 'rust' ? await runRustColdStart(cases) : null;
    process.stdout.write(`${JSON.stringify({ backend: BACKEND_ONLY, sequential, concurrency, coldStart })}\n`);
    return;
  }
  log(`Running ${cases.length} fixtures, ${ITERATIONS} measured iterations, ${WARMUP} warmups`);
  const tsChild = await runBackendIsolated('ts').catch((error) => ({ sequential: { available: false, error: String(error?.message || error), cases: {} }, concurrency: { available: false, error: String(error?.message || error), levels: {} }, coldStart: null }));
  const rustChild = SKIP_RUST
    ? { sequential: { available: false, path: RUST_PATH, error: 'disabled by --skip-rust', cases: {} }, concurrency: { available: false, error: 'disabled by --skip-rust', levels: {} }, coldStart: null }
    : await runBackendIsolated('rust').catch((error) => ({ sequential: { available: false, path: RUST_PATH, error: String(error?.message || error), cases: {} }, concurrency: { available: false, error: String(error?.message || error), levels: {} }, coldStart: null }));
  const ts = tsChild.sequential;
  const rust = rustChild.sequential;
  const data = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model || 'unknown', cpuCount: cpus().length, cwd: process.cwd() },
    config: { iterations: ITERATIONS, warmup: WARMUP, coldIterations: COLD_ITERATIONS, timeoutMs: REQUEST_TIMEOUT_MS, concurrency: CONCURRENCIES, rustPath: RUST_PATH, tsModule: ts.module || TS_MODULE_PATH || null, isolatedBackends: true },
    backends: { ts, rust },
    concurrency: { ts: tsChild.concurrency, rust: rustChild.concurrency },
    coldStart: rustChild.coldStart,
    comparison: compare(ts, rust, cases),
    notes: [
      'Latency is measured around the fit operation or one JSONL worker request and excludes fixture generation.',
      'TypeScript CPU uses per-iteration Node process.resourceUsage deltas around fit and RSS uses case-local process.memoryUsage before/after snapshots. Rust CPU uses OS process sampling and RSS uses the observed samples available on the platform. These RSS values are observations, not allocator high-water marks.',
      'Each backend runs in its own child Node process. Persistent rows keep one Rust JSONL worker alive. Concurrency rows issue 1/2/4/8 request batches to that worker. Cold-start rows include process spawn and first-request time.',
      'Concurrency rows record stdin writes that returned false and subsequent drain events as a backpressure observation. They do not claim that a single Rust worker parallelizes CPU work; they measure queueing and end-to-end throughput under concurrent callers.',
      'Rust encoder bytes are not expected to match jpeg-js byte-for-byte. Parity checks geometry, source geometry, MIME and unchanged behavior.',
      'Every measured output is checked for a decodable JPEG with the reported dimensions after its timed operation. Parity also checks every iteration and requires stable output semantics within each backend.',
      'A missing Rust binary is recorded as unavailable and still writes the TypeScript baseline; the comparison command exits non-zero unless --skip-rust is used.',
    ],
  };
  const text = reportText(data);
  if (JSON_PATH) { mkdirSync(dirname(resolve(JSON_PATH)), { recursive: true }); writeFileSync(resolve(JSON_PATH), `${JSON.stringify(data, null, 2)}\n`); }
  if (REPORT_PATH) { mkdirSync(dirname(resolve(REPORT_PATH)), { recursive: true }); writeFileSync(resolve(REPORT_PATH), text); }
  log(text);
  const gateFailures = [];
  if (!ts.available) gateFailures.push(`TypeScript backend unavailable: ${ts.error || 'unknown error'}`);
  if (!SKIP_RUST) {
    if (!rust.available || rust.error) gateFailures.push(`Rust persistent backend unavailable: ${rust.error || 'unknown error'}`);
    if (!rustChild.concurrency?.available || rustChild.concurrency?.error) gateFailures.push(`Rust concurrency backend unavailable: ${rustChild.concurrency?.error || 'unknown error'}`);
    if (!rustChild.coldStart?.available || rustChild.coldStart?.error) gateFailures.push(`Rust cold-start backend unavailable: ${rustChild.coldStart?.error || 'unknown error'}`);
  }
  for (const [backendName, backend] of Object.entries(data.backends)) {
    for (const [id, value] of Object.entries(backend.cases || {})) {
      if (value.output?.valid !== true) gateFailures.push(`${backendName}/${id} emitted an invalid or fallback output`);
      if ((value.errors || 0) > 0 || (value.fallbacks || 0) > 0) gateFailures.push(`${backendName}/${id} had ${value.errors || 0} errors and ${value.fallbacks || 0} fallbacks`);
    }
  }
  const tsConcurrency = data.concurrency?.ts;
  if (!tsConcurrency?.available || tsConcurrency.error) {
    gateFailures.push(`TypeScript concurrency backend unavailable: ${tsConcurrency?.error || 'unknown error'}`);
  } else {
    appendConcurrencyGateFailures(gateFailures, 'ts', tsConcurrency, cases);
  }
  if (!SKIP_RUST) {
    const rustConcurrency = data.concurrency?.rust;
    if (rustConcurrency?.available && !rustConcurrency.error) appendConcurrencyGateFailures(gateFailures, 'rust', rustConcurrency, cases);
    for (const [id, value] of Object.entries(data.coldStart?.cases || {})) {
      if (value.output?.valid !== true || (value.errors || 0) > 0 || (value.fallbacks || 0) > 0) gateFailures.push(`rust/cold-start/${id} failed output or fallback gate`);
    }
  }
  if (data.comparison.some(({ parity }) => parity.checked && !parity.match)) gateFailures.push('TypeScript/Rust semantic parity failed');
  if (gateFailures.length) {
    console.error(`image-shrink-bench hard gates failed:\n${gateFailures.map((failure) => `- ${failure}`).join('\n')}`);
    process.exitCode = 1;
  }
}

export { BackpressureTracker, takePendingForResponse, updateStagePeak };

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main().catch((error) => { fail(error?.stack || error); });
