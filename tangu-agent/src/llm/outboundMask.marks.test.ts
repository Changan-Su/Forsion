// Guard: engine payload markers are never scanned by outbound masking.
//
// The engine rides private `__tangu_*` keys on the payload root (direct route, protocol, account id, run id,
// session key, plugin model registration). They are stripped, turned into headers or dispatched locally before
// anything is sent. Run / account / registration ids are UUIDs: once in a few thousand, their digit groups form a
// Luhn-valid card number, and with personal-data masking on, the "block" level rejects the whole request (the
// "mask" level swaps the id for a placeholder and breaks the header or the plugin dispatch). So every marker must be
// registered in ENGINE_PAYLOAD_MARKS (openaiCompat.ts), which outbound masking exempts on the payload root only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import * as openaiCompat from './openaiCompat.js';
import { maskPayload, withOutboundMasking, type MaskSettings } from './outboundMask.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import type { LlmBrain, StreamOpts } from '../seams/cloudBrain.js';

const RULE = 'Engine payload markers (__tangu_* keys on the payload root) must never be scanned by outbound masking: '
  + 'they carry run, session and account ids whose digits can look like a card number, and the "block" level would then '
  + 'reject the whole request. Define markers in llm/openaiCompat.ts and register each one in ENGINE_PAYLOAD_MARKS, '
  + 'after checking it never reaches the request body.';
/** `__tangu_*` literals that are not payload-root markers. */
const NOT_PAYLOAD_MARKS = new Set([
  '__tangu_masked_from', // non-enumerable back-reference on the masked payload (outboundMask.ts), never walked
]);
/** A version-4 UUID whose digits form a Luhn-valid card number (4111 1111 1111 1111 / 4115). */
const CARD_UUID = '41111111-1111-4115-a111-111111111111';
const BLOCK: MaskSettings = { secrets: true, personal: true, action: 'block' };
const MASK: MaskSettings = { ...BLOCK, action: 'mask' };
const RUN_ID_RULE = 'The hosted request carries the run id as `runId` on the payload root (httpBrain spreads BuildPayloadOpts onto '
  + 'its lazy descriptor). Outbound masking must exempt `runId` there and only there: a card-shaped run id must not be masked '
  + 'or block the request, while a `runId` deeper in the payload (message, tool arguments) is still scanned.';

const MARKS = Object.entries(openaiCompat)
  .filter(([name, value]) => name.endsWith('_MARK') && typeof value === 'string')
  .map(([, value]) => value as string);
const sample = (mark: string): unknown => mark === openaiCompat.PLUGIN_MODEL_MARK ? { key: 'owner/provider', generation: CARD_UUID } : CARD_UUID;
/** Every exact `'__tangu_…'` string literal in the engine sources (tests excluded). */
function markerLiterals(): Array<{ value: string; file: string }> {
  const src = join(__dirname, '..');
  const out: Array<{ value: string; file: string }> = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
        for (const m of readFileSync(p, 'utf8').matchAll(/['"](__tangu_[A-Za-z0-9_]+)['"]/g)) out.push({ value: m[1], file: relative(src, p).split(sep).join('/') });
      }
    }
  };
  walk(src);
  return out;
}
const base = () => ({ model: 'gpt', messages: [{ role: 'user', content: 'Hello' }] });

