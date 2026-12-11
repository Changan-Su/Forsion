// Guard: engine payload markers are never scanned by outbound masking.
//
// The engine rides private `__tangu_*` keys on the payload root (direct route, protocol, account id, run id,
// session key, plugin model registration). They are stripped or turned into headers before anything is sent.
// Run / session / registration ids are UUIDs: once in a few thousand, their digit groups form a Luhn-valid
// card number, and with personal-data masking on, the "block" level rejects the whole request. A marker that
// is not exempt fails the user's run at random, so every marker, including ones added later, must be exempt.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as openaiCompat from './openaiCompat.js';
import { PLUGIN_MODEL_MARK } from './pluginModels.js';
import { maskPayload, type MaskSettings } from './outboundMask.js';

const RULE = 'Engine payload markers (__tangu_* keys on the payload root) must never be scanned by outbound masking: '
  + 'they carry run, session and account ids whose digits can look like a card number, and the "block" level would then '
  + 'reject the whole request. Keep every marker under the __tangu_ prefix on the payload root.';
/** A version-4 UUID whose digits form a Luhn-valid card number (4111 1111 1111 1111 / 4115). */
const CARD_UUID = '41111111-1111-4115-a111-111111111111';
const BLOCK: MaskSettings = { secrets: true, personal: true, action: 'block' };

const exportedMarks = Object.entries(openaiCompat)
  .filter(([name, value]) => name.endsWith('_MARK') && typeof value === 'string')
  .map(([, value]) => value as string);
const MARKS = [...exportedMarks, PLUGIN_MODEL_MARK];
const sample = (mark: string): unknown => mark === PLUGIN_MODEL_MARK ? { key: 'owner/provider', generation: CARD_UUID } : CARD_UUID;
const base = () => ({ model: 'gpt', messages: [{ role: 'user', content: 'Hello' }] });

let home: string;
const prev = process.env.TANGU_HOME;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'mask-marks-')); process.env.TANGU_HOME = home; });
afterAll(() => { rmSync(home, { recursive: true, force: true }); if (prev === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prev; });

describe('outbound masking skips engine payload markers', () => {
  it('finds the markers it guards', () => {
    expect(exportedMarks.length, 'openaiCompat.ts should export its *_MARK payload markers').toBeGreaterThanOrEqual(5);
    for (const mark of MARKS) expect(mark, RULE).toMatch(/^__tangu_/);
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

  it('only the payload root is exempt: the same key deeper in the payload or in tool-call JSON is still scanned', () => {
    const nested = maskPayload({ model: 'gpt', messages: [{ role: 'user', content: 'Hello', [openaiCompat.SESSION_MARK]: CARD_UUID }] }, BLOCK);
    expect(nested.hits.map((h) => h.kind)).toContain('BANK_CARD');
    const args = JSON.stringify({ [openaiCompat.RUN_MARK]: CARD_UUID });
    const inJson = maskPayload({ model: 'gpt', messages: [{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: args } }] }] }, BLOCK);
    expect(inJson.hits.map((h) => h.kind)).toContain('BANK_CARD');
  });
});
