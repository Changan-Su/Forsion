/** 自建 agent 可以和内置重名(内置那位删掉后名字空出来):统计里要分得开。独立文件 → 首访播种的记忆化不被别的用例污染。 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let home: string;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'tangu-shipped-')); process.env.TANGU_HOME = home; });
afterAll(() => { rmSync(home, { recursive: true, force: true }); delete process.env.TANGU_HOME; });

it('随包的报内置;用户占了同名的、退役的和自建的都不算', async () => {
  const { deleteAgent, isShippedAgent, listAgents, patchAgent, saveAgent } = await import('./agentRegistry.js');
  await listAgents(); // 首访播种
  for (const slug of ['xyra', 'aria', 'recita', 'muse']) expect([slug, await isShippedAgent(slug)]).toEqual([slug, true]);
  await patchAgent('recita', { systemPrompt: 'edited by the user' });
  expect(await isShippedAgent('recita')).toBe(true); // 改过指令的还是随包那位

  expect(await deleteAgent('aria')).toBe(true);
  expect(await isShippedAgent('aria')).toBe(false);
  for (const slug of ['aria', 'dsh', 'coding', 'general-assistant', 'my-diary']) {
    await saveAgent({ slug, name: slug, systemPrompt: 'mine' });
    expect([slug, await isShippedAgent(slug)]).toEqual([slug, false]);
  }

  writeFileSync(join(home, 'agents', 'recita', '.builtin-baseline.json'), '');
  expect(await isShippedAgent('recita')).toBe(false); // 读不出来 = 不知道
});