let home: string;
const prev = process.env.TANGU_HOME;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'mask-marks-')); process.env.TANGU_HOME = home; });
afterAll(() => { rmSync(home, { recursive: true, force: true }); if (prev === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prev; });

describe('outbound masking skips engine payload markers', () => {
  it('every marker is registered in ENGINE_PAYLOAD_MARKS', () => {
    expect(MARKS.length, 'openaiCompat.ts should export its *_MARK payload markers').toBeGreaterThanOrEqual(6);
    expect(MARKS.filter((m) => !openaiCompat.ENGINE_PAYLOAD_MARKS.includes(m)), RULE).toEqual([]);
    const loose = markerLiterals().filter((l) => !openaiCompat.ENGINE_PAYLOAD_MARKS.includes(l.value) && !NOT_PAYLOAD_MARKS.has(l.value));
    expect(loose.map((l) => `${l.file}: ${l.value}`), `${RULE} (If the key never rides on a payload, add it to NOT_PAYLOAD_MARKS in this test.)`).toEqual([]);
  });

  it.each(MARKS)('%s with a card-shaped id passes the block level unchanged', (mark) => {
    const value = sample(mark);
    const r = maskPayload({ ...base(), [mark]: value }, BLOCK);
    expect(r.hits, RULE).toEqual([]);
    expect(r.payload[mark], RULE).toEqual(value);
  });

  it('control: the same id in message text is a card hit', () => {
    const r = maskPayload({ model: 'gpt', messages: [{ role: 'user', content: `id ${CARD_UUID}` }] }, BLOCK);
    expect(r.hits.map((h) => h.kind), 'the sample id must look like a card number, or the marker test proves nothing').toContain('BANK_CARD');
  });

  it('only registered keys on the payload root are exempt', () => {
    const unregistered = maskPayload({ ...base(), __tangu_note: CARD_UUID }, BLOCK);
    expect(unregistered.hits.map((h) => h.kind), 'an unregistered __tangu_* key is ordinary content').toContain('BANK_CARD');
    const nested = maskPayload({ model: 'gpt', messages: [{ role: 'user', content: 'Hello', [openaiCompat.RUN_MARK]: CARD_UUID }] }, BLOCK);
    expect(nested.hits.map((h) => h.kind)).toContain('BANK_CARD');
    const args = JSON.stringify({ [openaiCompat.RUN_MARK]: CARD_UUID });
    const inJson = maskPayload({ model: 'gpt', messages: [{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: args } }] }] }, BLOCK);
    expect(inJson.hits.map((h) => h.kind)).toContain('BANK_CARD');
  });
});

/** The hosted (Forsion account) request as outbound masking sees it: httpBrain's lazy descriptor, built without network. */
const hostedPayload = (messages: any[] = [{ role: 'user', content: 'Hello' }]) =>
  createHttpBrain({ cloudUrl: 'https://cloud-nonet.test', token: 't' }).llm.buildProviderPayload({
    model: { id: 'm', name: 'M', provider: 'openai' } as any, apiModelId: 'm', messages, projectSource: 'tangu', runId: CARD_UUID,
  });

describe('outbound masking skips the hosted run id on the payload root only', () => {
  it('a card-shaped top-level runId passes the block and mask levels unchanged', async () => {
    const payload = await hostedPayload();
    expect(Object.keys(payload), 'the hosted descriptor should carry runId on its root').toContain('runId');
    for (const s of [BLOCK, MASK]) {
      const r = maskPayload(payload, s);
      expect(r.hits, RUN_ID_RULE).toEqual([]);
      expect(r.payload.runId, RUN_ID_RULE).toBe(CARD_UUID);
    }
    const sent: any[] = [];
    const llm = withOutboundMasking({
      streamProviderCompletion: async (o: StreamOpts) => { sent.push(o.payload); return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 0, completion_tokens: 0 } }; },
    } as unknown as LlmBrain, () => BLOCK);
    await llm.streamProviderCompletion({ apiKey: '__cloud_proxy__', baseUrl: 'https://cloud-nonet.test', payload });
    expect(sent.map((p) => p.runId), RUN_ID_RULE).toEqual([CARD_UUID]);
  });

  it('a runId below the root is still scanned', async () => {
    const args = JSON.stringify({ runId: CARD_UUID });
    const cases = [
      [{ role: 'user', content: 'Hello', runId: CARD_UUID }],
      [{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: args } }] }],
      [{ role: 'user', content: `run ${CARD_UUID}` }],
    ];
    for (const messages of cases) {
      const payload = await hostedPayload(messages);
      expect(maskPayload(payload, BLOCK).hits.map((h) => h.kind), RUN_ID_RULE).toContain('BANK_CARD');
      const masked = maskPayload(payload, MASK);
      expect(masked.payload.runId, 'the root run id stays as is').toBe(CARD_UUID);
      expect(JSON.stringify(masked.payload.messages), RUN_ID_RULE).not.toContain(CARD_UUID);
    }
  });
});
