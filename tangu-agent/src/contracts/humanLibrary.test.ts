import { describe, expect, it } from 'vitest';
import { WIDGET_PURGE_INTENT_CAP, parseWidgetPurgeIntents, serializeWidgetPurgeIntents, withWidgetPurgeIntent } from './humanLibrary';

describe('widget purge intents (card 3, 12-09)', () => {
  it('rejects the entire file if even one purge time is negative', () => {
    const list = [{ id: 'WidgetData/a', at: 0 }, { id: 'WidgetData/b', at: -1 }];
    expect(parseWidgetPurgeIntents(new TextEncoder().encode(serializeWidgetPurgeIntents(list)))).toBeNull();
  });
  it('rejects a negative purge time on insertion and accepts both safe bounds', () => {
    expect(() => withWidgetPurgeIntent([], 'WidgetData/a', -1)).toThrow('invalid widget purge intent');
    const list = withWidgetPurgeIntent(withWidgetPurgeIntent([], 'WidgetData/a', 0), 'WidgetData/b', Number.MAX_SAFE_INTEGER);
    expect(parseWidgetPurgeIntents(new TextEncoder().encode(serializeWidgetPurgeIntents(list)))).toEqual(list);
  });
  it('a full list drops its oldest entries but never the one being added, even when the clock went back', () => {
    const full = Array.from({ length: WIDGET_PURGE_INTENT_CAP }, (_, i) => ({ id: `WidgetData/w${i}`, at: 10_000 + i }));
    const next = withWidgetPurgeIntent(full, 'WidgetData/new', 5);
    expect(next).toHaveLength(WIDGET_PURGE_INTENT_CAP);
    expect(next.some((x) => x.id === 'WidgetData/new')).toBe(true);
    expect(next.some((x) => x.id === 'WidgetData/w0')).toBe(false);
  });
  it('the same widget is recorded once, with the latest time; round-trips through the file format', () => {
    const list = withWidgetPurgeIntent(withWidgetPurgeIntent([], 'WidgetData/a', 1), 'WidgetData/a', 2);
    expect(list).toEqual([{ id: 'WidgetData/a', at: 2 }]);
    expect(parseWidgetPurgeIntents(new TextEncoder().encode(serializeWidgetPurgeIntents(list)))).toEqual(list);
    expect(parseWidgetPurgeIntents(null)).toEqual([]);
    expect(parseWidgetPurgeIntents(new TextEncoder().encode(''))).toBeNull();
  });
});
