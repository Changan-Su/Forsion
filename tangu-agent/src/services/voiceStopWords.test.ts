import { describe, expect, it } from 'vitest';
import { isStopUtterance } from './voiceStopWords.js';

describe('isStopUtterance (live control stop safety net)', () => {
  it.each(['停', '停下', '停下。', '停下！', ' 停止 ', '停下来', '别做了。', '取消', '算了', 'Stop', 'stop.', 'STOP!', 'Cancel', 'stop it', '“停下”'])(
    'whole-sentence stop word: %s', (t) => expect(isStopUtterance(t)).toBe(true));

  it.each(['别停', '不要停', '别停下', '停车', '停车场', '停下吧，先别放了。', '帮我停一下音乐然后打开微信', '不对，改成第二首。',
    "don't stop", 'stop the music and open mail', 'bus stop', '', '   ', '。', 'stopwatch', '$stop', 'stop+', '停~'])(
    'not a stop word: %s', (t) => expect(isStopUtterance(t)).toBe(false));

  it('ignores non-strings', () => {
    expect(isStopUtterance(undefined)).toBe(false);
    expect(isStopUtterance(null)).toBe(false);
    expect(isStopUtterance(42)).toBe(false);
  });
});
