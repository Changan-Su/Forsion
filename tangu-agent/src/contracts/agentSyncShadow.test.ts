import { describe, expect, it } from 'vitest';
import { humanShadowKeyUsed, parseSyncShadow, syncShadowVersionOf } from './agentSyncShadow.js';

const H = 'a'.repeat(64);
const bytes = (v: unknown): Buffer => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v));

describe('reading an engine sync shadow strictly', () => {
  it('only a missing file is empty; everything unreadable is "unknown", never empty', () => {
    expect(parseSyncShadow(null)).toEqual({ ok: true, files: {} });
    expect(parseSyncShadow(Buffer.alloc(0))).toEqual({ ok: false, reason: 'empty file' });
    expect(parseSyncShadow(Buffer.from([0xff, 0xfe, 0x7b]))).toEqual({ ok: false, reason: 'not valid UTF-8' });
    expect(parseSyncShadow(bytes('{"files":'))).toEqual({ ok: false, reason: 'not valid JSON' });
    expect(parseSyncShadow(bytes({ entries: {} }))).toEqual({ ok: false, reason: 'unexpected shape' });
    expect(parseSyncShadow(bytes({ files: [] }))).toEqual({ ok: false, reason: 'unexpected shape' });
  });
  it('a known field with the wrong type or value is unreadable; unknown fields and absent seq / hash are fine', () => {
    for (const bad of [{ seq: '3', hash: H }, { seq: -1, hash: H }, { seq: 1.5, hash: H }, { seq: 1, hash: 'broken' }, { seq: 1, hash: 7 },
      { seq: 1, hash: H, pending: null }, { seq: 1, hash: H, pending: { push: ['nope'] } }, { seq: 1, hash: H, base: 3 }]) {
      expect(parseSyncShadow(bytes({ files: { 'CALENDAR.db': bad } })).ok).toBe(false);
    }
    // 1e309 写不进 JSON.stringify(会变成 null),用原文
    expect(parseSyncShadow(bytes(`{"files":{"CALENDAR.db":{"seq":1e309,"hash":"${H}"}}}`)).ok).toBe(false);
    const ok = parseSyncShadow(bytes({ files: { 'HUMAN.md': { seq: 2, hash: H, size: 10, mtimeMs: 5 }, 'MEMORY.md': {}, 'SOUL.md': { seq: null, hash: null } } }));
    expect(ok.ok).toBe(true);
  });
});

describe('what a shadow entry can be compared with (card 3, source B)', () => {
  it('comparable = seq and hash both there, same as the engine before decide(); seq 0 counts', () => {
    expect(syncShadowVersionOf({ seq: 4, hash: H })).toEqual({ seq: 4, hash: H, pending: false });
    expect(syncShadowVersionOf({ seq: 0, hash: H })).toEqual({ seq: 0, hash: H, pending: false });
  });
  it('a legal old entry missing seq or hash comes back with nulls, and keeps its pending mark', () => {
    expect(syncShadowVersionOf({ hash: H })).toEqual({ seq: null, hash: H, pending: false });
    expect(syncShadowVersionOf({ seq: 3, pending: {} })).toEqual({ seq: 3, hash: null, pending: true });
    expect(syncShadowVersionOf({ seq: null as unknown as number, hash: null as unknown as string })).toEqual({ seq: null, hash: null, pending: false });
  });
  it('pending is any pending mark, even an empty one', () => {
    expect(syncShadowVersionOf({ seq: 4, hash: H, pending: {} }).pending).toBe(true);
    expect(syncShadowVersionOf({ seq: 4, hash: H, pending: { push: [H] } }).pending).toBe(true);
  });
});

describe('which shadow keys the engine ever used as a base', () => {
  it('the human shadow: the five files and widget data, not the pre-partition Settings entries', () => {
    for (const k of ['HUMAN.md', 'AGENT.md', 'SOUL.md', 'MEMORY.md', 'CALENDAR.db', 'WidgetData/w_1/data.db']) expect(humanShadowKeyUsed(k, 'human')).toBe(true);
    for (const k of ['Settings/calendar.db', 'Widgets/x.json', '.layout', 'USER.md', '../x']) expect(humanShadowKeyUsed(k, 'human')).toBe(false);
  });
  it('the settings partition shadow: only Settings/<name>.db', () => {
    expect(humanShadowKeyUsed('Settings/calendar.db', 'settings')).toBe(true);
    for (const k of ['CALENDAR.db', 'Settings/../x.db', 'Settings/Calendar.db']) expect(humanShadowKeyUsed(k, 'settings')).toBe(false);
  });
});
