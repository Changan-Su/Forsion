/** The switch reads the real config file: unreadable must not count as "never turned off". */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('../core/tanguHome.js', async (orig) => ({ ...(await orig<object>()), configFile: () => path.join(h.dir, 'config.json') }));
import { setStoreSuggestions, storeSuggestionsOn } from './storeSettings.js';

h.dir = mkdtempSync(path.join(tmpdir(), 'store-settings-'));
const file = path.join(h.dir, 'config.json');
afterAll(() => rmSync(h.dir, { recursive: true, force: true }));

it('is on until turned off, keeps the rest of the file, and is off when the file cannot be read', () => {
  expect(storeSuggestionsOn()).toBe(true);
  writeFileSync(file, JSON.stringify({ server: { port: 1 }, store: { later: 'kept' } }));
  expect(storeSuggestionsOn()).toBe(true);
  setStoreSuggestions(false);
  expect(storeSuggestionsOn()).toBe(false);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ server: { port: 1 }, store: { later: 'kept', suggest: false } });
  setStoreSuggestions(true);
  expect(storeSuggestionsOn()).toBe(true);
  rmSync(path.join(h.dir, 'config-backup'), { recursive: true, force: true });
  for (const broken of ['', '{"store":', '{"store":"x"}', '{"store":{"suggest":"false"}}', '{"store":{"suggest":null}}']) { writeFileSync(file, broken); expect(storeSuggestionsOn(), broken).toBe(false); }
});
