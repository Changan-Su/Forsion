/**
 * 作品卡认不认:一组夹具(test/fixtures/creation-cards.json)。桌面(desktop/frontend/src/views/chat2/suggest.ts 转出的就是本文件)、
 * 引擎收尾检查(services/creationCardCheck.ts hasCreationCard)和真模型台架(scripts/lib/addon-write-live.mjs,`--selftest` 读同一份)
 * 都按它判。引擎判得比桌面严,补催会多出一个按钮;判得比桌面松,漏的卡照样漏 —— 所以三边必须同一套。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { splitSuggestions, unclosedFence } from './chatFences.js';

const { cases } = JSON.parse(readFileSync(fileURLToPath(new URL('../../test/fixtures/creation-cards.json', import.meta.url)), 'utf8')) as {
  cases: Array<{ what: string; text: string; name: string | null }>;
};

describe('forsion-creation 作品卡:桌面与引擎同一组夹具', () => {
  it.each(cases.map((c) => [c.what, c] as const))('%s', (_what, c) => {
    const cards = splitSuggestions(c.text, { kinds: ['creation'] }).creations;
    expect(cards[0]?.name ?? null).toBe(c.name);
  });

  it('夹具覆盖认与不认两类', () => {
    expect(cases.some((c) => c.name !== null)).toBe(true);
    expect(cases.some((c) => c.name === null)).toBe(true);
  });
});

describe('unclosedFence:整段读完还停在没收口的围栏里', () => {
  it('光秃秃的 ``` 也认(不走 splitSuggestions 的快路)', () => {
    expect(unclosedFence('前文\n```\n代码')).toBe('```');
  });
  it('同种字符、同长度收口;收好了返回空', () => {
    expect(unclosedFence('```js\nx\n```')).toBe('');
    expect(unclosedFence('~~~~\nx\n~~~')).toBe('~~~~');
    expect(unclosedFence('````\nx\n```\n')).toBe('````');
    expect(unclosedFence('普通一段话')).toBe('');
  });
  it('开栏写在句尾不算开栏,下一行的 ``` 才是', () => {
    expect(unclosedFence('请点下面的按钮。```forsion-creation\nname: X\n```')).toBe('```');
  });
});
