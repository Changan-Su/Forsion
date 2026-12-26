/**
 * Loaded into the engine with --import when live-harness gets --thinking. Appends one line per model request to TANGU_LIVE_WIRE_FILE:
 * { t, model, effort, tools, status }. `effort` is what left the process, after the engine mapped the level for this model;
 * null means the request named none. No prompt, header or key is written.
 */
import { appendFileSync } from 'node:fs';

const FILE = process.env.TANGU_LIVE_WIRE_FILE;
const next = globalThis.fetch;

const seen = (init) => {
  if (typeof init?.body !== 'string' || !init.body.includes('"model"')) return null;
  try {
    const b = JSON.parse(init.body);
    if (typeof b.model !== 'string' || !(Array.isArray(b.input) || Array.isArray(b.messages))) return null;
    return { model: b.model, effort: b.reasoning?.effort ?? b.reasoning_effort ?? b.output_config?.effort ?? null, tools: Array.isArray(b.tools) ? b.tools.length : 0 };
  } catch { return null; }
};

if (FILE) globalThis.fetch = async (input, init) => {
  const row = seen(init);
  if (!row) return next(input, init);
  const note = (status) => { try { appendFileSync(FILE, `${JSON.stringify({ t: Date.now(), ...row, status })}\n`); } catch { /* evidence only: never fail the request */ } };
  try { const res = await next(input, init); note(res.status); return res; } catch (e) { note(String(e?.name || 'error')); throw e; }
};
